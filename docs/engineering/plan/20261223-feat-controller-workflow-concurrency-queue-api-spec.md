---
description: 控制器工作流最大并发限制与排队调度（Issue #882）后端 API 集成测试 spec——范围、环境、数据准备、API-WCQ1~22 用例清单与断言、失败判定与执行纪律；覆盖 Controller.maxConcurrentWorkflows 默认归一/校验/只读工作区/热生效与 workflowConcurrency 概览、WorkflowInstance 级槽位与 FIFO 队列、QUEUED 操作边界/删除/归档/接续换绑、继承与 FLAG 穿透、DAG 扇出共享、返工上下文与计数、失败/重试/温和缩容、离线暂停/恢复、预约过期回收、HOL 隔离、派生工作流独立排队提示、团队租户系统工作区还原与迁移索引
type: Permanent
tags: [工作流, 控制器, 并发限制, 排队调度, QUEUED, API 测试]
---

# 控制器工作流最大并发限制与排队调度 - API 集成测试 Spec（spec-workflow-concurrency-queue-api）

**功能名称**：控制器工作流最大并发限制与排队调度（Issue #882）
**关联 PRD**：[[../../product/draft/20261223-controller-workflow-concurrency-queue.md]]
**关联实现计划**：[[20261223-feat-controller-workflow-concurrency-queue.md]]
**关联技术提案**：[[../proposals/20261223-feat-controller-workflow-concurrency-queue.md]]
**关联 Issue**：[Deliay/z-agent-gear#882](https://github.com/Deliay/z-agent-gear/issues/882)
**Spec 版本**：v1.0
**创建日期**：2026-12-23
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261223-controller-workflow-concurrency-queue`
**主 PR**：[Deliay/z-agent-gear#884](https://github.com/Deliay/z-agent-gear/pull/884)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/30-控制器/00-上下文概览.md`、`30-控制器/01-聚合与实体.md`、`60-工作流/00-上下文概览.md`、`60-工作流/01-聚合与实体.md` 与 `contracts/agent-controller.graphql`、`contracts/workflow.graphql`。

> 本 spec 是 [[20261223-feat-controller-workflow-concurrency-queue.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workflow-concurrency-queue.test.ts` 落地 `API-WCQ1~22`，夹具与 helper 收敛在 `tests/api/src/agent-api/workflow-concurrency-queue-support.ts`。
> 契约口径以 `contracts/agent-controller.graphql`、`contracts/workflow.graphql` 与技术提案 §3（API 契约）/§4（数据模型）/§5（核心流程）为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用 `tests/api/src/agent-api/workflow-resource-scope-support.ts`（真实 controller-api 的 fake controller、`acp:start/resume/scope:*` 自动回执、`sessionToken(sessionId)`、`gql/request`、工作流实例化/操作 helper、`readWorkflowDoc`/`setWorkflowFields`/`setControllerStatus`/`createTeamWorkspaceFixture` 等）、`tests/api/src/support/front-users.ts`（`createFrontUser`）、`tests/api/src/support/workspace-fixtures.ts`。只新增本需求最薄夹具 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| 控制器并发设置读取/存量归一/热生效/校验/只读工作区/权限 | `agent-api` GraphQL `controller(id)`、`controllers`、`setControllerMaxConcurrentWorkflows`、`controllerKeys` 鉴权；MongoDB `controllers` 文档 | API-WCQ1、2 |
| `Controller.workflowConcurrency` 只读概览（活跃/排队/slotsAvailable/有序队列）与可见性 | `agent-api` GraphQL `controller(id) { maxConcurrentWorkflows workflowConcurrency { ... } }`；MongoDB `workflowinstances` | API-WCQ1、2、3、5、18 |
| 工作流实例级槽位、同工作流继承（含 FLAG 穿透）、DAG 并行共享 1 槽、释放/唤醒与 FIFO | `agent-api` GraphQL `instantiateWorkflow`、`completeHumanNode`/`rejectNode`/`restartNode`/`failNode`、`workflowInstance`、MCP `completeCurrentNode/rejectCurrentNode/completeCurrentRework/resumeFailedNode`、fake controller `starts`/`resumes`；`workflowinstances` 文档 | API-WCQ3~7、15、17、22 |
| `QUEUED` 节点状态/恢复意图/返工上下文/计数与二次打回、操作门、编辑门、删除/归档/接续换绑 | GraphQL 写操作错误与 `workflowInstance.nodes`、`updateWorkflowNode`、`deleteWorkflowInstance`、`archiveWorkflowInstance`、`continueWorkflowInstance`；MongoDB `nodes.*` 与 `deletedAt/archivedAt` | API-WCQ7、8、12、13、14 |
| 中断自动重试用尽/失败/重试期间槽位、温和大上限/调小上限 | `failNode`（`MANUAL`）、MCP `failCurrentNode`、`retryExhausted` 相关单测性夹具、`setControllerMaxConcurrentWorkflows` | API-WCQ9、14 |
| 控制器离线暂停/恢复在线自动唤醒、重启后持久化状态/启动对账的 API 可观察结果、过期预约周期对账 | `setControllerStatus` 直写夹具模拟离线/在线；seed 过期/未过期预约 + `waitFor`；`workflowInstance` 查询与 queue claim 字段 | API-WCQ10、16 |
| 队首出队拉起会话异常（配置缺失等）按失败口径转 `FAILED(SESSION_START_FAILED)` 并继续队列 | 直改排队节点 `agentConfig` 的缺失夹具（迁移模拟）+ 释放槽位触发调度；`workflowInstance` 查询 | API-WCQ15 |
| 控制器隔离、派生工作流独立排队与 `concurrencyNotice` | 两控制器对比；父会话 MCP `instantiateWorkflowFromContent` / `callAdminTool` 返回与工具描述（`tools/list` 管理工具 schema） | API-WCQ18、19 |
| 团队租户系统工作区还原与 `assertWorkspaceWritable` | 团队工作区 `createTeamWorkspaceFixture` + 带 `x-workspace-id` GraphQL；`controllers`/`workflowinstances`/`sessions` 归属 | API-WCQ1、20 |
| 迁移 051 索引与查询键一致性 | MongoDB `listIndexes`：`workflowinstances` slot/queue/claim_expiry、`workflowconcurrencystates.controllerId` unique；重复执行/字段零回填（单测覆盖重复，本 spec 验证运行期存在） | API-WCQ21 |
| PR Check Run 与既有工作流回归 | `tests/api/src/agent-api/workflow-check-runs.test.ts` 既有断言（`QUEUED` 投影单测为主）；既有 workflow API 套件回归 | API-WCQ22 + §5.2 回归 |

### 1.2 不在本 spec 范围

- **真实进程重启**：不在共享 `tests/api` 套件中杀/重启 `agent-api`；启动无条件回收残留预约、占位泄漏/孤儿/内部排空续跑、系统工作区还原的内部竞态由 `servers/agent-api/src/services/workflow/workflow-concurrency-{scheduler,runtime}.test.ts` 与 `engine.test.ts` 覆盖；本 spec 覆盖重启后可观察的持久化字段与控制器离线/在线/过期预约恢复行为（种子夹具模拟重启残留）。
- **真实时钟长等待与慢会话**：不等待 120s 生产租约；通过直接写入 `queueClaimedAt/queueClaimExpiresAt`（允许的异常态/夹具直写）并等待周期对账默认 10s 有界收敛验证；不修改服务进程级环境变量。周期对账 `queueClaimExpiresAt` 精确过期/未过期边界与二次校验由调度器单测覆盖。
- **纯前端 UI/L2 浏览器布局**：控制器配置页/节点树/抽屉/画布/卡片/索引筛选/窄屏溢出由 `apps/agent-web` L2 unit/browser 测试覆盖（见实现计划 §5）；本 spec 只验证 GraphQL API/DB 可观察行为与字段值。
- **GraphQL 字段级非整数类型校验**：`maxConcurrentWorkflows: Int!` 对小数/字符串由 GraphQL 在 resolver 前拒绝（可读 validation error，零副作用），本 spec 验证「错误且无写入」而不强制逐字服务文案；整数越界（`0/-1/101`）逐字断言服务文案（计划 C3）。
- **`resumeFailed` 兄弟内部排空的精确并发时序**：通过单元/运行时测试构造确定性状态；本 spec 覆盖 `resumeFailed` 温和超额/不阻塞/同实例兄弟排队的 API 可观察结果（API-WCQ15）与 `QUEUED` 节点无会话/不排期（API-WCQ8）。
- **真实 K8s/真实 worker/真实 Agent/GitHub 真实签发**：fake controller 经真实 `controller-api` Socket.IO 注册；不创建真实云容器/真实 LLM；PR Check Run 外部 HTTP 用既有 mock 或仅单测校验 `mapNodeStatusToCheckRun('QUEUED')`。
- **生产性能墙钟 SLA**：不设压测；批量 loader 的 N+1 由请求级 loader 单测/查询次数断言覆盖，本 spec 只验证列表/详情/单节点 mutation 返回值正确。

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
pnpm --dir tests/api test -- run src/agent-api/workflow-concurrency-queue.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- 重跑前确认 Aspire 服务、Mongo、Redis 状态；必要时重启 Aspire 实例，不修改服务进程级环境变量。
- 每用例使用 `createFrontUser()` 独立用户/租户 + 唯一后缀（时间戳/随机串）创建控制器、工作目录、工作流实例与模板；不跨用例共享可变状态；`finally` 删除本用例创建的工作流实例、工作目录、控制器 Key（若可）与 `workflowconcurrencystates` 不清理（按控制器 id 无影响，或用唯一新控制器，残留不影响其它测试）；禁止 `db.dropDatabase()`、`syncIndexes` 或删除共享集合中非本用例数据。
- fake controller 经 Socket.IO 注册，自动回执 `acp:start`/`acp:resume`/`scope:*`；需要取消自动回执（模拟队首启动卡住/失败）时使用 `FakeControllerOptions.autoAckAcp: false` 或直接清不到字段的节点配置夹具，并确保用例结束 `fake.disconnect()`。
- **直接 DB 写入白名单（仅夹具/模拟异常，必须注释说明）**：
  1. `controllers` 缺省字段（`$unset maxConcurrentWorkflows` 模拟存量）或 `status`（`setControllerStatus` 模拟离线/恢复在线，wind down/up 时序）；不得直写生产业务状态替代 API 写操作。
  2. `workflowinstances`：历史实例缺新字段（`$unset` 模拟存量）、`queueClaimedAt/queueClaimExpiresAt/queueClaimToken/queueSeq` 异常预约夹具（模拟进程崩溃残留/过期）、排队节点 `agentConfig` 清空/缺失（模拟队首出队拉起会话失败）、并行 DAG/多下游节点拓扑由正常模板生成（不直插节点）。
  3. `sessions`：仅在需要模拟会话终态/异常（如中断重试用尽）时按既有套件允许的 `setSessionStatus`/会话移除夹具；优先通过真实 MCP 工具产生状态。
  4. 团队租户/工作区/成员创建复用既有内部 REST helper（`createTeamWorkspaceFixture`/`addTeamMember`），不直写租户集合。
- 所有异步收敛使用 `waitFor`（轮询 150~500ms、超时 20s~30s，失败输出用例 ID、目标字段与当前文档值）；不以固定短 `sleep` 作为通过条件。GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message` 逐字/包含与 `extensions.code`（若契约有），并断言 DB 文档未发生对应写入（零副作用）。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `CONTROLLER_API_URL` | 必需（全部 fake controller/协议用例） | controller-api 基础地址（不带 `/graphql`/尾斜杠） |
| `INTERNAL_API_TOKEN` | 必需（用户开户、团队租户/成员 helper、internal REST） | agent-api/controller-api 内部鉴权 token；缺失时显式 skip/失败并标注 |
| `MONGODB_URI` | 必需（文档/队列/预约/索引断言与允许的夹具直写） | 直读/夹具写 `controllers`/`workflowinstances`/`sessions`/`workflowconcurrencystates`/`workspaces`/`tenants`；缺失相关用例显式 `it.skipIf(!HAS_MONGO)` 并标注 |
| `REDIS_URL` | 可选（仅既有会话/WS helper 间接依赖，本 spec 新用例不直接读写 Redis） | 缺失不影响本 spec 核心断言；不新增 Redis key |
| `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` | 不需要 | 本 spec 不涉及 admin-api/admin-web |
| `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` / `HARNESS_ENABLED` / `GITHUB_*` | 不需要 | 不创建云容器/工作负载/真实 GitHub/真实模型 |
| 新增服务环境变量 | `WORKFLOW_DEQUEUE_CLAIM_LEASE_MS`（默认 120000）、`WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS`（默认 10000） | 被测服务新增环境变量均有默认值；本 spec 不修改服务 env（除非测试进程显式注入且文档标注），默认周期对账 10s 用 `waitFor` 有界等待；新增变量不引入测试专用开关 |

### 2.3 helpers（置于 `workflow-concurrency-queue-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `gql` / `gqlError` / `waitFor` / `sleep` / `getDb` / `oid`（复用 `workflow-resource-scope-support.ts`） | agent-api GraphQL 请求/错误提取、Mongo 直连与 ObjectId、轮询收敛 | 全部 |
| `createUser` / `createWorkspace` / `registerFakeController`（复用） | 独立用户、工作目录、fake 控制器（含 `type`/`capabilities`/`autoAckAcp`/`failRelease*` 等） | 全部（团队用例另用 `createTeamWorkspaceFixture`） |
| `simpleWorkflowNodes` / `workflowInstantiateInput` / `instantiateWorkflow` / `queryWorkflowInstance` / `listWorkflowInstances` / `homeWorkflowInstances`（复用） | 实例化与查询 | 全部 |
| `completeHumanNode` / `rejectNode` / `restartNode` / `failNode` / `deleteWorkflowInstance` / `archiveWorkflowInstance` / `continueWorkflowInstance` / `renameWorkflowInstance`（复用） | GraphQL 工作流操作 | 操作/释放/删除/接续 |
| `callWorkflowTool` / `callAdminTool` / `waitSessionIdling` / `mcpCall` / `fake.sessionToken`（复用） | 会话内 MCP 操作（`completeCurrentNode`/`rejectCurrentNode`/`completeCurrentRework`/`failCurrentNode`/`resumeFailedNode`）与管理工具 `instantiateWorkflowFromContent`；token 必须用 `acp:start` 下发的 MCP token（不是用户 JWT） | 节点推进/返工/失败/派生 |
| `readWorkflowDoc` / `readControllerDoc` / `setControllerStatus` / `setWorkflowFields` / `getDb`（复用） | 事实源直读、控制器离线模拟、允许的异常夹具直写 | 持久化/状态断言 |
| `createTeamWorkspaceFixture` / `addTeamMember`（复用） | 团队租户/全局工作区/管理员或开发者成员与普通工作区 | API-WCQ1、20 |
| `queryController` / `queryControllers`（复用）+ `queryControllerConcurrency`（新增薄封装） | 查询 `maxConcurrentWorkflows` 与 `workflowConcurrency { maxConcurrentWorkflows activeWorkflowCount queuedWorkflowCount slotsAvailable queue { workflowInstanceId workflowInstanceName queuedAt position } }` | API-WCQ1~3 等 |
| `setControllerMaxConcurrentWorkflows`（新增薄封装） | 调 GraphQL mutation 并返回 `Controller` 选择的并发字段；也可 `gqlError` 取逐字错误 | API-WCQ1、9 等 |
| `createWorkflowWithNodes`（新增） | 基于给定节点图（含 HUMAN→AI→AI、HUMAN→AI→FLAG→AI、HUMAN→AI1+AI2 并行、HUMAN→AI1→H2/H3 多下游、两段 AI 等）通过 `/graphql` `instantiateWorkflow` 创建实例（`source:'BLANK'`，`createWorkflowWorktree:false`，`isolationMode:'SHARED'`）；不绕开模板/图校验 | 全部工作流场景 |
| `queryWorkflowNode` / `waitWorkflowNodeStatus` / `waitInstanceNode`（新增） | 查询指定实例节点（含 `status/queuedAt/queuePosition/sessionId/queueIntent` 不直出时读 DB）并 `waitFor` 目标状态；断言输出当前节点字段 | 排队/出队/失败/返工 |
| `getControllerQueueDoc` / `setNodeFields` / `expireQueueClaim`（新增，直写白名单） | 读取 `workflowinstances` 队列字段/预约字段；模拟陈旧预约/失败队首等异常夹具；`expireQueueClaim` 仅用于把已存在预约的 `queueClaimExpiresAt` 改为过去以等待周期对账；禁止伪造正常出队结果 | API-WCQ14~16、21 |
| `waitControllerConcurrency`（新增） | 轮询 `controller(id).workflowConcurrency` 满足断言（active/queued/queue 顺序/清空），超时输出用例 ID+期望+当前概览 | 概览/唤醒/FIFO |
| `cleanupFixtures`（新增薄封装） | `finally` 按记录 id 删除本用例创建的 `workflowinstances`/`sessions`/`workingdirectories`/`controllers`（若未自动清理）/`controllerkeys`（若可）/`workflowinstances` 队列相关；不删非本用例数据；失败输出上下文不掩盖主断言 | 全部 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message` 逐字（或契约允许的包含）并断言响应无敏感信息；MongoDB / 内部接口响应为事实源；所有直写仅限 §2.1 白名单并在用例注释注明模拟语义；不打印完整 token/Authorization/请求体/提示词/黑板内容。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 用户/租户/个人全局工作区 | 每用例 `createFrontUser()` 独立用户；团队场景 `createTeamWorkspaceFixture(user.token, username, role)` + `addTeamMember` | 全部；不跨用例共享 |
| F2 | fake 控制器（在线）+ 工作路径 | `registerFakeController(user.token, tag, { type:'local'|'cloud', ... })`；`createWorkspace(user.token, fake.controllerId, path?)` 建控制器工作目录；`fake.client.connected` 后控制器 `status=online`（`waitFor` 查询 `controller` 状态） | API-WCQ1~22；云容器场景 `type:'cloud'` 可用 fake 模拟（不创建真实云容器） |
| F3 | 工作流实例（不同节点图） | `createWorkflowWithNodes(user.token, fake.controllerId, workspaceId, nodes, name)`：节点图由 `simpleWorkflowNodes` 扩展：① 基础 `HUMAN输入 → AI执行`（`aiExec`）；② 继承链 `HUMAN → AI1 → FLAG → AI2`；③ 并行扇出 `HUMAN → AI1 + AI2`（同一 stage/不同 branch 均 `dependsOn:['human']`）；④ 多下游打回 `HUMAN → AI1 → H2(HUMAN) + H3(HUMAN)`（或 `HUMAN → AI1 → H2` + `AI1 → AI2`）用于 `rework` 上下文/二次打回；⑤ 多阶段 `HUMAN → AI1 → H2(HUMAN) → AI2` 用于流转至 HUMAN 释放/恢复；所有 AI 节点带 `agentConfig:{acpServerType:'opencode',modeId:null,modelId:null,initNewWorktree:false}`、`prompts:['执行']`、`artifactTitles:['结果']` | API-WCQ3~17、19、20、22 |
| F4 | 控制器并发设置/队列夹具 | 经 GraphQL `setControllerMaxConcurrentWorkflows` 设上限（除非测存量）；存量夹具直接 `$unset controllers.maxConcurrentWorkflows`；队列/预约状态由真实调度产生；异常夹具（过期/未过期预约、缺失 `agentConfig`）仅在 §2.1 白名单内直写并注释 | API-WCQ1、8~10、13~16、18、21 |
| F5 | 团队租户工作区夹具 | `createTeamWorkspaceFixture` 创建团队租户 + 全局工作区/普通工作区，返回 `{tenantId, globalWorkspaceId, workspaceId}`；用户以 `x-workspace-id` 访问；控制器/工作流通过该工作区上下文创建（必要时注册 fake 时带 `workspaceIdHeader`）；用 `createTeamWorkspaceFixture(...,'developer')` 的只读 global workspace 测 `setControllerMaxConcurrentWorkflows` 拒绝 | API-WCQ1、20 |
| F6 | 会话/节点推进 | 工作流启动后通过 `completeHumanNode` 激活 AI；fake 自动应答 `acp:start` 后等待节点 `sessionId` 存在/会话 `idling`；AI 节点用 `fake.sessionToken(sessionId)` + `callWorkflowTool(...,'completeCurrentNode'/'rejectCurrentNode'/'completeCurrentRework'/'failCurrentNode'/'resumeFailedNode')`；不直插节点状态替代正常推进（异常夹具除外） | API-WCQ3~17、19、22 |
| F7 | 预约/索引观察夹具 | `getDb()` 读取 `workflowinstances` 队列/预约字段快照与 `workflowconcurrencystates` 文档；`db.collection('workflowinstances').indexes()`、`db.collection('workflowconcurrencystates').indexes()` 只读列出名/键/unique/partial；不断言/不删/不重建写入方索引 | API-WCQ14~16、21 |

> 清理顺序：先删除/软删本用例创建的工作流实例（通过 GraphQL 或记录 id 直接清理；已删除实例可保留但避免污染其它统计——删除仍计入本控制器统计需清理），再删除本用例创建的 sessions/workingdirectories/controllers/key/团队工作区相关测试文档；fake 控制器在 `afterEach` 断开；清理失败输出可读上下文但不掩盖主断言失败。禁止清理共享集合中非本用例文档。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**未持槽受控 AI 节点在控制器离线/无容量/队列中有更早等待项时必须以 `QUEUED` 持久化并共享实例 1 个 FIFO 队列项（`queueControllerId/queueSeq/queueQueuedAt`），不得创建会话**；**持槽实例在整次级联内直接继承（含 `AI1→FLAG→AI2`）不被插队，只有整次转移/级联后无 `RUNNING/REWORK` 受控节点才释放槽位并唤醒队首**；**同实例 DAG 多并行 AI 共享 1 槽/1 排队位**；**设置 mutation 校验/只读工作区/不存在必须在写库前拒绝且零副作用，调大立即 FIFO 唤醒，调小/温和超额不中断在途执行**；**`QUEUED` 节点不可被人工完成/打回/立即失败/重启/编辑，无会话且不触发中断重试；REWORK 入队不计数，真正进入 REWORK 只计一次，二次打回保留原位仅覆盖上下文**；**离线暂停不误判排队失败，预约过期只由周期对账回收，队首拉起失败转 `FAILED(SESSION_START_FAILED)` 并继续后续队列**；**响应/日志无凭据、提示词、黑板明文与跨租户/跨工作区越权数据**。

### 4.1 控制器并发配置与概览（API-WCQ1~2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCQ1 | 默认/存量归一 `2`；保存校验整数与范围；只读工作区拒绝；鉴权 | 用户 A，fake 控制器 F（local）；① 查询 `controller(id){ maxConcurrentWorkflows workflowConcurrency { maxConcurrentWorkflows activeWorkflowCount queuedWorkflowCount slotsAvailable queue { workflowInstanceId position } } }`；② 直写 `$unset controllers.maxConcurrentWorkflows` 后再查；③ 依次调 `setControllerMaxConcurrentWorkflows(controllerId, v)`：`0`、`-1`、`101`（整数越界），以及 `1.5`/`'abc'`（GraphQL 变量非法）；每次后读 DB 文档快照；④ 调 `setControllerMaxConcurrentWorkflows(controllerId, 4)`；⑤ 调 `setControllerMaxConcurrentWorkflows(controllerId, 1)` 再 `100`；⑥ 无 token 调 mutation；⑦ 用其他用户 B token 调 mutation（A 的控制器）；⑧ 团队开发者只读 global workspace：用 `createTeamWorkspaceFixture(A.token, username,'developer')` 得 `{globalWorkspaceId}`，带 `x-workspace-id: globalWorkspaceId` 调 `setControllerMaxConcurrentWorkflows(F.controllerId, 3)`；清理 | ① 无 errors，`maxConcurrentWorkflows===2`，`workflowConcurrency.maxConcurrentWorkflows===2`，`activeWorkflowCount===0`，`queuedWorkflowCount===0`，`slotsAvailable===2`，`queue===[]`；② 仍 `2`（读侧归一，不要求写回 DB）；③ 整数越界 `errors[0].message==='maxConcurrentWorkflows must be an integer between 1 and 100'` 且 `controllers` 快照全字段不变（`maxConcurrentWorkflows` 不变）；小数/非数字返回 GraphQL 校验错误（`errors` 非空，无 `data`/无写入），不要求逐字服务文案；④ 无 errors，返回 `maxConcurrentWorkflows===4` 且 DB 文档为 `4`；⑤ 均成功且 DB 依次为 `1`/`100`；⑥ 返回 `Not authenticated` 且无 DB 写入；⑦ 返回 `Controller not found`（或统一不可见错误）且 A 的控制器配置不变；⑧ `errors[0].message==='global workspace is read-only'` 且 DB 不变（只读工作区先于任何写拒绝） |
| API-WCQ2 | 并发概览可见性/权限与空队列/未配置控制器 | 用户 A、B 各自 fake 控制器；A 创建 W1 让其 AI 运行（active=1），B 创建自己的 W2 用同 token/工作区可见性独立；① A 查 `controllers { id maxConcurrentWorkflows }` 与 `controller(id)` 概览；② B 查 `controller(id: A.controllerId)`；③ 无 token 查 `controllers`/`controller`/概览字段；④ A 用带团队工作区 header（非当前默认工作区、控制器不在该工作区可见集）尝试读取 A 控制器 `workflowConcurrency`；断言不泄露 B 的活跃/排队计数（若控制器本身不可见返回 null/不返回）；空队列控制器查询 `queue=[]`、`queuedWorkflowCount=0`、`slotsAvailable=max(0,max-active)`；删除/不存在的控制器 id 返回 `null`（`controller(id)` 可为空不发错误） | ① `controllers` 列表字段无 errors，A 控制器 `maxConcurrentWorkflows` 合法默认/设置值；概览无 errors，`activeWorkflowCount>=1`、`queue` 项含 `workflowInstanceId/workflowInstanceName/queuedAt/position`（若排队）；② 返回 `null` 或不可见统一错误（不泄露存在性/统计）；③ 返回 `Not authenticated`；④ 不泄露跨工作区/租户数据；空队列字段为 `[]`/0，`active+slotsAvailable<=max` 或 `active+claims+slotsAvailable` 关系符合语义（`slotsAvailable` 非负且扣减在途预约）；响应不含 token/提示词/黑板明文 |

### 4.2 槽位获取、FIFO 排队、继承与释放（API-WCQ3~7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCQ3 | 上限 `1`：两工作流先后到达 AI，一执行一 FIFO 排队；概览与节点排位 | 用户 A，fake F；`set max=1`；创建 W1（H→AI执行）、W2（同结构）使用同一控制器/目录；① 依次 `completeHumanNode` W1、W2（或并发 `Promise.all` 触发，以队列顺序可观察为准；串行保证 W1 先进入队列/获槽）→ 等待 W1 AI `RUNNING` 且 W2 AI `QUEUED`；② 查 W1/W2 详情节点、`workflowConcurrency`；③ 查 DB W2 节点/实例队列字段与 `fake.starts`；④ 尝试对 W2 排队节点调用 GraphQL `updateWorkflowNode`/`completeHumanNode`/`rejectNode`/`restartNode`/`failNode` | ① W1 AI `RUNNING`、`sessionId` 非空、`startedAt` 非空、实例 `concurrencySlotHeld=true`；W2 AI `status==='QUEUED'`、`queuedAt` 非空、`sessionId===null`、`startedAt===null`、实例 `queueControllerId===F.controllerId`、`queueSeq` 数字、`queueQueuedAt` 非空、`queueClaimedAt===null`、`queuedAt` 节点非空；② 概览 `activeWorkflowCount=1`、`queuedWorkflowCount=1`、`slotsAvailable=0`、`queue.length=1` 且 `queue[0].workflowInstanceId===W2.id`、`position=1`、`queuedAt` 非空、`workflowInstanceName===W2.name`；W1 节点 `queuePosition===null`、W2 节点 `queuePosition===1`；③ `fake.starts` 对 W2 无新会话（仅 W1 一个）；W2 节点 DB `queueIntent==='START'`、`queueTargetStatus==='RUNNING'`；④ 全部写操作返回可读错误且错误文案符合：`updateWorkflowNode` 逐字 `节点「<name>」排队中，不可修改（仅从未开始过的节点可编辑）`；其它人工操作返回状态机拒绝（`节点「<name>」当前状态为 QUEUED，不允许执行「...」...` 或对应类型/状态拒绝），**不改变** W2 节点状态/队列字段/不创建会话 |
| API-WCQ4 | 同工作流连续受控节点优先继承（含 `AI1→FLAG→AI2` 穿透）且不被排队者插队 | 用户 A，fake F，`max=1`；W1 节点 `H → AI1 → FLAG → AI2`，W2 `H → AI执行`；① 启动 W1 至 AI1 `RUNNING`，启动 W2 使其 AI `QUEUED`（记录 W2 queueSeq）；② 用 W1 AI1 会话 token 调 `completeCurrentNode`（产物）；等待 AI1 `DONE`、FLAG `DONE`、AI2 `RUNNING`；③ 查询 W1/W2 状态、`workflowConcurrency`、`fake.starts` 与 DB 槽位；④ 完成 W1 AI2 至 `DONE`（工作流完成） | ② 无 errors；FLAG 自动透传 `DONE`；W1 AI2 `RUNNING`（**不经过 QUEUED**、不新增队列项）、`sessionId` 非空；W1 `concurrencySlotHeld` 全程保持 true（AI1→AI2 继承未释放）；W2 AI 仍 `QUEUED` 且 `queuePosition===1`、`queueSeq`/`queueQueuedAt` 不变、无会话启动；③ 概览 `activeWorkflowCount=1`、`queuedWorkflowCount=1`、`queue[0].workflowInstanceId===W2.id`；`fake.starts` 中 W2 无启动；④ W1 完成（全部 DONE、`finishedAt` 非空）后释放槽位；W2 自动出队：W2 AI `RUNNING`、实例 `concurrencySlotHeld=true`、节点 `queuedAt===null`、`queuePosition===null`、队列字段 `queueControllerId/queueSeq/queueQueuedAt/queueClaimedAt/queueClaimExpiresAt/queueClaimToken` 清空；概览 `activeWorkflowCount=1`、`queuedWorkflowCount=0`、`queue=[]`；W2 `fake.starts` 出现一条 AI 会话启动 |
| API-WCQ5 | 受控节点完成流转至人类节点释放槽位并按 FIFO 唤醒队首 | 用户 A，fake F，`max=1`；W1 节点 `H1 → AI1 → H2`，W2/W3 均 `H → AI执行`；① 启动 W1 到 AI1 RUNNING，启动 W2、W3 依次进入 `QUEUED`（记录 queueSeq 升序 W2<W3，W2 排位 1、W3 排位 2）；② W1 AI1 `completeCurrentNode` 完成，等待下游 H2 为 `READY` 或 `RUNNING`（人类节点不占槽）；③ 查 W1/W2/W3 与概览 | ② W1 AI1 `DONE`、H2 人类节点 `READY`/`RUNNING`（不受并发限制/不占槽）、W1 `concurrencySlotHeld=false`、`concurrencySlotAcquiredAt=null`；③ 无 errors；W2 已自动出队 `RUNNING` 并 `concurrencySlotHeld=true`；W3 仍 `QUEUED`、`queuePosition` 由 `2` 前移为 `1`、`queueSeq` 不回收但排位按队列计算；概览 `activeWorkflowCount=1`、`queuedWorkflowCount=1`、`queue.length=1` 且 `queue[0].workflowInstanceId===W3.id`、`position=1`；W2 节点排队/预约字段清空；`fake.starts` 中 W2 启动会话、W3 无；无超发（active<=1） |
| API-WCQ6 | 同实例 DAG 并行扇出共享 1 槽/1 排队位，部分失败不提前释放槽位 | 用户 A，fake F，`max=1`；W1 节点 `H → AI1 + AI2`（并行扇出）；W2 `H → AI执行`；① 启动 W1，完成 H 后等待 AI1/AI2 均 `RUNNING`（共享 1 槽）；② 启动 W2 至其 AI `QUEUED`；③ 查询概览/节点、DB 槽位与 queueSeq；④ 用 AI1 会话 token 调 `failCurrentNode`（LLM 主动失败）使其 `FAILED`，而 AI2 仍 `RUNNING`；查概览/W2；⑤ 用 AI2 会话 token 调 `completeCurrentNode` 完成，等待 W2 AI 出队 | ① W1 两 AI 均 `RUNNING`、各自有 sessionId（并发执行）、W1 `concurrencySlotHeld=true`、`activeWorkflowCount=1`（不是 2）；`fake.starts` 两条不同会话；② W2 生效 `QUEUED`、`queueControllerId` 与 `queueSeq` 共享实例 1 个队列项；③ 概览 `activeWorkflowCount=1`、`queuedWorkflowCount=1`（W2）；W1 两节点 `queuePosition=null`；④ AI1 `FAILED`（`failInfo.source==='LLM_REPORTED'` 或工具口径）、W1 槽位仍 true、W2 仍 `QUEUED` 无会话启动（不提前释放）；⑤ AI2 `DONE` 后 W1 无 RUNNING/REWORK 受控节点（AI1 FAILED 不阻塞释放），释放槽位并唤醒 W2：W2 AI `RUNNING`、概览 `activeWorkflowCount=1`、`queuedWorkflowCount=0`、`queue=[]`；W1 槽位 false（或若 W1/AI2 全部 DONE/finished 视后续状态） |
| API-WCQ7 | 返工入队上下文/计数时机、二次打回保留原位覆盖上下文；出队按最新上下文进入 REWORK | 用户 A，fake F，`max=1`；W0 占槽（`H→AI执行` 运行中）；W1 节点 `H1 → AI1 → H2 + H3`（H2、H3 为两个人类下游，均依赖 AI1）① 先让 W1 AI1 运行并 `completeCurrentNode` 至 DONE，使 H2/H3 可操作且 W1 无活跃受控节点故释放槽位（W0 此时占槽）→ 注意 W0 需在 W1 释放后占用；若时序需要先启动 W0 使 W1 无槽时再打回：启动 W0 AI RUNNING，W1 先完成 AI1 释放槽，现有 W2/W0 占满；② 调用 W1 的 `rejectNode(H2, '原因A')`：AI1 应进入 `QUEUED`（`queueIntent==='REWORK'`、`queueTargetStatus==='REWORK'`、`queueReworkReason==='原因A'`、`queueReworkFromNodeId===H2.nodeId`、`reworkCount` 仍 0/原值、`reworkedAt===null`、`sessionId` 旧值保留或清空按既有 reject 口径不新建会话）；③ 再调用 `rejectNode(H3, '原因B')`（同一 AI1 已 `QUEUED(REWORK)`，H3 仍为可操作人类节点/READY）：仅覆盖上下文；④ 查询详情/DB/概览；⑤ 通过完成/删除 W0 释放槽位，等待 W1 AI1 出队为 `REWORK`；⑥ 用 AI1 新/原会话 token 调 `completeCurrentRework` 完成 | ② 无 errors；AI1 `status==='QUEUED'`、`queuedAt` 非空、`queueReworkReason==='原因A'`、`queueReworkFromNodeId===H2.id`、`reworkCount===0`、`reworkedAt===null`、`fake.starts` 无 AI1 新会话；W1 队列项 `queueSeq/queueQueuedAt` 已分配；③ 第二次 reject 无 errors 或按状态机仅更新上下文（若 H3 已不可操作则走 `rejectNode` 允许路径），断言 AI1 仍 `QUEUED`、`queueSeq/queueQueuedAt/queuedAt` **不变**、`queueReworkReason==='原因B'`、`queueReworkFromNodeId===H3.id`、`reworkCount` 仍 0、`reworkedAt===null`、不新增第二队列项/不重复 `nextQueueSeq`；④ 概览该 W1 仍在原队列位置（`position` 不因二次打回变化，若 W1 是队首保持 1）；⑤ 出队后 AI1 `status==='REWORK'`、`reworkCount===1`、`reworkedAt` 非空、`queuedAt===null`、`queueIntent/queueTargetStatus/queueReworkReason/queueReworkFromNodeId` 清空、实例 `concurrencySlotHeld=true`、`queueControllerId/queueSeq/...` 清空；`onNodeRework` hook 实际执行（`fake.resumes` 或新 `acp:start`/会话消息包含 `原因B`，不出现 `原因A` 作为最终返工说明；可为新会话消息断言）；⑥ `completeCurrentRework` 成功后 AI1 `DONE`、W1 释放槽位并唤醒后续，`reworkCount` 不因完成重复增加 |

### 4.3 操作边界、配置热生效、删除/接续与异常（API-WCQ8~13）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCQ8 | `QUEUED` 操作门与 `restart` 目标/agentConfig 保留（QUEUED 无会话不排期） | 用户 A，fake F，`max=1`；W0 占槽；W1 `H → AI1 → H2`（或 `H→AI1`）；W0 启动后，W1 到达 AI1 排队（`QUEUED(REWORK/START)`）；① 对排队 AI1 调：`updateWorkflowNode(instanceId,nodeId,{description:'改'})`、`rejectNode`（人类节点）、`failNode`（GraphQL 人工失败）、`restartNode`（带新 agentConfig）、`completeHumanNode`；② 直写模拟节点为 `QUEUED` + 不存在队列项？不在本用例，改在 API-WCQ12/16；本用例确认 `QUEUED` 节点 `nextRetryAt/retryPhase/retryDeadlineAt` 为 null、`sessionId` 为空、DB 中无新会话文档；③ 对 W1 调 `deleteWorkflowInstance`；④ 若需要一个 `FAILED` 节点体验 restart 排队：另起 W2 `H→AI`，启动后 `failNode`（GraphQL）使 W2 AI `FAILED`（槽位释放）；仍由 W0 占满；调 `restartNode(W2, newAgentConfig)` 使 `QUEUED`；查询返回节点与详情；再释放 W0 等待 W2 出队；⑤ 归档 W2（若 DONE/未删除）验证 `archivedAt` 不影响槽位/队列 | ① `updateWorkflowNode` 逐字 `节点「<name>」排队中，不可修改（仅从未开始过的节点可编辑）`；`failNode` 返回状态机拒绝（当前状态 QUEUED 不允许标记失败）且节点仍 `QUEUED`；`rejectNode`/`completeHumanNode` 对非人类/状态拒绝；节点/队列/会话无变化（DB 快照不变除查询缓存）；② `nextRetryAt/retryPhase/retryDeadlineAt` 全 null、`sessionId` null、`sessions` 无该节点新增、`fake.starts` 无该节点启动；③ 删除排队实例成功返回 true，`deletedAt` 非空、队列字段清空、`workflowInstances` 查询不再返回、后续队列项排位前移（不占槽/不误唤醒）；④ `restartNode` 成功返回节点 `status==='QUEUED'`（若可返回）或至少可观察 `queuedAt`/`queuePosition` 非空（用详情查询校验），DB 节点 `queueIntent==='RESTART'`、`queueTargetStatus` 为 `RUNNING` 或 `REWORK`、`agentConfig.acpServerType` 为入参新值；出队后节点进入目标态、旧会话关闭（若存在）/新会话用新 `agentConfig` 启动，且 `reworkCount` 不因 restart 额外增加；⑤ 归档/取消归档仅改 `archivedAt`，不改变 `concurrencySlotHeld/queue*` 与队列顺序 |
| API-WCQ9 | 上调立即 FIFO 唤醒、下调温和缩容不中断、既有活跃超额自然收敛 | 用户 A，fake F；`set max=1`；W1/W2/W3 依次到达 AI：W1 RUNNING、W2/W3 QUEUED（记录顺序）；① 调 `setControllerMaxConcurrentWorkflows(2)`（调大）：立即观察 W2 出队，W3 仍排队（pos 1）；② 调 `setControllerMaxConcurrentWorkflows(3)`：W3 出队，三实例 RUNNING、概览 `activeWorkflowCount=3`、`queuedWorkflowCount=0`、`slotsAvailable=0`；③ 调 `setControllerMaxConcurrentWorkflows(1)`（调小）：断言 W1/W2/W3 均仍 RUNNING、各自 sessionId 非空、节点状态/会话未被中断（`fake.stops` 无新增、`collection sessions` 仍存在）；新启动 W4 到达 AI 入队（`QUEUED`，即使 active=3>max=1 不驱逐、不唤醒）；④ 逐个完成 W1、W2 的 AI 节点（用各自 token `completeCurrentNode`），等待 W3 仍 RUNNING/W4 仍 QUEUED（active 降到 1 仍不低于 max=1 时不应放行? 实现口径：活跃数低于 max 才放行；active=1 等于 max=1 不放行）；再完成 W3 使 active=0，等待 W4 自动出队 RUNNING；⑤ 将上限调大回 3 观察概览 | ① 无 errors，W2 从 QUEUED→RUNNING、槽位 true，W3 仍 QUEUED；概览 active=2、queued=1、slotsAvailable=0；② W3 出队 RUNNING，active=3、queued=0；③ 调小成功且三实例均未被打断（status/session stable 至少一个观察窗口），W4 `QUEUED`；④ 完成 W1/W2 后 active=1、W3 RUNNING、W4 仍排队（不提前放行），完成 W3 后 active=0 且 `slotsAvailable` 反映容量，W4 自动 RUNNING；⑤ 概览与配置一致，新上限不影响其它控制器 |
| API-WCQ10 | 控制器离线暂停出队与新获取；恢复在线自动唤醒 | 用户 A，fake F，`set max=1`；W1 占槽 RUNNING，W2 AI `QUEUED`；① `setControllerStatus(F.controllerId,'offline')`（模拟控制器离线；可参考 fake.disconnect + 等待，但用直写保证确定性）；② 完成 W1 AI1 使其释放槽位（Active 0）；观察 W2 在至少一个周期（如 1~2s 或等待一个短窗口）仍 `QUEUED`、无新会话启动；③ 尝试启动 W3 到达 AI（离线时）也应排队（不获取槽位）；④ `setControllerStatus(F.controllerId,'online')`，等待周期对账（最多 ~20s，`waitFor`）；⑤ 查 W2/W3 状态与概览 | ② 离线期间 W2 仍 `QUEUED`、队列字段保留（不得判 `FAILED`/清队列）、无新 session/news 启动；③ W3 若离线入队也有 `queueSeq`/queueControllerId 且不激活；④ 在线后无 errors，W2 按 FIFO 出队 RUNNING（active=1/queued=1 W3），概览 `queue[0].workflowInstanceId===W3.id` position=1；⑤ 不依赖额外 Redis/契约事件，仅周期对账+在线补调度触发；控制器离线不改变实例状态为失败 |
| API-WCQ11 | 排队/执行中实例删除与归档的队列清理/顺次前移 | 用户 A，fake F，`set max=1`；W1 占槽 RUNNING，W2/W3 依次 QUEUED（W2 pos1、W3 pos2）；① `archiveWorkflowInstance(W2,true)`；② `deleteWorkflowInstance(W2.id)`；③ 等待队列概览；④ 删除执行中 W1（`deleteWorkflowInstance(W1.id)`）并等待 W3 出队；⑤ 删除/归档后核对 `workflowinstances` 文档字段 | ① 归档 W2 后其仍 `QUEUED`、队列字段/序位不变（仅 `archivedAt` 设置，不影响执行/排队）；② 删除成功 true，W2 `deletedAt` 非空、其节点排队/返工上下文字段与实例队列字段清空、不再计入概览队列；③ W3 排位前移为 `1`，概览 `queuedWorkflowCount=1`、`queue[0].workflowInstanceId===W3.id`；④ 删除执行中 W1 后 `deletedAt` 非空、槽位 false、队列/预约字段清空、旧会话 best-effort 清理或触发删除但不阻塞槽位释放；W3 自动出队 RUNNING、`activeWorkflowCount=1`、`queuedWorkflowCount=0`、`queue=[]`；⑤ W2 后续不出现幽灵队列项（无 `queueSeq` 残留/不占位次）；删除不因排队状态拒绝 |
| API-WCQ12 | 接续换绑：排队实例迁移目标控制器重排/保留意图与返工上下文；执行中实例释放旧槽位 | 用户 A，fake F_A（控制器 A，`max=1`）与 F_B（控制器 B 在线/默认 max=2，各自工作目录 WA/WB）；① 在 A：W0 占槽，W1 AI `QUEUED(REWORK)` 保留 `queueReworkReason/fromNodeId`（可用 API-WCQ7 步骤准备或 `QUEUED(START)` 场景；为控制测试复杂度采用 `START` 队列 + 另一用例返工上下文迁移可选）；② 调 `continueWorkflowInstance(W1.id, {controllerId:F_B.controllerId, workingDirectoryId:WB, createWorkflowWorktree:false, harnessMappings:[{nodeId:AI1, acpServerType:'opencode'}]})`；③ 查旧控制器 A 队列/概览与目标控制器 B 详情/概览；④ 在 A 的 RUNNING 实例 W0 上继续换绑到 B（若 B 容量剩余或排队，按 B max=2 可立即运行/占槽）：记录旧 A 槽位释放、W2 唤醒；⑤ 换绑校验失败（目标控制器不存在/非本用户/无效映射）不回滚旧调度状态 | ② 无 errors；③ W1 在 A 的 `queueControllerId/queueSeq/queueQueuedAt/queueClaimedAt/...` 清空且 A 队列移出 W1（后续项前移）；W1 `controllerId===B`、`queuedAt`（若重挂）/`queueQueuedAt` 时间为新控制器入队时间、节点保留 `queueIntent/queueTargetStatus` 与返工上下文（若 REWORK 场景不重复累计 `reworkCount`）；在 B 按容量可立即出队/运行或获得新 `queueSeq` 入队尾（不能沿用旧控制器 queueSeq），B 概览反映；① 旧 A `workflowConcurrency.queue` 不含 W1；④ A 旧实例 `concurrencySlotHeld=false`、队列/预约字段清理，旧 A 队首被唤醒/目标 B 调度；⑤ 校验失败请求无 errors 或预期错误，DB 中控制器/工作区/队列状态与请求前快照一致（无半迁移） |
| API-WCQ13 | 失败/重试失败/打回上游人类释放槽位（中断自动重试口径由单测锁定） | 用户 A，fake F，`max=1`；① 创建 W1 `H→AI1`、W2 `H→AI1`、W3 `H→AI1`；启动 W1 至 AI1 `RUNNING`、启动 W2 使其 AI1 `QUEUED`（W3 暂不启动）；调 GraphQL `failNode(W1, '人工失败')` 使 W1 AI1 `FAILED`；② 等待 W2 出队 `RUNNING`，再用 W2 AI1 会话 token 调 MCP `failCurrentNode`（LLM 主动失败，会话仍存活）使 W2 AI1 `FAILED`；③ 启动 W3 至 AI1 `RUNNING`（占槽），并另启动 W4 使其 AI1 `QUEUED`；用 W3 AI1 会话 token 调 MCP `rejectCurrentNode`（打回上游 H）使 W3 AI1 `REJECT`、W3 H `REWORK`（无活跃 AI，应释放槽位）；④ 断言 QUEUED 节点无 retry 字段（若 W4 仍排队时读取 DB `nextRetryAt/retryPhase/retryDeadlineAt` 为 null）；中断自动重试排期保持名额/`RETRY_FAILED` 释放由 `interrupt-retry.test.ts`、`engine.test.ts` 单测覆盖，本 spec 不伪造排期字段 | ① `failNode` 返回 AI1 `FAILED`、`failInfo.reason==='人工失败'`、`failInfo.source==='MANUAL'`，W1 槽位释放（`concurrencySlotHeld=false`、队列/预约字段清空，若 W1 为持槽者），W2 按 FIFO 自动出队 `RUNNING`、`activeWorkflowCount=1`、`queuedWorkflowCount=0`；② MCP 返回成功/节点 `FAILED`、`failInfo.source==='LLM_REPORTED'`，W2 槽位释放并唤醒下一队首（W3 若在排队/或后续创建后按 FIFO 运行）；③ W3 AI1 `REJECT`、H `REWORK`、实例无 `RUNNING/REWORK` AI 节点，`concurrencySlotHeld=false`、`concurrencySlotAcquiredAt=null`，W4 自动出队 `RUNNING`；④ W4 节点/实例无中断重试调度字段，未创建额外会话；无残留槽位/队列项 |

### 4.4 预约租约、HOL、派生与系统边界（API-WCQ14~22）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCQ14 | 过期预约周期对账回收；未过期预约不误回收（二次校验） | 用户 A，fake F，`set max=1`；① 准备 W1 排队（`QUEUED`，队列项已存在，无占槽/无活跃实例）；直写模拟崩溃残留预约：`queueClaimedAt=now-130s`、`queueClaimExpiresAt=now-10s`（过期），`queueClaimToken='stale-token'`，`queueSeq` 保留，实例无 `concurrencySlotHeld`；② 等待周期对账（≤20s，默认 10s 间隔），观察 W1 可出队/清理；③ 另建 W2 排队，直写未过期预约 `queueClaimedAt=now`、`queueClaimExpiresAt=now+120s`、token；等待短窗口（>1 个对账周期但未过期，验证不被误回收）；④ 将 W2 预约改为已过期并等待；⑤ 查概览/节点 | ① 无 errors；② 周期对账回收过期预约后 W1 成功出队为 `RUNNING`、`concurrencySlotHeld=true`，预约字段清空（`queueClaimedAt/queueClaimExpiresAt/queueClaimToken=null`，队列字段 `queueControllerId/queueSeq/queueQueuedAt` 清空），概览 active=1、queued=0、slotsAvailable 正确；或若回收仅清预约保留队列项，则随后 drain 出队最终 RUNNING（`waitFor` 同时接受稳定终态：RUNNING 且 claim 清除；不得永久停留 claimed）；③ 未过期预约在等待窗口内仍保留 `queueClaimedAt`/`queueClaimExpiresAt`/token 且 W2 不误被取消/不清队列（允许 snapshot 不变）；④ 改为过期后周期对账回收并按 FIFO 出队 RUNNING；⑤ 不出现重复 reslot/幽灵项，日志有 `queue.claim_recovered`（可间接验证 DB） |
| API-WCQ15 | 队首出队拉起会话失败（HOL）转 `FAILED(SESSION_START_FAILED)` 并继续后续队列；`resumeFailed` 温和超额不阻塞 | 用户 A，fake F，`max=1`；① W1 `H→AI1` 到达 AI 前让另一 W0 暂占槽（或先 W1 排 `QUEUED` 后释放槽），W2 排在其后；在 W1 排队节点中直写清空 `nodes.$[n].agentConfig`（模拟配置缺失/异常，只作为失败注入夹具）；释放 W0 槽位使调度器出队 W1；② 等待 W1/W2 收敛；③ 另建 W3 `H→AI1` 运行（占槽），W4 同样运行中并让其 AI1 失败但会话仍存活：用 W4 AI1 的会话 token 调 MCP `failCurrentNode` 使节点 `FAILED`（会话未关闭/保留）；此时在并发上限 1 下调用 `resumeFailedNode`（MCP，同一 session token）恢复；④ 校验返回时间/节点状态/概览 | ① 无 errors；W1 出队激活失败后节点 `status==='FAILED'`、`failInfo.source==='SESSION_START_FAILED'`、`failInfo.reason` 为可读错误（不泄露凭据/堆栈）、节点队列/返工上下文字段清空、实例队列/预约字段清理、槽位不占（若 W1 无其他活跃受控节点），并继续尝试 W2：W2 自动出队 `RUNNING`（`activeWorkflowCount=1`、`queuedWorkflowCount=0`）；② 不因单个异常任务阻塞后续队列，队列无残留项；③ `resumeFailedNode` 不被并发上限阻塞：MCP 调用在合理超时内立即返回（如 ≤5s；不轮询队列），W4 AI1 `status` 恢复为 `RUNNING`（或 `REWORK` 按返工周期）、`failInfo` 清空、`concurrencySlotHeld=true`；即使 `activeWorkflowCount` 超过 `maxConcurrentWorkflows`（如 2>1）也允许（温和超额），`slotsAvailable===0` 且不驱逐 W3/W4、不中断其会话；后续 W4 完成可自然释放（若剧本允许）；④ 概览/节点与上述一致，W4 不进入 `QUEUED`、无 `queuedAt`、不新增队列项 |
| API-WCQ16 | 控制器隔离：配置/并发/队列互不影响；同控制器严格 FIFO 不越队 | 用户 A 在同一租户下建两 fake 控制器 F1、F2（各工作目录）；① F1 `set max=1`，F2 默认 `2`；在 F1 启动 W1/W2 使 W1 AI `RUNNING`、W2 AI `QUEUED`；在 F2 启动 W3/W4，等待两实例 AI 均 `RUNNING`；② 调大 F1 max=2，等待 W2 出队 `RUNNING`；查 F2 配置/概览/状态；③ 调小 F1 max=1（W1/W2 已 RUNNING 不中断），在 F1 启动 W5 使其 AI `QUEUED`；在 F2 启动 W6，应直接 `RUNNING`（F2 上限 2，使用自身容量）；④ 查询 DB `controllers` 两文档与各自 `workflowConcurrency`，并确认 F1 队列 `queue[0].workflowInstanceId===W5.id`、F2 队列不含 F1 实例 | ① F1 仅 W1 `RUNNING`、W2 `QUEUED`（概览 `activeWorkflowCount=1`,`queuedWorkflowCount=1`,`slotsAvailable=0`）；F2 W3/W4 均 `RUNNING`（概览 `activeWorkflowCount=2`,`queuedWorkflowCount=0`,`slotsAvailable=0`）；② F1 max=2 后 W2 出队 `RUNNING`；F2 `controllers.maxConcurrentWorkflows` 仍 `2`、F2 概览/队列/状态不变；③ 调小 F1 后 W1/W2 仍 `RUNNING` 未中断，W5 `QUEUED`（`queueControllerId===F1.controllerId`）；F2 W6 直接 `RUNNING`（不因 F1 队列/容量受限）；④ F1/F2 各自队列只含本控制器实例、`queueSeq` 独立单调，修改 F1 上限不改 F2 文档；响应/日志不泄露另一控制器会话/数据 |
| API-WCQ17 | 调整上限对已有活跃超额场景温和处理；`slotsAvailable` 在途预约扣减与非负钳制 | 用户 A，fake F；设 `max=1`；W1 RUNNING、W2 QUEUED；① 直接夹具使 W2 成为在途预约：保留 W2 队列项并设置 `queueClaimedAt=now`、`queueClaimExpiresAt=now+120s`、`queueClaimToken='in-flight-test'`（不置 `concurrencySlotHeld`），模拟激活中；查询概览；② 调小/调大上限为 `4`、`1` 并查概览；③ 清理夹具预约并等待恢复；或模拟 `resumeFailed` 温和超额（W1/W2 均 RUNNING，max=1）后查概览 | ① W2 `queueClaimedAt!=null && concurrencySlotHeld=false` 时：`activeWorkflowCount=1`（仅 W1）、`queuedWorkflowCount=0`（W2 不再计等待队列，且 `queue` 列表不含 W2）、`slotsAvailable = max(0, 1-1-1) = 0`，即便 `activeWorkflowCount + slotsAvailable !== max` 也不得为负；② 调上限后概览 `maxConcurrentWorkflows` 立即更新、slotsAvailable 按公式钳制 `>=0`、不驱逐 W1；在途预约不被设置操作误清（除非正常周期回收过期）；③ 超额（active>max）时 `slotsAvailable===0` 而非负值，释放后活跃数自然低于 max 再按 FIFO 补位 |
| API-WCQ18 | 控制器设置热生效与工作流实例列表/筛选/PR Check Run 的 API 投影 | 用户 A，fake F，`max=1`；W1 RUNNING，W2 AI `QUEUED`；① 调 `workflowInstances`（分页连接）与 `homeOverview.workflowInstances` 查询（选择 `nodes { id type status }`、`lastNodeStatus`、`currentNodeNames`）返回 W2；② 调 `workflowInstance(id: W2.id)` 查 `nodes { status queuedAt queuePosition }`；③ 启动带 PR 联动/无需真实 GitHub 的检查项投影？验证 `mapNodeStatusToCheckRun('QUEUED')` 在单元测试覆盖，本 API 用例仅验证 `QUEUED` 节点查询/错误无 GraphQL 非空异常；④ 归档 W2 后查询 `workflowInstances(archived:true)`；⑤ 删除/移入后列表不返回已删 | ① 无 errors，`workflowInstances.items` 中 W2 存在、其节点 `status==='QUEUED'`、`currentNodeNames` 不包含 QUEUED 节点名、`lastNodeStatus` 可为 `QUEUED`（若为最后节点）；`homeOverview.workflowInstances` 同样返回 W2（执行中/活跃数据源，不误判为已完成；`nodes` 选择集含 status）；② 详情节点 `queuedAt` 非空、`queuePosition===1`，W1 节点 `queuePosition===null`；无 GraphQL 非空字段错误；③ 既有 Check Run 回归由 `workflow-check-runs.test.ts` 负责，本响应无 failed/action_required 误投影字段；④ 归档实例仅影响 archived 分组，仍可被查询且队列状态/槽位不变（若归档后仍在队列，概览/队列仍计入，直到删除/完成）；⑤ 已删实例不出现在列表/详情，队列概览不计入 |
| API-WCQ19 | 派生工作流独立计槽与 `concurrencyNotice` 提示（父子不死锁） | 用户 A，fake F，设 `max=1`；① `setupActiveWorkflow` 创建父工作流 Wp 到 AI 运行（父 AI 会话 token `parentToken`）；② 让父 AI 用 `callAdminTool(fake, parentToken, parentAiSessionId, 'instantiateWorkflowFromContent', {controllerId:F.controllerId, workingDirectoryId, name:'child-wf', nodes: childNodes})` 创建子工作流（`childNodes`: `HUMAN → AI` 合法图）；断言工具立即返回（超时短如 5s）且返回 `id`/`name`/`nodes`，并在满额/上限 1 时返回 `concurrencyNotice` 字符串（含「独立排队」「不得同步等待」类语义，且返回无错误）；③ 完成子工作流 H 使其 AI 到达：应因父占槽进入 `QUEUED`（独立计槽，不继承父槽）；④ 查询管理工具 schema/描述 `tools/list`（`callAdminTool` 的 `tools/list` 或直接调用 `getWorkflowToolInputSchema`/`tools/list`）返回 `instantiateWorkflowFromContent` 描述包含独立排队/不得同步等待提示；⑤ 完成父 AI（父工作流 DONE/释放槽位）后等待子 AI 出队 RUNNING；若把父流程保留运行而查询子仍在排队，验证父未阻塞等待子 | ② 调用立即返回非阻塞（无需等待子完成），返回含 `id/name/nodes`；满额/上限 1 同控制器时 `concurrencyNotice` 非空可读文案，不新增同步等待工具；③ 子工作流 H 完成无并发限制，子 AI `QUEUED`、`queueControllerId=F.controllerId`、`queueSeq` 新分配，父 AI 仍 RUNNING 持槽（子不共享父槽，无父子互等死锁）；④ 工具 schema 描述更新（`instantiateWorkflowFromTemplate/FromConfigured/FromContent` 均含提示），无工具名/入参 breaking；⑤ 父释放后子自动出队 RUNNING（`waitFor`），或按队列顺序；不出现子等待父/父等待子死锁、队列不残留 |
| API-WCQ20 | 团队租户系统工作区还原：出队激活会话归属正确（`tenantId != userId` 不错配） | 用户 A；`createTeamWorkspaceFixture(A.token, username, 'admin')` 得 `{tenantId, globalWorkspaceId, workspaceId}`（团队普通工作区）；在团队工作区上下文（请求头 `x-workspace-id: workspaceId`）创建 fake 控制器时带对应 `workspaceIdHeader`/在团队工作区下创建控制器与工作目录（复用既有 `workflow-resource-scope-support` 风格：fake 注册带 `workspaceIdHeader` 或按实现创建团队可见控制器/Key）；`max=1`；① 在该团队工作区创建 W1/W2 并推进一运行一排队；② 释放 W1 槽位让调度器在系统上下文出队激活 W2；③ 查询 W2 节点 `sessionId`/会话文档/实例与控制器字段；④ 以团队工作区普通成员/另一用户 B 查询验证可见性口径（不泄露其它工作区） | ② 无 errors，W2 从 QUEUED 出队为 `RUNNING` 且 `sessionId` 非空、实例 `concurrencySlotHeld=true`、队列/预约字段清空；③ 新建 `sessions` 文档 `tenantId===team.tenantId`、`userId===A.userId`、`workspaceId` 为团队工作区/`resourceWorkspaceId` 与实例归属一致，不出现 `tenantId=userId` 默认错配、未因 ALS 缺失/错误导致 `workspace not found`/`instance not found` 假失败；W2 AI 会话实际由 fake 收到 `acp:start`；④ 跨工作区/成员查询不越权返回实例或概览；GraphQL 无 `Cannot return null`/内部错误 |
| API-WCQ21 | 迁移 051 索引存在且与队列查询键一致；无字段回填要求 | 需 MONGODB_URI；① 通过 `getDb()` 读取 `workflowinstances` 与 `workflowconcurrencystates` `indexes()`，整理 `{name,key,unique,partialFilterExpression}`；② 在同一 DB 插入/已有工作流实例文档快照对比迁移后字段（本 spec 不做迁移执行，仅只读验证启动迁移完成后索引形态；重复执行由迁移单测）；③ 用真实查询路径验证：查 `workflowconcurrencystates` 按 controllerId 唯一；种子两个同控制器等待项按 `queueSeq` 排序读取概览；通过 mongo `explain` 可选断言命中索引（非必须，可按 name 存在断言）；④ 收集索引名/键快照 | ① `workflowinstances` 存在：`workflow_instance_controller_slot` key `{controllerId:1, concurrencySlotHeld:1, deletedAt:1}`（非 unique）；`workflow_instance_controller_queue` key `{queueControllerId:1, queueSeq:1}` partialFilterExpression `{queueSeq:{$type:'number'}}`（非 unique）；`workflow_instance_controller_claim_expiry` key `{queueClaimExpiresAt:1}` partial `{queueClaimExpiresAt:{$type:'date'}}`（非 unique）；`workflowconcurrencystates` 存在 `{controllerId:1}` unique 索引（名称 `workflow_concurrency_state_controller_unique` 或与模型/迁移常量一致）；既有 041/021 等索引不缺失；② 索引存在不依赖字段回填（缺新字段的旧文档仍可查询/创建）；③ 按 `controllerId`/`queueControllerId`/`queueSeq`/`deletedAt` 查询结果正确且概览队列顺序与 `queueSeq` 升序一致；④ 无 `IndexOptionsConflict`/重复键/额外只读侧索引 |
| API-WCQ22 | 既有工作流契约回归与关键错误/幂等/权限闭环（含排位在 mutation 返回可解析） | 用户 A，fake F，`max=1`；① 新建一个失败节点场景：W1 `H→AI` 运行后 `failNode` 使其 `FAILED`（槽位释放）；同时 W0 占槽使 W1 的 `restartNode` 进入排队；调用 `restartNode(W1, {acpServerType:'opencode', modeId:null, modelId:null, initNewWorktree:false})` 选择返回字段 `{ id status queuedAt queuePosition }`；② 验证无 token/用户 B 访问 W1 查询/mutation 返回既有 `Not authenticated`/不可见统一错误；③ 验证 `deleteWorkflowInstance` 重复删除/不归属错误契约不回归；④ 验证 `completeHumanNode` 对普通 READY/RUNNING 人类节点仍正常（并发限制不影响人类）；⑤ 验证归档/重命名/黑板读写既有工作流接口在 QUEUED 场景/新字段下无 GraphQL 字段缺失错误 | ① `restartNode` 返回节点为 `QUEUED` 时 `queuedAt` 非空、`queuePosition` 为有效排位（该实例队列内 1-based；若 W1 为队首为 1），不因单节点 mutation 缺 loader 上下文返回 null/额外 N+1 错误；后续排队节点仍按 FIFO；② 鉴权/不可见错误与既有契约一致且无跨用户数据泄露；③ 既有删除错误/幂等契约回归；④ 人类节点 `completeHumanNode` 不占槽、不受 max=1 限制，上游 AI 被阻塞时人类审批等待不阻塞其他工作流（PRD 验收）；⑤ 所有既有工作流查询/操作无新增非空字段错误，面板/黑板/追加提示词数据完整，无内部字段泄露 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **配置/概览失败**：默认/存量缺失返回非 `2`；整数越界未返回逐字 `maxConcurrentWorkflows must be an integer between 1 and 100` 或非法值写入 DB/改变原配置；只读工作区未返回 `global workspace is read-only` 或先写库；未认证/不可见未拒绝；`controller(id)` 概览字段缺失/非空错误/空队列非 `[]`、`slotsAvailable` 为负或未扣减在途预约、`activeWorkflowCount`/`queuedWorkflowCount` 与 DB/队列列表不一致；查询泄露 token/提示词/黑板/跨工作区实例。
2. **队列/槽位失败**：存在空闲容量且队列为空时受控节点被排队，或超限/离线/存在更早队列项时未进入 `QUEUED` 而创建会话/占用槽位；两个并行受控节点产生 2 个槽或 2 个排队位；同工作流继承（含 FLAG）释放槽位/重新排队/被其他队列插队；整次转移/级联未结束提前释放或结束后不释放/不唤醒；`currentNodeNames` 混入 `QUEUED`；`queueSeq` 不单调/共享/重复，线上队列顺序与 `queueSeq` 不符；`queuePosition` 为非 1-based、实例多节点不同位或出队后残留。
3. **返工/恢复失败**：`rework` 入队提前递增 `reworkCount`/写 `reworkedAt`/触发会话 hook；出队进入 `REWORK` 未读持久化原因/来源或写计数超过一次；`QUEUED(REWORK)` 二次打回新增队列项/改变原排位或入队时间/重复计数/仍用旧原因；`restart` 入队丢失新 `agentConfig`/目标态错误/出队未关闭旧会话或额外累计返工计数；`resumeFailed` 进入队列/阻塞 MCP 回执/驱逐在途实例/未标记温和超额持槽；`QUEUED` 节点出现 `nextRetryAt`/创建会话/触发停滞检测或中断重试。
4. **操作边界失败**：`QUEUED` 节点仍可被编辑/人工完成/打回/立即失败/重启成功写入，或错误文案不符/不拒绝而是静默成功；`updateWorkflowNode` 非 QUEUED 既有「已开始」文案回归失败；删除排队/执行实例未清字段/残留幽灵队列项/后续排位不前移/删除被拒绝；归档改变槽位/队列；人类节点/FLAG 被误限流/占槽。
5. **热生效/离线/异常失败**：调大上限未立即按 FIFO 唤醒应放行数量；调小上限中断/驱逐/清理运行中会话或继续放行超出容量；离线期间出队/误判排队为失败/丢队列；上线后周期内不恢复调度；队首拉起失败未转 `FAILED(SESSION_START_FAILED)` 或阻塞后续队列/不释放槽位/残留预约；预约过期未回收或未过期被误回收（二次校验失效）；占位/入队转移失败产生永久占位/幽灵项（API 可观察字段）/重复计数。
6. **接续/派生/租户边界失败**：排队实例换绑后旧控制器队列残留/重复占位/目标控制器未按规则重排或丢失返工意图/重复计数；执行中实例换绑旧槽位未释放/旧控制器队首未唤醒/校验失败产生半迁移；派生工作流共享父槽/继承父槽导致父子互等或子未排队；满额时未返回可读 `concurrencyNotice`/工具描述未提示同步等待风险；团队租户出队激活会话 `tenantId/workspaceId` 错配/因系统上下文未还原导致 `workspace not found`/实例未找到/越权可见。
7. **持久化/迁移/回归失败**：DB 字段/枚举/默认值/索引与模型/迁移不一致；索引缺失/键名错（尤其 `queueControllerId+queueSeq` 与查询键不一致）/唯一错/partial 错；只读侧新建/删除索引；既有工作流接口/权限/错误文案回归失败；GraphQL 非空字段错误或字段缺失；测试间共享数据污染/清理不净。
8. **测试自身失败**：未用独立用户/唯一后缀导致跨用例污染；夹具/会话/实例/控制器/团队工作区未在 `finally` 清理；依赖用例缺必需环境变量却未显式 skip 并标注；用固定短 `sleep` 代替 `waitFor`；并行执行 `tests/api` 与 `tests/e2e` 造成共享服务假失败；放宽断言、跳过失败用例或修改既有用例冒充通过；直接写目标业务状态替代 API 写操作（白名单外）；调用 MCP 工具误用用户 JWT 替代 `acp:start` 下发的 MCP token 导致假失败；打印/断言敏感信息造成 unsafe fixture。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务；不修改服务进程环境变量；重跑前确认服务启动迁移完成（索引存在）与 fake 端口可达。
- **隔离**：每用例独立 `createFrontUser`、独立控制器/工作目录/工作流实例/唯一名称；承接链路（入队→查询→操作拒绝→释放→出队）在单用例内完成；`finally` 清理创建的业务文档与控制器/目录/Key，fake 断开；清理失败输出可读上下文但不掩盖主断言失败。
- **事实源**：GraphQL（含 MCP 返回）/内部 REST 为被测接口；MongoDB（`workflowinstances`/`controllers`/`sessions`/`workflowconcurrencystates`/`workspaces` 文档与 `indexes()`）为持久化事实源；缺 `MONGODB_URI` 时依赖用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」；缺 `CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`API_URL` 时整套 `assertRequiredEnv` 显式失败并标注（或对应用例 skip 并标注缺失变量），不静默假绿。
- **直写白名单**：仅 §2.1 所列夹具（独立用户开户、团队租户/成员 helper、控制器存量/离线状态模拟、排队/预约异常夹具、队首 `agentConfig` 失败注入、历史缺字段模拟）；**不直写目标接口待验证的正常业务结果**（不直插节点 RUNNING/DONE/QUEUED 替代 API 操作，不直插槽位/队列项冒充队列调度结果，异常预约/失败注入必须在注释中说明并仅在对应场景使用）。
- **确定性**：异步收敛统一使用 `waitFor`（超时 30s~60s，轮询 150~500ms，失败输出用例 ID、目标字段与当前文档/概览值）；周期对账相关等待默认 10s 间隔以 30s 上限 `waitFor`，不以短 sleep 定通过；并发顺序用串行触发保证 FIFO 可预期，或对并发完成用例断言最终上限与队列顺序不变量而不假设完成次序。
- **敏感信息**：不打印/断言完整 token、Authorization 头、请求体、提示词、黑板值、GitHub 凭据；失败输出仅发状态码、错误摘要与非敏感 ID；MCP token 仅局部变量使用不出现在日志/断言消息。
- **执行顺序**：按 `API-WCQ1~22` 顺序便于定位，但每个用例必须可独立单独运行通过；实现阶段先按本 spec 编写用例与 support（可先 RED），修复后全部非 skip 用例通过，并串行执行既有 `tests/api` 工作流/资源进程域/多租户/索引回归（禁止与 E2E 并行）；E2E 回归另起串行。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `contracts/agent-controller.graphql` / `workflow.graphql` 与运行时 schema 追加字段/枚举/错误注释（计划 §3.1、§4.1、C3） | API-WCQ1、2、3、8、18、22 |
| `Controller.maxConcurrentWorkflows` 模型/归一/服务校验/只读工作区/保存热生效（计划 §3.2.1、§3.2.3 controller 行、C3/C7） | API-WCQ1、2、9、16、17 |
| `WorkflowInstance` 槽位/队列/节点 `QUEUED`/恢复意图/返工上下文字段与模型（计划 §3.2.1、§3.2.3 engine 行、C6） | API-WCQ3~8、12、15、21 |
| `WorkflowConcurrencyState` 与迁移 051 索引创建/幂等（计划 §3.2.1、§3.4、§6、C4） | API-WCQ21（重复幂等由迁移单测覆盖） |
| `concurrency-rules` / `WorkflowConcurrencyScheduler` 控制器锁/FIFO/条件占位与回滚/预约租约/启动与周期对账/离线/异常自愈（计划 §3.2.2、§6、C4/C5） | API-WCQ3~6、9、10、13~17、21（启动/二次校验内部细节由调度器/运行时单测覆盖） |
| `WorkflowEngine` `QUEUED` 门控/继承/FLAG 穿透/整次转移释放/返工计数时机/二次打回/restart/`resumeFailed` 温和超额/回滚/锁外 wake（计划 §3.2.3 engine 行、§4.1、C6） | API-WCQ3~9、12~15、17、22（内部时序/钩子/兄弟排空细节由 engine/runtime 单测覆盖） |
| `WorkflowInstanceService` 编辑门/删除清理/wake 与 `continuation` 换绑清理/重排（计划 §3.2.3 instance/continuation 行） | API-WCQ8、11、12、22 |
| `ControllerService` 设置/映射 + GraphQL resolver 字段/概览/mutation/错误（计划 §3.2.3 controller 服务/resolver 行） | API-WCQ1、2、9、16、17、22 |
| `WorkflowNode.queuedAt`/`queuePosition` 投影与请求级 loader/单节点 mutation 上下文（计划 §3.2.3 workflow resolver/loaders 行） | API-WCQ3~5、8、18、22（N+1 批量由 loader 单测覆盖） |
| `Controller.workflowConcurrency` 请求工作区可见性与在途预约扣减口径（计划 §3.2.2 query 模块、§3.3 frontend 消费） | API-WCQ1、2、3、5~7、9、14、16、17、18 |
| `pr-check-run-sync` `QUEUED` 投影、`admin-tools` 派生工作流独立计槽/提示、`orchestrator`/interrupt-retry 零改动回归（计划 §3.2.3 各行） | API-WCQ19（派生）；PR Check Run `QUEUED` 映射由 `workflow-check-runs.test.ts`/单测覆盖；中断/编排回归由 API-WCQ8、13、22 与既有套件覆盖 |
| 领域模型文字小修、契约/实现一致与实现计划文档交付（计划 §3.4、§8、§9） | §1 关联文档与 §5.2 回归/文档核对；领域模型无新增事实，不新增用例 |
| 前端设置区/状态矩阵/详情/画布/索引筛选/PR 展示（计划 §3.3） | 不在本 spec；由 `apps/agent-web` L1 `graphql:check`/`build` + L2 unit/browser 与 E2E 1 条黄金路径覆盖 |
