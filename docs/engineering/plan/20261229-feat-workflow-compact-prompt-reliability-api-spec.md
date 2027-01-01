---
description: 工作流节点打回/返工自动压缩上下文提示词可靠续跑（Issue #946）后端 API 集成测试 spec——范围、环境、数据准备、API-CPR1~15 用例清单与断言、失败判定与执行纪律；覆盖返工/复工两阶段下发（压缩 idle 后仅一次后续提示词）、无状态跃迁短兜底、长压缩 running 延后重检与观察窗口起点、活性观察超时复用中断自动重试、AcpMessage 主会话输出补证（controller-api 可产生的 notice/compaction 与子会话排除，error/permission_request 过滤由单测锁定）、后续轮次 idle 正常停滞重试、手动重启/ended/慢 resume connecting 窗口/实例删除清理、无压缩与新会话零回归、顺序多次返工与团队租户系统工作区还原
type: Permanent
tags: [工作流, 会话, 压缩, ACP, 可靠性, API 测试]
---

# 工作流节点打回/返工自动压缩上下文提示词可靠续跑 - API 集成测试 Spec（spec-workflow-compact-prompt-reliability-api）

**功能名称**：工作流节点打回/返工自动压缩上下文提示词可靠续跑（Issue #946）
**关联 PRD**：[[../../product/draft/20261229-workflow-compact-prompt-reliability.md]]
**关联实现计划**：[[20261229-feat-workflow-compact-prompt-reliability.md]]
**关联技术提案**：[[../proposals/20261229-feat-workflow-compact-prompt-reliability.md]]
**关联 Issue**：[Deliay/z-agent-gear#946](https://github.com/Deliay/z-agent-gear/issues/946)
**Spec 版本**：v1.0
**创建日期**：2026-12-31
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261229-workflow-compact-prompt-reliability`
**主 PR**：[Deliay/z-agent-gear#953](https://github.com/Deliay/z-agent-gear/pull/953)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`50-会话与交互/00-上下文概览.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`；`60/00` 过滤口径文字补全见实现计划裁决 C2（已随本节点同分支提交）。

> 本 spec 是 [[20261229-feat-workflow-compact-prompt-reliability.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workflow-compact-prompt-reliability.test.ts` 落地 `API-CPR1~15`，夹具与 helper 收敛在 `tests/api/src/agent-api/workflow-compact-prompt-reliability-support.ts`。
> 契约口径以 `contracts/workflow.graphql`、`contracts/agent-session-websocket.md`、`contracts/observability.md` 与技术提案 §3~§5 为准；**本 spec 不引入契约/GraphQL/WS/DB 变更**。
> **不重复 mock 协议**：沿用 `tests/api/src/agent-api/workflow-resource-scope-support.ts`（真实 controller-api 的 fake controller、`acp:start/resume/stop/message` 回执与记录、`sessionToken`、GraphQL/Mongo/Redis helper）与 `tests/api/src/agent-api/workflow-retry-restart-race-support.ts`（`registerRaceFakeController`/`ackAcpStart`/`ackAcpResume`/`publishSessionStatus`/`querySessionMessages`/`messageText`/`countNodePromptMessages`/`cleanupRaceFixtures`）及 `tests/api/src/support/{front-users,workspace-fixtures}.ts`。本 spec 只新增本需求最薄 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| 返工/复工开启自动压缩：压缩指令先下发、压缩轮次 `promptCompleted→idling` 后返工/继续提示词单次下发 | GraphQL `rejectNode`/`completeHumanNode`/`restartNode`；MCP `completeCurrentNode`/`rejectCurrentNode`；`acpmessages`（`sessionMessages`）；`session:status`；fake controller `acp:resume`/`acp:message` | API-CPR1、2、14 |
| 压缩无状态跃迁（Harness 内部处理）短兜底（默认 5s）读 `idling` 后下发后续提示词 | fake controller 不发送压缩轮次状态事件；`acpmessages`/`sessionMessages` | API-CPR3 |
| 长压缩（`running` 持续超过 5s）兜底不提前下发、结束后下发并从实际下发时刻起算完整 20s 观察窗口 | fake controller `acp:prompt:start` 持续运行；`session:status`/`acpmessages`；节点 `retryCount`/`failInfo` | API-CPR4 |
| 压缩后活性观察超时（默认 20s）复用既有中断自动重试；`AcpMessage` 主会话输出补证命中取消；controller-api 可经 `acp:message` 产生的排除类型（主会话 `notice`/`compaction`）与子会话输出不命中仍触发 | fake controller 输出 `acp:message`（主/子会话、text/notice/compaction_update）；`acpmessages`、工作流节点重试字段/状态、fake `stops`/`resumes`、MCP/GraphQL 查询 | API-CPR5、6、7 |
| 后续提示词轮次空闲不被抑制，仍走既有 `IDLED` 停顿检测 | fake controller `acp:prompt:start`→`acp:prompt:complete`；节点 `retryCount`/重试字段 | API-CPR8 |
| 压缩期间/观察期间并发与异常清理：手动 restart、会话 `ended`、慢 `resume` 唤醒（`connecting` 持续 >5s）、实例删除/节点终态 | GraphQL `restartNode`/`deleteWorkflowInstance`/`workflowInstance`；Redis `session:status` 模拟；fake `resume` 延迟回执；`acpmessages`/节点状态/待办 | API-CPR9、10、11、12 |
| 无压缩/新会话/普通会话零回归与契约结构零变更 | 既有 GraphQL 查询/操作、`acpmessages`；JSON/GraphQL 结构断言 | API-CPR13 |
| 顺序多次返工周期独立生效不重复/不串入旧提示词 | GraphQL `rejectNode`/MCP `completeCurrentRework`/`completeCurrentNode`；`acpmessages` | API-CPR14 |
| 团队租户工作区异步回调系统上下文还原与多租户隔离（`tenantId != userId`） | `createTeamWorkspaceFixture` + 带 `x-workspace-id` 的 GraphQL/控制器/工作目录/实例；`sessions`/`acpmessages`/`workflowinstances` 读断言 | API-CPR15 |

### 1.2 不在本 spec 范围

- **控制器侧 `agent-gear` bridge 内部派发逻辑**（`tryStartDispatch`/令牌/配置门豁免/宽限计时实现细节）：由 `packages/agent-controller/src/acp/bridge.dispatch.test.ts` 与既有 `bridge.test.ts` 覆盖；普通 `tests/api` 套件以 fake controller 运行，不启动真实 agent-gear 进程；本 spec 通过「压缩轮次无状态事件（短兜底）」「长压缩 `running`」等外部可观察场景端到端验证其协议后果。
- **压缩指令发送失败降级**（`runCompactPipeline` / `startCompactFlow` 返回 false 时 direct 发后续提示词）：难以通过共享 API 环境稳定注入 `sessionService.addMessage` 失败且不污染业务状态；由 `servers/agent-api/src/services/workflow/compact.test.ts` 与 `orchestrator.test.ts` 覆盖；本 spec 仅回归未开启压缩/正常路径。
- **`AcpMessage` 补证过滤中 `type='error'` / `type='permission_request'` 边界**：核查 `servers/controller-api/src/services/acp-session-manager.ts`（`processControllerMessage`）可知 controller-api 经 `acp:message` 仅产生 `compaction`/`notice`/`tool_call`/`text`（及 `scopeSessionId` 子会话归属），**没有经 `acp:message` 写入 `type='error'` 或 `permission_request` 的路径**（`type='error'` 仅由 agent-api `hosted-runner`/`sessionService.addMessage` 写入）；本 spec 不在 API 用例直插 `acpmessages` 伪造这两类消息，其过滤边界由 `servers/agent-api/src/services/workflow/compact.test.ts` 单元测试确定性锁定（查询 `$nin` 断言覆盖 `notice`/`compaction`/`error`/`permission_request`）。
- **`ended → controller-api 尚未回写 connecting` 的毫秒级 `ended + isResumeInFlight` 窗口**：`controller-api` `resumeSession` 在向控制器 `emit('acp:resume')` 之前已先写 `Session.status='connecting'` 并 `publishStatus('connecting')`，`agent-api` `notifySessionStatus` 收到任意状态事件即清除 `resumingSessions` 门槛；因此健康 Aspire 环境下无法通过延迟 `ackAcpResume` 将 DB 维持在 `ended` >5s。该分支（`reconcileIdleFallback` 在首个 `session:status` 到达前读到 `ended` 且 `isResumeInFlight=true` 按未就绪延后）由 `servers/agent-api/src/services/workflow/compact.test.ts` 与 `services/session.test.ts` 单元测试覆盖；本 spec 的 API-CPR11 覆盖真实可复现的慢 `resume`（`connecting` 持续 >5s 未就绪延后 + ack 后裸 `idling` 重置短兜底）。
- **纯前端 UI/L2 浏览器**：本需求无前端改动；由 `apps/agent-web`/`apps/admin-web` 既有 L1/L2 回归覆盖（实现计划 §3.3/§5）。
- **数据库迁移/索引变更**：本次无迁移、无新字段/索引/集合；`tests/api/src/agent-api/schema-index-invariants.test.ts` 与既有套件回归确认 `acpmessages`/`workflowinstances`/`sessions` 索引与字段结构不变。
- **真实 agent-gear 进程/真实 LLM/真实 Harness**：不启动真实 ACP 子进程；`acp:prompt:start/complete`、`acp:session:state`、`acp:message` 由 fake controller 显式驱动；`acp:resume` 可通过 `autoAckAcp:false` 手动控制回执时序。
- **服务进程级环境变量注入与真实进程重启**：不修改共享 `agent-api` 的 5s/20s/5min 默认值；使用默认窗口与 `waitFor` 有界等待（长用例超时 60s）；进程重启后既有中断重试/人工重启兜底由单元测试与既有 `workflow-interrupt-retry.test.ts`/`workflow-retry-restart-race.test.ts` 回归覆盖。
- **日志正文/敏感信息逐条断言**：日志为非 HTTP 契约；本 spec 不断言完整日志文本；字段规范由单测/`contracts/observability.md` 与实现评审覆盖。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 端口以 aspire describe agent-api / controller-api 为准
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test src/agent-api/workflow-compact-prompt-reliability.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑前确认 Aspire 服务、Mongo、Redis 状态；不修改服务进程级环境变量。
- 每用例使用独立用户（`createFrontUser`）与唯一后缀创建控制器/工作目录/模板/配置/实例；禁止跨用例共享可变状态；每用例独立 fake controller 并在 `finally` 断开；清理创建的实例/会话/工作目录/控制器/Key（参考 `cleanupRaceFixtures`/`cleanupFixtures`）；禁止 `db.dropDatabase()`、`syncIndexes`、删除非本用例数据。
- 推荐使用 `registerRaceFakeController`（`autoAckAcp:false` + 手动 `ackAcpStart`/`ackAcpResume`）精确控制会话启动/恢复时序；不使用手动 ack 时可用默认 fake（自动回执）；构造慢 `resume` 唤醒窗口时使用 `autoAckAcp:false` 并在收到 `acp:resume` 后延迟 `ackAcpResume` >5s（API-CPR11；注意 controller-api 在 `emit('acp:resume')` 前已把会话置为 `connecting`，期间 DB 为 `connecting` 而非 `ended`）。
- 20s 观察 / 5s 兜底为被测服务默认值；长用例使用 `waitFor(..., 45_000~60_000)` 并以单用例 `it(..., 60_000)` 显式超时；**不修改服务环境变量/不重启服务/不以短 sleep 作为通过条件**；全部异步收敛统一 `waitFor`（轮询 150~500ms，失败输出用例 ID、目标字段与当前 DB/消息快照）。
- fake 控制器事件语义：由 fake 控制器通过 Socket.IO 向真实 `controller-api` 发送既有事件（`acp:start:result`/`acp:resume:result`/`acp:stopped`/`acp:prompt:start`/`acp:prompt:complete`/`acp:session:state`/`acp:message`），由 `controller-api` 真实落库会话状态/消息并发布 `session:status`；仅在需要模拟异常终态（如压缩期间会话意外 `ended`）时按 §2.1 直写白名单经 Redis 发布 `session:status`（`publishSessionStatus`，注释注明模拟 controller-api 上报）。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址；缺省默认 `http://localhost:10001/graphql` |
| `CONTROLLER_API_URL` | 必需（fake controller/协议用例） | controller-api 基础地址（不带 `/graphql`/尾斜杠）；缺省默认 `http://localhost:35273` |
| `INTERNAL_API_TOKEN` | 必需（`createFrontUser` 开户与内部 helper） | 缺失整套显式失败（`assertRequiredEnv` 复用） |
| `MONGODB_URI` | 核心用例必需（文档/消息/工具字段断言与异常夹具） | 直读 `acpmessages`/`sessions`/`workflowinstances`；允许的直写仅 §2.1 白名单/异常夹具；缺失依赖用例 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 可选/间接必需（`publishSessionStatus` 模拟 `ended`、订阅 `session:status` 顺序断言） | 缺失相关用例显式 skip 并标注；不新增 Redis key/频道断言 |
| `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` | 不需要 | 本 spec 不涉及 admin-api/admin-web |
| `CLOUD_CONTROLLER_URL` / `HARNESS_ENABLED` / `GITHUB_*` / `CREDENTIAL_ENCRYPTION_KEY` | 不需要 | 不创建云容器/真实 Agent/真实 GitHub/凭据 |
| 新增服务环境变量 | `WORKFLOW_COMPACT_IDLE_FALLBACK_MS`(默认 5000)、`WORKFLOW_COMPACT_ACTIVITY_WATCH_MS`(默认 20000)、`WORKFLOW_COMPACT_FLOW_TTL_MS`(默认 300000)、`ACP_V2_NO_STATE_GRACE_MS`(默认 1500) | 被测服务新增变量均有默认值；本 spec **不修改服务 env**，使用默认值以 `waitFor` 有界等待；不引入测试专用开关 |

### 2.3 helpers（置于 `workflow-compact-prompt-reliability-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `createUser` / `createWorkspace` / `registerFakeController` / `registerRaceFakeController` / `ackAcpStart` / `ackAcpResume` / `failAcpResume` / `ackAcpStop`（复用） | 独立用户/工作目录/fake 控制器（自动或手动回执 `acp:start`/`acp:resume`/`acp:stop`）；`fake.starts`/`resumes`/`stops`/`timeline` 记录 | 全部；尤其 API-CPR9/10/11 |
| `gql` / `gqlRaw` / `gqlError` / `waitFor` / `sleep` / `oid` / `getDb` / `getRedis`（复用） | GraphQL 请求与错误断言、Mongo/Redis 连接、轮询收敛 | 全部 |
| `workflowInstantiateInput` / `instantiateWorkflow` / `queryWorkflowInstance` / `completeHumanNode` / `rejectNode` / `restartNode` / `failNode` / `deleteWorkflowInstance` / `setupActiveWorkflow` / `callWorkflowTool` / `callAdminTool` / `mcpCall`（复用） | 工作流模板/配置/实例化、人类节点操作、会话内 MCP 工具（`completeCurrentNode`/`rejectCurrentNode`/`completeCurrentRework`/`failCurrentNode`）、管理工具 | API-CPR1~14 |
| `querySessionMessages` / `messageText` / `countNodePromptMessages` / `SESSION_MESSAGES_QUERY`（复用）；新增 `readAcpMessages(sessionId)` / `waitForAcpInput(sessionId, matcher, timeoutMs)` | 直读 `acpmessages`（按 `createdAt`/`_id` 升序，返回 `direction`/`type`/`content`/`subagentId`/`createdAt`/`_id`）或 GraphQL `sessionMessages`；按文本片段等待输入消息出现；断言两侧事实一致 | API-CPR1~4、8~10、13~15 |
| `setupWorkflowWithBehavior(token, controllerId, workspaceId, opts)`（新增薄封装） | 建模板/配置/实例图：`human → AI → human`（返工/复工/压缩）、`human → AI → humanA + humanB`（多下游/顺序返工）、AI 节点可带 `reworkSessionBehavior`/`reworkCompactOriginalContext`/`resumeSessionBehavior`/`resumeCompactOriginalContext`；`createWorkflowWorktree:false`、`isolationMode:'SHARED'` | API-CPR1~14 |
| `emitPromptStart(fake, sessionId)` / `emitPromptComplete(fake, sessionId, stopReason?)` / `emitSessionState(fake, sessionId, state, protocolVersion?)` / `emitAssistantOutput(fake, sessionId, payload)`（新增薄封装） | 经 fake 控制器真实 Socket.IO 发送 `acp:prompt:start`/`acp:prompt:complete`/`acp:session:state`/`acp:message`（输出主会话 `agent_message_chunk` 文本、`notice`、`compaction_update`、子会话 `scopeSessionId` 输出等 controller-api 可真实落库的类型）驱动 controller-api 落库与 `session:status`；不用于伪造 `type='error'`/`permission_request`（无 acp:message 落库路径，由 `compact.test.ts` 单测锁定） | API-CPR1~8、14 |
| `publishSessionStatus` / `patchWorkflowNode` / `readWorkflowNodeDb` / `waitWorkflowNode`（复用） | 直写白名单模拟 `session:status ended`（API-CPR10）、读取节点字段/等待状态收敛；白名单外不直写业务状态 | API-CPR4、5、7、8~12 |
| `readWorkflowDoc` / `readSessionDoc` / `readAcpMessages` / `listWorkflowInterventionTodos` / `countTodos`（复用/新增） | MongoDB 持久化事实源直读；失败/重试失败待办断言 | 全部；API-CPR5、7、8、12 |
| `assertNoNewSchemaFields`（新增轻量断言） | 对 `sessionMessages`/`workflowInstance` 响应字段集合与 `session:status` 信封键集合做「不新增压缩流程字段/事件」检查（对比既有基线允许键） | API-CPR13 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message` 逐字/包含并断言零副作用；MongoDB/Redis 为事实源；所有直写仅限 §2.1 白名单并在用例注释注明模拟语义；不打印/断言完整 token、Authorization、请求体、提示词全文/黑板/凭据；测试失败输出仅含用例 ID、状态码、错误摘要、非敏感 ID 与目标字段值。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 用户 + 个人全局工作区 + fake 控制器 + 工作目录 | `createUser()`；`registerRaceFakeController(user.token, tag, { isGitRepo:false })`（`autoAckAcp:false`，按需手动 ack）或默认自动 ack；`createWorkspace(user.token, fake.controllerId)` | 全部；每位用例独立 |
| F2 | 工作流模板/配置/实例（节点图） | `setupWorkflowWithBehavior`：① 返工压缩：`H_input → AI_exec(reworkSessionBehavior:'ORIGINAL_SESSION', reworkCompactOriginalContext:true) → H_review`；② 复工压缩：`H_input → AI_exec(resumeSessionBehavior:'ORIGINAL_SESSION', resumeCompactOriginalContext:true) → H_review`；③ 无压缩对照：`reworkSessionBehavior:'ORIGINAL_SESSION', reworkCompactOriginalContext:false` 与 `NEW_SESSION`；④ 多下游顺序返工：`H_input → AI_exec → H_reviewA` + `H_reviewB`（或两个阶段图）；AI 节点 `agentConfig.acpServerType:'opencode'`；实例 `source:'BLANK'`、`createWorkflowWorktree:false`、`isolationMode:'SHARED'` | API-CPR1~14 |
| F3 | 初始 AI 节点会话（真实 controller-api 握手） | 完成 `H_input` → fake 收到 `acp:start` → `ackAcpStart`（或自动）→ 等待 `session.status='idling'`；用 `fake.sessionToken(sessionId)` + `callWorkflowTool(...,'completeCurrentNode',{artifacts})` 使 AI `DONE`、下游 `H_review` `RUNNING`；记录 `execSessionId`（后续 `rejectNode(H_review, reason)` 触发 AI `REWORK` 原会话压缩链） | API-CPR1~12、14 |
| F4 | 压缩指令/后续提示词观测夹具 | 通过 `readAcpMessages(sessionId)` 读取 `acpmessages`：`direction='input'` 文本消息中识别压缩指令（默认 `/compact`，来自既有 `resolveCompactCommand`，也可从 `HARNESS_CONFIG` 夹具确认）与返工提示词（含 `completeCurrentRework` 与打回原因）/继续提示词（含 `重新获取上游产物`/`completeCurrentNode`）；记录 reject 前 input 数量作为基线；后续断言只增不减/顺序按 `createdAt`/`_id` | API-CPR1~4、8~10、13~15 |
| F5 | 压缩轮次状态驱动夹具 | `emitPromptStart(fake, sessionId)` / `emitPromptComplete(fake, sessionId)`（真实 `acp:prompt:*` 事件更新 `Session.status` 并发布 `session:status`）；长压缩用 `emitPromptStart` 后等待 >5s 再 `emitPromptComplete`；无状态跃迁压缩不发这两个事件；活性观察阶段可发 `emitPromptStart` 表示 Agent 开始工作；`requiresAction` 场景经 `emitSessionState(fake, sessionId, 'running')`/既有审批夹具按需（至少覆盖 `running`；`requires_action` 由 `requiresAction:true` 状态事件/单测覆盖；如 API 侧用 `emitSessionState` 发 `requires_action` 需验证 controller-api 真实状态映射） | API-CPR1~8、14 |
| F6 | `AcpMessage` 输出补证夹具 | `emitAssistantOutput(fake, sessionId, ...)` 经 fake 控制器发送 `acp:message` 输出（主会话 `agent_message_chunk` 文本；主会话 `notice`；主会话 `compaction_update`；带 `scopeSessionId` 的子会话输出）→ controller-api 真实落库 `acpmessages`（可由 `readAcpMessages` 确认 `direction='output'`/`type`/`subagentId`/`createdAt` 晚于后续提示词 input）；时间下界通过比较 `followUpInput.createdAt` 断言。**不经 `acp:message` 伪造 `type='error'`/`permission_request`（controller-api 无该落库路径；`compact.test.ts` 单测锁定过滤边界）** | API-CPR6、7 |
| F7 | 异常/清理夹具 | 手动 `ack`/延迟 `ackAcpResume`（慢 `resume`：DB 为 `connecting` 持续 >5s，`ackAcpResume` 后收敛裸 `idling` 重置兜底）；`restartNode(instanceId, aiNodeId)`；`publishSessionStatus(redis, sessionId, 'ended')`（模拟压缩期间会话意外结束）；`deleteWorkflowInstance(instanceId)`（关联会话/消息随删，清理后 `acpmessages` 为空也满足无返工提示词）；`interrupt-retry` 重试字段通过节点查询/DB 直读（不伪造正常重试结果）；`MONGODB_URI` 必需 | API-CPR9~12 |
| F8 | 团队租户工作区夹具 | `createTeamWorkspaceFixture(user.token, username, 'admin')` + `addTeamMember`；在团队工作区上下文（`x-workspace-id`）注册 fake 控制器/建工作目录/实例化工作流；另一独立用户 B（非同租户）用于跨租户不可见断言；`MONGODB_URI` 必需 | API-CPR15 |

> 清理顺序：`finally` 中先断开 fake controller（`fake.disconnect()`），删除本用例创建的工作流实例（优先 GraphQL `deleteWorkflowInstance`，失败再按记录 id 软删）、会话、工作目录、控制器 Key/控制器与创建的模板/配置（若存在删除入口；否则保留测试租户本用例独立用户数据，不跨用例共享）；清理失败输出可读上下文但不掩盖主断言失败；禁止清理共享集合中非本用例文档。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**开启自动压缩的返工/复工先只产生压缩指令输入，后续提示词在压缩轮次 `promptCompleted→idling`（或短兜底读 `idling`）之后才写入会话消息流且至多一次；长压缩 `running` 期间绝不提前下发后续提示词并从实际下发时刻起算完整观察窗口**；**后续提示词下发后观察到 `running`/`requires_action` 或 AcpMessage 主会话 agent 输出（排除 `notice`/`compaction`/`error`/`permission_request` 与子会话）即视为已开始工作不触发额外重试**；**观察超时且会话仍 `idling`、补证未命中、节点仍活跃时复用既有中断自动重试（`retryCount` 增长/既有管线，不新增第二套重试）**；**仅压缩轮次 `idling` 被抑制，后续提示词轮次 `idling` 仍走既有 `IDLED` 停顿检测且不重复触发**；**手动重启/会话意外 `ended`/实例删除等清理后旧流程不再补发提示词或重复触发重试，慢 `resume` 的 `connecting` 未就绪窗口不误清理、`ackAcpResume` 裸 `idling` 重置短兜底后正常下发**；**无 GraphQL/WS/DB 结构变更、无压缩/新会话/普通会话零回归**；**异步回调在目标实例系统工作区执行（团队租户 `tenantId != userId` 不错配），不跨租户/工作区越权**；**响应/日志不泄露提示词全文/凭据/Token/黑板**。

### 4.1 正常两阶段下发与实时活动取消（API-CPR1~2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPR1 | 返工 + 自动压缩正常两阶段：压缩完成才下发返工提示词，活动 `running` 取消观察不重试 | 用户 A + fake（`autoAckAcp:false` 或默认）；`H_input→AI_exec(reworkSessionBehavior:'ORIGINAL_SESSION', reworkCompactOriginalContext:true)→H_review`；启动 AI 并完成到 `H_review` RUNNING（记录 `execSessionId` 与 input 消息基线）；① `rejectNode(instanceId, reviewNodeId, '需要修正边界校验')`；② 等待 `acp:resume`（若会话 ended）→ ack → 等待 `acpmessages` 新增 input；③ 在压缩轮次 `idle` 前断言逐条读取 `acpmessages`；④ fake 发 `acp:prompt:start(execSessionId)`（模拟压缩轮次开始 running）后再发 `acp:prompt:complete(execSessionId)`（压缩轮次结束 idle）；⑤ 等待新增 input，并断言顺序/数量；⑥ fake 发 `acp:prompt:start(execSessionId)`（后续提示词轮次开始 running）；等待 1~2 个短观察窗口（如 2s）后查询 | ② 新增 input 为压缩指令（`/compact` 或配置值），**不包含**打回原因/`completeCurrentRework` 的返工提示词；旧会话无重复压缩指令；节点 AI `status==='REWORK'`；④ 之后 `acpmessages` 新增返工提示词各恰 1 条，且按 `createdAt`/`_id` 顺序为「压缩指令 → 返工提示词」；返工提示词含打回原因与 `completeCurrentRework`，不含 `completeCurrentNode`；⑤ 节点仍 `REWORK`、`retryCount===0`、`nextRetryAt===null`、`failInfo===null`；⑥ `retryCount` 仍 `0`（`running` 活动取消观察，无额外重试/无 `compact-watchdog-timeout` 可见重试结果）；`fake.starts` 无新会话（复用原会话），`fake.stops` 不含 `execSessionId` |
| API-CPR2 | 复工 + 自动压缩正常两阶段：AI `REJECT` → 上游返工完成 → `resume` 原会话压缩后下发继续提示词 | 用户 A + fake；`H_input→AI_exec(resumeSessionBehavior:'ORIGINAL_SESSION', resumeCompactOriginalContext:true)→H_review`；启动 AI 并进入执行态（记录 `execSessionId`）；① 用 AI 会话 MCP token 调 `rejectCurrentNode`（或既有工具语义使 AI 节点进入 `REJECT`、`H_input` 进入 `REWORK`）；② 等待 `H_input` 可完成，`completeHumanNode(instanceId, inputNodeId, '上游已修正')` 触发 AI `resume`；③ 若会话 ended，ack `acp:resume` 并等待压缩指令 input；断言此时尚无继续提示词；④ fake 上报压缩轮次 `acp:prompt:start`→`acp:prompt:complete`；等待继续提示词 input；⑤ fake 上报后续轮次 `running`；查询节点 | ② AI 节点状态由 `REJECT` 变 `RUNNING`；③ 新增 input 仅为压缩指令，无「继续提示词」（`RESUME_CONTINUE_PROMPT` 语义文本，含 `重新获取上游产物`/`completeCurrentNode`）；④ 压缩 idle 后新增恰 1 条继续提示词，顺序为「压缩指令 → 继续提示词」；⑤ 节点 `RUNNING`、`retryCount===0`、无重试排期；复用原会话无新 `acp:start`；无错误响应/无重复继续提示词 |

### 4.2 无状态跃迁兜底与长压缩窗口（API-CPR3~4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPR3 | 压缩无状态跃迁：短兜底（默认 5s）读到 `idling` 后下发后续提示词一次 | 用户 A + fake；返工压缩配置同 API-CPR1；启动 AI 到 `H_review` 并 reject 触发压缩链；① 等待压缩指令 input 出现在 `acpmessages`，确认会话状态可观察为 `idling`（resume 完成/或原会话存活 idling）；② **不发送**任何 `acp:prompt:start`/`acp:prompt:complete`/`acp:session:state` 状态跃迁；③ 在压缩指令出现后记录 `t0`，等待至多 12s 轮询 `acpmessages`；④ 断言返工提示词 input 出现；继续观察 2s 确认不重复 | ③ 压缩指令出现后立即读取时不存在返工提示词；约 `t0 + 5s`（短兜底，允许调度抖动，`waitFor` 8s 内）出现且仅出现 1 条返工提示词（含原因与 `completeCurrentRework`）；顺序为「压缩指令 → 返工提示词」；④ 特定期限后再次读取无第二条返工提示词/无重复压缩指令；节点 `REWORK`、`retryCount===0`；不因无状态事件报错/卡死正向节点状态 |
| API-CPR4 | 长压缩（`running` 持续超过 5s）：兜底不提前下发；压缩完成后下发并从实际下发时刻起算完整 20s 观察窗口 | 用户 A + fake；返工压缩配置同 API-CPR1；启动 AI 到 `H_review` 并 reject；等待压缩指令 input；① fake 发 `acp:prompt:start(execSessionId)`（会话 `running`）；② 等待 >5s（如 6s）并轮询 `acpmessages`；③ fake 发 `acp:prompt:complete(execSessionId)`；等待返工提示词 input 出现，记录 `followupAt`；④ 保持无后续活动（不发 `running`、不输出 agent 消息）等待 15s（此时距流程登记已 >20s、距 `followupAt` 约 15s <20s）；查询节点/待办；⑤ fake 发 `acp:prompt:start(execSessionId)`（在观察窗口内确认活动）；再查询 | ② 压缩指令输入后 6s 内**不存在**返工提示词（长压缩 `running` 兜底不提前下发）；节点 `REWORK`、`retryCount===0`、`nextRetryAt===null`；③ 压缩完成后返工提示词恰 1 条且出现在 `acp:prompt:complete` 之后；④ 距登记 >20s 但距 `followupAt` 15s 时节点 `retryCount===0`、无重试排期/无人工介入待办（观察窗口从实际下发时刻起算、未被长压缩截断）；⑤ 活动到达后无额外重试，节点仍 `REWORK`、`retryCount===0`；无重复返工提示词 |

### 4.3 活性观察超时、补证与后续轮次停滞（API-CPR5~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPR5 | 观察超时无活动 → 自动复用既有中断自动重试（默认 20s） | 用户 A + fake；返工压缩配置；reject → 等待压缩指令 input；① fake `acp:prompt:start`→`acp:prompt:complete` 使压缩轮次结束 → 等待返工提示词 input 出现（记录 `followupAt`）；② 不发送任何后续活动事件/输出；③ 等待至多 35s（`waitFor` 45s），轮询 `workflowInstance` 节点 `retryCount`/`retryPhase`/`nextRetryAt`、fake `stops`/`resumes` 与 `acpmessages` | ③ 在 `followupAt + 20s` 左右（`waitFor` 35s 内）节点 `retryCount>=1`（首次自动重试；沿用既有退避/上限字段语义；`retryTrigger='IDLED'` 可在 DB 节点字段验证）；既有重试管线启动（fake 收到 `acp:stop` 或 `acp:resume`/补发提示词之一，或节点重试阶段字段推进后收敛；不新增第二套重试字段/状态）；不出现第二条「返工提示词」重复补发（原有返工提示词仅 1 条；重试管线自身提示词可新增但非返工指引重复）；节点不进入 `DONE`/`FAILED`（仍 `REWORK` 或重试进行中）；无 `compact-watchdog-timeout` 之外的新用户可见错误/通知类型 |
| API-CPR6 | 观察超时前一次只读 `AcpMessage` 主会话 assistant 输出补证命中 → 取消观察不重试 | 用户 A + fake；同 API-CPR5 步骤 ①（返工提示词已下发，记录 `followupInput.createdAt`）；② 在 20s 观察窗口内（如 `followupAt+2s`）`emitAssistantOutput` 向主会话发送 `agent_message_chunk` 文本（例如 `正在分析打回原因`），确认 `readAcpMessages(execSessionId)` 存在该 `direction='output'`、`type='text'`、`subagentId=null` 且 `createdAt > followupInput.createdAt`；③ 保持无 `running` 状态事件，等待至超过 20s 窗口（`followupAt+22s`，`waitFor`/定时等待总超时 45s）；查询节点 | ② 输出消息真实落库 `acpmessages`（主会话流）；③ 节点 `retryCount===0`、`nextRetryAt===null`、`failInfo===null`、无人工介入待办；节点仍 `REWORK`；fake `stops`/`resumes` 无因活性超时新增的重试动作；无第二条返工提示词（补证命中即取消观察，不触发 `scheduleInterruptionRetry(IDLED)`） |
| API-CPR7 | 补证过滤边界：主会话 `notice`/`compaction` 与子会话输出不视为活动 → 超时仍触发重试（覆盖 controller-api 可经 `acp:message` 产生的排除类型） | 用户 A + fake；同 API-CPR5 步骤 ①（记录 `followupInput.createdAt`）；② 在观察窗口内通过 fake 分别发送并落库：主会话 `notice`（`acp:message` 通知 → `type='notice'`）、主会话 `compaction_update`（→ `type='compaction'`）、子会话输出（带 `scopeSessionId` 的文本/工具调用，落库 `subagentId != null`）；确认 `readAcpMessages` 中这些文档存在（`direction='output'`，类型/归属符合预期，`createdAt > followupInput.createdAt`）；③ **不伪造 `type='error'`/`permission_request`（controller-api 无经 `acp:message` 落库路径，且 §5.2 禁止直插 `acpmessages`；该两类过滤边界由 `compact.test.ts` 单测锁定）**；不发任何主会话 `agent_message_chunk`/`tool_call`/`tool_result` 等有效活动，不发 `running` 状态；④ 等待超过 20s 窗口（`waitFor` 35s）查询节点 | ② 过滤夹具文档均经真实 controller-api 落库且可区分（主会话 `notice` 的 `type='notice'`、主会话 `compaction_update` 的 `type='compaction'`、子会话 `subagentId != null`；不存在 `type='error'` 的 API 夹具消息）；④ 节点 `retryCount>=1`（超时仍触发既有中断自动重试，主会话 `notice`/`compaction` 与子会话输出不计为活性补证）；无第二条返工提示词；无新用户可见错误类型；不新增 `session:message` 订阅副作用（无早于超时的重试/取消）；`type='error'`/`permission_request` 的 `$nin` 过滤由 `compact.test.ts` 单测覆盖 |
| API-CPR8 | 后续提示词轮次 `idle` 不被抑制：立即走既有 `IDLED` 停滞检测且不二次触发 | 用户 A + fake；返工压缩配置；reject → 压缩轮次 `acp:prompt:start`→`acp:prompt:complete` → 等待返工提示词 input（记录 `followupAt`）；① fake 发后续轮次 `acp:prompt:start(execSessionId)` 再发 `acp:prompt:complete(execSessionId)`（模拟后续轮次快速空闲但节点未推进）；② 等待至多 10s 轮询节点 `retryCount`/重试字段；记录首次重试时间 `retryAt`；③ 继续等待至超过 `followupAt+22s`（越过观察超时窗口），再次查询节点 `retryCount`/重试字段与 `acpmessages` | ② 后续轮次 `idle` 后不久（远早于 20s 观察超时，10s 内）节点 `retryCount` 增长（既有 `handleSessionIdled` 空闲停滞检测触发 `scheduleInterruptionRetry(trigger='IDLED')`，未被压缩流程抑制）；③ 越过原观察窗口后 `retryCount` 不因已清理的压缩流程再增加额外一次（不出现「后续 idle 重试 + 观察超时重试」双排期；`retryCount` 与重试阶段按既有退避/管线推进而非额外跳增）；无重复返工提示词；节点状态符合既有中断重试语义（`RUNNING`/`REWORK`→重试中/收尾），不出现新失败来源/错误码 |

### 4.4 并发、清理与恢复边界（API-CPR9~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPR9 | 压缩等待期间人工 `restartNode`：旧流程清理、不向旧/新会话补发旧提示词 | 用户 A + fake；返工压缩配置；AI 已到 `H_review`；reject 触发压缩链；① 等待压缩指令 input 出现在旧会话 `acpmessages`（尚未压缩完成/未下发返工提示词）；② 立即调用 `restartNode(instanceId, aiNodeId)`；③ 记录旧会话 `execSessionId`；等待新会话 `acp:start`（若手动 ack 则 ack）与节点 `RUNNING`/新 `sessionId`；④ 在旧会话上模拟压缩轮次后续事件（可选 `acp:prompt:complete` 旧会话），并等待超过短兜底窗口（如 6s）再查旧/新会话 `acpmessages` 与节点 | ② `restartNode` 返回成功（errors 为空），节点推进执行代次、新会话 id ≠ 旧 `execSessionId`；③ 旧会话 `fake.stops` 含 `execSessionId`（受控关闭）且无后续 `acp:resume`；④ 旧会话 `acpmessages` 中不存在返工提示词（仅此前压缩指令，无 `completeCurrentRework`），新会话 `acpmessages` 中无旧返工提示词（不串入新会话）；节点 `RUNNING`/新会话 `sessionId` 绑定、`retryCount` 未被旧流程推进；无额外人工介入待办/无重复提示词；旧流程对后续旧会话状态事件不产生重试 |
| API-CPR10 | 压缩等待期间会话意外 `ended`（非 resume 在途）：清理流程、不补发提示词、不重复触发重试 | 用户 A + fake；返工压缩配置；AI 在 `H_review`；reject 触发压缩链；① 等待压缩指令 input 出现（旧会话 `execSessionId`）；② 记录节点 `retryCount`/重试字段；通过 `publishSessionStatus(redis, execSessionId, 'ended')`（模拟 controller-api 上报意外结束，可先 `setSessionStatus` 或按既有套件口径 `publishSessionStatus`）并等待节点 `retryCount`/阶段变化（既有 `ENDED` 重试排期，至多 10s）；③ 即使随后通过 fake/Redis 上报旧会话 `idling`（`promptCompleted:true`）或等待超过短兜底 6s，继续轮询 `acpmessages`/节点；④ 查询节点重试字段与待办 | ② 既有 `ENDED` 中断重试生效一次（`retryCount` 增至 1 或既有管线收敛；允许既有 close/resume 流程对旧会话操作）；③ 旧会话 `acpmessages` 不出现返工提示词（压缩流程已清理，不再因兜底/迟到 idle 补发）；④ 不出现第二次由压缩观察/压缩 idle 触发的额外重试（`retryCount` 不因旧流程额外跳增、无重复排期/待办）；节点状态按既有 `ENDED` 重试语义收敛（不出现新失败来源/新错误码），无重复提示词 |
| API-CPR11 | 慢 `resume` 唤醒窗口（`connecting` 持续 >5s 超过短兜底）：兜底按未就绪延后不误清理/不提前下发；`ackAcpResume` 后裸 `idling` 重置短兜底并正常下发 | 用户 A + fake（`autoAckAcp:false`）；返工压缩配置；AI 完成到 `H_review` 后（会话关闭为 ended/确保 reject 会触发 `acp:resume`）；reject 触发压缩链；① fake 收到 `acp:resume` 事件后**故意延迟回执 >5s**（如 6s；核实此时 DB `sessions.status==='connecting'`，因 controller-api `resumeSession` 先落库/发布 `connecting` 再 `emit('acp:resume')`）；② 等待 6s（越过默认短兜底 5s）后检查：DB 会话状态仍 `connecting`、无返工提示词、节点仍 `REWORK`/`retryCount===0`/未判失败、`sessionId` 不变；③ 调用 `ackAcpResume(fake, resumeEvent)`；等待会话状态收敛为 `idling`（`waitFor` 10s；裸 `idling`、非 `promptCompleted:true`）；记录 `idledAt`；④ ack 后立即检查无返工提示词（裸 `idling` 重置短兜底为完整 5s 窗口，不立即下发），随后轮询后续提示词（`waitFor` 12s；若压缩指令因 `pendingInputs` 在 idling 后投递则由兜底读到 idling 下发）；⑤ 断言返工提示词出现且一次，继续观察 2s 无重复 | ① reject 后压缩流程登记、压缩指令可能已在 `acpmessages` 中等待投递（记录当时 input 集合）；② 6s 期间 DB 为 `connecting`（非 `ended`）、节点仍 `REWORK`、无重试排期/未进入 `RETRY_FAILED`、无返工提示词（短兜底按未就绪延后重检，未误清理也未提前下发）；③ `ackAcpResume` 后会话收敛 `idling`（裸 `idling`）；④ ack 后短窗口内（如立即/1s 内）无返工提示词（裸 `idling` 重置短兜底，C3），随后约 5s 兜底窗口后下发；⑤ 后续提示词（返工指引）最终恰出现 1 条并写入原会话，节点保持 `REWORK`/`retryCount===0`；无重复压缩指令/返工提示词；`ended + isResumeInFlight` 毫秒窗口不由本 case 断言（由 `compact.test.ts`/`session.test.ts` 单测覆盖，见 §1.2） |
| API-CPR12 | 压缩等待期间实例删除/节点终态清理：不补发提示词、不触发活性重试 | 用户 A + fake；返工压缩配置；AI 在 `H_review`；reject 触发压缩链；① 等待压缩指令 input 出现（旧会话 `execSessionId`）；② 调用 `deleteWorkflowInstance(instanceId)`（返回 true）；③ 等待 6s（越过短兜底）并可选上报旧会话 `prompt:complete` 或 `running`；④ 查询 `workflowinstances`/`sessions`/`acpmessages`/待办；另起子场景（可同用例新建独立实例）：压缩等待期间 AI 节点通过 `failNode` 或既有 MCP 使节点进入终态（若状态机允许），等待后查询 | ② 删除成功，实例 `deletedAt` 非空、实例查询不再返回/`workflowInstance` 返回空或既有不可见错误；③④ `deleteWorkflowInstance` 会经 `sessionService.delete` 一并清理关联会话与 `acpmessages`，因此旧会话消息集合为空（0 条）或不存在返工提示词（`completeCurrentRework` 语义文本）**均满足**「无返工提示词」，不得误断言原压缩指令仍留存；流程已清理，不向已删实例补发；节点不再推进/不被修改终态、`retryCount` 不因压缩观察增加；无新增人工介入待办/无重复提示词/无跨实例操作；不出现未处理异常或新 GraphQL 错误契约 |

### 4.5 零回归、顺序多次返工与多租户边界（API-CPR13~15）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CPR13 | 未开启自动压缩/新会话路径零回归；GraphQL/WS 无结构变更 | 用户 A + fake；① 配置 A：`reworkSessionBehavior:'ORIGINAL_SESSION', reworkCompactOriginalContext:false`（原会话无压缩）；启动 AI 至 `H_review` RUNNING，`rejectNode(H_review, '无压缩返工原因')`；等待会话新增 input；继续等待 6s 观察是否有第二条/延迟提示；② 配置 B：`reworkSessionBehavior:'NEW_SESSION', reworkCompactOriginalContext:false`；同样 reject 触发新会话路径，记录旧会话关闭与新会话首条消息；③ 查询 `sessionMessages`/`workflowInstance` 响应字段与订阅一段时间 `session:status` 信封（Redis 监听/或 DB 记录），对比允许键；④ 对普通非工作流会话（`createGraphqlSession`/既有会话发送消息）发一条消息验证正常收到 `acp:message` 且状态正常（复用既有简单流程） | ① reject 后仅新增 1 条返工提示词（含原因/`completeCurrentRework`），**无** `/compact` 压缩指令、无 5s/20s 延迟/无观察重试、`retryCount===0`、`fake.starts` 不新增（复用原会话）；6s 后仍只有 1 条提示词；② 新会话路径旧会话被 `acp:stop`、新会话收到首条消息且包含返工说明/`completeCurrentRework`（单条首消息含说明，不出现压缩指令）；③ `sessionMessages` 节点字段集合与 `WorkflowNode` 现有字段无新增压缩相关字段/枚举，`session:status` 信封无新增事件名或载荷键（无 `compact*` 新字段/事件）；④ 普通会话消息收发/状态正常，无额外延迟/无压缩流程副作用 |
| API-CPR14 | 顺序多次返工周期独立：每次以最新打回原因压缩后下发一次，不重复/不串入旧提示词 | 用户 A + fake；返工压缩配置；图 `H_input→AI_exec→H_review`；完成第一轮 AI 到 `H_review` RUNNING；① 第一次 `rejectNode(H_review, '第一轮原因A')` → 压缩指令 → 上报压缩轮次 `start→complete` → 等待返工提示词（含「第一轮原因A」与 `completeCurrentRework`）；② 用 AI 会话 token `callWorkflowTool(...,'completeCurrentRework',{artifacts})` 使 AI `DONE`/`H_review` 再次 `RUNNING`；③ 第二次 `rejectNode(H_review, '第二轮原因B')` → 等待新压缩指令 input（压缩指令间可验证顺序）→ 上报压缩轮次 `start→complete` → 等待第二轮返工提示词；④ 查询整个会话 `acpmessages` 的 input 列表（过滤压缩指令/返工提示词）与节点字段 | ① 第一轮仅产生 1 条压缩指令 + 1 条返工提示词且含「第一轮原因A」、`completeCurrentRework`；③ 第二轮新增 1 条压缩指令 + 1 条返工提示词，后者含「第二轮原因B」且不重复第一轮；④ 全程 input 消息顺序为「压缩指令→返工提示词→（后续完成）→压缩指令→返工提示词」，每轮压缩指令与返工提示词各 1 条，无旧轮剩余提示词在两轮之间/之后迟到补发（第二轮压缩完成前无第二轮返工提示词）；节点 `retryCount===0`、`reworkCount` 按既有返工语义（进入 `REWORK` 时递增后再次返工累计为 2，不因压缩流程额外改动）；`fake.starts` 无意外新会话（复用原会话）；无旧流程回调干扰 |
| API-CPR15 | 团队租户工作区系统上下文还原与跨租户隔离（`tenantId != userId`） | 用户 A；`createTeamWorkspaceFixture(A.token, username, 'admin')` 得 `{tenantId, globalWorkspaceId, workspaceId}`；在团队工作区上下文（请求头 `x-workspace-id: workspaceId` 或既有 `.support/workspace-fixtures` 口径）注册 fake 控制器（带 `workspaceIdHeader`）→ 建工作目录 → 实例化返工压缩工作流（`resourceWorkspaceId` 属团队工作区）；启动 AI（ack start）完成到 `H_review`，用带团队工作区头的 GraphQL `rejectNode` 触发压缩链；① 等待压缩指令 input；② 上报压缩轮次 `start→complete`，等待返工提示词 input 出现；③ 读 `workflowinstances`/`sessions`/`acpmessages` 归属字段；用另一独立用户 B（不同租户）查询该实例/会话/消息 | ② 无 `workspace not found`/权限错误/未处理异常，返工提示词成功写入并在目标会话 `acpmessages` 可见（异步回调按目标实例系统工作区还原，团队租户 `tenantId !== userId` 正确）；节点 `REWORK`、`retryCount===0`；③ 实例 `resourceWorkspaceId/tenantId/userId` 与创建上下文一致；会话 `tenantId===team.tenantId`（不为 `userId` 困难口径错误）、归属团队工作区；`acpmessages.sessionId` 对应会话；④ 用户 B 查询该实例/会话/消息返回不可见/空/既有统一错误，不泄露提示词、会话或团队工作区数据；控制器/工作目录/实例无跨租户写错配；GraphQL 响应无 `Cannot return null`/内部错误 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **两阶段下发失败**：开启压缩的返工/复工在压缩轮次 `idling` 之前出现后续提示词 input；压缩轮次 `idling` 后未下发或重复下发后续提示词；压缩指令与后续提示词顺序颠倒或压缩指令缺失；未开启压缩/新会话路径出现压缩指令、额外延迟/second prompt；compress 指令发送失败降级（由单测覆盖）不影响本 spec 的正常路径断言。
2. **长压缩与兜底失败**：`running` 持续超过默认 5s 时提前下发后续提示词；压缩完成后不延后/不补发导致永久缺少提示词；观察窗口从流程登记/压缩开始而非后续提示词实际下发时刻起算（距实际下发 15s 左右已触发重试/记为失败）；慢 `resume` 的 `connecting` >5s 窗口被误清理或提前下发；`creating`/`connecting`/`disconnected` 兜底提前发送。
3. **活性观察与恢复失败**：观察到 `running`/`requires_action` 或主会话有效 `AcpMessage` 输出后仍触发观察超时重试；无活动且补证未命中、节点活跃时 20s 后未复用既有中断重试（`retryCount` 不增长/无既有管线动作）；仅主会话 `notice`/`compaction` 或子会话输出（或 input 消息）被误判为活动导致漏重试；`type='error'`/`permission_request` 过滤边界回归由 `compact.test.ts` 单测判定；出现第二套重试字段/状态/错误码或新用户可见错误；重试未沿用既有预算/退避/`RETRY_FAILED` 语义；后续提示词轮次 `idle` 被压缩流程抑制或与观察超时形成双排期（`retryCount` 异常跳增/重复待办）。
4. **并发/清理失败**：人工 `restartNode` 后旧流程向旧会话补发返工提示词或串入新会话；会话意外 `ended` 后仍补发提示词/重复触发重试；实例删除/节点终态后仍补发提示词或修改终态；旧流程定时器/回调产生未处理异常；出现跨实例/节点/会话操作；慢 `resume` 的 `connecting` 窗口被误清理或 `ackAcpResume` 后裸 `idling` 未重置短兜底；`deleteWorkflowInstance` 后误将关联会话/消息清理判为失败。
5. **零回归/契约失败**：GraphQL schema/字段/枚举/输入/错误码新增/删除/改名；`session:status` 新增事件名或载荷字段；新增压缩流程字段暴露到响应；非工作流会话/无压缩路径行为改变；既有工作流默认原始会话/新会话返工路径（T-SB-API4b 等）断言回归；DB 新增集合/字段/索引/迁移被引入。
6. **多租户/安全失败**：异步回调因请求 ALS/系统上下文还原失败导致 `workspace not found`/租户错配/会话归属错写；跨租户/跨工作区可见性泄露；响应/失败输出泄露提示词全文、Token、Authorization、黑板或凭据；调用 MCP 工具误用用户 JWT 替代 `acp:start` 下发的会话 MCP token 造成假失败。
7. **测试自身失败**：未用独立用户/唯一后缀导致跨用例污染；创建的业务文档/控制器/Key/工作目录/模板/配置未在 `finally` 清理；未按 §2.1 白名单直写业务正常结果（如直接改节点状态/QUEUED/重试字段替代真实 API 操作）；使用固定短 `sleep` 作为通过条件而非 `waitFor`；长用例未设置足够超时导致误失败；跳过/删除/放宽断言或修改既有测试冒充通过；`tests/api` 与 `tests/e2e` 并行执行造成假失败；缺必需环境变量未显式 skip/失败并标注。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism:false`），禁止与 `tests/e2e` 并行同一套服务；不修改/重启共享服务、不注入测试服务 env；重跑前确认 Aspire 服务与 Mongo/Redis 就绪。
- **隔离**：每用例独立 `createFrontUser`、独立 fake controller/工作目录/模板/配置/实例与唯一名称；承接链路（启动→完成→reject→压缩→观察→重试/清理）在单用例内完成；`finally` 断开 fake、删除本用例业务文档与资源；不用固定共享实例/会话；清理失败输出上下文但不掩盖主断言失败。
- **事实源**：GraphQL/MCP 返回为被测接口；MongoDB（`workflowinstances`/`sessions`/`acpmessages`/`todoitems` 等）与 Redis `session:status` 观察为持久化/事件事实源；缺 `MONGODB_URI`/`REDIS_URL` 的用例显式 `it.skipIf` 并在标题标注；缺 `API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN` 整套显式失败（`assertRequiredEnv` 复用）不静默假绿。
- **直写白名单**：仅允许：① 独立用户/团队租户与成员 helper；② `publishSessionStatus(redis, sessionId, 'ended')` 模拟 controller-api 意外结束（API-CPR10，注释说明）；③ 读取事实源；④ 如确需验证历史/异常夹具（如直接确认 `acpmessages`/节点字段），只读不改写；**禁止直插节点 `RUNNING`/`REWORK`/`DONE`、直接写 `retryCount`/`retryPhase` 冒充重试结果、直插 `acpmessages` 替代 fake 控制器真实上报**。`AcpMessage` 输出补证夹具仅通过 `emitAssistantOutput` 经真实 controller-api 落库可产生的类型（主会话文本/`notice`/`compaction`、子会话 `scopeSessionId` 输出）；**`type='error'`/`type='permission_request'` 无 controller-api `acp:message` 落库路径，不直插 `acpmessages`，由 `compact.test.ts` 单测锁定 `$nin` 过滤边界**（若确需 API 覆盖须另行在计划期裁决并显式列入白名单，本轮不采用）。
- **确定性**：异步收敛统一 `waitFor`（轮询 150~500ms，失败输出用例 ID、目标字段/消息列表/节点快照）；长窗口用例显式超时 45~60s；时间相关断言使用有序性/窗口边界（如「6s 未提前下发」「距实际下发 15s 未触发 20s 观察」「越过 20s 后触发」）而非精确毫秒；fake 控制器手动 ack 时用 `waitForEvent`/`waitFor` 等待事件，不固定短 `sleep` 作为成功条件；压缩指令文本以默认 `/compact` 或 `resolveCompactCommand` 口径匹配，避免依赖其它 Harness 配置。
- **敏感信息**：不打印/断言完整 token、Authorization 头、请求体、完整提示词/黑板/凭据；失败输出仅含状态码、错误摘要、非敏感 ID（instanceId/nodeId/sessionId/controllerId 可截断）与节点状态；MCP token 仅局部变量传递。
- **执行顺序**：按 `API-CPR1~15` 顺序便于定位，但每个用例可独立单独运行；实现阶段先按本 spec 编写用例与 support（可先 RED 对未实现行为失败，禁止放宽断言），修复后全部非 skip 用例通过；最后串行执行既有 `tests/api` 工作流/会话/多租户/索引回归（禁止与 E2E 并行）；E2E 既有黄金路径另行串行执行。

## 6. 覆盖映射（实现计划对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `packages/agent-controller/src/acp/bridge.ts` 单消费 FIFO/令牌/v2 无状态宽限/配置门豁免（计划 §3.2.1、C8） | 内部派发/宽限/令牌/配置门由 `bridge.dispatch.test.ts` 与既有 `bridge.test.ts` 锁定；本 spec 通过 API-CPR3（无状态跃迁短兜底）、API-CPR4（长压缩 `running` 不提前放行/事件顺序后果）端到端验证协议后果 |
| `servers/agent-api/src/config/index.ts` 三个环境变量（计划 §3.2.2、§7.4、C4） | 默认值 5s/20s/5min 通过 API-CPR3/4/5~8 默认窗口行为验证；解析/非法 fail-fast 由 config 单测覆盖 |
| `session.isResumeInFlight` 与 `CompactCoordinator` 两阶段/兜底重检/观察/补证/清理（计划 §3.2.2/§3.2.3、C1~C3/C5~C7/C10） | API-CPR1~12、14（正常两阶段、无状态兜底、长压缩、超时重试、补证命中/过滤、后续轮次停滞、重启启动/ended/慢 resume connecting 窗口/实例删除清理、顺序周期）；`ended + isResumeInFlight` 毫秒窗口、`creating`/`connecting` 的 `reconcileActivityWatchdog` 重布防与 `{exists:false}` 清理由 `compact.test.ts` 单测覆盖 |
| `orchestrator` 返工/复工 hook、`handleSessionIdled` 路由、状态事件路由与清理挂点（计划 §3.2.3、C5/C6） | API-CPR1~2、4、8~12、14；`handleSessionIdled` 路由内部顺序/无锁 DB 守卫、`handleSessionStatusEvent` 路由与 `onSessionEnded` 调用时序由 `orchestrator.test.ts`/`compact.test.ts` 覆盖；本 spec 验证可观察结果 |
| `instance.deleteInstance` 清理流程（计划 §3.2.3、C5） | API-CPR12（删除后不补发/不重试/无异常；关联会话/消息被清理后 `acpmessages` 为空或不存在返工提示词均满足口径） |
| 领域模型过滤口径文字补全与 `contracts/observability.md` 日志元数据（计划 §3.1/§3.4、C1/C2/C10） | API-CPR6/7 验证 controller-api 可产生的 `AcpMessage` 主会话有效输出与排除类型（`notice`/`compaction`/子会话）；`type='error'`/`permission_request` 过滤边界由 `compact.test.ts` 单测锁定；日志字段规范由单测/实现评审与 `contracts/observability.md` 覆盖；无新增领域事实用例 |
| 无 GraphQL/WS/DB/前端变更与零回归（计划 §1.3/§3.3/§6） | API-CPR13（无压缩/新会话/字段结构零变更）与既有 `tests/api`/`apps/agent-web`/`apps/admin-web` 回归 |
| 团队租户系统工作区还原与多租户隔离（计划 §4.2、提案 §3.4/§7.2） | API-CPR15 |
| 前端/其它服务零改动与既有 API 回归 | 不在本 spec 新增用例；由实现计划 §5 回归命令覆盖（`tests/api` 既有套件、`apps/agent-web`/`apps/admin-web`、`tests/e2e` 既有黄金路径串行） |

