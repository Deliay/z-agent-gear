---
description: 工作流节点打回/返工自动压缩上下文提示词可靠续跑（Issue #946）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：agent-gear ACP bridge 输入 FIFO 单派发所有权令牌与 ACP v2 无状态跃迁宽限兜底、配置应用门超时豁免不破坏单所有权；agent-api 进程内 CompactCoordinator 两阶段下发（压缩轮次 idling 或短兜底读 idling）、长压缩 running 延后重检、压缩后活性观察（session:status 实时活动 + 超时前 AcpMessage 只读补证）、超时复用 scheduleInterruptionRetry(IDLED) 且释放 NodeSessionGate 后携带 executionEpoch 调用、流程生命周期清理与系统工作区还原、执行围栏与多租户边界；无 GraphQL/WS/DB 结构变更与迁移，零前端改动，含测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [工作流, 会话, 压缩, ACP, 可靠性, 实现方案]
---

# 工作流节点打回/返工自动压缩上下文提示词可靠续跑 - 实现方案

**功能名称**：工作流节点打回/返工自动压缩上下文提示词可靠续跑（Issue #946）
**关联 PRD**：[[../../product/draft/20261229-workflow-compact-prompt-reliability.md]]
**关联技术提案**：[[../proposals/20261229-feat-workflow-compact-prompt-reliability.md]]
**关联 Issue**：[Deliay/z-agent-gear#946](https://github.com/Deliay/z-agent-gear/issues/946)
**计划版本**：v1.0
**创建日期**：2026-12-31
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261229-workflow-compact-prompt-reliability`
**主 PR**：[Deliay/z-agent-gear#953](https://github.com/Deliay/z-agent-gear/pull/953)（base: `main`；本实现方案、独立 API spec 与领域模型过滤口径文字补全随本 PR 追加提交）
**领域模型影响**：上游提案已在同一分支同步 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`。本计划**不新增领域事实、不改变持久化字段/集合/索引/状态机/权限**；按审核待确认 2 已在本分支 `docs/knowledges/domain/60-工作流/00-上下文概览.md` 对 `AcpMessage` 补证过滤口径做文字补全（排除 `notice`/`compaction`/`error`/`permission_request`，时间下界取后续提示词 input 消息落库 `createdAt`），随本节点同 PR 提交。

> 本计划是已评审 [[../proposals/20261229-feat-workflow-compact-prompt-reliability.md]]（技术提案 v1.0）与 [[../../product/draft/20261229-workflow-compact-prompt-reliability.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、锁序与状态机口径以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261229-feat-workflow-compact-prompt-reliability-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/workflow-compact-prompt-reliability.test.ts` 与 `workflow-compact-prompt-reliability-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地四组改动并保持既有契约与行为零回归：

1. **控制器 ACP 派发串行化（agent-gear / backend）**：`AcpSessionBridge` 改为单一 FIFO `inputQueue` + 唯一 `PromptDispatchToken` 派发所有权；`tryStartDispatch` 在任何 `await`（含 `captureCheckpoint`）之前同步取得所有权；v1 RPC 返回即完成、v2 状态边沿完成且 `running`/`requires_action` 边沿不释放所有权；v2 `session/prompt` RPC 成功返回且宽限窗口（默认 1.5s，可配置）内无状态跃迁时释放所有权并继续 drain，**不合成任何外部事件**；所有完成/失败/停止路径按 `dispatchId` 校验令牌；`stop`/`suspend`/替换清空队列与定时器；配置应用门 5s 超时后通过 `configGateExpired` 仅豁免 `configApplyInFlight === 0` 检查，仍强制经唯一 `tryStartDispatch` 取得派发所有权（#762 零回归）。
2. **平台压缩流程事件驱动两阶段下发（agent-api / backend）**：以进程内 `CompactCoordinator`（按 `sessionId` 单活）取代一次性 `compactInFlight` 布尔；返工/复工开启自动压缩时先登记 `CompactFlow` 再发送压缩指令；优先在压缩轮次 `promptCompleted → idling` 时经 `NodeSessionGate` 等待引擎落库并复核最新节点绑定/状态后下发后续提示词（至多一次）；短兜底（默认 5s，可配置）只裁决本地无状态完成（读到 `idling` 才下发）或延后重检（`running`/未就绪/resume 在途 `ended`），**不提前下发后续提示词**；`compactIdleObserved` 只在进入 `AWAITING_FOLLOWUP_ACTIVITY` 时置 true；`handleSessionIdled` 先于无锁 DB 守卫路由压缩流程。
3. **压缩后活性观察与自动恢复（agent-api / backend）**：后续提示词从**实际下发成功时刻**起算完整观察窗口（默认 20s，可配置）；实时活动仅订阅既有 `session:status` 的 `running`/`requires_action`（`requiresAction:true`），**不新增 `session:message` 订阅**；观察超时触发重试前做一次只读 `AcpMessage` 主会话输出补证（`direction='output'`、`subagentId=null`、`createdAt > followUpDispatchedAt`、排除 `notice`/`compaction`/`error`/`permission_request`、`limit 1`、复用既有 `{sessionId,createdAt}` 索引）；无活动且会话仍 `idling`、节点活跃时在 `NodeSessionGate` 内捕获 `executionEpoch`，**释放闸门后**记录 `compact-watchdog-timeout` 并调用 `scheduleInterruptionRetry({ trigger: 'IDLED', executionEpoch })`（沿用 10 次预算/退避/代次围栏）；后续提示词发送失败同样释放闸门后 best-effort 触发既有重试；流程在会话结束（非 resume 在途）/移除/受控关闭/节点终态/实例删除/新流程取代/TTL 到期时清理。
4. **日志、契约注释与领域模型收口**：结构化日志字段统一使用 `workflowInstanceId`（遵循 `contracts/observability.md` §2），事件覆盖压缩登记/兜底/下发/观察/补证/超时/清理与 bridge 无状态跃迁兜底；仅补充 `contracts/*` 行为注释与语义澄清（无结构变更）；领域模型按裁决 C2 做一处过滤口径文字补全；无数据库迁移、无前端改动。

### 1.2 在范围

- **contract（注释/语义澄清）**：`contracts/workflow.graphql` 节点自动压缩行为说明；`contracts/agent-session-websocket.md` §2.6 / §2.40 / §2.41 输入单消费串行派发、v2 无状态宽限与事件顺序语义澄清；`contracts/observability.md` 新增 Issue #946 压缩/派发日志元数据小节（统一 `workflowInstanceId`）。
- **backend（`packages/agent-controller` / agent-gear）**：`src/acp/bridge.ts` 单消费派发模型改造与单测；不修改适配器 v1/v2 协议语义、socket 路由与载荷。
- **backend（`servers/agent-api`）**：`services/workflow/compact.ts` 演进出 `CompactCoordinator`；`orchestrator.ts` 返工/复工 hook、`handleSessionIdled`、会话状态/结束/移除/受控关闭路由与清理；`session.ts` 增加只读 `isResumeInFlight`；`instance.ts` 实例删除清理流程；`config/index.ts` 新增三个严格正整数环境变量；相应 unit/integration 测试。
- **infra / docs**：本实现方案、独立 API 集成测试 spec、领域模型 `60-工作流/00-上下文概览.md` 过滤口径文字补全、环境变量清单（均有默认值，不改 manifest）。
- **qa**：controller 单元、agent-api 单元、`tests/api` 新独立套件与既有工作流/会话/多租户回归、既有 E2E 回归（仅回归，不新增 UI 路径）。

### 1.3 不在范围

- **其它后端服务代码**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller` **零改动**（审计见 §3.2.4）；不改 `controller-api` `pendingInputs`/`session:status` 发布逻辑、不改 ACP 协议与 WS 事件载荷形状。
- **前端**：`apps/agent-web`、`apps/admin-web` **零改动**（不新增页面/按钮/状态/文案/GraphQL 字段，不做 codegen 更新）；见 §3.3 审计。
- **数据与迁移**：不新增/修改 Mongoose 集合、字段、索引、枚举与迁移脚本；不新增 Redis key/频道/订阅；不持久化 `CompactFlow` / `PromptDispatchToken`；不引入跨副本分布式压缩流程（沿用 `agent-api` 单实例部署前提）。
- **行为改动**：不改压缩指令内容/解析规则（`resolveCompactCommand` 不变）、不改节点状态机/4 个会话行为字段归一、不改中断自动重试次数上限（10 次）与退避节奏、不改人工介入待办/重试字段（`retryCount`/`nextRetryAt`/`retryPhase`/`failInfo`）、不改新会话返工/复工/无压缩路径与非工作流会话行为。
- **其它文档**：不修改已评审 PRD 与技术提案正文；不新增/修改 `AGENTS.md` 功能细目；不维护历史文档索引。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约注释与语义澄清<br/>workflow.graphql / agent-session-websocket.md / observability.md"]
    P1["Phase 1 控制器派发内核<br/>bridge.ts PromptDispatchToken + FIFO + v2 grace + 配置门豁免<br/>bridge.dispatch.test.ts 先红后绿"]
    P2["Phase 2 平台基础设施<br/>config env 3 项 + session.isResumeInFlight + 单测先红后绿"]
    P3["Phase 3 CompactCoordinator<br/>登记/两阶段/兜底重检/活性观察/AcpMessage 补证/清理<br/>compact.test.ts 先红后绿"]
    P4["Phase 4 编排与生命周期集成<br/>orchestrator rework/resume/handleSessionIdled/状态路由/清理<br/>instance.deleteInstance 清理 + 单测先红后绿"]
    P5["Phase 5 文档与领域模型收口<br/>实现计划 + API spec + 60/00 过滤口径文字补全"]
    P6["Phase 6 QA 收口<br/>API 集成套件 API-CPR1~15 + 全量单测/build + 既有 API/E2E 串行回归"]

    P0 --> P1
    P0 --> P2
    P1 --> P6
    P2 --> P3
    P3 --> P4
    P4 --> P5
    P4 --> P6
    P5 --> P6
```

- **Phase 0 先澄清契约语义**：仅追加注释/说明性文字，确认无 GraphQL schema、WS 载荷、OpenAPI 文件结构变更；先写 `contracts` 文字再改实现，避免实现与契约口径漂移。
- **Phase 1 控制器侧独立可验证**：`packages/agent-controller` 与 `agent-api` 完全解耦；先写 `bridge.dispatch.test.ts` 锁定串行派发/令牌/宽限/配置门豁免（RED），再重构 `bridge.ts`（GREEN），同步回归 `bridge.test.ts` 既有 T-AGCFG1~5 与 `dual-stack.integration.test.ts`。
- **Phase 2 平台基础设施**：先写 config env 解析测试与 `sessionService.isResumeInFlight` 测试（RED），再实现；`sessionService.isResumeInFlight` 与 `resumingSessions` 现有写入点同源（`notifySessionStatus` 清除 / TTL 过期惰性清理只读判断），不改变 resume 语义。
- **Phase 3 `CompactCoordinator`**：受控于 `compact.ts` 单文件；先写阶段状态机/定时器/清理/补证/闸门与重试顺序单测（mock `sessionService`/`WorkflowInstance`/`AcpMessage`/`scheduleInterruptionRetry`，真实 `NodeSessionGate` 或 spy；fake timers），再实现；保持不 import `orchestrator.ts`，避免循环依赖。
- **Phase 4 编排与生命周期集成**：更新 `orchestrator.test.ts` 的 compact mock 与旧 T-ORC8/T-CPCT3 断言为新两阶段/流程作用域语义，再改 `orchestrator.ts`；补 `instance.test.ts` 删除清理断言并改 `instance.ts`；`session-lifecycle-subscriber.ts`/`interrupt-retry.ts`/`engine.ts`/`node-session-gate.ts` 零改动（回归）。
- **Phase 5 文档**：本计划、API spec、领域模型过滤口径文字补全；无其它文档改动。
- **Phase 6 QA 收口**：按独立 API spec 落地新测试套件与 support；串行执行 `tests/api` 新用例 + 既有回归；`tests/e2e` 既有工作流/会话黄金路径另行串行执行（**API 与 E2E 禁止并行同一套服务**）。
- **发布顺序（§7.1）**：先发布 **agent-gear**（控制器/云容器工作容器镜像；向后兼容旧 `agent-api` 盲发双消息，先消除并发竞态与无状态队列卡死），再发布 **agent-api**（两阶段下发 + 活性观察 + 补证 + 自动恢复；兼容旧 agent-gear）。无 DB 迁移与前端发布；混合版本说明见提案 §3.2。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts(x)` 一并更新；本文列出关键测试文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | 修改（仅注释） | 在 `WorkflowNodeSessionBehavior` / `reworkCompactOriginalContext` / `resumeCompactOriginalContext` 及 `WorkflowNode` 相关注释补充：「节点返工/复工选择复用原会话并开启自动压缩上下文时，压缩完成后才下发返工/继续提示词；压缩后无活动迹象（约 20s 观察窗口）自动复用既有中断自动重试」；**不新增/删除/改名字段、枚举、输入与错误码**，不改 `restartNode` 等既有 mutation 语义 | 提案 §3.1；PRD 功能点 1/3/5 |
| `contracts/agent-session-websocket.md` | 修改（语义澄清） | ① §2.6 `acp:message`（Server→Controller）行为补充：到达 bridge 后一律进入进程内 FIFO 输入队列，由唯一消费者按序派发，不承诺压缩指令与后续提示词并行处理；② §2.40 `acp:session:state` 边沿语义补充：v2 `session/prompt` RPC 成功返回且宽限窗口（默认 1.5s，可配置）内无任何状态跃迁时，bridge 本地释放派发所有权并继续消费队列，**不合成** `acp:session:state`/`acp:prompt:*` 外部事件，已观察到 `running` 的长任务不受宽限限制，事件顺序保持「先 `acp:session:state` + `acp:prompt:complete`，再派发下一条」；③ §2.41 队列调度补充：配置应用门 5s 超时仅豁免 `configApplyInFlight===0` 检查，仍经唯一派发所有权且不绕过未停止/就绪/`lastRunState=idle`/无活跃令牌约束（#762 语义保持）。**事件名与载荷字段形状完全不变** | 提案 §3.2；PRD 功能点 2/5 |
| `contracts/observability.md` | 修改（新增元数据小节） | 在 §2 日志契约下新增「2.2 工作流压缩与 ACP 派发日志元数据（Issue #946）」：列出 `acp_v2_prompt_completed_without_state_transition`、`acp_dispatch_started`/`acp_dispatch_released`/`acp_dispatch_stale_completion_ignored`、`compact-flow-registered`、`compact-followup-dispatched`、`compact-idle-fallback`、`compact-followup-send-failed`、`compact-activity-observed`、`compact-watchdog-timeout`、`compact-flow-cancelled`/`compact-flow-superseded`/`compact-flow-expired`、`compact-suppression-expired` 的级别与关键字段；**明确统一使用 `workflowInstanceId`（不使用 `instanceId`）**，不记录提示词正文/消息内容/凭据/Token/敏感头；不修改既有字段字典、脱敏名单、env 契约与采样章节 | 提案 §7.3；审核待确认 1；`common-rules.md` 日志口径 |
| `servers/agent-api/src/graphql/schemas/**`、`servers/agent-controller` WS 事件类型定义 | 零改动 | 无 GraphQL schema/操作/枚举/输入/错误码变化；无 WS 事件/载荷字段变化；`graphql:codegen` 与前端生成物无漂移 | 提案 §3.1/§3.2/§3.5 |

**契约影响声明**：全部为文档/注释级语义澄清，零结构变更、零破坏性变更、零客户端升级要求；无 OpenAPI 端点变化；无新增事件名或载荷字段。

### 3.2 backend

#### 3.2.1 控制器（agent-gear：`packages/agent-controller`）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | ① 用 `private activeDispatch: PromptDispatchToken \| null` 与 `private dispatchSeq = 0` 取代 `promptDispatching: boolean`；新增内部接口 `PromptDispatchToken { dispatchId; message; rpcSettled; stateProgressObserved; noStateGraceTimer }`；新增配置门周期标记 `private configGateExpired = false`。② `sendInput(message)` 一律 `this.inputQueue.push(message)` 后调用 `tryStartDispatch()`（不再直接 `processPrompt`）；必要时 debug 日志 `acp_dispatch_started`/`acp_queue_length`（仅 sessionId/dispatchId/queueLength）。③ 新增同步 `tryStartDispatch()`：前置检查 `stopped`、`adapter`/`acpSessionId` 就绪、`lastRunState === 'idle'`、`activeDispatch === null`、`inputQueue.length > 0`；配置门条件为 `configApplyInFlight === 0 \|\| configGateExpired`（否则仅在无 `configGateTimer` 时启动/沿用 5s 配置门定时器并返回）；全部满足时同步 shift 队列、递增 `dispatchId` 创建并赋值 `activeDispatch`，再 `void this.processPrompt(token)`；**所有权取得先于任何 `await`**。④ `processPrompt(token)`：入参携带令牌；保留 `captureCheckpoint` 捕获与现有 prompt 组装；进入 `adapter.prompt` 前/后每次 `await` 后校验 `this.isActiveToken(token)`，令牌已失效则忽略迟到结果且不 drain；v1 RPC resolve/reject 完成时 `completeDispatch(token, reason)` 释放所有权并 `tryStartDispatch()`；v2 RPC resolve 成功置 `token.rpcSettled = true`，若令牌仍有效且 `stateProgressObserved === false` 且 `lastRunState === 'idle'` 启动 `noStateGraceTimer`（默认 1500ms，读 `ACP_V2_NO_STATE_GRACE_MS`，非法/缺省回落 1500），到期仍无状态跃迁且 `lastRunState === 'idle'` 且令牌有效时：`completeDispatch(token, 'v2_no_state_transition')`、记录 `logger.info({ event: 'acp_v2_prompt_completed_without_state_transition', sessionId, dispatchId, graceMs }, ...)`、`tryStartDispatch()`，**不发送任何外部 `acp:session:state`/`acp:prompt:*` 事件**；v2 RPC 拒绝沿用既有错误收敛：先 `completeDispatch` 释放令牌，若 `lastRunState !== 'idle'` 调用 `handleStateUpdate({ state: 'idle', stopReason: 'error' })`，否则在未停止时发出既有 `acp:prompt:start` + `acp:prompt:complete(error)` 并 `tryStartDispatch()`（避免重复 drain）。⑤ `handleStateUpdate(update)`：同态仍幂等忽略；`prev === 'idle'` 且 `next ∈ {'running','requires_action'}` 时标记当前令牌 `stateProgressObserved = true` 并取消 `noStateGraceTimer`；发送既有 `acp:session:state`，仅 `prev==='idle' && next==='running'` 发 `acp:prompt:start`；**不在 `running`/`requires_action` 边沿释放所有权**；`(running\|requires_action) -> idle` 时先在事件发出前完成当前令牌终态（`completeDispatch` 取消宽限定时器并释放所有权），随后 `flushTextBuffer`、发既有 `acp:session:state(idle)` 与 `acp:prompt:complete`，最后 `tryStartDispatch()`（保证状态事件先于下一条 prompt 启动）。⑥ `completeDispatch(token, reason)`：仅当 `activeDispatch === token`（或兼容无令牌测试路径）时清除定时器、置 `activeDispatch = null`、debug 记录 `acp_dispatch_released`；令牌不匹配的迟到回调记录 `acp_dispatch_stale_completion_ignored` 并直接返回，不触碰当前令牌/队列。⑦ 配置应用门：`drainAfterConfigApply` 改为 5s 超时仅设置 `configGateExpired = true`、告警（保留 `acp_config_apply_gate_timeout`）并调用 `tryStartDispatch()`；不再直接 `processPrompt`；`trackConfigApply` 的 `finally` 在 `configApplyInFlight` 归零时清除 5s 定时器与 `configGateExpired = false` 并调用 `tryStartDispatch()`（同时覆盖迟到的配置链成功/失败）；当前周期内后续输入在 `running` 结束后同样走 `tryStartDispatch()` 并沿用已过期放行标记；`clearConfigApplyGate` 清定时器并重置 `configGateExpired = false`。⑧ `flushInputQueue()` 改为委托 `tryStartDispatch()`（会话初始化完成后的 handoff 首条 prompt 同路径）；`stop()`、`suspend()`、`emitStopped()`、`handleError()` 清理：取消失败/宽限/配置门定时器、清空 `inputQueue`、使 `activeDispatch` 失效（置 null/递增 generation/令牌校验失效）、重置 `configGateExpired`，保证迟到回调不再 drain 或发送事件；`suspend()` 仅当 `activeDispatch` 存在且 `adapter`/`acpSessionId` 就绪时尝试 `cancelSession` 后清理 | 提案 §5.1 / §6.1；PRD 功能点 1/2 |
| `packages/agent-controller/src/acp/bridge.dispatch.test.ts` | 新增 | T-DSP1~T-DSP15（见 §5 测试矩阵）：背靠背 `sendInput` 在 `captureCheckpoint` 挂起期间第二条必须入队且 `adapter.prompt` 严格串行回调不并发；v2 无状态宽限 1.5s 释放并 drain 下一条且不合成 `acp:session:state`/`acp:prompt:*`；宽限内到达 `running` 取消定时器且长任务超过宽限不被释放；`running`/`requires_action` 边沿不释放所有权；`(running\|requires_action)->idle` 先发事件后 drain（事件顺序断言）；同态 `idle→idle` 幂等；旧令牌迟到 RPC resolve/reject/定时器不释放新周期/不误 drain；v1 同步返回完成并 drain（含异常路径）；v2 RPC 失败错误收敛与 drain（`idle` 与 `running` 两态）；配置门 5s 超时豁免 `configApplyInFlight===0` 但保持单所有权、周期内后续输入继续放行（#762）；配置链收敛清零后清除豁免；配置链失败不阻断；`stop/suspend` 清空队列/取消定时器/使令牌失效且迟到回调无副作用；`ACP_V2_NO_STATE_GRACE_MS` 自定义值生效与非法回落默认 | 提案 §5.1；§9 控制器单元方向 |
| `packages/agent-controller/src/acp/bridge.test.ts` | 修改（适配） | 现有 `T-AGCFG1~5` 配置应用门用例保持通过；若因私有字段 `promptDispatching` 改为 `activeDispatch` 调整内部访问处，仅做结构适配并保持原断言（5s 超时投递+告警、失败不阻断、running 期间排队、stop 清理）；不弱化断言 | `common-rules.md` 状态机语义演进回填测试断言 |
| `packages/agent-controller/src/acp/adapters/**`、`src/socketio-client.ts`、`src/config.ts`、`package.json` | 零改动（审计） | v1/v2 adapter 的 `prompt`/状态回调契约不变；`acp:message` socket 路由不变；`ACP_V2_NO_STATE_GRACE_MS` 由 `bridge.ts` 内部 helper 读取（与现有 `INITIAL_CONFIG_PENDING_TIMEOUT_MS` 同风格），不修改 CLI 配置优先级/`config.ts`；不新增依赖/不升级版本 | 提案 §2.3 / §6.2 |

#### 3.2.2 agent-api 平台基础设施

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/config/index.ts` | 修改 | 在 workflow 配置区新增三项严格正整数 env（`toPositiveIntStrict`，非法/非正整数 fail-fast，缺省/空白取默认）：`workflowCompactIdleFallbackMs`（`WORKFLOW_COMPACT_IDLE_FALLBACK_MS`，默认 `5000`）、`workflowCompactActivityWatchMs`（`WORKFLOW_COMPACT_ACTIVITY_WATCH_MS`，默认 `20000`）、`workflowCompactFlowTtlMs`（`WORKFLOW_COMPACT_FLOW_TTL_MS`，默认 `300000`） | 提案 §6.2 常量可调优；PRD 非功能需求 |
| `servers/agent-api/src/config/index.test.ts`（或新增 `workflow-compact-config.test.ts`） | 修改/新增 | 断言三个配置默认值、显式正整数覆盖、非法值（`0`/负数/小数/非数字/空白处理按 `toPositiveIntStrict` 口径）fail-fast 抛 `Invalid <ENV>: expected a positive integer`；不影响既有配置项断言 | 提案 §6.2；配置测试惯例 |
| `servers/agent-api/src/services/session.ts` | 修改 | 新增只读方法 `isResumeInFlight(sessionId: string): boolean`：读取 `resumingSessions` Map；无或已过期（`expiresAt <= Date.now()`）时惰性删除并返回 `false`；未过期返回 `true`。不修改 `resume`/`resumingSessions` 写入点、不改变 `notifySessionStatus` 清除语义、不新增字段/返回结构 | 提案 §5.2.1 / §6.2「resume 在途状态只读判断」 |
| `servers/agent-api/src/services/session.test.ts` | 修改 | 新增 `isResumeInFlight` 用例：无记录 false；resume 发起后（在途）true；收到任意 `session:status` 后 false；TTL 过期后惰性 false 并清理；不改变既有 resume 幂等/门槛测试断言 | 提案 §5.2.1；§9 平台单元方向 |
| `servers/agent-api/src/services/session-lifecycle-subscriber.ts` | 零改动（审计） | 既有 `session:status` 订阅已对每个事件调用 `sessionService.notifySessionStatus`（含 `status`/`promptCompleted`/`requiresAction`/`reason`），并在 `idling+promptCompleted` 边沿调用 `notifySessionIdled`；orchestrator 通过 `onSessionStatus`/`onSessionIdled` 已能感知全部所需事件，**不新增 `session:message` 订阅** | 提案 §2.3 / §3.2 |

#### 3.2.3 agent-api 压缩流程与编排集成

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/compact.ts` | 修改（重构为 `CompactCoordinator`） | 删除旧 `compactInFlight` Map/`isCompactInFlight`/`consumeCompactInFlight`/`clearCompactInFlight`/`runCompactPipeline` 一次性抑制语义，导出单例 `compactCoordinator` 与测试用类型/辅助：<br>**内部模型** `CompactFlow`（`flowId` 单调唯一；`sessionId`；`workflowInstanceId`（统一命名，不叫 `instanceId`）；`nodeId`；`kind: 'rework' \| 'resume'`；`followUp: { content: string }`；`phase: 'AWAITING_COMPACT_IDLE' \| 'AWAITING_FOLLOWUP_ACTIVITY'`；`compactIdleObserved`；`followUpDispatched`；`activityObserved`；`compactIdleFallbackTimer`/`activityWatchdogTimer`/`flowTtlTimer`；`createdAt`/`followUpDispatchedAt`）+ 模块级 `flows: Map<sessionId, CompactFlow>` 与 `flowSeq`。<br>**方法**：<br>① `startCompactFlow({ sessionId, workflowInstanceId, nodeId, kind, acpServerType, followUp }) => Promise<boolean>`：`resolveCompactCommand(acpServerType)` 后按 sessionId 登记新流程（同会话已有流程先取消并记录 `compact-flow-superseded`，旧定时器/迟到回调失效），同步启动 `flowTtlTimer`（TTL 到期 warn `compact-suppression-expired` + 清理记录 `compact-flow-expired`）与首次 `compactIdleFallbackTimer`；随后 `sessionService.addMessage(sessionId, { direction:'input', type:'text', content: command })`；发送前登记、失败时立即清理流程（记录 `compact-failed` warn 含 `workflowInstanceId`，不保留流程）返回 `false`（调用方降级直发后续提示词）；成功记录 `compact-flow-registered` info（`sessionId`/`workflowInstanceId`/`nodeId`/`flowId`/`kind`，不记录提示词/指令正文，可仅记长度）返回 `true`。<br>② `handleSessionIdled(sessionId) => Promise<boolean>`：同步查 `flows.get(sessionId)`；无 → `false`；`phase==='AWAITING_FOLLOWUP_ACTIVITY'` → 清理流程（记录 `compact-flow-cancelled` reason `followup_idle` 或 info）返回 `false`（交回既有 `handleSessionIdled` 节点状态校验 + `scheduleInterruptionRetry(IDLED)`）；`phase==='AWAITING_COMPACT_IDLE'` → 进入 `dispatchFollowUpFromCompactIdle(sessionId, { viaIdleFallback: false })`，无论成功/失败/绑定失效均返回 `true`（本次压缩轮次空闲被抑制，不进入停顿重试）；内部捕获异常记录 error 日志并清理流程，避免未处理拒绝。<br>③ `dispatchFollowUpFromCompactIdle(flowId/sessionId, { viaIdleFallback })`：在 `runWithInstanceSystemWorkspace(workflowInstanceId, ...)` 内执行；若实例不存在/已删（`exists === false`）→ 清理流程（reason `instance_deleted`）；否则在 `nodeSessionGate.runExclusive(workflowInstanceId, nodeId, ...)` 内：再次确认 flow 仍为活跃同 `flowId`；`runWithWorkspace(undefined, ...)` 读最新实例（`_id`、`deletedAt:null`）与节点；校验实例未删、节点存在、`String(node.sessionId) === flow.sessionId`、`node.status ∈ {'RUNNING','REWORK'}`、`flow.followUpDispatched === false`；不满足 → 闸门内清理流程（`binding_changed`/`node_inactive`/`instance_deleted`，不重试）返回；满足 → 捕获 `executionEpoch = normalizeExecutionEpoch(node)`，调用 `sessionService.addMessage(flow.sessionId, { direction:'input', type:'text', content: flow.followUp.content }, undefined, { fence: { mode:'active-retry', instanceId: workflowInstanceId, nodeId, sessionId, executionEpoch } })`（沿用命令准入/围栏）；发送成功：`followUpDispatched = true`、`followUpDispatchedAt = parse(addMessage 返回 mappedMessage.createdAt) ?? 发送前本地时间`、`phase = 'AWAITING_FOLLOWUP_ACTIVITY'`、`compactIdleObserved = true`、清除短兜底定时器、**从此刻启动完整 `activityWatchdogTimer`（默认 20s）**；记录 `compact-followup-dispatched` info（`sessionId`/`workflowInstanceId`/`nodeId`/`flowId`/`phase`/`viaIdleFallback`/`followUpDispatchedAt`）；若 `viaIdleFallback` 且成功可另记 `compact-idle-fallback` action `dispatched`。发送失败（抛错/围栏拒绝）：记录 `compact-followup-send-failed` warn（含 `err`/`workflowInstanceId` 等）；清理流程；保留闸门内捕获的 `executionEpoch`，**在 `nodeSessionGate.runExclusive` 返回（释放闸门）之后** best-effort 调用 `scheduleInterruptionRetry({ instanceId: workflowInstanceId, nodeId, sessionId, trigger: 'IDLED', executionEpoch })`，记录结果字段 `retryAction`，异常 catch 记录 error；不向事件循环抛未处理拒绝。<br>④ `onSessionStatusEvent(event: SessionStatusEvent)`（由 orchestrator `onSessionStatus` 路由调用）：无流程直接返回；`event.status === 'running'`（含 `requiresAction:true`）：仅 `phase === 'AWAITING_FOLLOWUP_ACTIVITY' && !activityObserved` 时置 `activityObserved = true`、记录 `compact-activity-observed` info（`source: event.requiresAction === true ? 'requires_action' : 'running'`，字段含 `sessionId`/`workflowInstanceId`/`nodeId`/`flowId`）、清理流程；`AWAITING_COMPACT_IDLE` 阶段忽略（压缩轮次自身运行）；`event.status === 'idling' && event.promptCompleted !== true`（裸 `idling`）：仅 `phase === 'AWAITING_COMPACT_IDLE'` 时重置短兜底定时器为完整 `workflowCompactIdleFallbackMs` 窗口（不标记压缩完成、不下发后续提示词，裁决 C3）；`promptCompleted===true` 的 idling 由 `handleSessionIdled` 处理，此处不重复；其余状态忽略。<br>⑤ 短兜底定时器回调 `reconcileIdleFallback(sessionId, expectedFlowId)`：校验流程活跃同 `flowId` 且 `phase === 'AWAITING_COMPACT_IDLE'`；清除 timer 引用；通过 `runWithInstanceSystemWorkspace(flow.workflowInstanceId, ...)` 执行，若返回 `{ exists: false }`（实例不存在/已删）直接清理流程（reason `instance_deleted`，记 `compact-idle-fallback` action `cleaned` 与 `compact-flow-cancelled`），不读取/不操作其它实例；否则在目标实例系统上下文读取最新实例/节点并校验绑定与活跃状态（失效则清理 `node_inactive`/`binding_changed`/`instance_deleted`，记 `compact-idle-fallback` action `cleaned`）；读取 `sessionService.getSessionStatusRaw(sessionId)` 与 `sessionService.isResumeInFlight(sessionId)`：`running` → 不提前下发，记录 `compact-idle-fallback` info（action `rescheduled`、deferredReason `running`），重新布防短兜底 timer（受 TTL 约束）；`idling` → 调用 `dispatchFollowUpFromCompactIdle({ viaIdleFallback: true })`；`creating`/`connecting`/`disconnected` → 记录 action `rescheduled`、deferredReason `not_ready`，延后重检；`ended` 且 `isResumeInFlight` → deferredReason `resume_in_flight`，延后重检不清理；仅 `ended` 且无 resume 在途或会话缺失（`null`）→ 清理流程（reason `session_ended`/`session_missing`）记录 action `cleaned`。<br>⑥ 活性观察定时器回调 `reconcileActivityWatchdog(sessionId, expectedFlowId)`：校验活跃同 `flowId` 且 `phase === 'AWAITING_FOLLOWUP_ACTIVITY'`；记录开始等待时长 `waitMs = now - followUpDispatchedAt`；通过 `runWithInstanceSystemWorkspace(flow.workflowInstanceId, ...)` 执行，若返回 `{ exists: false }`（实例不存在/已删）**直接清理流程（reason `instance_deleted`，不重试）**，不进入闸门/不读取会话；否则在目标实例系统上下文、`NodeSessionGate` 内读取最新实例/节点并校验绑定/活跃状态：失效 → 清理流程（不重试）；有效捕获 `executionEpoch`；读取会话原始状态：`running` → 视为观察到活动（`compact-activity-observed` source `running`/`requires_action` 按 `requiresAction` 无法从 raw 取则 `running`），清理不重试；`ended`/缺失/`disconnected` → 清理流程不重试；`idling` → 做一次只读 `AcpMessage.findOne({ sessionId, direction: 'output', subagentId: null, createdAt: { $gt: flow.followUpDispatchedAt }, type: { $nin: ['notice','compaction','error','permission_request'] } }).select('_id').lean()`（`limit(1)`，记录 `proofQueryMs`）；命中 → `compact-activity-observed` info（source `assistant_output_proof`）并清理流程不重试；未命中 → 清理流程；释放闸门后：记录 `compact-watchdog-timeout` warn（字段 `sessionId`/`workflowInstanceId`/`nodeId`/`flowId`/`waitMs`/`proofQueryMs`/`retryAction`）并调用 `scheduleInterruptionRetry({ instanceId: workflowInstanceId, nodeId, sessionId, trigger: 'IDLED', executionEpoch })`，返回结果 `retryAction = status`（`scheduled`/`skipped`/`exhausted`/`abandoned`）；调用抛错时记录 error 级别 `compact-watchdog-timeout` 并带 `err`；读到 `creating`/`connecting`/`disconnected` 等未就绪状态时**不触发重试、不调用 `reconcileIdleFallback`（其入口要求 `AWAITING_COMPACT_IDLE` 会因 phase 不匹配直接返回）**，而是保持 `AWAITING_FOLLOWUP_ACTIVITY` 并以 `workflowCompactIdleFallbackMs` 间隔**重新布防 `activityWatchdogTimer`（回调仍为 `reconcileActivityWatchdog`，受流程 TTL 约束）**。<br>⑦ 清理与生命周期：`cancelFlowBySession(sessionId, reason)` / `cancelFlowsByInstance(workflowInstanceId, reason)` / `onSessionEnded(sessionId)` / `onSessionRemoved(sessionId)`（`session_removed`）/ `onControlledStop(sessionId)`（`controlled_stop`）/ `resetForTests()`；**时序说明**：`SessionService.notifySessionStatus` 在通知 `sessionStatusListeners`（触发 orchestrator `handleSessionStatusEvent → handleSessionEnded → onSessionEnded`）**之前**已执行 `resumingSessions.delete(sessionId)`，因此真实 `session:status(ended)` 到达时 `isResumeInFlight` 通常已为 `false`；`onSessionEnded` 中若 `phase==='AWAITING_COMPACT_IDLE' && sessionService.isResumeInFlight(sessionId)` 仅为防御性延后，否则直接清理 `session_ended`；`ended + isResumeInFlight` 的真实保护场景是 `reconcileIdleFallback` 在首个 `session:status` 到达前（如 controller-api 尚未处理 resume 命令、DB 仍 `ended` 且门槛未释放）读到 `ended` 时按未就绪延后重检；清理统一清除三个定时器、删除 Map 条目、记录 `compact-flow-cancelled`（或 `compact-flow-superseded`/`compact-flow-expired`）info（字段含 `sessionId`/`workflowInstanceId`/`nodeId`/`flowId`/`reason`），清理由 `flowId` 校验确保不误清后登记的新流程。<br>日志字段统一 `workflowInstanceId`（裁决 C1）；所有定时器 `unref?.()`；不 import `orchestrator.ts`（保持无循环依赖） | 提案 §4.2 / §5.2 / §7.3；PRD 功能点 1~4；审核待确认 1/2/3 |
| `servers/agent-api/src/services/workflow/compact.test.ts` | 修改（重写） | T-CMP1~T-CMP24（见 §5 测试矩阵）：阶段状态机正常/兜底/长压缩/未就绪/resume 在途 `ended`/会话缺失；后续提示词至多一次（idle 与兜底竞争）；观察窗口从实际下发时刻起算（延迟压缩 15s 场景不误触发）；实时 `running`/`requires_action` 取消观察；AcpMessage 补证过滤与命中/未命中（含 `createdAt` 下界与 `$nin` 类型断言）；`NodeSessionGate` 非重入（发送失败/超时均在释放闸门后调用 `scheduleInterruptionRetry` 并传捕获 `executionEpoch`）；极快 `idling` 早于引擎落库经闸门等待后复核绑定/状态；绑定变化/节点非活跃/实例删除清理不补发不重试；`running` 兜底不提前下发；裸 `idling` 重置短兜底窗口；新流程取代旧流程、会话结束/移除/受控关闭/TTL 清理、旧定时器与迟到回调失效；系统工作区/无请求 ALS 下回调正常；日志字段 `workflowInstanceId` 与不含提示词正文 | 提案 §5.2 / §9 平台单元方向 |
| `servers/agent-api/src/services/workflow/orchestrator.ts` | 修改 | ① 导入改为 `compactCoordinator`（移除 `consumeCompactInFlight`/`runCompactPipeline`）；② `handleSessionStatusEvent(event)` 扩展：`ended` 分支保持受控关闭判定与 `cancelControlledSessionRetry`/`handleSessionEnded` 调用（两条路径均先/同步清理压缩流程：`cancelControlledSessionRetry` 内调用 `compactCoordinator.onControlledStop(sessionId)`；`handleSessionEnded` 在受控判断后调用 `compactCoordinator.onSessionEnded(sessionId)` 再执行既有节点状态过滤/排期）；`event.status === 'running'`（含 `requiresAction`）调用 `compactCoordinator.onSessionStatusEvent(event)`（best-effort catch 日志）；`event.status === 'idling' && event.promptCompleted !== true` 调用 `compactCoordinator.onSessionStatusEvent(event)`（裸 idling 重置兜底窗口）后返回；`idling + promptCompleted` 不在状态监听处理（由 `handleSessionIdled` 路径处理）；③ `handleSessionIdled`：受控关闭判定保持不变（`cancelControlledSessionRetry` 已清理流程）；**在进入既有 `withSessionInstance` 无锁查库与 `node.status` 守卫之前**调用 `const consumed = await compactCoordinator.handleSessionIdled(sessionId); if (consumed) return;`（提案 §5.2.4 路由顺序）；移除旧 `consumeCompactInFlight` 分支；未命中/后续轮次 idle 时完全沿既有 `withSessionInstance` + 节点 `RUNNING`/`REWORK` 守卫 + `scheduleInterruptionRetry({trigger:'IDLED', executionEpoch})`；④ `handleSessionRemoved`：先 `compactCoordinator.onSessionRemoved(sessionId)` 再走既有 `transitionOrDefer('removed', ...)`；⑤ `reworkNodeSession`：AI 原始会话且 `reworkCompactOriginalContext && agentConfig` 时改为调用 `compactCoordinator.startCompactFlow({ sessionId, workflowInstanceId: instance._id.toString(), nodeId: node.nodeId, kind: 'rework', acpServerType, followUp: { content: reworkPrompt } })`；返回 `true` → 直接 `return`（后续提示词异步两阶段下发）；返回 `false` → 保持既有降级：warn `rework-compact-degraded`（含 `workflowInstanceId`/`nodeId`/`sessionId`）并直接 `sessionService.addMessage(sessionId, { direction:'input', type:'text', content: reworkPrompt })`；未开启压缩时保持既有单条 `addMessage`；⑥ `resumeNodeSession`：同上 `kind: 'resume'`、`followUp: { content: RESUME_CONTINUE_PROMPT }`、降级事件 `resume-compact-degraded`；保持 `sessionService.resume` 失败降级新会话链与不压缩路径不变；⑦ 清理挂点：`endNodeSession`（节点 DONE）调用 `compactCoordinator.cancelFlowBySession(sessionId, 'node_done')`；`restartNodeSession`/`retireNodeRestartSession` 对 `node.sessionId` 与 `payload.retiredSessionId` 调用 `cancelFlowBySession(..., 'node_restart')`；`handleSessionEnded`/`handleSessionRemoved`/受控关闭清理如上；⑧ 不改变 `startNodeSessionInner` 首条消息 `trustedWorkflowHook: true`、已有提示词拼接与工具服务逻辑 | 提案 §5.2.3 / §5.2.4 / §6.2；PRD 功能点 1~4 |
| `servers/agent-api/src/services/workflow/orchestrator.test.ts` | 修改 | 更新 `vi.mock('./compact.js')` 为新 `compactCoordinator` 方法集合（默认 `handleSessionIdled` false、`startCompactFlow` true、`onSessionStatusEvent`/`onSessionEnded`/`onSessionRemoved`/`onControlledStop`/`cancelFlowBySession` 空实现或 spy）；重写旧 T-ORC8/T-CPCT3 为两阶段/流程作用域语义：T-ORC8 断言开启压缩时仅调用 `startCompactFlow`（含 `workflowInstanceId`/`nodeId`/`kind`/`followUp.content`）且不立即 `addMessage`、`startCompactFlow` false 时降级直发并 warn；T-CPCT3 断言 `handleSessionIdled` 在无锁 DB 查询前调用 `compactCoordinator.handleSessionIdled`，返回 true 直接返回不排期、返回 false 继续既有节点守卫与 `scheduleInterruptionRetry`；新增 status 路由（running 转 coordinator、裸 idling 转 coordinator、idleEdge 不转状态监听）、ended/removed/controlledStop 清理调用、endNodeSession/restart 清理调用、恢复压缩降级路径与既有不压缩路径回归 | 提案 §5.2；`common-rules.md` 测试语义演进回填 |
| `servers/agent-api/src/services/workflow/instance.ts` | 修改 | `deleteInstance` 软删落库后调用 `compactCoordinator.cancelFlowsByInstance(instanceId, 'instance_deleted')`（在该实例锁内读取节点后、清理会话/worktree 前或紧随软删后均可，best-effort 不阻塞删除返回）；不改变既有删除语义/资源释放/会话清理顺序 | 提案 §5.2.1「实例删除立即清理」 |
| `servers/agent-api/src/services/workflow/instance.test.ts` | 修改 | 新增断言：删除实例时调用 `compactCoordinator.cancelFlowsByInstance(instanceId, 'instance_deleted')`（mock `./compact.js`）；删除失败/空流程不影响既有删除/资源清理测试 | 提案 §5.2.1 |
| `servers/agent-api/src/services/workflow/engine.ts`、`node-session-gate.ts`、`interrupt-retry.ts`、`execution-fence.ts`、`workflow-system-workspace.ts`、`prompts.ts`、`harness-config.ts`、`index.ts` | 零改动（审计） | 引擎状态机/NodeSessionGate 锁序/中断重试 CAS 与代次围栏/系统工作区解析/提示词常量/压缩指令解析均已具备，本次只复用；`CompactCoordinator` 模块级单例无启动初始化与后台周期任务，`index.ts` 无需注册/清理；`interrupt-retry.ts` 的 `scheduleInterruptionRetry` 在返回前自带 `runInInstanceWorkspace` 与 `nodeSessionGate.runExclusive`，调用方必须在闸门外调用并传捕获 `executionEpoch` | 提案 §2.3 / §5.2.3 / §6.2 |

#### 3.2.4 其它后端子项目（审计确认零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/controller-api` | 零改动 | `acp:message` 转发、`pendingInputs` 补发、`acp:session:state`/`acp:prompt:*` 消费与 `session:status`（`idling + promptCompleted`、`running`、`ended`、`removed`）发布逻辑完全复用；无新增事件/字段/字段写权；bridge 串行派发位于 agent-gear，controller-api 不感知 `inputQueue` 内部策略。回归 `session-command.test.ts`、`acp-session-manager.test.ts`、`socketio*.test.ts` 确认零回归 |
| `servers/admin-api` | 零改动 | 不参与工作流会话/压缩/ACP 派发链路；无管理员接口、集合字段、内部 REST 契约变更 |
| `servers/cloud-controller` | 零改动 | 仅负责云容器生命周期与 `/worker` 工作负载分发；agent-gear 控制器镜像升级沿用既有发布通道，无服务端代码/协议/路由/定时任务变更 |
| `packages/observability/**`、各运行时 `src/observability/**` | 零改动（审计） | 不新增字段字典/脱敏规则/指标/span 通道；复用既有 pino `logger.child({component})` 与 `contracts/observability.md` 字段（`workflowInstanceId`），不手改 vendor 副本；`no-console` 守卫覆盖全部新增/修改源码 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 / 项 | 改动 | 内容 / 理由 |
|---|---|---|
| `apps/agent-web/src/graphql/**`、`src/lib/status-matrix.ts`、`src/components/**`、`src/pages/**` | 零改动（审计） | 无 GraphQL schema/字段/枚举/操作变更，节点状态/会话元数据/重试进度（`retryCount`/`nextRetryAt`/`retryPhase`/`failInfo`）与自动恢复展示完全复用既有读模型；压缩/两阶段下发与活性观察均为服务端内部行为，不新增页面/按钮/错误文案/状态；`graphql:codegen`/`graphql:check`/`build` 用于确认零漂移 |
| `apps/agent-web` 测试与门禁 | 零新增用例，回归运行 | `graphql:check` + `build` + `lint` + 既有 `test:unit`/`test:browser` 回归；不修改既有工作流/会话/状态矩阵断言 |

#### 3.3.2 admin-web

| 文件 / 项 | 改动 | 内容 / 理由 |
|---|---|---|
| `apps/admin-web/**` | 零改动（审计） | 不消费工作流/会话/控制器 ACP 运行时契约；无相关页面与数据模型变更；既有 `build`/测试回归确认 |

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/config/index.ts` | 修改 | 新增 `WORKFLOW_COMPACT_IDLE_FALLBACK_MS`（默认 `5000`）、`WORKFLOW_COMPACT_ACTIVITY_WATCH_MS`（默认 `20000`）、`WORKFLOW_COMPACT_FLOW_TTL_MS`（默认 `300000`）严格正整数解析（`toPositiveIntStrict`，非法 fail-fast） |
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | `ACP_V2_NO_STATE_GRACE_MS`（默认 `1500`）在 bridge 内部 helper 读取（空白/缺省/非法回落默认，不新增 CLI 配置项） |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 无新服务/容器/端口/Volume/镜像参数/依赖包；新增 env 均有默认值；无需 `aspire publish`；如运维需要可通过既有部署参数注入 env（可选） |
| `packages/observability/**` 与 5 份运行时 `src/observability/**` | 零改动 | 不新增观测能力/脱敏规则；仅使用既有字段与 logger 调用形态 |
| `docs/knowledges/domain/60-工作流/00-上下文概览.md` | 修改（文字补全） | 按审核待确认 2 与裁决 C2，将 `AcpMessage` 补证过滤口径由「排除 `notice`/`compaction`」补全为「排除 `notice`/`compaction`/`error`/`permission_request`，时间下界取后续提示词 input 消息落库 `createdAt`」；不改领域事实/状态机/口径陷阱编号；其余已同步 3 篇领域模型（`50-会话与交互/00-上下文概览.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`）零改动 |
| `docs/engineering/plan/20261229-feat-workflow-compact-prompt-reliability.md`、`-api-spec.md` | 新增 | 本实现方案与独立 API 集成测试 spec；随本 PR 提交 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261229-feat-workflow-compact-prompt-reliability.md` | 新增（本文件） | 实现方案；随 PR 提交 |
| `docs/engineering/plan/20261229-feat-workflow-compact-prompt-reliability-api-spec.md` | 新增 | 独立 API 集成测试 spec（范围/环境/数据准备/API-CPR1~15 用例与断言/失败判定） |
| `tests/api/src/agent-api/workflow-compact-prompt-reliability-support.ts` | 新增 | 本套件夹具/helper：复用 `workflow-resource-scope-support.ts`（`createUser/createWorkspace/registerFakeController/gql/readWorkflowDoc/readSessionDoc/readAcpMessages/setSessionStatus/publishChannel/queryController/...`）与 `workflow-retry-restart-race-support.ts`（`registerRaceFakeController/ackAcpStart/ackAcpResume/failAcpResume/ackAcpStop/publishSessionStatus/patchWorkflowNode/querySessionMessages/messageText/countNodePromptMessages/listWorkflowInterventionTodos/cleanupRaceFixtures`）及 `support/front-users.ts`、`support/workspace-fixtures.ts`；新增薄 helper：`setupWorkflowWithBehavior`（建模板→配置→工作区→实例化，AI 节点带 `reworkSessionBehavior/reworkCompactOriginalContext/resumeSessionBehavior/resumeCompactOriginalContext`）、`queryAcpMessages`（按 sessionId 读取 `acpmessages` 排序/类型/方向）、`emitPromptState`（通过 fake 控制器 `acp:prompt:start`/`acp:prompt:complete` 或 `acp:session:state` 驱动 controller-api 真实状态机）、`emitAssistantOutput`（fake 控制器 `acp:message` 输出主会话文本/`notice`/`compaction_update`/子会话 `scopeSessionId` 输出，由 controller-api 真实落库；`controller-api` 经 `acp:message` 不会产生 `type='error'`/`permission_request`，该两类过滤边界由 `compact.test.ts` 单测覆盖，不在 API 套件直插 `acpmessages`）、`waitForPromptInput`、`countInputContaining`、`createTeamReworkFixture`（团队租户工作区）；不新增第二套协议 mock |
| `tests/api/src/agent-api/workflow-compact-prompt-reliability.test.ts` | 新增 | 按独立 API spec 落地 `API-CPR1~15`；不得以修改既有用例替代 |
| 后端单元测试 | 运行 | `packages/agent-controller`：`pnpm test`（含新增 `bridge.dispatch.test.ts` 与既有 `bridge*.test.ts`、`dual-stack.integration.test.ts`、`bridge.scope.test.ts`）+ `pnpm run build`；`servers/agent-api`：`pnpm test`（含新增 `compact.test.ts`、更新 `orchestrator.test.ts`、`instance.test.ts`、`session.test.ts`、config 测试、`no-console` 守卫、`interrupt-retry`/`session-idle-waiter` 等回归）+ `pnpm run build` |
| 既有 API 回归 | 运行（串行） | `tests/api/src/agent-api/workflow-session-behavior.test.ts`、`workflow-interrupt-retry.test.ts`、`workflow-retry-restart-race.test.ts`、`workflow.test.ts`、`workflow-manual-fail.test.ts`、`workflow-continuation.test.ts`、`workflow-resource-scope.test.ts`、`workflow-concurrency-queue.test.ts`、`workflow-config-edit-isolation-preference.test.ts`、`repo-workflow.test.ts`、`session-queue.test.ts`、`session-review*.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts`、`controller-api` 相关 `socketio`/`acp-session-manager`/`session-command` 回归等；确保无压缩/新会话/普通会话/首条消息/中断重试/代次围栏/会话状态语义零回归 |
| 前端回归 | 运行 | `apps/agent-web`：`graphql:check` + `build` + `lint` + `test:unit` + `test:browser`；`apps/admin-web`：`build` + 既有测试（零改动确认） |
| 既有 E2E 回归 | 运行（与 API 串行，不并行） | `tests/e2e` 既有工作流/会话黄金路径（如 `workflow*.spec.ts`、`workflow-session-behavior` 相关路径）与 `@smoke`；本需求无 UI 变化，不新增 E2E 黄金路径 |

### 3.6 前端 / 控制器 / 服务命令参考

```bash
# 控制器（agent-gear）单测与构建
pnpm --dir packages/agent-controller test
pnpm --dir packages/agent-controller run build

# agent-api 单测与构建
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# 前端零改动回归
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# API 集成测试（仅 Aspire 编排；禁止 docker 命令；tests/api 与 tests/e2e 不得并行）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test src/agent-api/workflow-compact-prompt-reliability.test.ts

# 既有 API 全量回归（串行）
pnpm --dir tests/api test
```

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **控制器派发令牌切片**：先在 `bridge.dispatch.test.ts` 写「背靠背 `sendInput`，`captureCheckpoint` 让出事件循环时 `adapter.prompt` 不被并发调用且第二条严格排队后派发」（RED）→ 重构 `sendInput`/`tryStartDispatch`/`processPrompt(token)`（GREEN）→ 补 v1 同步完成与 v2 状态边沿事件顺序测试，逐条推进（RED→GREEN）。
2. **令牌防串扰与 v2 宽限切片**：先写「旧周期 RPC resolve/reject/定时器迟到不得释放新周期/不得 drain」与「v2 RPC 成功 1.5s 无状态跃迁释放并 drain，且无任何外部事件发出」（RED）→ 实现 `PromptDispatchToken`/`completeDispatch`/`noStateGraceTimer`/`handleStateUpdate` 所有权规则（GREEN）；再补长任务 `running` 不被宽限释放、同态幂等、宽限内到达 `running` 取消定时器测试。
3. **配置门豁免切片**：先写「`setModel` 在途 5s 超时后 `configGateExpired` 豁免仅跳过 `configApplyInFlight===0`，仍保持单所有权且当前轮结束后下一条输入继续放行；配置链收敛清零后清除豁免」（RED）→ 改 `drainAfterConfigApply`/`trackConfigApply`/`clearConfigApplyGate`/`tryStartDispatch`（GREEN）；回归 `T-AGCFG1~5`。
4. **基础设施切片**：先写 config 默认值/fail-fast 测试与 `sessionService.isResumeInFlight` 测试（RED）→ 实现配置项与只读方法（GREEN）。
5. **`CompactCoordinator` 阶段机切片**：按「`startCompactFlow` 登记先于发送/发送失败清理并降级」「压缩 `idling` 经闸门复核后下发后续提示词且至多一次」「`AWAITING_FOLLOWUP_ACTIVITY` 后续轮次 idling 清理并返回 false」「兜底 running 延后不提前下发 / idling 直发 / 未就绪与 resume 在途 ended 延后 / ended 无在途清理」「裸 idling 重置短兜底」「观察定时器从实际下发时刻起算完整窗口」「实时 running/requires_action 取消」「超时前 AcpMessage 补证命中取消 / 未命中或仅排除类型触发重试」「发送失败与超时均在释放 NodeSessionGate 后调用 `scheduleInterruptionRetry` 并传捕获 `executionEpoch`」「绑定/节点/实例失效清理不补发不重试」「新流程取代/结束/移除/受控关闭/TTL 清理与旧回调失效」逐条写测试（RED→GREEN）；使用 fake timers、mock `sessionService`/`WorkflowInstance`/`AcpMessage`/`scheduleInterruptionRetry`，真实 `NodeSessionGate` 验证非重入与等待语义。
6. **编排集成切片**：先更新 `orchestrator.test.ts` mock 与旧断言（T-ORC8/T-CPCT3 改为两阶段/流程作用域），新增路由顺序（`handleSessionIdled` 先 coordinator 后 DB 守卫）、状态事件路由、结束/移除/受控关闭/完成/重启清理、发送失败降级（RED）→ 实现 `orchestrator.ts`（GREEN）；再补 `instance.test.ts` 删除清理（RED→`instance.ts` GREEN）。
7. **契约/文档切片**：先更新 `contracts/*` 注释/语义与领域模型文字（无运行时代码影响），核对无 schema 漂移；再跑全部门禁与回归。
8. **L3 API 切片**：按独立 API spec 编写 `workflow-compact-prompt-reliability.test.ts` 与 support（可先 RED 对未实现接口失败，禁止放宽断言）；启动 Aspire 后逐组修复实现；最后串行跑新增 + 既有 API 回归（禁止与 E2E 并行）。
9. **L4 收口**：既有 E2E 与各服务 build/lint/单测串行回归；核对领域模型文字补全、上线单与验收 checklist。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `50-会话与交互`（Session / AcpMessage / 控制器 ACP 运行时边界） | `AcpSessionBridge` 是控制器侧 ACP 传输适配边界：输入单消费 FIFO 与派发令牌收敛于 bridge 内部，不改变 ACP 协议状态机（`idle`/`running`/`requires_action` 边沿语义保持）、不合成外部事件；`SessionService` 增加只读 `isResumeInFlight`（不写入状态、不改变 resume 命令）；`AcpMessage` 仅作为只读补证事实源（复用既有 `{sessionId,createdAt}` 索引，不新增写入/字段/索引/订阅） | 不改 Session 持久状态机、`SessionQueuedPrompt` 唯一事实源、`session:status` 契约；bridge 内存队列/令牌非持久化事实源；`AcpMessage` 补证查询遵守主会话过滤口径（`direction='output'`、`subagentId=null`，排除系统类输出） |
| `60-工作流`（WorkflowInstance 聚合 / WorkflowEngine / 中断重试） | `CompactCoordinator` 是进程内调度应用服务（与既有 `transitionMutex`/中断等待器同口径）：按 `sessionId` 单活管理压缩流程生命周期、两阶段下发、活性观察与清理；`WorkflowOrchestrator` 仍是返工/复工/会话事件应用服务入口，负责把压缩流程挂到既有引擎 hook 与 `handleSessionIdled` 路由顺序上；观察超时/发送失败复用既有 `InterruptRetryService` 与 10 次预算，不新增第二套重试状态/字段 | `CompactFlow` 不是新聚合、不是交接权威；节点/实例状态始终以 MongoDB 为准，流程仅作调度加速与抑制器；`NodeSessionGate` 保护节点会话动作与引擎落库的顺序（**非重入**：重试触发必须在释放闸门后）；极快 `idling` 经闸门等待引擎落库后复核状态/绑定；不持有实例锁跨等待；不修改 `TRANSITIONS` 与节点 4 个会话行为字段 |
| `20-工作区` / 多租户隔离 | 压缩流程所有异步回调（兜底定时器、观察定时器、会话事件）按 `flow.workflowInstanceId` 经 `runWithInstanceSystemWorkspace` 还原目标实例持久化系统工作区/租户上下文；读取实例显式 `runWithWorkspace(undefined)` 避免请求 ALS 注入过滤；发送后续提示词与重试前复核实例未删、节点绑定 `sessionId`、节点 `RUNNING`/`REWORK` 与 `executionEpoch` 围栏 | 不绕过 `actorFilter`/工作区可见性/只读拦截；不跨实例/节点/租户操作；不新增权限点；控制器 WS 鉴权与会话归属不变 |
| `30-控制器` / 其它上下文 | 控制器在线状态与并发队列等不参与本流程；`controller-api`/`admin-api`/`cloud-controller` 边界不变；agent-gear 修改仅限 ACP bridge 内部输入派发，不触碰 socket 鉴权、云容器 supervisor、模板/知识库扫描、GitHub 凭据 | 零跨上下文协议变更；混合版本兼容（提案 §3.2） |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（无前端变更，仅 `graphql:check`/`build` 零漂移确认）、L2 前端 unit/browser（既有回归，无新增）、L3 后端 API 集成（独立 spec `20261229-feat-workflow-compact-prompt-reliability-api-spec.md`，落地 `tests/api/src/agent-api/workflow-compact-prompt-reliability.test.ts`）、L4 精简 E2E（仅既有回归，不新增）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 控制器 unit | 输入 FIFO 与单派发所有权 | 背靠背 `sendInput` 在 `captureCheckpoint` 挂起时第二条入队不并发 `adapter.prompt`；严格 FIFO；drain 下一条时机；handoff 首条 prompt 走同一 `tryStartDispatch` | `packages/agent-controller/src/acp/bridge.dispatch.test.ts` | `pnpm --dir packages/agent-controller test src/acp/bridge.dispatch.test.ts` |
| 控制器 unit | v2 完成判定与无状态宽限 | v2 RPC 成功 1.5s 无状态跃迁释放+drain、不合成外部事件、记录 `acp_v2_prompt_completed_without_state_transition`；宽限内 `running` 取消定时器；长任务 `running` 超宽限不被释放；`running`/`requires_action` 边沿不释放所有权；`(running\|requires_action)->idle` 先事件后 drain；`idle→idle` 幂等；RPC 失败（idle/running 两态）收敛+drain；自定义/非法 `ACP_V2_NO_STATE_GRACE_MS` | `packages/agent-controller/src/acp/bridge.dispatch.test.ts` | 同上 |
| 控制器 unit | 令牌防串扰与停止清理 | 旧令牌迟到 RPC resolve/reject/宽限定时器不释放新周期/不误 drain（`acp_dispatch_stale_completion_ignored`）；v1 同步返回成功/异常完成与 drain；`stop`/`suspend`/`emitStopped`/`handleError` 清空队列、取消定时器、令牌失效、迟到回调无副作用；`stop` 无定时器残留 | `packages/agent-controller/src/acp/bridge.dispatch.test.ts`、`bridge.test.ts` | 同上 |
| 控制器 unit | 配置应用门零回归（#762） | 5s 超时 `configGateExpired=true` 仅豁免 `configApplyInFlight===0`，仍保持单所有权且当前轮结束后下一条输入继续放行；配置链失败不阻断；配置链收敛归零清除豁免/定时器；`T-AGCFG1~5` 原断言保持 | `packages/agent-controller/src/acp/bridge.dispatch.test.ts`、`bridge.test.ts` | `pnpm --dir packages/agent-controller test` |
| 控制器回归 | 既有桥接能力 | 初始 mode/model、能力快照、providers、checkpoint、dual-stack、scope 等既有测试全绿 | `bridge.test.ts`、`dual-stack.integration.test.ts`、`bridge.scope.test.ts` 等 | `pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build` |
| agent-api unit | 配置与基础设施 | 三个 env 默认/显式/非法 fail-fast；`sessionService.isResumeInFlight` 无记录/在途/状态事件清除/TTL 惰性清理；既有 resume 幂等回归 | `servers/agent-api/src/config/index.test.ts`（或 `workflow-compact-config.test.ts`）、`services/session.test.ts` | `pnpm --dir servers/agent-api test src/config src/services/session.test.ts` |
| agent-api unit | `CompactCoordinator` 阶段机与兜底 | 登记先于发送/发送失败清理并返回 false；压缩 `idling` 经闸门等待落库+复核绑定后下发后续提示词至多一次；后续轮次 `idling` 清理并返回 false；兜底 `running`/未就绪/`ended + isResumeInFlight` 延后重检不提前下发，`idling` 直发，`ended` 无在途/`isResumeInFlight=false`/会话缺失清理；`reconcileIdleFallback` 与 `reconcileActivityWatchdog` 的 `{ exists:false }` 直接清理 `instance_deleted`；裸 `idling` 重置短兜底窗口；TTL 到期清理+告警；新流程取代旧流程、旧定时器与迟到回调失效；`onSessionEnded` 按 `isResumeInFlight` 防御性判断/清理 | `servers/agent-api/src/services/workflow/compact.test.ts` | `pnpm --dir servers/agent-api test src/services/workflow/compact.test.ts` |
| agent-api unit | 活性观察、补证与重试围栏 | 观察窗口从实际下发时刻起算完整 20s（延迟压缩 15s 后不误触发）；实时 `running`/`requires_action` 取消观察；超时前 AcpMessage 只读补证（`direction='output'`、`subagentId=null`、`createdAt > followUpDispatchedAt`、排除 `notice`/`compaction`/`error`/`permission_request`、`limit 1`、`$nin` 断言）命中取消/未命中触发重试（含 `type='error'`/`permission_request` 过滤边界的单测锁定）；观察超时读到 `creating`/`connecting`/`disconnected` 时保持 `AWAITING_FOLLOWUP_ACTIVITY` 并以兜底间隔重布防 `reconcileActivityWatchdog`（不调用 `reconcileIdleFallback`/不重试）；`NodeSessionGate` 非重入（发送失败/超时在释放闸门后调用 `scheduleInterruptionRetry` 并传捕获 `executionEpoch`）；绑定变化/节点非活跃/实例删除清理不重试；系统工作区/无 ALS 回调；日志字段统一 `workflowInstanceId` 且无提示词正文 | `servers/agent-api/src/services/workflow/compact.test.ts` | 同上 |
| agent-api unit | 编排集成与生命周期 | `handleSessionIdled` 先 coordinator（true 直接返回，false 走既有 DB 守卫+IDLED 重试）；状态事件路由（running/裸 idling 转 coordinator，idleEdge 不重复）；rework/resume 两阶段（`startCompactFlow` 参数 `workflowInstanceId/nodeId/kind/followUp.content`；false 降级直发+warn；无压缩路径单条直发）；ended/removed/受控关闭/节点完成/重启清理；instance 删除清理；no-console 守卫 | `servers/agent-api/src/services/workflow/orchestrator.test.ts`、`instance.test.ts`、`interrupt-retry.test.ts` 等 | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api run lint` |
| 契约/领域 | 文档合规 | 契约注释/WS 语义/观测日志元数据表与实现一致；无 GraphQL/WS schema/操作变更；领域模型 `60/00` 过滤口径文字补全且无新增领域事实；`AGENTS.md` 未追加细目 | `contracts/*`、`docs/knowledges/domain/60-工作流/00-上下文概览.md` | 人工/PR 评审 + `git diff --stat` |
| L3 API 集成 | 端到端可观察行为 | 独立 spec `API-CPR1~15`：返工/复工正常两阶段、无状态跃迁短兜底、长压缩 running 延后与观察窗口起点、观察超时复用中断重试、AcpMessage 补证命中取消、排除类型不命中触发重试、后续轮次 idle 正常停滞重试且不二次触发、手动重启/ended/resume 在途/实例删除清理、无压缩/新会话零回归、顺序多次返工、团队租户系统工作区还原 | `tests/api/src/agent-api/workflow-compact-prompt-reliability.test.ts` + `-support.ts` | `pnpm --dir tests/api test src/agent-api/workflow-compact-prompt-reliability.test.ts`（Aspire 环境，串行） |
| L3 API 回归 | 既有套件 | `workflow-session-behavior.test.ts`、`workflow-interrupt-retry.test.ts`、`workflow-retry-restart-race.test.ts`、`workflow*.test.ts`、`session-queue.test.ts`、`multi-tenant.test.ts` 等全部通过（串行；禁止与 E2E 并行） | `tests/api/src/agent-api/**`、`tests/api/src/controller-api/**` | `pnpm --dir tests/api test` |
| 前端回归 | 零改动确认 | `graphql:check` + `build` + `lint` + `test:unit` + `test:browser`；`admin-web` build/test | `apps/agent-web`、`apps/admin-web` | 见 §3.6 |
| L4 E2E 回归 | 既有黄金路径 | 既有工作流/会话 E2E（含无压缩/新会话/返工/复工会话行为、中断重试）串行通过；不新增 UI 用例 | `tests/e2e` 既有 spec | 与 API 串行执行（禁止并行同一套服务） |

**回归底线**：既有 `workflow-session-behavior.test.ts`（含 T-SB-API4b 默认原始会话不压缩单条提示词零回归）、`workflow-interrupt-retry.test.ts`、`workflow-retry-restart-race.test.ts`、`workflow.test.ts`、`workflow-concurrency-queue.test.ts`、`controller-api` 的 `acp-session-manager`/`session-command`/`socketio` 测试、`packages/agent-controller` 全部既有测试与 `servers/agent-api` 全部既有测试必须通过；不得弱化会话状态/执行代次围栏/重试次数上限/错误文案/零副作用断言。

## 6. 数据模型与迁移执行顺序

### 6.1 持久化模型：无变更

| 集合 / 资源 | 本次变动 | 说明 |
|---|---|---|
| `workflowinstances`（节点 `status`/`sessionId`/`executionEpoch`/`retryCount`/`nextRetryAt`/`retryPhase`/`retryDeadlineAt`/`retryTrigger`/`failInfo` 与节点 4 个会话行为字段 `reworkSessionBehavior`/`reworkCompactOriginalContext`/`resumeSessionBehavior`/`resumeCompactOriginalContext`） | 零改动 | 不新增/修改字段、枚举、索引；压缩流程不写节点字段，不修改节点状态机；重试沿用既有字段与 `scheduleInterruptionRetry` |
| `sessions` | 零改动 | `resume` 在途门槛为既有进程内 `resumingSessions`（仅新增只读查询方法），不落库 |
| `acpmessages` | 零改动 | 仅作为只读补证事实源；复用既有 `{sessionId:1,createdAt:1}`（及 `{sessionId:1,subagentId:1,createdAt:1}`）索引，`limit 1` 投影 `_id`；不新增类型/字段/索引/写入 |
| 迁移脚本（`servers/agent-api/src/migrations/**`） | 零改动 | 无新增迁移、无 `runMigrations` 登记变更；生产 `autoIndex=false` 无需新增索引迁移；无集合/字段回填 |
| Redis keys / 频道 / 队列 | 零改动 | 不新增 `session:message` 订阅、`session:status` 频道/字段/事件；复用既有 `session:message`/`session:status`/`session:command` |
| 进程内模型（不落库） | 代码新增 | `CompactFlow`（`agent-api` 按 `sessionId` 单活，字段见 §3.2.3/提案 §4.2；内部字段命名 `workflowInstanceId`；定时器 unref；TTL 清理）与 `PromptDispatchToken`（`agent-gear` 按 bridge 单活，`dispatchId`/`message`/`rpcSettled`/`stateProgressObserved`/`noStateGraceTimer`）；重启即丢，不引入持久化事实源 |

### 6.2 数据不变量（对应提案 §4.3）

1. **单派发所有权**：同一 bridge 任意时刻至多一个 `PromptDispatchToken`；所有权在 `captureCheckpoint` 等任何 `await` 之前同步取得；`tryStartDispatch` 条件检查与置位不可被异步打断。
2. **单活压缩流程**：同一 `sessionId` 至多一个活跃 `CompactFlow`；新流程登记取消旧流程（`compact-flow-superseded`），旧定时器与迟到回调按 `flowId` 失效。
3. **后续提示词至多一次**：`followUpDispatched` 与 `flowId` 共同保证压缩 `idling` 与兜底竞争不重复 `addMessage`；`running` 不提前下发，压缩期间后续提示词不进入会话消息流/控制器队列。
4. **抑制作用域精确**：仅压缩轮次 `idling` 被流程消费；后续提示词轮次 `idling` 清理流程并交回既有空闲停滞检测。
5. **流程清理完备**：结束清理全部定时器并移除 Map 条目；会话 `ended`（非 resume 在途）/`removed`/受控关闭/节点终态/实例删除/新流程取代/TTL 到期均清理，不泄漏、不补发幽灵提示词。
6. **无隐藏权威源**：`CompactFlow` 仅保存调度临时上下文，节点/实例状态始终以 MongoDB 为准；异步回调复核实例未删、节点绑定、节点状态、`executionEpoch`。

### 6.3 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 契约注释/语义与领域模型文字补全<br/>无 schema/字段变更"] --> B["2. agent-gear 发布<br/>bridge 单消费串行派发就绪"]
    B --> C["3. agent-api 发布<br/>CompactCoordinator/环境变量就绪<br/>无迁移、无启动初始化任务"]
    C --> D["4. 运行期<br/>返工/复工自适应新流程；创建/清理进程内流程与定时器"]
    D --> E["5. 重启/回滚<br/>进程内流程丢失由既有 ended/中断重试/人工重启兜底；无数据回滚"]
```

1. **无迁移**：不新增迁移文件、不改 `runMigrations`/启动顺序；`workflowinstances`/`sessions`/`acpmessages` 索引与字段保持现状；存量工作流模板/配置/实例无需改动或回填。
2. **配置启动顺序**：`agent-api` 启动时校验三个新 env（缺省/空白取默认；显式非法 fail-fast 启动失败，与其它严格 env 一致）；`agent-gear` 的 `ACP_V2_NO_STATE_GRACE_MS` 非法/缺省回落默认 `1500`，不阻断启动。
3. **发布顺序**：先发布 `agent-gear`（控制器与云容器工作容器镜像，向后兼容旧 `agent-api` 的盲发双消息；旧 bridge 仍存在竞态但新 agent-api 两阶段+观察降低挂起概率）；再发布 `agent-api`（两阶段下发+活性观察+自动恢复；兼容旧 `agent-gear`）。`admin-api`/`controller-api`/`cloud-controller`/`agent-web`/`admin-web` 保持原版本。
4. **重启恢复**：`CompactCoordinator` 与 `PromptDispatchToken` 为进程内状态，重启后丢失；节点保持 `RUNNING`/`REWORK`，由既有中断自动重试（`ended`/`idling` 事件或调度扫描）与人工重启路径恢复；不产生错误提示词补发。
5. **混合版本**：见提案 §3.2；无持久化/事件形状依赖，不读取对方新字段。
6. **回滚**：无数据回滚脚本；回滚应用镜像即可（详见 §7.2）。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前门禁：`packages/agent-controller` `pnpm test` + `pnpm run build` 全绿（含新 `bridge.dispatch.test.ts` 与既有 `bridge*`/`dual-stack.integration`）；`servers/agent-api` `pnpm test` + `pnpm run build` + `pnpm run lint` 全绿（含新 `compact.test.ts`、更新 `orchestrator.test.ts`/`instance.test.ts`/`session.test.ts`/config 测试、`no-console` 守卫）；`apps/agent-web` `graphql:check`/`build`/`lint`/`test:unit`/`test:browser` 与 `apps/admin-web` build/test 通过；`tests/api` 新增 `API-CPR1~15` + 全部既有回归串行通过；`tests/e2e` 既有工作流/会话黄金路径串行通过（**API 与 E2E 禁止并行同一套服务**）。
   - 文档门禁：契约注释/语义与 `contracts/observability.md` 日志元数据表提交；领域模型 `60-工作流/00-上下文概览.md` 过滤口径文字补全与代码一致；本计划与独立 API spec 已在分支提交；无 `AGENTS.md` 功能细目追加。
   - 环境确认：既有 `MONGODB_URI`/`REDIS_URL`/`INTERNAL_API_TOKEN` 等正常；无新增迁移/集合/索引/端口/频道/依赖；新增 4 个 env 均有默认值，可不在部署参数中显式配置（如需调优按 §7.4）。
2. **发布 `agent-gear`（控制器 / 云容器工作容器镜像）**
   - 按既有控制器发布通道发布本地控制器与云容器镜像（agent-gear 版本可沿用现有镜像构建流程）；确认镜像内含 `bridge.ts` 串行派发修复。
   - 观察控制器日志：无新增未预期 `acp_v2_prompt_completed_without_state_transition` 暴增（正常仅内部 slash command 偶发）；无 `acp_dispatch_stale_completion_ignored` 异常；无 `no-console`/构建异常；`acp:message`/`acp:session:state`/`acp:prompt:*` 载荷与既有版本一致。
   - 验证单会话连续发送两条输入（或返工压缩+提示词）不会并发进入 `adapter.prompt`，`inputQueue` 顺序消费；`/compact` 等无状态跃迁指令后下一条输入可被处理（宽限后释放）；长任务（已上报 `running`）不被提前放行；`setMode`/`setModel` 在途 5s 超时后输入仍可派发且不绕过单所有权。
3. **发布 `agent-api`**
   - 部署镜像；启动无新增迁移日志（无迁移条目）、无新增 env 配置错误（如显式配置非法值将 fail-fast，移除/修正即可恢复）；无 `no-console`/观测漂移。
   - 验证日志组件 `workflow-compact` 在返工/复工开启自动压缩时出现 `compact-flow-registered`（字段含 `workflowInstanceId`、`sessionId`、`nodeId`、`flowId`、`kind`）；压缩轮次 `idling` 后出现 `compact-followup-dispatched`（含 `viaIdleFallback`、`followUpDispatchedAt`）；无活动超时出现 `compact-watchdog-timeout`/`compact-activity-observed`/`compact-flow-cancelled` 等预期事件；日志不含提示词/消息正文/凭据。
   - 验证 GraphQL schema/操作与前版本一致（无新增/删除字段/枚举/错误码），既有工作流节点/会话详情正常展示。
4. **发布后验证（低成本、仅测试/试点）**
   - 在测试/试点工作流节点开启「复用原会话 + 自动压缩上下文」：打回返工/复工，观察 `/compact` 先下发、压缩轮次完成后返工/继续提示词下发并继续执行；压缩无状态跳变 Harness 在短兜底后继续下发；长压缩（>5s）期间不提前下发后续提示词，结束后再下发并给予完整观察窗口。
   - 异常注入/演练（可选，测试环境）：压缩后不产生任何 Agent 输出/运行状态 → 约 20s 后 `compact-watchdog-timeout` 并复用既有中断自动重试（`retryCount+1`/重试进度可见）；重试用尽按既有 `RETRY_FAILED` + 人工介入待办；压缩期间手动重启/再次打回/删除实例/会话关闭后旧流程不补发提示词、不覆盖人工操作。
   - 观察 `agent-api`/`agent-gear` 日志与既有中断重试/重试失败看板一个观察窗口（至少覆盖一次 20s 观察与一次兜底重检），无异常增长；无新增 Redis 频道/消息放大。
5. **验收与归档**
   - 串行执行 `tests/api` 新套件 + 既有回归与 `tests/e2e` 既有回归；确认 PRD 成功标准逐条满足；记录验收结果（不修改 PRD/提案已评审正文）；如需领域模型微调以代码事实回写并随 PR 提交。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| 仅发布 `agent-gear` 后发现异常 | 回滚控制器/云容器镜像到上一版本 | `agent-api` 尚未发布（仍为旧盲发双消息逻辑），旧 bridge 恢复既有竞态/无状态卡死风险但功能可用；无数据影响/无 schema 变更；无需重启 `agent-api` |
| `agent-gear` 与 `agent-api` 均已发布后发现异常（优先回滚 `agent-api`） | 将 `agent-api` 镜像回滚到上一版本，保留新 `agent-gear` | 新 `agent-gear` 的单消费串行派发向后兼容旧 `agent-api` 的盲发双消息（队列严格按序消费、不并发撞入），旧平台逻辑可继续工作；压缩两阶段/活性观察/自动恢复退回旧行为（`compactInFlight` 一次性抑制 + 盲发双消息），旧问题风险随回滚恢复，但无数据损坏、无提示词重复/错误补发；进程内流程随回滚丢失、既有重试/人工重启路径仍可恢复节点 |
| 回滚 `agent-api` 后仍异常 / 需完全回退 | 再回滚 `agent-gear` 镜像到上一版本 | 恢复至发布前完整行为；无 DB/Redis/契约变更需要回滚；无数据迁移 |
| 新环境变量配置错误导致 `agent-api` 启动失败 | 移除/修正 `WORKFLOW_COMPACT_*` 非法值或直接留空使用默认值后重启 | 三个变量均严格正整数 fail-fast；缺省/空白取默认，回滚 env 后服务正常启动 |
| 压缩流程误清理/误重试（观测到异常） | 回滚 `agent-api` 镜像（如仍需可同时回滚 `agent-gear`） | 不修改持久化状态；正在进行的压缩流程丢失由既有中断自动重试/人工重启兜底；已触发重试产生的 `retryCount`/状态字段按既有语义保留，无需也不应手工回滚重试字段（避免二次不一致） |
| 控制器侧误判提前放行/队列顺序异常 | 回滚 `agent-gear` 镜像；必要时 `agent-api` 一并回滚 | 旧 bridge 重新引入原有竞态风险；新平台两阶段下发仍可降低并发概率，但无状态跃迁指令仍可能受旧 bridge 队列卡死影响（由 `agent-api` 短兜底/观察部分缓解）；无数据变更 |

### 7.3 监控告警

- **结构化日志事件（pino JSON，统一字段 `workflowInstanceId`、`sessionId`、`nodeId`、`flowId`、`dispatchId`、`reason` 等）**：
  - `workflow-compact` 组件：`compact-flow-registered`（info）、`compact-followup-dispatched`（info，含 `viaIdleFallback`/`followUpDispatchedAt`）、`compact-idle-fallback`（info，`action=dispatched/rescheduled/cleaned`、`deferredReason=running/not_ready/resume_in_flight`）、`compact-followup-send-failed`（warn，`err` 字段）、`compact-activity-observed`（info，`source=running/requires_action/assistant_output_proof`）、`compact-watchdog-timeout`（warn，重试触发失败用 error，含 `waitMs`/`proofQueryMs`/`retryAction`）、`compact-flow-cancelled`/`compact-flow-superseded`/`compact-flow-expired`（info）、`compact-suppression-expired`（warn）；既有 `compact-failed`（warn，压缩指令发送失败降级）。
  - `acp-bridge` 组件：`acp_v2_prompt_completed_without_state_transition`（info，`dispatchId`/`graceMs`）、`acp_dispatch_started`/`acp_dispatch_released`/`acp_dispatch_stale_completion_ignored`（debug）、既有 `acp_config_apply_gate_timeout`（warn，保留）。
- **建议告警（基于既有日志/指标管道，不新增高基数指标通道）**：
  - `compact-watchdog-timeout`（warn/error）持续增长：压缩后后续提示词未被 Agent 消费或观察口径误判；按 `workflowInstanceId`/`nodeId`/`sessionId` 排查节点是否进入 `RETRY_FAILED`。
  - `compact-followup-send-failed` 出现：会话结束/围栏拒绝/发送异常；关注是否伴随人工重启/删除/绑定变化的正常清理，若持续出现且 `retryAction=skipped/abandoned` 增多需排查围栏/生命周期缺口。
  - `compact-suppression-expired`（流程 TTL 到期）与 `compact-idle-fallback` `rescheduled` 高频：长压缩/未就绪/`resume_in_flight` 长期不收敛或定时器泄漏；结合 `compact-flow-cancelled`/`compact-flow-expired` 观察流程收敛。
  - `acp_v2_prompt_completed_without_state_transition` 突增：某 Harness 大量无状态跃迁指令；关注是否伴随下一条输入稍后到达 `running`（宽限窗口调优信号，可调整 `ACP_V2_NO_STATE_GRACE_MS`）。
  - `acp_dispatch_stale_completion_ignored` 增长：发现迟到回调/令牌竞争缺口；`acp_config_apply_gate_timeout` 增长：配置应用链卡住（#762 既有告警保留）。
  - 工作流节点维度：`RUNNING`/`REWORK` 长期停留但无新消息/重试字段变化（既有中断重试/人工介入看板）；`retryCount` 增长/`RETRY_FAILED` 与 `compact-watchdog-timeout` 关联排查；`compact-flow-registered` 与 `compact-followup-dispatched` 差值长期偏高提示压缩/兜底未完成。
- **排障面**：GraphQL 工作流节点 `status`/`retryCount`/`nextRetryAt`/`retryPhase`/`failInfo` 与节点会话 `sessionMessages`（顺序展示压缩指令、返工/继续提示词、Agent 输出，验证不重复/不串入）；Redis `session:status` 载荷（仅既有状态/`promptCompleted`/`requiresAction`）；`acpmessages` 主会话输出与 input 顺序；日志 `flowId`/`dispatchId` 串联一次流程；不打印消息正文/Token/凭据。

### 7.4 环境变量清单

| 变量 | 默认值 | 作用域 | 说明 |
|---|---|---|---|
| `WORKFLOW_COMPACT_IDLE_FALLBACK_MS` | `5000`（5s） | `servers/agent-api` | 压缩等待短兜底周期（ms）：兜底到期读会话状态，`running`/未就绪/resume 在途 `ended` 延后重检，`idling` 才下发后续提示词；严格正整数，非法启动 fail-fast；留空取默认；建议保持默认（5s） |
| `WORKFLOW_COMPACT_ACTIVITY_WATCH_MS` | `20000`（20s） | `servers/agent-api` | 后续提示词实际下发成功后的活性观察窗口（ms）；PRD 约定约 15–30s；严格正整数，非法启动 fail-fast；留空取默认 |
| `WORKFLOW_COMPACT_FLOW_TTL_MS` | `300000`（5min） | `servers/agent-api` | 压缩流程安全清理上限（ms，防定时器/条目泄漏）；到期记录 `compact-suppression-expired` 并清理；严格正整数，非法启动 fail-fast；留空取默认 |
| `ACP_V2_NO_STATE_GRACE_MS` | `1500`（1.5s） | `packages/agent-controller`（agent-gear） | ACP v2 `session/prompt` RPC 成功返回后无状态跃迁的宽限窗口（ms）；到期释放派发所有权并 drain 队列且不合成外部事件；空白/缺省/非法回落默认 `1500` |
| 既有变量（无需新增） | — | — | `MONGODB_URI`、`REDIS_URL`、`INTERNAL_API_TOKEN` 等既有配置不变；不新增 Secret/端口/频道/依赖/数据库迁移 |

> 上线检查确认生产未改动既有 `MONGODB_URI`/`REDIS_URL`/认证配置；4 个新增变量均有安全默认值，Aspire/Compose manifest 无需强制修改（按需通过部署参数显式声明以便运维调优）；不新增测试专用环境开关。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以当前主分支代码为准）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `packages/agent-controller/src/acp/bridge.ts`（2011 行）：当前 `promptDispatching: boolean`（L306）、`inputQueue: QueuedInput[]`（L307）、`configApplyInFlight`/`configApplyChain`/`configGateTimer`（L309-311）；`sendInput`（L1012-1024）在 `lastRunState==='idle' && !promptDispatching` 且 `configApplyInFlight===0` 时直接 `void processPrompt(message)`；`processPrompt`（L1062-1131）在 `await captureCheckpoint` 之后才 `promptDispatching = true`（L1091）；`handleStateUpdate`（L1026-1060）在任意状态变化时 `promptDispatching = false`（L1036），仅 `(running\|requires_action)->idle` 时 drain 下一条；`drainAfterConfigApply`（L771-797）5s 超时后直接 `deliverQueuedAfterConfigApply`→`processPrompt`；`flushInputQueue`（L1509-1512）在初始化后直接 `processPrompt`。 | 按提案 §5.1 重构为 `PromptDispatchToken` + `tryStartDispatch` + `configGateExpired`；保留 `QueuedInput` 结构与既有 handoff/checkpoint/终端/权限逻辑；`handleStateUpdate` 的 `running` 边沿不再释放所有权；`drainAfterConfigApply` 不再绕过所有权；`flushInputQueue` 委托 `tryStartDispatch`。适配器与 socket 路由零改动。 |
| F2 | `servers/agent-api/src/services/workflow/compact.ts`（92 行）当前为 `compactInFlight: Map<sessionId, timer>` 一次性抑制模块，导出 `isCompactInFlight`/`consumeCompactInFlight`/`clearCompactInFlight`/`runCompactPipeline`；仅 `orchestrator.ts` 与 `orchestrator.test.ts` 引用；`runCompactPipeline` 默认超时借用 `INTERRUPT_RETRY_IDLE_TIMEOUT_MS`（5 分钟）且总是 `addMessage` 后返回，不等待压缩完成；`orchestrator.ts` `reworkNodeSession`（L402-419）/`resumeNodeSession`（L448-463）在 `runCompactPipeline` 返回后继续 `addMessage` 后续提示词（盲发双消息）；`handleSessionIdled`（L175-198）在 `withSessionInstance` 内、`node.status` 守卫之后才 `consumeCompactInFlight(sessionId)` 并 `return`，导致后续提示词轮次空闲与后续无新 `idling` 时无重试机会。 | 按提案 §5.2 重写为 `CompactCoordinator`；移除旧导出（同步更新 `orchestrator.ts`/`orchestrator.test.ts`/`compact.test.ts`）；`handleSessionIdled` 路由前移到 `withSessionInstance` 之前；返工/复工不再盲发后续提示词（压缩指令发送失败才降级直接发）；`CompactCoordinator` 不 import `orchestrator.ts`（保持无循环依赖；`resolveCompactCommand` 来自 `../harness-config.js`）。 |
| F3 | `servers/agent-api/src/services/session.ts`：`SessionStatusEvent`（L154-166）已含 `sessionId`/`status`/`promptCompleted`/`requiresAction`/`statusSeq`/`error`/`reason`/`protocolMode`；`resumingSessions: Map<string, number>`（L313）私有，`resumeLocked` 写入 TTL 门槛（L2146/L2219），`notifySessionStatus`（L354-372）**先 `this.resumingSessions.delete(event.sessionId)`，再依次通知 `sessionStatusListeners`**（后者会触发 orchestrator `handleSessionStatusEvent → handleSessionEnded → onSessionEnded`）；`controller-api` `resumeSession`（`acp-session-manager.ts` L2117-2152）在向控制器 `emit('acp:resume')` **之前**已 `Session.findByIdAndUpdate({status:'connecting'})` 并 `publishStatus('connecting')`，因此延迟 `acp:resume` 回执期间 DB 状态为 `connecting`、`isResumeInFlight` 已为 `false`（`session:status connecting` 清门槛）；存在 `getSessionStatusRaw(sessionId): Promise<string\|null>`（只读 DB 状态，缺失返回 null）与 `isControlledStop`；**尚无** `isResumeInFlight` 只读公开方法。 | 新增只读 `isResumeInFlight(sessionId)`（含 TTL 惰性清理），不改变 `resume`/门槛写入语义；`getSessionStatusRaw` 复用；`session-lifecycle-subscriber.ts`（L39-172）已对所有 `session:status` 调用 `notifySessionStatus` 并对 `idling + promptCompleted` 调用 `notifySessionIdled`，裸 `idling` 不触发 `notifySessionIdled`，无需修改订阅层；`isResumeInFlight` 真实保护窗口是 `reconcileIdleFallback` 在首个 `session:status` 到达前读到 DB `ended`（门槛仍持有），`onSessionEnded` 中检查仅防御性；慢 `resume` 的 `connecting >5s` 兜底延后由 API-CPR11 覆盖；`ended + isResumeInFlight` 毫秒级窗口由 `compact.test.ts`/`session.test.ts` 确定性覆盖（共享 Aspire 健康环境无法用 fake 延迟 `ackAcpResume` 撑住 >5s）。 |
| F4 | `servers/agent-api/src/services/workflow/orchestrator.ts`：`register()`（L52-74）注册 `onSessionEnded/onSessionRemoved/onSessionIdled/onSessionStatus`；`handleSessionStatusEvent`（L76-96）当前仅处理 `ended`（受控关闭判 `resource_scope_release`/`isControlledStop` → `cancelControlledSessionRetry`，否则 `handleSessionEnded`）；`withSessionInstance`（L113-136）经 `runWithInstanceSystemWorkspace` + `runWithWorkspace(undefined)` 读实例；`endNodeSession`、`restartNodeSession`、`retireNodeRestartSession` 为既有 hook；`nodeSessionGate` 已导出且 `engine.ts` 在 `transition`/`transitionFenced`/`transitionSequence` 的 `withNodeGates`（L789/L1049）持 `(instanceId,nodeId)` 闸门，`interrupt-retry.ts` 在 `scheduleInterruptionRetry`（L148）内部 `nodeSessionGate.runExclusive`；`KeyedMutex` 非重入。 | 按提案 §5.2.3/§5.2.4 扩展 `handleSessionStatusEvent` 路由 `running`/裸 `idling` 到 coordinator，`ended`/`removed`/受控关闭清理流程；`handleSessionIdled` 先 coordinator 后 DB 守卫；`reworkNodeSession`/`resumeNodeSession` 改调 `startCompactFlow`；`endNodeSession`/restart/delete 挂清理；所有重试触发必须在 release `nodeSessionGate` 后调用并传闸门内捕获 `executionEpoch`（F4 事实确认 `scheduleInterruptionRetry` 自己会申请同节点闸门）。 |
| F5 | `servers/agent-api/src/models/acp-message.ts`（34 行）：`type` 枚举 `text/image/tool_call/tool_result/plan/error/compaction/notice/permission_request`；`subagentId` 默认 null；索引 `{sessionId:1,createdAt:1}`（L20）、`{sessionId:1,messageId:1}`、`{sessionId:1,subagentId:1,createdAt:1}`（L22）与 usage partial index；`SessionService.addMessage` 返回 `mapMessage`（L3624-3646）含 `createdAt` ISO 字符串。 | 补证查询复用既有 `{sessionId:1,createdAt:1}` 索引：`{ sessionId, direction:'output', subagentId:null, createdAt:{$gt: followUpDispatchedAt}, type:{$nin:['notice','compaction','error','permission_request']} }`，`select('_id').limit(1).lean()`；`followUpDispatchedAt` 优先取 `addMessage` 返回的 input 消息 `createdAt`（解析为 Date），解析失败回退发送前本地时间。无需新索引/字段/写入。 |
| F6 | `servers/agent-api/src/config/index.ts`：已有 `toPositiveIntStrict`（L32-39，缺省/空白取默认，非法 fail-fast）及 workflow 并发配置区（L267-278）；`server/agent-api` 单测使用 Vitest；`apps/agent-web`/`apps/admin-web` 无本次相关契约/组件；`contracts/workflow.graphql` 节点行为注释在 L412-417/L450-455；`contracts/agent-session-websocket.md` §2.40/§2.41 在 L1343-1374；`contracts/observability.md` §2 字段字典已含 `workflowInstanceId`（L36）并已有 §2.1 功能日志元数据先例。 | 新增三个严格正整数配置项（放在 workflow 配置区），`ACP_V2_NO_STATE_GRACE_MS` 由 `bridge.ts` 内部 helper 读取；契约按 §3.1 仅增注释/元数据小节；前端零改动。 |
| F7 | `servers/agent-api/src/services/workflow/compact.ts` 当前测试 `compact.test.ts` 与 `orchestrator.test.ts`（L57-60 mock `consumeCompactInFlight`/`runCompactPipeline`，T-ORC8/T-CPCT3 断言连续发送/一次性消费）需随语义演进重写；`tests/api/src/agent-api/workflow-resource-scope-support.ts` 提供 fake controller（`acp:start`/`acp:resume`/`acp:stop`/`acp:message` 记录、`autoAckAcp`、`emitPromptStart`/`emitPromptComplete`、`sessionToken`、`gql`/`waitFor`/`readWorkflowDoc`/`readSessionDoc`/`publishChannel` 等）；`workflow-retry-restart-race-support.ts` 提供 `ackAcpStart`/`ackAcpResume`/`publishSessionStatus`/`querySessionMessages`/`messageText`/`countNodePromptMessages`/`cleanupRaceFixtures`；`tests/api/src/agent-api/workflow-session-behavior.test.ts` 已有「默认原始会话返工」真实链路（T-SB-API4b）需零回归。 | API 集成测试复用上述 support，不新增第二套协议 mock；现有 orchestrator/compact 测试必须更新为新语义而非删除覆盖；`workflow-session-behavior.test.ts` 默认配置 `reworkCompactOriginalContext=false` 保持单条提示词路径，零回归。 |
| F8 | `docs/knowledges/domain/60-工作流/00-上下文概览.md`（L174-180/L297）与 `50-会话与交互/00-上下文概览.md`（L73）已在同一分支同步 Issue #946 方案；60/00 补证口径当前写「排除 `notice`/`compaction`」，未列 `error`/`permission_request` 与下界取 input `createdAt`；`02-上下文地图.md`/`00-领域模型库-索引.md` 已同步。 | 按裁决 C2 对 `60-工作流/00-上下文概览.md` 过滤口径做文字补全（不改语义编号/状态机/持久化字段）；其余领域模型零改动。 |

### 8.2 计划期裁决（含上游审核待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| C1 | **结构化日志字段命名统一**（审核待确认 1：技术提案 §7.3 部分事件用 `instanceId`，部分用 `workflowInstanceId`） | **统一使用 `workflowInstanceId`**：`compact-flow-registered`、`compact-followup-dispatched`、`compact-followup-send-failed`、`compact-idle-fallback`、`compact-activity-observed`、`compact-watchdog-timeout`、`compact-flow-cancelled` / `compact-flow-superseded` / `compact-flow-expired`、`compact-suppression-expired`、`compact-failed` 全部使用 `workflowInstanceId`；`CompactFlow` 内部字段也命名 `workflowInstanceId`（杜绝误用 `instanceId`）；在 `contracts/observability.md` 新增 §2.2 日志元数据表固化字段名（含 `sessionId`/`workflowInstanceId`/`nodeId`/`flowId`/`dispatchId`/`reason` 等）。不记录提示词/消息正文。 | 对齐 `contracts/observability.md` §2 字段字典与既有日志检索习惯，避免排障字段分裂；落点：§3.1 contract、§3.2.3 compact.ts、§3.2.1 bridge.ts、`compact.test.ts`/`bridge.dispatch.test.ts`。 |
| C2 | **`AcpMessage` 补证查询的 `type` 排除范围与时间下界**（审核待确认 2） | ① 排除集合确定为 `['notice','compaction','error','permission_request']`（`type: {$nin: [...]}`）：`error` 输出仅为错误信号不代表 Agent 已开始工作，`permission_request` 非 Agent 产出活动，`notice`/`compaction` 为系统元事件；② 保留 `direction:'output'`、`subagentId:null`（Mongo `null` 同时匹配显式 null/缺失）、`createdAt: {$gt: followUpDispatchedAt}`、`limit(1)`、`select('_id')`；③ `followUpDispatchedAt` 优先取 `addMessage` 返回的 input 消息落库 `createdAt`（`mappedMessage.createdAt` ISO 解析），缺失/非法时回退发送前本地 `new Date()`；④ 同步在 `docs/knowledges/domain/60-工作流/00-上下文概览.md` 过滤口径文字补全（不改领域事实/编号）。 | 避免仅产生错误输出/系统元事件即取消观察导致漏掉自动重试；input 消息落库 `createdAt` 与后续 `AcpMessage` 同由 agent-api 写入，消除跨服务时钟/极快响应导致的补证下界偏差；复用既有 `{sessionId,createdAt}` 索引，零新增索引。落点：§3.2.3 compact.ts、`compact.test.ts`、§3.4 领域模型文字、API-CPR6/7。 |
| C3 | **`ended -> resume` 冷唤醒裸 `idling` 的短兜底计时起点**（审核待确认 3） | **采纳重置策略**：`CompactCoordinator.onSessionStatusEvent` 在 `phase === 'AWAITING_COMPACT_IDLE'` 收到裸 `idling`（`status === 'idling' && promptCompleted !== true`）时，将 `compactIdleFallbackTimer` 重置为完整 `workflowCompactIdleFallbackMs` 窗口（清除旧 timer 重新布防）；**不标记 `compactIdleObserved`、不下发后续提示词、不清理流程**；流程 TTL 继续独立计时。冷唤醒耗时接近 5s 时避免旧 timer 在 Harness 尚未上报 `running` 时立即触发兜底读到 `idling`；兜底仍由 `running` 延后重检与后续 `idling` 事件兜底。 | 与提案 §5.2.1「`running` 延后重检不提前下发」及 §6.2 冷唤醒风险一致，降低误判概率且不改变状态机/对外行为；由单元测试 T-CMP 覆盖；不改变领域模型语义。落点：§3.2.3 compact.ts、`compact.test.ts`。 |
| C4 | **时间参数配置注入方式**（提案 §6.2 要求下游确定） | `agent-api` 三个参数（`WORKFLOW_COMPACT_IDLE_FALLBACK_MS=5000`、`WORKFLOW_COMPACT_ACTIVITY_WATCH_MS=20000`、`WORKFLOW_COMPACT_FLOW_TTL_MS=300000`）放入 `servers/agent-api/src/config/index.ts`，复用 `toPositiveIntStrict`（缺省/空白默认、显式非法 fail-fast）；`agent-gear` `ACP_V2_NO_STATE_GRACE_MS=1500` 在 `bridge.ts` 以模块内 helper 读取（与既有 `INITIAL_CONFIG_PENDING_TIMEOUT_MS` 同风格，空白/缺省/非法回落 1500，不引入 CLI 配置项）。测试通过 `vi.useFakeTimers()`/`vi.stubEnv` 注入，不改共享服务进程 env；API 集成测试使用默认值并通过 `waitFor` 有界等待。 | 与仓库严格 env 校验模式及 agent-gear 现有 bridge env 读取方式一致；避免测试专用开关；新增变量均有默认值不阻断部署。落点：§3.2.2、§3.4、§7.4。 |
| C5 | **压缩流程模块边界与清理挂点**（避免循环依赖/遗漏清理） | `CompactCoordinator` 收敛在 `servers/agent-api/src/services/workflow/compact.ts`，不 import `orchestrator.ts`；依赖 `sessionService`、`resolveCompactCommand`、`WorkflowInstance` 模型、`nodeSessionGate`、`runWithInstanceSystemWorkspace`/`runWithWorkspace`、`normalizeExecutionEpoch`、`AcpMessage`、`scheduleInterruptionRetry`、config、logger。清理挂点：`orchestrator` 的 `handleSessionStatusEvent`（受控 `ended`/非受控 `ended`/`removed` 路径）、`handleSessionIdled`（后续轮次 idle）、`endNodeSession`（DONE）、`restartNodeSession`/`retireNodeRestartSession`（节点重启，含 `retiredSessionId`）、`instance.deleteInstance`（实例删除）；兜底/观察回调自身亦校验节点绑定/活跃与实例存在（覆盖 `fail`/`retryExhausted` 无 hook 场景）。新流程登记自动取代旧流程。 | 避免 ESM 循环依赖；覆盖提案 §5.2.1「任意阶段清理」全路径；不修改引擎状态机钩子集合，不新增 orchestrator hook；`instance.ts` 引入 `compact.ts` 无反向依赖。落点：§3.2.3 `compact.ts`/`orchestrator.ts`/`instance.ts`、`orchestrator.test.ts`/`instance.test.ts`。 |
| C6 | **`handleSessionIdled` 路由与 `handleSessionStatusEvent` 分工** | `handleSessionIdled`（`onSessionIdled` 回调）**先于** `withSessionInstance` 无锁 DB 守卫调用 `compactCoordinator.handleSessionIdled(sessionId)`：返回 `true`（压缩轮次空闲已消费或绑定失效清理）直接返回不排期；返回 `false`（无流程/后续提示词轮次 idle 已清理）继续既有 `withSessionInstance` + 节点 `RUNNING`/`REWORK` 守卫 + `scheduleInterruptionRetry(IDLED)`。`handleSessionStatusEvent`（`onSessionStatus` 监听）仅路由：`running`（含 `requiresAction`）→ coordinator 观察取消；裸 `idling`（非 `promptCompleted`）→ coordinator 重置短兜底窗口；`ended`/受控关闭 → 既有处理 + 清理流程；`removed` 由 `handleSessionRemoved` 清理；`idling + promptCompleted` 不在状态监听处理（避免与 `onSessionIdled` 重复）。 | 遵循提案 §5.2.3 事件路由顺序（先于无锁 DB 守卫，避免极快 `idling` 早于引擎落库被误读旧状态）；同时利用既有 `session:status` 完整事件流，不新增 `session:message` 订阅。落点：§3.2.3 `orchestrator.ts`、`orchestrator.test.ts`。 |
| C7 | **`AcpMessage` 补证查询是否新增字段/索引/订阅** | **不新增**：复用既有 `{sessionId:1,createdAt:1}` 索引与只读模型；不新增 `session:message` 订阅、不新增消息类型/字段/索引/迁移；补证仅在观察超时触发重试前执行一次（`limit 1`、`select('_id')`）；实时取消仅依赖既有 `session:status` 的 `running`/`requires_action`。 | 提案 §2.3/§5.2.1/§6.1 决策与 §7.1 性能约束；避免全局消息反序列化开销与数据变更；`AcpMessage` 主会话输出过滤口径按 C2 固化。落点：§3.2.3、§3.4、API-CPR6/7。 |
| C8 | **配置应用门超时豁免与 `tryStartDispatch` 单路径**（#762 零回归） | `configGateExpired` 仅在当前配置应用周期 5s 超时后置 true；`tryStartDispatch` 条件中配置门判断为 `configApplyInFlight === 0 \|\| configGateExpired`；豁免**仅跳过 `configApplyInFlight === 0`**，仍强制检查 stopped、adapter/session 就绪、`lastRunState === 'idle'`、`activeDispatch === null`，并由唯一 `tryStartDispatch` 取得令牌；配置周期内后续派发（上轮结束后）继续沿用 `configGateExpired=true`（不会因卡住的配置请求永久阻塞）；配置链收敛或 `configApplyInFlight` 归零时在 `finally` 清定时器与标记并触发一次 `tryStartDispatch`；不存在绕过 `tryStartDispatch` 的独立 drain/processPrompt 路径（`flushInputQueue` 亦委托 `tryStartDispatch`）。 | 严格保持提案 §5.1.1 与 #762 契约；既有 T-AGCFG1~5 原行为零回归并新增超时后单所有权/后续输入放行断言。落点：§3.2.1 `bridge.ts`、`bridge.dispatch.test.ts`。 |
| C9 | **不新增 GraphQL/WS/DB/前端变更与 API spec 可测范围** | 确认零 GraphQL schema/操作、零 WS 事件/载荷、零 DB/索引/迁移、零前端改动；API 集成测试无法直接运行 agent-gear 真实 bridge 进程（`tests/api` 普通套件为 agent-api/controller-api + fake controller），因此 **bridge 串行派发/令牌/宽限/配置门豁免由 `packages/agent-controller` 单元与集成测试锁定**；API 集成测试通过 fake 控制器构造「无状态跃迁压缩」「长压缩 running」「活性超时」「AcpMessage 补证」「并发 restart/ended/resume 在途/实例删除」验证 agent-api+controller-api+Redis+MongoDB 可观察行为；压缩指令发送失败降级通过 `compact.test.ts` 与 `orchestrator.test.ts` 覆盖（API 侧难稳定注入 `addMessage` 失败，不伪造业务失败）；20s 观察与 5s 兜底使用服务默认值，长用例设定 60s 超时并以 `waitFor` 断言，不修改共享服务 env；`tests/api` 与 `tests/e2e` 串行。 | 遵守 `tests/api/AGENTS.md` 与 `common-rules.md` Test Pitfalls；避免假绿与共享服务污染；独立 spec 覆盖可观察全链路、单元覆盖内部时序/并发与不可 API 注入分支。落点：§3.5 qa、API spec §1.2/§2。 |
| C10 | **实现完成后的领域模型与 `AGENTS.md` 边界** | 实现期间若发现代码事实与领域模型不一致，以代码为准回写 `docs/knowledges/domain/60-工作流/00-上下文概览.md`（本次 C2 过滤口径文字补全已随本节点同分支提交；如再涉及状态/字段语义变化须在 PR 说明）；不在任何 `AGENTS.md` 追加功能细目/测试清单；不修改已评审 PRD/提案正文。 | 遵守 `common-rules.md` Domain Model Sync 与各 `AGENTS.md` 精简要求。落点：§3.4、§8、PR 描述列出受影响领域模型文档。 |

## 9. 验收 checklist

- [ ] **控制器派发串行与无状态兜底（agent-gear）**：`AcpSessionBridge` 同会话任意时刻至多一个在途 `adapter.prompt`；`sendInput` 一律入 FIFO 队列入队，`captureCheckpoint` 挂起期间背靠背输入严格排队不并发、不丢失、不抢跑；v2 RPC 成功无状态跃迁 1.5s（可配置）后释放所有权并 drain，不合成任何外部 `acp:session:state`/`acp:prompt:*` 事件；已观察到 `running` 的长任务不被宽限提前释放；`(running|requires_action)->idle` 先发状态/完成事件再 drain；`running`/`requires_action` 边沿不释放所有权；同态幂等忽略；旧令牌迟到回调不释放新周期/不误 drain；v1 同步返回/异常完成兼容；`stop`/`suspend`/替换清理队列/定时器/令牌；配置门 5s 超时仅豁免 `configApplyInFlight===0` 仍保持单所有权且后续输入持续放行，配置链收敛归零清除豁免（#762 零回归）；新增/修改事件日志符合观测契约且无消息正文。
- [ ] **压缩流程登记与两阶段下发（agent-api）**：返工/复工开启压缩时 `startCompactFlow` 登记先于发送压缩指令（登记失败/发送失败不保留流程并降级直接发送后续提示词 + `compact-failed` 告警）；同会话新流程取代旧流程；压缩轮次 `promptCompleted→idling` 经 `NodeSessionGate` 等待引擎落库并复核最新实例/节点绑定/状态后下发后续提示词，**至多一次**；长压缩 `running` 超过 5s 兜底时**不提前下发后续提示词**，保持 `AWAITING_COMPACT_IDLE` 延后重检（受 TTL 约束）；兜底读到 `idling` 视为压缩完成并下发；`creating`/`connecting`/`disconnected` 延后重检；`ended` 且 `sessionService.isResumeInFlight` 按未就绪延后不清理；仅 `ended` 无 resume 在途或会话缺失清理；裸 `idling` 重置短兜底窗口不标记完成；`followUpDispatchedAt` 记录实际下发时刻，观察窗口从该时刻起算完整 20s。
- [ ] **活性观察、补证与自动恢复（agent-api）**：后续提示词下发后 `session:status` `running`/`requires_action` 实时取消观察并清理流程（不重试）；未观察到活动时观察定时器从实际下发时刻起算完整 20s（长压缩延迟下发不误触发）；超时先在目标实例系统工作区经 `NodeSessionGate` 复核实例未删/节点绑定/节点 `RUNNING`/`REWORK` 并捕获当前 `executionEpoch`，再读取会话原始状态：`running` 视为活动不重试；`ended`/缺失/`disconnected` 清理不重试；`idling` 做一次只读 `AcpMessage` 补证（`direction='output'`、`subagentId=null`、`createdAt > followUpDispatchedAt`、排除 `notice`/`compaction`/`error`/`permission_request`、`limit 1`、复用既有索引）：命中 → `compact-activity-observed(source=assistant_output_proof)` 清理不重试；未命中 → **释放闸门后**记录 `compact-watchdog-timeout`（warn/error，字段统一 `workflowInstanceId`）并调用 `scheduleInterruptionRetry({trigger:'IDLED', executionEpoch})`，沿用既有 10 次上限/退避/`RETRY_FAILED` 与人工介入待办；后续提示词 `addMessage` 失败同样释放闸门后以捕获 `executionEpoch` best-effort 触发重试/清理，不抛未处理拒绝；绑定变化/节点非活跃/实例删除清理不补发不重试。
- [ ] **抑制口径与生命周期清理**：移除一次性 `compactInFlight` 全局短路；`handleSessionIdled` 在无锁 DB 守卫前先经 `CompactCoordinator` 路由：压缩轮次 `idling` 被消费不进入停滞重试；后续提示词轮次 `idling` 清理流程并交回既有节点活跃校验与 `scheduleInterruptionRetry(IDLED)`；会话 `ended`（非 resume 在途）/`removed`/受控关闭/节点 DONE/节点重启/实例删除/新流程取代/TTL 到期均清理全部定时器与 Map 条目，不补发幽灵提示词、不泄漏；旧定时器/迟到回调按 `flowId` 失效；`ended -> resume` 在途窗口不误清理。
- [ ] **并发与执行围栏**：压缩期间人工重启/再次打回/实例删除/会话关闭后旧流程不向旧/新会话补发提示词、不触发活性重试、不覆盖人工操作结果；极快 `idling` 早于引擎落库时先经 `NodeSessionGate` 等待转移/落库完成再复核最新状态/绑定，不误读旧状态 `DONE`/`REJECT` 丢弃/误清理；异步回调还原目标实例系统工作区/租户上下文（团队租户 `tenantId != userId` 正确）；发送后续提示词带 `active-retry` 围栏校验执行代次/绑定；不跨实例/节点/租户；`NodeSessionGate` 非重入（重试触发均在释放闸门后）；不持实例锁跨等待。
- [ ] **日志与可观测性**：结构化日志事件覆盖 `acp_v2_prompt_completed_without_state_transition`、`acp_dispatch_started`/`acp_dispatch_released`/`acp_dispatch_stale_completion_ignored`、`compact-flow-registered`、`compact-followup-dispatched`、`compact-idle-fallback`、`compact-followup-send-failed`、`compact-activity-observed`、`compact-watchdog-timeout`、`compact-flow-cancelled`/`superseded`/`expired`、`compact-suppression-expired`；字段统一 `workflowInstanceId`（无 `instanceId` 变体），`err` 进 `err` 字段；不记录提示词/消息正文/凭据/Token/敏感头；`no-console` 守卫通过；`packages/observability/**` 未手改。
- [ ] **契约与领域模型**：`contracts/workflow.graphql` 仅补注释、`contracts/agent-session-websocket.md` 仅语义澄清（事件名/载荷/字段形状零变更）、`contracts/observability.md` 新增 §2.2 日志元数据表；`docs/knowledges/domain/60-工作流/00-上下文概览.md` 过滤口径文字补全（`notice`/`compaction`/`error`/`permission_request` + input `createdAt` 下界）与代码一致；其余领域模型零变更；`AGENTS.md` 未追加功能细目。
- [ ] **数据模型与迁移**：确认无新增/修改 `workflowinstances`/`sessions`/`acpmessages` 字段、索引、集合、枚举与迁移脚本；`runMigrations` 无新条目；`autoIndex=false` 无需新增索引；无新增 Redis key/频道/订阅；`CompactFlow`/`PromptDispatchToken` 为进程内状态且清理完备。
- [ ] **测试与门禁**：`packages/agent-controller` 全部单测+`build` 通过（含 `bridge.dispatch.test.ts` 与既有 `bridge*`/`dual-stack.integration`）；`servers/agent-api` 全部单测+`build`+`lint` 通过（含 `compact.test.ts`、更新 `orchestrator.test.ts`/`instance.test.ts`/`session.test.ts`/config 测试）；`apps/agent-web` `graphql:check`/`build`/`lint`/`test:unit`/`test:browser` 与 `apps/admin-web` build/test 通过（零改动确认）；`tests/api` 新增 `API-CPR1~15` + 全部既有回归串行通过；`tests/e2e` 既有工作流/会话黄金路径串行通过（API 与 E2E 不并行）；无弱化断言/跳过用例。
- [ ] **上线单**：发布步骤（先 agent-gear 后 agent-api）、回滚矩阵（无数据/迁移回滚；优先回滚 agent-api，必要时 agent-gear）、监控告警项（`compact-watchdog-timeout`/`compact-followup-send-failed`/`compact-suppression-expired`/`acp_v2_prompt_completed_without_state_transition`/`acp_dispatch_stale_completion_ignored` 等）与环境变量清单（4 个新增均有默认值）评审确认；无新服务/端口/依赖/容器资源。
- [ ] **PR 联动**：本实现方案、独立 API spec、领域模型文字补全与代码同分支同 PR 提交；PR 描述列出受影响领域模型文档；如收到评审意见逐条处理并回复。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20261229-workflow-compact-prompt-reliability.md]]
- 关联技术提案：[[../proposals/20261229-feat-workflow-compact-prompt-reliability.md]]
- 关联独立 API 集成测试 Spec：[[20261229-feat-workflow-compact-prompt-reliability-api-spec.md]]
- 关联需求：[Deliay/z-agent-gear#946](https://github.com/Deliay/z-agent-gear/issues/946)
- 关联提案/实现参考：[[../proposals/20261103-feat-workflow-node-interrupt-retry.md]]、[[../proposals/20261227-feat-workflow-retry-restart-race.md]]、`docs/engineering/plan/20261223-feat-controller-workflow-concurrency-queue.md`
- 契约：`contracts/workflow.graphql`、`contracts/agent-session-websocket.md`、`contracts/observability.md`
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/02-上下文地图.md]]、[[../../knowledges/domain/00-领域模型库-索引.md]]
- 规范：[[../AGENTS.md]]、[[AGENTS.md]]、[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
