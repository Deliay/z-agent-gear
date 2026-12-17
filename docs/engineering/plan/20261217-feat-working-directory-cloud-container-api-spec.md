---
description: 命名区分（Issue #482）后端 API 集成测试 spec——范围、环境、数据准备、API-WDC1~31 用例清单与断言、失败判定与执行纪律；覆盖 WorkingDirectory/旧别名兼容、所有非空入参归一与 BAD_USER_INPUT、工作目录回归、Session/Workflow/Workgroup/CloudHost/RepoKnowledgeBase 字段语义、控制面与平台 MCP 兼容/错误码、缓存键双读、权限/多租户/只读、旧集合旧字段 fallback 与 admin 文案
type: Permanent
---

# 命名区分（工作目录 / 云容器） - API 集成测试 Spec（spec-working-directory-cloud-container-api）

**功能名称**：命名区分：工作目录与云容器（Issue #482）
**关联 PRD**：[[../../product/draft/20261217-working-directory-cloud-container.md]]
**关联实现计划**：[[20261217-feat-working-directory-cloud-container.md]]
**关联技术提案**：[[../proposals/20261217-feat-working-directory-cloud-container.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-17
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261217-working-directory-cloud-container`
**主 PR**：[Deliay/z-agent-gear#838](https://github.com/Deliay/z-agent-gear/pull/838)
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/30-控制器/00-上下文概览.md`、`40-云资源与Harness/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`60-工作流/01-聚合与实体.md`、`B0-知识库/01-聚合与实体.md`、`C0-工作群组/01-聚合与实体.md` 与 `contracts/`。

> 本 spec 是 [[20261217-feat-working-directory-cloud-container.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/working-directory-cloud-container.test.ts` 落地 `API-WDC1~31`，夹具与 helper 收敛在 `tests/api/src/agent-api/working-directory-cloud-container-support.ts`。
> 契约口径以 `contracts/controller-workspace.graphql`、`home.graphql`、`agent-session.graphql`、`workflow.graphql`、`workgroup.graphql`、`cloud-host.graphql`、`knowledge-base.graphql`、`control-plane-mcp.md` 及技术提案 §3.1.4 兼容规则为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：沿用 `tests/api/src/agent-api/workflow.test.ts` / `workflow-continuation.test.ts` / `workflow-resource-scope-support.ts` / `repo-knowledge-base.test.ts` / `tests/api/src/support/control-plane.ts` / `workspace-fixtures.ts` / `tests/api/src/admin-api/helpers.ts` 的 fake controller、前端用户开户、GraphQL、PAT 控制面与团队工作区夹具，仅扩展工作目录/旧别名/枚举/缓存断言。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| WorkingDirectory canonical GraphQL 与旧别名、双集合/双字段 | GraphQL `workingDirectories` / `visibleWorkingDirectories` / `createWorkingDirectory` / `deleteWorkingDirectory` / `clearWorkingDirectories` / `toggleWorkingDirectory` / `setWorkingDirectoryDefaultBranch` / `workingDirectoryArchiveImpact` / `workingDirectoryWorktrees` / `initGitRepo` / `deleteWorktree` / `detectGitRepo` / `browseFolder` / `getHomeDirectory`；旧名对应操作 | API-WDC1~3、9~12 |
| 非空入参归一矩阵（§3.1.4） | GraphQL 各 input/arg + MCP 输入 | API-WDC4、6、8、13~15、18、20~21 |
| HomeOverview 与嵌套 `worktrees` | `homeOverview { workingDirectories / workspaces / workspaceContext }` | API-WDC5 |
| Session / 历史导入 / 只读原因 | `createSession`、`listHistorySessions`、`importHistorySessions`、`session.workingDirectoryId`、`workspaceArchiveImpact` | API-WDC4、12~13、27 |
| Workflow / ConfiguredWorkflow / Continuation / Repo 模板 | `configureRepoWorkflow`、`instantiateWorkflow`、`continueWorkflowInstance`、`workflowInstances`、`repoWorkflowTemplates` | API-WDC6、14、17 |
| Workgroup / 成员 worktreeMode | `createWorkgroup`、`workgroup`、`workgroups`、`workgroupSummaries`、`role_create` MCP | API-WDC6、15、22、29 |
| CloudHost 默认工作目录与 Issues 联动 | `CloudHost.workingDirectoryId` / `defaultWorkingDirectory` / `hasDefaultWorkingDirectory` / 旧别名、`CloudHostIssuesLinkage(Input)` | API-WDC7、8、31 |
| 仓库知识库 host / 查询 / 缓存键 / 错误 | `repoKnowledgeBaseHosts`、`repoKnowledgeBases`、Redis 缓存键 | API-WDC18 |
| 控制面 MCP 与工作流管理 MCP / 工作组编排者 MCP | `/mcp/control-plane` (`list_sessions` / `get_session_summary` / `get_workflow_run` / `create_session` / `trigger_workflow`)；`agent-workflow-admin-tools` (`instantiateWorkflowFrom*`)；`agent-workgroup-orchestrator-tools` (`role_create`)；`tools/list`/prompts | API-WDC19~23 |
| 权限、多租户、只读、未登录与旧数据 fallback | 跨用户/跨租户、团队共享工作区、全局只读、未登录、直写旧集合/旧字段 | API-WDC24~28 |
| admin-api 展示/错误文案 | `ADMIN_API_URL` 派生的 admin-api 内部 REST `POST /internal/billing/api-keys`（Bearer `INTERNAL_API_TOKEN`） | API-WDC30 |

### 1.2 不在本 spec 范围

- 前端 UI 组件/布局/文案展示与 L2 浏览器测试（由 `T-WDC-WEB*` 单元/浏览器测试及 `tests/e2e` 回归覆盖）。
- 迁移 `046/047` 的幂等/精确索引/枚举回填单测（由 `servers/agent-api/src/migrations/0xx.test.ts` 与 `models/*test.ts` 覆盖）；本 spec 仅验证运行期「旧集合/旧字段/旧枚举 fallback」与双写可观测结果，不直接调用迁移 runner。
- `controller-api` 内部协议（零变更，既有 controller-api 套件回归）。
- `cloud-controller`/`agent-controller` 单测级文案与工具函数（各子项目单测覆盖；本 spec 只覆盖经 GraphQL/MCP/HTTP 可观测的跨服务结果）。
- 慢用例（无 30s/60s 墙钟等待；不设 `RUN_SLOW` 组）；不依赖真实云容器/真实 Agent/LLM/GitHub 仓库写权限。
- 历史归档文档与用户自定义名称/路径内容不被改写（不在测试断言中要求统一替换用户内容）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

API_URL=http://localhost:<agent-api-port>/graphql \
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/working-directory-cloud-container.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行跑在同一套服务上。
- 每个用例独立用户（`createFrontUser`）、独立控制器/工作目录/会话/工作流/工作组；禁止跨用例依赖，需要承接的流程在单用例内完成；每用例结束不共享全局可变状态。
- 真实 Agent 不参与：ACP 会话由 fake controller 的 `acp:check/start/resume/fork/rebuild` 回执拉起；工作目录 Git/Worktree 命令由 fake 应答并记录事件；知识库扫描由 fake 回 `knowledge-bases:scan:result`；scope 过期/能力相关沿用既有 fake 支持。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址 |
| `CONTROLLER_API_URL` | 必需 | controller-api 基础地址（不带 `/graphql`）；fake controller 注册与命令中继 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺失整套显式失败 |
| `MONGODB_URI` | 核心用例必需 | 直读/直写 `workingdirectories` / `controllerworkspaces` / 各业务集合与旧字段；缺失时依赖用例显式 skip 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 核心用例必需 | Redis 缓存键（`repo-knowledge-bases:wd:` / `ws:`）与命令结果键/订阅辅助；缺失时相关用例显式 skip 并标注「(需 REDIS_URL)」 |
| `ADMIN_API_URL` | 仅 API-WDC30 必需 | admin-api GraphQL 地址（`http://localhost:<port>/graphql`）；API-WDC30 去掉 `/graphql` 得到 admin-api base 调用内部 REST `POST /internal/billing/api-keys`（复用 `INTERNAL_API_TOKEN` 鉴权）；不依赖管理员登录/`ADMIN_INITIAL_PASSWORD`；缺失时 API-WDC30 显式 skip 并标注 |
| `ADMIN_INITIAL_PASSWORD` / `CREDENTIAL_ENCRYPTION_KEY` / `HARNESS_ENABLED` / `GITHUB_*` | 不需要 | 本 spec 不创建真实云容器/不调真实 GitHub/不涉及模型 Key 铸造；CloudHost 用例用 Mongo 直写夹具（含 `specId` 不需要真实创建），或使用不使用加密的读取路径 |
| 新增环境变量 | **无必需新 env** | `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL` 为可选兼容开关（默认 false）；本 spec 的 API 输出断言不使用该开关作为前置，DB 写值断言接受窗口兼容值（见 API-WDC22/29），单测锁定开关语义 |

### 2.3 helpers（置于 `working-directory-cloud-container-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag, opts)` | 复用 `workflow-resource-scope-support.ts` 样板并扩展/复用：`register`（version/homeDir/platform/ptyAvailable）、`acp:check`、`acp:start/resume/fork/rebuild` 回执、`git:check`/`git:init`/`git:worktree:list`/`git:worktree:add/remove`/`fs:mkdir`/`fs:remove-dir`、`knowledge-bases:scan`、`acp:stop`；记录 `starts/resumes/worktrees/fsEvents/knowledgeScans` 及事件时序；支持 `isGitRepo`、`failWorktreeAdd/Remove`、`scanFailure` 等变体；`disconnect()` | 全部；工作目录 Git/Worktree、知识库扫描、会话链路 |
| `gqlRequest` / `gqlRaw` / `gql` / `gqlError` | GraphQL 请求；`gql` 断言无 errors；`gqlError` 返回 `{message, code, errors}` 供断言 `extensions.code` 与错误文案 | 全部 |
| `waitFor(fn, timeoutMs, label)` / `sleep(ms)` | 轮询收敛（超时即失败，不用固定短 sleep） | 会话/工作流状态、命令回执、缓存写入 |
| `createWorkingDirectory(token, controllerId, path)` / `createWorkingDirectoryLegacy` / `queryWorkingDirectories` / `queryVisibleWorkingDirectories` / `toggleWorkingDirectory` / `setDefaultBranch` / `deleteWorkingDirectory` / `clearWorkingDirectories` / `workingDirectoryArchiveImpact` / `workingDirectoryWorktrees` / `detectGitRepo` / `initGitRepo` / `deleteWorktree` | GraphQL 工作目录操作（canonical；`*Legacy` 使用旧别名） | API-WDC1~3、9~12 |
| `createSession(token, input)` / `listHistorySessions` / `importHistorySessions` / `querySession` / `querySessions` | 会话与历史操作（支持新旧参数分别构造） | API-WDC4、12~13、27 |
| `configureRepoWorkflow` / `instantiateWorkflow` / `continueWorkflowInstance` / `queryWorkflowInstance` / `queryWorkflowInstances` / `repoWorkflowTemplates` / `completeHumanNode` | 工作流与模板操作（支持新旧参数） | API-WDC6、14、17 |
| `createWorkgroup` / `queryWorkgroup` / `queryWorkgroups` / `queryWorkgroupSummaries` / `archiveWorkgroup` / `deleteWorkgroup` | 工作组操作 | API-WDC6、15、24~26 |
| `createPat` / `mcpControlRequest` / `controlPlaneCall` / `mcpRelayCall`（复用 `support/control-plane.ts` 与 `workflow-resource-scope-support.ts`） | PAT 创建、`/mcp/control-plane` JSON-RPC 工具调用（initialize/session 头）、平台 MCP relay（`agent-workflow-admin-tools` / `agent-workgroup-orchestrator-tools` tools/list 与 tools/call） | API-WDC19~23 |
| `adminInternalRequest(path, body)` | 从 `ADMIN_API_URL` 去掉 `/graphql` 得 admin-api base，带 `Authorization: Bearer INTERNAL_API_TOKEN` 调内部 REST（`/internal/billing/api-keys`）并返回 `{status, body}` | API-WDC30 |
| `createTeamWorkspaceFixture` / `getWorkspaceContext` | 团队租户 + normal 工作区 + 多成员（复用 `workspace-fixtures.ts` / `workflow-resource-scope-support.ts`） | API-WDC24~26 |
| `readDb()` / `collections` / `readDocs(collection, filter)` / `insertLegacyDoc(collection, doc)` / `updateDbDoc` | 直读断言事实源；旧集合/旧字段/旧枚举 fallback 夹具直插（仅白名单历史/窗口变体，见 §3 约定）；`redisGet/redisSet/redisDel/keys` | API-WDC1~3、7、9、13~18、22、28~29 |
| `createCloudHostFixture` / `seedCloudHost` / `createIssuesLinkage` | 直接按契约模型字段插入 `cloudhosts`（含旧/新字段、`RESOURCE HOST` 状态 RUNNING/STOPPED、`deletedAt`）与 `cloud_host_issues_linkages`；避免真实创建云容器依赖；或经 GraphQL 查询 `cloudHost(id)`/`cloudHostIssuesLinkages` | API-WDC7、8、31 |
| `registerFakeKnowledgeBaseScan` | fake controller `knowledge-bases:scan` 返回固定合法库/文档夹具并记录 `path` | API-WDC18 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误用例断言 `errors[0].extensions.code`（若有）及 `message`（canonical 路径用新文案，旧 GraphQL 别名路径按 C1 兼容文案断言）；DB 为事实源，GraphQL/MCP 为被测输出；命令时序从 fake `events`/`timeline` 与 Redis 订阅读取；`waitFor` 超时即失败。所有直写仅限本文明确列出的旧数据/窗口变体，并在断言中注明直写模拟的字段语义。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 用户 A / B / C 与租户 | `createFrontUser()` 各自独立创建；团队工作区用 `createTeamWorkspaceFixture` 生成 team 租户 + 成员（A admin / B、C developer） | 全部；跨用户/跨租户用 B/C |
| F2 | fake controller（local/cloud） | `registerFakeController(token, tag, { isGitRepo:true, homeDir:'/home/fake' })`；注册 `acp:*`/`git:*`/`fs:*`/`knowledge-bases:scan` 回执并记录事件 | 全部；`only online` 查询过滤/离线场景按需 `disconnect()` |
| F3 | 工作目录基础 | `createWorkingDirectory(A, controllerId, '/home/fake/project-a')`（canonical）；另可用 `/home/fake/project-b` 做隔离/复用标签测试 | API-WDC1~3、9~18、24~29 |
| F4 | 工作流模板/已配置工作流/实例 | 复用 `workflow-resource-scope-support.ts` / `workflow.test.ts` 的最小模板/配置与 `instantiateWorkflow`/`completeHumanNode` 推进；工作目录使用 F3 | API-WDC4、6、14、17、24~26 |
| F5 | 工作组/成员/消息 | `createWorkgroup`（`worktreeMode:'NONE'` 或 `'PER_MEMBER'`，`workingDirectoryId` 新字段或旧 `controllerWorkspaceId` 变体）；需要 `role_create` 时经会话内 MCP relay 或复用 `workgroup-worktree-modes-support.ts` | API-WDC6、15、22、24~26 |
| F6 | CloudHost 夹具 | `seedCloudHost(A, { controllerId, status:'RUNNING', workingDirectoryId, resourceWorkspaceId, ... })` 直接插入 `cloudhosts`（另逐用例注入旧字段 `workspaceId` 对照/legacy 变体）；必要时插入 `controllers`/`controllerkeys` 满足查询/可见性过滤；`CloudHostIssuesLinkage` 经 GraphQL 或直插 | API-WDC7、8、31（需 MONGODB_URI） |
| F7 | 仓库知识库夹具 | F2 fake controller 应答 `knowledge-bases:scan`（返回 `{success:true,sources:[...]}`）；`cloudhosts` 夹具（F6）或本地控制器 + 启用工作目录；Redis 缓存键读写 | API-WDC18（需 MONGODB_URI + REDIS_URL） |
| F8 | PAT / 控制面 MCP | `createPat(token, { scopes:['sessions:read','sessions:write','workflows:read','workflows:trigger'], workspaceIds:[currentTenantWorkspaceId], ... })`；`mcpControlRequest` 初始化会话并带 `Mcp-Session-Id`；复用 `support/control-plane.ts` | API-WDC19~21 |
| F9 | 平台工作流管理/工作组编排者 MCP | 在工作流 AI 节点/工作组编排者会话内，经会话 scoped token 调 `mcpRelayCall`（复用 `workflow-resource-scope-support.ts` `mcpCall` 与 workgroup support） | API-WDC21~23 |
| F10 | 历史/旧集合/旧字段数据 | 直写 `controllerworkspaces` 旧集合（不含 `workingdirectories` 对应行）或仅旧字段：`sessions.controllerWorkspaceId`、`workflowinstances.workspaceId` + `from/toWorkspaceId`、`configuredworkflows.sourceWorkspaceId`、`cloudhosts.workspaceId`、`workgroups.controllerWorkspaceId`、`cloud_host_issues_linkages.controllerWorkspaceId`、`workgroupmembers.worktreeMode='WORKSPACE'`；每项均在用例中标注「直写模拟历史数据/旧实例写入窗口」 | API-WDC2、3、7、8、13、14、18、27、28、29（需 MONGODB_URI） |
| F11 | 缓存夹具 | Redis 写入旧键 `repo-knowledge-bases:ws:{id}` 与新键 `repo-knowledge-bases:wd:{id}` 的合法缓存 JSON；设置/读取 TTL 对照 | API-WDC18（需 REDIS_URL） |
| F12 | admin 内部 REST 鉴权 | `INTERNAL_API_TOKEN`（共享内部 REST Bearer）；`ADMIN_API_URL` 派生 admin-api base；**不需要管理员账号登录**；API-WDC30 直接调 `POST /internal/billing/api-keys` | API-WDC30 |

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**租户工作区 `Workspace` / `workspaceId` / `resourceWorkspaceId` 语义零扩大、零混淆**；**工作目录 `WorkingDirectory` / `workingDirectoryId` 不可与租户 `workspaceId` 互换传参或互相解析**；**GraphQL/MCP 所有非空入参归一严格遵循「恰好其一 / 同值兼容 / 冲突与缺失报 `BAD_USER_INPUT`（MCP `VALIDATION_ERROR`）」**；**旧别名仅作为 `@deprecated` 兼容层，canonical 输出使用新名且旧别名同值**；**工作目录 CRUD/Git/Worktree/归档影响/会话/工作流/工作组/云容器/仓库知识库行为零回退**；**`WORKING_DIRECTORY_NOT_FOUND` 与 `WORKSPACE_NOT_FOUND` 独立映射，不泄露跨租户存在性**；**只读工作区/未登录/越权零副作用**。

### 4.1 契约 canonical、旧别名与入参归一（API-WDC1~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WDC1 | canonical GraphQL 工作目录生命周期与双集合写入 | 用户 A + fake controller；调用 `createWorkingDirectory(input:{controllerId,path:'/home/fake/project-a'})` 返回 id；查询 `workingDirectories(controllerId)` 与 `visibleWorkingDirectories`；调用 `toggleWorkingDirectory(id)`、`setWorkingDirectoryDefaultBranch(id,'main')`、`workingDirectoryArchiveImpact(id)`、`deleteWorkingDirectory(id)` | `createWorkingDirectory` 返回 canonical 字段（id/controllerId/name/path/isEnabled/isGitRepo/defaultBranch/createdAt/updatedAt）；查询列表含该 id；toggle 后 `isEnabled` 翻转；设置分支返回 `main`；archiveImpact 返回 `{sessionCount:0}`；delete 返回 true 且查询列表不再含该 id；DB 同时验证 `workingdirectories` 行与旧集合 `controllerworkspaces` 同 `_id` 行、`{userId,controllerId}` 索引存在（需 MONGODB_URI）；无 GraphQL errors |
| API-WDC2 | 旧 GraphQL 别名兼容映射同一实现与同 `_id` 双写 | 用户 A + fake controller；通过旧 `createWorkspace(input:{controllerId,path})` 创建工作目录；分别用旧 `controllerWorkspaces(controllerId)`、`workspaces`、`toggleWorkspace`、`setWorkspaceDefaultBranch`、`clearWorkspaces` 操作；再创建一条并用旧 `workspaceArchiveImpact` 查询影响数 | 旧查询返回旧类型 `ControllerWorkspace` 字段与 canonical 同值；旧 `createWorkspace` 成功且 DB `workingdirectories` 与 `controllerworkspaces` 同 `_id` 双写；旧 toggle/分支更新后 canonical 查询可见同值且双集合更新；`workspaceArchiveImpact.sessionCount` 与 `workingDirectoryArchiveImpact.sessionCount` 相等；`clearWorkspaces(controllerId)` 清空控制器下工作目录并返回 true；无 GraphQL errors |
| API-WDC3 | canonical 错误码/文案与旧别名错误兼容 | 用户 A + fake controller；重复路径创建 → 错误；创建至第 10 个（或先用 DB 预置 9 个工作目录）再创建第 11 个 → 错误；`detectGitRepo` 传不存在 id → 错误；再分别用旧 `createWorkspace` 重复路径、旧 `toggleWorkspace` 不存在 id、旧 `setWorkspaceDefaultBranch` 不存在 id 触发旧别名错误 | canonical 路径：重复路径 `errors[0].message='Working directory already exists'` 且 `extensions.code='WORKING_DIRECTORY_ALREADY_EXISTS'`；上限 `message='Maximum working directories reached'` 且 code `WORKING_DIRECTORY_LIMIT_REACHED`；不存在 id `message='Working directory not found'`（或 `detectGitRepo` 对应 canonical 文案）且 code `WORKING_DIRECTORY_NOT_FOUND`；旧别名路径：保留旧错误消息（`Workspace already exists` / `Maximum workspaces reached` / `Workspace not found`）以兼容旧客户端，同时返回对应稳定 `extensions.code`；业务失败不产生意外新文档/未回滚副作用 |
| API-WDC4 | `CreateSessionInput` 非空入参归一：仅新 / 仅旧 / 同值 / 冲突 / 缺失 | 用户 A + fake controller + 工作目录 W；以 5 次独立 `createSession` 调用覆盖：`input:{workingDirectoryId:W,controllerId,acpServerType:'opencode'}`；仅旧 `workspaceId:W`；两者同时同值 W；两者不同值（W 与另一有效目录 W2）；两者都缺失（仅 controllerId/acpServerType） | 仅新/仅旧/同值三组成功：`session.workingDirectoryId===W`；DB `sessions.workingDirectoryId===W` 且旧 `controllerWorkspaceId===W` 双写；两条成功会话的 `session.workspaceId`（租户工作区）均等于 A 当前工作区 id（与 W 不同）；冲突组/缺失组均返回 GraphQL errors，`extensions.code='BAD_USER_INPUT'`，message 明确要求二选一且不泄露 W 存在性；错误请求零 Session 落库 |
| API-WDC5 | HomeOverview `workingDirectories` / 旧 `workspaces` / `workspaceContext` 与嵌套 `worktrees` | 用户 A + controller online + 工作目录 W（fake `isGitRepo:true`，fake `git:worktree:list` 返回 1 个 worktree）；另建 offline 控制器及其工作目录（直写 controller.status='offline' 或断开 fake）；调 `homeOverview { workingDirectories { id name worktrees { path branch sessions { id } sessionCount } } workspaces { id name } workspaceContext { myWorkspaces { id name type } } }` | canonical `workingDirectories` 仅返回 online 控制器下的工作目录（offline 的不出现），含 W；`worktrees` 惰性解析返回 fake 提供的 path/branch/sessionCount（未选择 `worktrees` 时无明显额外失败可另断言形状）；旧 `workspaces` 与 canonical 返回相同 id/name 列表；`workspaceContext.myWorkspaces` 是租户工作区列表（id 与 W/工作目录 id 不同）；无 errors |
| API-WDC6 | 工作流与工作组 GraphQL 入参归一（`ConfigureRepoWorkflowInput` / `InstantiateWorkflowInput` / `ContinueWorkflowInstanceInput` / `CreateWorkgroupInput`） | 准备两个工作目录 W1/W2、最小工作流模板/配置、fake controller；对 `configureRepoWorkflow(input)`、`instantiateWorkflow(input)`、`continueWorkflowInstance(id,input)`、`createWorkgroup(input)` 分别用新旧字段跑「仅新 / 仅旧 / 同值 / 冲突 / 缺失」矩阵（每个成功路径独立用户/控制器，失败路径在无副作用夹具上执行） | 仅新、仅旧、同值成功：DB 写入 canonical 字段（`configuredworkflows.sourceWorkingDirectoryId`、`workflowinstances.workingDirectoryId`、`workgroups.workingDirectoryId`）并双写旧字段；GraphQL 返回新字段（`sourceWorkingDirectoryId`、`workingDirectoryId`、`workgroup.workingDirectory`）与旧别名同值；冲突/缺失均 `BAD_USER_INPUT` + 无新实例/配置/工作组落库；`WorkflowInstance.resourceWorkspaceId` / `Workgroup.workspaceId` 仍为租户工作区 id，不等于工作目录 id；无 errors 其它路径 |
| API-WDC7 | CloudHost 默认工作目录字段与租户 `workspaceId` 区分 | 直写 `cloudhosts` 夹具 H（`controllerId`、`status:'RUNNING'`、`deletedAt:null`、`workingDirectoryId:W`、`resourceWorkspaceId:tenantWs`、`specId:'spec-x'` 等）与对应 `controllers`；调 GraphQL `cloudHost(id:H)` 与 `homeOverview.controllers { cloudHost { id } }`；另直写旧行 H2（仅 `workspaceId:W` 无新字段）做 fallback 对照 | H 返回 `workingDirectoryId===W`、`defaultWorkingDirectory` 等于 W 对应 `WorkingDirectory.path`、`hasDefaultWorkingDirectory===true`；旧别名 `defaultWorkspace`/`hasDefaultWorkspace` 与 canonical 同值；`CloudHost.workspaceId===tenantWs`（租户工作区）且 `!== W`（不得混淆）；H2（旧字段仅 `workspaceId`）仍可返回 workingDirectoryId/defaultWorkingDirectory/hasDefaultWorkingDirectory（双读 fallback）；workspace 路径缺失时 `defaultWorkingDirectory` 回退配置默认 `/home/worker/workspace`、`hasDefaultWorkingDirectory=false`；无 errors |
| API-WDC8 | `CloudHostIssuesLinkage` 新旧参数字段归一与可见性 | 用户 A + fake local controller + 工作目录 W + 合法 configured workflow（含人类节点）；按 Optional 组规则分别通过新 `workingDirectoryId:W`、旧 `controllerWorkspaceId:W`、同值双传、冲突双传（两个不同工作目录 id）、本地控制器缺失（两者都不传/均为 null）调用 `createCloudHostIssuesLinkage` / `updateCloudHostIssuesLinkage`；再查 `cloudHostIssuesLinkages(controllerId)`；再以 cloud controller 夹具验证 `workingDirectoryId=null`（忽略入参/可缺失）语义 | 仅新/仅旧/同值成功：返回 canonical `workingDirectoryId===W` 与旧 `controllerWorkspaceId===W` 同值；DB 模型字段 `workingDirectoryId` 与旧 `controllerWorkspaceId` 双写；冲突双传返回 `BAD_USER_INPUT`（不落库）；本地控制器两者均缺失按 Optional 归一返回 null 后进入服务层必填校验，返回 `Working directory not found`（canonical code `WORKING_DIRECTORY_NOT_FOUND`，不落库；而非归一冲突错误）；列表返回同值；cloud 控制器 `workingDirectoryId=null` 且旧字段 null，标签唯一性仍按同云容器内语义（不改行为）；不存在的目录返回 `Working directory not found`（或对应 canonical code），不泄露存在性 |

### 4.2 工作目录行为回归（API-WDC9~13）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WDC9 | 删除工作目录连带归档普通会话与 archiveImpact 精确口径 | 用户 A + fake controller + 工作目录 W；创建 2 条普通会话（经 `createSession` 使用 W）、1 条已归档普通会话、再建带工作流节点会话的最小工作流实例（其节点会话使用 W）；调 `workingDirectoryArchiveImpact(id:W)`；调 `deleteWorkingDirectory(id:W)`；查 `sessions` | archiveImpact `sessionCount` 等于「该工作目录下未归档普通会话数」（不含工作流节点会话与已归档会话）；delete 后普通未归档会话 `archivedAt` 非空/归档可查，工作流节点会话不被连带归档（仍受工作流归属管理），工作目录行从 `workingdirectories` 与旧 `controllerworkspaces` 两集合删除（需 MONGODB_URI）；幂等重复删除返回 true/false 符合既有口径且不报内部错误 |
| API-WDC10 | Git 检测/初始化/目录浏览与默认分支回填 | fake controller 设 `isGitRepo:true`；创建 W；调 `detectGitRepo(controllerId,workingDirectoryId:W)`；调 `initGitRepo(controllerId,workingDirectoryId:W)`；调 `browseFolder` / `getHomeDirectory` / `createFolder`；再调 `detectGitRepo` 传旧参数 `workspaceId:W` | fake 收到对应 `git:check` / `git:init` / `fs:mkdir` 命令且 payload `controllerId`/`path` 正确；`detectGitRepo` 返回 `isGitRepo/currentBranch/branches/defaultBranch` 且 DB W 的 `isGitRepo`/`defaultBranch` 更新（双集合同步）；`initGitRepo` 返回 true；`createFolder` 返回目录信息；旧参数 `workspaceId` 调用结果一致；离线控制器仍返回 `Controller is offline`（行为不变）；无 errors |
| API-WDC11 | Worktree 查询与强制删除（新旧目录参数） | fake controller `git:worktree:list` 返回 worktree T；调 `workingDirectoryWorktrees(controllerId,workingDirectoryId:W)`；调旧 `workspaceWorktrees(controllerId,workspaceId:W)`；调 `deleteWorktree(controllerId,workingDirectoryId:W,worktreePath:T.path)`（及旧参 `workspaceId` 变体在另一 worktree 上） | 新旧查询返回相同 worktree 列表（path/branch/sessionCount）；fake 收到 `git:worktree:list/remove` 及必要 `fs:remove-dir`（记录顺序符合既有语义）；关闭关联会话/删除结果字段与既有行为一致；单参数缺失/冲突按 `BAD_USER_INPUT`（如适用）；不改变 Worktree 清理策略 |
| API-WDC12 | toggle/setDefaultBranch 持久化与 `SessionReadOnlyReason.WORKSPACE_MISSING` 回归 | 创建 W 和会话 S；toggle W 验证 isEnabled；将 S 指向不存在的工作目录 id（直写 `workingDirectoryId` 为不存在 ObjectId 或删除 W 后查询 S）；查 `session.readOnlyReason`；再用新目录创建会话验证 readOnlyReason=null | toggle 持久化（新集合及旧集合，GraphQL 返回 canonical 字段）；`session.readOnlyReason` 仍返回枚举 `WORKSPACE_MISSING`（枚举值不改，C1），前端文案映射另外覆盖；删除 W 后其普通会话被归档（按 WDC9 语义）且不会因字段缺失返回 null 误判；新会话可写 `readOnlyReason=null` |
| API-WDC13 | 会话历史同步/导入参数归一与租户工作区隔离 | fake controller 回 `session/list` 历史 2 条；对 `listHistorySessions(controllerId, workingDirectoryId: W)`、旧 `listHistorySessions(controllerId, workspaceId: W)`、冲突/缺失参数调用；调 `importHistorySessions` 新/旧参数；检查导入会话 DB 字段与 `Session.workingDirectoryId` | 仅新/仅旧成功返回相同历史页；冲突/缺失均 `BAD_USER_INPUT` 且无导入副作用；导入会话 `workingDirectoryId===W` 且旧 `controllerWorkspaceId===W` 双写、`session.workspaceId` 仍为 A 当前租户工作区；GraphQL `Session.workingDirectoryId` 返回 W；不存在工作目录返回 `Working directory not found`（canonical）；无 errors 路径正常 |

### 4.3 工作流 / 工作组 / 接续与仓库模板（API-WDC14~17）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WDC14 | 工作流实例 canonical 字段、旧别名与 `workingDirectory` loader | 用户 A + 工作目录 W（带 worktree 配置可选）；经 `instantiateWorkflow(input:{...,workingDirectoryId:W})` 创建实例 I；查询 `workflowInstance(id:I)` 选择 `workingDirectoryId`、`workspaceId`、`workingDirectory { id name path }`、`workspace { id name path }`、`resourceWorkspaceId`；再以旧参数 `workspaceId:W` 实例化另一实例 I2；查询 `workflowInstances(workingDirectoryId:W)` 与旧 `workflowInstances(workspaceId:W)` | I/I2 的 `workingDirectoryId===W` 且旧别名 `workspaceId===W` 同值；`workingDirectory.id===W` 与旧 `workspace.id===W` 同 loader 结果（name/path 一致）；`resourceWorkspaceId` 等于 A 当前租户工作区 id（不等于 W 也可断言二者不同）；按目录过滤的两组查询返回相同实例集合；DB `workflowinstances.workingDirectoryId` 与旧 `workspaceId` 双写；`ConfiguredWorkflow` 相关字段如需顺带断言 `sourceWorkingDirectoryId`/旧 `sourceWorkspaceId` 同值；无 errors |
| API-WDC15 | 工作流接续参数归一与 continuationHistory 新旧字段 | 准备 I（在 controller A，工作目录 W1，fake 支持）与 controller B + 工作目录 W2；调 `continueWorkflowInstance(id:I, input:{controllerId:B, workingDirectoryId:W2})`；再另建实例以旧 `workspaceId:W2` 接续；再测试新/旧冲突/缺失参数；查询 `workflowInstance(id)` 的 `continuationHistory` | 成功接续后 `WorkflowInstance.workingDirectoryId===W2`、旧 `workspaceId===W2`；`continuationHistory` 最后一条 `fromWorkingDirectoryId/toWorkingDirectoryId` 为新值且旧 `fromWorkspaceId/toWorkspaceId` 同值；DB 同时落新旧字段；冲突/缺失 `continueWorkflowInstance` 返回 `BAD_USER_INPUT` 且实例控制器/目录不变（无副作用）；接续其它既有行为（状态、unavailable、权限）不回归 |
| API-WDC16 | 仓库工作流模板扫描与 `configureRepoWorkflow` 新/旧字段 | fake controller `isGitRepo:true`；直写/创建 repo 模板夹具（fake 回 `workflow-templates:scan` 或复用现有 `repo-workflow.test.ts` 夹具）；调 `repoWorkflowTemplates(workingDirectoryId:W)`、旧 `repoWorkflowTemplates(workspaceId:W)`、冲突/缺失参数（**该查询无 `controllerId` 参数，控制器由工作目录推导**）；调 `configureRepoWorkflow(input:{workingDirectoryId:W,fileName,name,nodes})` 与旧参 `workspaceId` | 新/旧扫描返回相同模板列表且 fake 收到扫描 path 为 W.path；冲突/缺失返回 `BAD_USER_INPUT`；配置成功返回 `ConfiguredWorkflow.sourceWorkingDirectoryId===W` 与旧 `sourceWorkspaceId===W` 同值，DB 双写；`resourceWorkspaceId` 为租户工作区；非 cloud/local 控制器仍返回 `repo workflow only supports cloud host or local controller`；无效/不合法模板行为不变 |
| API-WDC17 | 工作组读投影 `workingDirectory` 与成员/会话继承 | 用户 A + fake controller + 工作目录 W；调 `createWorkgroup(input:{..., workingDirectoryId:W})` 创建组 G；查询 `workgroup(id:G)` 的 `workingDirectory { id name path controllerName }`、旧 `projectWorkspace { id name path controllerName }`、`workspaceId`；再直删/使工作目录缺失或用不匹配 controllerId 构造 → 查询投影；查询编排者/成员会话的 `workingDirectoryId` | `workingDirectory.id===W` 与旧 `projectWorkspace.id===W` 同值（name/path/controllerName 一致）；`workspaceId` 是租户工作区（与 W 不同）；目录关联缺失/控制器不匹配时读投影 `workingDirectory===null`、旧 `projectWorkspace===null`（不泄露存在性）；组内成员会话 `Session.workingDirectoryId===W` 且 `resourceWorkspaceId`/`workspaceId` 租户语义不变；`workgroupSummaries` 不含完整工作目录详情但仍正确返回既有字段；无 errors |

### 4.4 仓库知识库（API-WDC18）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WDC18 | RepoKnowledgeBase host/query 归一、缓存键双读双写与错误口径 | fake controller 应答 `knowledge-bases:scan`（合法库+文档）；准备 F6 CloudHost（`status:'RUNNING'`, `workingDirectoryId:W`, 未软删）或本地控制器+启用 W；调 `repoKnowledgeBaseHosts`；分别用 `repoKnowledgeBases(workingDirectoryId:W)`、旧 `repoKnowledgeBases(workspaceId:W)`、冲突/缺失参数查询；检查 Redis 键与 TTL；再写旧键 `repo-knowledge-bases:ws:{W}`（删除新键）后查询验证 fallback；调 `refresh:true` 后检查键删除/重扫；再传不存在目录 id 查询 | hosts 输出 `workingDirectoryId===W` 与旧 `workspaceId===W` 同值，`workingDirectoryName` 与旧 `workspaceName` 同值（本地取 WorkingDirectory.name，云容器空串）；canonical/旧参查询结果一致；Redis 写入 `repo-knowledge-bases:wd:{W}` 且 TTL >0、≤300s；旧键仅写时新查询仍能通过 fallback 返回一致数据（并可验证新键被回填/refresh 时新旧键均被清理）；冲突/缺失返回 `BAD_USER_INPUT`；不存在/不可见目录报 `Working directory not found`（canonical；不泄露存在性），扫描失败仍为 `repo knowledge base scan failed`；`RepoKnowledgeBase.id` 为 `repo:<W>:<source>:<encodedFolder>` 语义（格式含 W 编码）；无 errors 路径返回预期知识库/文档 |

### 4.5 MCP 契约与错误码（API-WDC19~23）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WDC19 | 控制面 MCP 输出 `workingDirectoryId` 与旧输出别名/租户区分 | 创建 PAT（allowlist 当前租户工作区，scopes 含 sessions:read/workflows:read）；建立手机/会话或工作流实例（使用 W）；经 `/mcp/control-plane` 调 `list_sessions`、`get_session_summary`、`get_workflow_run`（以及 `list_controllers` 对照） | 结果文本 JSON 中 `workingDirectoryId===W`；窗口内 `projectWorkspaceId===W`（deprecated 兼容同值）；租户字段 `workspaceId` 等于当前租户工作区 id（不等于 W）；`list_controllers` 的 `workspaceId` 仍是租户工作区；工具结果无旧称中文错误/描述（如描述输出）；无 MCP error |
| API-WDC20 | 控制面 MCP 输入归一与 `WORKING_DIRECTORY_NOT_FOUND` / `WORKSPACE_NOT_FOUND` 分码 | 用 PAT 调 `create_session` / `trigger_workflow`：仅 `workingDirectoryId:W`、仅旧 `projectWorkspaceId:W`、同值双传、冲突双传、都缺失；另传一个其他租户/其他控制器所属的工作目录 id；另传 PAT allowlist 之外的租户 `workspaceId` | 仅新/仅旧/同值成功创建会话/实例，DB/返回 `workingDirectoryId===W`；冲突或缺失返回 `isError:true` + JSON `{code:'VALIDATION_ERROR', message:'invalid parameters'}`；工作目录不可见/归属/不存在返回 `{code:'WORKING_DIRECTORY_NOT_FOUND', message:'working directory not found'}`（不得 `WORKSPACE_NOT_FOUND` 或 `INTERNAL_ERROR`）；租户 workspace 越界/PAT allowlist 拒绝仍为 `{code:'WORKSPACE_NOT_FOUND', message:'workspace not found'}`；`workingDirectoryId` 不作为 PAT allowlist 裁决对象（allowlist 只含租户 workspace 即可调用并在服务层校验目录归属）；失败零落库/零副作用 |
| API-WDC21 | 工作流管理 MCP 三个实例化工具 schema/归一/错误码 | 在具备工作流管理平台 MCP 的会话上下文调用 `agent-workflow-admin-tools` 的 `tools/list`；调 `instantiateWorkflowFromTemplate` / `instantiateWorkflowFromConfigured` / `instantiateWorkflowFromContent` 分别使用 `workingDirectoryId`（新）、旧 `workspaceId`、同值双传、冲突双传、都缺失；查询 `getWorkflowToolInputSchema`（工具输入 schema 查询 tool） | `tools/list` 中三个工具 inputSchema.properties 同时含 `workingDirectoryId` 与可选旧 `workspaceId`，`required` 不再硬编码旧 `workspaceId`，并含 `anyOf` 二选一约束；仅新/仅旧/同值调用成功并创建 `WorkflowInstance.workingDirectoryId===W`（DB 双写旧字段）；冲突/缺失返回工具 `isError:true` 内容 JSON `code='VALIDATION_ERROR'`（不创建实例/零副作用）；工具描述/参数描述为「工作目录」而非「项目工作区/控制器工作区」；无其它错误 |
| API-WDC22 | 工作组编排者 MCP `role_create.worktree_mode` 枚举兼容与输出归一 | 创建工作组 G（有 `@orchestrator` 会话与 platform MCP `agent-workgroup-orchestrator-tools`）；`tools/list` 查看 `role_create` inputSchema；调 `role_create`：分别传 `worktree_mode:'WORKING_DIRECTORY'`（新）、`worktree_mode:'WORKSPACE'`（旧）、非法值 `'BAD_MODE'`；查询 `workgroup(id:G)` 的成员 `worktreeMode`、`worktreeScope` 与工作目录快照 | `tools/list` 的 enum 含 `WORKING_DIRECTORY` 且窗口内含旧 `WORKSPACE`（描述标明 deprecated/兼容）；新值调用成功返回 `worktree_mode:'WORKING_DIRECTORY'`、旧值调用成功同样输出 `'WORKING_DIRECTORY'`（只输出 canonical）、`worktreeScope` 为 null/符合直接工作目录语义；DB `workgroupmembers.worktreeMode` 在窗口内为 `WORKING_DIRECTORY` 或 `WORKSPACE`（若为 `WORKSPACE` 则读取路径仍返回 canonical，取决于写开关配置；单测锁定开关）；非法值返回 `INVALID_PARAMS` 且不落库/不拉起会话；成员会话 `workingDirectoryId===G.workingDirectoryId`；GraphQL 成员读取 `WORKSPACE` 旧存量行归一返回 `WORKING_DIRECTORY` |
| API-WDC23 | 平台 MCP 工具描述/提示词术语（无旧称） | 通过会话 scoped token 调 `agent-workgroup-tools` / `agent-workgroup-orchestrator-tools` / `agent-workflow-admin-tools` 的 `tools/list` 与 resources/read（如 `workflow-schema`、`workflow-project-persistence`）；检查返回描述/提示词文本 | 工具描述/参数描述/资源正文中不再出现「云电脑」「云主机」「项目工作区」「控制器工作区」（租户语境「工作区」允许）；出现「工作目录」「云容器」「运行目录」（如涉及）且 `role_create` 指引为 `WORKING_DIRECTORY 直接工作目录`（或等价新术语）；`runtime` 资源读取成功；不依赖中文文案逐字唯一位置（断言相关关键词存在/禁用词缺失） |

### 4.6 权限、多租户、只读、未登录与旧数据 fallback（API-WDC24~31）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WDC24 | 团队共享工作区成员可见性与工作目录 CRUD（零权限回退） | 团队租户 admin A + 成员 B；A 在 online 控制器创建工作目录 W；B 查询 `workingDirectories(controllerId)` / `visibleWorkingDirectories`，并单独创建另一工作目录 Wb（同控制器不同路径） | B 可查询到 W（可见性仍跟随控制器/团队共享，不按 userId 隔离）；B 创建 Wb 成功并落入同一团队控制器；`workingdirectories` 文档 `tenantId` 等归属与控制器一致；A/B 查询工作目录列表含两者；无 errors |
| API-WDC25 | 跨用户/跨租户隔离与零副作用 | 用户 A 的工作目录 W、会话 S、工作流实例 I、工作组 G、CloudHost H；用户 B（独立租户）尝试 `toggleWorkingDirectory(W)`、`setWorkingDirectoryDefaultBranch(W)`、`deleteWorkingDirectory(W)`、`createSession(workingDirectoryId:W)`、`instantiateWorkflow(workingDirectoryId:W)`、`createWorkgroup(workingDirectoryId:W)`、`continueWorkflowInstance(workingDirectoryId:W)`、查 `workflowInstance(I)` / `workgroup(G)` / `cloudHost(H)`；B 用旧别名同样操作 | 查询返回 null/空列表（不泄露存在性）；写操作/绑定操作返回 `NOT_FOUND` / `Working directory not found` / `WORKING_DIRECTORY_NOT_FOUND` 或 `BAD_USER_INPUT`（不泄露其他租户存在性）且无任何 DB 变更/无新会话/实例/组/无 fake 命令；A 的 W/S/I/G/H 保持原状；跨租户 `workingDirectoryId` 与 `workspaceId` 不可互换绕过权限 |
| API-WDC26 | 全局只读工作区写路径零副作用 | 团队/个人租户 developer 处于全局只读工作区上下文（`x-workspace-id` 为 global workspace 且 role=developer，`context.readOnly=true`）；调用全部写操作：`createWorkingDirectory`、`toggleWorkingDirectory`、`deleteWorkingDirectory`、`clearWorkingDirectories`、`setWorkingDirectoryDefaultBranch`、`initGitRepo`、`deleteWorktree`、`createSession`（工作目录新/旧参）、`instantiateWorkflow`、`createWorkgroup`、`release/retry` 不在此 spec 但可断言既有；MCP 控制面 `create_session` 用只读上下文/allowlist 情况 | 写操作统一 GraphQL 错误 `global workspace is read-only`（或既有只读文案）；MCP 返回 `isError:true` `{code:'READ_ONLY_WORKSPACE',message:'global workspace is read-only'}`；无任何新增工作目录/会话/实例/组落库；无 fake 命令/无旧别名写集副作用；只读查询仍可用（`workingDirectories`/`visibleWorkingDirectories` 可读） |
| API-WDC27 | 未登录/缺少 Token 拒绝 | 无 token 调用 canonical 工作目录写/查询 mutation/query、`session.workingDirectoryId` 字段、`workingDirectoryArchiveImpact`；旧别名同样调用；无 PAT 调 `/mcp/control-plane` | 未登录 GraphQL 错误为 `Not authenticated`；MCP 无/非法 Bearer 返回 401（`code:'PAT_INVALID'`，不得泄露存在性）；不创建/修改任何文档；只读查询同样要求登录 |
| API-WDC28 | 旧集合/旧字段/旧枚举历史数据 fallback（需 MONGODB_URI） | 直写 `controllerworkspaces` 旧集合文档 Wold（不写 `workingdirectories`）；直写仅旧字段的 `sessions.controllerWorkspaceId:Wold`、`workflowinstances.workspaceId:Wold` + `continuationHistory[{fromWorkspaceId:Wold,toWorkspaceId:Wold}]`、`configuredworkflows.sourceWorkspaceId:Wold`、`cloudhosts.workspaceId:Wold`、`workgroups.controllerWorkspaceId:Wold`、`workgroupmembers.worktreeMode:'WORKSPACE'`（均在白名单历史/窗口变体中注明）；经 GraphQL canonical 查询：`workingDirectories`/`visibleWorkingDirectories`、`session`/`sessions`、`workflowInstance`、`configuredWorkflow`、`cloudHost`、`workgroup`；再对 Wold 执行 toggle/分支更新验证写回双集合 | 各 canonical 查询均可通过 fallback 返回 Wold/对应字段值，不返回 null/不报错；Session `workingDirectoryId===Wold`；Workflow `workingDirectoryId===Wold`、`sourceWorkingDirectoryId===Wold`、continuation 新旧字段同值；CloudHost `workingDirectoryId===Wold` 且 `workspaceId` 仍是租户 resourceWorkspaceId；Workgroup `workingDirectoryId===Wold`、`workingDirectory.id===Wold`；成员 `worktreeMode` 读取归一为 `WORKING_DIRECTORY`；旧集合 Wold 经写操作后新集合 `workingdirectories` 出现同 `_id` 镜像（双写）；旧字段写操作同步新字段；不产生重复/丢关联 |
| API-WDC29 | 旧枚举 `WORKSPACE` 读取归一与 canonical 值回归（窗口边界） | 在既有工作组夹具中直写成员 `worktreeMode:'WORKSPACE'`，另一成员 `WORKING_DIRECTORY`；查询 GraphQL `workgroup(id){members{worktreeMode worktreeScope}}`；再经 `role_create` MCP 创建新成员分别传 `WORKING_DIRECTORY` 与旧 `WORKSPACE` 并检查其回执（`members_list` 返回不含 `worktreeMode`，不作枚举断言） | 存量 `WORKSPACE` 行 GraphQL `WorkgroupMember.worktreeMode` 输出 `WORKING_DIRECTORY`（值不再输出 `WORKSPACE`）；`WORKING_DIRECTORY` 行输出同值；MCP `role_create` 响应 `worktree_mode` 两种输入均输出 `'WORKING_DIRECTORY'`，不依赖 `members_list` 的成员详情；DB 写入按窗口开关允许为 `WORKING_DIRECTORY` 或 `WORKSPACE`，但任何 API/MCP 输出出现 `WORKSPACE` 必须失败；非法值仍被拒绝；无行为回归（HUMAN 不参与、`worktreeScope` 语义不变） |
| API-WDC30 | admin-api `云容器` 文案与错误码回归（需 `ADMIN_API_URL` 派生 base + `INTERNAL_API_TOKEN`） | 经 `adminInternalRequest('POST','/internal/billing/api-keys', { ownerType:'tenant', ownerId:<任意有效 ObjectId>, name:'wdc-key', scope:'cloud_host', cloudHostId:'not-a-valid-object-id' })` 调用 admin-api 内部 REST（Bearer `INTERNAL_API_TOKEN`）；另以缺少/非法 token 调同一路径；再调用 admin-api GraphQL 只读 billing/规格/模型配置查询（或 schema 描述只读查询）核对现行业务文案 | HTTP 400（路由层 `internal-billing.ts` 对非法 `cloudHostId` 预校验返回 `{error:'INVALID_BODY'}`；**代码事实**：`云容器 ID 非法` 由 `services/billing/api-key-service.ts` 校验抛出并仅在进入服务层失败时经 `internal-billing.ts` catch 映射，路由预校验保证非法 ObjectId 不穿透；该服务层文案由 admin-api 单测 T-WDC5 逐字断言 `云容器 ID 非法`、不再为 `云电脑 ID 非法`；本 API 用例同时断言响应体不出现旧称 `云电脑`/`云主机` 且错误码/鉴权语义零变化）；相关管理端可见文案/错误描述为 `云容器`/`容器运行时实例`；无鉴权/非法 token 返回 401；成功路径不修改历史账本；GraphQL 查询文案/结构与既有零回归 |
| API-WDC31 | CloudHost 默认工作目录缺失/空态与 `CloudHost.workspaceId` 租户映射回归 | 直写 H（`workingDirectoryId:null`，仅 `resourceWorkspaceId:tenantWs`）与 H3（`workingDirectoryId:W` 但无对应 WorkingDirectory 行）；查询 `cloudHost(id:H/H3)` | H: `workingDirectoryId===null`、`defaultWorkingDirectory===config 默认路径`（`/home/worker/workspace` 或配置值，非空字符串）、`hasDefaultWorkingDirectory===false`、旧别名 `defaultWorkspace` 同值、`workspaceId===tenantWs`；H3: `hasDefaultWorkingDirectory===false` 或实际派生按 `Boolean(workingDirectoryId)` 为 true 而路径 fallback 默认（按代码口径断言：`hasDefaultWorkingDirectory` 由字段非空派生、`defaultWorkingDirectory` 查不到路径时回退配置默认）；旧字段仅 `workspaceId` 的 H2 在旧数据 fallback 下被识别；无 errors |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **命名/别名叫契约失败**：canonical GraphQL/MCP 操作返回旧名或缺失 canonical 字段；旧 `@deprecated` 别名未映射同一数据/同 `_id`/同值；任何 API/MCP 输出仍返回 `worktreeMode='WORKSPACE'`（`WORKSPACE` 仅允许作为窗口期 DB 存储/输入兼容值，不得出现在 GraphQL/MCP 输出）。
2. **入参归一失败**：Required 组被改名的非空入参（`CreateSessionInput`、`ConfigureRepoWorkflowInput`、`InstantiateWorkflowInput`、`ContinueWorkflowInstanceInput`、`CreateWorkgroupInput`、`detectGitRepo`、`workingDirectoryWorktrees`/`workspaceWorktrees`、`initGitRepo`、`deleteWorktree`、`listHistorySessions`、`importHistorySessions`、`repoWorkflowTemplates`、`repoKnowledgeBases`、MCP `create_session`/`trigger_workflow`/三个 `instantiateWorkflowFrom*`）未按「恰好其一 / 同值幂等 / 冲突或缺失报 `BAD_USER_INPUT`（MCP `VALIDATION_ERROR`）」处理，或冲突/缺失请求产生任何业务文档落库/命令下发/归档副作用，或错误消息泄露 id 存在性；Optional 组（`workflowInstances`、`CloudHostIssuesLinkageInput`）两者皆缺失被误报 `BAD_USER_INPUT`（`workflowInstances` 应不按目录过滤；`CloudHostIssuesLinkageInput` 本地缺失应走服务层 `Working directory not found`/`WORKING_DIRECTORY_NOT_FOUND`），或冲突双传未报 `BAD_USER_INPUT`。
3. **租户/工作目录混淆或越权**：`workspaceId`/`resourceWorkspaceId` 被改成工作目录语义或反之；`workingDirectoryId` 被当作 PAT allowlist 对象或绕过服务层归属/可见性校验；跨用户/跨租户请求返回非预期存在性信息或产生任何数据/清理副作用；全局只读工作区写入未返回 `global workspace is read-only`/`READ_ONLY_WORKSPACE` 或产生副作用；未登录/无 PAT 未被拒绝。
4. **错误码/错误映射失败**：canonical GraphQL 工作目录错误未返回对应 `extensions.code`（`WORKING_DIRECTORY_ALREADY_EXISTS` / `WORKING_DIRECTORY_LIMIT_REACHED` / `WORKING_DIRECTORY_NOT_FOUND`）或文案不符合契约；旧别名路径未返回兼容旧消息（如适用）或丢失稳定 code；控制面 MCP 工作目录错误未映射 `WORKING_DIRECTORY_NOT_FOUND`/`working directory not found`，或租户工作区错误被错映射为 `WORKING_DIRECTORY_NOT_FOUND`/落入 `INTERNAL_ERROR`；`WORKSPACE_NOT_FOUND` 行为被改变。
5. **行为回归**：工作目录 CRUD/上限 10/重复路径/删除清空连带归档/`archiveImpact` 统计口径/Git 检测初始化/目录浏览/默认分支/Worktree 列表与删除/会话创建与历史导入/工作流配置实例化接续/工作组创建与读投影/CloudHost 默认目录/仓库知识库扫描与缓存任何可观察行为偏离本 spec 或既有合并主干基线；fake controller 未收到预期命令、事件顺序错误或收到额外非法命令。
6. **双写/旧数据 fallback 失败**：canonical 写入未同时写新旧集合/字段（或同 `_id` 缺失）、旧集合/旧字段/旧枚举历史行经 canonical 查询不可见/返回 null/报错、写操作后旧字段未双写、旧 GraphQL 别名操作不产生同 `_id` 新集合镜像；旧 Redis 缓存键无法 fallback 或新键未写入/未清旧键（refresh）。
7. **MCP schema/描述失败**：`tools/list` JSON Schema 未按窗口规则暴露新旧字段/`anyOf`/`required` 仍硬编码旧字段；旧 MCP 参数未兼容或新参未生效；工具描述/提示词资源残留禁用旧称或 `WORKSPACE` 作为唯一/推荐枚举；`WORKING_DIRECTORY_NOT_FOUND` 未出现在控制面错误映射。
8. **admin 文案/历史保护失败**：admin-api `云容器 ID 非法` 等文案未更新或破坏既有校验/错误码；历史账本/历史归档文档/用户自定义名称路径内容被测试或实现强制改写。
9. **测试自身失败**：未按 §3 独立用户/独立控制器/独立数据构造导致跨用例污染；`waitFor` 超时；用固定短 sleep 替代等待；缺失必需 env 时依赖用例未显式 skip 或静默通过；并行执行 `tests/api` 与 `tests/e2e` 导致共享服务假失败。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait ...`），不直接使用 Docker 命令；`tests/api` 串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行跑在同一套服务上（`tests/api/AGENTS.md` / `tests/e2e/AGENTS.md`）。重跑前按需重启 Aspire 并确认服务/数据库/Redis 状态。
- **隔离**：每个用例独立用户（`createFrontUser`）、独立 fake controller 名称/key、独立工作目录/会话/实例/组；禁止依赖前序用例遗留数据；需要承接的链路（创建→查询→写回）在单用例内完成。
- **事实源**：GraphQL/MCP 为被测接口，MongoDB 为持久化事实源（需 `MONGODB_URI` 的用例显式标注，缺失则 `it.skipIf(!HAS_MONGO)` 并在用例标题标注「(需 MONGODB_URI)」）；Redis 键断言需 `REDIS_URL`（缺失显式 skip 标注）。直写仅用于本文白名单：历史旧集合/旧字段/旧枚举行、CloudHost/知识库/团队工作区夹具、旧缓存键；禁止用直写业务新字段代替正常 API 写入来伪造通过。
- **不重复 mock 协议**：fake controller 与 MCP/PAT 工具链复用既有 support 文件;跨服务 fixture 与 controller-api/agent-api 共用同一真实形状；禁止各自 mock 出新协议字段制造假绿。
- **确定性**：用 `waitFor`/条件轮询等待状态、命令回执与缓存写入；不写固定短 sleep 作为通过条件；用例内断言要给出可读失败上下文（label/字段/实际值）；HTTP/GraphQL 断言携带错误体摘要便于定位。
- **敏感信息**：本 spec 不打印/断言完整 token、secret、请求体；PAT 仅使用创建响应内的临时 token 且不写入失败日志；测试输出遵循 `contracts/observability.md` 脱敏口径。
- **执行顺序**：建议 `API-WDC1~31` 按编号顺序运行便于定位，但每个用例必须可独立单独运行通过；`API-WDC30` 缺失 `ADMIN_API_URL` 或 `INTERNAL_API_TOKEN` 时显式 skip 并标注，不得静默通过；所有依赖 Mongoose 直连的用例在 `beforeAll` 明确连接/清理，用例间不留全局 DB 状态（独立用户隔离天然可重跑）。
- **通过标准**：本 spec 全部非 skip 用例通过（依赖 env 缺失造成的 skip 需在验收报告注明并补齐环境后复跑）；既有 `tests/api` 全量、前后端单测、L1 codegen/build 与 E2E smoke 回归通过；无上述 §5.1 任一失败判定命中。

## 6. 覆盖映射（计划验收对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| 工作目录 canonical 契约/旧别名/错误码（§3.1、§3.2.1） | API-WDC1~3、9~12 |
| 非空入参归一与 `BAD_USER_INPUT`（§3.1.4） | API-WDC4、6、8、13、16、18、20、21 |
| HomeOverview / Session / Workflow / Workgroup / CloudHost 读模型与双写 fallback | API-WDC5、7、14、15、17、28、29、31 |
| 知识库 host/查询/缓存键/错误（§3.2.1 repo-knowledge-bases） | API-WDC18 |
| 控制面 MCP 输出/输入/`WORKING_DIRECTORY_NOT_FOUND`（§3.2.1） | API-WDC19~20 |
| 工作流管理 MCP `instantiateWorkflowFrom*`（§3.2.1 admin-tools） | API-WDC21 |
| 工作组编排者 MCP `role_create.worktree_mode`（§3.2.1 platform-servers、worktree-mode） | API-WDC22 |
| 工具描述/提示词/工作流工作组术语（§3.2.1 admin-prompts/workgroup-prompts） | API-WDC23 |
| 权限/多租户/只读/未登录零副作用（提案 §3.3） | API-WDC24~27 |
| 旧集合/旧字段/旧枚举历史兼容（§4.2、§6） | API-WDC28~29 |
| admin-api 云容器文案（§3.2.2）与内部 REST 契约（代码事实校正） | API-WDC30（HTTP 层）+ 单测 T-WDC5（服务层 `云容器 ID 非法`） |
