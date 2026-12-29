---
description: 工作流节点打回/返工自动压缩上下文后提示词可靠续跑技术提案（Issue #946）：ACP 输入单消费串行化消除 prompt 竞态并兜底无状态跃迁指令；工作流压缩流程改为事件驱动两阶段下发 + 压缩后活性观察，超时复用中断自动重试，避免节点静默挂起
type: Permanent
---

# 工作流节点打回/返工自动压缩上下文后提示词可靠续跑 - 技术提案

**功能名称**: 工作流节点打回/返工自动压缩上下文后提示词可靠续跑
**关联 PRD**: [[../../product/draft/20261229-workflow-compact-prompt-reliability.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-29
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261229-workflow-compact-prompt-reliability`
**领域模型影响**: 更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本方案同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

工作流 AI 节点在「复用原会话 + 自动压缩上下文」的返工（`reworkNodeSession`）与复工（`resumeNodeSession`）链路中，当前通过 `runCompactPipeline` 发送 `/compact` 指令后不等待压缩完成，紧接着通过 `sessionService.addMessage` 下发返工指引/继续提示词，依赖控制器输入队列保证顺序。该设计存在 4 个叠加缺陷：

1. **控制器侧 `AcpSessionBridge` 存在派发竞态窗口**：`sendInput` 仅在 `lastRunState === 'idle' && !promptDispatching` 时直接调用 `processPrompt`，但 `promptDispatching = true` 直到 `await captureCheckpoint(message)` 之后才设置；压缩指令与后续提示词背靠背到达时，两条输入可在 `captureCheckpoint` 让出事件循环期间同时通过空闲检查，并发调用 `adapter.prompt()`，导致后续提示词被丢弃、报错或在压缩清空上下文前抢跑。
2. **ACP v2 下无状态跃迁的指令会使输入队列永久卡死**：`promptDispatching` 只在观察到 `(running | requires_action) -> idle` 状态边沿时释放并 drain `inputQueue`；若某些 Harness 将 `/compact` 作为内部 slash command 处理，既不发 `running` 也不发 `idle`（重复 `idle -> idle` 会被幂等忽略），派发锁将永久保持，排队中的后续提示词永不消费。
3. **压缩抑制标志屏蔽了唯一的空闲重试机会**：`compactInFlight` 在 `handleSessionIdled` 中被一次性消费后直接 `return`，跳过 `scheduleInterruptionRetry(..., trigger: 'IDLED')`；若后续提示词未生效，压缩完成触发的 `idling` 被静默吞掉，会后再无新的 `idling` 事件，节点永久停留在 `RUNNING`/`REWORK`。
4. **缺少压缩后的活性确认与自动补偿**：现有 `compactInFlight` 仅以 5 分钟 TTL 超时打印 `compact-suppression-expired` 告警，不检查会话是否真的在压缩后继续工作，也没有补偿动作。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 消除控制器侧并发 `adapter.prompt()` 竞态 | 任意时刻同一 bridge 至多一个 prompt 派发周期持有所有权；所有权在进入任何 `await`（含 checkpoint 捕获）前同步获取；排队输入严格 FIFO 派发 |
| G2 | ACP v2 无状态跃迁指令不再卡死队列 | `session/prompt` RPC 已成功返回但短窗口内未观察到任何运行状态跃迁时，释放派发所有权并继续 drain `inputQueue`；正常长任务仍在 `running` 期间保持所有权 |
| G3 | 压缩与后续提示词事件驱动两阶段下发 | 压缩流程登记待发后续提示词；优先在压缩回合 `promptCompleted -> idling` 时下发；同时保留短超时兜底，兼容无 `idling` 事件的 Harness |
| G4 | 压缩后活性观察与自动恢复 | 后续提示词下发后启动一次性短周期观察窗口；观察到 `running`/`requires_action` 或新的 assistant 轮次即取消；超时仍空闲且节点活跃时告警并复用 `scheduleInterruptionRetry(trigger: 'IDLED')` |
| G5 | 仅抑制压缩轮次空闲，不掩盖真实停滞 | 压缩轮次的 `idling` 被消费用于触发后续提示词（或确认压缩结束）；后续提示词轮次结束但节点未推进时，仍按既有空闲停滞检测进入自动重试 |
| G6 | 兼容既有契约与行为 | 不新增/破坏 GraphQL 字段、节点配置字段、WS 事件载荷、节点状态、页面入口与错误码；无压缩、新会话返工/复工、非工作流会话行为不变；存量数据零迁移 |

### 1.3 范围

**在范围**

- `agent-gear` 控制器 ACP bridge 的输入排队与 prompt 派发串行化、ACP v2 无状态跃迁指令的派发释放兜底、派发所有权令牌与停止/挂起清理。
- `agent-api` 工作流上下文压缩编排：压缩流程生命周期（登记、等待压缩结束、待发后续提示词、短超时兜底、压缩后活性观察、超时复用中断自动重试、并发清理）。
- 工作流 `handleSessionIdled` 的压缩轮次抑制语义从一次性布尔改为流程作用域判定；`ended`/`removed`/受控关闭/人工接管会话时清理压缩流程。
- 压缩后续动作的并发与执行围栏（节点会话闸门、实例/节点/会话绑定复核、系统工作区上下文还原）。
- 结构化日志与领域模型同步。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 改变压缩指令内容、指令解析规则与 Harness 侧压缩实现；改变 ACP 协议、控制器 WS 事件载荷形状与 checkpoint 捕获语义。
- 修改工作流节点状态机、模板/已配置节点配置字段（`reworkSessionBehavior`、`reworkCompactOriginalContext`、`resumeSessionBehavior`、`resumeCompactOriginalContext`）、重试次数上限（10 次）与退避节奏、人工介入待办规则。
- 改变新会话返工/复工路径、非工作流会话（普通用户会话、工作组会话、托管 Bot 会话）的输入行为；修改前端页面/状态矩阵。
- 引入跨 `agent-api` 副本的持久化压缩流程或分布式定时器（沿用 `agent-api` 单实例部署前提与既有进程内等待器/抑制标志口径）。
- 把压缩流程状态持久化到 MongoDB 或新增集合/索引/迁移。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Controller["agent-gear（本地 / 云容器控制器）"]
        SOCK["socketio-client<br/>acp:message 接收"]
        BRIDGE["AcpSessionBridge<br/>输入 FIFO 队列 + 单派发所有权<br/>checkpoint 前置持有锁 + v2 无状态跃迁释放兜底"]
        ADP["ACP v1 / v2 Adapter<br/>session/prompt RPC + state_update"]
        SOCK --> BRIDGE --> ADP
    end

    subgraph API["agent-api（单实例部署前提）"]
        ORC["WorkflowOrchestrator<br/>rework / resume hooks<br/>handleSessionIdled / ended / removed"]
        CMP["CompactCoordinator<br/>按 sessionId 管理压缩流程<br/>两阶段下发 + 活性观察 + 定时器"]
        RETRY["InterruptRetryService<br/>scheduleInterruptionRetry（既有）"]
        SESS["SessionService<br/>resume / close / addMessage / 命令准入"]
        GATE["NodeSessionGate / ExecutionFence（既有）"]
        LIFECYCLE["SessionLifecycleSubscriber<br/>session:status idling(promptCompleted)/running"]
        ORC --> CMP
        ORC --> RETRY
        ORC --> SESS
        CMP --> SESS
        CMP --> GATE
        CMP --> RETRY
        LIFECYCLE --> ORC
        LIFECYCLE --> CMP
    end

    subgraph Gateway["controller-api"]
        GW["AcpSessionManager<br/>pendingInputs 补发 / session:status 发布<br/>promptCompleted 边沿"]
    end

    ADP -.->|"acp:session:state / acp:prompt:*<br/>acp:message 输出"| GW
    GW -.->|"session:status<br/>idling(promptCompleted) / running / ended"| LIFECYCLE
    SESS -->|"session:message → acp:message"| GW
    GW -->|"acp:message（压缩指令 / 后续提示词）"| SOCK
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React 19 + TypeScript（不改动） | 复用既有工作流节点状态、重试进度与会话消息流展示 |
| 后端（agent-api） | Node.js 24+ + TypeScript strict + Express v5 + GraphQL-Yoga | `WorkflowOrchestrator`、`CompactCoordinator`、`InterruptRetryService`、`SessionService`、`NodeSessionGate` |
| 控制器（agent-gear） | Node.js 24+ + TypeScript strict + Socket.IO client + `@agentclientprotocol/sdk` | `AcpSessionBridge`、ACP v1/v2 adapter、checkpoint 捕获 |
| 并发控制 | 进程内队列/令牌 + 既有 `KeyedMutex` / `NodeSessionGate` + MongoDB 条件更新 | 单实例前提；控制器侧单派发所有权，平台侧节点会话闸门与执行代次围栏 |
| 数据库 | MongoDB（不改模型/索引） | 不新增字段、集合、索引与迁移 |
| 缓存/事件 | Redis 既有 `session:message` / `session:status` 通道 | 不新增键/频道/事件类型；复用 `promptCompleted` 边沿 |
| 测试 | Vitest（控制器单元 + 平台单元/并发时序 + 集成） | 具体测试矩阵由下游「实现方案」节点展开 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `AcpSessionBridge`（agent-gear） | 接收 `acp:message` 输入；维护输入 FIFO 队列与唯一派发所有权；执行 checkpoint 捕获与 `adapter.prompt`；响应 ACP v1/v2 状态边沿 | 所有权同步获取（先于任何 `await`）；派发令牌防旧周期释放新周期；v1 同步返回 / v2 状态驱动两种完成模式；v2 RPC 正常返回但无状态跃迁的短窗口兜底；stop/suspend/关闭清理 |
| `WorkflowOrchestrator`（agent-api） | 节点返工/复工 hook；会话事件（`idled`/`ended`/`removed`/状态通道）分发；压缩流程与中断重试的衔接 | 压缩路径登记流程而非盲发双消息；`handleSessionIdled` 先经压缩流程裁决压缩轮次空闲；`ended`/`removed`/受控关闭清理流程；异步后续动作在实例系统工作区上下文与节点会话闸门内执行 |
| `CompactCoordinator`（agent-api 新增内部能力） | 按 `sessionId` 管理压缩流程实例：保存待发后续提示词与节点上下文；压缩完成/兜底下发；压缩后活性观察；超时触发既有中断自动重试 | 进程内单活流程（同会话新流程取代旧流程）；一次性兜底定时器（`running`/未就绪时延后重检、不提前下发）+ 一次性观察定时器（从后续提示词实际下发时刻起算完整窗口）+ 流程 TTL 清理；实时活动观测由 `session:status` 的 `running`/`requires_action` 承担，assistant 新输出仅在观察超时触发重试前做一次只读 `AcpMessage` 补证查询；流程令牌防过期回调 |
| `InterruptRetryService`（既有） | 接收活性观察超时触发的 `scheduleInterruptionRetry({ trigger: 'IDLED' })`，沿用执行代次围栏、并发槽位与 10 次重试预算 | 不新增第二套重试计数/状态；调用前校验节点仍活跃且会话绑定未变；作废/跳过按既有 CAS 语义处理 |
| `SessionService`（既有） | 发送压缩指令与后续提示词、会话恢复/关闭、受控关闭与命令围栏；提供会话原始状态查询 | 后台定时器回调需在目标实例系统工作区上下文执行；凭既有 `admitSessionCommand` 与实例/节点绑定校验拒绝已退场会话 |
| `SessionLifecycleSubscriber` / 会话事件链路（既有） | 将 `session:status` 的 `idling(promptCompleted)`、`running`、`ended`、`removed` 分发给编排器与观察逻辑 | 复用既有边沿语义与现有订阅频道；**不新增 `session:message` 订阅**（无人值守工作流无 SSE 连接、IM 投影器仅服务 IM Bot）；主会话 assistant 输出由观察超时触发重试前的一次只读 `AcpMessage` 补证查询确认（利用既有 `{sessionId, createdAt}` 索引，过滤 `direction=output`、`subagentId=null`、排除 `notice`/`compaction`） |
| `AcpMessage`（既有只读模型） | 活性观察超时触发重试前补证「后续提示词下发后是否已产生主会话 assistant 输出」 | 仅在观察窗口超时触发重试前查询一次，`limit 1` 只读投影 `_id`；不新增索引/字段/写入；排除 `input`、子会话 `subagentId!=null` 与系统 `notice`/`compaction` |

### 2.4 并发与串行化边界

```mermaid
flowchart LR
    A["agent-api 实例锁<br/>transitionMutex（状态机转移）"] --> B["节点会话闸门<br/>NodeSessionGate(instanceId,nodeId)<br/>压缩后续动作 / close / resume / addMessage"]
    B --> C["会话命令串行<br/>SessionService per-session mutex"]
    C --> D["控制器发送顺序<br/>session:message → controller-api pendingInputs 补发"]
    D --> E["AcpSessionBridge<br/>单 FIFO 输入队列 + 唯一派发所有权"]
    E --> F["ACP adapter.prompt（同会话至多一个在途）"]
```

- 控制器侧是输入并发的最终收敛点：**先入队、单消费者派发**，任何输入（压缩指令、后续提示词、用户消息、待发队列派发、交接包首消息）均不可绕过队列并发进入 `adapter.prompt`。
- 平台侧压缩流程不持有实例锁跨等待：`rework`/`resume` hook 仅登记流程并发送压缩指令后立即返回，让引擎完成状态转移与执行代次推进；后续提示词由会话事件/定时器异步触发，在 `NodeSessionGate` 短临界区内完成绑定校验与 `addMessage`。
- 锁顺序保持「实例锁 → 节点会话闸门 → 会话命令串行」；异步压缩流程不重新进入实例锁，不做反向等待。
- 持久化最终一致性：后续动作与活性观察触发重试前均以最新实例/节点状态 + `executionEpoch` 围栏复核；进程内流程只是调度加速与抑制器，不作为状态权威。

## 3. API 契约设计

### 3.1 GraphQL / OpenAPI 契约

- **无 GraphQL schema 变更**：不新增/修改 Query、Mutation、类型、字段、枚举或错误码；`contracts/workflow.graphql` 的 `WorkflowNode`、节点配置（模板 JSON 与 `agentConfig` 同构字段）及 `restartNode`/`completeCurrentRework` 等保持原样。
- **节点配置字段语义不变**：`reworkSessionBehavior=ORIGINAL_SESSION` + `reworkCompactOriginalContext=true`、`resumeSessionBehavior=ORIGINAL_SESSION` + `resumeCompactOriginalContext=true` 的配置归一规则不变（仅 `ORIGINAL_SESSION` 时 `compact` 生效；`NEW_SESSION` 强制为 false）。
- **无 OpenAPI 新增/修改端点**；既有错误文案与返回结构不变（如 `工作流实例不可用（控制器离线或已删除），请先接续后再操作`、节点状态机拒绝文案）。
- 前端 GraphQL codegen 与页面状态矩阵无需变更；工作流实例详情的重试进度与失败展示继续读取既有 `retryCount`/`nextRetryAt`/`retryPhase`/`failInfo` 等字段。
- 契约注释澄清（不改结构）：`contracts/workflow.graphql` 可补充「节点返工/复工开启自动压缩上下文时，压缩完成后才下发返工/继续提示词；压缩后无活动迹象自动复用中断自动重试」行为说明（在下游实现节点同步，非结构变更）。

### 3.2 控制器 WebSocket 事件契约（`agent-session-websocket.md`）

- **事件名与载荷形状完全不变**：不新增/删除 `acp:session:state`、`acp:prompt:start`、`acp:prompt:complete`、`acp:message`、`session:status` 字段；不新增 `promptCompleted` 语义。
- **语义澄清（行为修正，不改协议）**：
  - `acp:message`（Server → Controller）到达 bridge 后统一进入 FIFO 输入队列，由唯一消费者按序派发；不承诺压缩指令与后续提示词可在 Harness 侧并行处理。
  - `acp:session:state` 的边沿触发与幂等语义保持：`idle -> running` 触发 `acp:prompt:start`；`running | requires_action -> idle` 触发 `acp:prompt:complete`；重复同态快照仍被忽略。
  - ACP v2 下 `session/prompt` RPC 成功返回仅代表请求被接受；正常路径仍等待状态跃迁回 `idle` 才释放 bridge 派发所有权。若 RPC 成功返回后短窗口内没有任何状态跃迁，bridge 将其视为本地处理完成并释放派发所有权、继续消费队列；该兜底**不合成** `acp:session:state`/`acp:prompt:*` 事件，外部事件仍只来自 Agent 真实上报（上层压缩流程另有短超时兜底）。
  - v1 行为不变：`session/prompt` 同步返回即代表轮次结束。
- 混合版本兼容：新 `agent-api` 的事件驱动两阶段下发 + 短超时兜底可兼容旧版 agent-gear（旧版仍存在竞态/无状态跃迁卡顿风险，但兜底与活性观察显著降低挂起概率）；新 agent-gear 的串行派发修复可兼容旧 `agent-api` 的盲发双消息（队列严格按序消费，不再并发撞入）。

### 3.3 内部事件与错误语义

不新增对外领域事件与 GraphQL 错误码。新增/变更的内部裁决与结构化日志事件（仅用于日志检索与排障，不作为外部错误契约）：

| 内部事件 / 原因 | 触发条件 | 处理语义 |
|---|---|---|
| `acp_v2_prompt_completed_without_state_transition` | ACP v2 `session/prompt` RPC 成功返回，宽限窗口内未观察到任何状态跃迁 | bridge 释放派发所有权并继续 drain 队列；记录 `sessionId`、`dispatchId`、宽限毫秒数 |
| `compact-flow-registered` | 返工/复工开启自动压缩，压缩流程登记且压缩指令发送在途 | 保存待发后续提示词与实例/节点上下文 |
| `compact-followup-dispatched` | 压缩回合 `idling` 触发或短超时兜底触发后续提示词下发成功 | 转入活性观察阶段并启动一次性观察定时器 |
| `compact-idle-fallback` | 压缩指令发出后超过短兜底窗口仍未收到压缩轮次 `idling` | 读取会话当前状态：`running` 时**不提前下发后续提示词**，保持等待压缩结束并延后重检兜底；`idling` 时视为压缩已完成/无状态并下发后续提示词；`creating`/`connecting`/`disconnected` 等未就绪状态延后重检；`ended` 但该会话 `resume` 仍在途（尚未被 `session:status connecting` 替换）按未就绪延后重检；仅 `ended` 且无 resume 在途、或会话缺失时清理流程 |
| `compact-followup-send-failed` | 后续提示词 `addMessage` 失败（会话结束/围栏拒绝/异常） | 告警并清理流程；在 `NodeSessionGate` 内复核节点活跃/绑定并捕获当前 `executionEpoch`，**释放闸门后**再 best-effort 触发 `scheduleInterruptionRetry({ trigger: 'IDLED', executionEpoch })`，否则交由既有 `ended`/人工流程处理 |
| `compact-activity-observed` | 后续提示词下发后会话进入 `running`/`requires_action`（实时状态事件），或观察超时触发重试前的一次只读 `AcpMessage` 补证查询发现主会话 assistant 新输出 | 取消观察定时器并移除流程（正常进入后续轮次） |
| `compact-watchdog-timeout` | 活性观察超时：流程仍在、会话仍 `idling`、未发现活动且节点仍活跃 | 先在 `NodeSessionGate` 内复核最新节点状态/会话绑定并捕获当前 `executionEpoch`，**释放闸门后**记录 `warn` 告警并触发 `scheduleInterruptionRetry({ trigger: 'IDLED', executionEpoch })`，沿用既有重试预算/代次围栏，清理流程 |
| `compact-flow-superseded` / `compact-flow-cancelled` / `compact-flow-expired` | 同会话新流程登记、会话移除/受控关闭、节点终态/删除、流程 TTL 到期；会话 `ended`（非 `resume` 在途） | 取消定时器并清理流程；不再补发提示词或触发活性重试（`ended` 处于 `resume` 在途窗口时延后兜底重检，不直接清理） |

- 内部触发 `scheduleInterruptionRetry` 的作废/跳过/用尽完全沿用既有结果分类（`scheduled` / `skipped` / `exhausted` / `abandoned`），不产生新的用户可见错误码或直接弹错。
- 失败不静默：`compact-followup-send-failed`、`compact-watchdog-timeout` 使用 `warn`/`error` 级别；正常的兜底/取消使用 `info`/`debug`。

### 3.4 鉴权与多租户边界

- 不新增对外接口与权限点；节点返工/复工入口（GraphQL mutation、MCP 工作流工具、自动化流转）沿用既有实例归属、工作区只读拦截、控制器可用性校验与状态机权限，不绕过不改写。
- 压缩流程异步回调（兜底定时器、观察定时器、会话事件处理）脱离原始请求上下文执行，必须按流程保存的 `instanceId` 还原目标实例系统工作区/租户上下文（沿用既有 `runWithInstanceSystemWorkspace` / 系统作用域规则），不得继承调用方请求的隐藏工作区过滤导致跨租户或错误只读判断。
- 后续写真实验证：发送后续提示词、触发重试前复核实例未删除、节点仍绑定该 `sessionId`、节点状态仍为 `RUNNING`/`REWORK`；不满足即静默清理流程（记录原因），不跨实例/跨节点/跨租户操作。
- 控制器侧修复不改变 socket 鉴权与会话归属；所有日志不含消息正文、凭据、Token 或敏感请求头，字段遵循 `contracts/observability.md`。

### 3.5 兼容性

- 无数据库迁移与数据回填；存量工作流模板/配置/实例无需改动。
- 无客户端升级要求；前端继续通过既有 GraphQL 查询感知节点状态与重试进度。
- 混合版本部署行为见 §3.2；压缩流程为进程内状态，服务重启后不保留（既有中断自动重试/人工重启路径兜底）。

## 4. 数据模型

### 4.1 数据库设计

**无数据库变更**：不新增/修改集合、字段、索引或迁移。`workflowinstances.nodes` 的 `status`、`sessionId`、`retryCount`、`nextRetryAt`、`retryPhase`、`retryDeadlineAt`、`retryTrigger`、`executionEpoch` 与模板/配置节点 4 个会话行为字段沿用既有定义；压缩流程的节点身份、待发提示词、阶段与定时器只存在于进程内协调器。生产 `autoIndex=false` 无需新增迁移。

### 4.2 进程内状态模型

#### `CompactFlow`（`agent-api` 进程内，按 `sessionId` 单活）

| 字段 | 类型 | 说明 |
|---|---|---|
| `flowId` | string（单调递增/唯一 ID） | 流程令牌；所有异步回调校验身份，旧流程回调不作用于新流程 |
| `sessionId` | string | 压缩发生的节点会话；流程键 |
| `instanceId` / `nodeId` | string | 所属工作流实例与节点（用于异步回调还原系统工作区与绑定复核） |
| `kind` | `'rework' \| 'resume'` | 触发来源（仅用于日志与提示词区分） |
| `command` | string | 解析得到的压缩指令文本（日志脱敏可不记录正文或仅记录长度/配置 key） |
| `followUp` | `{ direction: 'input'; type: 'text'; content: string; metadata?: ... }` | 待下发后续提示词（返工指引或继续提示词），不落库 |
| `phase` | `'AWAITING_COMPACT_IDLE' \| 'AWAITING_FOLLOWUP_ACTIVITY'` | 压缩等待阶段 / 已下发后续提示词的活性观察阶段 |
| `compactIdleObserved` | boolean | 是否已确认压缩轮次结束（收到压缩轮次 `idling` 或兜底读到 `idling` 判定压缩已完成/无状态）；仅在进入 `AWAITING_FOLLOWUP_ACTIVITY` 时置 `true`，此后不再存在 `false` 的观察阶段 |
| `followUpDispatched` | boolean | 后续提示词是否已成功调用 `addMessage`（防重发） |
| `activityObserved` | boolean | 后续提示词下发后是否观察到会话开始工作（实时 `running`/`requires_action` 状态事件，或超时触发重试前 `AcpMessage` 补证发现主会话 assistant 输出） |
| `compactIdleFallbackTimer` | timer | 压缩等待短兜底（默认 5s；`running`/`connecting`/resume 在途的 `ended` 等未就绪状态延后重检，受流程 TTL 约束；**不提前下发后续提示词**） |
| `activityWatchdogTimer` | timer | 压缩后活性观察（一次性短周期，默认 20s；**从后续提示词实际下发成功时刻起算完整窗口**；观察超时看到会话仍 `running` 时按已观察到活动处理，不重排） |
| `flowTtlTimer` | timer | 流程安全清理上限（默认 5 分钟，防止异常情况下定时器/条目泄漏） |
| `createdAt` / `followUpDispatchedAt` | Date | 观测与日志耗时字段 |

#### `PromptDispatchToken`（`agent-gear` 进程内，按 session bridge 单活）

| 字段 | 类型 | 说明 |
|---|---|---|
| `dispatchId` | string（单调递增） | 派发所有权令牌；旧周期异步完成不可释放新周期 |
| `message` | QueuedInput | 当前正在派发的输入（checkpoint 捕获后进入 `adapter.prompt`） |
| `rpcSettled` | boolean | `adapter.prompt` promise 是否已 resolve/reject |
| `stateProgressObserved` | boolean | 自本次派发开始是否观察到状态离开 `idle`（进入 `running`/`requires_action`） |
| `noStateGraceTimer` | timer | ACP v2 RPC 成功返回且尚未观察到状态跃迁时的短宽限定时器（默认 1.5s） |

`inputQueue: QueuedInput[]` 保持 FIFO；`lastRunState ∈ idle | running | requires_action` 语义不变。

### 4.3 数据不变量

1. **单派发所有权**：同一 bridge 任意时刻至多存在一个 `PromptDispatchToken`；所有权必须在 `captureCheckpoint` 等任何 `await` 之前同步取得，`tryStartDispatch` 的条件检查与置位不可被异步操作打断。
2. **单活压缩流程**：同一 `sessionId` 至多存在一个活跃 `CompactFlow`；新流程登记时取消旧流程（`compact-flow-superseded`），旧流程定时器与迟到回调一律失效。
3. **后续提示词至多成功下发一次**：`followUpDispatched` 与流程令牌共同保证压缩 `idling` 与兜底定时器竞争时不会重复 `addMessage`；`running` 状态不触发提前下发，压缩期间后续提示词不会提前进入会话消息流或控制器队列，确保压缩期间再次打回/人工接管可作废旧流程且不留下重复提示词。
4. **抑制作用域精确**：仅压缩轮次产生的 `idling` 被流程消费用于推进压缩（不进入停滞重试）；后续提示词轮次的 `idling` 不被抑制，交由既有空闲停滞检测处理。
5. **流程清理完备**：流程结束时必须清除全部定时器、移除 Map 条目；会话 `ended`/`removed`/受控关闭/流程 TTL 到期均清理，避免泄漏与幽灵提示词。
6. **无隐藏权威源**：流程状态不作为节点状态权威；节点/实例状态始终以 MongoDB 文档为准，压缩流程只保存调度所需的临时上下文。

### 4.4 缓存设计

- 不新增 Redis 键、频道或缓存数据。
- 压缩流程与派发令牌均为进程内对象，生命周期短且以定时器/事件清理；进程重启后丢失，节点由既有中断自动重试（`ended`/`idling` 事件或调度扫描）与人工重启路径恢复。

## 5. 技术实现方案（技术设计，不含实现步骤）

### 5.1 控制器 ACP Bridge 串行派发模型

#### 5.1.1 单消费者派发规则

- `sendInput` 不再直接调用 `processPrompt`，一律将输入追加到 `inputQueue` 后触发 `tryStartDispatch()`。
- `tryStartDispatch()` 仅在所有前置条件同时满足时同步取得所有权并启动派发：未停止、adapter/session 已就绪、`lastRunState === 'idle'`、无活跃 `PromptDispatchToken`、队列非空，且满足配置应用门条件（`configApplyInFlight === 0` 或当前配置应用周期已超时放行，见下）。
- 取得所有权（创建令牌、出队、置位）之后才进入 `processPrompt` 的异步流程；`captureCheckpoint` 捕获失败/超时保持既有 best-effort 降级，不阻塞派发。这样 `/compact` 在 checkpoint 让出事件循环的窗口内，后续提示词看到的是已有所有权 → 入队等待，不再并发进入 `adapter.prompt`。
- **配置应用门超时契约（#762 零回归）**：`setMode`/`setModel` 在途时仍先入队并等待配置链收敛；配置门 5s 定时器到期时设置当前配置应用周期的超时放行标记（`configGateExpired=true`）并告警，调用 `tryStartDispatch({ ignoreConfigGate: true })`。该豁免**仅跳过 `configApplyInFlight === 0` 检查**，仍强制执行「未停止、adapter/session 就绪、`lastRunState === 'idle'`、无活跃 `PromptDispatchToken`」的单派发所有权约束；该周期内后续派发（当前轮次结束后的下一条）同样沿用已过期放行标记，不会因卡住的配置请求永久阻塞输入（保持 #762「超时只告警，永远不阻塞用户输入」）。配置链收敛或 `configApplyInFlight` 归零后清除放行标记并恢复正常门控。不存在绕过所有权的独立 `drain` 路径。

#### 5.1.2 派发完成与状态边沿

- **v1**：`session/prompt` RPC 返回即轮次结束；adapter 在返回前已上报 `running -> idle` 边沿。若因异常未出现 `idle` 边沿，`processPrompt` 捕获以错误终止当前令牌并释放所有权。
- **v2（状态驱动）**：
  - `handleStateUpdate` 仅在收到与 `lastRunState` 不同的状态快照时处理；同态重复仍幂等忽略。
  - `idle -> running`（或 `idle -> requires_action`）：标记当前令牌 `stateProgressObserved = true` 并取消无状态宽限定时器；发出既有 `acp:session:state` 与 `acp:prompt:start`；**不释放派发所有权**（修复现状在 `running` 边沿误清 `promptDispatching` 的语义隐患）。
  - `(running | requires_action) -> idle`：在事件发出前先完成当前令牌的终态判定（释放所有权，令牌失效）；随后刷新文本缓冲、发出 `acp:session:state(idle)` 与 `acp:prompt:complete`，最后调用 `tryStartDispatch()` 派发下一条，保证状态事件先于下一条 prompt 的启动事件。
  - `idle -> idle` 等重复快照仍忽略。
- **v2 无状态跃迁兜底**：
  - 当 `adapter.prompt` RPC 成功返回（拿到 `messageId`）且令牌仍有效时，若 `stateProgressObserved === false`，启动 `noStateGraceTimer`（默认 1.5s，可配置）。
  - 宽限窗口内若收到任意 `running`/`requires_action` 状态跃迁，则取消定时器进入正常状态驱动等待；若观察到 `idle` 边沿则正常完成。
  - 宽限窗口到期且仍无状态跃迁、`lastRunState === 'idle'`、令牌仍归属本次派发：判定该指令已被 Harness 本地处理完成 → 标记令牌完成、释放所有权、调用 `tryStartDispatch()` 继续消费队列，并记录 `acp_v2_prompt_completed_without_state_transition`。**不合成**任何外部状态/完成事件。
  - RPC 失败：沿用既有错误收敛语义（`lastRunState !== 'idle'` 时走 `handleStateUpdate(idle, error)`，否则合成 `prompt:start` + `prompt:complete(error)`），并释放所有权继续队列。
  - 若正常长任务已观察到 `running`，则**不启动**无状态宽限定时器、不设上限强杀正在运行的任务，仍等待真实 `idle` 边沿或错误。
- **所有权令牌防串扰**：无论状态边沿、RPC settle、宽限定时器还是异常清理，所有完成路径都必须校验 `flow/dispatchId` 与当前令牌一致才可释放并 drain；旧周期的迟到回调（如 v1 promise 在 `idle` 边沿后继续执行、已释放令牌的定时回调、stop 后回调）不得释放新周期所有权或误启动下一条 prompt。
- **停止/挂起/替换清理**：`stop`、`suspend`、bridge 释放与替换时，清空输入队列、取消失败/宽限定时器、使当前令牌失效，保证迟到回调不再 `drain` 或发消息。

```mermaid
stateDiagram-v2
    [*] --> IdleNoOwner
    IdleNoOwner --> Dispatching: sendInput 入队 + tryStartDispatch<br/>同步取得 PromptDispatchToken
    Dispatching --> Dispatching: 后续输入继续入 FIFO 队列
    Dispatching --> WaitingStateV2: v2 adapter.prompt RPC 成功返回<br/>若未观察到状态跃迁启动宽限定时器
    WaitingStateV2 --> ActiveTurn: state_update(running|requires_action)<br/>取消宽限定时器，标记 stateProgressObserved
    Dispatching --> ActiveTurn: v1 进入 running / v2 RPC 返回前已进入 running
    WaitingStateV2 --> IdleNoOwner: 宽限到期仍无状态跃迁<br/>释放令牌 + drain 下一条（不发外部事件）
    ActiveTurn --> IdleNoOwner: (running|requires_action) -> idle 边沿<br/>发送 prompt:complete 后 drain 下一条
    ActiveTurn --> IdleNoOwner: RPC/适配器错误且令牌仍有效<br/>错误收敛后 drain
    Dispatching --> IdleNoOwner: RPC 失败 / v1 同步完成且未观察到 idle<br/>错误或完成收敛后 drain
    Dispatching --> Closed: stop / suspend / stop()
    WaitingStateV2 --> Closed: stop / suspend / stop()
    ActiveTurn --> Closed: stop / suspend / stop()
    Closed --> [*]
```

### 5.2 工作流压缩流程：事件驱动两阶段下发 + 活性观察

#### 5.2.1 流程生命周期与阶段

```mermaid
stateDiagram-v2
    [*] --> AWAITING_COMPACT_IDLE: 返工/复工开启自动压缩<br/>登记 CompactFlow（保存后续提示词）→ 发送压缩指令
    AWAITING_COMPACT_IDLE --> AWAITING_COMPACT_IDLE: 5s 兜底读到 running / 未就绪 / resume 在途 ended<br/>延后重检（不提前下发后续提示词，受 TTL 约束）
    AWAITING_COMPACT_IDLE --> AWAITING_FOLLOWUP_ACTIVITY: 收到压缩轮次 idling<br/>或兜底读到 idling 判定压缩已完成/无状态<br/>NodeSessionGate 复核后下发后续提示词（至多一次）<br/>从下发成功时刻启动完整 20s 活性观察
    AWAITING_FOLLOWUP_ACTIVITY --> [*]: 观察到工作迹象（实时 running/requires_action，<br/>或超时触发重试前 AcpMessage 补证发现主会话 assistant 输出）<br/>取消观察，流程正常完成
    AWAITING_FOLLOWUP_ACTIVITY --> [*]: 后续轮次 idling 但节点未推进<br/>清除流程，交回既有空闲停滞检测/自动重试
    AWAITING_FOLLOWUP_ACTIVITY --> [*]: 活性观察超时且无活动、会话仍空闲、节点活跃<br/>释放闸门后告警 + scheduleInterruptionRetry(IDLED)，清理流程
    AWAITING_COMPACT_IDLE --> [*]: 会话 ended / removed / 受控关闭 / 被新流程取代 / 节点终态 / TTL 到期
    AWAITING_FOLLOWUP_ACTIVITY --> [*]: 会话 ended / removed / 受控关闭 / 被新流程取代 / 节点终态 / TTL 到期
```

**阶段与事件裁决规则**：

| 当前阶段 | 事件 | 裁决 |
|---|---|---|
| `AWAITING_COMPACT_IDLE` | 压缩指令发送成功 | 登记先于发送，避免极快响应竞态；登记后返回，不阻塞引擎转移与落库 |
| `AWAITING_COMPACT_IDLE` | 压缩指令发送失败（`runCompactPipeline` 返回 false） | 不登记流程，调用方降级直接发送后续提示词（与现状一致），记录 `compact-failed` 告警 |
| `AWAITING_COMPACT_IDLE` | 会话 `idling`（`promptCompleted`） | 视为压缩轮次结束：`compactIdleObserved=true`；经 `NodeSessionGate` 等待引擎落库完成并复核绑定后下发后续提示词，转入 `AWAITING_FOLLOWUP_ACTIVITY` 并从下发成功时刻启动完整 20s 活性观察；本次 `idling` 被抑制，不触发中断重试 |
| `AWAITING_COMPACT_IDLE` | 短兜底定时器到期（默认 5s） | 查询会话当前状态并裁决：<br/>- `running`：压缩仍在真实执行（Harness 已上报运行状态），**不提前下发后续提示词**，保持 `AWAITING_COMPACT_IDLE` 并延后重检兜底（受 TTL 约束），等压缩轮次真实 `idling(promptCompleted)` 后再下发；<br/>- `idling`：压缩已本地完成/无状态，`compactIdleObserved=true`，经闸门复核后下发后续提示词并从下发时刻启动完整观察窗口；<br/>- `creating`/`connecting`/`disconnected`：未就绪，不发送后续提示词，延后重检兜底（受 TTL 约束）；<br/>- `ended` 且该会话 `resume` 仍在途（`sessionService` 正在等待 `controller-api` 将状态从 `ended` 改写为 `connecting`，DB 仍短暂为 `ended`）：按未就绪延后重检，不清理流程；<br/>- 仅 `ended` 且无 resume 在途、或会话文档缺失：清理流程（既有 ended 事件/人工流程负责恢复） |
| `AWAITING_FOLLOWUP_ACTIVITY` | 后续提示词下发成功 | 标记 `followUpDispatched=true`，记录 `followUpDispatchedAt`，**从该时刻起算启动完整观察定时器（默认 20s）**；流程内不再重复下发 |
| `AWAITING_FOLLOWUP_ACTIVITY` | 会话 `idling`（`promptCompleted`） | 视为后续提示词轮次结束但节点未推进（且未观察到工作迹象或轮次极短）：清理流程，返回未抑制，由 `handleSessionIdled` 既有逻辑做节点活跃校验并 `scheduleInterruptionRetry(trigger: 'IDLED')` |
| `AWAITING_FOLLOWUP_ACTIVITY` | 会话 `running`/`requires_action`（实时 `session:status` 事件） | 视为后续提示词已生效，取消观察并移除流程（`compact-activity-observed`） |
| `AWAITING_FOLLOWUP_ACTIVITY` | 活性观察定时器到期（默认 20s，从 `followUpDispatchedAt` 起算） | 在目标实例系统工作区上下文依次裁决：<br/>① 读取最新实例/节点/会话与绑定（节点校验经 `NodeSessionGate` 与引擎落库互斥）：节点不再活跃/会话已更换/实例删除/节点终态 → 清理流程，不重试；<br/>② 会话 `running`（超时前状态事件遗漏/在途）→ 视为已观察到活动，清理流程，不重试；<br/>③ 会话 `ended`/缺失 → 清理流程（既有 ended 流程接管）；`disconnected` → 清理或等待既有断连/超时流程（不额外重试）；<br/>④ 会话 `idling`：做一次只读 `AcpMessage` 补证查询（`sessionId`、`direction='output'`、`subagentId=null`、`createdAt > followUpDispatchedAt`、排除 `notice`/`compaction`，`limit 1`）；命中 → 记录 `compact-activity-observed(source=assistant_output_proof)` 并清理流程，不重试；未命中 → 在闸门内捕获当前 `executionEpoch` 并**释放闸门后**记录 `compact-watchdog-timeout` 告警、调用 `scheduleInterruptionRetry({ trigger: 'IDLED', executionEpoch })`，清理流程 |
| 任意阶段 | 会话 `removed` / 受控关闭 / 节点进入终态 / 实例删除 / 新流程登记 / TTL 到期；会话 `ended`（非 resume 在途） | 立即清理流程与全部定时器（记录原因）；不再补发提示词、不再触发活性观察重试。例外：`AWAITING_COMPACT_IDLE` 阶段读到/收到会话 `ended` 但该会话 `resume` 仍在途（`sessionService` 的 resume 在途门槛未释放，DB 尚未被 `controller-api` 改写为 `connecting`）时，不清理流程，由兜底重检路径按未就绪延后处理，避免冷唤醒/控制器延迟导致误清理 |

#### 5.2.2 正常与兜底时序

```mermaid
sequenceDiagram
    participant E as WorkflowEngine
    participant O as WorkflowOrchestrator
    participant C as CompactCoordinator
    participant S as SessionService
    participant G as controller-api / agent-gear
    participant H as Harness

    E->>O: onNodeRework / onNodeResume（开启压缩）
    O->>C: 登记 CompactFlow（含后续提示词、实例/节点上下文）
    C->>S: addMessage(/compact)
    S->>G: session:message → acp:message
    G->>H: bridge 取得派发所有权 → adapter.prompt(/compact)
    O-->>E: hook 返回，引擎完成状态与代次落库
    alt 正常：压缩回合有状态跃迁
        H-->>G: state_update(running → idle)
        G-->>S: session:status idling(promptCompleted)
        S-->>O: notifySessionIdled
        O->>C: onSessionIdled(sessionId)（先于无锁 DB 状态守卫）
        Note over C: 极快 idling 若早于引擎落库到达：<br/>流程在 NodeSessionGate 等待转移/落库完成<br/>再读最新实例/节点复核状态与绑定
        C->>C: 判定压缩轮次结束，compactIdleObserved=true，抑制停滞重试
        C->>S: addMessage(返工指引 / 继续提示词)
        S->>G: 后续提示词经 bridge 队列派发
        G->>H: adapter.prompt(后续提示词)
        H-->>G: state_update(running)
        G-->>S: session:status running
        S-->>C: 观察到活动 → 取消观察、移除流程
    else 压缩指令无状态跃迁（Harness 内部处理）
        G->>G: RPC 返回 + 宽限窗口无状态跃迁 → 释放所有权、drain 队列
        C->>C: 5s 兜底到期，会话仍 idling → 视为压缩完成
        C->>S: addMessage(后续提示词)
        S->>G: 后续提示词派发 → Harness 开始工作
        G-->>S: session:status running
        S-->>C: 观察到活动 → 取消观察、移除流程
    else 长压缩（running 持续超过 5s）
        C->>C: 5s 兜底读到 running → 不提前下发，延后重检
        H-->>G: 压缩结束 state_update(idle)
        G-->>S: session:status idling(promptCompleted)
        S-->>O: notifySessionIdled → C 判定压缩完成并下发后续提示词
        Note over C: 从后续提示词实际下发时刻<br/>起算完整 20s 活性观察
    else 压缩后无响应
        C->>C: 20s 观察超时 + AcpMessage 补证无主会话输出，会话仍 idling 且节点活跃
        C->>O: 释放 NodeSessionGate 后告警并触发 scheduleInterruptionRetry(trigger=IDLED, executionEpoch)
        O->>S: 既有 close → resume → 等空闲 → 补发提示词
    end
```

#### 5.2.3 后续动作的执行围栏与并发安全

- **事件路由顺序与引擎落库屏障**：`onNodeRework`/`onNodeResume` 在 `WorkflowEngine` 的 `withNodeGates` 内执行并持有 `NodeSessionGate(instanceId,nodeId)` 直到整段「读最新实例 → hook → 执行代次 finalize → 条件保存」完成，hook 返回后才落库 `node.status=REWORK/RUNNING` 与新 `executionEpoch`；极快压缩完成的 `idling` 可能早于落库到达。因此 `handleSessionIdled` 在受控关闭判定之后、**进入既有 `withSessionInstance` 无锁查库与 `node.status` 守卫之前**，先向 `CompactCoordinator` 查询本会话是否存在活跃压缩流程；命中流程时不依赖无锁 DB 状态守卫，而是进入 `NodeSessionGate(instanceId,nodeId)` 等待引擎转移/落库临界区释放后，再读取最新实例/节点复核状态、会话绑定与执行代次，避免把极快 `idling` 误读为旧状态 `DONE`/`REJECT` 而丢弃或误清理流程。
- **异步动作的闸门与系统上下文**：所有异步回调（兜底、观察、`idling`/状态事件）都在 `flow.flowId` 仍为当前活跃流程且流程键匹配的前提下执行；发送后续提示词前在目标实例系统工作区上下文内、`NodeSessionGate(instanceId,nodeId)` 短临界区中复核最新实例未删除、节点仍绑定 `flow.sessionId`、节点状态为 `RUNNING`/`REWORK`，通过后在同临界区调用 `SessionService.addMessage`（沿用既有会话命令准入/围栏校验）；不反向等待实例锁，不持有实例锁跨 5s/20s 等待。
- **`NodeSessionGate` 非重入与重试触发边界**：`nodeSessionGate.runExclusive` 同链重入会抛 `ReentrantLockError`，`scheduleInterruptionRetry` 内部也会申请同节点闸门。因此：
  - 后续提示词 `addMessage` 失败（`compact-followup-send-failed`）与活性观察超时（`compact-watchdog-timeout`）的重试触发，**必须在释放 `NodeSessionGate` 之后**执行；闸门内复核节点活跃/绑定并捕获当前 `node.executionEpoch`，释放闸门后再以该 `executionEpoch` 调用 `scheduleInterruptionRetry({ trigger: 'IDLED', executionEpoch })`（捕获后节点若已被人工接管/推进，由既有 CAS/代次围栏按 `skipped`/`abandoned` 安全退出）；
  - 闸门内发现节点非活跃/会话已更换时仅清理流程，不触发重试；后续提示词发送失败异常被协调器捕获（不向事件循环抛未处理拒绝）并记录日志，无有效节点上下文时交由既有 `ended`/人工流程处理。
- **与人工接管/重启/再次打回并发**：
  - 手动重启推进执行代次、更换/解绑会话并受控关闭旧会话：流程校验节点绑定失败后清理；旧会话 `ended` 事件（非 `resume` 在途）触发流程清理，后续不再补发提示词。
  - 节点再次被打回登记新流程：因压缩期间不会提前下发后续提示词，旧流程只存在于内存/尚未发出；同会话旧流程被取代（`compact-flow-superseded`），旧定时器与旧提示词作废，仅最新流程生效，不会出现旧返工提示词已进入会话消息流或队列无法撤回的问题。
  - 节点完成/失败/实例删除：流程在事件或观察/兜底回调时发现节点非活跃并清理，不修改终态。
- **与中断自动重试并发**：压缩期间的会话 `ended`（且非 `resume` 在途窗口）会清理压缩流程并由既有 `ended` 处理器排期重试；活性观察超时触发的 `scheduleInterruptionRetry` 使用闸门内捕获的节点当前 `executionEpoch`，其内部 CAS/资源围栏对人工接管、受控关闭、节点推进等场景按既有 `skipped`/`abandoned` 安全退出，不误重排旧会话。

#### 5.2.4 压缩抑制与停滞检测的职责边界

- 移除现有 `compactInFlight` 一次性布尔消费对 `handleSessionIdled` 的全局短路；`handleSessionIdled` 在受控关闭判定后、无锁 DB 状态守卫前先向 `CompactCoordinator` 查询本会话是否存在活跃压缩流程：
  - 命中且属于压缩轮次 `idling`（见 §5.2.1 表）→ 流程在 `NodeSessionGate` 内等待引擎落库完成后推进压缩/下发后续提示词，并抑制本次停滞重试；
  - 命中但属于后续提示词轮次结束 → 清理流程并交回既有逻辑做节点状态校验与 `scheduleInterruptionRetry`；
  - 未命中 → 完全沿用既有 `withSessionInstance` 无锁查库 + 节点 `RUNNING`/`REWORK` 守卫、受控关闭判定、执行代次围栏等不变。
- 节点完成（`DONE`）无需额外抑制：流程在观察/事件回调中经闸门复核发现节点终态后清理；非流程路径仍由既有 `node.status !== 'RUNNING' && node.status !== 'REWORK'` 守卫拦截。
- 压缩流程不修改 `retryCount`、不新增重试来源枚举；活性观察超时触发的重试与既有 `IDLED` 停滞触发完全同源。

### 5.3 关键边界时序

#### 5.3.1 长压缩（running 持续超过 5s）兜底重检

```mermaid
sequenceDiagram
    participant C as CompactCoordinator
    participant S as SessionService
    participant B as AcpSessionBridge
    participant H as Harness

    Note over B,H: /compact 已派发，Harness 处于长压缩中（state=running）
    C->>S: 5s 兜底到期，读取会话状态=running
    C->>C: 不提前下发后续提示词；保持 AWAITING_COMPACT_IDLE<br/>延后重检兜底（受流程 TTL 约束）
    H-->>B: /compact 完成，state_update(idle)
    B->>B: 释放所有权，发出 prompt:complete，drain 队列
    B-->>S: session:status idling(promptCompleted)
    S-->>C: onSessionIdled 命中压缩流程
    C->>S: NodeSessionGate 内复核后 addMessage(后续提示词)
    C->>C: 从实际下发成功时刻启动完整 20s 活性观察
    S->>B: 后续提示词经 bridge 派发
    H-->>B: state_update(running)
    B-->>S: session:status running → 观察到活动，清理流程
```

> 长压缩路径下后续提示词不会在压缩期间提前进入会话消息流或控制器 `inputQueue`；若压缩期间节点再次被下游打回或用户手动重启，旧流程直接作废即可，不存在无法撤回的重复提示词。若 5s 兜底时 Harness 因极端拥塞尚未上报 `running` 而被读到 `idling`，后续迟到 `running` 可能提前结束观察（见 §6.2 风险表），但仍由后续 `idling` 的既有停滞检测兜底，不会永久挂起。

#### 5.3.2 人工接管/会话结束与流程清理

```mermaid
flowchart TD
    A[压缩流程活跃] --> B{会话结束/移除/受控关闭 或 节点终态/删除 或 新流程登记 或 TTL 到期}
    B -->|是| C[取消兜底/观察/TTL 定时器并移除流程]
    C --> D[记录带 flowId/instanceId/nodeId/sessionId 原因的清理日志]
    B -->|否| E[按阶段事件裁决表继续]
    D --> F[不再补发提示词、不再触发活性重试]
```

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| Bridge 竞态修复方式 | 仅把 `promptDispatching = true` 前移到 `captureCheckpoint` 之前 | 统一入队 + 同步获取派发所有权令牌的单消费者模型 | **选项 B（单消费者 + 令牌）** | 单一入口彻底消除所有并发调用 `adapter.prompt` 的路径（不只是压缩场景）；令牌确保旧周期迟到回调（状态边沿、RPC settle、定时器）不会释放新周期所有权，`stop/suspend` 清理也更简单 |
| ACP v2 无状态跃迁指令处理 | 合成一轮 `running→idle` 外部状态事件强制走现有边沿逻辑 | RPC 成功返回且宽限窗口内无状态跃迁时仅释放所有权并 drain 队列，不合成外部事件 | **选项 B（释放 + drain，不合成事件）** | 不歪曲 Agent 真实生命周期事件与契约语义；队列卡死问题已解决；上层压缩流程另有短超时兜底，正常长任务在 `running` 期间仍不设强杀上限 |
| 压缩与后续提示词下发策略 | 继续盲发两条消息，仅修 bridge 串行化 | 事件驱动两阶段下发（压缩 `idling` 触发后续提示词）+ 短超时兜底重检（`running` 时**不提前下发**） | **选项 B（两阶段 + 兜底重检）** | 不依赖 Harness 输入队列“恰好顺序执行”的不变量；压缩真正完成后才下发提示词，避免长压缩期间提前入队无法撤回（压缩期间再次打回/人工重启可完全作废旧流程）；短兜底只裁决本地无状态完成（`idling`）或延后重检（`running`/未就绪/resume 在途），并从实际下发时刻起算完整观察窗口，避免长压缩导致 Watchdog 截断误杀 |
| 主会话 assistant 输出活动信号获取方式 | 在 `SessionLifecycleSubscriber` 新增 `session:message` 订阅（实时解析所有会话消息） | 实时取消仅依赖既有 `session:status`（`running`/`requires_action`）；观察窗口超时前做一次只读 `AcpMessage` 补证查询（`{sessionId, createdAt}` 既有索引、`limit 1`、排除 `input`/子会话/`notice`/`compaction`） | **选项 B（补证查询）** | 工作流无人值守运行无 SSE 连接（`session:message` 仅前端 SSE 与 IM 投影器订阅），新增全局订阅会为全量会话消息引入反序列化/分发开销；补证查询仅在异常超时路径每流程执行一次，零高频成本且过滤口径可控 |
| 重试触发与 `NodeSessionGate` 关系 | 在持有节点会话闸门时直接调用 `scheduleInterruptionRetry` | 闸门内完成绑定复核并捕获当前 `executionEpoch`，**释放闸门后**调用 `scheduleInterruptionRetry({ trigger: 'IDLED', executionEpoch })` | **选项 B（释放闸门后调用）** | `NodeSessionGate` 基于 `KeyedMutex` 非重入，`scheduleInterruptionRetry` 内部会再次申请同节点闸门，闸门内调用会抛 `ReentrantLockError`；释放后调用仍由 `executionEpoch` 条件更新保证最终一致 |
| 配置应用门超时放行 | 门超时仍要求 `configApplyInFlight === 0` | 当前配置应用周期超时后置放行标记，仅豁免 `configApplyInFlight === 0` 检查，保留全部单派发所有权约束 | **选项 B（超时标记豁免）** | 保持 #762「超时只告警、永远不阻塞用户输入」契约，同时避免绕过 `tryStartDispatch` 产生第二条并发派发路径 |
| 压缩流程状态存储 | 持久化到 `workflowinstances.nodes` 或新建集合 | `agent-api` 进程内 `CompactCoordinator`（按 `sessionId` 单活） | **选项 B（进程内）** | 与 `agent-api` 单实例部署、既有进程内空闲等待器/中断重试等待器/原 `compactInFlight` 口径一致；无需迁移与跨服务同步；流程仅用于调度加速与抑制，进程重启后既有 `ended`/人工重启路径可兜底，不引入第二事实源 |
| 抑制压缩空闲的方式 | 保留单一 `compactInFlight` 布尔一次性消费 | 流程作用域分阶段判定（仅压缩轮次 `idling` 被消费，后续轮次正常停滞检测） | **选项 B（流程作用域）** | 解决“压缩完成空闲被吞导致无重试”的根因；布尔标记无法区分压缩轮次与后续提示词轮次的 `idling`，也无法承载待发提示词与活性观察 |
| 活性观察超时的补偿动作 | 补发一次续跑提示词 | 复用 `scheduleInterruptionRetry({ trigger: 'IDLED' })` | **选项 B（复用中断自动重试）** | 统一重试预算（10 次）与退避节奏，自带执行代次围栏/受控关闭拒绝/人工接管安全退出；`close → resume → 等空闲 → 补发` 能同时恢复卡死的 bridge 队列，不新增第二套续跑路径 |
| 契约变更方式 | 新增压缩流程查询/事件字段或 WS 事件 | 不改 GraphQL/WS 结构，仅内部行为修正与注释澄清 | **选项 B（无结构变更）** | 修复是可靠性行为修正，前端无需改动；内部流程状态不暴露避免双端排队/双事实源（对齐 #720/既有 `inputQueue` 口径） |
| 压缩流程 TTL 与定时器 | 沿用 5 分钟单一抑制 TTL | 短兜底 5s + 观察 20s + 安全 TTL 5min 三级 | **选项 B（分级超时）** | 异常可快速自动恢复（20s 量级而非 5 分钟）；长压缩/异常场景由安全 TTL 防泄漏；同时保留 `compact-suppression-expired` 类告警能力 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 `WorkflowOrchestrator` 返工/复工 hook、`WorkflowEngine` 节点会话闸门与执行代次围栏（Issue #923） | `WorkflowEngine` 整段转移（读最新实例→hook→代次 finalize→条件保存）持有 `NodeSessionGate`，压缩 `idling` 流程借该闸门等待落库完成后再复核最新节点状态/绑定；复用 `executionEpoch` 围栏触发既有重试；不改变状态机 |
| 依赖 | `SessionService.addMessage` / `resume` / `close` / `getSessionStatusRaw` 及 resume 在途门槛、`SessionLifecycleSubscriber` 的 `session:status`（`idling + promptCompleted`、`running`、`ended`、`removed`） | 事件驱动两阶段下发与实时活性观测的事件源；**不新增 `session:message` 订阅**；兜底需能只读判断会话 `resume` 是否仍在途，避免 `ended→resume` 异步改状态窗口误清理流程 |
| 依赖 | `AcpMessage` 既有只读模型与 `{sessionId, createdAt}` 索引 | 观察超时触发重试前一次只读补证查询主会话 assistant 输出（`direction=output`、`subagentId=null`、`createdAt > followUpDispatchedAt`、排除 `notice`/`compaction`，`limit 1`），零新增索引/字段/写入 |
| 依赖 | 既有 `InterruptRetryService.scheduleInterruptionRetry`、`session-idle-waiter`、受控关闭抑制与待办服务 | 观察超时/后续发送失败复用既有重试；必须在释放 `NodeSessionGate` 后调用并传入闸门内捕获的 `executionEpoch`；不新增重试字段与状态 |
| 依赖 | `agent-gear` `AcpSessionBridge` 的 checkpoint 捕获、配置应用门（#762 5s 超时放行）、ACP v1/v2 adapter 状态回调、`acp:message` 路由 | 串行派发改造位于 bridge 内部；配置门超时放行豁免 `configApplyInFlight===0` 但仍须走唯一所有权 `tryStartDispatch`，保持 #762 零回归、checkpoint 语义与 v1 兼容 |
| 约束 | **`agent-api` 单实例部署前提**（与 `transitionMutex`、中断重试等待器相同） | `CompactCoordinator` 内存流程与定时器仅单实例有效；若未来多副本部署需另行引入分布式协调，属于本期范围外 |
| 约束 | 控制器侧 `inputQueue` 为内存态、不落库不回流 | 保持既有 `inputQueue` 仅并发防重入口径；进程重启后输入队列丢失由平台待发队列/重试与既有会话恢复语义处理 |
| 约束 | 既有协议与契约形状不变化 | 不新增 WS 事件字段/事件名；`acp:session:state` 仅来自 Agent 真实上报，bridge 兜底不合成外部事件 |
| 约束 | 不新增索引/迁移；生产 `autoIndex=false` | 无数据库结构变更，无需迁移脚本；`AcpMessage` 补证查询复用既有 `{sessionId, createdAt}` 索引 |
| 约束 | `NodeSessionGate` 基于 `KeyedMutex` 不可重入；锁顺序固定「实例锁 → 节点会话闸门 → 会话命令串行」 | 闸门内不做 `scheduleInterruptionRetry`；`handleSessionIdled` 压缩流程路径先经协调器再进入闸门等待引擎落库；不持有实例锁跨等待 |
| 约束 | 时间参数需可调优（默认值在合理区间） | 建议常量：无状态宽限 1.5s、压缩短兜底 5s、活性观察 20s（15–30s 区间）、流程安全 TTL 5min；下游实现方案确定配置注入方式 |
| 风险 | 宽限窗口极短时出现“RPC 返回后才到达 running”的迟到状态 | 概率低；迟到状态按正常边沿处理，最坏与下一条派发交错时由上层活性观察/后续消息兜底；宽限窗口可按 Harness 调优 |
| 风险 | `agent-api` 进程在压缩流程中途重启 | 进程内流程丢失；节点已落库为 `RUNNING`/`REWORK`，由既有中断自动重试（`ended`/调度扫描）或人工重启恢复；不引入错误提示词补发 |
| 风险 | 5s 兜底读到 `idling` 但 Harness 因极端拥塞尚未上报 `running`（实际仍在压缩） | 后续提示词可能在压缩实际完成前进入会话消息流并由 bridge 串行排队/等待本地处理完成；迟到的压缩 `running` 可能提前结束观察，但不会永久挂起：后续 `idling` 仍由既有空闲停滞检测兜底，最坏消耗少量重试预算；该极端窗口仅影响异常拥塞场景 |
| 风险 | `ended→resume` 异步状态改写窗口被兜底误读为会话已结束 | 兜底读状态同时检查 `resume` 在途门槛（DB 仍为 `ended` 但 `resume` 尚未收到 `session:status connecting`），在途时按未就绪延后重检而非清理流程 |
| 风险 | 配置门超时后迟到的配置链失败/成功 | 超时仅放行输入派发不取消配置请求；配置链后续 settle 时清除放行标记并触发一次 `tryStartDispatch`，单派发所有权与队列顺序不受影响 |
| 风险 | 旧版 `agent-gear` 仍存在 `captureCheckpoint` 竞态 | 平台两阶段下发 + 短兜底减少背靠背并发概率；建议随发布升级 `agent-gear`，混合版本不破坏现有契约 |
| 风险 | 观察超时触发重试消耗既有 10 次预算 | 与既有停滞重试共用预算；正常场景活动即取消观察，不会额外消耗；频繁异常最终进入 `RETRY_FAILED` 与人工介入，符合“兜底必须可感知”规则 |

## 7. 非功能需求设计

### 7.1 性能

- 正常路径不增加额外网络往返：压缩指令与后续提示词仍各一次 `addMessage`；仅压缩流程登记、事件分支与定时器管理为内存操作。
- 后续提示词下发发生在压缩轮次 `idling` 事件处理路径上，不做轮询；兜底查询会话状态仅在异常/无状态跃迁路径按短兜底间隔重检（`running`/未就绪时延后重检，受 TTL 约束），不提前发送消息。
- 主会话 assistant 输出补证仅在活性观察超时触发重试前执行一次只读 `AcpMessage` 查询（`limit 1`，复用 `{sessionId, createdAt}` 索引），不新增 `session:message` 高频订阅或消息反序列化开销。
- 控制器 bridge 输入队列操作为 O(1) 入队/出队；所有权检查同步完成，不引入额外 await 或长任务阻塞事件循环。
- 压缩流程/令牌/定时器在结束、会话终止、`stop/suspend` 时全部清理；键按 session 粒度，避免长期条目泄漏与定时器持锁。

### 7.2 安全

- 无新增对外权限面；工作流转移、MCP 工具、自动化与人工操作的鉴权/只读工作区/控制器可用性校验保持既有规则。
- 压缩流程异步回调脱离请求 ALS 时还原目标实例系统工作区上下文；发送后续提示词与触发重试前复核实例未删除、节点绑定与状态、执行代次围栏，防止旧流程操作新会话或跨实例写入。
- `CompactFlow` 待发提示词仅在内存中保存并随流程清理；不写入日志正文（日志仅记录类型/长度/标识），不打印凭据、Token、消息正文或敏感头。
- 控制器 bridge 队列与令牌仅进程内状态，不新增网络输入面；`acp:message` 仍经既有 socket 鉴权与控制器路由。

### 7.3 可观测性

新增/调整结构化日志（pino 原生签名 `logger.<level>(obj, msg)`，错误进 `err` 字段，字段遵循 `contracts/observability.md`；不逐条消息开 span）：

| 事件字段 `event` | 级别 | 关键字段 | 说明 |
|---|---|---|---|
| `acp_v2_prompt_completed_without_state_transition` | info | `sessionId`、`dispatchId`、`graceMs` | ACP v2 RPC 成功但宽限内无状态跃迁，释放队列并记一次观测 |
| `acp_dispatch_started` / `acp_queue_length`（按需 debug） | debug | `sessionId`、`dispatchId`、`queueLength` | 高频派发细节走 debug，避免日志放大 |
| `compact-flow-registered` | info | `sessionId`、`instanceId`、`nodeId`、`flowId`、`kind` | 压缩流程登记（不记录提示词正文） |
| `compact-followup-dispatched` | info | `sessionId`、`instanceId`、`nodeId`、`flowId`、`phase`、`viaIdleFallback`、`followUpDispatchedAt` | 后续提示词成功下发（区分事件驱动/兜底） |
| `compact-idle-fallback` | info | `sessionId`、`flowId`、`sessionStatus`、`action`（dispatched/rescheduled/cleaned）、`deferredReason`（running/not_ready/resume_in_flight） | 短兜底到期裁决（`running`/未就绪延后重检，不提前下发） |
| `compact-followup-send-failed` | warn | `sessionId`、`instanceId`、`nodeId`、`flowId`、`err` | 后续提示词发送失败（释放闸门后触发重试的结果另记字段） |
| `compact-activity-observed` | info | `sessionId`、`workflowInstanceId`、`nodeId`、`flowId`、`source`（running/requires_action/assistant_output_proof） | 观察到工作迹象，取消观察 |
| `compact-watchdog-timeout` | warn/error | `sessionId`、`workflowInstanceId`、`nodeId`、`flowId`、`waitMs`、`proofQueryMs`、`retryAction` | 活性观察超时（已做 `AcpMessage` 补证且未命中），释放闸门后告警并触发既有重试；重试触发失败用 error |
| `compact-flow-cancelled` / `compact-flow-superseded` / `compact-flow-expired` | info | `sessionId`、`instanceId`、`nodeId`、`flowId`、`reason` | 流程清理审计 |
| `compact-suppression-expired`（保留语义） | warn | `sessionId`、`flowId` | 流程安全 TTL 到期仍未收敛，记录告警并清理（替代原 5 分钟盲目提示） |
| `acp_dispatch_released` / `acp_dispatch_stale_completion_ignored` | debug | `sessionId`、`dispatchId`、`reason` | 派发所有权释放/迟到回调忽略审计 |

- 关键告警口径：`compact-watchdog-timeout` 表示压缩后提示词未被 Agent 消费，记录后必须完成重试触发或清理；`compact-followup-send-failed`、`acp_dispatch_stale_completion_ignored` 用于发现围栏/生命周期缺口。
- 沿用既有 trace 上下文；`session:status` / `session:message` 高频通道不逐条开 span。

## 8. 项目结构（模块边界）

```text
packages/agent-controller/src/acp/
├── bridge.ts                # 输入 FIFO 队列、单派发所有权令牌、v1/v2 完成判定、v2 无状态跃迁宽限兜底、stop/suspend 清理
└── adapters/                # v1/v2 adapter 既有 prompt/state 语义不变（设计上不新增适配器能力）

servers/agent-api/src/services/workflow/
├── compact.ts               # 压缩流程协调器（登记/阶段裁决/兜底重检/活性观察/超时触发重试前 AcpMessage 补证/清理；由现有紧凑管线演进）
├── orchestrator.ts          # 返工/复工 hook 登记流程；handleSessionIdled 先流程裁决（先于无锁 DB 守卫）；ended/removed/状态活动事件接入
├── interrupt-retry.ts       # 既有中断自动重试：被观察超时/发送失败在释放 NodeSessionGate 后复用（无行为扩展）
├── node-session-gate.ts     # 既有节点会话闸门：串行异步后续提示词发送与引擎落库屏障
└── engine.ts / execution-fence.ts # 既有状态机与执行代次围栏（不改状态机）

servers/agent-api/src/services/
├── session.ts               # 既有会话服务：addMessage/resume/close/状态查询、resume 在途状态只读判断与命令准入
└── session-lifecycle-subscriber.ts # 既有 session:status 事件分发（不新增 session:message 订阅；assistant 输出由超时触发重试前 AcpMessage 补证）
```

> 本节只描述模块边界与职责；具体文件级新增/改动清单、配置注入方式与实现顺序由下游「实现方案」节点输出。

## 9. 测试策略（验证方向）

- **控制器单元方向**：`sendInput` 背靠背连发时 `adapter.prompt` 严格串行（`captureCheckpoint` 挂起期间第二条必须入队）；ACP v2 RPC 成功但无状态跃迁时宽限后释放并 drain；已进入 `running` 的长任务不被宽限提前释放；`handleStateUpdate` 同态幂等、`running` 边沿不释放所有权、`idle` 边沿先发事件后 drain；旧令牌迟到回调不释放新周期；配置应用门超时后仅跳过 `configApplyInFlight===0` 仍走单所有权派发并持续放行后续输入（#762 不回归）；`stop/suspend` 清理队列/定时器；v1 同步返回兼容。
- **平台单元方向**：压缩流程阶段状态机（正常 `idle` 触发、兜底 `running` 延后重检不提前下发、兜底 `idling` 直发、未就绪/resume 在途 `ended` 延后、后续 `idling` 停滞）、后续提示词至多一次下发、长压缩（15–24s）后不误触发 Watchdog、压缩轮次 `idling` 抑制与后续轮次 `idling` 恢复停滞检测、观察定时器从实际下发时刻起算完整窗口、`AcpMessage` 补证过滤（排除 input/子会话/notice/compaction）命中取消与未命中触发重试、`NodeSessionGate` 非重入（发送失败/观察超时均在释放闸门后调用 `scheduleInterruptionRetry` 并传捕获的 `executionEpoch`）、快速 `idling` 早于引擎落库时经闸门等待后复核、配置门超时放行、流程被新流程/结束/删除/TTL 清理、上下文与绑定校验拒绝过期流程。
- **并发时序与集成方向**：可控延迟下覆盖「`/compact` 与返工提示词背靠背到达」「Harness 无状态跃迁本地处理压缩」「长压缩超 5s 且在 20s 观察窗口内结束」「压缩后提示词丢失/队列卡死触发自动恢复」「压缩期间手动重启/再次打回/删除/会话关闭」「连续打回」「重试用尽转 RETRY_FAILED 与人工介入待办」「`ended→resume` 异步改写窗口兜底延后」；验证控制器 WS 事件与 `session:status` 顺序、跨版本混合部署场景、既有中断重试与无压缩/新会话路径无回归。
- 具体测试矩阵、用例落点、覆盖率与执行命令由下游「实现方案」节点展开。

## 10. 验收标准

- [ ] 控制器 bridge 同会话任意时刻至多一个在途 `adapter.prompt`，`captureCheckpoint` 期间背靠背输入排队不并发；ACP v2 无状态跃迁指令在宽限后释放队列并继续消费；正常长任务不会被误放行；配置门 5s 超时后输入仍可派发且不绕过单所有权（#762 零回归）。
- [ ] 节点返工/复工开启自动压缩时，压缩完成后才下发返工/继续提示词；长压缩（`running` 超过 5s）期间不提前下发后续提示词，压缩结束后再下发并从实际下发时刻起算完整 20s 观察窗口；压缩无状态跃迁、短兜底 `idling` 与 `ended→resume` 在途场景均能正确裁决且不丢失提示词。
- [ ] 后续提示词下发后无活动迹象超过观察窗口时，先做一次只读 `AcpMessage` 主会话输出补证（排除 input/子会话/notice/compaction），未命中才自动触发既有中断自动重试并记录告警；有活动迹象（实时 `running`/`requires_action` 或补证命中）时观察取消，不产生额外重试；重试用尽沿用既有 `RETRY_FAILED` 与人工介入待办。
- [ ] 重试触发均在释放 `NodeSessionGate` 后执行并携带闸门内捕获的 `executionEpoch`；极快压缩 `idling` 早于引擎落库到达时，流程先于无锁 DB 守卫被路由并在闸门等待落库完成后复核最新状态/绑定，不误丢弃或误清理。
- [ ] 压缩轮次结束的空闲仅被流程消费，不掩盖后续轮次的真实停滞；流程生命周期在会话结束（非 resume 在途）、删除、人工重启、再次打回、TTL 到期时清理且不向旧会话补发提示词。
- [ ] 不新增/修改 GraphQL schema、WS 事件载荷、`session:message` 订阅、数据库字段/索引/迁移与页面入口；无压缩、新会话、非工作流会话行为零回归。
- [ ] 结构化日志覆盖压缩登记/兜底重检/下发/观察/补证/超时/清理与 bridge 无状态跃迁兜底，字段遵循观测契约。
- [ ] 领域模型已同步更新（`docs/knowledges/domain/60-工作流/`、`50-会话与交互/`、`02-上下文地图.md`、`00-领域模型库-索引.md`）。
- [ ] 技术方案与领域模型同分支同 PR 提交。

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261229-workflow-compact-prompt-reliability.md]]
- 关联需求：[Deliay/z-agent-gear#946](https://github.com/Deliay/z-agent-gear/issues/946)
- 关联提案：[[20261227-feat-workflow-retry-restart-race.md]]（执行代次围栏与人工重启优先）、[[20261103-feat-workflow-node-interrupt-retry.md]]（中断自动重试）
- 开发规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 契约：`contracts/agent-session-websocket.md`、`contracts/workflow.graphql`、`contracts/observability.md`
- 领域模型：[[../../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../../knowledges/domain/02-上下文地图.md]]、[[../../../knowledges/domain/00-领域模型库-索引.md]]
