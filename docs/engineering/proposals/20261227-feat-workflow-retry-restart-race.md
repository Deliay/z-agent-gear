---
description: 工作流节点自动重试与手动重启并发冲突修复技术提案（Issue #923）：以节点执行代次 executionEpoch + 节点会话串行闸门 + 会话命令准入构成执行围栏，人工重启先持久化作废自动重试再操作会话，自动重试各阶段按代次/会话 CAS 校验安全退出，消除旧会话复活、重排与整文档保存覆盖
type: Permanent
---

# 工作流节点自动重试与手动重启并发冲突修复 - 技术提案

**功能名称**: 工作流节点自动重试与手动重启并发冲突修复
**关联 PRD**: [[../../product/draft/20261227-workflow-retry-restart-race.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-27
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261227-workflow-retry-restart-race`
**领域模型影响**: 更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本方案同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

工作流 AI 节点会话中断后进入 `scheduleInterruptionRetry` → `executeScheduledRetry` → `runRetryPipeline` 的自动重试链路：`SCHEDULED` 待触发，到期后字段级 CAS 占位为 `RECONNECTING`，再按「关闭旧会话 → 继续（resume）旧会话 → 等待空闲 → 补发提示词 → 清理调度字段 / 失败重排」推进。手动重启链路走 `WorkflowEngine.transition('restart')`：在实例锁内复位重试状态、执行 `onNodeRestart` hook（关闭旧会话并创建新会话、写回 `node.sessionId`），最后 `instance.save()`。

当前实现存在以下设计缺陷，导致并发时自动重试覆盖手动重启结果：

1. **自动重试不受实例状态迁移锁约束**：`executeScheduledRetry` 在 `transitionMutex` 之外执行；占位 CAS 只锁定 `{nodeId, sessionId, status, retryPhase, retryCount}`，没有锁定「本次执行代次」或人工操作版本。占位成功后，后续 `resume`、等待空闲、`addMessage`、失败重排等动作与同节点的手动重启并发时缺少统一围栏。
2. **旧会话侧效应缺少代次围栏**：手动重启已关闭旧会话并拉起新会话后，自动重试仍可能对旧会话执行 `resume`、`addMessage`，或在旧会话关闭后把旧会话重新拉起；等待器在重启后继续等待并最终命中「发送前双校验」之前仍可能产生动作；旧会话迟到事件也可能再次进入 `scheduleInterruptionRetry`。
3. **写冲突与整文档保存覆盖**：`interrupt-retry` 通过字段级 `updateOne` 推进 `retryPhase`/调度字段，而引擎在实例锁内基于内存文档修改后 `instance.save()`；两者不在同一互斥域内，存在自动重试的字段级更新覆盖手动重启复位，或手动重启整文档保存覆盖自动重试新状态的问题。重试失败后的 `scheduleInterruptionRetry({ expectedPhase: 'RECONNECTING' })` 也只校验阶段与旧 `sessionId`，无法识别人工重启后新会话/新执行周期。
4. **会话命令时序缺少退场语义**：手动重启关闭旧会话与并发自动重试恢复旧会话的请求到达控制器顺序不受控，需要 agent-api 侧对旧会话执行准入退场和命令串行化，避免旧的 `resume`/`addMessage` 在关闭后生效。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 单一权威的执行代次围栏 | 每个节点持久化单调递增执行代次；自动重试全链路与手动重启均以代次为缰绳，任何过期执行对数据库写入与会话操作均被拒绝 |
| G2 | 手动重启先作废、后操作会话，不被覆盖 | 手动重启在实例锁内持有节点会话闸门，先将新代次与重试复位持久化，再关闭旧会话、拉起并绑定新会话；任何并发自动重试无法在之后写回或操纵旧会话 |
| G3 | 自动重试安全退出且不误重排 | 自动重试各检查点发现代次/会话/状态/阶段不匹配即按 `abandon` 退出：取消等待器、不写调度字段、不重排、不转 `RETRY_FAILED`、不创建人工介入待办 |
| G4 | 旧会话彻底退场 | 旧会话被标记退场/受控关闭；迟到 `resume`/`addMessage` 被会话命令准入拒绝；旧会话 `ended`/`idled` 事件不会为新会话或旧会话重排重试 |
| G5 | 消除字段级更新与整文档保存互相覆盖 | 执行代次、重试状态、会话绑定写操作全部走条件更新/实例锁内版本校验，旧执行与旧保存无法覆盖新状态 |
| G6 | 兼容既有行为与接口 | 不新增/破坏 GraphQL 字段、枚举、页面入口与错误码；无人工干预时自动重试语义不变；存量实例缺失代次按 0 处理，无需数据回填 |

### 1.3 范围

**在范围**

- `agent-api` 工作流节点执行代次模型（持久化字段与不变量）。
- 手动重启（`restartNode` / 引擎 `restart`）的作废优先级、两阶段持久化围栏、旧会话关闭与新会话绑定时序。
- 中断自动重试排期、占位、会话恢复/关闭/发消息、等待空闲、失败重排、用尽与受控取消的全链路代次/会话校验与安全退出。
- 节点会话串行闸门、空闲等待器代次化取消、会话命令准入与旧会话退场标记。
- 引擎与重试之间的并发写一致性（字段级条件更新与实例锁内保存的边界）。
- 相关结构化日志与领域模型同步。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 改变自动重试次数上限（10 次）、退避节奏（0/1/2/4/8/16/30/30/30/30 分钟）、单次等待空闲超时（5 分钟）与提示词内容。
- 改变节点状态机、`restartNode` 入参与返回结构、前端页面/按钮/状态矩阵。
- 引入跨 `agent-api` 多副本的分布式锁或分布式执行租约（沿用本仓库「`agent-api` 单实例部署」既有约束，见 §6.2 约束）。
- 修改控制器协议、会话 ACP 协议、云资源进程域协议与既有 `Session` 生命周期状态机。
- 改变人工重启之外的自动重试业务语义（正常链路保持现状）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web（不改动）"]
        UI["工作流实例页 / 节点详情抽屉<br/>「手动重启」入口 / 重试进度展示"]
    end

    subgraph API["agent-api（单实例部署前提）"]
        GQL["GraphQL Workflow Resolver<br/>restartNode mutation"]
        INST["WorkflowInstanceService.restartNode<br/>归属 / 可用性 / 配置校验"]
        ENG["WorkflowEngine<br/>transitionMutex 实例锁<br/>restart 作废围栏 + 会话绑定两阶段提交"]
        ORC["WorkflowOrchestrator<br/>会话 hooks（close / start）"]
        RT["InterruptRetryService<br/>排期 / 占位 / 重试管线 / 安全退出"]
        SCH["InterruptRetryScheduler<br/>到期扫描 + 节点级串行"]
        FENCE["NodeExecutionFence<br/>节点执行代次 CAS 校验<br/>+ NodeSessionGate 节点会话闸门"]
        SESS["SessionService 命令准入<br/>会话命令有序化 + 退场拒绝<br/>+ 空闲等待器按代次取消"]
    end

    subgraph Data["存储与外部运行时"]
        WI[("MongoDB workflowinstances<br/>nodes.executionEpoch / retry* / sessionId")]
        S[("MongoDB sessions / Redis 事件")]
        CTRL["控制器 / Harness 会话进程"]
    end

    UI -->|"restartNode(instanceId,nodeId,agentConfig)"| GQL
    GQL --> INST --> ENG
    ENG --> FENCE
    ENG --> ORC
    ORC --> SESS
    ORC --> WI
    SCH --> RT
    RT --> FENCE
    RT --> SESS
    RT --> WI
    FENCE --> WI
    SESS --> S
    SESS --> CTRL
    CTRL -.->|"session:status ended / idled 事件（迟到事件须被退场过滤）"| ORC
    ORC -.->|"仅代次/会话仍匹配时排期"| RT
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript + Apollo Client（不改动） | 复用既有 `restartNode` 与节点重试进度展示，无新增界面契约 |
| 后端 | Node.js 24+ + TypeScript + Express v5 + GraphQL-Yoga | `WorkflowEngine`、`InterruptRetryService`、`InterruptRetryScheduler`、`WorkflowOrchestrator`、`SessionService` |
| 并发控制 | 进程内 `KeyedMutex` + MongoDB 条件更新/CAS | 沿用单实例前提；实例锁、节点会话闸门两级串行 + 持久化执行代次围栏 |
| 数据库 | MongoDB（Mongoose，`workflowinstances` + `sessions`） | 节点新增执行代次字段，无新集合/索引/迁移 |
| 缓存/事件 | Redis（既有会话事件、SSE 分发） | 不新增 Redis 键/频道；迟到事件通过数据库状态与代次过滤 |
| 测试 | Vitest（单元/并发竞态与集成） | 下游实现方案展开具体用例矩阵 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `WorkflowInstanceService`（重启入口） | 保留归属、删除态、控制器可用性、节点类型与 `agentConfig` 校验，提交引擎 `restart` | 不改动 API 语义；并发结果以引擎最终落库状态为准 |
| `WorkflowEngine`（状态机） | 在实例锁内推进节点状态；`restart` 先持久化作废围栏再驱动会话切换；`executionEpoch` 单调递增；对外发布变更 hook | 两阶段持久化、条件保存、节点会话闸门内完成旧会话退场与新会话绑定、失败补偿（新会话拉起失败转 `FAILED(SESSION_START_FAILED)`） |
| `NodeExecutionFence`（新增内部能力） | 统一生成/推进/校验节点执行代次；封装「代次 + 会话 + 状态 + 重试阶段」条件更新与检查点断言 | 所有自动重试与人工操作共用的唯一围栏语义；旧实例缺字段按 0；拒绝过期执行的所有 DB 写与会话操作 |
| `NodeSessionGate`（新增内部能力） | 按 `(instanceId, nodeId)` 串行节点会话外部动作（关闭/恢复/启动/发消息）与手动重启的会话切换；不跨长等待持有 | 锁层级固定；自动重试等待空闲不持锁；只保护短临界区，重启与新会话绑定原子可见 |
| `InterruptRetryService`（自动重试） | 排期、占位、重试管线各侧效前检查、失败重排、清理调度、受控取消、用尽转 `RETRY_FAILED` | 全链路携带并校验执行代次；过期执行统一 `abandon`（不发消息、不重排、不转失败、不建待办） |
| `InterruptRetryScheduler`（扫描器） | 扫描到期 `SCHEDULED` 与超时 `RECONNECTING`，按实例/节点串行派发 | 扫描命中后仍由 `executeScheduledRetry` / `scheduleInterruptionRetry` 内条件更新裁决，扫描快照不作为权威 |
| `WorkflowOrchestrator`（会话 hooks 与会话事件） | 节点会话 `close`/`start`/`resume`/`onNodeDone`；处理 `session:status ended`、`idled`、`removed` 回调 | 会话事件先校验节点当前 `sessionId`/状态/代次与退场状态；不匹配直接忽略；迟到事件不得为新/旧会话排期 |
| `SessionService`（会话命令层） | 为工作流节点相关会话操作提供有序准入与退场拒绝；按代次取消空闲等待器 | 旧会话退场后拒绝 `resume`/`addMessage` 等重试动作；命令到达控制器有序；不影响非工作流会话 |
| 前端展示（不改动） | 展示节点状态、重试进度、会话入口与失败横幅 | 修复后服务端返回的状态/会话一致，无需新增字段或页面改造 |

### 2.4 并发与锁层级

锁与持久化围栏的层级严格固定：

```mermaid
flowchart LR
    A["实例锁<br/>transitionMutex(instanceId)<br/>状态机全部转移、引擎保存"] --> B["节点会话闸门<br/>NodeSessionGate(instanceId,nodeId)<br/>会话 close/resume/start/addMessage 与重启切换"]
    B --> C["会话命令串行<br/>SessionService per-session 命令准入"]
    C --> D["控制器 / Harness 执行"]
    A --> E[("MongoDB 条件更新<br/>executionEpoch 围栏")]
    B --> E
```

- 实例锁只覆盖状态机内存计算与落库，不跨越会话长等待（空闲等待最长 5 分钟）。
- 自动重试管线在**不持有实例锁**的前提下运行；仅在对节点状态/会话执行外部动作或条件写库的短临界区获取节点会话闸门，且持有节点会话闸门时不得反向等待实例锁（需要触发引擎转移的「用尽」动作在释放闸门后以独立入口执行）。
- 手动重启在实例锁内获取节点会话闸门完成作废持久化与会话切换；由于自动重试持闸门期间只做短临界区 DB/CAS 或会话命令准入而不等待实例锁，锁顺序无环。
- 所有跨进程/跨锁的最终正确性由持久化 `executionEpoch` 条件更新保证，进程内闸门只负责缩短竞态窗口并序列化外部副作用。

## 3. API 契约设计

### 3.1 GraphQL 契约

不新增 GraphQL 类型、字段、枚举或 mutation；`contracts/workflow.graphql` 仅补充 `restartNode` 并发语义注释（不改变现有结构）：

```graphql
# 手动重启节点：关闭旧会话并以全新会话重新执行（可携带新 agentConfig）。
# 并发语义：手动重启优先于该节点的中断自动重试；
# 无论自动重试处于待触发或执行中，重启生效后自动重试立即作废、
# 旧会话退场且不再被恢复/发送消息/重新绑定，节点稳定运行在本次重启创建的新会话上。
# 重启后节点 retryCount 复位、重试计划清空；自动重试不会补写 RETRY_FAILED 或人工介入待办。
# 入参与错误文案保持既有契约不变。
restartNode(instanceId: ID!, nodeId: ID!, agentConfig: AgentNodeConfigInput): WorkflowNode!
```

- `WorkflowNode.retryCount` / `nextRetryAt` 既有字段继续透出重试进度；修复后其值与手动重启后的真实周期一致（`retryCount=0`、`nextRetryAt=null`）。
- `WorkflowNode.executionEpoch` 为内部并发控制字段，**不暴露**到 GraphQL 契约与前端，不可由客户端写入；不新增查询/订阅。
- 无新增 OpenAPI 端点；无新增/修改 MCP 工具名与入参；既有 `resumeFailedNode` 等会话内恢复入口按同一执行代次围栏模型复用（代次推进与重试作废语义一致）。

### 3.2 事件与内部错误语义

不新增对外领域事件，复用既有 `session:status ended` / `idled` / `removed` 与 `onNodesTransitioned`；自动重试作废属于内部状态裁决，不产生用户可见事件。

内部退出原因（用于结构化日志与条件更新判定，不对外暴露错误码）：

| 原因码 | 触发条件 | 处理语义 |
|---|---|---|
| `epoch_mismatch` | 自动重试携带的 `executionEpoch` 与节点当前代次不一致（人工重启、人工接管或新一轮重试已推进代次） | `abandon`：取消等待器、不写库、不重排、不发消息、不转失败、不建待办 |
| `session_changed` | 节点当前 `sessionId` 与本次重试绑定的会话不同或已置空 | `abandon` |
| `phase_changed` | `retryPhase` 不再是本次执行预期的 `RECONNECTING` / `SCHEDULED` | `abandon`（已被其他流程清理或推进） |
| `node_not_active` | 节点当前状态不在 `RUNNING`/`REWORK`，或实例已删除/节点已推进 | `abandon` |
| `controlled_stop` | 会话处于受控关闭/退场（含手动重启、资源域释放、子组收敛） | `abandon` 并按受控关闭口径清理/不复位人工重启后的新周期 |
| `instance_deleted` | 实例已软删 | `abandon`（不写任何字段） |

- **手动重启错误**：入参校验、归属、可用性、`QUEUED` 等状态机拒绝与文本完全沿用既有错误（如 `工作流实例不可用（控制器离线或已删除），请先接续后再操作`、`节点「<name>」当前状态为 <status>，不允许执行「重启节点」（restart）`），不新增 GraphQL 错误码。
- **自动重试正常失败 vs 作废的区分**：只有仍持有当前有效代次且业务失败（会话缺失、恢复失败、等待空闲超时）才进入退避重排/用尽；代次或会话不匹配一律视为 `abandon`，不得进入 `scheduleInterruptionRetry` / `exhaustInterruptionRetry`。

### 3.3 鉴权与多租户边界

- `restartNode` 沿用既有鉴权与多租户/工作区规则：`actorFilter(userId)` 归属校验、未删除实例、工作区只读拦截与控制器可用性校验，不绕过也不放宽；`executionEpoch` 不可由请求入参或 GraphQL 直接指定/覆盖。
- 自动重试调度器与后台重试执行沿用既有系统上下文脱离请求 ALS 的规则：按目标实例持久化的 `resourceWorkspaceId` / `tenantId` / `userId` 还原系统工作区上下文后再读写或调用会话服务，不继承调用方请求上下文；校验归属仍按实例持久化字段进行，禁止跨租户/跨工作区访问。
- 会话命令准入的退场/代次标记只作用于该工作流实例该节点的会话绑定，不修改 `Session` 的归属字段，不引入跨用户会话访问能力。
- 结构化日志中的 `executionEpoch`、`sessionId` 仅用于排障，不包含会话消息正文、凭据或敏感头；字段上下文遵循 `contracts/observability.md` 脱敏要求。

### 3.4 兼容性

- 对外 GraphQL / HTTP / MCP 契约保持向后兼容，无客户端改动需求。
- 存量 `WorkflowInstance` 节点缺失 `executionEpoch` 时按 `0` 读取，首次有效写操作原子推进为 `1`；历史进行中的 `SCHEDULED`/`RECONNECTING` 重试可按 `0` 继续，遇到人工重启后自动作废。
- `AGENT-API` 单实例部署约束不变（与 `transitionMutex`、`InterruptRetryScheduler` 既有前提一致）。

## 4. 数据模型

### 4.1 数据库设计

#### 集合：`workflowinstances` → `nodes[]`（WorkflowNode 子文档增量）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `executionEpoch` | Number | 非必填，默认 `0`（存量缺失读取归一为 `0`） | 节点执行代次：单调递增整数。每次节点执行归属发生变化时原子递增——包括手动重启（`restart`）、自动重试排期/占位/清理/重排、人工接管类转移（`rework`/`resume`/`resumeFailed`/`complete`/`completeRework`/`reject`/`fail`/`retryExhausted` 等执行周期切换）以及新会话绑定/退场。所有自动重试的 DB 条件写与会话副作用必须携带并校验该代次；过期代次的一切写/操作被拒绝。不暴露到 GraphQL |

- 既有节点字段 `sessionId`、`retryCount`、`nextRetryAt`、`retryPhase`、`retryDeadlineAt`、`retryTrigger` 语义保持不变，但写入路径统一受 `executionEpoch` 围栏与实例锁/条件更新约束。
- **不新增集合、不新增索引、不新增 Redis 键**；`nodes.nextRetryAt` 既有 partial 索引继续服务调度扫描。因为无新增索引，生产 `autoIndex=false` 下无需新增迁移；存量文档缺字段按 0 解释。

### 4.2 数据不变量

1. **代次单调性**：对同一节点，`executionEpoch` 只增不减；任何节点执行生命周期切换、重试阶段变更、会话绑定/退场均在同一次条件更新中 `$inc` 或写入明确的新值。
2. **代次即所有权**：`(nodeId, sessionId, executionEpoch)` 唯一标识一次节点执行归属。节点当前 `sessionId` 仅在当前 `executionEpoch` 下有效；旧代次绑定的旧会话已退场，不可再被恢复、发消息或重新绑定。
3. **条件写一致性**：自动重试对 `retryCount` / `nextRetryAt` / `retryPhase` / `retryDeadlineAt` / `retryTrigger` 的每次更新都以 `{instanceId, nodeId, executionEpoch, sessionId, status, retryPhase}` 快照作为匹配条件，并在更新中推进 `executionEpoch`；匹配失败零写入。
4. **手动重启先作废**：`restart` 在实例锁内先持久化「递增代次 + 清空重试调度字段 + 复位 `retryCount` + 目标状态/队列意图 + 旧会话解绑」的围栏状态，再执行旧会话受控关闭与新会话创建；新会话 `sessionId` 仅在代次校验通过后写回。任一步失败不得回滚回旧代次或旧会话。
5. **保存安全性**：引擎不再以「内存快照整文档 `save()`」覆盖已并发变化的节点重试/会话/代次字段。凡是可能被自动重试并发修改的节点字段，要么在实例锁内基于最新文档并以 `executionEpoch` 条件保存，要么通过字段级条件更新提交；检测到代次变化时重新评估/拒绝旧保存，禁止覆盖新代次状态。
6. **旧会话退场**：递增代次与解绑后旧会话进入退场（受控关闭），其后续 `ended`/`idled`/`removed` 事件按当前节点 `sessionId` 与代次过滤；针对已退场会话的 `resume`/`addMessage` 准入拒绝且不重排。

### 4.3 缓存设计

- 不新增 Redis/内存缓存数据模型。
- 节点会话闸门与空闲等待器为进程内协调对象：闸门按 `(instanceId, nodeId)` 键控，生命周期随操作结束释放，不缓存业务状态；空闲等待器按 `(sessionId, executionEpoch)` 作用域登记，手动重启/代次推进/受控关闭时按旧作用域主动取消并清理，避免泄漏。
- 会话命令准入所需的退场标记沿用 `SessionService` 既有受控关闭/会话状态与实例持久化字段推导，不引入会与数据库长期不一致的独立缓存真相源；进程重启后以 MongoDB 中 `executionEpoch`、`sessionId`、`retryPhase`、`status` 为权威。

## 5. 技术实现方案

> 本节描述技术设计模型与状态/时序语义，不展开代码级实现步骤。

### 5.1 节点执行代次围栏模型

- **代次来源**：节点文档 `executionEpoch`。每次进入新的执行归属或重试阶段变更时推进；旧实例缺失视为 `0`。
- **携带方式**：自动重试在排期/占位时捕获本轮代次，作为后续 `runRetryPipeline`、失败重排、清理、用尽的 execution context 一直传递；手动重启/人工转移在实例锁内计算并持久化下一新代次。
- **统一校验函数语义**：`assertCurrent({instanceId, nodeId, expectedEpoch, expectedSessionId, expectedStatuses, expectedPhase, allowDeleted:false})` —— 返回当前权威节点快照或明确的退出原因；所有写路径使用「带同样条件的 conditional update」，禁止先读后无条件写。
- **执行结果分类**：`success`（正常完成本轮，清理调度并保留 `retryCount`）、`retry`（当前代次有效但业务失败，进入退避重排/用尽）、`abandon`（代次/会话/状态/阶段变化或受控关闭，停止且不重排不转失败不建待办）。

### 5.2 手动重启的设计时序（作废优先 + 两阶段会话绑定）

```mermaid
sequenceDiagram
    participant U as 用户/GraphQL
    participant E as WorkflowEngine<br/>实例锁
    participant F as NodeExecutionFence<br/>+ NodeSessionGate
    participant DB as MongoDB<br/>workflowinstances
    participant SS as SessionService
    participant CT as 控制器

    U->>E: restart(instanceId, nodeId, agentConfig)
    E->>E: 校验状态机 restart 源状态；确定目标态 RUNNING/REWORK 或 QUEUED
    E->>F: 获取节点会话闸门(instanceId,nodeId)
    Note over E,DB: 阶段一：先持久化作废围栏（在实例锁内）
    E->>DB: 条件更新：executionEpoch+1、清空 retry* 调度、retryCount=0<br/>旧 sessionId 解绑、写入目标态/队列意图/agentConfig（校验旧代次）
    DB-->>E: 成功（旧自动重试的所有后续 CAS/写库自此必然失败）
    alt 重启需要排队（QUEUED）
        E->>SS: 旧会话受控关闭/退场（best-effort，reason=workflow_node_restart）
        E-->>U: 返回 QUEUED 节点（新会话待出队时创建）
    else 直接执行（RUNNING/REWORK）
        E->>SS: 关闭旧会话（受控，suppressFallback，旧代次围栏）
        SS->>CT: close 旧会话（命令有序）
        E->>SS: 以新配置创建全新会话（新代次）
        SS->>CT: 创建会话/启动 Harness
        SS-->>E: 新 sessionId
        E->>DB: 条件更新：校验 executionEpoch=新代次，绑定新 sessionId、状态落库
        DB-->>E: 成功
        E-->>U: 返回节点（新会话、retryCount=0、无重试计划）
    end
    Note over E,F: 释放节点会话闸门
    E->>E: 取消旧代次空闲等待器；按需释放/占用并发槽位并触发队列唤醒
```

设计要点：

- **先作废后动作**：阶段一的持久化围栏（新代次 + 清空调度）必须先于旧会话关闭与新会话创建提交，确保任何在途自动重试在读取/写入时立即看到代次不匹配，而不是依赖内存状态或后续 `save()` 才失败。
- **旧会话解绑与关闭**：阶段一即把节点对旧会话的绑定解除/标记退场，旧会话的关闭与 `ended` 回调按「节点当前无此会话 / 代次不匹配」处理；关闭旧会话使用受控停止语义（`suppressFallback`、既有 `workflow_node_restart` 原因），不触发自动重试排期。
- **新会话失败处理**：创建新会话失败时，节点以新代次落库为 `FAILED(SESSION_START_FAILED)`（沿用既有启动失败语义，清空会话绑定与单向清理孤儿会话），不回退旧代次、不回退旧会话、不恢复旧自动重试；用户可通过既有重启入口再次操作。
- **排队重启**：因控制器并发上限进入 `QUEUED` 时，阶段一同样推进代次并清空重试（自动重试无法再操作旧会话），旧会话立即退场关闭；待出队激活时在节点会话闸门内以当前代次关闭/解绑旧会话并创建新会话，保持既有排队契约。
- **非 AI 节点**：`HUMAN`/`FLAG` 节点无会话与自动重试，仅推进状态与代次（或不涉及重试时保持既有行为），无额外会话副作用。

### 5.3 自动重试链路的代次检查点与安全退出

自动重试所有阶段共享同一 execution context（`instanceId`、`nodeId`、`sessionId`、`executionEpoch`、`retryTrigger`）。检查点设计如下：

| 阶段 | 条件/动作 | 不匹配时行为 |
|---|---|---|
| 中断事件到达 `scheduleInterruptionRetry` | 节点存在且未删、`sessionId` 与事件会话一致、状态 `RUNNING`/`REWORK`、阶段快照（`null` 或 `RECONNECTING`）、`retryCount` 快照匹配 | `skipped`：不排期、不写库 |
| 排期 CAS `SCHEDULED` | 以上条件 + 原子推进 `executionEpoch`、写 `retryCount+1`、`nextRetryAt`、`retryPhase=SCHEDULED`、`retryTrigger` | `skipped`：不写任何字段；首次立即执行任务读到的代次以排期结果为权威 |
| 占位 CAS `SCHEDULED → RECONNECTING` | 未删、状态 `RUNNING/REWORK`、`retryPhase=SCHEDULED`、`nextRetryAt <= now`、`executionEpoch`/`sessionId` 与排期一致；原子推进代次并写 `retryDeadlineAt` | 零写入直接返回（单赢家；过期排期被忽略） |
| 恢复前（`close`/`resume`、等待器布防） | 在节点会话闸门内重新校验当前代次、会话、状态、阶段；通过后才布防按代次作用域的空闲等待器并下发 `close`/`resume` | 取消等待器，`abandon`；不 `close`/`resume` 旧会话 |
| 等待空闲期间 | 等待器结果携带其登记代次；超时/空闲唤醒后仅在闸门内校验代次仍匹配才继续 | 不匹配：取消/丢弃结果，`abandon`；不发送提示词、不重排 |
| 发送提示词前 | 在节点会话闸门内以最新 DB 快照复核实例未删、节点 `RUNNING/REWORK`、`sessionId` 未变、`retryPhase=RECONNECTING`、`executionEpoch` 匹配；会话命令准入确认非退场 | 不匹配：`abandon`，不调用 `addMessage`；不重排 |
| 发送成功清理 | 条件更新要求代次、会话、`retryPhase=RECONNECTING` 匹配；清 `retryPhase`/`nextRetryAt`/`retryDeadlineAt`/`retryTrigger` 并推进代次，保留 `retryCount` | 匹配失败：视为已过期，不再触碰当前状态（新会话/人工操作已接管） |
| 业务失败重排 | 条件更新要求代次、会话、`retryPhase=RECONNECTING` 匹配，才可从 `RECONNECTING` 重新进入 `SCHEDULED` 并推进代次 | 匹配失败：`abandon`/`skipped`，**绝不**重排旧会话 |
| 用尽 `retryExhausted` | 仅当携带代次/会话/状态仍与当前节点匹配时调用引擎转移；在释放节点会话闸门后执行 | 不匹配：不转 `RETRY_FAILED`、不建人工介入待办、不写调度字段 |
| 受控关闭取消 `cancelInterruptionRetry` | 只清理匹配当前代次/会话的调度字段；人工重启推进新代次后的新周期不被旧取消动作误清（除非新执行本身也处于受控关闭） | 匹配失败零写入 |

```mermaid
flowchart TD
    A[检测到会话中断/空闲未推进] --> B[排期 CAS：校验会话/状态/阶段快照<br/>推进 executionEpoch 写 SCHEDULED]
    B -->|失败| X[skipped 零写入]
    B -->|成功| C{首次立即执行或到期扫描}
    C --> D[占位 CAS：SCHEDULED→RECONNECTING<br/>校验并推进 executionEpoch]
    D -->|失败| X
    D -->|成功| E[持有节点会话闸门：复核代次/会话/状态<br/>布防代次化等待器 → close/resume]
    E -->|代次/会话不匹配| Y[abandon：取消等待器、不重排、不转失败、不建待办]
    E -->|通过| F[等待空闲（不持闸门，按代次作用域登记）]
    F -->|超时或空闲事件| G[持有节点会话闸门：重新校验代次/会话/阶段]
    G -->|不匹配| Y
    G -->|匹配| H[发送提示词前会话命令准入 + addMessage]
    H --> I[条件清理调度：校验并推进 executionEpoch，保留 retryCount]
    I -->|条件失败| Y
    I -->|成功| Z[重试成功发送提示词]
    F -->|业务失败| J[条件重排：校验并推进 executionEpoch]
    J -->|条件失败| Y
    J -->|成功且未用尽| K[重新 SCHEDULED 退避]
    J -->|成功且用尽| L[释放闸门后 retryExhausted 转移 + 人工介入待办]
```

### 5.4 节点会话闸门与会话命令准入

- **节点会话闸门**：所有可能影响某节点当前会话的动作（手动重启的旧会话关闭/新会话创建/绑定、自动重试的 `close`/`resume`/`addMessage`、其他 hook 对同一节点的会话切换）在同一 `(instanceId, nodeId)` 互斥域内串行执行。等待空闲的长时间窗口不持有闸门，释放后由代次 CAS 保证不会误操作新会话。
- **空闲等待器代次化**：等待器登记时绑定 `(sessionId, executionEpoch)`；手工重启推进代次、旧会话受控关闭时主动取消旧作用域等待器；即使取消存在时间差，等待器唤醒后仍必须在闸门内校验代次，过期唤醒不得发送提示词。
- **会话命令准入与退场**：
  - 手动重启在作废围栏提交后立刻将旧会话标记为受控/退场，并通过会话服务命令串行化确保「旧会话关闭」不会早于或晚于旧重试操作错序生效：旧重试 `resume`/`addMessage` 在准入时校验节点当前执行代次/会话绑定仍属于该执行，代次已变更或会话已退场则拒绝，不下发控制器。
  - 会话服务按 `sessionId` 串行下发命令（沿用/补齐既有关闭与恢复的串行语义），保证同一会话的关闭不会被并发恢复命令重新拉起；旧会话即使有迟到响应，也因退场/代次不匹配被丢弃。
  - `session:status ended` / `idled` / `removed` 回调进入自动重试前置校验：只有事件会话仍是节点当前 `sessionId`、节点状态 `RUNNING/REWORK`、且事件不属于受控关闭/退场会话时才排期；旧会话事件直接忽略。

### 5.5 写一致性与保存边界

- `InterruptRetryService` 对 `workflowinstances` 的所有写操作统一为字段级条件更新（CAS），匹配条件包含 `executionEpoch`、`sessionId`、`status`、`retryPhase`（以及必要的 `retryCount` 快照），成功写入时原子推进 `executionEpoch`；不存在锁外无版本保护的写。
- `WorkflowEngine` 在实例锁内保存状态时：
  - 读取/变更的节点重试字段、会话字段与执行代次必须在同一次受条件保护的落库中提交（条件包含读取时的 `executionEpoch`）；若检测到代次已被自动重试推进，则拒绝旧内存快照并基于最新状态重新评估转移，绝不覆盖新代次。
  - 级联转移只修改本次真正变更的节点路径，避免其他节点的 `updateOne` 字段被整文档保存回写覆盖。
  - 重启两阶段中阶段一与阶段二均以代次条件更新提交；新会话绑定（阶段二）失败/被检测到代次再次变化（例如用户连续重启）时按最新代次与既有补偿语义收敛（清理孤儿会话），不出现旧新会话绑定交叉污染。
- 并发策略总结：**持久化代次是最终仲裁者，实例锁保护状态机读改写，节点会话闸门保护外部会话动作顺序**。

### 5.6 可观测性设计

新增结构化日志事件（pino 原生 `logger.<level>(obj, msg)`，字段遵循 `contracts/observability.md`）：

| 事件字段 `event` | 级别 | 关键字段 | 说明 |
|---|---|---|---|
| `retry-abandoned-fenced` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`executionEpoch`、`stage`、`reason`（`epoch_mismatch`/`session_changed`/`phase_changed`/`node_not_active`/`controlled_stop`/`instance_deleted`） | 自动重试在检查点发现执行归属变化后安全退出 |
| `retry-abandoned-manual-takeover` | info | 同上 + `newExecutionEpoch` | 手动重启/人工接管导致自动重试作废（可查询排障） |
| `retry-schedule-skipped` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`expectedEpoch`、`stage` | 排期/重排 CAS 未命中（阶段不匹配/代次过期） |
| `retry-send-fenced` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`executionEpoch`、`reason` | 发送提示词前围栏判定失败，未下发消息 |
| `retry-reschedule-suppressed` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`executionEpoch`、`reason` | 原应失败重排，但因人工接管/代次变化抑制，不重排旧会话 |
| `execution-fence-advanced` | debug | `workflowInstanceId`、`nodeId`、`newExecutionEpoch`、`cause` | 代次推进审计（高频细节走 debug） |
| `session-gate-conflict` | debug | `workflowInstanceId`、`nodeId`、`waiterStage` | 闸门等待观测 |

- 不逐条低频/高频事件开新 span；沿用既有 trace 上下文，长时间等待（`wait idle`）可在完成/作废日志带上耗时 `durationMs`。
- 关键告警口径：自动重试因 `epoch_mismatch`/`session_changed` 作废后若出现任何本应不可能发生的旧会话命令受理，记录 `error` 级别 `stale-session-command-rejected-fence-broken`（用于发现围栏缺口）。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 执行归属仲裁标识 | 仅依赖 `sessionId` / `retryPhase` / 内存态 | 持久化单调 `executionEpoch` | **选项 B（`executionEpoch`）** | `sessionId` 在同一会话被 resume/重排时不会变化，无法覆盖「同一会话执行周期切换」与 ABA；阶段字段又被多处复用且可被无条件写；单调代次是所有路径统一的 CAS 缰绳，且字段级条件更新可原子校验/推进 |
| 自动重试与重启的互斥方式 | 自动重试全流程持有实例锁（含最长 5 分钟等待空闲） | 短临界区节点会话闸门 + 持久代次 CAS | **选项 B（短闸门 + 持久 CAS）** | 持实例锁跨长等待会阻塞同实例其他节点与所有人工操作，持续数分钟不可接受；闸门仅串行外部会话动作，持久 CAS 覆盖跨锁/跨进程重启窗口 |
| 手动重启的持久化顺序 | 先内存复位重试并 close/start 新会话，最后 `instance.save()` | 先在实例锁内持久化作废围栏与新代次，再关闭旧会话并绑定新会话（两阶段） | **选项 B（先作废后动作的两阶段提交）** | 先作废后动作确保在途自动重试立刻看到代次不匹配；避免旧 hook 会话动作与旧自动重试动作并行；消除整文档保存覆盖并发字段更新；新会话绑定失败有明确失败收敛不回退旧会话 |
| 会话命令乱序处理 | 依赖控制器执行顺序 / 期望 close 覆盖 resume | agent-api 会话命令准入 + 节点会话闸门 + 旧会话退场拒绝 | **选项 B（命令准入 + 闸门 + 退场拒绝）** | 跨进程异步调用顺序不可假设；旧会话在重启后不得被迟到 resume/addMessage 重新拉起，必须在发号端准入拒绝并串行化同会话命令 |
| 等待空闲取消 | 重启后仅依赖发送前双校验 | 按 `(sessionId, epoch)` 作用域主动取消 + 发送前闸门复检 | **选项 B（主动取消 + 闸门复检）** | 双校验发生在等待结束之后，等待期间仍可能占用资源/产生旧事件；主动取消缩短窗口但不作为唯一正确性保证，双层防御 |
| API 契约变更方式 | 新增 GraphQL 字段/错误码或新 mutation | 保持契约结构不变，仅澄清 `restartNode` 并发语义注释 | **选项 B（不破坏既有契约）** | 修复是行为一致性修正，前端无需改动；内部字段不暴露避免客户端误写并发控制状态 |
| 存储变更 | 新建执行租约集合 / Redis 锁 | 复用 `workflowinstances.nodes` 新增 `executionEpoch` 字段 | **选项 B（复用节点子文档字段）** | 无需新集合/索引/迁移；与节点状态、重试状态同文档原子 CAS，避免跨集合一致性问题；符合单实例部署先例 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `agent-api` 既有 `KeyedMutex` / 实例锁 `transitionMutex`、`InterruptRetryScheduler`、`WorkflowEngine` 与 `SessionService` | 在其上扩展代次围栏与会话闸门，不替换既有状态机 |
| 依赖 | `SessionService` 的 close/resume/addMessage/getSessionStatusRaw、空闲等待器与会话事件回调 | 需补齐按执行代次作用域取消等待器与会话命令准入能力；对非工作流会话保持原有行为 |
| 依赖 | 既有工作流节点状态机与 `restart` 源状态集合 `RUNNING/REWORK/FAILED/RETRY_FAILED`（含 `QUEUED` 不可重启边界） | 不改变状态机迁移集合；修复只影响并发裁决 |
| 约束 | **`agent-api` 单实例部署前提**（与既有 `transitionMutex`、`InterruptRetryScheduler` 相同） | 进程内闸门/等待器只在单实例内有效；持久 `executionEpoch` CAS 覆盖同实例并发与服务重启；若未来多副本部署需另行引入分布式租约/队列，属于本期范围外 |
| 约束 | 既有生产 `autoIndex=false` | 本方案不新增索引，无需新增迁移；存量节点缺 `executionEpoch` 按 0 处理 |
| 约束 | 不修改前端 `status-matrix`/GraphQL codegen 契约 | 界面通过现有字段感知修复后的 `retryCount`/`nextRetryAt`/节点状态与会话 |
| 约束 | 不改变自动重试节奏与 10 次上限 | 仅改变并发冲突下的优先级与安全退出语义 |
| 风险 | 两阶段重启期间旧会话关闭失败或新会话创建失败 | 旧会话受控关闭为 best-effort 并记录告警；新会话失败按 `FAILED(SESSION_START_FAILED)` 收敛并保留人工再次重启入口；代次已推进保证旧自动重试无法回潮 |
| 风险 | 遗留进行中的 `SCHEDULED`/`RECONNECTING` 文档缺少 `executionEpoch` | 读取归一为 0，首次 CAS 推进为 1；人工重启后新代次使旧排期自然失配作废 |
| 风险 | 会话事件回调在锁外异步到达 | 回调入口先按持久化当前会话/状态/代次与退场状态过滤，再进入排期；不依赖回调上下文内存状态做权威判断 |

## 7. 非功能需求设计

### 7.1 性能

- 自动重试每个检查点仅增加常数次主键条件更新/读取（按 `_id` + 节点匹配），无全集合扫描、无新增索引需求；调度器扫描查询条件与分页 limit 不变。
- 节点会话闸门只在关闭/恢复/启动/发消息等短临界区持有，不覆盖最长 5 分钟的空闲等待；不引入跨实例串行。
- 手动重启新增的持久化围栏与条件绑定均为单文档 `workflowinstances` 更新，响应时延与现有重启操作同一量级；不增加额外控制器往返（旧会话关闭 + 新会话创建次数不变）。
- 闸门/等待器按节点作用域释放与取消，避免长期等待器或 Map 条目泄漏。

### 7.2 安全

- 无新增对外权限面；`restartNode` 鉴权、工作区只读拦截、租户/工作区隔离与控制器可用性门保持既有规则。
- `executionEpoch` 仅服务端在受信任路径推进，不接收 GraphQL/MCP/HTTP 入参；内部条件写不绕过模型租户/工作区插件与归属校验。
- 调度器后台执行脱离请求 ALS 并还原实例系统工作区上下文；日志不含会话消息正文、token、凭据等敏感信息。
- 会话退场拒绝防止旧执行对新会话/旧会话越权操作，不扩大任何会话访问范围。

### 7.3 可观测性

- 按 §5.6 记录结构化事件，能区分正常重试失败、退避重排、用尽与人工接管作废；事件字段可用于检索实例/节点维度的并发冲突。
- 日志使用 pino 原生 `logger.<level>(obj, msg)`，禁止 `console.*` 与 variadic 错误丢弃写法；错误对象进 `err` 字段。
- 围栏击穿类异常（退场旧会话仍收到命令、旧代次成功写库）以 `error` 级别记录并携带实例/节点/会话/代次，便于告警与排障；正常作废使用 `info` 且不升级为错误告警。

## 8. 项目结构（模块边界）

```text
servers/agent-api/src/services/
├── workflow/
│   ├── engine.ts                 # 状态机、实例锁、restart 两阶段作废/绑定、条件保存边界
│   ├── instance.ts               # restartNode 入口校验（契约语义不变）
│   ├── orchestrator.ts           # 会话 hooks、会话事件过滤与重试排期入口按代次校验
│   ├── interrupt-retry.ts        # 自动重试全链路 executionEpoch 围栏与 abandon 语义
│   ├── interrupt-retry-scheduler.ts # 调度扫描派发（快照非权威，仍由 CAS 裁决）
│   ├── execution-fence.ts        # （设计抽象）执行代次/条件更新/节点会话闸门
│   └── prompts.ts / node-config.ts 等 # 复用，不改语义
├── session.ts                    # 会话命令准入/有序化/退场拒绝/等待器按代次取消
└── keyed-mutex.ts                # 既有进程内互斥原语复用
```

> 具体文件级新增/改动清单由下游「实现方案」节点输出。

## 9. 测试策略（验证方向）

- **单元测试方向**：执行代次条件更新与不变量、自动重试检查点在代次/会话/状态/阶段变化时的 `abandon` 分类、等待器按代次取消、重启两阶段状态收敛、会话事件过滤。
- **并发竞态测试方向**：可控时序/延迟注入下覆盖「自动重试待触发 + 手动重启」「自动重试占位/恢复会话中 + 手动重启」「自动重试等待空闲 + 手动重启」「发送提示词前/后 + 手动重启」「重试失败重排 + 手动重启」「重试用尽 + 手动重启」「连续手动重启」等典型交错，断言新会话绑定、旧会话零操作、无重排/无误报失败/无错误待办、最终状态一致。
- **集成/回归方向**：既有中断自动重试、人工重启、会话事件回调、队列/并发槽位交互与多租户/工作区隔离测试；无人工干预时自动重试链路行为不回归。
- 具体测试矩阵、用例落点、覆盖率与执行命令由下游「实现方案」节点展开。

## 10. 验收标准

- [ ] 自动重试任一阶段与手动重启并发时，手动重启生效、自动重试作废安全退出，节点最终运行在手动重启创建的新会话上。
- [ ] 旧会话不再被恢复、发送提示词、重新绑定或拉起；旧会话迟到事件不会触发新的自动重试。
- [ ] 自动重试作废后不重排旧会话、不误转 `RETRY_FAILED`、不创建虚假人工介入待办；正常自动重试链路无回归。
- [ ] 手动重启后重试进度/状态/会话在 GraphQL 返回与界面展示中一致，无旧状态回写。
- [ ] 并发竞态测试覆盖要求满足并全部通过。
- [ ] `contracts/workflow.graphql` 注释澄清完成（结构无破坏性变更）。
- [ ] 领域模型已同步更新（`docs/knowledges/domain/60-工作流/` 与索引）。
- [ ] 技术方案与领域模型同分支同 PR 提交。

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261227-workflow-retry-restart-race.md]]
- 关联需求：[Deliay/z-agent-gear#923](https://github.com/Deliay/z-agent-gear/issues/923)
- 关联提案：[[20261103-feat-workflow-node-interrupt-retry.md]]、[[20261223-feat-controller-workflow-concurrency-queue.md]]
- 开发规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 观测契约：`contracts/observability.md`
- 领域模型：[[../../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../../knowledges/domain/60-工作流/01-聚合与实体.md]]
