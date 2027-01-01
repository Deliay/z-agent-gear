---
description: GitHub 联动创建工作流时名称直接使用 Issue 标题（Issue #947）后端 API 集成测试 spec——范围、环境、数据准备（真实本地 fake controller + 真实 GraphQL 建单 HUMAN 节点工作流 + 直写触发快照夹具）、API-ITN1~8 与可选 Webhook API-ITN-W1~W2 用例清单与断言、失败判定与执行纪律；覆盖正常标题与首节点输入/读模型、首尾空白与多语言符号、64/65/超长截断无省略号、空白/空标题兜底与兜底超长、同名 Issue 并存、触发快照与幂等唯一索引、手动/历史实例与重命名不回写、团队租户工作区与跨租户隔离、Webhook 快照/幂等/契约 400 不变
type: Permanent
tags: [工作流, GitHub Issue, 命名, API 测试]
---

# GitHub 联动创建工作流时名称直接使用 Issue 标题 - API 集成测试 Spec（spec-github-issue-workflow-title-api）

**功能名称**：GitHub Issue 联动工作流名称优化（Issue #947）
**关联 PRD**：[[../../product/draft/20270101-github-issue-workflow-title.md]]
**关联实现计划**：[[20270101-feat-github-issue-workflow-title.md]]
**关联技术提案**：[[../proposals/20270101-feat-github-issue-workflow-title.md]]
**关联 Issue**：[Deliay/z-agent-gear#947](https://github.com/Deliay/z-agent-gear/issues/947)
**Spec 版本**：v1.0
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-github-issue-workflow-title`
**主 PR**：[Deliay/z-agent-gear#978](https://github.com/Deliay/z-agent-gear/pull/978)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/60-工作流/00-上下文概览.md`（Issue 标签触发实例命名口径）与 `docs/knowledges/domain/60-工作流/01-聚合与实体.md`（`WorkflowInstance.name` 字段说明），已由上游提案同分支同步；测试规格不引入领域模型变更。

> 本 spec 是 [[20270101-feat-github-issue-workflow-title.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workflow-issue-trigger-name.test.ts` 落地 `API-ITN1~8` 与可选 `API-ITN-W1~W2`，夹具与 helper 收敛在 `tests/api/src/agent-api/workflow-issue-trigger-name-support.ts`。
> 契约口径以 `contracts/workflow.graphql` 与技术提案 §3~§5 为准；**本 spec 不引入契约/GraphQL/WS/DB 变更**。
> **不重复造协议 mock**：复用 `tests/api/src/agent-api/workflow-resource-scope-support.ts`（`createUser`/`createWorkspace`/`registerFakeController`/`gql`/`gqlRaw`/`gqlError`/`waitFor`/`getDb`/`oid`/`readWorkflowDoc`/`queryWorkflowInstance`/`listWorkflowInstances`/`homeWorkflowInstances`/`instantiateWorkflow`/`workflowInstantiateInput`/`deleteWorkflowInstance`/`renameWorkflowInstance`/`createTeamWorkspaceFixture`/`addTeamMember` 等）、`tests/api/src/agent-api/workflow-retry-restart-race-support.ts`（`cleanupRaceFixtures` 等）及 `tests/api/src/support/{front-users,workspace-fixtures}.ts`。本 spec 只新增本需求最薄 helper，不新增第二套 fake controller 协议。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| GitHub Issue 标签联动触发实例名称直接使用 Issue 标题（trim 后），不再含 `owner/repo#序号` 前缀；实例详情/列表/首页读模型一致；首个人类节点输入保持完整 | `IssuesTriggerRunner`（真实 1s 扫描推进）→ `workflowInstanceService.instantiate` → MongoDB `workflowinstances` / `issue_workflow_triggers`；GraphQL `workflowInstance` / `workflowInstances` / `homeOverview.workflowInstances`；黑板产物 | API-ITN1 |
| 首尾空白去除、内部空白与符号保留、多语言/emoji 标题不改写不报错 | 同上（触发记录 `issueTitle` 快照含首尾空白/多语言/符号） | API-ITN2 |
| 64 字符边界完整保留；65/100 字符截断为前 64 字符且不追加省略号、不阻断实例化；完整原始标题保留在触发快照与首节点输入 | 同上（多条触发记录） | API-ITN3 |
| 空字符串/纯空白标题兜底 `${repoFullName}#${issueNumber}`，兜底超长按 64 截断；异常历史数据仍创建实例且首节点输入保留来源/标题占位/链接/提交人/正文 | 直写异常/历史 `issue_workflow_triggers` 快照（空/纯空白 `issueTitle`）→ 真实 runner 扫描与实例化 | API-ITN4 |
| 不同 Issue 使用相同标题均可创建实例（不引入名称唯一性校验） | 两条不同 `issueId`/`issueNumber`、同名 `issueTitle` 的触发记录 | API-ITN5 |
| 触发幂等唯一索引不变；触发后标题编辑不回写已创建实例与首节点输入；触发快照不可变 | 同一幂等键重复写入 `issue_workflow_triggers` 被唯一索引拒绝；实例名称/输入保持不变 | API-ITN6 |
| 历史实例名称不被回填/重命名；手动实例化等其他入口名称口径不变；人工重命名仅改当前实例、不回写触发记录与首节点输入 | GraphQL `instantiateWorkflow`（BLANK/单 HUMAN 节点）、`renameWorkflowInstance`；直读实例/触发记录/黑板 | API-ITN7 |
| 团队租户工作区上下文下 Issue 触发命名与归属正确；跨租户不可见/不泄露 | `createTeamWorkspaceFixture` + `x-workspace-id` 团队上下文建 fake 控制器/工作区/模板/配置/联动/触发记录；另一独立租户用户查询 | API-ITN8 |
| 可选（需 `GITHUB_WEBHOOK_SECRET`）：签名 Webhook 创建触发记录（原始标题快照）→ runner 按新规则命名；重复投递幂等；白空/超长标题仍 400 `payload.invalid` detail `issue.title` | `POST /api/events/github/webhook`（`X-GitHub-Event: issues` + `X-Hub-Signature-256`） | API-ITN-W1、API-ITN-W2（可选组） |

### 1.2 不在本 spec 范围

- **命名纯函数穷举边界**（默认/自定义 `maxLength`、emoji 代理对截断的精确 JS `slice` 行为、`buildIssueNodeInput`/回评文案/URL 逐字回归）：由 `servers/agent-api/src/services/workflow/issues-prompts.test.ts` 单元测试锁定。
- **触发 runner 的 mock 单元测试**（`workflowInstanceService.instantiate` 入参 `name` 的正常/首尾空白/空白兜底/超长断言，`creationOrigin`/隔离模式不回归）：由 `servers/agent-api/src/services/workflow/issues-event-handler.runner.test.ts` 锁定。
- **Webhook 验签/载荷解析完整矩阵**（错误签名 401、非 JSON 400、不支持 action、缺失字段等）：由既有 `tests/api/src/agent-api/github-issues-webhook.test.ts`（T-GHI1~4）与本 spec 可选 W2（空白/超长标题 400）覆盖；真实 GitHub 标签同步与云电脑真实链路需 `GITHUB_TEST_REPO`/`CLOUD_HOST_CONTROLLER_ID`/`CLOUD_HOST_ISSUES_LABEL` 等外部环境，不在本 spec 核心组强制要求。
- **云容器真实 clone/worktree 与真实 GitHub API**：核心套件使用真实 `agent-api` + `controller-api` + fake controller（`isGitRepo:true`）走本地工作区准备与 Worktree 命令；不创建云电脑、不调用真实 GitHub API（无 GitHubAccount 时回评失败不阻断完成；断言不依赖回评成功）。
- **前端 L1/L2 与 E2E**：本需求无前端改动；由 `apps/agent-web`/`apps/admin-web` 既有回归与 `tests/e2e` 既有黄金路径（与 API 串行）覆盖，本 spec 不新增 UI 用例。
- **数据库 schema/索引/迁移/缓存/环境变量/日志字段变更断言**：本次无迁移、无新字段/索引/集合；由 `tests/api/src/agent-api/schema-index-invariants.test.ts` 与既有 API 回归确认；日志文本非 HTTP 契约，不在本 spec 逐条断言；不修改共享服务进程环境变量、不重启服务。
- **Bug/异常注入与性能基准**：不注入 runner/DB 故障；不测量延迟（纯函数 O(n) 无 I/O，无新增等待）。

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
pnpm --dir tests/api test src/agent-api/workflow-issue-trigger-name.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑前确认 Aspire 服务、Mongo、Redis 状态；不修改服务进程级环境变量。
- 每用例使用独立用户（`createUser`/`createFrontUser`，`INTERNAL_API_TOKEN` 缺失时 `assertRequiredEnv` 显式失败）、独立 fake controller、独立工作区/模板/配置/联动/触发记录与唯一后缀标签；禁止跨用例共享可变状态；每用例 `finally` 清理（顺序见 §3 表格下方「清理顺序」）；禁止 `db.dropDatabase()`、`syncIndexes`、删除非本用例数据。
- fake controller：`registerFakeController(user.token, tag, { isGitRepo: true })`；注册后 `createWorkspace(user.token, fake.controllerId, { git: true })` 同时设置 `defaultBranch='main'`（确保 runner 的 `resolveWorkingDirectoryDefaultBranch` 成功；其既有 `git:worktree:add` 回执使 `createWorkflowWorktree:true` 成功）。不启用 ACP 会话（单 HUMAN 节点工作流无 AI 启动需求；`acp:check` 由既有 fake 处理）。
- 触发驱动：**不依赖 shell/手动触发**。通过 `seedIssueTrigger` 直写 `issue_workflow_triggers`（`status:'PENDING_WORKSPACE'`）后，由真实 `agent-api` 的 `IssuesTriggerRunner`（启动扫描 + 1s 轮询）推进 `PENDING_WORKSPACE → PENDING_INSTANTIATE → PENDING_HUMAN_NODE → COMPLETED`；所有异步收敛统一 `waitFor` 轮询（500ms 间隔，超时 30s；多记录用例 60s 显式 `it(..., 60_000)`），**禁止以固定短 `sleep` 作为通过条件**；失败输出包含用例 ID、`trigger.status`/`failureReason`、`instance.name` 与目标字段。
- 回评不影响本 spec：测试用户无 `GitHubAccount`，`ensureComment` 的 `createIssueComment` 会快速抛 `repo not authorized` 并记录 `commentError`（最多 2 次尝试），随后 `completeHuman` 自动完成首 HUMAN 节点并进入 `COMPLETED`；本 spec 不断言回评成功或外部 GitHub 行为。
- 可选 Webhook 组：仅当 `GITHUB_WEBHOOK_SECRET` 非空时运行；否则整组 `describe.skipIf(!WEBHOOK_SECRET)` 显式跳过并在标题标注「(需 GITHUB_WEBHOOK_SECRET)」。Webhook URL 由 `API_URL` 去尾 `/graphql` 后拼接 `/api/events/github/webhook`；签名使用 `createHmac('sha256', secret).update(rawBody).digest('hex')` 前缀 `sha256=`。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | `agent-api` GraphQL 地址；缺省默认 `http://localhost:10001/graphql`；用于 GraphQL 与可选 Webhook 基础 URL |
| `CONTROLLER_API_URL` | 必需 | `controller-api` 基础地址（不带 `/graphql`/尾斜杠）；缺省默认 `http://localhost:35273`；fake controller 注册用 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户与团队租户 fixture（`/internal/tenants`）必填，缺失整套显式失败（复用 `assertRequiredEnv`） |
| `MONGODB_URI` | 必需 | 直写 `cloud_host_issues_linkages`/`issue_workflow_triggers` 夹具、直读 `issue_workflow_triggers`/`workflowinstances` 与验证索引；缺失整套显式失败或按 `it.skipIf(!HAS_MONGO)` 标注（建议整套 required） |
| `REDIS_URL` | 不需要（本套件直接连接） | 服务与 fake controller 连接 Redis 由 Aspire 注入；本套件不直接断言 Redis 频道/键，不要求测试进程配置 `REDIS_URL` |
| `GITHUB_WEBHOOK_SECRET` | 可选（仅 W1~W2） | 缺失时可选 Webhook 组显式 `skipIf` 并标注，不静默假绿 |
| `GITHUB_TEST_REPO` / `CLOUD_HOST_ISSUES_LABEL` / `CLOUD_HOST_CONTROLLER_ID` / `GITHUB_API_BASE` / `CREDENTIAL_ENCRYPTION_KEY` / `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` / `CLOUD_CONTROLLER_URL` / `HARNESS_ENABLED` | 不需要 | 本 spec 不依赖真实 GitHub App/仓库/云电脑/管理员/凭据加密/云容器 harness |
| 新增服务环境变量 | 无 | 本次无新增/修改环境变量；使用服务默认行为 |

### 2.3 helpers（新增于 `workflow-issue-trigger-name-support.ts`，复用既有 support）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `createUser` / `createFrontUser` / `getDb` / `oid` / `gql` / `gqlRaw` / `gqlError` / `waitFor` / `assertRequiredEnv`（复用） | 独立用户、Mongo 连接/ID、GraphQL 请求与错误断言、轮询收敛；`createFrontUser` 见 `support/front-users.ts` | 全部 |
| `registerFakeController` / `createWorkspace`（复用） | 注册本地 fake 控制器（`isGitRepo:true`，`git:check`/`git:worktree:*`/`acp:check` 既有回执）；`createWorkspace(token, controllerId, { git:true, workspaceIdHeader? })` 经 GraphQL 建工作区并 `setWorkspaceDefaultBranch` 为 `main` | 全部核心用例 |
| `createTeamWorkspaceFixture` / `addTeamMember`（复用） | 创建团队租户/全局工作区/团队工作区并加入成员；配合 `x-workspace-id` 头注册 fake 控制器、建工作区、建模板/配置 | API-ITN8 |
| `setupIssueTriggerWorkflow(token, controllerId, opts)`（新增薄封装） | 经 GraphQL `createWorkflowTemplate`（单 HUMAN 节点：`nodeKey:'input', name:'需求输入', stage:'默认阶段', dependsOn:[], requiresWorktree:false`）+ `configureWorkflow`（`preferredIsolationMode:'SHARED'`、无 AI 节点避免 ACP 能力依赖）创建已配置工作流；返回 `{ templateId, configuredWorkflowId }`；支持 `headers` 走团队工作区上下文；清理时删除模板/配置 | 全部核心用例（模板/配置为真实 API 创建） |
| `seedIssueTrigger(fixture, overrides)`（新增薄封装） | 直写 `cloud_host_issues_linkages`（`userId`/`tenantId`/`controllerId`、`workingDirectoryId`/`controllerWorkspaceId` 均指向 `workspaceId`、`repoFullNames:[repoFullName]`、`labelName`/`labelNameLower`、`configuredWorkflowId`）与 `issue_workflow_triggers`（`userId`/`tenantId`/`controllerId`、快照字段 `repoFullName`/`issueId`/`issueNumber`/`issueTitle` 原样允许空白或空串/`issueUrl`/`issueAuthor`/`issueBody`/`linkageId`/`configuredWorkflowId`/`labelName`/`status:'PENDING_WORKSPACE'`/`workingDirectoryId`/`workspaceId`/时间戳） | 全部核心用例；空白/空标题兜底与历史异常夹具的唯一构造入口 |
| `waitTriggerCompleted(triggerId, timeoutMs = 30_000)`（新增） | 轮询 `issue_workflow_triggers` 直到 `status==='COMPLETED'` 且 `workflowInstanceId` 非空；若 `status==='FAILED'` 立即抛出带 `failureReason` 的错误 | 全部核心用例 |
| `readTriggerDoc(triggerId)` / `readInstanceByTrigger(trigger)` / `readArtifactInput(instanceId, nodeKey='input')`（新增薄封装） | 直读触发记录/实例文档；从实例 `blackboard` 取键 `${humanNodeId}-需求输入-产物-输入` 的文本 | 全部核心用例 |
| `buildIssueInputExpectation({ repoFullName, issueNumber, issueTitle, issueUrl, issueAuthor, issueBody })`（新增） | 按 `buildIssueNodeInput` 格式生成期望文本：`来源：GitHub Issue {repo}#{number}\n标题：{原始 issueTitle}\n链接：{issueUrl}\n提交人：{author || '未知'}\n\n{body ?? ''}` | API-ITN1~4、7（首节点输入逐字断言） |
| `instantiateWorkflow` / `workflowInstantiateInput` / `queryWorkflowInstance` / `queryWorkflowInstanceRequest`（支持 headers）/ `listWorkflowInstances` / `homeWorkflowInstances` / `deleteWorkflowInstance` / `renameWorkflowInstance` / `readWorkflowDoc`（复用） | GraphQL 手动实例化（BLANK/单 HUMAN 节点/`isolationMode:'SHARED'`）、实例详情/列表/首页读模型（含 `id name nodes blackboard`）、带 `x-workspace-id` 头的团队详情查询、软删、重命名、Mongo 实例文档直读 | API-ITN1~8 |
| `queryWorkflowInstanceRequest`（复用 `workflow-retry-restart-race-support.ts`） | 发起 GraphQL `workflowInstance(id)`（`id name currentNodeNames nodes {...}`），支持 `headers` 传 `x-workspace-id`；返回 `{ instance, errors }` | API-ITN8（团队工作区查询与跨租户不可见断言） |
| `cleanupRaceFixtures` / `cleanupIssueTriggerFixtures`（复用 + 新增） | 先删除本用例 `issue_workflow_triggers`（避免 runner 继续扫描）与 `cloud_host_issues_linkages`/`configuredworkflows`/`workflowtemplates`（按本用例 id/controllerId），断开 fake controller 并调用既有 `cleanupRaceFixtures` 清理实例/会话/控制器/Keys/工作区/租户（团队用例传 `tenantIds`） | 全部；`finally` 执行 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`（预期错误用 `gqlError`）；MongoDB 为持久化事实源，GraphQL 为对外读契约；测试失败输出仅含用例 ID、状态码、错误摘要、非敏感 ID 与目标字段值；不打印/断言完整 token、Authorization、凭据或请求体全文。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 用户 + 个人全局工作区 + 本地 fake 控制器 + Git 工作区 | `user = await createUser()`；`fake = await registerFakeController(user.token, tag, { isGitRepo:true })`；`workspaceId = await createWorkspace(user.token, fake.controllerId, { git:true })` | 全部核心用例；每用例独立 user/fake/workspace；`git:true` 设置 `defaultBranch='main'` 避免 runner 因默认分支解析失败 `FAILED`（代码事实 F2/F5/F6） |
| F2 | 单 HUMAN 节点已配置工作流 | `setupIssueTriggerWorkflow`：GraphQL `createWorkflowTemplate`（单 HUMAN 节点 `input`/`需求输入`）+ `configureWorkflow`（`preferredIsolationMode:'SHARED'`，无 AI 节点）；返回 template/configured workflow id | 全部核心用例；模板/配置由真实 API 创建；`SHARED` 避免额外 ResourceScope 收尾；清理删除本用例模板/配置 |
| F3 | 联动配置 + 触发记录快照 | `seedIssueTrigger` 直写 `cloud_host_issues_linkages`（`workingDirectoryId`/`controllerWorkspaceId=workspaceId`、`repoFullNames:[repo]`、`labelNameLower`、`configuredWorkflowId`、`userId`/`tenantId`）与 `issue_workflow_triggers`（`status:'PENDING_WORKSPACE'`、`issueTitle` 原始快照、`issueId`/`issueNumber`/`repoFullName`/`issueUrl`/`issueAuthor`/`issueBody`/`linkageId`/`configuredWorkflowId`/`workingDirectoryId`/`workspaceId`、`createdAt`/`updatedAt`） | 全部核心用例；`issue_workflow_triggers` 用 Mongo 原生 `insertOne`（异常/历史夹具可写空白/空字符串 `issueTitle`，绕过 Mongoose required 与 webhook 校验）；真实 `IssuesTriggerRunner` 1s 扫描驱动后续状态机 |
| F4 | 触发记录状态/实例观测 | `waitTriggerCompleted` 轮询 `issue_workflow_triggers.status`/`workflowInstanceId`；随后 `readWorkflowDoc` 读 `name`/`nodes`/`blackboard`/`workflowWorktreePath`/`workflowWorktreeBranch`/`resourceWorkspaceId`/`tenantId`；GraphQL `workflowInstance`（含 `name`/`blackboard`/`nodes`）、`workflowInstances(workspaceId)`、`homeOverview.workflowInstances` | 全部；runner 推进需经过几个 1s 扫描周期，统一 `waitFor` 30s（多记录 60s 用例超时） |
| F5 | 自定义/超长/空白标题参数化夹具 | 覆盖正常标题、首尾空白、内部空白/符号、中文/emoji、恰好 64、65、100、`''`、`'   \t\n  '`、超长兜底（`repoFullName` 64 字符 + `#issueNumber`）；`seedIssueTrigger` 为每条分配唯一 `issueId`/`issueNumber`/`labelName` | API-ITN1~5；同一用例可复用同一 configured workflow/workspace（仅触发记录不同） |
| F6 | 手动/历史实例夹具 | `instantiateWorkflow`（BLANK、单 HUMAN 节点、`isolationMode:'SHARED'`、`createWorkflowWorktree:false`）分别创建 `name:'手工作业-保持原名'` 与旧格式 `name:'acme/demo#42 旧标题'` 实例；再用 `seedIssueTrigger` 创建新 Issue 触发记录；用 `renameWorkflowInstance` 验证改名不回写 | API-ITN7；均走真实 GraphQL；不直接插 `workflowinstances` |
| F7 | 团队租户工作区夹具 | `userA = createUser()`；`team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin')`；`headers = {'x-workspace-id': team.workspaceId}`；`fake = await registerFakeController(userA.token, tag, {isGitRepo:true, workspaceIdHeader:team.workspaceId})`；`workspaceId = await createWorkspace(userA.token, fake.controllerId, {git:true, workspaceIdHeader:team.workspaceId})`；`setupIssueTriggerWorkflow(...,{headers})`；`seedIssueTrigger` 写 `tenantId: team.tenantId`、`userId: userA.userId`、`controllerId/workspaceId`；另一独立用户 `userB = createUser()` 跨租户查询 | API-ITN8；清理传 `tenantIds:[team.tenantId]`；不伪造租户字段 |
| F8 | 可选 Webhook 夹具 | 独立 user/fake/workspace/workflow 同 F1/F2；`seed` 仅写 `cloud_host_issues_linkages`（不预写触发记录）；构造 signed issues payload（`action:'labeled'`、`issue.id`/`number`/`title`/`body`/`html_url`/`user`/`labels`、`repository.full_name`、`sender`）；按 `API_URL` 推导 URL POST | API-ITN-W1/W2；需 `GITHUB_WEBHOOK_SECRET`；缺失时显式 skip |

> 清理顺序（`finally`，禁止跳过）：① 删除本用例创建的 `issue_workflow_triggers`（按 `triggerIds`/`controllerId`，防止 runner 继续扫描）；② 删除本用例 `cloud_host_issues_linkages`、`configuredworkflows`、`workflowtemplates`（按 id/controllerId）；③ 断开 fake controller；④ 调用既有 `cleanupRaceFixtures`/`cleanupFixtures` 清理实例（优先先 `deleteWorkflowInstance` 再从 DB 清理）、会话、控制器 Key/控制器、工作区、团队租户成员/租户；⑤ 清理失败输出上下文但不掩盖主断言失败；禁止删除非本用例文档；禁止清理共享全局配置/管理员/其他用户数据。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**GitHub Issue 标签联动新实例 `WorkflowInstance.name` 一律等于 `issueTitle.trim()`；大于 64 字符时等于去空白后前 64 个 UTF-16 码元且无省略号；标题为空/纯空白时等于 `${repoFullName}#${issueNumber}`（同样按 64 截断）；正常路径不出现 `repo#number` 前缀；首个人类节点输入保持既有完整格式；触发快照/幂等/历史实例/其他入口/人工重命名语义不变；无 GraphQL/DB 结构变更与跨租户泄露**。

### 4.1 正常标题、首节点输入与读模型（API-ITN1）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN1 | 正常 Issue 标题触发：实例名称为标题主体，详情/列表/首页展示一致，首人类节点输入与下游派生不回归 | ① 建 F1/F2；② `seedIssueTrigger`：`repoFullName:'acme/demo'`、`issueNumber:42`、`issueId:'900001'`、`issueTitle:'修复登录跳转问题'`、`issueUrl:'https://github.com/acme/demo/issues/42'`、`issueAuthor:'octocat'`、`issueBody:'复现步骤...'`、`labelName:'start-dev'`；③ `waitTriggerCompleted(triggerId)`；④ `readTriggerDoc`、`readWorkflowDoc(instanceId)`、`queryWorkflowInstance(user.token, instanceId)`、`listWorkflowInstances(user.token, {workspaceId, first:20})`、`homeWorkflowInstances(user.token)`；⑤ `readArtifactInput(instanceId)` | ③ 触发记录 `status==='COMPLETED'`、`workflowInstanceId` 非空、`failureReason` 为空；④ 实例 `name==='修复登录跳转问题'`，≠`acme/demo#42 修复登录跳转问题`，不包含 `'acme/demo#42'` 前缀；GraphQL `workflowInstance.name`、`workflowInstances.items` 中对应项 `name`、`homeOverview.workflowInstances` 中对应项 `name` 三者逐字一致；触发记录 `issueTitle==='修复登录跳转问题'`（快照原样）；实例已创建（含 `workflowWorktreePath`/`workflowWorktreeBranch` 非空，确认 Worktree 派生链路未因新名称失败）；⑤ 首 HUMAN 节点（`nodeKey==='input'`）`status==='DONE'`，黑板键 `${node.nodeId}-需求输入-产物-输入` 值逐字等于 `buildIssueInputExpectation({repoFullName:'acme/demo',issueNumber:42,issueTitle:'修复登录跳转问题',issueUrl:'https://github.com/acme/demo/issues/42',issueAuthor:'octocat',issueBody:'复现步骤...'})`（含 `来源：GitHub Issue acme/demo#42`、`标题：修复登录跳转问题`、链接、提交人、空行、正文）；GraphQL `blackboard` 对应键值一致；无 GraphQL errors |

### 4.2 首尾空白 trim 与内部字符保留（API-ITN2）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN2 | 标题首尾空白去除，内部空白/符号/多语言/emoji 保留 | 同一用例同一用户/工作区/配置下 `seedIssueTrigger` 两条：① `issueId:'900002'`, `issueNumber:43`, `issueTitle:'  修复 登录 #47: [API] & 边界  '`；② `issueId:'900003'`, `issueNumber:44`, `issueTitle:'修复 🚀 登录（边界）'`；分别 `waitTriggerCompleted`，读取触发/实例/输入 | ① 实例 `name==='修复 登录 #47: [API] & 边界'`（首尾空白去除，内部空格与 `#47: [API] &` 保留，无 `acme/demo#43` 前缀）；触发记录 `issueTitle` 仍为原始带首尾空白字符串；首节点输入 `标题：` 行使用原始快照（逐字断言完整期望文本）；② 实例 `name==='修复 🚀 登录（边界）'`（emoji/中文/全角括号保留，不报错、不 Failed）；两条触发均 `COMPLETED`、实例 ID 不同；GraphQL 详情 `name` 与 DB 一致 |

### 4.3 64/65/超长边界截断（API-ITN3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN3 | 去空白后 64 字符完整保留；65/100 字符截断为前 64 且不追加省略号、不阻断实例化；完整标题保留在输入快照 | 同一用户/工作区/配置下 `seedIssueTrigger` 三条：① `exact64 = 'a'.repeat(60)+'1234'`（64 字符），`issueTitle: exact64`；② `over65 = 'b'.repeat(65)`，`issueTitle: over65`；③ `paddedLong = '  ' + '长'.repeat(100) + '  '`，`issueTitle: paddedLong`；分别 `waitTriggerCompleted` 并读取实例/输入；设置用例超时 60s | ① 实例 `name===exact64`，`name.length===64`；② `name.length===64`，`name===over65.slice(0,64)`，不以 `…` 或 `...` 结尾，不包含 `acme/demo#` 前缀；③ `name.length===64`，`name===paddedLong.trim().slice(0,64)`，不包含原始首尾空格；三条触发均 `COMPLETED` 非 `FAILED`，实例全部创建成功；各自黑板输入 `标题：` 行为完整原始 `issueTitle`（含 65/100 字符与首尾空白），证明完整标题仍保留在首节点输入；GraphQL 详情 `name` 与 DB 一致 |

### 4.4 空白/空标题兜底（API-ITN4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN4 | 异常/历史空标题与纯空白标题回退 `${repoFullName}#${issueNumber}`；兜底超长按 64 截断；实例化成功且输入保留来源等字段 | 同一用户/工作区/配置下经 `seedIssueTrigger`（Mongo 原生写入绕过 Mongoose/webhook 校验）三条：① `issueTitle:'   \t\n  '`, `repoFullName:'owner/repo'`, `issueNumber:123`, `issueId:'900004'`；② `issueTitle:''`, `repoFullName:'Deliay/z-agent-gear'`, `issueNumber:7`, `issueId:'900005'`, `issueAuthor:'alice'`, `issueBody:'正文'`, `issueUrl:'https://github.com/Deliay/z-agent-gear/issues/7'`；③ `issueTitle:'  '`, `repoFullName:'a'.repeat(31)+'/'+'b'.repeat(32)`（64 字符）, `issueNumber:123456`, `issueId:'900006'`；分别 `waitTriggerCompleted` 并读取实例/输入；设置用例超时 60s | ① 实例 `name==='owner/repo#123'`，不等于 `'owner/repo#123 '`；② 实例 `name==='Deliay/z-agent-gear#7'`，实例成功创建、触发 `COMPLETED`；首节点输入逐字包含 `来源：GitHub Issue Deliay/z-agent-gear#7`、`标题：`（空标题行）、链接、`提交人：alice`、空行、`正文`；③ `fallback = `${repo}#${123456}`.trim()`，`name.length===64` 且 `name===fallback.slice(0,64)`，不以省略号结尾；三条均无 `FAILED`/无 GraphQL errors；正常标题用例（ITN1~3）不触发兜底（名称中不出现 `repo#number` 前缀） |

### 4.5 同名 Issue 并存与无唯一性约束（API-ITN5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN5 | 不同 Issue 使用相同标题均可创建实例，不因重名被拒绝 | 同一用户/工作区/配置下 `seedIssueTrigger` 两条：`repoFullName:'acme/demo'`、`issueTitle:'同名任务标题'`、`issueId:'900007'`/`issueNumber:51` 与 `issueId:'900008'`/`issueNumber:52`；分别 `waitTriggerCompleted` 并读取实例/GraphQL 列表 | 两条触发均 `COMPLETED`，`workflowInstanceId` 非空且互不相同；两个实例 DB `name` 均为 `'同名任务标题'`；GraphQL `workflowInstance` 分别返回同名实例且 ID 不同；`listWorkflowInstances(workspaceId)` 同时包含两个同名实例；无 GraphQL errors、无 `FAILED`；证明未引入实例名称唯一性校验 |

### 4.6 触发快照不可变与幂等（API-ITN6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN6 | 触发后 Issue 标题编辑不回写已创建实例/输入；重复触发仍由唯一索引幂等拒绝 | ① `seedIssueTrigger`：`issueId:'900009'`, `issueNumber:61`, `issueTitle:'原始标题快照'`；`waitTriggerCompleted`，记录 `instanceId`、实例 `name`、触发 `issueTitle`、输入文本；② 用相同 `controllerId`/`repoFullName`/`labelName`/`issueId`/`linkageId` 但 `issueTitle:'GitHub 上编辑后的新标题'` 再 `insertOne` 一条 `issue_workflow_triggers`，捕获错误；③ 等待 3s/再轮询一次（确认无迟到实例化），重读实例、触发记录、输入文本与 `workflowinstances` 计数 | ② 第二次插入被唯一索引拒绝（`code===11000`）；`issue_workflow_triggers` 中该 `issueId` 仅 1 条；③ `workflowinstances` 中该 controller 仅 1 个实例（无重复触发创建）；实例 `name` 仍为 `'原始标题快照'`；触发记录 `issueTitle` 仍为 `'原始标题快照'`；首节点输入仍包含 `标题：原始标题快照`；GraphQL `workflowInstance.name` 未变；无 `FAILED`/无未处理异常 |

### 4.7 历史实例、手动入口与重命名边界（API-ITN7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN7 | 手动实例化名称口径不变；历史旧格式实例不被回填/重命名；人工重命名仅改当前实例，不回写触发记录与首节点输入 | ① 用 GraphQL `instantiateWorkflow`（BLANK、单 HUMAN 节点、`isolationMode:'SHARED'`、`createWorkflowWorktree:false`）创建手动实例 `name:'手工作业-保持原名'` 与历史旧格式实例 `name:'acme/demo#42 旧标题'`；记录两者 ID/name；② `seedIssueTrigger`：`repoFullName:'acme/demo'`、`issueNumber:42`、`issueTitle:'新标题'`、`issueId:'900010'`，`waitTriggerCompleted`；③ 对新实例调用 `renameWorkflowInstance(user.token, newInstanceId, '  用户重命名  ')`；读取新实例/旧实例/触发记录/黑板输入；④（可选边界）用 `gqlError` 调用 `renameWorkflowInstance(user.token, newInstanceId, 'x'.repeat(65))` | ① 两个手动实例 `name` 分别逐字为 `'手工作业-保持原名'` 与 `'acme/demo#42 旧标题'`（手动入口不套用 Issue 命名规则、不 trim 改写）；② 新实例 `name==='新标题'`，无 `acme/demo#42 ` 前缀；旧历史实例仍为 `'acme/demo#42 旧标题'`（不因新触发/新规则被批量改写或回填）；③ 重命名后新实例 `name==='用户重命名'`（trim 1~64 既有行为），触发记录 `issueTitle` 仍为 `'新标题'`，首节点输入仍包含 `标题：新标题`（不回写触发记录/输入），旧历史实例不变；④ 65 字符改名仍返回既有 `invalid workflow name` 错误且实例名称保持 `'用户重命名'`（既有改名校验零回归） |

### 4.8 团队租户工作区与跨租户隔离（API-ITN8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN8 | 团队租户工作区上下文下 Issue 触发命名成功，归属正确，跨租户不可见 | ① 建 F7（团队租户 userA + `x-workspace-id` fake 控制器/工作区/模板/配置）；② `seedIssueTrigger`：`tenantId: team.tenantId`、`userId: userA.userId`、`workspaceId`、`issueTitle:'团队工作区联动标题'`、`issueId:'900011'`、`issueNumber:71`；`waitTriggerCompleted`；③ 用 userA token + `x-workspace-id: team.workspaceId` 调用 `queryWorkflowInstanceRequest(userA.token, instanceId, headers)`（GraphQL `workflowInstance` 含 `id name`/节点）与 `readWorkflowDoc`；④ 用独立用户 `userB = createUser()`（不同租户）调用 `queryWorkflowInstanceRequest(userB.token, instanceId)` 查询同一实例（无团队头） | ② 触发 `COMPLETED`（无 `workspace not found`/权限错误/未处理异常）；实例 `name==='团队工作区联动标题'`，首节点输入包含 `来源：GitHub Issue ...`/`标题：团队工作区联动标题`；③ 实例 `resourceWorkspaceId` 为 `team.workspaceId`、`tenantId` 为 `team.tenantId`、`userId` 为 `userA.userId`；触发记录 `tenantId` 为 `team.tenantId`；GraphQL 带团队工作区头查询返回实例且 `name` 正确；④ userB 查询该实例返回 `null`/不可见（或既有统一无权限错误），不泄露实例名称、触发记录或黑板输入；无 `Cannot return null`/内部错误 |

### 4.9 可选 Webhook 契约与快照（API-ITN-W1~W2，需 `GITHUB_WEBHOOK_SECRET`）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-ITN-W1 | 签名 `issues/labeled` Webhook 创建触发记录（原始标题快照）→ runner 按新规则命名；重复投递幂等；超长标题走同一规则 | ① 建 F8：user/fake/workspace/单 HUMAN 节点配置；直写 `cloud_host_issues_linkages`（含唯一 `labelName`、`repoFullNames:[repo]`、`workingDirectoryId`/`controllerWorkspaceId`）；② 构造 signed payload：`action:'labeled'`、`issue.id:910001`、`number:81`、`title:'  Webhook 标题  '`、`body:'正文'`、`html_url`、`user:{login:'octocat'}`、`labels:[{name:labelName}]`、`repository.full_name: repo`、`sender`；POST，记录响应；③ 轮询触发记录（按 controllerId/issueId）至 `COMPLETED`，读实例/输入；④ 重发同一 payload；⑤ 再构造 `issue.id:910002`、`number:82`、`title:'w'.repeat(80)` 的新 payload POST 并轮询完成 | ② HTTP 200，`handled===true`、`results[0].action==='CREATE_TRIGGER'`；③ 实例 `name==='Webhook 标题'`（trim 后）；触发记录 `issueTitle` 仍为 `'  Webhook 标题  '`（原始快照）；首节点输入含原始标题快照；④ 重发返回 `handled===false` 且 `results[0].reason==='ALREADY_TRIGGERED'`（或等价既有幂等响应），触发记录仍 1 条、实例仍 1 个且名称不变；⑤ 第二个 Issue 响应 `CREATE_TRIGGER`，实例 `name.length===64` 且 `name===` 80 字符标题前 64 字符、无省略号、无 `FAILED` |
| API-ITN-W2 | Webhook 标题校验契约不变：纯空白或超过 256 字符仍 400 `payload.invalid` / `issue.title`，不产生触发记录 | 使用 F8 已存在的联动配置/仓库/标签；构造 `action:'labeled'` payload：① `issue.id:910003`、`title:'   \t  '`；② `issue.id:910004`、`title:'x'.repeat(257)`；分别签名 POST；查询 `issue_workflow_triggers` 中对应 `issueId` | 两次 POST 均返回 HTTP 400，响应体 `{error:'payload.invalid', detail:'issue.title'}`；`issue_workflow_triggers` 中对应 `issueId` 均为 0 条（空白标题兜底仅面向异常/历史记录，不改变 webhook 输入契约）；无 GraphQL/服务端未处理错误 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **命名结果失败**：正常标题实例名仍含 `repo#number` 前缀或不是 `issueTitle.trim()`；首尾空白未去除或内部空白/符号/多语言/emoji 被改写；去空白后 ≤64 字符未完整保留；>64 字符未截断为前 64 个 UTF-16 码元、出现省略号（`…`/`...`）或实例化 `FAILED`；空/纯空白标题未回退 `${repoFullName}#${issueNumber}`（或回退后未按 64 截断）；DB `workflowinstances.name` 与 GraphQL `workflowInstance.name`/列表/首页不一致。
2. **首节点输入/链路回归**：首 HUMAN 节点输入缺失或格式改变（来源/标题/链接/提交人/正文任一缺失）、被错误截断或丢失原始标题；触发记录 `issueTitle` 快照被 trim/改写/覆盖；触发未完成（`PENDING_*` 超时或 `FAILED`）；同一 Issue 重复触发被创建出第二个实例；同一标题的不同 Issue 被拒绝或去重；回评失败导致实例化未完成（应 `COMPLETED` 且仅记录 `commentError`，不阻断）。
3. **快照/幂等/历史/入口失败**：重复幂等键插入未被唯一索引拒绝或重复实例化；触发后编辑标题（以重复触发/更新尝试模拟）改变了已创建实例名称、触发快照或首节点输入；历史旧格式实例名称被改写/回填；手动实例化名称被套用 Issue 命名规则或被 trim/改写；`renameWorkflowInstance` 改写了触发记录/首节点输入；65 字符改名未返回既有 `invalid workflow name`。
4. **多租户/隔离失败**：团队工作区触发回调出现 `workspace not found`/租户错配/`resourceWorkspaceId`/`tenantId` 归属错误；另一独立租户用户能看到实例/名称/输入；GraphQL 返回 `Cannot return null` 或内部错误；跨实例/跨用户写入或清理误删非本用例数据。
5. **Webhook 契约失败（W1~W2）**：签名 Webhook 未创建触发记录或未按新规则命名；重复投递未返回 `ALREADY_TRIGGERED`/仍未幂等；空白或 >256 标题未被 400 `payload.invalid`/`issue.title` 拒绝或产生了触发记录；修改了 webhook 载荷校验/响应契约。
6. **契约/结构失败**：GraphQL schema/字段/枚举/输入/错误码新增/删除/改名；`WorkflowInstance.name` 类型或 1~64 语义改变；新增/修改 DB 集合/字段/索引/迁移（`issue_workflow_triggers`/`workflowinstances` 结构或 `uniq_issue_workflow_trigger` 变化）；修改前端/其他服务/环境变量/日志字段（预期零改动）。
7. **测试纪律失败**：未使用独立用户/唯一后缀导致跨用例污染；`finally` 未清理本用例触发记录/联动/模板/配置/实例/控制器/工作区/租户或误删共享数据；使用固定短 `sleep` 作为通过条件而非 `waitFor`；未显式 `skipIf` 标注可选环境（`GITHUB_WEBHOOK_SECRET`/`MONGODB_URI`）；修改/重启共享服务或注入测试专用 env；`tests/api` 与 `tests/e2e` 并行执行造成假失败；弱化/删除既有断言或修改既有测试冒充通过；超出直写白名单直接改业务正常状态（如直接写 `workflowinstances.name` 冒充触发结果、直接写触发记录 `status:'COMPLETED'` 跳过 runner、直接写节点/黑板代替真实流程）。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism:false`），禁止与 `tests/e2e` 并行同一套服务；不修改/重启共享服务、不注入测试服务 env；重跑前确认 Aspire 服务与 Mongo/Redis 就绪。
- **隔离**：每用例独立 `createUser`、独立 fake controller/工作区/模板/配置/联动/触发记录与唯一 `labelName`/issue 标识；承接链路（seed 触发记录 → runner 扫描 → 实例化 → 首 HUMAN 自动完成 → 读取/重命名/清理）在单用例内完成；`finally` 按 §3 表格下方「清理顺序」执行；不用固定共享实例/触发器；清理失败输出上下文但不掩盖主断言失败。
- **事实源**：GraphQL 为对外接口事实源；MongoDB `issue_workflow_triggers`/`workflowinstances`/`cloud_host_issues_linkages` 为持久化事实源；状态收敛与名称断言同时校验两者一致。
- **直写白名单**：仅允许：① 独立用户/团队租户与成员 helper；② 经 `seedIssueTrigger` 直写 `cloud_host_issues_linkages` 与 `issue_workflow_triggers` 夹具（含空白/空标题异常历史快照与异常/历史测试所需字段，注释说明模拟语义；**不得写 `status:'COMPLETED'` 跳过 runner、不得直接写 `workflowinstances.name`**）；③ API-ITN6 尝试重复插入触发记录验证唯一索引；④ 读取事实源与清理本用例数据；⑤ 可选 Webhook 仅通过真实 HTTP 端点创建正常触发记录。**禁止直插节点/直接改节点状态、直接写黑板冒充输入、直接写 `workflowinstances` 冒充实例化结果**。
- **确定性**：异步收敛统一 `waitFor`（轮询 500ms，失败输出用例 ID、触发状态/`failureReason`、实例 ID/名称、目标字段与黑板输入快照）；runner 1s 扫描周期导致多触发器用例收敛约数秒，用例超时设为 30s（单条）/60s（多条）足够；时间相关断言仅用有界等待与最终状态，不依赖精确毫秒；Webhook 组仅在 `GITHUB_WEBHOOK_SECRET` 存在时运行并显式标注；不修改服务进程 env、不依赖真实 GitHub/云电脑。
- **敏感信息**：不打印/断言完整 token、Authorization、请求体全文、凭据或用户正文之外的敏感数据；失败输出仅含状态码、错误摘要、非敏感 ID 与目标字段值。
- **执行顺序**：按 `API-ITN1~8` 再可选 `API-ITN-W1~W2` 组织便于定位，但每个用例可独立单独运行；实现阶段按本 spec 落地用例与 support（可先对未实现版本确认名称断言 RED，禁止放宽断言），修复后全部非 skip 用例通过；最后串行执行既有 `tests/api` Issue/工作流/多租户/索引回归（禁止与 E2E 并行）；既有 E2E 另行串行执行。

## 6. 覆盖映射（实现计划对照）

| 实现计划任务 | 本 spec 用例 |
|---|---|
| `servers/agent-api/src/services/workflow/issues-prompts.ts` 命名纯函数（计划 §3.2.1、裁决 C1/C4） | 纯函数穷举细节由 `issues-prompts.test.ts` 锁定；本 spec 通过 API-ITN1~4（正常/首尾空白/64/65/100/空白/空标题/兜底超长）端到端验证可观察结果；API-ITN2 覆盖 emoji/多语言/符号不改写 |
| `issues-event-handler.runner.test.ts` 补 `instantiate` `name` 断言（计划 §3.2.1、C2） | runner 内部入参断言由该单测锁定；本 spec 通过 API-ITN1~4 验证 trigger → runner → 实例化全链路结果与快照语义 |
| `issues-event-handler.ts` 唯一调用点与首节点输入/幂等/回评零回归（计划 §3.2.1、F2/F3/F4） | API-ITN1/2/3/4 首节点输入逐字断言；API-ITN6 触发快照不可变与唯一索引幂等；API-ITN-W1 Webhook 原始快照；API-ITN-W2 webhook 400 契约不变 |
| `issues-prompts.ts` 零改动导出 `buildWorkflowUrl`/`buildIssueTriggerComment`/`buildIssueNodeInput` | `issues-prompts.test.ts` 逐字回归；本 spec 首节点输入逐字断言（API-ITN1~4、7）；回评不阻断由触发 `COMPLETED` 间接覆盖 |
| 无名称唯一性约束与同名 Issue 并存（计划 §1.3/§4.2、PRD G5） | API-ITN5 |
| 历史实例不改写、其他创建入口名称规则不变、重命名不回写（计划 §1.3/§4.2、PRD G5） | API-ITN7 |
| 团队租户工作区与跨租户隔离（计划 §4.2、提案 §3.4/§7.2） | API-ITN8 |
| Webhook 载荷校验与契约不变（计划 §3.1/§3.2.1、提案 §3.2） | API-ITN-W2（可选）；既有 `github-issues-webhook.test.ts` 回归 |
| 无 GraphQL/DB/索引/迁移/前端/其它服务变更（计划 §1.3/§3.1/§3.3/§3.4/§6） | 全部用例断言 GraphQL `name` 字段与 DB 文档正常；`schema-index-invariants.test.ts` 及既有 API/前端回归覆盖零结构变更 |
| 前端/其它服务零改动与既有 API 回归 | 不在本 spec 新增用例；由实现计划 §5 回归命令覆盖（`tests/api` 既有套件、`apps/agent-web`/`apps/admin-web`、`tests/e2e` 既有黄金路径串行） |
