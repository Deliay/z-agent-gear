---
description: 工作流界面信息降噪（Issue #921）后端 API 集成测试 spec——零后端/契约改动下的契约回归与表征套件：范围、Aspire 环境与测试纪律、Mongo/fake controller 数据准备、API-WFNR1~8 用例清单与断言（详情读模型完整字段且无宿主路径、列表/首页选择集保留 resourceUnreleased、释放/重试状态收敛与失败/旧绑定信息可读、归档不自动释放且已归档根可释放/重试、INHERITED 子流程仅继承不可释放、共享/历史无作用域不误报、鉴权/越权/只读零副作用、GraphQL 字段与 mutation 契约守卫）、失败判定与执行纪律；不引入契约变更
type: Permanent
tags: [workflow, resource-scope, API, 契约回归, 测试Spec]
---

# 工作流界面信息降噪 - API 集成测试 Spec（spec-workflow-ui-noise-reduction-api）

**功能名称**：工作流界面信息降噪（Issue #921）
**关联 PRD**：[[../../product/draft/20261226-workflow-ui-noise-reduction.md]]
**关联实现计划**：[[20261226-feat-workflow-ui-noise-reduction.md]]
**关联技术提案**：[[../proposals/20261226-feat-workflow-ui-noise-reduction.md]]
**关联 Issue**：[Deliay/z-agent-gear#921](https://github.com/Deliay/z-agent-gear/issues/921)
**Spec 版本**：v1.0
**创建日期**：2026-12-26
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261226-workflow-ui-noise-reduction`
**主 PR**：[Deliay/z-agent-gear#925](https://github.com/Deliay/z-agent-gear/pull/925)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md`、`docs/knowledges/domain/E0-资源进程域/00-上下文概览.md` 与 `contracts/workflow.graphql`、`contracts/resource-scope.graphql`、`contracts/home.graphql`。

> 本 spec 是 [[20261226-feat-workflow-ui-noise-reduction.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workflow-ui-noise-reduction.test.ts` 落地 `API-WFNR1~8`，夹具与 helper 复用 `tests/api/src/agent-api/workflow-resource-scope-support.ts`（不新增第二套协议 mock）。
> **本需求零契约变更、零后端生产代码变更**：本 spec 是**契约回归/表征测试**，用于锁定 `agent-web` 新呈现（详情页「实例资源」抽屉、顶栏入口、归档确认与列表隐藏角标）所依赖的既有 `agent-api` GraphQL 字段、读模型派生与释放/重试/归档语义不被破坏；在当前后端基线上预期直接通过，不要求先出现 RED。若出现 RED，应先核对夹具/环境/服务，确认真实契约或业务语义漂移则停止实现并回退上游方案评审（不得反向修改后端生产行为冒充通过）。
> 契约口径以提案 §3（API 契约设计）/§4（数据模型）与 PRD §3.2 验收标准为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用 `tests/api/src/agent-api/workflow-resource-scope-support.ts` 的 `createUser` / `registerFakeController` / `createWorkspace` / `setupActiveWorkflow` / `queryWorkflowInstance` / `listWorkflowInstances` / `homeWorkflowInstances` / `archiveWorkflowInstance` / `releaseResourceScope` / `retryReleaseResourceScope` / MCP relay / `gql` / `gqlError` / `waitFor` / `readScopeDoc` / `readWorkflowDoc` / `setScopeFields` / `seedStaleBinding` / `seedLegacyWorkflow` 等真实 Link/HTTP/Socket.IO/Mongo/Redis 底座。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| 工作流详情读模型（抽屉与顶栏依赖）：`resourceScope` 全字段、`resourceScopeRelation`、`isolationMode`、`resourceUnreleased`；`ResourceScope.status` / `degradeReason` / `releaseError` / `activeSessionCount` / `children` / `gateways` / `staleBindings` / `canRelease` / `canRetryRelease` / `runtime` / `releasedAt`；无宿主路径字段 | GraphQL `workflowInstance(id)`（选择集对齐 `SCOPE_FIELDS` + `WORKFLOW_FIELDS`）；MongoDB `workflowinstances` / `resourcescopes` | API-WFNR1 |
| 列表/首页轻量读模型选择集兼容：`workflowInstances` 分页与 `homeOverview.workflowInstances` 仍返回 `resourceUnreleased` / `resourceScopeRelation` / `isolationMode`，不要求装配完整 `resourceScope`，分页/排序/不可用摘要不回归 | GraphQL `workflowInstances(first, after)`、`homeOverview { workflowInstances }`；MongoDB 直读比对 | API-WFNR2 |
| 释放/重试 mutation 语义与状态收敛（抽屉内操作按钮依赖）：`releaseResourceScope('WORKFLOW', id)`、`retryReleaseResourceScope('WORKFLOW', id)` 返回最新 `ResourceScope`；成功/失败/重试/旧绑定重试的状态字段与 `resourceUnreleased` / `canRelease` / `canRetryRelease` 派生 | GraphQL 两个 mutation；MongoDB `resourcescopes`；fake controller `scope:release` 事件与回执 | API-WFNR3 |
| 归档不自动释放与已归档根实例仍可查看/释放/重试（归档确认提醒与已归档抽屉依赖） | GraphQL `archiveWorkflowInstance(id, archived:true)` → `workflowInstance` 详情 / `releaseResourceScope` / `retryReleaseResourceScope`；MongoDB `workflowinstances.archivedAt` / `resourcescopes` | API-WFNR4 |
| 继承子流程（`INHERITED`）读模型与权限：共享根 `scopeId`、`resourceUnreleased=false`、详情 `resourceScope` 指向根、无独立 scope 文档、子流程调用释放/重试被拒绝 | GraphQL `workflowInstance(childId)`、`releaseResourceScope` / `retryReleaseResourceScope`；MCP `agent-workflow-admin-tools.instantiateWorkflowFromContent`（父会话内派生）；MongoDB `resourcescopes` 计数 | API-WFNR5 |
| 普通共享模式 / 历史无作用域数据：`resourceScope=null`、`resourceScopeRelation=null`、`isolationMode=SHARED`/null、`resourceUnreleased=false`、无降级误报、无 scope 文档、释放返回非根/不存在错误且零副作用 | GraphQL `instantiateWorkflow(isolationMode:'SHARED')` 或其他方式创建共享根后查询；`seedLegacyWorkflow` 历史直写夹具；`releaseResourceScope` | API-WFNR6 |
| 鉴权、多租户/越权与只读工作区零副作用：未登录拒绝、用户 B 不可见/不可释放他人实例、只读全局工作区写操作被既有错误拒绝且无 scope/命令副作用 | GraphQL 无 token/用户 B/只读工作区场景；MongoDB/Redis 前后对比；fake controller 无新 `scope:release` / `acp:*` 事件 | API-WFNR7 |
| GraphQL 契约守卫：既有 `WorkflowInstance` / `ResourceScope` / `HomeOverview` 字段与 `releaseResourceScope` / `retryReleaseResourceScope` 仍在；无删除/改名/新增宿主路径字段；只读查询重复执行无数据库副作用 | GraphQL introspection + 前端实际 operation 选择集字段查询 + 连续只读查询前后 Mongo 文档对比 | API-WFNR8 |

### 1.2 不在本 spec 范围

- **前端 UI/交互/布局/文案/溢出**：详情页顶部资源区移除、抽屉顶部资源区块与 `drawer` 变体、资源明细折叠/展开、顶栏入口点击、画布顶部实例资源行移除、侧边栏/列表角标移除、归档二次确认弹窗、窄视口/键盘可访问性——由 `apps/agent-web` 的 L2 unit/browser 测试覆盖（实现计划 §3.3.2 / §5）。
- **后端业务实现与单测**：`ResourceScope` 状态机、平台侧递归收尾、控制器能力归一化、`scope:*` 协议、读模型批量装配/DataLoader、会话/PTY/Gateway 绑定、接续换绑与对账等生产逻辑与单测——已由既有 `servers/agent-api/src/services/resource-scope/*.test.ts`、`controller-api`、`agent-gear` 单测与 `tests/api/src/agent-api/workflow-resource-scope.test.ts`（API-WFRS1~70）覆盖；本 spec 只做前端呈现所依赖的既有契约/语义回归，不重复枚举完整权限/协议矩阵。
- **慢用例与真实控制器/宿主环境**：`scope:release` 60s 超时、初始化 30s 超时、真实 cgroup/Docker、真实 agent 会话、云容器/K8s、真实 GitHub/LLM——不纳入本 spec；释放/重试失败由 fake controller `flags.failRelease` 即时回执覆盖，不依赖墙钟等待。
- **前端浏览器/E2E 旅程**：由 L2 browser（`ResourceScopePanel.browser.test.tsx`、`WorkflowGraphView.browser.test.tsx`、`WorkflowsIndexPage.browser.test.tsx`）与既有 E2E 回归覆盖；本 spec 不通过浏览器点击验证 UI。
- **`admin-api` / `cloud-controller` / `admin-web` / `packages/agent-controller`**：本期零改动，不纳入本 spec；既有回归套件运行确认无回归。
- **数据迁移/索引/配置变更**：无新增/修改集合、字段、索引、迁移、环境变量、Secret；不测试迁移。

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
pnpm --dir tests/api test -- run src/agent-api/workflow-ui-noise-reduction.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- **服务配置**：沿用默认 Aspire 配置即可；无需新增测试开关或修改 `agent-api`/`controller-api`/`cloud-controller` 启动参数。
- **测试隔离**：每个用例使用独立用户（`createUser()`）、独立 fake controller（`registerFakeController`，tag 唯一）、独立工作区（`createWorkspace`）与独立工作流实例/工作组；不跨用例共享可变状态；`afterEach` 断开本用例 fake controller 并清理本用例创建的 Redis/临时 scope 状态（按本用例实例/作用域 id）；禁止 `db.dropDatabase()`、`syncIndexes` 或删除非本用例数据。
- **清理顺序**：先断开 fake controller/清理本用例 Redis 结果键 → 如仍活跃则尽量通过 `releaseResourceScope`/`deleteWorkflowInstance` 清理本用例实例与 scope（失败忽略并保留可读上下文）→ 不触碰其它用户/用例文档。清理失败不掩盖主断言失败。
- **重跑**：每个用例可独立单独运行通过；重跑前确认共享服务/Mongo/Redis 可用，不要求重启 Aspire（与既有 `workflow-resource-scope.test.ts` 一致）。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | `agent-api` GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `CONTROLLER_API_URL` | 必需 | `controller-api` Socket.IO 基础地址（不带 `/graphql`；fake controller 注册与 `scope:*` 命令中继） |
| `INTERNAL_API_TOKEN` | 必需 | `createUser()` / `createFrontUser()` 开户；缺失时整套显式失败（`assertRequiredEnv()` 口径） |
| `MONGODB_URI` | **核心用例必需** | 直读 `workflowinstances` / `resourcescopes`（以及只读场景的 `sessions` / `gateways`）做事实断言；缺失时依赖用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 可选/部分用例必需 | 若需观察 `scope:status` 或清理结果键；核心断言以 GraphQL + Mongo + fake controller 事件为准；缺失时相关可选监听显式 skip 并标注 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` / `CLOUD_*` | 不需要 | 本 spec 不涉及供应商凭据、Webhook、云电脑 harness、云容器或模型配置 |
| 新增环境变量 | **无** | 本需求不新增 env；复用 `workflow-resource-scope-support` 既有变量与 helper |

### 2.3 helpers（复用 `tests/api/src/agent-api/workflow-resource-scope-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `assertRequiredEnv()` / `connectMongoIfNeeded()` / `closeMongo()` / `closeRedis()` | 环境校验与连接生命周期（`beforeAll` 连接、`afterAll` 关闭） | 全部 |
| `createUser()`（`createFrontUser`） | 开户创建独立用户 A / B（独立 token） | F1、API-WFNR7 |
| `registerFakeController(token, tag, opts)` | 创建并注册 fake controller（默认 `supported/cgroupV2/dockerProxy` 为 true，`type` 可 local/cloud，`outcome` 通过 `flags` 可变）；记录 `scopeEvents` / `scopeReleaseEvents` / `scopeInitEvents` / `events` / `starts` / `mcpCalls`；提供 `disconnect()` / `stop()` / `reconnect()` / `sessionToken(sessionId)`；`opts.failRelease` 控制 `scope:release:result` 失败回执（`flags.failRelease` 可在用例内切换） | 全部；失败/重试 API-WFNR3 |
| `createWorkspace(token, controllerId, opts?)` | 创建工作目录夹具，返回 `workspaceId` | F3 全部实例 |
| `setupActiveWorkflow(token, fake, workspaceId, opts?)` | 实例化根工作流（可显式 `isolationMode: 'SUB_WORKER' | 'SHARED' | null`，支持 `nodes`、`name`、`humanInput`），完成 HUMAN 节点并推进 AI 节点，等待会话 `idling` 与 scope `ACTIVE`；返回 `instance/instanceId/humanNodeId/aiNodeId/aiSessionId/aiSessionToken/scopeId/scope` | F2 根 ACTIVE / F5 共享模式 / F6 继承派生前置；API-WFNR1~5 |
| `instantiateWorkflow` / `queryWorkflowInstance` / `listWorkflowInstances` / `homeWorkflowInstances` / `archiveWorkflowInstance` / `releaseResourceScope` / `retryReleaseResourceScope` | 既有 GraphQL 操作封装；详情查询使用 `WORKFLOW_INSTANCE_QUERY`（含 `resourceScope { ${SCOPE_FIELDS} }`、`resourceScopeRelation`、`isolationMode`、`resourceUnreleased`）；列表/首页精确轻量选择集（如 API-WFNR2 所需 `WORKFLOW_INSTANCE_LIST_FIELDS`/`HOME_WORKFLOW_INSTANCE_FIELDS`）在金标用例内直接用 `gql()` 发起，不局限于 support 的精简 `listWorkflowInstances`/`homeWorkflowInstances`；归档/释放/重试即前端实际消费的 mutation | API-WFNR1~7 |
| `mcpCall` / `callWorkflowTool` / `callAdminTool` | 经平台 MCP relay 在 AI 节点会话内调 `agent-workflow-admin-tools.instantiateWorkflowFromContent` 派生继承子流程（复用 API-WFRS4 既有写法） | F6、API-WFNR5 |
| `readScopeDoc(id)` / `readWorkflowDoc(id)` / `seedStaleBinding(scopeId, binding)` / `setScopeFields(id, patch)` / `seedLegacyWorkflow(overrides)` | MongoDB 事实源直读与白名单直写夹具（仅用于模拟失败旧绑定、降级/失败原因、历史无作用域行等无法由正常链路稳定构造的变体；在断言中注明「直写模拟同一字段语义」）；`seedStaleBinding` 必填合法 ObjectId 的 `controllerId`（`generation` 缺省 0；`controllerName` 不落库）；`seedLegacyWorkflow` 直写历史行须显式传 `userId`/`tenantId`/`controllerId`/`workspaceId`/`resourceWorkspaceId`（用户个人全局工作区，取自 `personalGlobalWorkspaceId(getDb(), userId)`）以通过租户工作区作用域过滤 | API-WFNR1/3/5/6/8 |
| `gql` / `gqlError` / `waitFor` | GraphQL 断言（`errors` 为空取 `data`；预期错误读 `message`/`extensions.code`）；异步收敛统一条件等待（150~500ms 轮询、超时 15s~30s），不用固定 sleep 代替条件等待 | 全部 |
| `getDb()` / `oid()` / `getRedis()` | 直读集合文档、构造 ObjectId、Redis 读取/清理（如使用） | 全部直读/清理 |

> 通用约定：GraphQL 响应为接口事实，MongoDB/Redis/fake controller 事件为侧面事实源；GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message`（及 `extensions.code`，若存在）并断言零副作用；不打印完整 token/请求体/敏感内容。所有直写业务状态仅限本节白名单（失败旧绑定、scope 字段、历史行、只读场景），不得替代待测 mutation 的写入结果。所有异步收敛使用 `waitFor`，超时即失败。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 / 备注 |
|---|---|---|---|
| F1 | 用户 A / 用户 B（只读场景另按既有 `workspace-fixtures.ts` 建团队/全局只读工作区夹具） | `createUser()` ×2；只读全局工作区按既有 API-WFRS68 / `workspace-fixtures.ts` 口径构造 | 全部；越权/只读 API-WFNR7 |
| F2 | fake controller 支持进程域能力 | `registerFakeController(token, tag)`（默认能力 true；可按需 `type:'cloud'` 或 local，显式 `isolationMode:'SUB_WORKER'` 以稳定创建 scope）；记录 `scopeEvents`/`scopeReleaseEvents` | 全部；失败分支 API-WFNR3 用 `failRelease:true` |
| F3 | 项目工作区 | `createWorkspace(token, fake.controllerId)`（`/home/fake/...`） | 全部工作流用例 |
| F4 | ACTIVE 根工作流（`OWNED` + `SUB_WORKER`） | `setupActiveWorkflow(token, fake, workspaceId)`（默认 `isolationMode:'SUB_WORKER'`、HUMAN→AI 模板、等待 AI 会话 `idling` 与 scope `ACTIVE`）；返回 `instanceId/aiSessionId/aiSessionToken/scopeId` | API-WFNR1/2/3/4/5/8 |
| F5 | 共享模式 / 历史无作用域实例 | ① `setupActiveWorkflow(..., { isolationMode:'SHARED' })`（或 `instantiateWorkflow` 显式 SHARED 后完成 HUMAN 推进 AI 节点，确认无 scope 文档）；② `seedLegacyWorkflow(overrides)` 直写无 `resourceScopeId/resourceScopeRelation/isolationMode` 的历史行（须按 API-WFNR6 显式传用户个人信息全局工作区 `resourceWorkspaceId`） | API-WFNR6；历史行仅直写夹具，不替代公开写入口 |
| F6 | 继承子流程（`INHERITED`） | F2/F4 根工作流的 AI 节点会话内调用 `agent-workflow-admin-tools.instantiateWorkflowFromContent`（`callWorkflowTool` / `callAdminTool`，复用 API-WFRS4 写法）；同控制器派生成功返回子实例 id（等待子实例落库/可查询） | API-WFNR5；断言 `resourcescopes` 仅根 1 条 |
| F7 | 失败/降级/旧控制器残留变体 | ① `fake.flags.failRelease = true`（`failReleaseError = 'SCOPE_RELEASE_FAILED'`）触发 `scope:release` 失败回执；② 成功后再置 `fake.flags.failRelease = false` 重试；③ 失败旧绑定/已清理历史用 `seedStaleBinding(scopeId, { controllerId: <合法 ObjectId（既有或另建 fake.controllerId）>, status:'RELEASE_FAILED'|'RELEASED', error?, recordedAt? })` 白名单直写（helper 必填 `controllerId`，`generation` 缺省 0；`controllerName` 不落库，由读侧按 `controllerId` join `controllers` 动态解析）；④ 降级/失败原因字段用 `setScopeFields(scopeId, { status:'DEGRADED', degradeReason:'...' })` 或真实 `failRelease` 产生 | API-WFNR3（失败→重试、旧绑定字段）；直写仅模拟无法用单条正常链路稳定构造的字段/旧绑定 |
| F8 | 归档根实例与已归档失败重试 | F4 根实例调 `archiveWorkflowInstance(token, instanceId, true)`（或构造已归档 + `RELEASE_FAILED` 变体用于重试：`failRelease` 释放失败后再归档，或先归档再失败释放后重试） | API-WFNR4 |
| F9 | 只读/越权夹具 | F1 用户 B token 访问 A 的实例；全局只读工作区（`type=global` + 只读角色）按既有 API-WFRS68 夹具构造（若复用现有 helper 不可用时按 `workspace-fixtures.ts` 白名单构造并标注） | API-WFNR7；无副作用断言记录前后文档/事件 |

> **直写白名单**：仅允许 `seedStaleBinding`、`setScopeFields`、`seedLegacyWorkflow` 及只读工作区/团队夹具所需的测试数据写入；不直写改变被测 mutation 的最终结果（例如不直写 `RELEASED` 冒充释放成功）；不删除非本用例数据；所有直写均在测试注释说明模拟的同一字段语义。每个用例独立用户/控制器/实例，禁止顺序依赖。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**既有 GraphQL 契约零变更——`WorkflowInstance.resourceScope/resourceScopeRelation/isolationMode/resourceUnreleased`、`ResourceScope` 既有字段与 `releaseResourceScope`/`retryReleaseResourceScope` 均存在且语义不变；无宿主路径字段（`cgroupPath/tmpPath/proxySocket` 等）暴露；`resourceUnreleased` 仅由服务端派生，`RELEASED` 为 false，`OWNED` 根异常为 true、`INHERITED` 子流程与共享/历史恒 false；归档不自动释放且归档实例仍可释放/重试；释放/重试返回最新 `ResourceScope` 且状态收敛；仅根所有者可释放/重试（子流程/共享/越权/只读拒绝且零副作用）；列表/首页选择集继续返回 `resourceUnreleased` 且不要求装配完整 scope；只读查询无数据库副作用；后端生产代码零改动**。

### 4.1 详情/列表读模型与契约守卫（API-WFNR1~2、8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFNR1 | ACTIVE 根实例详情读模型完整字段与无宿主路径（需 MONGODB_URI） | F1~F4：用户 A 创建支持能力的 fake controller + 工作区 + `setupActiveWorkflow`（默认 `SUB_WORKER`）得到 ACTIVE 根 scope；调 `queryWorkflowInstance(token, instanceId)`（`SCOPE_FIELDS` + `WORKFLOW_FIELDS`）；同时 `readWorkflowDoc(instanceId)` 与 `readScopeDoc(scopeId)` 直读事实源 | ① 无 `errors`；`workflowInstance` 非空；② `resourceScopeRelation === 'OWNED'`、`isolationMode === 'SUB_WORKER'`、`resourceUnreleased === true`；③ `resourceScope` 非空且字段与 DB 一致：`id === scopeId`、`rootKind === 'WORKFLOW'`、`rootId === instanceId`、`status === 'ACTIVE'`、`controllerId === fake.controllerId`、`isolationMode === 'SUB_WORKER'`、`activeSessionCount >= 1`、`children`/`gateways` 数组（为空时 `[]`）、`canRelease === true`、`canRetryRelease === false`、`runtime` 为 `{cgroupV2:true,dockerProxy:true}`（能力支持路径）、`degradeReason`/`releaseError` 为 null、`staleBindings` 为数组；④ `gateways` 若存在包含 `id/controllerId/name/port/status/createdAt/endpoint/resourceScopeId`（endpoint 来自服务端）；⑤ 响应字段集合与选择集一致，不包含宿主路径（`cgroupPath`/`tmpPath`/`proxySocket`）；对 `ResourceScope { cgroupPath }` 的探测查询返回 GraphQL `Cannot query field` 校验错误（无 `data` 泄露）；⑥ DB `resourcescopes` 该根仅有 1 条且 `status='ACTIVE'`，`workflowinstances.resourceScopeId === scopeId` |
| API-WFNR2 | 列表/首页轻量选择集保留 `resourceUnreleased` 且不装配完整 scope（需 MONGODB_URI） | 承接 API-WFNR1 的 F4 根实例；另用 F5/F7 构造共享/降级/释放后对照实例（或同用户另一实例）；**直接使用 `gql()` 查询**与 `apps/agent-web/src/graphql/workflow.ts`（`WORKFLOW_INSTANCE_LIST_FIELDS`）及 `home.ts`（`HOME_WORKFLOW_INSTANCE_FIELDS`）一致的完整轻量选择集：分页列表 `workflowInstances` 选 `id configuredWorkflowId controllerId workingDirectoryId resourceWorkspaceId name currentNodeNames lastNodeName lastNodeStatus archived unavailableReason resourceScopeRelation isolationMode resourceUnreleased workingDirectory{id name} controller{id name} nodes{id name type status} createdAt updatedAt`（含非废弃字段 `workingDirectoryId` 等，不以 support 的精简 `listWorkflowInstances`/`homeWorkflowInstances` 代替），首页 `homeOverview { workflowInstances { 同字段 } }`；均**不含** `resourceScope` 子选择；连续查询两次 | ① 均无 `errors`；② 分页 `workflowInstances.items` 与 `homeOverview.workflowInstances` 均包含 F4 实例，`resourceUnreleased === true`、`resourceScopeRelation === 'OWNED'`、`isolationMode === 'SUB_WORKER'`，且 `controllerId`/`workingDirectoryId`/`resourceWorkspaceId`/`configuredWorkflowId`/`nodes` 等完整轻量字段与 DB/既有契约一致；③ 返回项不含 `resourceScope` 键（选择集未请求时不装配完整详情）；④ 对照的已释放根 `resourceUnreleased === false`、共享根 `resourceScopeRelation === null` 且 `isolationMode === 'SHARED'`/null；⑤ 分页 `hasNextPage/nextCursor/items` 形状与既有契约一致，两次查询数据一致；⑥ DB `workflowinstances` 关键字段未被只读查询改写（`updatedAt` 等未变） |
| API-WFNR8 | GraphQL 契约守卫与只读重复查询无副作用（无需 MONGODB_URI 的核心守卫；副作用子断言需 MONGODB_URI） | ① 通过 introspection 查询 `__type(name:"ResourceScope")`、`__type(name:"WorkflowInstance")`、`__type(name:"Mutation")`、`__type(name:"ResourceScopeStatus")` 的字段/枚举；② 执行与 `apps/agent-web/src/graphql/workflow.ts` 一致的详情查询（含 `SCOPE_FIELDS`）、列表查询与释放/重试 mutation 文档定义校验（mutation 用合法不存在的 rootId 仅验证 schema 字段可用）；③（需 MONGODB_URI）用 F4 实例连续执行 3 次详情查询与 2 次列表/首页查询，前后直读 `workflowinstances`/`resourcescopes` 文档快照 | ① `ResourceScope` 字段包含且仅包含既有集合（`id rootKind rootId rootName controllerId isolationMode status degradeReason releaseError activeSessionCount children gateways staleBindings canRelease canRetryRelease resourceUnreleased runtime releasedAt createdAt updatedAt`，不包含 `cgroupPath`/`tmpPath`/`proxySocket`/`releaseReason` 等内部字段）；`WorkflowInstance` 包含 `resourceScope/resourceScopeRelation/isolationMode/resourceUnreleased`；`Mutation` 包含 `releaseResourceScope` 与 `retryReleaseResourceScope`；`ResourceScopeStatus` 枚举值严格为既有 7 态 `{NONE, PROVISIONING, ACTIVE, DEGRADED, RELEASING, RELEASED, RELEASE_FAILED}`；② 详情/列表/首页查询无 `errors`，无 `Cannot query field` 类型错误；释放/重试 schema 校验可执行（不存在 rootId 返回业务错误而非 schema 错误）；③ 只读查询前后 DB 文档关键字段与 `updatedAt` 完全不变、文档数量不增长、无 `scope:release` 命令事件；④ 若出现字段/枚举新增、改名、删除或宿主字段暴露，判定为未授权契约变更（阻塞发布并回退上游方案评审） |

### 4.2 释放/重试、归档与继承/共享边界（API-WFNR3~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFNR3 | 抽屉内释放/重试依赖的状态收敛与失败/旧绑定字段可读（需 MONGODB_URI） | ① 成功路径：F4 ACTIVE 根实例，用户 A 调 `releaseResourceScope(token, 'WORKFLOW', instanceId)`；随后 `queryWorkflowInstance` 与 `readScopeDoc(scopeId)`；② 失败→重试路径：另建 F4 实例并设 `fake.flags.failRelease = true`（`failReleaseError = 'SCOPE_RELEASE_FAILED'`），调 `releaseResourceScope`，`waitFor` 详情/DB 收敛；再置 `fake.flags.failRelease = false` 并调 `retryReleaseResourceScope(token, 'WORKFLOW', instanceId)`；③ 旧控制器残留/已清理历史字段：对成功路径造 `staleBindings` 用 `seedStaleBinding(scopeId, { controllerId: <合法 ObjectId（既有或另建 fake.controllerId）>, status:'RELEASE_FAILED', error:'offline', recordedAt:'...' })`（helper 必填 `controllerId` 且须为 ObjectId 可解析值；`generation` 缺省 0；`controllerName` 不落库，由读侧按 `controllerId` 批量 join `controllers` 集合动态解析，存在控制器显示其名称、缺失为 null），查询详情；若有已清理项则另 seed `RELEASED` 项 | ① 成功路径：mutation 返回 `ResourceScope`（无 `errors`），最终 `status === 'RELEASED'`、`canRelease === false`、`canRetryRelease === false`、`resourceUnreleased === false`、`releaseError === null`、`releasedAt` 非空；详情 `resourceUnreleased === false`、`resourceScope.status === 'RELEASED'`；fake `scopeReleaseEvents` 记录到 1 次 `scope:release`（payload 含 `scopeId`/`requestId`/`controllerId`）；DB `releaseReason`（若直接可读）为 `MANUAL`；② 失败路径：首次释放后 `status === 'RELEASE_FAILED'`、`releaseError` 非空含/对应失败原因、`releaseAttempts >= 1`、`canRelease === false`、`canRetryRelease === true`、`resourceUnreleased === true`；重试后（fake 收到第 2 次 `scope:release`）收敛 `RELEASED`、`releaseError === null`、`canRetryRelease === false`、`resourceUnreleased === false`，mutation 不抛 GraphQL 顶层错误；③ `staleBindings` 按 `recordedAt` 顺序返回，`RELEASE_FAILED` 项含 `controllerName`（由 `controllerId` join `controllers` 动态解析，控制器存在则名称、缺失为 null）与 `error`，`RELEASED` 项 `error` 为 null；`canRetryRelease` 与 `resourceUnreleased` 派生字段与契约公式一致；④ 已 `RELEASED` 根重复调用 `releaseResourceScope` 幂等返回当前 `RELEASED` 状态（无新 `scope:release` 有效清理、无 GraphQL 异常）；对已 `RELEASED` 根调用 `retryReleaseResourceScope` 按既有契约返回业务错误 `INVALID_STATE`（`extensions.code === 'INVALID_STATE'`，与 `API-WFRS69` 一致），同样无新 `scope:release` 命令、无状态变更、零副作用 |
| API-WFNR4 | 归档不自动释放 + 已归档根实例仍可查看与释放/重试（需 MONGODB_URI） | ① F4 ACTIVE 根实例，用户 A 调 `archiveWorkflowInstance(token, instanceId, true)`；随后 `queryWorkflowInstance`、`readWorkflowDoc`/`readScopeDoc`，检查 fake `scopeReleaseEvents` 无新增；② 调 `releaseResourceScope(token, 'WORKFLOW', instanceId)` 释放已归档实例；③ 另建 F4 实例设 `fake.flags.failRelease = true`，调 `releaseResourceScope` 使其 `RELEASE_FAILED`，再调 `archiveWorkflowInstance(token, id, true)` 归档；查询详情后置 `fake.flags.failRelease = false` 调 `retryReleaseResourceScope(token, 'WORKFLOW', id)` | ① 归档成功（返回 `true` 无 `errors`），DB `archivedAt` 非空（`archived` 在详情中为 `true`）；scope 保持 `ACTIVE`（不被自动释放）；`resourceUnreleased === true`；fake 未收到 `scope:release`；② 已归档根释放成功最终 `RELEASED`、`resourceUnreleased === false`、`releasedAt` 非空；详情仍可查询且 `archived === true`（归档状态保持）；③ 归档后的 `RELEASE_FAILED` 实例详情仍返回 `releaseError` 非空、`canRetryRelease === true`、`resourceUnreleased === true`；重试后收敛 `RELEASED`、`resourceUnreleased === false`、`archived === true` 保持；④ 全过程无 GraphQL 错误（除预期业务分支外无 `errors`），DB 事实与 GraphQL 一致 |
| API-WFNR5 | 继承子流程仅继承不可独立释放且 `resourceUnreleased=false`（需 MONGODB_URI） | F1~F4：根工作流 ACTIVE 且 AI 会话 `idling`（返回 `aiSessionId`/`aiSessionToken`）；在会话内经 MCP `agent-workflow-admin-tools.instantiateWorkflowFromContent` 派生同控制器子工作流（复用 API-WFRS4 写法，等待子实例可查询）；查询子详情、子 DB 文档与根 scope 的 `resourcescopes` 计数；再以用户 A 调用 `releaseResourceScope(token, 'WORKFLOW', childId)` 与 `retryReleaseResourceScope(token, 'WORKFLOW', childId)` | ① 派生成功后子实例 `resourceScopeRelation === 'INHERITED'`、`resourceScopeId === scopeId`、`isolationMode === 'SUB_WORKER'`；② 子详情 `resourceUnreleased === false`（即使根 `ACTIVE`）、`resourceScope.rootId === 根实例 id`、`resourceScope.rootKind === 'WORKFLOW'`、`resourceScope.id === scopeId`；子 DB 文档与根同 `resourceScopeId`；③ `resourcescopes` 对 `{rootKind:'WORKFLOW', rootId: childId}` 无文档、总数仍为 1（仅根）；根 scope 保持 `ACTIVE`，根的 `resourceUnreleased === true`；④ 子流程调用释放/重试返回业务错误 `RESOURCE_SCOPE_NOT_ROOT`（`extensions.code`/message 与既有契约一致；无 `scope:release` 新命令、无 scope/实例状态变化、无副作用）；⑤ 子详情 `resourceScope.canRelease/canRetryRelease` 不驱动子流程释放入口（前端据此不展示按钮，服务端仍兜底拒绝） |
| API-WFNR6 | 普通共享模式/历史无作用域不创建 scope 且无降级误报（需 MONGODB_URI） | ① 用户 A 新建支持能力 fake controller + 工作区，`setupActiveWorkflow(token, fake, workspaceId, { isolationMode: 'SHARED' })`（或 `instantiateWorkflow` 显式 SHARED 后推进 AI 节点）；查询详情/列表/首页并直读 DB；② 查询 `readScopeDoc`/`countScopesForRoot(instanceId)`；③ 对共享实例调用 `releaseResourceScope` 与 `retryReleaseResourceScope`；④ 另用 `seedLegacyWorkflow({ userId: userA.userId, tenantId: userA.tenantId, controllerId: fake.controllerId, workspaceId, resourceWorkspaceId: personalGlobalWorkspaceId(getDb(), userA.userId), ... })` 直写无作用域字段历史实例（显式传入用户个人全局工作区 `resourceWorkspaceId`，对齐 `API-WFRS65`；否则租户作用域过滤下不可见），查询详情并调释放 | ① 共享实例 `isolationMode === 'SHARED'`（或契约允许的缺省映射）、`resourceScopeRelation === null`、`resourceScopeId === null`、`resourceScope === null`、`resourceUnreleased === false`；详情不返回 `degradeReason`/降级提示（scope 为空，无降级误报）；② `countScopesForRoot(instanceId) === 0`、`resourcescopes` 无该根文档；fake 未收到 `scope:init`/`scope:release`；③ 共享根调用释放/重试返回 `RESOURCE_SCOPE_NOT_ROOT`（或契约既有非根错误语义，`extensions.code` 一致），无 scope 命令、无状态变化、无文档写入；④ 历史无字段实例详情可读无报错：`resourceScope === null`、`resourceScopeRelation === null`、`isolationMode` 为 null/SHARED 按既有兼容口径、`resourceUnreleased === false`，不误建 `resourcescopes` 文档；释放同样返回非根/不存在错误且零副作用；⑤ 列表/首页项 `resourceUnreleased === false`、`resourceScopeRelation === null` |

### 4.3 鉴权、多租户与只读零副作用（API-WFNR7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WFNR7 | 未登录/越权/只读工作区释放与重试零副作用（需 MONGODB_URI） | ① F4 ACTIVE 根实例归属用户 A；② 不带 token 调用 `queryWorkflowInstance(instanceId)`、`listWorkflowInstances`、`homeWorkflowInstances`、`releaseResourceScope`/`retryReleaseResourceScope`；③ 用户 B（F1）调用 `queryWorkflowInstance(A 的 id)`、`workflowInstances` 列表、`homeOverview.workflowInstances`、`releaseResourceScope`/`retryReleaseResourceScope(A 的 rootId)`；④ 在全局只读工作区（`type=global` + 只读角色，按既有 API-WFRS68 夹具/口径构造；若共享 fixture 不便则用其同款 helper）调用释放/重试（若可构造只读工作区 ACTIVE 根实例需真实写入路径；否则复用既有 API-WFRS68 只读矩阵结论并在用例注释说明） | ① 未登录查询/变更均返回 `errors[0].message === 'Not authenticated'`（或既有契约文案），无业务数据泄露；② 用户 B 查询 A 的实例返回 `null`（或不存在语义，不泄露存在性）；B 的列表/首页 `workflowInstances` 不含 A 的实例；B 调用释放/重试返回 `NOT_FOUND`（`extensions.code`/message 与既有契约一致），不泄露根存在性；③ 以 A token 复核 A 的 scope 状态/`resourceUnreleased`/fake `scopeReleaseEvents` 与用例开始前一致（无命令、无状态变更、无会话/Gateway 清理副作用）；④ 只读工作区释放/重试返回既有只读错误（如 `global workspace is read-only`），无 scope 命令/状态变化/文档写入；⑤ 鉴权/越权/只读失败均不产生 `scope:release`/`scope:init` 事件、不新增/删除 `resourcescopes`、`sessions`、`gateways` 文档；⑥ 响应不含内部堆栈/宿主路径/凭据 |

> 覆盖映射：API-WFNR1 → 计划 §3.3.1 `ResourceScopePanel` 抽屉字段与 `WorkflowInstancePage` 详情数据来源、F1/F3；API-WFNR2 → 计划 §3.3.1 `WorkflowInstanceCard`/`WorkflowsIndexPage` 移除角标但保留字段与查询、F5/F7；API-WFNR3 → 计划 §3.3.1 抽屉释放/重试按钮、`ResourceScopePanel` 状态收敛与失败提示、F1/F3/F5；API-WFNR4 → 计划 §3.3.1 归档提醒与已归档实例抽屉能力、F1/F4；API-WFNR5 → 计划 §3.3.1 `InheritedScopeBadge` 抽屉继承分支与无释放按钮；API-WFNR6 → 计划 §3.3.1 无 scope 隐藏区块/无降级误报、§8.2 D8；API-WFNR7 → 提案 §3.4 鉴权与多租户边界不变；API-WFNR8 → 计划 §3.1 契约零改动与 §8.2 D5/F9。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **契约漂移**：任一既有 `WorkflowInstance` / `ResourceScope` / `HomeOverview` 字段或 `releaseResourceScope` / `retryReleaseResourceScope` mutation 缺失、改名、类型变化；`ResourceScopeStatus` 枚举集合与既有 7 态不符；出现 `Cannot query field` 类型错误；新增暴露 `cgroupPath`/`tmpPath`/`proxySocket`/`releaseReason` 等契约外内部字段；响应含宿主路径或内部堆栈。
2. **详情读模型不一致**：`resourceScope` 与 DB/契约不一致（状态、`rootId/base`、`controllerId`、`activeSessionCount`、`children`/`gateways`/`staleBindings`、`runtime`、`canRelease`/`canRetryRelease`/`resourceUnreleased`）；`runtime` 在非 `ACTIVE` 仍返回或包含宿主路径；`resourceUnreleased` 派生错误（`RELEASED` 仍 true、`OWNED` 异常 false、`INHERITED` 为 true、共享/历史为 true）。
3. **列表/首页回归**：`workflowInstances` 或 `homeOverview.workflowInstances` 查询报错、未返回 `resourceUnreleased`/`resourceScopeRelation`/`isolationMode`、在未选择 `resourceScope` 时仍返回完整 scope 对象、分页/排序/游标形状漂移、只读查询改变数据库文档或新增请求副作用。
4. **释放/重试语义回归**：mutation 抛未预期 GraphQL 错误、未返回最新 `ResourceScope`、失败态未设置 `RELEASE_FAILED` + `releaseError` + `canRetryRelease=true`、重试后未收敛 `RELEASED` 或残留 `releaseError`/失败旧绑定、`RELEASED` 仍 `resourceUnreleased=true`、已 `RELEASED` 根重复调用 `releaseResourceScope` 未幂等返回当前状态、已 `RELEASED` 根调用 `retryReleaseResourceScope` 未返回 `INVALID_STATE`、或任一重复调用触发新 `scope:release` 有效清理/产生副作用；fake 未收到/多余收到 `scope:release`；失败路径平台侧清理被回滚。
5. **归档语义回归**：归档触发了自动释放（scope 变 `RELEASED` 或 fake 收到 `scope:release`）；归档后 `resourceUnreleased` 误变 false；已归档根实例无法查询/释放/重试；归档状态在释放后被清除。
6. **继承/共享边界回归**：`INHERITED` 子流程新建了 `ResourceScope` 文档或未继承根 `scopeId`、`resourceUnreleased` 为 true、详情 `resourceScope.rootId` 非根、调用释放/重试未被 `RESOURCE_SCOPE_NOT_ROOT` 拒绝或产生副作用；共享/历史实例创建了 scope 文档、返回降级提示/降级字段、释放/重试未返回既有非根/不存在错误或产生副作用。
7. **鉴权/多租户/只读失败**：未登录请求返回业务数据；用户 B 可读取 A 的实例/列表项或可释放/重试 A 的根；跨工作区/租户泄露存在性；只读工作区写操作成功；越权/只读请求产生任何 `scope:*` 事件、scope/会话/Gateway/实例状态变化或文档写入。
8. **测试自身失败**：未使用独立用户/fake controller/工作区导致跨用例污染；未在 `finally`/`afterEach` 断开 fake controller、清理本用例实例/scope/临时 Redis 键；缺 `MONGODB_URI` 却未显式 `it.skipIf(!HAS_MONGO)` 并标注；使用固定 `sleep` 替代 `waitFor`；放宽/删除断言或跳过失败用例冒充通过；与 `tests/e2e` 并行同一套服务造成假失败；修改后端生产代码以迎合测试而非按方案范围处理。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务；重跑前确认服务/Mongo/Redis 可用。
- **隔离**：每个写数据用例独立用户、fake controller、工作区、工作流实例与 scope；`finally`/`afterEach` 断开 fake controller、清理本用例实例/scope/临时 Redis 结果键，保留可读失败上下文；禁止删除非本用例数据或 `db.dropDatabase()`/`syncIndexes`。
- **事实源**：GraphQL 响应为接口事实，MongoDB/Redis/fake controller 事件为侧面事实；缺失 `MONGODB_URI` 时涉及直读/直写的用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」，不静默假绿；API-WFNR8 的 introspection/字段选择集子断言可无 Mongo 独立运行。
- **零后端改动原则**：本 spec 是回归/表征测试；在现有后端基线上运行必须全部通过。若失败先确认是否夹具字段/连接串/Aspire 服务未就绪导致，修复测试夹具或环境；若确认为真实契约/业务语义漂移（例如字段被删改、归档自动释放、`INHERITED` 变为可释放、越权可读），**停止实现并打回上游方案评审**，不得修改后端生产行为掩盖差异。
- **执行顺序**：按 `API-WFNR1~8` 顺序执行便于定位，但每个用例可独立单独运行通过；通过标准 = 本 spec 全部非 skip 用例通过 + 既有 `tests/api/src/agent-api/workflow-resource-scope.test.ts`、`workflow-instance-list.test.ts`、`home.test.ts` 等 `tests/api` 相关套件串行回归通过 + 前端 L1/L2 回归通过。
