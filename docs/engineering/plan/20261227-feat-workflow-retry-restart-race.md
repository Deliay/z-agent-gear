---
description: 工作流节点自动重试与手动重启并发冲突修复（Issue #923）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：节点 executionEpoch 模型字段与执行围栏原语、NodeSessionGate 节点会话闸门、restart 两阶段作废/绑定与阶段二失败收敛、自动重试全链路条件 CAS/检查点/等待器按代次取消与 abandon 安全退出、SessionService 按会话命令串行与退场准入、retryExhausted/事件驱动 fail 锁内代次校验、restartNode 只读工作区前置拒绝、测试矩阵、数据模型与迁移执行顺序、上线单与计划期裁决
type: Permanent
tags: [工作流, 自动重试, 手动重启, executionEpoch, 并发围栏, 实现方案]
---

# 工作流节点自动重试与手动重启并发冲突修复 - 实现方案

**功能名称**：工作流节点自动重试与手动重启并发冲突修复（Issue #923）
**关联提案**：[[../proposals/20261227-feat-workflow-retry-restart-race.md]]
**关联 PRD**：[[../../product/draft/20261227-workflow-retry-restart-race.md]]
**关联 Issue**：[Deliay/z-agent-gear#923](https://github.com/Deliay/z-agent-gear/issues/923)
**计划版本**：v1.0
**创建日期**：2026-12-27
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261227-workflow-retry-restart-race`
**主 PR**：[Deliay/z-agent-gear#926](https://github.com/Deliay/z-agent-gear/pull/926)（base: `main`；上游 PRD、技术提案、契约注释与领域模型已随提交 `0048a737` 进入本分支；本实现方案、独立 API spec 与实现期改动随本分支同一 PR 追加）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/60-工作流/00-上下文概览.md`（Issue #923 口径与口径陷阱 #41）、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`（节点 `executionEpoch` 字段明细）与 `docs/knowledges/domain/00-领域模型库-索引.md`。本计划**不新增/不修改领域事实**；实现期只核对代码事实与领域模型一致性（节点 `executionEpoch` 默认 `0`、不暴露 GraphQL、无新索引/迁移；`Session` 状态机与上下文边界不变），若发现不一致以代码为准在同一 PR 回写修正，不新增独立领域模型提交。

> 本计划是已评审 [[../proposals/20261227-feat-workflow-retry-restart-race.md]]（技术提案 v1.0）与 [[../../product/draft/20261227-workflow-retry-restart-race.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、锁层级、API 语义、数据模型、状态机与检查点口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261227-feat-workflow-retry-restart-race-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/workflow-retry-restart-race.test.ts` 与 `workflow-retry-restart-race-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下六组改动：

1. **契约与运行时 schema（contract）**：`contracts/workflow.graphql` 的 `restartNode` 并发语义注释已由上游提交 `0048a737` 完成（仅注释、无结构变更）；本实现不新增/修改 GraphQL 字段、枚举、mutation 或错误码，`servers/agent-api/src/graphql/schemas/workflow.ts` 保持零改动并跑双写守卫回归。`executionEpoch` 仅内部持久化，不暴露 GraphQL。
2. **执行代次模型与围栏原语（backend）**：`WorkflowInstance.nodes[].executionEpoch`（`Number`，默认 `0`，存量缺失按 `0` 归一，无新索引/迁移）；新增纯规则模块 `execution-fence.ts`（代次归一/推进/快照过滤、`assertCurrent` 与 6 类 `abandon` 原因判定）、`node-session-gate.ts`（按 `(instanceId,nodeId)` 短临界区串行节点会话动作与重启切换，不跨等待空闲持有）、`session-command-fence.ts`（会话命令准入判定：active-retry / retire / workflow-bound 普通命令）。
3. **手动重启两阶段作废与绑定（backend）**：`WorkflowEngine.transition('restart')` 在实例锁 + 节点会话闸门内先持久化「阶段一：`executionEpoch+1`、清空 `retry*`、`retryCount=0`、旧 `sessionId` 解绑/退场、目标态/队列意图/新 `agentConfig`」，再关闭旧会话并创建新会话、阶段二条件绑定新 `sessionId`；`QUEUED` 重启阶段一后即受控关闭旧会话；阶段二新会话创建失败时持久化 `FAILED(SESSION_START_FAILED)`、清理孤儿会话、执行 `evaluateSlotRelease` 并锁外 `wake(controllerId)`，随后**向 GraphQL 调用方抛错**（不静默返回 `FAILED` 节点）。`WorkflowInstanceService.restartNode` 入口前置 `assertWorkspaceWritable(getWorkspaceContext())`。
4. **自动重试全链路代次围栏与安全退出（backend）**：`InterruptRetryService` / `InterruptRetryScheduler` / `WorkflowOrchestrator` 全链路携带并 CAS 校验 `executionEpoch` + `sessionId` + `status` + `retryPhase`（必要处含 `retryCount` 快照）；每个 CAS 条件更新原子推进代次，扫描快照不是权威；所有不匹配按 `abandon` 退出（取消按代次作用域的等待器、不写库、不重排、不转 `RETRY_FAILED`、不建待办）；业务失败仍按既有节奏重排/用尽。`retryExhausted` 与事件驱动 `fail`（`handleSessionRemoved`）通过引擎锁内条件转移入口校验 `expectedEpoch`/`expectedSessionId`，失配零写入、不抛未处理错误；`exhaustInterruptionRetry` 仅在转移实际生效后创建人工介入待办。
5. **会话命令串行与退场准入（backend）**：`SessionService` 将 `close` / `resume` / `addMessage`（及 `closeByResourceScope`）纳入 per-session 命令互斥；`close` 同步清理 `resumingSessions` 门槛并标记受控停止（TTL 仅短窗优化，持久 `executionEpoch` + `sessionId` 为权威）；工作流自动重试携带围栏的 `resume`/`addMessage`/`close` 在准入校验通过前不得 `clearControlledStop` 或 `publish('acp:resume')`；旧会话退场后迟到 `resume`/`addMessage` 准入拒绝且不下发控制器，含工作流节点绑定的普通 GraphQL 恢复/发消息同样拒绝（`close` 允许幂等收尾）。`armSessionIdleWaiter` 按 `(sessionId, executionEpoch)` 作用域登记，外部取消立即以取消态 settle Promise，避免永久挂起占用 scheduler 节点锁。
6. **测试与交付收口（qa / docs / 上线）**：按独立 API spec 落地 `API-WRR1~14`；补齐代次围栏/闸门/引擎/重试管线/会话/等待器/编排器/入口的单元与内存集成测试；`agent-web` 生产代码零改动（仅补 1 条错误路径回归测试锁住「重启失败不 toast.success、弹窗保持」），`admin-web` 零改动；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动审计；无新增迁移、索引、Redis 键、环境变量与基础设施配置；完成上线单与验收 checklist。

### 1.2 在范围

- **contract**：核对 `contracts/workflow.graphql` 已提交注释（不新增结构变更）；`contracts/observability.md` 零改动。
- **backend（`servers/agent-api`）**：模型子文档字段、执行围栏/闸门/会话准入原语、`session-idle-waiter` 代次作用域与取消结算、`SessionService` 命令互斥与退场准入、`WorkflowEngine` 两阶段重启/代次推进/条件保存/条件转移、`InterruptRetryService`/`InterruptRetryScheduler`/`WorkflowOrchestrator` 全链路围栏与检查点、`WorkflowInstanceService.restartNode` 只读工作区前置拒绝、`continuation` 换绑代次推进与防并发写、对应单元/集成测试与结构化日志。
- **frontend**：`apps/agent-web` 仅新增/更新回归测试，生产代码零改动；`apps/admin-web` 零改动。
- **infra / docs / qa**：本实现方案、独立 API 集成测试 spec、`tests/api` 新独立套件与既有 API/E2E 回归、领域模型实现期一致性复核（预期无 diff）。

### 1.3 不在范围

- **其它后端服务代码**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` **零改动**（审计见 §3.2.6）；不改控制器 Socket.IO 协议、会话 ACP 协议、资源进程域协议与 `Session` 生命周期状态机；不新增/修改 MCP 工具名与入参。
- **前端 `apps/admin-web`**：不消费 `contracts/workflow.graphql` 与工作流实例界面，零改动。`apps/agent-web` 不新增页面/按钮/状态词表/GraphQL 字段；`EditInstanceNodeDialog.tsx`、`WorkflowInstancePage.tsx`、`NodeDetailDrawer`、`status-matrix.ts` 等生产代码零改动（仅既有行为回归测试）。
- **业务语义与节奏**：不改变自动重试次数上限（10 次）、退避节奏（0/1/2/4/8/16/30/30/30/30 分钟）、等待空闲超时（5 分钟）与提示词内容；不改变节点状态机 `TRANSITIONS`（除 `restart` 内部两阶段实现收敛，源/目标集合不变）、`restartNode` 入参/返回结构与既有错误文案；不改变 `QUEUED` 操作边界/并发槽位/FIFO 规则。
- **分布式与部署形态**：不引入跨 `agent-api` 多副本分布式锁/执行租约，沿用 `agent-api` 单实例部署前提；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 不升级；无灰度开关与新增配置项。
- **数据迁移/回填**：不新增迁移、集合、索引或 Redis 键（生产 `autoIndex=false` 无新索引）；存量节点缺 `executionEpoch` 读取归一为 `0`，首次有效 CAS 写推进为 `1`，不做数据回填。
- **文档范围**：不修改已评审 PRD/技术提案正文（审核待确认 6 的 PRD 措辞优化不纳入本实现）；不修改 `AGENTS.md` 追加功能细目；不新增 L4 全栈 E2E 穷举用例（前端无生产改动，并发行为由后端单测与 API 集成覆盖，仅回归既有工作流 E2E 黄金路径）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约核对与模型字段<br/>contracts 注释确认 + workflow-instance executionEpoch<br/>模型单测先红"]
    P1["Phase 1 围栏/闸门/等待器/准入原语<br/>execution-fence + node-session-gate<br/>session-idle-waiter + session-command-fence<br/>纯函数/并发/取消单测先红"]
    P2["Phase 2 SessionService 命令串行与退场准入<br/>per-session 互斥 close/resume/addMessage<br/>close 清门槛/受控停止 + fenced 准入先于 clear/publish<br/>session 单测先红"]
    P3["Phase 3 WorkflowEngine 代次围栏与两阶段 restart<br/>epoch 推进/条件保存/条件转移<br/>restart 阶段一/阶段二/失败收敛<br/>queued 激活 + continuation 换绑代次<br/>engine/instance/continuation 单测先红"]
    P4["Phase 4 自动重试全链路与事件过滤<br/>interrupt-retry + scheduler + orchestrator<br/>排期/占位/管线/等待/清理/重排/用尽/取消<br/>checkpoint abandon 全部覆盖"]
    P5["Phase 5 QA 与交付收口<br/>API spec 落地 API-WRR1~14 + 全量回归<br/>前端 L1/L2 回归 + 既有 E2E 串行<br/>领域模型一致性复核 + 上线 checklist"]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P4
    P3 --> P4
    P2 --> P3
    P4 --> P5
    P3 --> P5
```

- **Phase 0（模型事实先行）**：`executionEpoch` 是后续所有 CAS/条件保存的持久化缰绳，先写 `models/workflow-instance.test.ts` 断言字段存在/默认 `0`/最小 `0`/既有队列字段与索引不回归，再改模型；契约注释已提交，跑 `schemas/workflow.test.ts` 与前后端 `graphql:check` 确认零漂移。
- **Phase 1（深模块原语）**：先写 `execution-fence.test.ts`、`node-session-gate.test.ts`、`session-idle-waiter.test.ts`（新结构化结果与按作用域取消）、`session-command-fence.test.ts` 锁定行为（RED），再实现纯规则/闸门/等待器/准入查询，避免把并发语义散落进引擎与会话服务。等待器旧 `Promise<boolean>` 断言按新结果对象同步迁移（旧 `true/false` 语义映射为 `idle`/`timeout|failed`，`cancel` → `cancelled`）。
- **Phase 2（会话命令层）**：先补 `session.test.ts` 的并发顺序/门槛清理/受控停止/准入先于 clear 与 publish 用例，再改 `session.ts`；确保非工作流会话路径零回归。
- **Phase 3（引擎核心）**：按 `engine.ts` 的 `restart` 特殊路径 → 通用转移代次推进与条件保存 → `transitionFenced`（retryExhausted/fail）→ `activateQueuedNodesLocked` 条件保存（并推进代次）→ `instance.ts` 只读入口 → `continuation.ts` 顺序实现；每切片先红后绿；条件保存适配 `engine.test.ts` 的 mock harness（必要时注入可断言的 store 适配器，保留全部既有用例语义）。
- **Phase 4（重试与事件）**：依赖 Phase 2/3。顺序：`interrupt-retry.ts` 全部 CAS/检查点与 `armSessionIdleWaiter` 新签名/结果 → `interrupt-retry-scheduler.ts` 传递快照代次 → `orchestrator.ts` 事件过滤与会话 hooks（retire/重启关闭与失败冒泡）→ 对应单测全绿。
- **Phase 5（QA 收口）**：先按独立 API spec 落地 `tests/api/src/agent-api/workflow-retry-restart-race.test.ts` + support；串行执行后端 build/lint/全量单测、前端 `graphql:check`/build/lint/unit/browser、`tests/api` 新套件 + 既有 `workflow-interrupt-retry.test.ts`/`workflow-manual-fail.test.ts`/`workflow-concurrency-queue.test.ts`/`workflow-resource-scope.test.ts`/`workflow.test.ts` 回归、既有 `tests/e2e/src/workflow.spec.ts` 与 `workflow-manual-fail.spec.ts` 串行回归（**API 与 E2E 禁止并行同一套服务**）；确认 `admin-api`/`controller-api`/`cloud-controller`/`agent-controller`/`admin-web` 零代码改动。
- **发布顺序（§7.1）**：无迁移；仅发布 `agent-api`（`executionEpoch` 字段与全链路代码同时上线），`agent-web` 无生产变更无需发布；按单实例滚动替换，不混跑新旧副本（旧副本不识别代次围栏，混跑窗口会重新暴露竞态）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts(x)` 一并更新；本文列出关键测试文件与覆盖点；接口语义/字段设计以提案 §3~§7 为准。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | 已完成（确认，无新增 diff） | 上游提交 `0048a737` 已为 `restartNode` 追加并发语义注释（手动重启优先于中断自动重试、旧会话退场、`retryCount` 复位/计划清空、不补写 `RETRY_FAILED`/待办、入参与错误文案不变）；核对与提案 §3.1 一致并保持结构不变。 | 提案 §3.1；PRD 功能点 1~4、兼容性 §7.3 |
| `contracts/observability.md` | 零改动 | 不新增字段字典/脱敏规则/频道；新增日志复用既有 `event`/`workflowInstanceId`/`nodeId`/`sessionId`/`executionEpoch`/`stage`/`reason`/`newExecutionEpoch`/`durationMs` 等 pino 字段，错误进 `err`。 | 提案 §5.6 / §7.3；`common-rules.md` 日志规范 |
| `servers/agent-api/src/graphql/schemas/workflow.ts` | 零改动 | `executionEpoch` 不暴露 GraphQL；不新增 `WorkflowNode` 字段、枚举值或 mutation；schema 与契约 SDL 保持既有结构一致。 | 提案 §3.1 / §4.1；PRD §7.3 |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 零改动（回归） | 既有双写守卫继续通过；不新增字段守卫（因无字段变化）。 | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts`、`apps/agent-web/src/graphql/generated/*` | 零改动 | 无新字段/类型，`restartNode` 响应结构不变（`retryCount`/`nextRetryAt` 由服务端真实状态驱动）；契约注释不改变 codegen 产物，跑 `graphql:check` 确认无漂移。 | 提案 §3.1 / §5.4；PRD §7.3 |
| 其它 `contracts/*.graphql` / `agent-controller-websocket.md` / `agent-session.graphql` | 零改动 | 不改控制器协议、ACP/会话协议、MCP 工具名/入参、资源进程域协议或任何 REST/内部协议。 | 提案 §1.3 / §6.2；PRD §7.3 |

**契约影响声明**：本次无任何对外/内部 API 结构性变更（仅 `contracts/workflow.graphql` 已有行为注释；无新字段/枚举/错误码/Breaking Change）；`executionEpoch` 为 `workflowinstances` 内部字段，不穿越服务边界；`Session` GraphQL 层无新增参数/错误码（退场拒绝复用既有 `session is ended` 等文案）。

### 3.2 backend

#### 3.2.1 agent-api 模型与配置（无迁移）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/workflow-instance.ts` | 修改 | 在 `instanceNodeSchema` 的中断重试字段区追加 `executionEpoch: { type: Number, default: 0, min: 0 }`；导出常量 `WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH = 0`（或由 `execution-fence.ts` 导出常量并在模型注释引用）；保持所有既有字段、默认值、枚举、索引（含 `nodes.nextRetryAt` partial）不变，**不新增任何索引**。 | 提案 §4.1 / §4.2；PRD §7.3；`docs/knowledges/domain/60-工作流/01-聚合与实体.md` |
| `servers/agent-api/src/models/workflow-instance.test.ts` | 修改 | 新增断言：节点 `executionEpoch` schema 路径存在、默认 `0`、`min: 0`；缺失字段原始文档按 `0` 归一由 `execution-fence` 单测锁定；既有节点队列字段/实例槽位字段/三条索引断言不回归；断言未新增索引（indexes 数量/名称集合不变）。 | 提案 §4.1 |
| `servers/agent-api/src/config/index.ts`、`servers/agent-api/src/index.ts`、`servers/agent-api/src/migrations/**` | 零改动 | 不新增配置项/环境变量/启动迁移；`NodeSessionGate`/`NodeExecutionFence` 为进程内单例模块与纯函数，无需启动注册；既有 `workflowOrchestrator.register()` / `interruptRetryScheduler.start()` 启动顺序不变；不新增集合/索引（生产 `autoIndex=false` 无需迁移）。 | 提案 §4.1 / §4.3 / §6.2；本计划裁决 C8 |

#### 3.2.2 agent-api 执行围栏、节点闸门与会话准入原语（新增深模块）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/execution-fence.ts` | 新增 | 纯函数/常量/类型（不 import `session.ts`/`engine.ts`，避免循环依赖）：① `normalizeExecutionEpoch(node)`：`Number.isInteger(value) && value >= 0 ? value : 0`（缺失/null/非法按 `0`）；② `nextExecutionEpoch(node)` / `advanceExecutionEpoch(node)`：单调 `+1`；③ `epochMatchFilter(expected)`：`0` 匹配 `{ $in: [0, null] }`（兼容存量缺失字段），`>0` 精确匹配；④ `AbandonReason = 'epoch_mismatch' \| 'session_changed' \| 'phase_changed' \| 'node_not_active' \| 'controlled_stop' \| 'instance_deleted'`；⑤ `FenceExpectation { executionEpoch:number; sessionId?: string \| null; statuses?: string[]; retryPhase?: string \| null; retryCount?: number; allowDeleted?: false }` 与 `evaluateNodeFence({instance, nodeId, expectation}): { ok:true; node } \| { ok:false; reason; currentEpoch?; currentSessionId? }`（顺序判定：实例缺失/已删 → `instance_deleted`；节点不在/状态非 `RUNNING`/`REWORK`（或 expectation 指定）→ `node_not_active`；归一 epoch 不等 → `epoch_mismatch`；`sessionId` 归一字符串/null 不等 → `session_changed`；`retryPhase` 不等 → `phase_changed`；`retryCount` 快照不等 → `phase_changed` 或独立非 abandon `skipped`（由调用方判定））；⑥ 条件更新 filter 构造 helper（`nodes: { $elemMatch: { nodeId, executionEpoch: epochMatchFilter(expectedEpoch), sessionId, status, retryPhase, ... } }`），所有 CAS 共用同一匹配构造，禁止调用方手写不一致条件；⑦ 日志字段构造 helper（仅白名单字段，不含消息正文/凭据）。 | 提案 §5.1 / §5.3 / §1.2；`docs/knowledges/domain/60-工作流/01-聚合与实体.md` |
| `servers/agent-api/src/services/workflow/node-session-gate.ts` | 新增 | 导出 `NodeSessionGate` 类与单例 `nodeSessionGate`：内部持有私有 `KeyedMutex`，`runExclusive(instanceId, nodeId, task)` 以 `node-session:${instanceId}:${nodeId}` 为 key 串行同一节点会话动作；用 AsyncLocalStorage/守卫标记同上下文重复取同一 key 立即抛结构化 re-entrant 错误（与 `KeyedMutex` 同口径，禁止嵌套自锁）；提供 `isHeld(instanceId,nodeId)` 仅调试/断言；任务等待超过阈值记录 `event: 'session-gate-conflict'` debug（字段 `workflowInstanceId`/`nodeId`/`waiterStage`）；**不提供跨等待空闲持锁能力**，调用方必须在短临界区使用并在需要时释放。 | 提案 §2.4 / §5.4 / §5.6 |
| `servers/agent-api/src/services/workflow/session-command-fence.ts` | 新增 | 会话命令准入判定器（独立模块供 `session.ts` 与测试使用；只读 `WorkflowInstance` 模型与 `execution-fence` 纯函数）：`SessionCommandFence` 三种模式：① `active-retry`（自动重试 `close`/`resume`/`addMessage`）：必须携带 `{ instanceId, nodeId, sessionId, executionEpoch, requireRetryPhase: 'RECONNECTING' }`，读取最新持久化实例（`deletedAt:null`），校验节点存在、epoch 匹配、当前 `sessionId` 匹配、状态 `RUNNING/REWORK`、`retryPhase === 'RECONNECTING'`；任一不满足返回 `{ allowed:false, reason: AbandonReason }` 且零写。② `retire`（工作流受控关闭旧会话：重启/去重/返工替换/完成）：携带 `{ instanceId, nodeId, oldSessionId, expectedEpoch }`，校验节点存在、当前 epoch 等于 `expectedEpoch`、节点当前 `sessionId` 为 `oldSessionId` 或 `null`（不得已是另一个新会话）且未删除；用于阶段一已解绑旧会话后的关旧会话；不要求状态为 `RUNNING`（覆盖 `DONE`/重启中/排队）。③ `workflow-bound`（无显式围栏的普通 GraphQL/内部 hook 命令）：仅当 `Session` 文档带 `workflowInstanceId`+`workflowNodeId` 时生效，`resume`/`addMessage` 要求对应节点未删除、状态 `RUNNING/REWORK` 且节点当前 `sessionId === sessionId`（旧退场会话拒绝）；`close` 永不被本模式拒绝（允许幂等收尾）；无 `workflowInstanceId` 的普通会话不查询、不拒绝（含托管 Bot）。另提供 `assertSessionCommandAdmitted(fence, action)` 返回判定结果（不抛业务错误），由 `session.ts` 映射为既有错误文案/结果。 | 提案 §3.3 / §5.4；审核待确认 4；本计划裁决 C4 |
| `servers/agent-api/src/services/workflow/execution-fence.test.ts` | 新增 | 覆盖缺失/null/0/负数/小数归一 `0`、`advance` 单调、`epochMatchFilter(0)` 兼容缺失与 0、`>0` 精确；`evaluateNodeFence` 六类原因矩阵（实例删除、节点缺失/状态非活跃、epoch 失配、session 变更/置空、phase 变化、retryCount 快照）；条件 filter 与 `retryCount:0` 兼容 `[0,null]`；不产生任何 DB 写。 | 提案 §5.1 / §5.3 |
| `servers/agent-api/src/services/workflow/node-session-gate.test.ts` | 新增 | 同 `(instanceId,nodeId)` 两个任务严格串行（顺序执行、不重叠）；不同 nodeId/instanceId 可并发；同上下文重入立即抛 re-entrant 错误不挂起；任务抛错释放锁下一任务可执行；等待耗时仅覆盖短任务、不持有跨外部 Promise 等待；debug 冲突日志字段正确且无敏感信息。 | 提案 §2.4 / §5.4 |
| `servers/agent-api/src/services/workflow/session-command-fence.test.ts` | 新增 | 三种模式准入矩阵：`active-retry` 通过/epoch 失配/session 变更/phase 变化/状态非 RUNNING|REWORK/实例删除；`retire` 通过（旧 session 仍绑定或已解绑 null）/拒绝（epoch 变化或节点已绑定其他新 session）；`workflow-bound` 对普通会话零查询不拦截、对活跃工作流会话 `resume`/`addMessage` 通过、对旧退场会话拒绝、对 `close` 放行、对 `DONE`/`FAILED` 节点旧会话拒绝；所有拒绝路径零 DB 写。 | 提案 §5.4；审核待确认 4 |

#### 3.2.3 agent-api 会话空闲等待器、SessionService 命令串行与退场

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/session-idle-waiter.ts` | 修改 | ① 等待器结果改为结构化 `type SessionIdleWaitResult = 'idle' \| 'failed' \| 'timeout' \| 'cancelled'`（`Promise<SessionIdleWaitResult>`），旧布尔语义映射：`true→idle`、`false→timeout/failed`；② `armSessionIdleWaiter({ sessionId, executionEpoch, timeoutMs, heartbeatMs? })`：按 `(sessionId, executionEpoch)` 作用域登记（Map key `${sessionId}:${executionEpoch}` 或二级 Map，同作用域重复布防先以 `cancelled` settle 旧 waiter）；IDLED 事件/心跳复核 DB 后 `idle`、removed/ended+error/心跳判失败 `failed`、超时 `timeout`；③ `cancel()` 必须立即 `settle(waiter, 'cancelled')`（清理 timer/Map/listener 并 resolve Promise），不得只置 `settled=true` 导致调用方永久挂起；④ 新增 `cancelSessionIdleWaiters(scope: { sessionId:string; executionEpoch?:number })`：按作用域取消（不传 epoch 取消该会话全部代次；传 epoch 仅取消该代次），每个 waiter 均以 `cancelled` settle；⑤ `clearAllSessionIdleWaiters()` 同样将所有 waiter 以 `cancelled` settle 后清理（测试/退出安全）；⑥ 保持 `unref`、事件最多一次/心跳兜底、close 引起的无 error ended 忽略等既有判据不退化。 | 提案 §5.3 / §5.4；审核待确认 3；本计划裁决 C3 |
| `servers/agent-api/src/services/session-idle-waiter.test.ts` | 修改 | 既有 T-IDLE1~... 断言迁移到结果对象；新增：`cancel()` 立即 resolve `'cancelled'` 且清理 timer/listener（不等到 timeout）；按作用域取消只影响指定 `(sessionId,epoch)`，不误伤同 session 新代次 waiter；重复布防同作用域旧 waiter 以 `'cancelled'` 结算；`clearAll` 以 `'cancelled'` 结算未决 Promise；timeout→`'timeout'`、ended/error/removed→`'failed'`、idle→`'idle'`；心跳与事件到达后无泄漏（waiters Map 空后注销 listener）。 | 提案 §5.4；审核待确认 3 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① 将 `resumeMutex` 扩展/重命名为 per-session 命令互斥 `sessionCommandMutex`（`KeyedMutex`，key=sessionId），`resume()`、`close()`、`addMessage()` 与 `closeByResourceScope()` 的主体统一在其 `runExclusive(id, ...)` 内执行；避免内部互调嵌套（如需复用抽取私有 unlocked 实现）；非工作流会话也获得同会话命令有序化。② `close()` 成功路径（含已 ended 幂等路径）清理 `this.resumingSessions.delete(id)`；按受控关闭语义标记 `markControlledStop(id, ttl)`（`opts?.markControlledStop === true` 或既有 `workflow` 受控关闭 reason `workflow_node_restart`/`workflow_node_done`/`workflow_node_rework`/`workflow_node_resume`/`workflow_interruption_retry`/`workflow_transition_rolled_back` 且 `suppressFallback` 时），保留 TTL 仅作短窗优化；③ 新增可选选项 `fence?: SessionCommandFence`（`close`/`resume`/`addMessage` 的第 3/4 可选参数，旧调用签名兼容）：进入互斥后、**任何 `clearControlledStop`/`markControlledStop`/`publish('acp:resume')`/写入 `AcpMessage`/`publish('session:message')`/`acp:stop` 之前**调用 `session-command-fence` 判定；`active-retry`/`retire` 拒绝时：`resume` 返回 `{ success:false, status: session?.status ?? 'ended', error: 'session is ended', fenced: true }`（或 `error` 既有文案 + 内部标记，供重试管线映射 `abandon`），`addMessage`/`close` 抛 `SessionCommandFencedError`（含 `reason`，不 publish）；④ `workflow-bound` 普通准入：`resume`/`addMessage` 不携带 fence 时，若 Session 有 `workflowInstanceId`+`workflowNodeId` 先判定退场/当前绑定，拒绝回归既有 `session is ended` / `{success:false,error:'session is ended'}`；**内部受控 hook 可信标志**：`addMessage` 可选 `options.trustedWorkflowHook`（仅 `WorkflowOrchestrator` 在持有节点会话闸门的引擎 hook 中创建/替换节点会话时传入，用于新会话尚未落库绑定时的首条提示词与 resume/rework 原会话操作）；`trustedWorkflowHook` 跳过 `workflow-bound` 校验但不跳过 per-session 互斥与显式 `fence` 校验；⑤ `resumeLocked` 中 `clearControlledStop(id)` 移动到准入判定之后（普通无 fence resume 在 read-only 校验后、幂等门槛前保持原语义；fenced resume 必须在 `publish('acp:resume')` 前通过检查；拒绝不得清除受控停止）；⑥ 旧会话退场后迟到 `acp:resume`/`acp:message` 拒绝时记录 `event:'stale-session-command-rejected-fence-broken'` 仅当应不可能受理的围栏击穿（如 fenced allow=true 但实际节点代次已变化后仍下发）error 级别；普通准入拒绝使用既有日志/ info 不回写节点。⑦ 新增并导出 `SessionCommandFencedError`（内部错误类，不暴露 GraphQL 新错误码）。⑧ 不修改 `Session` 归属字段与模型状态机；非工作流会话行为保持。 | 提案 §3.3 / §5.4 / §5.6；审核待确认 3/4；本计划裁决 C4 |
| `servers/agent-api/src/services/session.test.ts` | 修改（新增用例） | 覆盖：`close`/`resume`/`addMessage` 同一 session 以调用顺序串行（close 后迟到 resume 不 publish `acp:resume` 旧会话保持 ended；resume 在途 close 等待其完成再 stop）；`close` 清理 `resumingSessions` 门槛使后续显式 resume 不被误判 in-flight，并标记受控停止（`isControlledStop===true`）；fenced `resume`/`addMessage` 准入拒绝时零 `AcpMessage`/零 `publish('session:resume|message')` 且不清除 controlled stop；准入通过后正常 clearControlledStop + publish；`retire` 模式允许阶段一已解绑旧会话的受控 close；`trustedWorkflowHook` 允许新会话首条 prompt，普通旧会话 GraphQL `resume`/`addMessage` 被 `workflow-bound` 拒绝且 `close` 仍允许；无 workflow 字段普通会话零准入查询/行为不变；`closeByResourceScope` 与 resume 串行；既有 session 全部用例回归。 | 提案 §5.4；审核待确认 3/4 |

#### 3.2.4 agent-api 工作流引擎（代次推进、条件保存、两阶段 restart、条件转移、队列激活）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/engine.ts` | 修改 | ① `WorkflowNodeDoc` 追加 `executionEpoch?: number`；`EngineHooks` 追加 `onNodeRestartRetire?(instance,node,payload)`（排队重启阶段一后仅关闭旧会话，由 Orchestrator 注册）；`TransitionPayload` 保持既有字段，新增 `FencedRetryPayload { expectedEpoch:number; expectedSessionId:string \| null }`；② **代次推进**：通用 `apply` 对本次实际处理/级联的每个节点在执行状态变更/hook 前调用 `advanceExecutionEpoch(node)`（从归一 `0` 到 `1` 起单调递增；`complete`/`completeRework`/`reject`/`rework`/`resume`/`fail`/`resumeFailed` 及 FLAG/下游 `start` 各自一次）；`retryExhausted` 条件转移生效时推进；`activateQueuedNodesLocked` 对每个被激活/失败的节点推进（条件保存基于进入方法时快照 epoch）；`restart` 不使用通用 +1 而是阶段一显式一次推进（避免重复）；③ **节点会话闸门**：所有调用 `onNodeStart`/`onNodeRework`/`onNodeResume`/`onNodeDone`/`onNodeRestart`/`onNodeRestartRetire` 的会话侧副作用包裹在 `nodeSessionGate.runExclusive(instanceId,nodeId,...)` 短临界区；`restart` 在 `withInstanceLock` 内获取一次闸门覆盖阶段一+阶段二+关旧启新（hook 内不得再次取闸门，通过内部已持标记或直接调用非取锁 hook 路径；锁层级严格 `transitionMutex(instanceId) → nodeSessionGate(instanceId,nodeId)`，闸门内不得调用 `workflowEngine.transition`/`withInstanceLock`）；④ **条件保存（消除整文档覆盖）**：新增内部 `captureExecutionEpochSnapshot(instance)`（读入后记录每个节点归一 epoch）与 `saveInstanceWithFence(instance, snapshot, options)`：使用 `WorkflowInstance.updateOne`/`findOneAndUpdate`（filter：`_id`、`deletedAt:null`、对快照中每个节点 `$and` `{ nodes: { $elemMatch: { nodeId, executionEpoch: epochMatchFilter(snapshotEpoch) } } }`（或等价 `nodes` 整体替换条件），原子 `$set` 本次落库的顶层字段与 `nodes` 数组（含 `executionEpoch`/重试/会话/槽位/队列/黑板/lastNode/finishedAt））；`modifiedCount===0` 时视为检测到并发代次变化：回滚 `attempts`、`cleanupOrphanSessions`，重新 `findById` 读取最新文档并重新评估（条件转移返回 `abandoned`；普通人工转移最多 `ENGINE_FENCE_RETRY_MAX=3` 次，重评估前清理本次新建孤儿会话/回滚槽位队列，禁止旧内存快照覆盖）；通用 `complete`/`completeRework` 中 `advanceDownstreams` 后中间 `save()` 与最终 save 均使用条件保存且仅写本次实际变更路径（保持单次/分段落库语义与既有 onNodeDone 顺序）；保留 `evaluateSlotRelease` 在两次保存前执行并记录 wake，锁外 `flushEffects` 唤醒不变；⑤ **两阶段 restart 特殊路径**（在 `transitionUnlocked` 中 event==='restart' 分流，源状态仍校验 `TRANSITIONS.restart.from`）：获取节点会话闸门后重读最新文档；AI 节点先按既有 `gateControlledNode` 取得 `INHERIT/ACQUIRED/QUEUED` 并记录 `attempts`；计算 `targetStatus=resolveRestartTargetStatus`；**阶段一** 在内存构造新值并 `saveInstanceWithFence` 条件写入（节点：`executionEpoch=normalizedOld+1`、`retryCount=0`、清 `nextRetryAt/retryPhase/retryDeadlineAt/retryTrigger`、`failInfo=null`、`rejectInfo=null`、解绑 `sessionId=null/undefined`、状态 `QUEUED` 或 `targetStatus`、清/设 `queuedAt/queueIntent/queueTargetStatus/queueReworkReason/queueReworkFromNodeId`、更新 `agentConfig` 若 payload 传入、保留 `startedAt`；实例：槽位/队列字段同步、`lastNodeName/Status`；filter 要求节点 epoch 仍为旧快照；失败则回滚 attempts/清理并按上条重新评估（人工重启优先不写旧代次））；阶段一成功后任何旧自动重试 CAS/事件必然失配。**队列分支**：调用 `onNodeRestartRetire` 受控关闭旧会话（retire fence：`expectedEpoch=新代次`、`oldSessionId`，best-effort 关闭失败仅 warn 不影响返回；排空完锁后返回 `QUEUED` 节点，重试进度/旧会话已退场）；**直接执行分支**：调用 `onNodeRestart`（关闭旧会话 best-effort + 以 `node.agentConfig` 创建新会话；新会话失败时 Orchestrator 抛错）→ 成功则**阶段二**条件更新 filter `_id/deletedAt:null/nodes.$elemMatch{nodeId, executionEpoch:新代次, sessionId:null, status:targetStatus}`，`$set` `sessionId=新会话 id`、`status=targetStatus`、`lastNodeName/Status`、清空重试/队列字段等（不再递增代次；同一 restart 生命周期一次推进）；若 `modifiedCount===0`（极端并发）：best-effort 关闭新会话孤儿、不覆盖新状态、重读按最新代次收敛（记录 warn；若最新节点已非本次目标则抛可读冲突/让上层返回；不得绑定交叉）；**阶段二新会话创建失败**：在原异常捕获中设置节点 `status='FAILED'`、`failInfo={ reason: sanitizeActivationFailureReason(err) 或可读错误信息, source:'SESSION_START_FAILED', at:now }`、`sessionId=null/undefined`、清重试与队列字段、`commit?`（确保 `rejectInfo=null`、`retryCount=0`），调用 `cleanupOrphanSessions` 清理本次新建会话（按 sessionsBefore 与 DB 复核），调用 `this.evaluateSlotRelease(instance)`（无其他活跃受控 AI 节点则释放 `concurrencySlotHeld=false`/`concurrencySlotAcquiredAt=null` 并 `recordWake(controllerId)`；有排队节点按内部排空规则），`saveInstanceWithFence` 以 `executionEpoch=新代次` 条件落库 `FAILED`，然后 **重新抛出原始创建错误**（GraphQL mutation 返回错误、前端弹窗展示错误且不 toast 成功；不得静默返回 `FAILED` 节点、不得回退旧代次/旧会话/旧自动重试）；`withInstanceLock` 的 `finally/flushEffects` 锁外 `wake(controllerId)` 与必要 `scheduleSiblingDrain`；⑥ **非 AI 节点 restart**：HUMAN/FLAG 走通用路径推进代次/复位重试/设置状态，无会话 hook；⑦ **条件转移入口**：新增 `transitionFenced(instanceId,nodeId,event:'fail'\|'retryExhausted',payload:FencedRetryPayload & TransitionPayload): Promise<{ applied:true; node:WorkflowNodeDoc } \| { applied:false; reason:AbandonReason }>`：在 `withInstanceLock` + `transitionUnlocked` 内加载最新实例/节点，**在 `transitionMutex` 锁内**用 `evaluateNodeFence` 校验 `expectedEpoch`、`expectedSessionId`、状态 `RUNNING/REWORK`；失配直接返回 `{applied:false, reason}`（零写、不抛错、记录 `retry-abandoned-fenced` 对应 stage），命中后走条件 `apply` 并推进代次/条件保存返回 `applied:true`；既有 `transition` 签名与行为保持（人工 `fail` 等无 expected 参数不经过此入口）；⑧ `cleanupOrphanSessions`/`rollbackActivationAttempts` 保持并适配条件保存失败路径；`onNodesTransitioned`/`onWorkflowFinished` 仅在真实落库成功后触发。 | 提案 §4.2 / §5.2 / §5.5；审核待确认 1/2；本计划裁决 C1/C2/C6 |
| `servers/agent-api/src/services/workflow/engine.test.ts` | 修改（新增用例） | 更新 mock harness 以支持条件保存/条件更新与失败模拟（保留 E1~E26、E-ATOM*、T-ENG*、T-WCQ-ENG* 全部既有语义）；新增断言：各事件与级联节点 epoch 单调推进、缺失归一 0；条件保存 filter 包含快照 epoch、并发检测后重评估/清理孤儿不覆盖新代次；`transitionFenced` 命中应用/失配零写入返回 `{applied:false}` 且不抛、六类原因（锁内检查含延迟重试窗口）；restart 阶段一先落库（epoch+1/清调度/unbind/retryCount0/新 config/queue 意图）再关旧启新；阶段二仅在新代次条件绑定新 sessionId；排队 restart 只关旧不建新、出队按新 config 建新会话；阶段二新会话失败持久化 `FAILED(SESSION_START_FAILED)`、清理孤儿、`evaluateSlotRelease` + 锁外 wake、仍抛错（GraphQL 可感知），不回退旧 epoch/旧 session；restart 关闭旧会话失败仅 warn 不阻断新会话；restart 阶段二条件冲突清理新会话不交叉绑定；HUMAN/FLAG restart 无会话副作用；`activateQueuedNodesLocked` 推进代次且条件保存。 | 提案 §5.2 / §5.5；审核待确认 1/2 |
| `servers/agent-api/src/services/workflow/engine-multi-hook.test.ts` | 修改（适配） | 既有 hook 多监听语义保留；补充不传 `onNodeRestartRetire` 时/传时调用顺序与新 hook 不重复取闸门回归；mock 文档补齐 `executionEpoch`。 | 提案 §5.2 / §5.5 |
| `servers/agent-api/src/services/workflow/instance.ts` | 修改 | `restartNode` 方法入口最前（归属查询之前或紧随 `assertWorkspaceWritable` 在读取/状态机/控制器能力探测/闸门占槽之前）调用 `assertWorkspaceWritable(getWorkspaceContext())`，与 `instantiate`/`completeHumanNode`/`rejectNode` 口径对齐，确保全局只读工作区 `global workspace is read-only` 零副作用拒绝；其余归属、删除态、节点存在、`resolveInstanceUnavailableReason`、非 AI 忽略 `agentConfig`、`getAvailableServerTypes` 校验与错误文案逐字不变；`restartNode` 仍调用 `workflowEngine.transition(...,'restart',{agentConfig})`，阶段二失败由引擎抛错原样冒泡 GraphQL；`updateNode`/`deleteInstance`/`failNode` 等既有路径语义不变（`deleteInstance` 删除后 `deletedAt` 使旧重试/准入自然失效，无需额外代次写入）。 | 提案 §3.3 / §5.2；审核待确认 2/5；本计划裁决 C2/C5 |
| `servers/agent-api/src/services/workflow/instance.test.ts` | 修改（新增用例） | 新增：`restartNode` 在只读全局工作区先于读取/能力探测/引擎调用抛 `global workspace is read-only` 且零 DB 写/零会话命令/零 scheduler 调用；阶段二引擎抛错时 `restartNode` 原样抛错（不吞成节点成功）；既有归属/节点/不可用/AI 配置校验/错误文案用例回归。 | 提案 §3.3；审核待确认 2/5 |
| `servers/agent-api/src/services/workflow/continuation.ts` | 修改 | 接续换绑字段级 CAS：① 在实例锁内先获取受影响未完成节点的 `nodeSessionGate`（按 nodeId 稳定排序避免死锁；或按后续具体实现获取单节点短临界区），防止换绑 CAS 与在途自动重试字段级更新交错；② 对 `nodes.$[u]`（`status != 'DONE'`）清 sessionId/retry* 的同时**推进 `executionEpoch`**（聚合 pipeline 或等价条件更新：缺失归一 0 后 `+1`），使旧控制器上的在途自动重试 CAS 必然 `epoch_mismatch` 失配；CAS filter 保留 `controllerId` 旧值与 `deletedAt:null/finishedAt:null` 并校验受影响节点快照 epoch（若期间代次变化则按既有回滚 Worktree 并拒绝/重试，不覆盖新代次）；③ 后续 `ctx.transition(node.nodeId,'fail',{source:'CONTROLLER_UNAVAILABLE'})` 走新通用 epoch 推进，保持既有收敛；④ 排队节点重挂逻辑不改，出队激活在引擎内推进代次。 | 提案 §4.1 / §4.2 / §5.5；本计划裁决 C6 |
| `servers/agent-api/src/services/workflow/continuation.test.ts` | 修改（新增用例） | 换绑清空未完成节点 session/retry 时推进 executionEpoch（缺失节点按 0→1）；快照代次变化时不覆盖（CAS 失败保留原调度状态）；换绑后旧 epoch 自动重试 CAS 失配零写；既有接续/队列迁移/失败收敛回归。 | 提案 §5.5 |
| `servers/agent-api/src/services/workflow/tool-handlers.ts`、`compact.ts`、`pr-check-run-sync.ts`、`workflow-concurrency-scheduler.ts`、`workflow-concurrency-runtime.ts`、`resource-scope/platform-cleanup.ts` | 零改动（审计/回归） | `tool-handlers.ts` 的 `complete/reject/completeRework/fail/resumeFailed` 统一走 `workflowEngine.transition`，代次推进与条件保存自动覆盖（`resumeFailed` 人工接管推进代次并清重试，符合提案）；`compact.ts` 的 `addMessage` 走 `workflow-bound` 普通准入（作用于当前活跃节点会话，通过；repair 期间不受影响）；`pr-check-run-sync` 只读节点状态/重试字段无变化；`workflow-concurrency-(scheduler|runtime)` 的排队/槽位/激活协议不变，激活方法内部由引擎推进代次/条件保存，外部调用签名不变；`resource-scope/platform-cleanup` 调 `transition('fail')` 自动推进代次；均补必要回归断言，不改生产代码。 | 提案 §5.1 / §5.5；本计划裁决 C6 |

#### 3.2.5 agent-api 自动重试链路、调度器与 Orchestrator

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/interrupt-retry.ts` | 修改 | ① 引入 `RetryExecutionContext { instanceId; nodeId; sessionId:string\|null; executionEpoch:number; trigger; retryCount }` 与 `AbandonReason`；所有公开函数接受并校验代次快照：② `scheduleInterruptionRetry(args: { instanceId; nodeId; sessionId; trigger; expectedPhase?: null\|'RECONNECTING'; executionEpoch:number })`：在 `nodeSessionGate.runExclusive(instanceId,nodeId)` 短临界区内读取最新实例/节点并用 `evaluateNodeFence` 判定（实例已删→`instance_deleted`；节点缺失/状态非 RUNNING|REWORK→`node_not_active`；session 不匹配→`session_changed`；epoch 不匹配→`epoch_mismatch`；expectedPhase 与 retryPhase 不等→`phase_changed`；`retryCount` 快照不匹配→`phase_changed`/`skipped`），不匹配记录 `retry-schedule-skipped`（字段 `workflowInstanceId`/`nodeId`/`sessionId`/`expectedEpoch`/`stage`）并返回 `{ status: 'skipped' }` 零写；匹配后 `retryCount>=10` → 释放闸门后调用 `exhaustInterruptionRetry` 带 `expectedEpoch`/`sessionId`，仅转移生效返回 `{ status: 'exhausted' }`，失配返回 `{ status: 'abandoned' }`；否则条件 CAS `updateOne` filter 含 `_id/deletedAt:null/nodes.$elemMatch{nodeId, sessionId, status:{$in:[RUNNING,REWORK]}, executionEpoch: epochMatchFilter(expected), retryPhase: expectedPhase, retryCount: snapshot}`，`$set` `retryCount+1/nextRetryAt/retryPhase='SCHEDULED'/retryTrigger/retryDeadlineAt:null` 且 `$inc`（或 pipeline 归一+1）`executionEpoch` 推进；匹配失败零写返回 `{ status: 'skipped' }` 并记 `retry-schedule-skipped`；成功返回 `{ status: 'scheduled', executionEpoch: 新代次 }`；统一返回类型 `ScheduleRetryResult`（`status: 'scheduled'\|'exhausted'\|'skipped'\|'abandoned'`，`scheduled` 必带写入后的新代次），内部首次立即执行 `executeScheduledRetry(instanceId,nodeId,{executionEpoch:新代次})` 以排期结果为权威，并同步更新 scheduler/orchestrator/tests 的返回值消费；③ `executeScheduledRetry(instanceId,nodeId,expected:{executionEpoch:number})`：占位 CAS `SCHEDULED→RECONNECTING` filter 含 `deletedAt:null`、状态 `RUNNING/REWORK`、`retryPhase:'SCHEDULED'`、`nextRetryAt:{$lte:now}`、`sessionId`（允许 null 会话丢失）、`executionEpoch: epochMatchFilter(expected.executionEpoch)`；`$set retryPhase:'RECONNECTING'/retryDeadlineAt=now+5min` 且推进 `executionEpoch`；单赢家；失败零写直接返回（可 debug 日志）；成功后重读节点得到 `claimedEpoch=归一当前代次`、`sessionId`/`trigger`；若受控停止（`isControlledStop(sessionId)`）→ 在闸门内 `cancelInterruptionRetry({expectedEpoch:claimedEpoch,sessionId})` 并记 `retry-abandoned-fenced` reason `controlled_stop`；④ `runRetryPipeline(instance,node,sessionId,trigger,ctx)`：受控停止→`abandon(controlled_stop)`；在 `nodeSessionGate.runExclusive` 内做恢复前检查：`evaluateNodeFence` 期望 `executionEpoch=ctx.executionEpoch`/`sessionId`/状态/`retryPhase='RECONNECTING'`，失配取消该作用域等待器并 `abandon(reason)`（不 close/resume/不发消息）；通过后查 `getSessionStatusRaw`（缺失→业务失败 `retry`，仍须在闸门释放后由后续重排 CAS 校验代次）；非 `ended/disconnected` 时以 `fence:{mode:'active-retry',instanceId,nodeId,sessionId,executionEpoch:ctx.executionEpoch,requireRetryPhase:'RECONNECTING'}` 调用 `sessionService.close(...,{suppressFallback:true,reason:'workflow_interruption_retry',fence})`（准入拒绝→abandon，不记业务失败）；布防 `armSessionIdleWaiter({sessionId,executionEpoch:ctx.executionEpoch,timeoutMs:5min})`（必须在 resume 前，且在闸门内评估/记录）；读取 config 尽力而为；以同一 fence 调用 `sessionService.resume(...)`（准入拒绝/`fenced`→取消 waiter、abandon；`resumed.success===false`→取消 waiter、返回 `retry` 业务失败，仅在当前代次仍有效时重排，后续 CAS 决定）；释放闸门后 `await waiter.promise`；收到 `cancelled` → `abandon('epoch_mismatch'/'session_changed'/'controlled_stop'，由闸门复核给出原因)`（不写库、不重排、立即返回释放 scheduler 节点锁）；收到 `idle`/`timeout`/`failed` 后重新进入闸门复核 `evaluateNodeFence`（含 `retryPhase=RECONNECTING`、epoch/session/status/实例未删）：失配 → 取消/清理 waiter、`abandon(reason)`；若 `idle`：在闸门内调用 `sessionService.addMessage(sessionId,{direction:'input',type:'text',content:...}, undefined, { fence: active-retry ctx })`（准入拒绝→`abandon`，不发消息/不重排）；通过则返回 `success`；若 `timeout/failed`：返回 `retry`（由外层做代次条件重排）；⑤ `executeScheduledRetry` 外层：`success` → `clearRetrySchedule(instanceId,nodeId,sessionId,expectedEpoch)` 条件更新 filter 含 `nodeId/sessionId/retryPhase:'RECONNECTING'/executionEpoch:expectedClaimedEpoch`，`$set` 清 `retryPhase/nextRetryAt/retryDeadlineAt/retryTrigger`、保留 `retryCount`、推进 `executionEpoch`；若 modifiedCount 0 → 记 `retry-abandoned-fenced`（stage `clear`）并返回（不触碰新状态）；成功记 `retry-executed`（含 executionEpoch/durationMs）；`abandon` → 记录 `retry-abandoned-fenced`（字段 `workflowInstanceId/nodeId/sessionId/executionEpoch/stage/reason`；如果是人工接管导致可在 orchestrator/重启日志带 `newExecutionEpoch` 记 `retry-abandoned-manual-takeover`），若受控停止仅用匹配当前代次的 `cancelInterruptionRetry`，绝不重排；`retry` → 调用 `scheduleInterruptionRetry({..., expectedPhase:'RECONNECTING', executionEpoch:ctx.executionEpoch})`（业务失败重排 CAS；若返回 skipped/abandoned 记 `retry-reschedule-suppressed` reason，不写旧会话；若 `exhausted` 调 `exhaustInterruptionRetry` 并记 `retry-exhausted` 仅在转移生效）；业务失败判定只在代次/会话/阶段仍有效时进入；⑥ `cancelInterruptionRetry(args:{instanceId,nodeId,sessionId,executionEpoch?:number})`：在闸门内/短 CAS 中仅匹配当前 `sessionId`（与传入 `executionEpoch` 若提供）的节点，条件 `$set` 清调度字段+`retryCount=0` 并推进 `executionEpoch`；旧代次/新周期不匹配零写；不带 epoch 的既有受控调用（如资源域释放后按当前 session 找到节点）先读取当前 epoch 校验后 CAS，不误清新代次；⑦ `exhaustInterruptionRetry(args:{instanceId,nodeId,sessionId,retryCount,executionEpoch,attempt?})`：调用 `workflowEngine.transitionFenced(instanceId,nodeId,'retryExhausted',{expectedEpoch:executionEpoch,expectedSessionId:sessionId,reason})`；命中 re-entrant 锁错沿用 `runOutsideTransitionLock` 退避重试并保留原 `expectedEpoch`（延迟期间代次变化由锁内条件校验拒绝）；`applied:false` → 记 `retry-abandoned-fenced` stage `retry_exhausted`，**跳过创建人工介入待办并返回**（不抛未处理错误）；仅在 `applied:true` 后重读节点创建 `todoService.createWorkflowInterventionTodo`（保持既有字段/失败仅 warn）；⑧ 所有结构化日志按提案 §5.6 事件名/字段/级别（`retry-abandoned-fenced` info、`retry-schedule-skipped` info、`retry-send-fenced` info、`retry-reschedule-suppressed` info、`retry-abandoned-manual-takeover` info、`execution-fence-advanced` debug 由 engine/fence 可选记、`retry-exhausted` warn 等），pino 原生 `logger.<level>(obj,msg)`、无 `console`、无消息正文/凭据；⑨ 导出 `executeScheduledRetry`/`scheduleInterruptionRetry` 签名更新并同步 scheduler/orchestrator/tests。 | 提案 §5.1 / §5.3 / §5.4 / §5.6；审核待确认 1/3；本计划裁决 C1/C3/C6 |
| `servers/agent-api/src/services/workflow/interrupt-retry-scheduler.ts` | 修改 | 扫描 A/B 保持查询条件/limit/30s 周期/`KeyedMutex` 节点锁不变；`SchedulerNodeLike` 增加 `executionEpoch?:number`；命中 `SCHEDULED` 时调用 `executeScheduledRetry(instanceId,node.nodeId,{executionEpoch: normalizeExecutionEpoch(node)})`；命中 `RECONNECTING` 过期时调用 `scheduleInterruptionRetry({instanceId,nodeId,sessionId,trigger,expectedPhase:'RECONNECTING',executionEpoch:normalizeExecutionEpoch(node)})`（会话缺失 sessionId=null 亦携带快照代次）；扫描快照仅作入口，真正裁决仍由条件 CAS；`runGuarded` 日志 `retry-failed` 保持并确保处理 `abandon` 不报错；调度任务不得长时间持闸门（CAS 短临界区后立即释放，等待空闲在管线中不持闸门）。 | 提案 §2.3 / §5.3；本计划裁决 C6 |
| `servers/agent-api/src/services/workflow/interrupt-retry-scheduler.test.ts` | 修改 | 更新期望传入 `{executionEpoch}`；新增断言：扫描节点缺失 epoch 时传 `0`；SCHEDULED 快照 epoch 过期（mock execute 被调用但内部 CAS 跳过/或断言调用参数）不影响新代次；RECONNECTING 过期项传快照 epoch 触发条件重排；单条失败不阻断其余；既有扫描/并发/缓存回归。 | 提案 §5.3 |
| `servers/agent-api/src/services/workflow/orchestrator.ts` | 修改 | ① 会话事件入口统一过滤最新持久化状态与受控停止：`handleSessionEnded`/`handleSessionIdled`/`handleSessionRemoved` 读取实例后校验节点存在、`node.sessionId?.toString()===sessionId`、状态 `RUNNING/REWORK`、实例未删、`isControlledStop(sessionId)` 则 `cancelControlledSessionRetry`（传 `executionEpoch` 快照/当前）并 return；读取后捕获 `expectedEpoch=normalizeExecutionEpoch(node)` 传给 `scheduleInterruptionRetry({executionEpoch:expectedEpoch})`；旧会话迟到事件因 node.sessionId 已变/空直接忽略，不排期；② `handleSessionRemoved` 不再普通 `transition('fail')`：改为调用 `workflowEngine.transitionFenced(instanceId,nodeId,'fail',{expectedEpoch,expectedSessionId:sessionId,reason:'节点会话启动失败或运行中被移除，请人工介入后重启节点',source:'SESSION_START_FAILED'})`；`transitionOrDefer` 适配 `transitionFenced` 返回 `{applied:false}`（视为已 abandon，不重试、不抛错）与 re-entrant 锁错误延迟重试（`deferSessionFallback` 保留并重走带原 expectedEpoch/sessionId 的条件入口，延迟窗口内若手动重启已推进代次则锁内校验返回 abandon 零写）；`notifyFallbackExhausted` 对旧会话/节点不匹配不再创建待办（重读当前节点绑定校验，若旧 session 已非当前则 warn return）；③ `handleSessionStatusEvent` 受控 ended 调 `cancelControlledSessionRetry` 传当前节点 epoch；④ 会话 hooks：`closeNodeSession`/`restartNodeSession` 使用 `fence:{mode:'retire', instanceId,nodeId,oldSessionId,expectedEpoch: normalizeExecutionEpoch(node.executionEpoch)}` 关闭旧会话（受控关闭）；`restartNodeSession` 关闭旧会话改为 **best-effort**：catch 仅 `logger.warn({event:'restart-old-session-close-failed',...})` 并继续以新配置启动；新增 `retireNodeRestartSession(instance,node,payload)` 供 `onNodeRestartRetire` 排队重启使用：若 `node.sessionId` 存在且传旧 id（引擎阶段一已清内存 sessionId，可传 payload.retiredSessionId / 或保留旧 id 参数）以 retire fence 关闭，失败仅 warn；`startNodeSession`/`reworkNodeSession`/`resumeNodeSession` 内 `addMessage` 调用带 `{ trustedWorkflowHook: true }`（新会话首条 prompt / 同节点受控操作）；`startNodeSession` 不接受旧 session；`reworkNodeSession`/`resumeNodeSession` 对原会话 resume/addMessage 传 trusted hook（受控当前节点），引擎已持闸门/新代次；`endNodeSession` 关闭旧会话用 retire fence；`closeOrphanedSessions` 保持关闭泄漏清理（无需 admission 阻止，可带 trusted 或普通 close 允许）；`restartNodeSession` 新会话创建异常**向上抛出**原错误（不吞），由引擎阶段二失败收敛持久化 + 抛 GraphQL；若 `startNodeSession` 已创建 session 后 `addMessage` 失败，确保异常向上且引擎 `cleanupOrphanSessions` 能识别并关闭新建会话；⑤ `register()` 增加 `onNodeRestartRetire` hook 并保留既有 hooks；⑥ 无新增对外事件。 | 提案 §5.2 / §5.3 / §5.4；审核待确认 1/2/4 |
| `servers/agent-api/src/services/workflow/orchestrator.test.ts` | 修改（新增用例） | 新增：旧会话 `ended`/`idled`/`removed` 在节点 sessionId 变化或空/状态非活跃时不调用 schedule/transitionFenced（含携带迟到会话 token）；`handleSessionRemoved` 调用 `transitionFenced` 并传 expectedEpoch/expectedSessionId；延迟重试路径在 epoch 变化后返回 `applied:false` 零副作用/不建待办；受控 ended `cancelControlledSessionRetry` 带正确 epoch；`restartNodeSession` 关闭旧会话失败仅 warn 仍启动新会话；启动新会话失败异常冒泡；`retireNodeRestartSession` 仅关旧不建新且用 retire fence；hooks 的 `addMessage` trusted 标志/close retire fence；既有全部 orchestrator 用例适配新签名通过。 | 提案 §5.2 / §5.3 / §5.4；审核待确认 1/2 |
| `servers/agent-api/src/services/workflow/interrupt-retry.test.ts` | 修改（新增大量用例） | 适配 watcher 结果对象与函数签名（mock `workflowEngine.transitionFenced` 替代部分 transition、mock `nodeSessionGate`/fence? 使用真实 gate/fence 更好）；新增锁定 T-WRR-*：排期 CAS epoch 失配/会话变更/阶段变化/retryCount 快照变化零写且日志 `retry-schedule-skipped`；排期成功推进 epoch 且首次立即执行携带新 epoch；占位 CAS 失配零写/受控停止早退；管线恢复前检查失配不 close/resume/addMessage/不布防；等待器 `cancelled` 立即退出释放；等待期间 epoch 变化（手动重启）后 `idle`/`timeout`/`failed` 均按 abandon 不发送提示词不重排；发送前 fence 失配/会话命令准入拒绝不 addMessage 不重排；发送成功清理 CAS 失配不触碰新状态；业务失败（session missing/resume false/timeout）仍重排但仅当前代次，重排 CAS 失配记 suppressed 不写旧会话；会话丢失 null 仍计失败重排；用尽转 `transitionFenced` 传 expectedEpoch/session；`retryExhausted` 被拒绝/失配时**不建人工介入待办**、不抛未处理错误；re-entrant 延迟重试保留 expected 且期间 epoch 变化最终 abandon 不建待办；`cancelInterruptionRetry` 带旧 epoch 不清新周期；受控停止取消不清新代次；失败/异常路径旧会话零 resume/零消息；所有日志字段/事件与无敏感断言。 | 提案 §5.1 / §5.3 / §5.6；审核待确认 1/3 |
| `servers/agent-api/src/services/workflow/interrupt-retry-scheduler.test.ts` | 修改 | 见上（扫描快照代次、单条失败隔离、并发不重复执行、不持长闸门）；确保每轮扫描任务错误被 guard 捕获且不产生未处理 rejection。 | 提案 §5.3 |

#### 3.2.6 其它后端服务（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 管理后台不承载工作流实例执行/自动重试/会话恢复；不消费 `WorkflowNode.executionEpoch` 或工作流会话命令；无 admin 契约/内部 REST/集合/迁移变更。 |
| `servers/controller-api` | 零改动 | 仅按既有 Socket.IO 协议转发 `acp:stop`/`acp:resume`/`acp:start`、写 `session:status` 与控制器在线态；修复全部由 `agent-api` 执行围栏、会话命令准入与等待器取消完成；不新增命令字段/事件/协议版本，不修改会话归属字段；迟到事件在 `agent-api` 按持久化状态过滤。 |
| `servers/cloud-controller` | 零改动 | 云容器/工作负载/存储生命周期与工作流节点重试/重启并发裁决无交集；不新增路由/模型/迁移/配置；不改资源进程域协议。 |
| `packages/agent-controller`（`agent-gear`） | 零改动 | 不感知工作流节点 `executionEpoch`/重试/重启；控制器 WS 协议、ACP 会话协议与 CLI 子命令不变；无需升级客户端。 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/workflow/EditInstanceNodeDialog.tsx` | 零改动（审计） | 既有的 `await restartNode(...)` 成功后 `toast.success('节点「...」已重启')` 并关闭弹窗，catch 分支 `setError(...)` 保留弹窗的语义已满足 PRD §5；阶段二失败由后端抛 GraphQL 错误，弹窗走 catch 分支，不产生成功 toast。仅补回归测试锁住该行为（见下行）。 | 提案 §5.2；审核待确认 2；PRD §5 |
| `apps/agent-web/src/components/workflow/__tests__/EditInstanceNodeDialog.test.tsx` | 修改（仅测试） | 新增回归用例：`restartMode` 下 `restartNode` mutation reject（如 `new Error('节点会话启动失败')`）时弹窗保持打开、展示错误文案、`toast.success` 未被调用、按钮恢复可提交；成功路径既有「确认重启/关闭/toast」用例不回归（锁住后端阶段二抛错与前端交互一致）。 | 审核待确认 2；PRD §5 |
| `apps/agent-web/src/pages/WorkflowInstancePage.tsx`、`NodeDetailDrawer`、`WorkflowNodeTree`、`WorkflowGraphView`、`WorkflowAlertBanners`、`lib/status-matrix.ts` | 零改动（审计） | 页面已消费 `WorkflowNode.retryCount`/`nextRetryAt`/`status`/`sessionId` 与服务端最终状态；无新字段/状态/按钮，不新增重试进度组件；轮询/加载沿用既有 `loading && !data` 纪律；状态词表/颜色不变（PRD 明确不新增节点状态与配色）。 | 提案 §2.1 / §3.1 / §6.2；PRD §5/§7.3 |
| `apps/agent-web/src/graphql/workflow.ts`、`queries.ts`、`mutations.ts`、`types.ts`、`graphql/generated/**` | 零改动（校验） | 无 GraphQL 字段/枚举/响应结构变更；`contracts/workflow.graphql` 仅注释，无需 codegen 生成物变化；PRD 兼容性要求旧客户端零改动。执行 `pnpm --dir apps/agent-web run graphql:check` 与 `build` 确认零漂移。 | 提案 §3.1 / §6.2 |
| `apps/agent-web/src/pages/__tests__/WorkflowInstancePage.test.tsx`、`components/workflow/__tests__/WorkflowAlertBanners.ux.test.tsx`、`NodeDetailDrawer.*.test.*`、`WorkflowNodeTreeConstants.test.ts` | 零改动（回归） | 既有「手动重启后 retryCount 复位/失败横幅再次重启/重试进度文案」测试继续通过，作为前端展示回归防线；如发现与后端新状态字段不一致仅按真实契约更新测试夹具（不新增字段）。 | PRD §5；`frontend-testing-architecture.md` L2 |

#### 3.3.2 admin-web

| 文件 | 改动 | 内容 | 理由 |
|---|---|---|---|
| `apps/admin-web/**` | 零改动 | 管理后台不消费 `contracts/workflow.graphql`、无工作流实例/节点执行界面、无会话重试/重启入口；本次无 admin 契约或后端管理接口变更。 | 提案 §1.3；PRD §7.3 |

### 3.4 infra

| 项 | 改动 | 内容 | 说明 |
|---|---|---|---|
| 数据迁移/索引 | 零改动 | 不新增 `servers/agent-api/src/migrations/*` 文件、不在 `src/index.ts` 注册迁移；`workflowinstances` 不新增索引（现有 `nodes.nextRetryAt` partial 索引继续供扫描）；生产 `autoIndex=false` 下无 DDL。 | 提案 §4.1；本计划裁决 C8 |
| 环境变量/配置 | 零改动 | 不新增 env，不修改 `servers/agent-api/src/config/index.ts`；沿用既有 `MONGODB_URI`/`REDIS_URL` 等；无灰度开关。 | 提案 §6.2；§7.4 |
| Aspire / Docker / K8s / 部署产物 | 零改动（运维检查） | `aspire/**`、`deploy/k8s/**`、`deploy/images/**` 不改；发布前确认 `agent-api` 保持单实例部署（与 `transitionMutex`/`InterruptRetryScheduler`/进程内 `NodeSessionGate` 前提一致），不做多副本滚动混跑。 | 提案 §1.3 / §6.2 |
| 观测契约与共享观测包 | 零改动 | `contracts/observability.md`、`packages/observability/**` 及各服务副本零改动（不新增字段字典/频道/副本漂移）；日志使用现有 pino/字段与脱敏规则。 | 提案 §5.6 / §7.3；`common-rules.md` |
| Redis 键/缓存与外部服务 | 零改动 | 不新增 Redis 键/频道；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 不部署新版本；无需新增权限点/配额/端口。 | 提案 §4.3 / §6.2 |

### 3.5 qa

| 文件 / 套件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/workflow-retry-restart-race.test.ts` | 新增 | 按独立 API spec 落地 `API-WRR1~14`（正常重试回归、用尽+重启恢复、SCHEDULED 并发重启、resume 在途重启、等待空闲重启+迟到事件、发送提示词后重启、失败重排并发重启、用尽并发重启不写失败/待办、连续快速重启、新会话失败收敛+槽位释放唤醒、旧会话退场/命令准入/迟到事件、只读工作区/权限校验、存量缺失代次与跨重启持久化、槽位/多租户边界）；全部 `waitFor` 有界收敛、逐字错误断言、DB 事实断言、清理本用例夹具。 | 独立 spec；提案 §9 |
| `tests/api/src/agent-api/workflow-retry-restart-race-support.ts` | 新增 | 最薄夹具/helper（复用 `workflow-resource-scope-support.ts`/`workflow-concurrency-queue-support.ts` 既有 `gql`/fake controller/`setupActiveWorkflow`/`readWorkflowDoc`/`setWorkflowFields`/`waitFor`/`createTeamWorkspaceFixture` 等）：`ackAcpStart`/`ackAcpStartFailure`/`ackAcpResume`/`ackAcpResumeFailure`（配合 `FakeControllerOptions.autoAckAcp:false` 精确控制时序）、`publishSessionStatus`、`setSessionStatus`、`patchWorkflowNode`（仅 spec 白名单异常/存量夹具）、`readWorkflowNodeDb`、`countNodeFallowMessages`/`listInterventionTodos`、`waitWorkflowNode`；不新增第二套协议 mock。 | 独立 spec；`tests/api/AGENTS.md` |
| `tests/api/src/agent-api/workflow-interrupt-retry.test.ts`、`workflow-manual-fail.test.ts`、`workflow-concurrency-queue.test.ts`、`workflow-resource-scope.test.ts`、`workflow.test.ts`、`workflow-continuation.test.ts` | 既有回归（按需适配断言） | 既有中断重试/人工失败/并发排队/资源域/工作流/接续 API 套件全部通过；如依赖旧节点字段/旧等待器行为仅适配测试断言（不弱化语义）；确认无回归坏红。 | 提案 §9；PRD §3.3 无回归 |
| `servers/agent-api/src/**/*.test.ts` | 修改/新增 | 见 §3.2 各文件行；全量后端单测（Vitest）含新增 `execution-fence`/`node-session-gate`/`session-command-fence`/`session-idle-waiter`/engine/instance/continuation/session/orchestrator/interrupt-retry(-scheduler) 与既有回归；`no-console` 守卫通过。 | 提案 §9；`common-rules.md` |
| `apps/agent-web/**` 测试 | 修改 1 个测试文件 | `EditInstanceNodeDialog.test.tsx` 新增失败路径回归；执行 `graphql:check`、`build`、`lint`、`test:unit`、`test:browser`（既有全部通过）。 | §3.3；`frontend-rules.md` L1/L2 |
| `tests/e2e/src/workflow.spec.ts`、`workflow-manual-fail.spec.ts`、`workflow-continuation.spec.ts` | 既有回归（串行） | 回归既有工作流手动重启/立即失败/接续黄金路径（含编辑配置重启），不新增 E2E 穷举；**与 `tests/api` 严格串行、禁止并行同一套服务**。 | PRD §3.3；`common-rules.md` Test Pitfalls |
| 领域模型一致性复核 | 核对（预期无 diff） | 实现完成后核对 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md`、`00-领域模型库-索引.md` 与代码事实（字段默认 0、无 GraphQL 暴露、无新索引/迁移、`abandon` 6 原因与检查点）；如发现差异以代码为准在同一 PR 回写修正。 | `common-rules.md` Domain Model Sync；提案 §10 |
| 文档交付 | 本计划 + 独立 spec | 本文件与 [[20261227-feat-workflow-retry-restart-race-api-spec.md]] 提交到当前 feat 分支（主 PR #926 自动更新）；不新增 `AGENTS.md` 条目/手工索引。 | plan/AGENTS.md；PRD/提案同分支 |

### 3.6 常用命令参考

```bash
# 后端（agent-api）
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint
pnpm --dir servers/agent-api test -- run src/services/workflow/execution-fence.test.ts src/services/workflow/node-session-gate.test.ts src/services/workflow/session-command-fence.test.ts src/services/session-idle-waiter.test.ts
pnpm --dir servers/agent-api test -- run src/services/workflow/engine.test.ts src/services/workflow/instance.test.ts src/services/workflow/continuation.test.ts src/services/workflow/interrupt-retry.test.ts src/services/workflow/interrupt-retry-scheduler.test.ts src/services/workflow/orchestrator.test.ts src/services/session.test.ts
pnpm --dir servers/agent-api test

# 前端（无生产改动，仅 L1/L2 回归）
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 集成 API（先 Aspire 编排；不要与 E2E 并行同一套服务）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workflow-retry-restart-race.test.ts
pnpm --dir tests/api test -- run src/agent-api/workflow-interrupt-retry.test.ts src/agent-api/workflow-manual-fail.test.ts src/agent-api/workflow-concurrency-queue.test.ts src/agent-api/workflow-resource-scope.test.ts src/agent-api/workflow.test.ts src/agent-api/workflow-continuation.test.ts

# E2E 既有回归（与 API 串行）
pnpm --dir tests/e2e test -- src/workflow.spec.ts src/workflow-manual-fail.spec.ts src/workflow-continuation.spec.ts
```

## 4. TDD 与 DDD 落点

### 4.1 DDD 落点（限界上下文：`60-工作流`）

- **聚合与不变量**：`WorkflowInstance` 聚合根下 `nodes[]` 节点文档持有 `executionEpoch`（单调递增、缺省按 0 读）；`(nodeId, sessionId, executionEpoch)` 唯一标识一次节点执行归属。领域变更已由上游提案同步到 `docs/knowledges/domain/60-工作流/00-上下文概览.md`（Issue #923 口径/口径陷阱 #41）与 `01-聚合与实体.md`，本计划不新增领域概念或跨上下文边界。
- **深模块落点**：
  1. `NodeExecutionFence`（`execution-fence.ts`）：把「代次归一/推进/快照过滤/当前性判定/退出原因」收敛为纯函数与条件构造，所有自动重试与引擎转移复用同一围栏语义，不把代次比较分散到各调用点。
  2. `NodeSessionGate`（`node-session-gate.ts`）：以单一 `runExclusive(instanceId,nodeId,task)` 深接口串行节点会话动作；只保护短临界区，不持有空闲等待；调用方不感知内部 key/锁实现。
  3. `SessionCommandFence`（`session-command-fence.ts`）+ `SessionService` 命令互斥：把「会话命令有序 + 退场/代次准入」封装在会话命令层，重试管线只传用途明确的 fence 上下文，旧会话拒绝不依赖控制器顺序。
  4. `WorkflowEngine` 条件转移入口 `transitionFenced` 与条件保存 `saveInstanceWithFence`：把「在实例锁内校验代次、失配零写」收敛为引擎唯一入口，重试用尽与事件 fail 不再各自锁外先读后写；旧状态覆盖由持久 CAS 仲裁。
- **领域事件/集成边界**：不新增外部领域事件；`session:status ended/idled/removed` 仅作为触发入口，权威过滤仍在聚合持久化状态；`onNodesTransitioned` 等既有 hook 只在真实落库成功后触发。
- **日志口径**：结构化日志按 `contracts/observability.md` / 提案 §5.6，只做可检索事实，不进入领域模型文档。

### 4.2 TDD 落点（红-绿-重构）

每个 Phase 先写**行为断言**测试（RED）再写最少实现（GREEN），完成后重构提取重复条件构造/日志构造：

1. **模型与纯函数**：先写 `workflow-instance.test.ts` 字段默认/最小值/索引不变，再写 `execution-fence.test.ts` 六类原因与 filter 兼容；`node-session-gate.test.ts` 串行/重入/释放；`session-idle-waiter.test.ts` 作用域取消 resolve `'cancelled'`；`session-command-fence.test.ts` 三种准入模式。全部可在无真实服务下确定性运行（MongoMemory 或 mock 文档）。
2. **SessionService**：先在 `session.test.ts` 用受控 Promise 验证 `close`/`resume`/`addMessage` 顺序与「准入拒绝零 publish/零消息/不清 controlled stop」，再改 `session.ts`；非工作流既有用例保持 GREEN。
3. **引擎**：先在 `engine.test.ts` 断言阶段一先落库、阶段二条件绑定、阶段二失败持久化 `FAILED(SESSION_START_FAILED)` + `evaluateSlotRelease` + wake + 抛错、`transitionFenced` 失配零写不抛、条件保存冲突重评估清理孤儿、队列激活递增代次；先适配 mock store（模拟条件更新 `modifiedCount`）再实现；`instance.test.ts` 先写只读入口最前拒绝零副作用；`continuation.test.ts` 先写换绑推进代次/CAS 失败不覆盖。
4. **自动重试与事件**：先在 `interrupt-retry.test.ts` 用真实 `nodeSessionGate` + 模拟 `SessionService` 验证各检查点：排期/占位/恢复前/等待返回/发送前/清理/重排/用尽/取消；用可控 deferred waiter 验证 `cancelled` 立即退出与等待中 epoch 变化不发送；断言 abandon 不写库/不重排/不转失败/不建待办；`orchestrator.test.ts` 验证迟到事件零排期、`handleSessionRemoved` 走 `transitionFenced`、延迟重试代次失配 abandon、重启关旧失败仅 warn 继续、新会话失败异常冒泡；`interrupt-retry-scheduler.test.ts` 验证快照代次传递与单条失败隔离。
5. **集成（L3/L2）**：按独立 `workflow-retry-restart-race-api-spec.md` 实现真实服务 API 套件（先以 `API-WRR10` 新会话失败收敛 + `API-WRR8` 用尽并发等高风险场景示踪，再补齐其余）；`EditInstanceNodeDialog.test.tsx` 先写失败路径测试（现源码应已 GREEN 但作为回归锁定，若发现现有行为不符再最小修正，遵守前端生产零改动裁决）。

### 4.3 锁序与测试纪律

- 锁层级固定 `transitionMutex(instanceId)` → `nodeSessionGate(instanceId,nodeId)` → `sessionCommandMutex(sessionId)` → 控制器/Harness；`nodeSessionGate` 任务内不得再取 `transitionMutex`（`exhaustInterruptionRetry` 必须在释放闸门后调用引擎），`SessionService` 命令互斥内不得取引擎锁。
- 所有自动重试 DB CAS/条件更新与字段级写都在 `nodeSessionGate` 短临界区内执行；等待空闲不持闸门；重启在实例锁内一次性持闸门完成阶段一/阶段二。
- 不 mock 自己的围栏/等待器内部实现（优先真实 `execution-fence`/`node-session-gate`/`session-idle-waiter`），以减少测试与实现同错；仅 mock `SessionService`/模型/控制器边界。
- 测试不使用固定短 sleep 作为通过条件；异步收敛用 `waitFor`/可控 deferred；日志断言用 spy 捕获 pino 结构化对象（不抓 `console`；并保持 `no-console` 守卫 GREEN）。

## 5. 测试矩阵

| 层级/套件 | 文件 | 覆盖行为（关键断言） | 执行方式 |
|---|---|---|---|
| 后端单测·模型 | `models/workflow-instance.test.ts` | `executionEpoch` 默认 0/min 0；既有节点队列字段、槽位字段、3 条索引不变；无新增索引 | `pnpm --dir servers/agent-api test` |
| 后端单测·围栏原语 | `workflow/execution-fence.test.ts`、`node-session-gate.test.ts`、`session-command-fence.test.ts` | 归一/单调/epoch filter（0 兼容缺失）；6 类 abandon 原因；同节点闸门串行/不同节点并发/重入保护/异常释放；active-retry/retire/workflow-bound 准入与零写 | 同上 |
| 后端单测·等待器 | `services/session-idle-waiter.test.ts` | 作用域 `(sessionId,epoch)`；`cancel()`/作用域取消/clearAll 立即 resolve `'cancelled'` 并清理 timer/listener；重复布防取消旧；idle/failed/timeout 判据与心跳；无泄漏 | 同上 |
| 后端单测·会话服务 | `services/session.test.ts` | close/resume/addMessage（含 closeByResourceScope）per-session 串行；close 清 resuming 门槛 + 受控停止；fenced resume/addMessage/close 准入先于 clearControlledStop 与 publish，拒绝零命令；retire 关旧；trusted hook 新会话首条 prompt；workflow-bound 旧会话普通 resume/addMessage 拒绝、close 允许；普通会话不回归 | 同上 |
| 后端单测·引擎 | `workflow/engine.test.ts`、`engine-multi-hook.test.ts` | 全事件/级联代次推进；条件保存 filter/冲突重评估/孤儿清理；`transitionFenced` 命中/失配零写/不抛/延迟窗口锁内校验；restart 阶段一先落库/阶段二条件绑定/失败持久化 `FAILED(SESSION_START_FAILED)` + 孤儿清理 + 槽位释放 wake + 抛错；queued restart 只关旧/出队新建；多监听 hooks 兼容 | 同上 |
| 后端单测·入口/接续 | `workflow/instance.test.ts`、`workflow/continuation.test.ts` | `restartNode` 只读工作区最前拒绝零副作用；阶段二错误冒泡；换绑清 session/retry 时推进代次、CAS 失败不覆盖、旧代次重试失配 | 同上 |
| 后端单测·自动重试 | `workflow/interrupt-retry.test.ts`、`interrupt-retry-scheduler.test.ts`、`workflow/orchestrator.test.ts` | 排期/占位/恢复前/等待返回/发送前/清理/重排/用尽/取消全链路 epoch/session/phase/retryCount 校验；失配 abandon 零写、不重排、不转失败、不建待办；受控停止；`cancelled` 立即退出；等待期间重启后迟到 idle/timeout/failed 不发消息；旧会话事件零排期；`handleSessionRemoved` 锁内条件 fail；延迟重试代次失配零副作用；restart close best-effort/新会话失败冒泡；scheduler 快照代次/并发/失败隔离；结构化日志字段 | 同上 |
| 前端 L1 | `apps/agent-web` `graphql:check` + `build` | 契约注释无生成物漂移、无新字段；schema/operation 一致 | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| 前端 L2 unit | `apps/agent-web/src/components/workflow/__tests__/EditInstanceNodeDialog.test.tsx` + 既有 WorkflowInstancePage/NodeDetailDrawer/WorkflowAlertBanners/WorkflowNodeTreeConstants | restart 失败：错误展示、弹窗不关闭、无成功 toast、按钮恢复；既有手动重启 retryCount 复位/重试进度/失败横幅重启展示不回归 | `pnpm --dir apps/agent-web run test:unit` |
| 前端 L2 browser | 既有 workflow browser 套件 | 无布局/状态词表变更回归（不新增状态/组件） | `pnpm --dir apps/agent-web run test:browser` |
| L3 API 集成 | `tests/api/src/agent-api/workflow-retry-restart-race.test.ts` + support | `API-WRR1~14`（见独立 spec）：正常重试回归/用尽+重启恢复/SCHEDULED 并发重启/resume 在途重启/等待空闲重启+迟到事件/发送后重启/失败重排并发重启/用尽并发不写失败待办/连续快速重启/新会话失败收敛+槽位释放唤醒/旧会话退场命令准入+迟到事件/只读工作区权限校验/存量缺失 epoch+重启持久化/槽位与多租户边界 | `pnpm --dir tests/api test -- run src/agent-api/workflow-retry-restart-race.test.ts`（串行） |
| L3 API 回归 | 既有 `workflow-interrupt-retry.test.ts`、`workflow-manual-fail.test.ts`、`workflow-concurrency-queue.test.ts`、`workflow-resource-scope.test.ts`、`workflow.test.ts`、`workflow-continuation.test.ts` | 正常自动重试节奏/提示词/10 次用尽待办、手动失败语义、排队槽位、资源域、接续换绑不回归；断言适配新签名/新字段不弱化语义 | `pnpm --dir tests/api test -- run ...`（串行） |
| L4 E2E 回归 | `tests/e2e/src/workflow.spec.ts`、`workflow-manual-fail.spec.ts`、`workflow-continuation.spec.ts` | 既有工作流手动重启（编辑配置重启）/失败横幅重启/接续后重启黄金路径不回归；不新增 E2E 穷举 | `pnpm --dir tests/e2e test -- ...`（与 API 串行） |
| 静态与守卫 | 后端 `build`/`lint`/`no-console` 守卫；前端 `lint`/`build` | TypeScript strict、ESLint、无 console、无类型漂移、无未登记依赖 | 对应包命令 |

**测试矩阵与验收映射**：PRD G1/G3 与验收 1/2/3 → 引擎/重试/编排器单测 + `API-WRR3~9/11`；PRD G2/G4/G5 → restart 引擎单测 + `API-WRR4~6/9/10` + 前端 L2 回归；PRD 异常边界（新会话失败/连续重启/删除/离线/服务重启/无人工干预正常链路）→ `API-WRR1/2/8~10/12/13` + 既有异常回归；性能/安全/兼容性/可观测性 → 锁/准入/只读/多租户/日志单测 + `API-WRR12/14` + `contracts` 守卫。

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型增量（不改集合结构/索引）

| 集合 | 路径 | 字段 | 类型 | 默认/归一 | 说明 |
|---|---|---|---|---|---|
| `workflowinstances` | `nodes[]`（`WorkflowNode` 子文档） | `executionEpoch` | `Number` | 默认 `0`；存量缺失/null/非法读侧归一 `0`；`min: 0` 单调递增 | 节点执行代次。手动重启（阶段一）、自动重试排期/占位/清理/重排/取消、人工接管类转移（`complete`/`completeRework`/`reject`/`rework`/`resume`/`fail`/`resumeFailed`/`retryExhausted` 等）、队列激活与换绑时原子推进；每次自动重试字段级条件更新同时校验旧代次并推进新代次；不暴露 GraphQL；不新增索引。 |

- 既有 `sessionId` / `retryCount` / `nextRetryAt` / `retryPhase` / `retryDeadlineAt` / `retryTrigger` 字段语义不变，但所有写入路径均受 `executionEpoch` 围栏与实例锁/条件更新约束。
- **不新增集合、不新增索引、不新增 Redis 键、不新增环境变量**。`nodes.nextRetryAt` 既有 partial 索引继续服务扫描；`workflowinstances` 既有槽位/队列/claim 索引不变。
- 进程内对象（`nodeSessionGate`、等待器 Map、`resumingSessions`/`controlledStopSessions` 内存标记）不是数据真相源，重启后以 MongoDB 的 `executionEpoch`/`sessionId`/`retryPhase`/`status`/`deletedAt` 为权威。

### 6.2 迁移执行顺序

```mermaid
flowchart LR
    A["1. 模型字段声明<br/>models/workflow-instance.ts executionEpoch default 0"] --> B["2. 应用代码发布<br/>围栏/闸门/会话准入/引擎/重试全链路"]
    B --> C["3. 服务启动<br/>无新增迁移/索引；既有启动顺序不变"]
    C --> D["4. 运行期读侧兼容<br/>存量节点缺失按 0；首次 CAS 写入推进为 1"]
    D --> E["5. 验收核对<br/>无 DDL/无回填；重启后新代次/重试字段/会话持久有效"]
```

1. **无迁移脚本**：`executionEpoch` 为子文档可选字段，不需要 MongoDB 迁移/回填，不新增 `migrations/*` 与 `startup-migrations` 注册；生产 `autoIndex=false` 无索引变更。
2. **存量兼容**：`normalizeExecutionEpoch` 对缺失/null/非法返回 `0`；条件 filter 的 `epochMatchFilter(0)` 同时匹配 `0` 与字段缺失/null（Mongo `$in:[0,null]` 匹配缺失字段）；首次写操作（自动重试 CAS、人工转移、重启阶段一、换绑）推进到 `1` 或当前+1；历史进行中的 `SCHEDULED`/`RECONNECTING` 重试可按 `0` 继续，遇到人工重启/换绑后自动失配作废。
3. **启动顺序不变**：`agent-api` 既有启动流程（观测首行 import → 连接 Mongo → seed 内置模板 → 既有 `runMigrations`（无新增）→ 注册编排器 hooks / 启动调度器 → 监听）不增加步骤；`workflowOrchestrator.register()` 内注册新增 `onNodeRestartRetire` hook，不新增初始化入口。
4. **发布与回滚**：仅 `agent-api` 发布；无数据回滚脚本。回滚到旧镜像时旧版本不识别 `executionEpoch`（通常忽略/可能在全文档保存时清除该子字段），不回滚 `sessionId`/`retry*` 业务字段；重新发布新版本后缺失字段按 0 重新归一，旧版本竞态窗口恢复（功能回退）但无数据损坏；回滚窗口避免新旧副本混跑（单实例部署）。
5. **验收核对**：DB `workflowinstances` 无新索引（`listIndexes` 与发布前一致）；存量实例正常打开/继续重试；一次 `restartNode` 后旧 `SCHEDULED`/`RECONNECTING` 字段清空且新会话绑定、旧会话不再收到命令；进程重启后持久状态保持且旧等待器不存在（等待器进程内 Map 为空，旧 RECONNECTING 由扫描/兜底收敛）。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查（合并门禁）**
   - 后端 `pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api run lint && pnpm --dir servers/agent-api test` 全部通过（含新增 `execution-fence`/`node-session-gate`/`session-command-fence`/`session-idle-waiter`/engine/instance/continuation/session/orchestrator/interrupt-retry(-scheduler) 与 `no-console` 守卫）。
   - 前端 `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser` 通过（生产代码零改动，仅新增 `EditInstanceNodeDialog.test.tsx` 回归）。
   - `tests/api` 新增 `API-WRR1~14` 与既有工作流相关套件串行通过；`tests/e2e` 既有 `workflow.spec.ts`/`workflow-manual-fail.spec.ts`/`workflow-continuation.spec.ts` 串行通过（**API 与 E2E 不并行同一套服务**）。
   - 确认 `agent-api` 生产部署为**单实例**（无多副本/无新副本滚动混跑），`autoIndex=false` 下无新增索引/迁移；确认 `CONTROLLER_API`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL` 等既有配置正常；确认 `admin-api`/`controller-api`/`cloud-controller`/`agent-controller`/`admin-web` 无新版本发布。
2. **发布 `agent-api`**
   - 以单实例替换方式部署新镜像（无迁移步骤、无新启动脚本、无新环境变量）；确认启动日志正常：`workflowOrchestrator.register()` 注册成功、`interrupt-retry-scheduler` 启动日志、编排器 hooks 无异常；无 `no-console`/启动错误。
   - 确认 MongoDB `workflowinstances` 既有实例可读、`nodes.executionEpoch` 不必预置（存量读侧为 0）；`workflowinstances` 索引清单与发布前一致（无新增 DDL）。
3. **发布后验证（试点/低成本只读或测试工作区）**
   - 在测试控制器/测试工作流实例上：触发 AI 节点中断自动重试（待触发或执行中），点击/调用 `restartNode`；确认返回 `RUNNING`（或排队场景 `QUEUED` 目标正确）、旧会话收到受控停止且不再被 `acp:resume`/不收到提示词、新会话用最新配置启动、`retryCount=0`、`nextRetryAt=null`、无 `RETRY_FAILED`/人工介入待办；日志可检索 `retry-abandoned-fenced`/`retry-abandoned-manual-takeover`（info）。
   - 验证正常无人工干预的中断自动重试链路：`SCHEDULED`→`RECONNECTING`→`close`→`resume`→等待空闲→补发提示词→`retryCount` 递增/计划清空，10 次用尽转 `RETRY_FAILED` + 待办保持原行为；确认既有 T-WFIR 等 API 回归通过。
   - 验证只读全局工作区 `restartNode` 返回 `global workspace is read-only` 且 DB/会话无变化。
   - 验证并发槽位场景（控制器并发上限 1）：排队实例不受重启/作废影响，重启成功保持槽位不超发；重启新会话失败时节点 `FAILED(SESSION_START_FAILED)`、槽位释放并自动唤醒下一个排队实例、GraphQL 返回错误（前端弹窗不显示成功 toast）。
   - 观察一个业务周期：日志无持续增长的 `stale-session-command-rejected-fence-broken`（error）、`restart-old-session-close-failed` 持续告警；无旧会话 `acp:resume`/追加提示词；无重复/幽灵重试计划；确认 `retry-abandoned-fenced` 仅出现在真实人工接管/删除场景，非异常刷屏。
4. **回滚/结束**：发布后稳定观察无异常则结束；如需回滚按 §7.2 执行。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| `agent-api` 新版本异常（错误日志激增、重启失败、自动重试异常、会话命令拒绝误伤） | 单实例替换回滚 `agent-api` 镜像到上一版本（不执行任何数据库迁移/回滚脚本） | `executionEpoch` 为可选内部子字段，旧版本不读取；旧版本可能在整文档保存时忽略/清除该字段，无集合/索引/数据损坏风险；旧版本不提供 Issue #923 修复（并发竞态窗口恢复），但既有重试/重启语义与存量数据可用。回滚期间不要多副本混跑；若旧版本无法识别个别异常 `FAILED(SESSION_START_FAILED)` 已落库状态，人工按既有失败重启/接续入口处理；重新发布新版本后缺失代次按 0 继续。 |
| 前端 `agent-web` 异常 | 无需回滚生产（本次生产零改动）；如仅新增测试不影响部署；若后续联带发布前端，按常规静态资源回滚即可 | 后端接口/响应无结构变化，旧前端完全兼容（`retryCount`/`nextRetryAt`/状态为既有字段）。 |
| 误判/误拒绝会话命令（如 `active-retry`/`workflow-bound` 误拦活跃会话） | 紧急回滚 `agent-api`；回滚前可先通过日志定位 `SessionCommandFencedError`/`session is ended` 与 `reason`（`epoch_mismatch`/`session_changed`/`phase_changed`/`node_not_active`/`instance_deleted`）判断是否数据异常 | 无热开关（本计划不新增 env/配置）；回滚后旧行为恢复；若涉及错误落库的 `FAILED(SESSION_START_FAILED)`/旧 plan 字段，人工用既有重启/重试入口恢复，不写库脚本。 |
| 数据兼容/迁移 | 无需回滚迁移（无新增迁移/索引/集合/Redis 键/环境变量）；无需备份恢复 | 仅保留既有备份流程；如发现节点 `executionEpoch` 异常值（非整数/负值）读取归一 0，不回填。 |

### 7.3 监控告警

- **结构化日志事件（pino JSON，均由各模块 `logger.child({ component })` 输出，字段遵循 `contracts/observability.md`；不含消息正文、token、凭据、提示词/黑板内容）**：

| 事件字段 `event` | 级别 | 关键字段 | 触发/含义 |
|---|---|---|---|
| `retry-abandoned-fenced` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`executionEpoch`、`stage`、`reason`（`epoch_mismatch`/`session_changed`/`phase_changed`/`node_not_active`/`controlled_stop`/`instance_deleted`） | 自动重试检查点发现执行归属变化安全退出（不写库/不重排/不转失败/不建待办） |
| `retry-abandoned-manual-takeover` | info | 同上 + `newExecutionEpoch`、`durationMs`（等待类） | 人工重启/人工接管导致自动重试作废，用于区分正常恢复/人工接管/重试失败 |
| `retry-schedule-skipped` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`expectedEpoch`、`stage` | 排期/重排 CAS 未命中（phase/epoch/retryCount 不匹配）零写入 |
| `retry-send-fenced` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`executionEpoch`、`reason` | 发送提示词前围栏/会话命令准入判定失败，未下发消息 |
| `retry-reschedule-suppressed` | info | `workflowInstanceId`、`nodeId`、`sessionId`、`executionEpoch`、`reason` | 原应失败重排，但因人工接管/代次变化抑制，不重排旧会话 |
| `execution-fence-advanced` | debug | `workflowInstanceId`、`nodeId`、`newExecutionEpoch`、`cause` | 代次推进审计（高频细节 debug） |
| `session-gate-conflict` | debug | `workflowInstanceId`、`nodeId`、`waiterStage` | 节点会话闸门等待观测（不打印会话内容） |
| `restart-old-session-close-failed` | warn | `workflowInstanceId`、`nodeId`、`sessionId`、`err` | 手动重启关闭旧会话 best-effort 失败告警（新会话仍继续/失败按阶段二收敛） |
| `restart-session-start-failed` | warn | `workflowInstanceId`、`nodeId`、`newExecutionEpoch`、`err` | 阶段二创建新会话失败并落库 `FAILED(SESSION_START_FAILED)`（GraphQL 返回错误） |
| `stale-session-command-rejected-fence-broken` | error | `workflowInstanceId`、`nodeId`、`sessionId`、`executionEpoch`、`stage`、`err` | 关键告警：退场旧会话本应不可能被受理的命令却进入控制器（围栏击穿/缺口发现）；正常作废不触发 |
| `session-resume`/`session-close` 既有命令日志 + `session-command-fence` 拒绝（复用既有事件或 info） | info | `sessionId`、`reason`/`fenceMode` | 会话命令串行/准入拒绝；不泄露消息内容 |

- **建议告警口径（基于既有日志采集管道，不新增高基数指标/频道）**：
  - `stale-session-command-rejected-fence-broken`（error）任意出现 ≥1 立即告警/排障（实例/节点/代次/阶段在现场）。
  - `restart-old-session-close-failed` 与 `restart-session-start-failed`（warn）按实例/控制器短窗聚合，持续升高告警（关注控制器离线/能力配置/Harness 启动失败）。
  - `retry-abandoned-fenced`/`retry-abandoned-manual-takeover` 单节点短时间激增或 `retry-schedule-skipped` 大量出现时排障（可能批量人工操作或异常循环），但正常人工接管仅 info 不应作为错误告警。
  - 既有自动重试失败/用尽日志 `retry-failed`/`retry-exhausted`/`retry-exhausted-todo-failed` 保持告警面；若人工重启后仍出现该 node 的 `retry-exhausted`/人工介入待办，视为缺陷告警并核对 `executionEpoch`/`stage` 日志。
  - `session-gate-conflict` 长期高频（debug 采样/统计）提示可能长任务占闸门或会话命令慢，排查未释放闸门。
- **排障面**：GraphQL `WorkflowNode.retryCount`/`nextRetryAt`/`status`/`sessionId`、Mongo `workflowinstances.nodes[].executionEpoch/retryPhase/retryDeadlineAt/sessionId`、`sessions.status`/消息时间线、日志 `event` + `workflowInstanceId`/`nodeId`/`sessionId`/`executionEpoch`；不使用/不打印消息正文或凭据。

### 7.4 环境变量清单

| 变量 | 默认值 | 作用域 | 说明 |
|---|---|---|---|
| 无新增环境变量 | — | — | 本次不新增配置项、不修改 `config/index.ts`、不新增启动开关或灰度参数 |
| 既有变量（无需变更） | — | `servers/agent-api` | `MONGODB_URI`、`REDIS_URL`、`INTERNAL_API_TOKEN`、`CONTROLLER_API` 等既有部署配置保持；`autoIndex=false` 无新索引迁移步骤 |
| 部署约束（非变量） | — | `servers/agent-api` | `agent-api` 单实例部署前提（进程内 `transitionMutex`/`NodeSessionGate`/等待器）；发布时不得并行混跑新旧副本。 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以当前 feat 分支 `0048a737` 代码为准）

- **F1 契约与模型事实**：`contracts/workflow.graphql` 的 `restartNode` 并发语义注释已由 `0048a737` 添加（3 行注释，无结构变更），与提案 §3.1 一致；`servers/agent-api/src/models/workflow-instance.ts` 的 `instanceNodeSchema`（约 L82-L144）当前有 `retryCount`/`nextRetryAt`/`retryPhase`/`retryDeadlineAt`/`retryTrigger` 与 §882 队列字段，**无 `executionEpoch`**；`workflowInstanceSchema.index` 现有索引包含 `nodes.nextRetryAt` partial 与 §882 槽位/队列/claim 索引；`servers/agent-api/src/migrations` 最高编号为 `053`（`053-im-indexes`/`053-session-interaction-inbox-index`），本次无新迁移；`src/index.ts` 已注册 `workflowOrchestrator.register()`（约 L257）与 `interruptRetryScheduler.start()`（约 L405），无需新增启动点。
- **F2 引擎事实**：`services/workflow/engine.ts` 的 `TRANSITIONS.restart.from = ['RUNNING','REWORK','FAILED','RETRY_FAILED']`、`retryExhausted.from = ['RUNNING','REWORK']`、`fail.from = ['RUNNING','REWORK']`；`apply` 在 `restart` 分支直接调用 `gateControlledNode` → `runHookSequential('onNodeRestart',...)` 后由 `transitionUnlocked` 的 `instance.save()` 整文档保存（L817-L861 与 L431-L471）；`resetRetryState`/`clearRetrySchedule` 只改内存字段，无 epoch；`evaluateSlotRelease` 在 `complete`/`completeRework` 中间 save 与 `transitionUnlocked` 最终 save 前调用，已通过 `pendingEffectsStorage`/`flushEffects` 锁外 wake；`activateQueuedNodesLocked`（L870-L1044）当前直接修改节点/实例并 `instance.save()`，失败分支已结算 `FAILED(SESSION_START_FAILED)`/孤儿清理但仍走整文档保存；`withInstanceLock`/`transitionMutex` 及 `runDetached` 既有锁语义明确。
- **F3 重试与事件事实**：`services/workflow/interrupt-retry.ts` 的 `scheduleInterruptionRetry` 当前 CAS 只匹配 `nodeId/sessionId/status/retryPhase/retryCount`，无 epoch 且不推进；`executeScheduledRetry` 占位 CAS 只匹配 `status/retryPhase:'SCHEDULED'/nextRetryAt`；`runRetryPipeline` 顺序为 controlled stop → `getSessionStatusRaw` → 可选 `close` → `armSessionIdleWaiter(sessionId, timeoutMs)` → `loadNodeConfig` → `resume` → `await waiter.promise`（boolean）→ 读 DB 双校验 → `addMessage`；`clearRetrySchedule` 只匹配 `nodeId/sessionId/retryPhase:'RECONNECTING'`；`cancelInterruptionRetry` 只匹配 `nodeId/sessionId`；`exhaustInterruptionRetry` 用 `workflowEngine.transition(...,'retryExhausted',{reason})` 并在转移后无条件建 todo；`interrupt-retry-scheduler.ts` 扫描 A/B 仅读节点快照不含 epoch、`SchedulerNodeLike` 无 epoch、`runGuarded` 用 `KeyedMutex` 节点 key。
- **F4 等待器事实**：`services/session-idle-waiter.ts` 当前 `waiters: Map<sessionId, IdleWaiter>`（无 epoch）、`promise: Promise<boolean>`、`cancel()` 只置 `settled=true` 并清 timer/Map/listener，**不 resolve waiter.promise**（审核待确认 3 确认，必须修复）；同会话重复布防 settle 旧 waiter `false`；`clearAllSessionIdleWaiters` 只置位不 resolve；心跳/事件判据已有测试 `session-idle-waiter.test.ts`。
- **F5 会话命令事实**：`services/session.ts` 当前 `resumeMutex: KeyedMutex` 只被 `resume()` 使用（L269/L1762/L1768）；`close()`（L1896-L1972）未进入 `resumeMutex`、未清理 `resumingSessions`、未调用 `markControlledStop`（只有 `closeByResourceScope` L1980-L2003 调 `markControlledStop`）；`addMessage()`（L2563-L2662）无 per-session 互斥也无工作流准入；`resumeLocked` 在 read-only 检查后、幂等门槛前无条件 `clearControlledStop(id)`（L1814）后再 `publish('acp:resume')`；`Session` 模型有 `workflowInstanceId`/`workflowNodeId` 字段（`close()` L1936 已据此区分撤销 endpoint）；`SessionService` 目前不 import `WorkflowInstance`/workflow 模块，新增 `session-command-fence.ts` 需注意模块依赖方向（fence 只读模型与纯函数、不反向 import session 避免循环）。
- **F6 入口与接续事实**：`services/workflow/instance.ts` 的 `restartNode`（L992-L1028）当前入口直接 `findOne({_id,...actorFilter,deletedAt:null})`，**未调用 `assertWorkspaceWritable`**（对比 `instantiate` L253、`completeHumanNode` L920、`rejectNode` L962 已有；审核待确认 5 确认）；随后节点存在、不可用门、非 AI 忽略 config、`getAvailableServerTypes` 校验、`workflowEngine.transition(...,'restart',{agentConfig})`；`failNode` 先 engine 后 best-effort close；`continuation.ts` 换绑 CAS（L334-L360）直接 `WorkflowInstance.updateOne` 清未完成节点 `sessionId`/retry* 且未推进执行代次。
- **F7 Orchestrator 事实**：`services/workflow/orchestrator.ts` 的 `handleSessionEnded`/`handleSessionIdled`/`handleSessionRemoved` 已按 `nodes.sessionId` 查询并过滤状态 `RUNNING/REWORK`、受控停止已 `cancelControlledSessionRetry`；`handleSessionRemoved` 走 `transitionOrDefer(...,'fail',...)`（锁内 `workflowEngine.transition`，遇到 re-entrant 延迟 100/200/400ms 重试，无 epoch 条件校验）；`restartNodeSession`（L419-L440）当前先 `close` 旧会话（异常会冒泡失败）再 `startNodeSession`，`startNodeSession` 创建 session 后设置 `node.sessionId` 并 `addMessage`；`closeNodeSession`/`endNodeSession` 使用 `suppressFallback:true` 但无 fence；`register()` 注册 hooks 与 session 回调，无 `onNodeRestartRetire`。`orchestrator.test.ts`/`interrupt-retry.test.ts` 现有大量 mock 断言需同步新参数/新方法。
- **F8 前端事实**：`apps/agent-web/src/components/workflow/EditInstanceNodeDialog.tsx` 的 `handleSave` 在 `restartMode` 下 `await restartNode(...)` 成功才 `toast.success` + `onOpenChange(false)`，catch `setError(...)` 保持弹窗（与审核待确认 2 描述一致）；`WorkflowInstancePage.tsx` 及既有测试已消费 `retryCount`/`nextRetryAt`/`failInfo` 展示；`status-matrix.ts` 9 态含 `QUEUED` 无 `executionEpoch` 字段；无前端生产改动需求。`apps/admin-web` 不消费 workflow 契约。
- **F9 测试底座事实**：`tests/api/src/agent-api/workflow-resource-scope-support.ts` 提供 `registerFakeController`（支持 `autoAckAcp:false`、`initDelayMs` 等、`starts`/`resumes`/`stops`/`events`/`timeline`、`sessionToken`、`emitPromptStart/Complete`）、`setupActiveWorkflow`、`gql/gqlError/waitFor`、`readWorkflowDoc/setWorkflowFields`、`restartNode/failNode/completeHumanNode/rejectNode/continueWorkflowInstance`、`createTeamWorkspaceFixture`、`getDb/oid`；`workflow-concurrency-queue-support.ts` 提供 `createWorkflowWithNodes`/`aiNode`/`humanNode`/`queryWorkflowNode`/`waitWorkflowNodeStatus`/`setNodeFields`/`cleanupFixtures` 等；`tests/api` 串行且禁止与 `tests/e2e` 并行；`workflow-interrupt-retry.test.ts` 与 `workflow-manual-fail.test.ts` 已有真实 Redis `session:status` 发布与 DB 直写夹具先例可复用；`tests/api` 无现成完整 `executionEpoch` 断言套件，新增独立 spec/文件。

### 8.2 计划期裁决

| 编号 | 问题/差异 | 裁决 | 理由 |
|---|---|---|---|
| C1 | 审核待确认 1：`retryExhausted` 与事件驱动 `fail`（`handleSessionRemoved`）的锁外校验 TOCTOU 窗口与延迟重试期间状态变化 | **新增引擎条件转移入口 `transitionFenced(instanceId,nodeId,event:'fail'\|'retryExhausted',payload+expectedEpoch/expectedSessionId)`**：在 `withInstanceLock`/`transitionUnlocked` 的 `transitionMutex` 锁内用 `evaluateNodeFence` 校验 `expectedEpoch`/`expectedSessionId`/状态；失配返回 `{applied:false,reason}` 零写不抛错；`exhaustInterruptionRetry` 仅在 `applied:true` 后创建待办；`interrupt-retry-scheduler` 延迟重试保留原 expected 值，每次重新进入锁内校验；`orchestrator.transitionOrDefer` 延后重走条件入口并处理 `applied:false`（不重试不建待办）。 | 消除「释放闸门→获取实例锁」窗口内手动重启绑定新会话后被误转 `RETRY_FAILED`/`FAILED` 或建虚假待办；不改既有 `transition` 对外语义，人工 `fail`/`MCP failCurrentNode` 等仍走普通转移。 |
| C2 | 审核待确认 2：手动重启阶段二创建新会话失败的槽位释放与 GraphQL 错误返回语义 | **阶段二失败：落库 `FAILED(SESSION_START_FAILED)`（新代次条件）+ 清理孤儿会话 + 同步 `evaluateSlotRelease` 并在锁外 `wake(controllerId)`/按需 `scheduleSiblingDrain` → 随后原样抛出创建错误**；`restartNode` 不捕获成成功返回；前端既有 catch 展示错误且不 toast 成功（补 L2 测试锁定）。 | 避免并发槽位泄漏且满足 PRD §5「提交失败按既有错误提示展示」；不回退旧代次/旧会话/旧自动重试；新会话失败不误报重试失败/不建待办。 |
| C3 | 审核待确认 3：`session-idle-waiter` 外部取消必须 settle Promise | **结果类型改为 `'idle'\|'failed'\|'timeout'\|'cancelled'`；`cancel()`/`cancelSessionIdleWaiters({sessionId,executionEpoch})`/`clearAll` 均立即 `settle('cancelled')` 并清理 Map/timer/listener**；登记 key 加入 `executionEpoch`；旧 boolean 测试迁移到结果对象；重试管线见 `cancelled` 立即按 `abandon` 返回释放调度器节点锁。 | 防止等待器永久挂起占用 `interrupt-retry:${instanceId}:${nodeId}` 锁导致新会话后续自动重试永久阻塞；作用域取消避免误伤同会话新代次。 |
| C4 | 审核待确认 4：`SessionService.close` 与 `resume`/`addMessage` 串行、状态门槛清理、受控停止清除顺序与准入模式 | **统一 per-session 命令互斥（`close`/`resume`/`addMessage`/`closeByResourceScope`）；`close` 清 `resumingSessions` 并标记受控停止（TTL 短窗）；自动重试携带 `active-retry` fence 的准入在 `clearControlledStop`/`markControlledStop`/`publish('acp:resume')`/写消息/发停止命令之前执行；另设 `retire` 模式允许阶段一解绑后关旧会话、`workflow-bound` 模式拒绝已退场工作流会话的普通 resume/addMessage（`close` 允许）；内部受控 hook 用 `trustedWorkflowHook` 放行新会话首条 prompt。** | 保证同会话命令到达顺序与旧会话不复活；持久 `executionEpoch` + `sessionId` 为权威，TTL 仅短窗优化；不影响非工作流会话；不新增 GraphQL 参数/错误码。 |
| C5 | 审核待确认 5：`restartNode` 入口前置只读工作区校验 | **`WorkflowInstanceService.restartNode` 最前调用 `assertWorkspaceWritable(getWorkspaceContext())`**，先于归属读取/能力探测/引擎闸门/占槽；返回既有 `global workspace is read-only` 且零副作用。 | 与 `instantiate`/`completeHumanNode`/`rejectNode` 口径一致，避免无谓的控制器查询/闸门占槽/落库回滚往返。 |
| C6 | 引擎保存一致性/锁序/自动重试写边界与 `continuation` 直接更新 | **所有自动重试字段级 CAS 与条件写均放在 `nodeSessionGate(instanceId,nodeId)` 短临界区（等待空闲不持闸门）；引擎转移使用 `saveInstanceWithFence` 条件保存（按读入快照逐节点 epoch 过滤，脏保存冲突重读重评估并清理孤儿，最多 3 次），`restart` 在实例锁内一次持闸门完成两阶段；`transitionFenced` 作为重试事件唯一入口；`continuation` 换绑清 session/retry 时同次推进受影响未完成节点 `executionEpoch` 并加节点闸门/快照条件防覆盖；`activateQueuedNodesLocked` 走条件保存并推进代次。** | 满足提案 §5.5 写一致性与 §2.4 固定锁层级（实例锁 → 节点闸门 → 会话互斥 → 控制器，无环）；避免整文档 `save()` 覆盖并发自动重试字段；所有路径最终由持久代次 CAS 仲裁；不新增集合/索引/分布式锁。 |
| C7 | 独立 API 集成测试如何确定性覆盖竞态、真实时钟与服务重启 | **API 套件用真实 `agent-api`/`controller-api`/Mongo/Redis + fake controller `autoAckAcp:false` 手动控制 `acp:start`/`acp:resume` 回执时序、真实 Redis `session:status` 事件与允许的 DB 夹具（存量缺失/过期排期/`retryCount=10`/旧会话状态）构造确定性交错；不杀/重启共享 `agent-api`（跨重启持久化用旧文档缺失字段 + 重启后将由扫描/重试读取的可观察状态模拟，精确锁内竞态由引擎/重试管线内存集成单测覆盖）；长退避不真实等待；`waitFor` 有界；API 与 E2E 严格串行，不并行同一套服务。** | 遵循 `tests/api/AGENTS.md` 串行与共享服务约束，避免真实重启污染其它用例；用可控回执而非秒回 fake 暴露竞态；高风险「阶段二失败」「用尽并发」等均有 API 可观察断言。 |
| C8 | 数据迁移/索引/环境变量/契约注释与 PRD 措辞 | **无新迁移/索引/集合/Redis 键/环境变量；`contracts/workflow.graphql` 已提交注释不重复改；`executionEpoch` 不暴露 GraphQL；审核待确认 6 的 PRD 措辞优化不纳入本次实现（保留评审版原文，后续文档节点按需处理）。** | 提案 §4.1/§6.2 明确无迁移且 `autoIndex=false`；存量缺失按 0 兼容；不修改已评审 PRD 正文；保持契约兼容旧客户端零改动。 |
| C9 | 前端是否改动与 `admin-web` 范围 | **`agent-web` 生产代码零改动，仅新增 `EditInstanceNodeDialog.test.tsx` 失败路径回归测试；`admin-web` 零改动（审计）；不新增 UI 状态/词表/GraphQL 字段；L4 仅回归既有 workflow E2E 黄金路径，不新增 E2E 穷举。** | PRD 明确不新增页面/入口/状态，修复后服务端返回状态与重试进度一致；前端已有 catch/refetch 行为满足需求；避免为后端并发修复引入无意义前端改动。 |
| C10 | 普通 GraphQL 会话命令对旧工作流会话的处理边界 | **`workflow-bound` 准入仅针对带 `workflowInstanceId`+`workflowNodeId` 的会话且仅在 `resume`/`addMessage` 拒绝非当前节点绑定会话（复用 `session is ended` 文案/返回）；`close` 始终允许幂等清理；无 workflow 字段的普通会话与托管 Bot 不做额外查询/不改变行为；内部 hook 用 `trustedWorkflowHook` 处理新会话未落库窗口。** | 满足「旧会话彻底退场、不可再被恢复/发消息」且不扩大权限面/不影响非工作流会话；不引入跨用户会话访问能力或新错误码；避免新会话初始 prompt 被自身准入误拒。 |

## 9. 验收 checklist

- [ ] **契约与兼容**：`contracts/workflow.graphql` 注释已确认且无结构变更；`servers/agent-api/src/graphql/schemas/workflow.ts` 与契约双写守卫通过；`WorkflowNode` 不暴露 `executionEpoch`；无新 GraphQL 字段/枚举/mutation/错误码/前端字段；`contracts/observability.md` 零改动。
- [ ] **数据模型与迁移**：`instanceNodeSchema.executionEpoch` 为 `Number` 默认 `0`/`min:0`；存量缺失/null/非法读侧归一 `0`、`epochMatchFilter(0)` 兼容缺失；无新迁移/索引/集合/Redis 键/环境变量；`models/workflow-instance.test.ts` 断言既有索引不变；`workflowinstances` 索引清单发布前后一致。
- [ ] **围栏与闸门原语**：`execution-fence.ts` 6 类 abandon 原因与条件 filter 单测全绿；`node-session-gate.ts` 同 `(instanceId,nodeId)` 串行、不同节点并行、重入保护、异常释放、不跨等待空闲持锁单测全绿；`session-command-fence.ts` 三种模式准入矩阵与零写单测全绿。
- [ ] **等待器与 SessionService**：等待器按 `(sessionId,executionEpoch)` 作用域登记；`cancel()`/作用域取消/`clearAll` 立即 resolve `'cancelled'` 并清理 timer/listener/Map，无永久挂起；per-session 命令互斥覆盖 `close`/`resume`/`addMessage`/`closeByResourceScope`；`close` 清理 `resumingSessions` 门槛并标记受控停止；fenced `resume`/`addMessage`/`close` 准入先于 `clearControlledStop`/`markControlledStop`/`publish('acp:resume')`/写消息，拒绝零副作用；`retire` 允许阶段一解绑后关旧会话；`workflow-bound` 拒绝对旧退场会话普通 resume/addMessage，`close` 允许，普通会话零回归；`trustedWorkflowHook` 仅内部受控 hook 使用且新会话首条 prompt 正常。
- [ ] **引擎两阶段重启与保存一致性**：`restart` 阶段一在实例锁+节点闸门内先持久化 `executionEpoch+1`、清空 retry*、`retryCount=0`、旧 `sessionId` 解绑、目标态/队列意图/`agentConfig`，再关闭旧会话；直接执行阶段二条件（`executionEpoch=新代次`、`sessionId=null`）绑定新会话；`QUEUED` 重启只受控关闭旧会话、不创建新会话，出队后按新配置创建；旧会话关闭失败 best-effort 仅 warn 不阻断新会话；阶段二新会话失败持久化 `FAILED(SESSION_START_FAILED)` + 清理孤儿会话 + `evaluateSlotRelease` + 锁外 `wake`，且**向 GraphQL 抛错**（前端不显示成功 toast）；不回退旧代次/旧会话/旧自动重试；条件保存按快照逐节点 epoch 过滤，冲突时清理孤儿/回滚槽位并重读重评估/拒绝旧快照，不覆盖新代次；所有通用转移/级联/激活推进代次；HUMAN/FLAG 重启无会话副作用。
- [ ] **自动重试全链路围栏**：`scheduleInterruptionRetry` 排期 CAS 校验并推进 epoch/推进 retryCount 写 SCHEDULED（匹配 phase/session/status/retryCount 快照）；`executeScheduledRetry` 占位 CAS 校验旧 epoch 并推进；恢复前闸门内复核失败不 close/resume/布防；等待返回后复核 epoch/session/phase，不匹配（含 `cancelled`、重启后迟到 `idle/timeout/failed`）按 abandon 不发提示词、不重排；发送前会话命令准入 fenced 失败不调用 `addMessage`；发送成功清理 CAS 失配不触碰新状态；业务失败仅当前代次可重排（CAS 失配记 suppressed 零写）；`retryExhausted` 通过 `transitionFenced` 锁内校验 `expectedEpoch`/`expectedSessionId`，失配/abandon 不转 `RETRY_FAILED`、不建人工介入待办、不抛未处理错误，仅 `applied:true` 建待办（含 re-entrant 延迟重试窗口 epoch 变化）；`cancelInterruptionRetry` 仅匹配当前 epoch/session，不误清新周期；`exhaustInterruptionRetry` 与事件驱动 `handleSessionRemoved` 锁内条件校验（TOCTOU 消除）；旧代次失配一律零写、不重排、不误报失败、不建待办。
- [ ] **Orchestrator/调度器/入口/接续**：`handleSessionEnded`/`Idled`/`Removed` 仅当前 `sessionId`+`RUNNING/REWORK`+未删+非受控时排期/条件 fail，旧会话迟到事件零排期/零转失败；`handleSessionRemoved` 走 `transitionFenced` 并带 expected；延迟重试 epoch 变化失配不建待办；`restartNodeSession` 关旧失败仅 warn 继续、新会话失败异常冒泡；`retireNodeRestartSession` 仅关旧；`interrupt-retry-scheduler` 传递扫描快照 epoch、快照非权威由 CAS 裁决、单条失败隔离；`WorkflowInstanceService.restartNode` 入口 `assertWorkspaceWritable` 先于读取/能力探测/占位，只读工作区返回 `global workspace is read-only` 零副作用；既有归属/存在/不可用/AI 配置错误文案不变；`continuation` 换绑清 session/retry 时推进代次并加闸门/条件防覆盖，旧 epoch CAS 失配。
- [ ] **日志与安全**：结构化事件按提案 §5.6 字段/级别输出（`retry-abandoned-fenced`/`retry-abandoned-manual-takeover`/`retry-schedule-skipped`/`retry-send-fenced`/`retry-reschedule-suppressed`/`execution-fence-advanced`/`session-gate-conflict`/`restart-old-session-close-failed`/`restart-session-start-failed`/`stale-session-command-rejected-fence-broken`）；pino 原生签名、错误进 `err`、无 `console.*`（`no-console` 守卫通过）、无消息正文/提示词/凭据/头信息；多租户/工作区归属与只读拦截不放宽，不跨实例/节点/租户操作，旧会话无命令越权。
- [ ] **前端与其它服务**：`apps/agent-web` 生产代码零改动，仅 `EditInstanceNodeDialog.test.tsx` 失败路径回归测试通过；`graphql:check`/`build`/`lint`/`test:unit`/`test:browser` 全部通过；`apps/admin-web` 零改动；`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 零代码改动且既有构建/测试通过（如适用）；不新增 `AGENTS.md` 功能细目/索引。
- [ ] **测试与发布**：后端 `build`/`lint`/全量单测绿（含新增/修改的模型/围栏/闸门/等待器/会话/引擎/入口/接续/重试/调度器/编排器用例及既有全部回归）；`tests/api` 独立 spec `API-WRR1~14` + 既有工作流 API 回归串行通过；`tests/e2e` 既有工作流重启/手动失败/接续黄金路径串行通过（API 与 E2E 不并行同一套服务）；领域模型一致性复核完成（预期无 diff，如发现不一致以代码为准同 PR 回写）；上线单发布步骤/回滚/监控告警/环境变量清单确认完毕；确认发布环境 `agent-api` 单实例部署。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20261227-workflow-retry-restart-race.md]]
- 关联技术提案：[[../proposals/20261227-feat-workflow-retry-restart-race.md]]
- 关联独立 API 集成测试 Spec：[[20261227-feat-workflow-retry-restart-race-api-spec.md]]
- 关联需求：[Deliay/z-agent-gear#923](https://github.com/Deliay/z-agent-gear/issues/923)（主 PR：[Deliay/z-agent-gear#926](https://github.com/Deliay/z-agent-gear/pull/926)）
- 关联既有方案：[[20261103-feat-workflow-node-interrupt-retry.md]]、[[20261223-feat-controller-workflow-concurrency-queue.md]]
- 契约：`contracts/workflow.graphql`、`contracts/observability.md`
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/00-领域模型库-索引.md]]、[[../../knowledges/domain/02-上下文地图.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]、[[AGENTS.md]]

