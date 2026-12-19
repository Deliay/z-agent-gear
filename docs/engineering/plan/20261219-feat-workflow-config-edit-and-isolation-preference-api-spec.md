---
description: 工作流配置编辑与优先执行模式（Issue #854）后端 API 集成测试 spec——范围、环境、数据准备、API-WCIP1~21 用例清单与断言、失败判定与执行纪律；覆盖 ConfiguredWorkflow.preferredIsolationMode 读写/存量归一、REPO 来源经 updateConfiguredWorkflow 编辑且来源与控制器不可变、USER+CONFIGURED 隔离模式解析矩阵（偏好×控制器实时能力）、显式入参优先、现有实例与 TEMPLATE/BLANK/自动化/会话派生零变化、权限/多租户/只读/未登录
type: Permanent
---

# 工作流配置编辑与优先执行模式 - API 集成测试 Spec（spec-workflow-config-edit-isolation-preference-api）

**功能名称**：工作流配置编辑与优先执行模式（Issue #854）
**关联 PRD**：[[../../product/draft/20261219-workflow-config-edit-and-isolation-preference.md]]
**关联实现计划**：[[20261219-feat-workflow-config-edit-and-isolation-preference.md]]
**关联技术提案**：[[../proposals/20261219-feat-workflow-config-edit-and-isolation-preference.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-19
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261219-workflow-config-edit-and-isolation-preference`
**主 PR**：[Deliay/z-agent-gear#855](https://github.com/Deliay/z-agent-gear/pull/855)
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`60-工作流/01-聚合与实体.md`、`E0-资源进程域/00-上下文概览.md`、`E0-资源进程域/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md` 与 `contracts/workflow.graphql`、`contracts/resource-scope.graphql`。

> 本 spec 是 [[20261219-feat-workflow-config-edit-and-isolation-preference.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workflow-config-edit-isolation-preference.test.ts` 落地 `API-WCIP1~21`，夹具与 helper 收敛在 `tests/api/src/agent-api/workflow-config-edit-isolation-preference-support.ts`。
> 契约口径以 `contracts/workflow.graphql`、`contracts/resource-scope.graphql`、`contracts/agent-controller.graphql` 与技术提案 §3.1（含 §3.1.2 解析矩阵）/ §3.2 为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：沿用 `tests/api/src/agent-api/workflow-resource-scope-support.ts`（fake controller `register` 能力上报、`scope:*`、GraphQL/Mongo helper）、`tests/api/src/agent-api/repo-workflow.test.ts`（项目模板配置夹具）、`tests/api/src/agent-api/workflow.test.ts`（模板/已配置/实例化夹具）与 `tests/api/src/support/control-plane.ts`（PAT / MCP 控制面 / `McpTestClient`）的既有实现，仅扩展 `preferredIsolationMode` 与 REPO 编辑断言。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| `ConfiguredWorkflow.preferredIsolationMode` 契约与读写默认/显式/存量归一/更新保持 | GraphQL `configureWorkflow`、`configureRepoWorkflow`、`updateConfiguredWorkflow`、`configuredWorkflows`、`configuredWorkflow`、`homeOverview.configuredWorkflows`；MongoDB `configuredworkflows` | API-WCIP1~3、18、21 |
| REPO 来源已配置工作流编辑（来源字段与控制器不可变、不重扫仓库、既有校验复用） | GraphQL `updateConfiguredWorkflow`、`configuredWorkflow`、`configuredWorkflows`；MongoDB 直读 | API-WCIP4~6、20 |
| 实例化隔离模式解析矩阵（`USER + CONFIGURED` 未显式 `isolationMode` × 偏好 × 控制器实时能力） | GraphQL `instantiateWorkflow`；返回 `isolationMode` / `resourceScopeRelation` / `resourceScope` / `resourceUnreleased`；MongoDB `workflowinstances`、`resourcescopes`；假控制器 `scope:*` 事件 | API-WCIP8~12、14、20、21 |
| 显式 `isolationMode` 优先与偏好修改不影响既有实例 | GraphQL `instantiateWorkflow`、`updateConfiguredWorkflow`、`workflowInstance`；MongoDB 直读 | API-WCIP13、15、20 |
| `TEMPLATE`/`BLANK` 默认口径、`AUTOMATION`/`SESSION` 忽略偏好 | GraphQL `instantiateWorkflow`（TEMPLATE/BLANK）；`/mcp/control-plane` `trigger_workflow`（AUTOMATION）；会话内 MCP `agent-workflow-admin-tools.instantiateWorkflowFromConfigured`（SESSION） | API-WCIP16、17 |
| GraphQL 枚举校验/非空读模型、权限/多租户/只读/未登录/跨租户隔离 | 全部上述 GraphQL/MCP 入口 + 跨用户/团队工作区/只读工作区上下文 | API-WCIP6、7、18、19 |

### 1.2 不在本 spec 范围

- 前端 UI 组件/布局/文案/交互（编辑入口、只读来源展示、优先模式选择、自动预选说明、脏检查、溢出）——由 L2 `T-WCIP-WEB*`（unit/browser）与 L4 E2E 精选回归覆盖。
- `AgentConfig`/节点图校验纯函数、`isolation.ts` 纯函数矩阵、`ConfiguredWorkflowService`/`WorkflowInstanceService`/`resolveRootForCreation` 服务层 mock 单测——由 §5 测试矩阵所列后端 unit 覆盖；本 spec 验证真实 HTTP/GraphQL/MCP/DB/fake controller 全链路可观测结果。
- 数据库迁移测试（本次无迁移）；旧版 `controller-api`/`agent-gear` 兼容协议回归（无改动，由既有套件回归）。
- 真实仓库模板文件读写/扫描协议变更、真实 Agent/LLM/GitHub 仓库写权限、真实云容器（用 fake controller + Mongo 夹具）。
- 性能压测、Redis 新缓存键断言（本次不新增 Redis key/频道；不设 `RUN_SLOW` 慢用例）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
pnpm --dir tests/api test -- run src/agent-api/workflow-config-edit-isolation-preference.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- 每个用例独立用户（`createFrontUser`）、独立 fake controller/工作区/配置/实例；禁止跨用例依赖；需要承接的流程（配置→编辑→实例化→改偏好→再实例化）在单用例内完成。
- 真实 Agent 不参与：会话启动由 fake controller 的 `acp:check`/`acp:start`/`acp:resume`/`acp:fork`/`acp:rebuild` 回执拉起；`scope:*` 由 fake 按用例应答并记录事件；控制器能力由 fake `register.resourceScopeCapabilities` 上报（`supported: true/false` 或省略）驱动。
- 能力缓存失效约定（`API-WCIP6`）：`getAvailableServerTypes` 优先读取 Redis `acp:capability:<controllerId>`（TTL 3600s）且命中时不校验控制器在线状态；`controller-api` 断连不会清除该缓存。因此 `API-WCIP6` 步骤 ② 断开控制器并等待 `controllers.status='offline'` 后，须先调用既有 GraphQL mutation `refreshAcpCapabilities(controllerId)`（会先删除该能力缓存再尝试探测；离线时探测超时/失败可忽略，缓存已清除）再调用 `updateConfiguredWorkflow`，与既有 `workflow.test.ts` A47 用例口径一致；本方案无需 `REDIS_URL`。
- 需要 MCP 会话派生/自动化触发时，复用 `workflow-resource-scope-support.ts` 的 `setupActiveWorkflow` / `callAdminTool` / `callWorkflowTool` 与 `support/control-plane.ts` 的 `createPat` / `McpTestClient`。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址 |
| `CONTROLLER_API_URL` | 必需 | controller-api 基础地址（不带 `/graphql`）；fake controller 注册与 Socket.IO 命令中继 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺失整套显式失败（`assertRequiredEnv` 复用） |
| `MONGODB_URI` | 核心用例必需 | 直读 `configuredworkflows` / `workflowinstances` / `resourcescopes` / `controllers` 及直插存量缺失/`null` 偏好文档夹具；缺失时依赖用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 不需要（本 spec 核心断言无新增缓存键；`API-WCIP6` 用 `refreshAcpCapabilities` 清除能力缓存，不直连 Redis） | 若支持层连接/清理 Redis 可复用；不在本 spec 断言新缓存键或直写 Redis |
| `ADMIN_API_URL` / `CREDENTIAL_ENCRYPTION_KEY` / `HARNESS_ENABLED` / `GITHUB_*` / `CLOUD_CONTROLLER_URL` | 不需要 | 本 spec 不创建真实云容器/管理员/供应商凭据/Webhook/CLI |
| 新增环境变量 | **无** | 实现不新增必需/可选 env；本 spec 不引入环境开关 |

### 2.3 helpers（置于 `workflow-config-edit-isolation-preference-support.ts`，并复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `createUser()` / `createWorkspace(token, controllerId, { path, git })`（复用 `workflow-resource-scope-support.ts`） | 独立前台用户（个人租户+全局工作区）、独立工作目录 | 全部 |
| `registerFakeController(token, tag, opts)` + `attachWorkflowTemplateScanCounter(fake)`（复用 + 扩展） | fake controller 注册、`acp:*`/`scope:*` 回执、事件记录（`events`/`scopeEvents`/`starts`）；支持 `type: 'local'\|'cloud'`、`capabilities` 显式能力、`omitCapabilities: true` 省略能力上报；`reconnect()` 重报能力。扩展 helper 需在 fake socket 上显式挂接 `workflow-templates:scan` 事件监听（记录 `workflowTemplateScans` 计数并回合法/空结果），弥补 `workflow-resource-scope-support.ts` 未监听该事件的问题 | 全部，尤其 API-WCIP4（断言未触发仓库扫描）、API-WCIP8~14、17 |
| `setFakeCapabilities(fake, capabilities \| undefined)` | 修改 `fake.opts.capabilities`（`undefined` 表示省略能力上报，需配合 `omitCapabilities` 或直接重注册）后调用 `fake.reconnect()`，等待控制器 `registered`/更新落地；用于能力实时变化 | API-WCIP14 |
| `refreshAcpCapabilities(token, controllerId)` | 复用既有 GraphQL mutation `refreshAcpCapabilities(controllerId)`：先删除 `acp:capability:<controllerId>` 缓存再触发探测；离线时探测失败可忽略（用于 API-WCIP6） | API-WCIP6 |
| `createWorkflowTemplate(token, { name, nodes })` / `configureWorkflow(token, templateId, input)` / `configureRepoWorkflow(token, input)` / `updateConfiguredWorkflow(token, id, input)` | GraphQL 创建模板、平台配置、项目配置、编辑配置；支持 `preferredIsolationMode`/省略 | API-WCIP1~6、20、21 |
| `queryConfiguredWorkflow(token, id)` / `queryConfiguredWorkflows(token, controllerId?)` / `homeConfiguredWorkflows(token)` | 读取 `id name controllerId sourceKind sourceRepoPath sourceWorkingDirectoryId sourceWorkspaceId preferredIsolationMode nodes{...}` 与 `homeOverview.configuredWorkflows` | API-WCIP1~5、18、20 |
| `instantiateWorkflow(token, input)` / `queryWorkflowInstance(token, id)` / `listWorkflowInstances`（复用） | GraphQL 实例化/详情；`WORKFLOW_FIELDS` 需补充 `workingDirectoryId`/`workspaceId` 及 scope 字段（复用现有 `SCOPE_FIELDS`），支持 `source:'CONFIGURED'\|'TEMPLATE'\|'BLANK'`、`configuredWorkflowId`、`isolationMode` 省略/显式 | API-WCIP8~21 |
| `templateWorkflowNodes()` / `repoWorkflowNodes()` / `configuredWorkflowInputNodes()` | 最小合法节点图（唯一 HUMAN 首节点 + 至少 1 AI 节点带 `agentConfig.acpServerType:'opencode'`，`dependsOn` 等），可指定节点名/prompts 以断言编辑快照更新 | API-WCIP1~21 |
| `readConfiguredWorkflowDoc(id)` / `readWorkflowDoc(id)` / `readScopeByRoot('WORKFLOW', id)` / `countScopesForRoot(id)` / `readControllerDoc(controllerId)`（复用/扩展） | MongoDB 事实源直读 | API-WCIP1~6、8~15、17~21 |
| `insertLegacyConfiguredWorkflow(user, { controllerId, nodes, preferredIsolationMode? })` / `updateDbDoc('configuredworkflows', id, patch)` | 白名单历史夹具：直插缺少 `preferredIsolationMode` 字段或显式 `null` 的存量配置文档（其余字段与真实模型一致），并标注「直写模拟存量数据/旧版客户端写入窗口」 | API-WCIP2、3、18、21 |
| `setControllerStatus` / `fake.disconnect()` + `waitFor`（复用） | 模拟控制器离线（真实断开 + 等待 `Controller.status='offline'`）；如需构造能力字段离线场景优先真实断开 | API-WCIP6 |
| `createPat` / `McpTestClient` / `callAdminTool` / `callWorkflowTool` / `setupActiveWorkflow`（复用） | PAT 创建、`/mcp/control-plane` `trigger_workflow`；工作流 AI 节点会话内 `instantiateWorkflowFromConfigured`；根工作流 scope 继承夹具 | API-WCIP17 |
| `gql` / `gqlRaw` / `gqlError` / `waitFor` / `sleep`（复用） | GraphQL 请求与错误断言（`message`/`extensions.code`）、收敛轮询（禁止固定短 sleep 作为通过条件） | 全部 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误用例断言 `errors[0].extensions.code`（若有）与 `message` 可读文案；DB 为持久化事实源、GraphQL/MCP 为被测接口；命令时序从 fake `events`/`scopeEvents` 读取；所有直写仅限本文明确列出的存量历史夹具/受控能力重报，并在断言注释中注明模拟语义。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 独立用户/租户/团队工作区 | `createUser()` 每次独立；跨用户用第二独立用户；团队工作区/只读全局工作区复用 `workflow-resource-scope-support.ts` 的 workspace helper 或 `support/workspace-fixtures.ts` | 全部；API-WCIP7、19 |
| F2 | fake controller 能力矩阵 | `registerFakeController(token, tag, { type:'cloud'\|'local', capabilities:{supported:true,...} })`；不支持 = `capabilities:{supported:false,cgroupV2:false,dockerProxy:false,platform:'linux'}`；能力缺失 = `omitCapabilities:true`；能力变化 = 修改后 `fake.reconnect()` | API-WCIP8~14、17 |
| F3 | 平台来源已配置工作流 | 创建最小模板（HUMAN 首节点 + AI 节点 `acpServerType:'opencode'`）→ `configureWorkflow(templateId, { name, controllerId, nodes, preferredIsolationMode? })`；或直接从模板配置 | API-WCIP1~3、8~15、18~20 |
| F4 | 项目来源已配置工作流 | 工作目录（`createWorkspace`，可设 `path:'/home/fake/repo-a'`）+ fake controller（能力足够）→ `configureRepoWorkflow({ workingDirectoryId, fileName:'dev-flow.json', name, nodes, preferredIsolationMode? })`；不需要真实仓库文件/扫描 | API-WCIP4~6、20、21 |
| F5 | 存量偏好缺失/`null` 配置文档 | 直插 `configuredworkflows`：`preferredIsolationMode` 字段缺失或 `null`，其余字段（`userId/tenantId/controllerId/name/sourceKind:'PLATFORM'/nodes/resourceWorkspaceId` 等）与真实模型一致；需 `MONGODB_URI` | API-WCIP2、3、18、21 |
| F6 | TEMPLATE/BLANK 与自动化/会话派生夹具 | 最小节点图模板/空白图（复用 `simpleWorkflowNodes`）；PAT（scopes 含 `WORKFLOWS_TRIGGER`，allowlist 当前租户工作区）→ `/mcp/control-plane` `trigger_workflow`；根工作流（`setupActiveWorkflow`）AI 节点会话 scoped token → `callAdminTool('instantiateWorkflowFromConfigured', { configuredWorkflowId, controllerId, workingDirectoryId, ... })` | API-WCIP16、17 |
| F7 | 直读断言 | `MONGODB_URI` 连接（复用 `getDb`/`connectMongoIfNeeded`）；读 `configuredworkflows`、`workflowinstances`、`resourcescopes`、`controllers`；断言字段/计数/无副作用（新增文档数为 0） | API-WCIP1~21（依赖用例标注 `(需 MONGODB_URI)`） |

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**`preferredIsolationMode` 仅由配置级 `ConfiguredWorkflow` 持有时是偏好而非实例最终模式**；**`REPO` 来源编辑绝不改写 `sourceKind` / `sourceRepoPath` / `sourceWorkingDirectoryId` / `sourceWorkspaceId` / `resourceWorkspaceId` / `controllerId`**；**`USER + CONFIGURED` 未显式 `isolationMode` 解析严格遵循 `SUB_WORKER_PREFERRED` 支持→`SUB_WORKER`（建 `ResourceScope(status=NONE)`）、不支持/缺失/`null`→直接 `SHARED`（无 `ResourceScope`、非 `DEGRADED`）、`SHARED`→恒 `SHARED`**；**显式 `isolationMode` 优先级最高**；**`TEMPLATE`/`BLANK`、`SESSION`、`AUTOMATION` 口径零变化**；**偏好仅影响后续新建实例，不追溯修改既有实例**；**所有写/解析严格遵守 `actorFilter`、`assertWorkspaceWritable` 与多租户隔离，失败零副作用**。

### 4.1 配置读写、REPO 编辑与权限（API-WCIP1~7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCIP1 | `preferredIsolationMode` 创建默认/显式与读模型一致（需 MONGODB_URI） | 用户 A + fake controller（在线、能力满足）；建模板；① `configureWorkflow(templateId, {name, controllerId, nodes})` 不传偏好；② 再次 `configureWorkflow` 显式 `preferredIsolationMode:'SHARED'`；③ 建工作目录，`configureRepoWorkflow({workingDirectoryId, fileName, name, nodes})` 不传偏好；④ 再次 `configureRepoWorkflow` 显式 `SHARED`；随后分别查 `configuredWorkflow(id)`、`configuredWorkflows(controllerId)`、`homeOverview.configuredWorkflows` | ①③ 返回与 DB 文档 `preferredIsolationMode==='SUB_WORKER_PREFERRED'`；②④ 返回与 DB 文档 `'SHARED'`；三个查询路径（详情/列表/首页聚合）返回同一值且非空；④ REPO 来源响应 `sourceKind==='REPO'`、`sourceRepoPath`/`sourceWorkingDirectoryId` 存在；所有请求无 GraphQL errors |
| API-WCIP2 | 存量缺失/`null` 偏好读侧归一与更新保持（需 MONGODB_URI） | 用户 A + fake controller；直插 F5 两条 `configuredworkflows` 文档：`legacy-missing`（无 `preferredIsolationMode` 字段）与 `legacy-null`（`preferredIsolationMode:null`）；① 查询 `configuredWorkflows`/`configuredWorkflow(id)`/`homeOverview.configuredWorkflows`；② 对 `legacy-missing` 调 `updateConfiguredWorkflow(id, {name:'改名', controllerId, nodes, preferredIsolationMode:null})` 与一次省略 `preferredIsolationMode` 的更新；③ 对 `legacy-null` 调 `updateConfiguredWorkflow` 显式 `preferredIsolationMode:'SHARED'` | ① 两条均返回 `preferredIsolationMode==='SUB_WORKER_PREFERRED'`（非空、无 GraphQL 非空字段错误）；② 更新后仍为 `SUB_WORKER_PREFERRED`（缺省/`null` 不覆盖，语义保持默认）且名称更新成功；③ 更新后返回/DB 为 `'SHARED'`；`sourceKind`/来源字段（如存在）不变；无 errors |
| API-WCIP3 | 平台来源编辑偏好语义、全量节点编辑与校验零副作用（需 MONGODB_URI） | 用户 A + 两台在线 fake controller（C1/C2，C2 能力满足）；模板建配置（偏好默认）；① `updateConfiguredWorkflow` 传 `preferredIsolationMode:'SHARED'` + 改名称/节点 prompts；② 再更新省略或 `null` 偏好；③ 更新 `preferredIsolationMode:'SUB_WORKER_PREFERRED'` 且将 `controllerId` 改为 C2（平台来源允许）；④ 非法图（双首/环/缺 AI `agentConfig`）、能力不可用 `acpServerType:'missing-harness'` 与非法名称（空白/仅空格/超过 64 字符）更新；⑤ 合法名称前后带空白更新（验证 trim 归一落库） | ① 返回/DB `preferredIsolationMode==='SHARED'`、`name`/`nodes` 新值、`sourceKind==='PLATFORM'`、`sourceTemplateId`/`sourceTemplateVersion` 保持；② 仍为 `'SHARED'`（缺省/`null` 保持原值）；③ 成功返回/DB `controllerId===C2` 且偏好 `SUB_WORKER_PREFERRED`、`sourceKind==='PLATFORM'`；④ 每个失败请求返回可读错误（既有图校验/Agent 配置错误文案；非法名称为 `invalid workflow name`），DB 文档字段（名称/节点/偏好/controllerId）与更新前逐字段一致（零副作用）；⑤ 返回/DB 名称为 trim 后值（1~64 字符有效），与配置新建同口径 |
| API-WCIP4 | REPO 来源已配置工作流编辑成功且来源字段/控制器不变、不重扫仓库（需 MONGODB_URI） | 用户 A + 在线 fake controller（经 `attachWorkflowTemplateScanCounter` 显式监听 `workflow-templates:scan` 并记录计数） + 工作目录 W；`configureRepoWorkflow` 创建 REPO 配置（记录初始 DB）；调 `updateConfiguredWorkflow(id, { name:'项目工作流改', controllerId:原值, nodes:修改后的全量节点图（改名/prompts/依赖保持合法）, preferredIsolationMode:'SHARED' })`；再调一次省略/`null` 偏好的编辑 | 更新成功无 errors；返回与 DB：`name`/`nodes`/`preferredIsolationMode` 为新值；`sourceKind==='REPO'`、`sourceRepoPath`、`sourceWorkingDirectoryId`、`sourceWorkspaceId`（兼容双写）、`resourceWorkspaceId` 与 `controllerId` 与创建时完全一致；`workflowTemplateScans` 计数在两次编辑前后增量为 0（fake 未收到 `workflow-templates:scan` 命令/未触发仓库文件读取）；随后查询 `configuredWorkflow(id)`/`configuredWorkflows(controllerId)` 仍能按 REPO 来源列出且值一致；偏好缺省/`null` 第二次编辑保持 `'SHARED'`；既有实例（如已创建）状态/快照不变（可与 WCIP20 交叉验证） |
| API-WCIP5 | REPO 编辑切换控制器被拒绝且零副作用（需 MONGODB_URI） | 用户 A + 两台控制器 C1（原绑定）/C2（同用户另一在线控制器，二者能力均可用）；创建 REPO 配置（controllerId=C1）；调 `updateConfiguredWorkflow(id, { name:'不应生效', controllerId:C2, nodes, preferredIsolationMode:'SHARED' })`；另测不存在的 controllerId 与用户 B 的控制器 id（同用户 A token 提交） | 均返回 GraphQL error，`message==='repo workflow controller cannot be changed'`（逐字）；DB 文档所有字段（`name/nodes/controllerId/preferredIsolationMode/sourceKind/sourceRepoPath/sourceWorkingDirectoryId/sourceWorkspaceId/resourceWorkspaceId/updatedAt`）与调用前一致（零副作用）；未向 C1/C2 触发能力探测/命令/仓库扫描（断言 fake `starts/events` 与能力缓存未产生副作用）；平台来源不受此限制（由 WCIP3 覆盖） |
| API-WCIP6 | 编辑校验失败与离线能力错误（可读文案、原配置不变）（需 MONGODB_URI） | 用户 A + online fake controller + 平台/REPO 配置；① 非法节点图/缺 AI `agentConfig`/`acpServerType` 不在可用列表/空白或超 64 字符名称 → 调 `updateConfiguredWorkflow`（平台与 REPO 各覆盖）；② 断开控制器（真实 `fake.disconnect()` + 等待 `controllers.status='offline'`），随后调用既有 GraphQL `refreshAcpCapabilities(controllerId)` 清除 `acp:capability:<controllerId>` 缓存（离线时探测可能失败/超时，可忽略响应错误，但需等待其返回/结束），再调 `updateConfiguredWorkflow`（平台与 REPO 各一，提供合法图与名称）；③ 重新连回后（`fake.reconnect()`）再更新确认恢复 | ① 均返回可读 GraphQL 错误（既有图校验/`缺少 Agent 配置`/`不在该控制器可用列表内` 文案；非法名称为 `invalid workflow name`），DB 配置逐字段不变（零副作用）；② 缓存已清除且控制器离线时返回错误信息包含 `控制器「<控制器名>」的 Agent 能力信息不可用（可能离线），请确认控制器在线后重试`（逐字/规范匹配），不是陈旧缓存导致的静默成功，DB 配置不变；REPO 若提交不同 `controllerId` 仍优先命中 `repo workflow controller cannot be changed`（与 WCIP5 顺序一致）；③ 控制器在线后同一合法更新成功、返回新配置；无意外实例/作用域/命令副作用 |
| API-WCIP7 | 未登录、跨用户/跨租户、全局只读工作区与写路径零副作用（需 MONGODB_URI） | ① 无 token 调 `configureWorkflow`/`configureRepoWorkflow`/`updateConfiguredWorkflow`/`configuredWorkflows`/`instantiateWorkflow`；② 用户 B（独立租户）用 A 的 configuredWorkflow id 调 `updateConfiguredWorkflow`/`configuredWorkflow(id)`/`instantiateWorkflow(source:'CONFIGURED', configuredWorkflowId:A 的 id, 自己的控制器/工作目录)`；③ 团队租户 `developer` 处于全局只读工作区上下文（`x-workspace-id` 为 global workspace，`context.readOnly=true`；个人租户用户角色为 `admin` 不具备该只读场景，参照既有 `API-WFRS68` 团队工作区夹具）调上述写入口（配/编辑/配置项目/实例化） | ① 返回 `Not authenticated`，无 DB 写入；② B 对 A 配置查询返回 `null`/列表不包含，A 更新返回 `已配置工作流不存在或无权限`，B 实例化返回 `已配置工作流不存在或无权限`；A 的配置/实例/scope 计数与字段不变（零副作用），无 fake 命令；③ 写入口返回 `global workspace is read-only`，无新增/修改 `configuredworkflows`/`workflowinstances`/`resourcescopes` 文档、无 fake 命令；只读查询仍可读已配置工作流（按既有可读范围） |

### 4.2 实例化隔离模式解析矩阵与既有口径回归（API-WCIP8~17）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCIP8 | `USER + CONFIGURED` 偏好 `SUB_WORKER_PREFERRED` + 云容器能力支持 → `SUB_WORKER`（需 MONGODB_URI） | 用户 A + cloud fake controller（`capabilities:{supported:true,...}`）+ 工作目录 W + 平台已配置工作流（偏好 `SUB_WORKER_PREFERRED`）；调 `instantiateWorkflow({ source:'CONFIGURED', configuredWorkflowId, controllerId, workingDirectoryId:W, name, nodes, createWorkflowWorktree:false })` **不传 `isolationMode`** | 返回与 DB `workflowinstances`: `isolationMode==='SUB_WORKER'`、`resourceScopeRelation==='OWNED'`、`resourceScopeId` 非空；`resourcescopes` 存在 1 条根域 `rootKind==='WORKFLOW'`、`rootId===实例id`、`status==='NONE'`、`controllerId`/归属字段一致；详情 `resourceScope.status==='NONE'`、`degradeReason===null`、`resourceUnreleased===false`；无 GraphQL errors；未发生 `DEGRADED`；不发生 `scope:init`（仅实例化阶段，除非后续流程触发，初始化前无 `scope:*` 命令） |
| API-WCIP9 | `USER + CONFIGURED` 偏好 `SUB_WORKER_PREFERRED` + 本地控制器能力支持 → `SUB_WORKER`（能力而非控制器类型驱动）（需 MONGODB_URI） | 用户 A + local fake controller（显式 `capabilities:{supported:true,...}`；非云容器类型）+ 工作目录 + 已配置工作流（偏好 `SUB_WORKER_PREFERRED`）；省略 `isolationMode` 实例化 | 返回/DB `isolationMode==='SUB_WORKER'`、`resourceScopeRelation==='OWNED'`、`resourceScopeId` 非空；`resourcescopes` 存在 `status==='NONE'` 根域；证明按 `resourceScopeCapabilities.supported===true` 而非控制器类型默认解析；无 errors |
| API-WCIP10 | `USER + CONFIGURED` 偏好 `SUB_WORKER_PREFERRED` + 云容器能力不支持 → 直接 `SHARED`，不建域、不降级（需 MONGODB_URI） | 用户 A + cloud fake controller（`capabilities:{supported:false,...}`；注意云容器常规默认是 `SUB_WORKER`，此用例验证偏好回退覆盖默认）+ 工作目录 + 已配置工作流（偏好 `SUB_WORKER_PREFERRED`）；省略 `isolationMode` 实例化；查询详情与 DB | 返回/DB `isolationMode==='SHARED'`、`resourceScopeId` 为 null/缺失、`resourceScopeRelation` 为 null；`resourcescopes` 无该根域（`countScopesForRoot(instance.id)===0`）；详情 `resourceScope===null`、`resourceUnreleased===false`、`degradeReason` 不存在/无 `DEGRADED`；fake 未收到 `scope:init`/`scope:*` 事件；无 errors |
| API-WCIP11 | `USER + CONFIGURED` 偏好 `SUB_WORKER_PREFERRED` + 本地控制器不支持或能力缺失 → 直接 `SHARED`（需 MONGODB_URI） | ① local fake controller（`capabilities.supported=false`）；② local（或 cloud）fake controller `omitCapabilities:true`（能力字段未上报）；各配已配置工作流（偏好 `SUB_WORKER_PREFERRED`）；省略 `isolationMode` 实例化 | 两者均返回/DB `isolationMode==='SHARED'`、`resourceScopeId` 为 null、`resourceScopeRelation` 为 null；`resourcescopes` 均无根域文档；无 `DEGRADED`、无 `scope:*` 命令；无 errors（能力缺失不阻断实例化） |
| API-WCIP12 | 偏好 `SHARED` 时即使控制器能力支持也恒 `SHARED`（需 MONGODB_URI） | 用户 A + fake controller（cloud 与 local 各一组，均 `supported:true`）+ 已配置工作流（`preferredIsolationMode:'SHARED'`）；省略 `isolationMode` 实例化 | 返回/DB `isolationMode==='SHARED'`、`resourceScopeId` 为 null、`resourceScopeRelation` 为 null；`resourcescopes` 无根域文档；无 `scope:*` 事件；无 errors；对照组同控制器下 `SUB_WORKER_PREFERRED` 可创建域（已在 WCIP8/9 覆盖） |
| API-WCIP13 | 显式 `isolationMode` 始终优先于偏好（需 MONGODB_URI） | 三组：① 已配置偏好 `SHARED` + 控制器支持 + 显式 `isolationMode:'SUB_WORKER'`；② 已配置偏好 `SUB_WORKER_PREFERRED` + 控制器支持 + 显式 `isolationMode:'SHARED'`；③ 已配置偏好 `SUB_WORKER_PREFERRED` + 控制器不支持 + 显式 `isolationMode:'SUB_WORKER'`（显式选择按既有语义建域，不提前按偏好回退）；分别实例化 | ① 返回/DB `isolationMode==='SUB_WORKER'`、`resourceScopeRelation==='OWNED'`、`resourcescopes` 存在 `status==='NONE'` 根域；② 返回/DB `isolationMode==='SHARED'`、无 scope 文档、无 `scope:*` 事件；③ 返回/DB `isolationMode==='SUB_WORKER'`、`resourceScopeRelation==='OWNED'`、`resourcescopes` 存在 `status==='NONE'` 根域（既有显式选择语义；不因偏好不支持而绕过显式入参）；三组均无 errors，且已配置工作流偏好未被修改 |
| API-WCIP14 | 控制器能力实时变化后再次实例化按最新能力解析（不缓存） | 用户 A + fake controller（cloud）+ 已配置工作流偏好 `SUB_WORKER_PREFERRED` + 工作目录；① 初始 `capabilities:{supported:false}`（或 `omitCapabilities`）实例化 I1；② `setFakeCapabilities(fake, supported:true)` 重连/重新上报（等待 `controllers.resourceScopeCapabilities.supported===true`）后实例化 I2（同一 configuredWorkflow）；③ 再改为 `supported:false` 并等待 DB 更新后实例化 I3 | I1 `isolationMode==='SHARED'`、无 scope 文档；I2 `isolationMode==='SUB_WORKER'`、创建 scope 文档 `status==='NONE'`；I3 `isolationMode==='SHARED'`、无 scope 文档；已配置工作流文档 `preferredIsolationMode` 全程不变；无 errors；超时用 `waitFor` 等待控制器能力更新落地，不用固定短 sleep 作为通过条件 |
| API-WCIP15 | 修改偏好不影响已创建实例（需 MONGODB_URI） | 用户 A + cloud fake controller（`supported:true`）+ 已配置工作流偏好 `SUB_WORKER_PREFERRED`；实例化 I1（得到 `SUB_WORKER` + scope）；调 `updateConfiguredWorkflow` 将偏好改为 `'SHARED'`；再次实例化 I2（省略 `isolationMode`）；再查询 I1 详情/DB；反向：另建偏好 `SHARED` 配置实例化 I3（`SHARED`），改偏好 `SUB_WORKER_PREFERRED` 后查询 I3 并实例化 I4 | I1 保持 `isolationMode==='SUB_WORKER'`、`resourceScopeId`/`resourceScopeRelation==='OWNED'`、scope 状态与文档不变、节点快照不变；I2 `isolationMode==='SHARED'`、无 scope 文档；I3 保持 `isolationMode==='SHARED'`、无 scope 文档；I4 `isolationMode==='SUB_WORKER'` 并新建 scope；I1/I3 不受配置修改追溯影响；无 errors |
| API-WCIP16 | `TEMPLATE`/`BLANK` 来源默认口径保持不变（需 MONGODB_URI） | 用户 A + cloud fake controller 与 local fake controller；不关联/或同时存在偏好 `SHARED`/`SUB_WORKER_PREFERRED` 的已配置工作流；① `instantiateWorkflow({source:'TEMPLATE', templateId, controllerId, workingDirectoryId, name, nodes})` 省略 `isolationMode`（cloud 与 local 各一次）；② `source:'BLANK'` 省略 `isolationMode`（cloud 与 local 各一次）；③ cloud `source:'BLANK'` 显式 `isolationMode:'SHARED'`，local `source:'BLANK'` 显式 `isolationMode:'SUB_WORKER'` | ① cloud `isolationMode==='SUB_WORKER'` 且建 scope 文档；local `isolationMode==='SHARED'` 且无 scope 文档；② 同 ①；③ cloud 显式 `SHARED`→无 scope；local 显式 `SUB_WORKER`→建 scope；均已配置工作流偏好不参与 TEMPLATE/BLANK 解析；无 errors |
| API-WCIP17 | `AUTOMATION` 与会话内派生（`SESSION`）忽略偏好（需 MONGODB_URI） | ① 自动化：用户 A + cloud fake controller（`supported:true`）+ 已配置工作流偏好 `SUB_WORKER_PREFERRED`；PAT（含 `WORKFLOWS_TRIGGER`、allowlist 当前租户工作区）经 `/mcp/control-plane` 调 `trigger_workflow`（使用该 configuredWorkflow）；② 会话派生：根工作流（`setupActiveWorkflow`，`SUB_WORKER` 根域）AI 节点会话内经 `agent-workflow-admin-tools.instantiateWorkflowFromConfigured` 使用偏好 `'SHARED'` 的已配置工作流（同控制器）创建子实例；③ 另建根工作流为 `SHARED`（无父域）时在另一会话内用偏好 `SUB_WORKER_PREFERRED` 的已配置工作流派生实例 | ① 自动化实例 `isolationMode==='SHARED'`（或按既有 API 契约的等价共享值；`resourceScopeId`/`resourceScopeRelation` 均为 null），`resourcescopes` 无该根域、无 `scope:*` 命令，未因偏好创建域；② 子实例继承父域：`resourceScopeId===根 scopeId`、`resourceScopeRelation==='INHERITED'`、`isolationMode==='SUB_WORKER'`，未新建 `resourcescopes` 文档，忽略配置的 `'SHARED'` 偏好；③ 无父域派生实例为 `isolationMode==='SHARED'`、无 scope 文档，忽略 `'SUB_WORKER_PREFERRED'` 偏好；三组均无业务错误且既有权属/控制器约束不回归 |

### 4.3 GraphQL 契约边界、跨租户隔离与编辑后生效（API-WCIP18~21）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WCIP18 | GraphQL 契约非空读模型与非法枚举校验（需 MONGODB_URI） | ① 分别对 `configureWorkflow`、`configureRepoWorkflow`、`updateConfiguredWorkflow` 传入非法枚举字符串 `preferredIsolationMode:'INVALID_VALUE'`（构造原始 JSON 请求绕过客户端类型）或未知值；② 查询 `configuredWorkflows` / `configuredWorkflow` 对存量缺失/`null` 文档（F5）返回；③ 查询 `WorkflowIsolationPreference` 枚举值可被 GraphQL 正常接受（`SUB_WORKER_PREFERRED` / `SHARED` 各一次） | ① 非法枚举请求被 GraphQL 校验拒绝（errors 非空，含枚举校验信息），不落库、原配置不变（零副作用）；② 非空字段 `preferredIsolationMode` 永不返回 `null`/报非空字段错误，存量缺失/`null` 归一出 `'SUB_WORKER_PREFERRED'`；③ 两个合法枚举值均可正常写入/读取；无意外 GraphQL 500/内部错误 |
| API-WCIP19 | 跨用户/跨租户实例化隔离与能力读取归属（需 MONGODB_URI） | 用户 A + cloud fake controller（`supported:false`）+ 已配置工作流偏好 `SUB_WORKER_PREFERRED`；用户 B（独立租户）+ 自己的 cloud fake controller（`supported:true`）+ 工作目录；① B 调 `instantiateWorkflow({source:'CONFIGURED', configuredWorkflowId:A 的 id, controllerId:B 的 controllerId, workingDirectoryId:B 的 W, ...})`；② B 调 `instantiateWorkflow({source:'CONFIGURED', configuredWorkflowId:A 的 id, controllerId:A 的 controllerId, workingDirectoryId:B 的 W, ...})`；③ B 不传 A 配置但传 A 的 controllerId（用 BLANK/CONFIGURED 自有配置）尝试读取/使用 A 能力上下文 | 所有跨租户请求均返回 `已配置工作流不存在或无权限`/`控制器不存在或不属于当前用户`/`工作目录不存在、无权限或不属于该控制器` 等既有可读错误（不泄露 A 配置/控制器存在性），无新增 `workflowinstances`/`resourcescopes` 文档，无 fake 命令；A 的配置与实例不受影响；B 自己的合法实例化（用 B 配置/控制器/目录）仍按 B 控制器 `supported:true` 正常解析为 `SUB_WORKER`，证明无跨用户能力读取；无 errors 路径正常 |
| API-WCIP20 | 编辑保存后后续实例化使用新配置、旧实例不变、删除配置不影响旧实例（需 MONGODB_URI） | 用户 A + cloud fake controller（`supported:true`）+ 已配置工作流 I1（偏好 `SUB_WORKER_PREFERRED`，先实例化创建实例 I1）；调 `updateConfiguredWorkflow` 改名称/节点（如 AI prompts 更改）并设偏好 `SHARED`；实例化 I2（省略 `isolationMode`）；查询 I1/I2 详情与 DB；删除已配置工作流（`deleteConfiguredWorkflow`）后再查询 I1/I2 与 `configuredWorkflow(id)` | 更新后返回与 DB 配置为新名称/新节点/`SHARED`；I2 `isolationMode==='SHARED'`、无 scope、节点快照使用新名称/新 prompts；I1 的 `name`/`nodes` 快照/`isolationMode==='SUB_WORKER'`/scope/状态与更新前一致；删除配置后 I1/I2 仍可查询且字段不变（快照自包含），配置查询返回 null；无 errors |
| API-WCIP21 | 存量缺失偏好记录实例化按默认 `SUB_WORKER_PREFERRED` 语义解析（需 MONGODB_URI） | 用户 A + 两台 fake controller：C1 cloud `supported:true`、C2 cloud `supported:false`；分别直插 F5 的 `configuredworkflows` 文档（无 `preferredIsolationMode` 字段，来源 `PLATFORM`，节点合法、使用 `acpServerType:'opencode'`）；调 `instantiateWorkflow({source:'CONFIGURED', configuredWorkflowId, controllerId:C1/C2, workingDirectoryId, name, nodes})` 省略 `isolationMode` | 存量缺失偏好按 `SUB_WORKER_PREFERRED` 处理：C1 支持 → 实例 `isolationMode==='SUB_WORKER'`、`resourceScopeRelation==='OWNED'`、存在 `resourcescopes` `status==='NONE'` 根域；C2 不支持 → 实例 `isolationMode==='SHARED'`、无 scope 文档、无 `DEGRADED`；存量配置文档无 `preferredIsolationMode` 字段的形态也被正确读取/解析；无 errors；不要求/不产生 DB 回填迁移 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **偏好读写失败**：`configuredWorkflows`/`configuredWorkflow`/`homeOverview.configuredWorkflows` 任一未返回非空 `preferredIsolationMode`；存量缺失/`null` 未归一出 `SUB_WORKER_PREFERRED`；创建显式 `SHARED` 未落库/读回；更新缺省/`null` 错误重置已存偏好；非法枚举未被 GraphQL 拒绝或产生写入。
2. **REPO 编辑失败**：REPO 来源编辑成功请求改写了 `sourceKind/sourceRepoPath/sourceWorkingDirectoryId/sourceWorkspaceId/resourceWorkspaceId/controllerId` 任一项；不同 `controllerId` 未被拒绝或错误文案不等于 `repo workflow controller cannot be changed`；拒绝请求产生任何字段/文档/能力探测/命令副作用；编辑触发仓库扫描/回退读取仓库文件。
3. **实例化解析失败**：`USER + CONFIGURED` 未显式 `isolationMode` 的解析结果偏离 §4.2/提案 §3.1.2 矩阵（含云容器/本地能力组合、能力缺失、偏好 `SHARED`）；`SUB_WORKER` 未创建 `ResourceScope(status=NONE)` 或 `SHARED`/偏好回退场景创建了 `ResourceScope`/进入 `DEGRADED`；显式 `isolationMode` 未覆盖偏好；能力变化后仍按旧能力解析（缓存/固化）；`TEMPLATE`/`BLANK`、`SESSION`、`AUTOMATION` 口径被偏好改变；`WorkflowInstance.isolationMode` 与 DB/返回不一致。
4. **既有实例追溯失败**：修改 `preferredIsolationMode` 后既有实例的 `isolationMode`/`resourceScopeId`/`resourceScopeRelation`/节点快照/状态被改变；删除配置导致实例不可查或快照丢失。
5. **权限/多租户/只读失败**：未登录未返回 `Not authenticated`；跨用户/跨租户可读取/编辑/实例化他人配置或探测他人控制器能力；全局只读工作区写/实例化未返回 `global workspace is read-only` 或产生副作用；失败请求存在任何 DB 写入/命令下发。
6. **校验副作用失败**：非法图/缺 Agent 配置/能力不可用/离线控制器/空白或超 64 字符名称（未返回 `invalid workflow name`）被接受，或失败后原配置被部分修改（名称/节点/偏好/controllerId/updatedAt 变化）。
7. **测试自身失败**：用例未使用独立用户/控制器/工作区，跨用例共享可变状态；未用 `waitFor` 等待控制器能力更新/状态收敛而以固定短 sleep 通过；缺 `MONGODB_URI` 时依赖 DB 的用例未显式 skip 并标注；并行执行 `tests/api` 与 `tests/e2e` 造成共享服务假失败；放宽断言/跳过失败用例冒充通过。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行跑在同一套服务上（`tests/api/AGENTS.md` / `tests/e2e/AGENTS.md`）。重跑前按需重启 Aspire 并确认服务/Mongo/Redis 状态。
- **隔离**：每个用例独立 `createFrontUser` 用户、独立 fake controller `tag`/key、独立工作目录/模板/配置/实例；禁止依赖前序用例残留；需要承接的链路（创建→编辑→实例化→改偏好→再实例化）在单用例内完成；用例结束时清理 fake socket/定时器（`fake.disconnect()`/`stop()`）。
- **事实源**：GraphQL/MCP 为被测接口，MongoDB 为持久化事实源；依赖 `MONGODB_URI` 的用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」，缺失时在验收报告注明并补齐环境后复跑。直写仅限本文白名单：存量缺失/`null` 配置文档夹具（F5）、受控能力重报（`fake.reconnect()` 属真实协议，不是直写）与必要的断连模拟；能力缓存失效统一经既有 GraphQL `refreshAcpCapabilities`（不直连 Redis/不直写缓存）；禁止直写新字段/新配置来伪造读取或绕过 API 写入。
- **不重复 mock 协议**：fake controller、PAT/MCP 控制面、模板/配置/实例化 GraphQL 操作复用既有 support 文件；不新增第二套 mock 协议字段；能力上报走 fake `register` 真实 payload（`resourceScopeCapabilities` 白名单字段）。
- **确定性**：用 `waitFor` 等待控制器能力更新/状态收敛/DB 落库，不用固定短 sleep 作为通过条件；异步用例给足 30s~60s 超时并保留可读失败上下文（用例 ID/字段/实际值）；GraphQL 错误断言同时输出 message 与 `extensions.code` 便于定位。
- **敏感信息**：不打印/断言完整 token/secret/请求体；PAT 仅使用创建响应临时 token 且不落日志；测试输出遵循 `contracts/observability.md` 脱敏口径。
- **执行顺序**：`API-WCIP1~21` 按编号顺序执行便于定位，但每个用例必须可独立单独运行通过；实现阶段先按本 spec 编写用例（可先 RED），修复实现后必须全量通过，禁止仅运行部分用例后宣称完成；通过标准：本 spec 全部非 skip 用例通过 + 既有 `tests/api` 全量回归通过 + 前端 L1/L2 与 E2E smoke 回归通过（串行执行）。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `ConfiguredWorkflow.preferredIsolationMode` 模型/契约/读侧归一/更新保持（计划 §3.1、§3.2.1、§6） | API-WCIP1、2、3、18、21 |
| REPO 来源经 `updateConfiguredWorkflow` 编辑、来源与控制器不可变、不重扫仓库、校验零副作用（计划 §3.2.1） | API-WCIP4、5、6、20 |
| 实例化解析矩阵：`USER + CONFIGURED` 偏好 × 控制器能力（支持/不支持/缺失）、云容器/本地能力驱动（计划 §3.2.1、§4.2） | API-WCIP8、9、10、11、12、21 |
| 显式 `isolationMode` 优先、偏好修改不影响旧实例（计划 §3.2.1、提案 §5.2.3） | API-WCIP13、15、20 |
| 能力实时变化（不缓存解析）与控制器能力读取归属（计划 §3.2.1、提案 §4.2） | API-WCIP14、19 |
| `TEMPLATE`/`BLANK` 默认口径不变、`AUTOMATION`/`SESSION` 忽略偏好（计划 §1.3、§3.2.1、提案 §3.1.2） | API-WCIP16、17 |
| GraphQL 枚举校验/非空读模型边界（计划 §3.1、§3.2.1） | API-WCIP18、2 |
| 权限/多租户/只读/未登录与零副作用（计划 §3.2.1、提案 §3.3） | API-WCIP6、7、19 |
| 存量缺失/`null` 数据兼容（计划 §6、提案 §4.1/§5.2.1） | API-WCIP2、18、21 |
