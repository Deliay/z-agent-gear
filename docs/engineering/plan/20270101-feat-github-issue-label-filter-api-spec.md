---
description: 站内 GitHub Issue 标签筛选支持浏览仓库已有标签（Issue #949）后端 API 集成测试 spec——范围、环境、数据准备、API-LBL1~10 用例清单与断言、失败判定与执行纪律；覆盖 repoLabels 只读查询（App REST 分页≤5 页/≤500 项/truncated、统一归一、来源隔离 60s 缓存、授权/参数/多租户/只读角色、权限/限流/上游错误与脱敏）、github:tracker label_list gh 只读回退（白名单载荷、固定 argv 协议、结果键 DEL、错误/超时/旧控制器降级）、App/gh 缓存隔离、无负缓存与既有 Tracker 查询回归
type: Permanent
tags: [GitHub, Issue, Label, API, 集成测试, 测试Spec]
---

# 站内浏览 Issue 标签筛选支持浏览仓库已有标签 - API 集成测试 Spec（spec-github-issue-label-filter-api）

**功能名称**：站内 GitHub Issue 标签筛选——仓库已有标签浏览与选择（Issue #949）
**关联 PRD**：[[../../product/draft/20270101-github-issue-label-filter.md]]
**关联实现计划**：[[20270101-feat-github-issue-label-filter.md]]
**关联技术提案**：[[../proposals/20270101-feat-github-issue-label-filter.md]]
**关联 Issue**：[Deliay/z-agent-gear#949](https://github.com/Deliay/z-agent-gear/issues/949)、[Deliay/z-agent-gear#892](https://github.com/Deliay/z-agent-gear/issues/892)
**Spec 版本**：v1.0
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-github-issue-label-filter`
**主 PR**：[Deliay/z-agent-gear#985](https://github.com/Deliay/z-agent-gear/pull/985)（base: `main`；独立测试 spec 与实现计划随本 PR 追加提交，返工提交同步更新 PR #985 描述列出实现方案与 API spec 文档路径）
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md` 与 `contracts/github.graphql`、`contracts/agent-session-websocket.md` §3.31、`contracts/fixtures/github-tracker-protocol.json`。

> 本 spec 是 [[20270101-feat-github-issue-label-filter.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/github-tracker-labels.test.ts` 落地 `API-LBL1~10`，夹具与 helper 复用/扩展 `tests/api/src/agent-api/github-tracker-support.ts`，GitHub mock 扩展在既有 `tests/api/src/mock-github-server.ts`（不新增第二套协议 mock）。
> 契约口径以 `contracts/github.graphql`、`contracts/agent-session-websocket.md` §3.31 与技术提案 §3（API 契约）/§4（数据模型）/§5（核心机制）为准；**本 spec 不引入契约变更**。
> 不重复 mock 协议：复用既有 `tests/api/src/agent-api/workflow-resource-scope-support.ts`（真实 controller-api fake controller、Socket.IO 回执、`gql/gqlRaw/gqlError/waitFor/getDb/oid/registerFakeController/createWorkspace/createTeamWorkspaceFixture/addTeamMember`、`setSessionStatus`/`setControllerStatus` 等）、`tests/api/src/support/front-users.ts`（`createFrontUser`）、`tests/api/src/support/workspace-fixtures.ts` 与 `tests/api/src/agent-api/github-tracker-support.ts`（`setupTrackerHarness`/`seedGithubAccountFixture`/`updateInstallationFixture`/`startTrackerMockGitHub`/`defaultTrackerResult`/`TRACKER_PROTOCOL_FIXTURE`/`cleanupTrackerResources` 等）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| App 通道 `repoLabels` 正常读取、字段与统一归一（空名/超长名过滤、颜色归一、描述有界、大小写去重、名称升序、空仓库、来源/时间/截断） | `agent-api` GraphQL `repoLabels(repoFullName, refresh, controllerId, workingDirectoryId)`；进程内 mock GitHub REST `GET /repos/{owner}/{repo}/labels?per_page=100&page=N`；mock 调用记录 | API-LBL1 |
| App 通道分页与上限：固定 `per_page=100`、最多请求 5 页、短页/无 `Link rel=next` 提前结束、第 5 页仍有 next 时 `truncated=true`、`items.length <= 500` | 同上；mock `/labels` 按页返回数据与精确 `Link` 响应头；`mock.calls` 查询参数断言 | API-LBL2 |
| 缓存：App 键 `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:labels`、TTL 60s、命中不重复上游、`refresh:true` 穿透并更新 `fetchedAt`、失败不覆盖旧缓存、缓存非法 JSON/结构丢弃重拉、授权先于缓存 | Redis 直读键名/TTL/删除；mock GitHub 调用计数；GraphQL `source`/`fetchedAt` | API-LBL3 |
| 授权、参数校验、多租户与只读角色：未认证、`GITHUB_NOT_BOUND`、`GITHUB_REPO_NOT_AUTHORIZED`（未授权/不存在/跨工作区统一）、`GITHUB_VALIDATION_ERROR`（非法 repo/上下文不成对）、`permissions.read=false`、只读成员/全局只读工作区可读 | GraphQL 错误 `extensions.code`/`message`；`githubaccounts`/`githubinstallations` 夹具；团队工作区/只读工作区头 `x-workspace-id` | API-LBL4、API-LBL9 |
| 权限不足/限流/上游错误映射与管理链接/脱敏：403/422 权限类 → `GITHUB_SCOPE_INSUFFICIENT` + `extensions.managementUrl`（User/Organization 两形态动态派生）；429/403 rate limit → `GITHUB_RATE_LIMITED` + `extensions.retryAfterSeconds`；5xx/网络/非法 JSON → `GITHUB_UPSTREAM_ERROR`；不泄露 token/响应体/路径；失败不写负缓存 | mock GitHub `setInstallationTokenFailure`/`failNext`/`failNextWithHeaders`；GraphQL 错误 JSON/文本扫描；后续正常请求验证无负缓存 | API-LBL5 |
| gh 只读回退成功：`github:tracker action:'label_list'` 载荷白名单、结果键 `github:tracker:{requestId}` 读取后 DEL、`source=GH_CLI`、gh 缓存键 `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:labels` TTL 60s、结果防御性归一（含 501→500/truncated） | fake controller（真实 `controller-api` Socket.IO 路径）监听 `github:tracker` 并回执 `github:tracker:result`；共享 fixture `requests.label_list`/`results.label_list`/`handlerExpectations.label_list`；Redis 键/结果键 | API-LBL6 |
| gh 回退边界与错误：仓库与工作目录 origin/binding 不一致、工作目录不可见/他用户、控制器离线、静默超时（约 12s 上限）、`GH_NOT_FOUND→GITHUB_REPO_NOT_AUTHORIZED`、`GH_SCOPE_INSUFFICIENT`/`GH_RATE_LIMITED`/`GH_UNAVAILABLE` 映射、旧控制器/中继 `INVALID_PAYLOAD→GITHUB_UPSTREAM_ERROR`、不跨仓库/不暴露会话上下文 | fake controller responder 返回错误码/延迟/静默；mock origin；Redis 键/命令记录；GraphQL 错误 `extensions.code`；响应/错误脱敏扫描 | API-LBL7 |
| 来源与作用域隔离：App 与 gh 缓存不互通；同一工作区授权成员共享 App 缓存；gh 缓存不跨用户/控制器/工作目录共享；未授权不读/不写缓存不做负缓存；Redis 键名精确匹配 | 团队工作区 `createTeamWorkspaceFixture`/`addTeamMember`；多用户/多控制器/多工作目录 fixture；直读 Redis `github:tracker:*`；mock calls/fake 命令记录 | API-LBL8、API-LBL9 |
| 既有 Tracker 契约与标签筛选零回归：`repoIssues(labels)` AND 语义、`repoIssueDetail` 标签字段、既有四个 Tracker 查询/错误码/缓存键不变；`RepoIssueLabel` 同形；无新错误码/集合/迁移/环境变量 | 既有 fixture（issues/labels/graphql）与 GraphQL 查询；`schema-index-invariants` 回归由 §5 执行清单覆盖 | API-LBL10 |

### 1.2 不在本 spec 范围

- **真实外部环境**：不访问真实 GitHub 网络（由进程内 mock GitHub 承担）；不创建真实云容器/K8s/真实 LLM；不依赖真实 Agent；不启动真实 `gh`/本地仓库（`gh label list` 固定 argv、execFile 无 shell、10s 超时、1 MiB 输出上限、handler 过滤/去重/排序/切片细节由 `packages/agent-controller/src/github-tracker-handler.test.ts` 覆盖，本 spec 仅验证 `github:tracker` 协议链路、结果键与 agent-api 归一/错误映射）。
- **纯单测可确定性覆盖的边界**：Redis 读写故障降级、缓存 JSON 反序列化/结构非法丢弃、只读 token 权限档案细节（422/403 分类/不覆盖写 token 缓存）、`fetchRepoLabelsREST` 的 `Link` 多段解析与提前结束分支、描述 200 code point UTF-8/代理对截断边界、`githubTrackerService.repoLabels` 参数校验与日志字段细节——由 `servers/agent-api/src/services/github-tracker-{labels,github,service,errors}.test.ts` 锁定；本 spec 通过公开 API + 允许的 DB/Redis/fake controller 可观察行为覆盖端到端语义（如 `truncated`/缓存键/错误映射在真实服务进程中可稳定复现时覆盖）。
- **前端 UI/布局/浏览器溢出/软键盘有效视口**：由 `apps/agent-web` L2 unit/browser 测试覆盖（实现计划 §5：`GitHubLabelSelector.test.tsx`、`GitHubTrackerPanel.test.tsx`、`GitHubTrackerPage.browser.test.tsx`、`overlay-business-viewport.browser.test.tsx`）；本 spec 只验证 GraphQL API、DB/Redis 可观察结果与 fake controller 协议，不通过浏览器点击验证 UI。
- **真实进程重启**：不在共享 `tests/api` 套件内杀/重启 `agent-api`/`controller-api`；服务重启恢复/缓存失效由单测与部署验证覆盖。
- **`admin-api` / `cloud-controller` / `admin-web`**：本需求零改动，不纳入本 spec；既有回归套件运行确认不回归。
- **E2E 浏览器旅程**：本需求不新增 `tests/e2e` spec；既有关联套件回归（与 API 串行）由 §5.2 执行清单覆盖。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 端口以 aspire describe agent-api / controller-api 为准
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
GITHUB_API_BASE=http://127.0.0.1:<mock-github-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/github-tracker-labels.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试需按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。
- **Mock GitHub 约定**：`agent-api` 启动时 `GITHUB_API_BASE` 指向本机固定端口时，测试内通过既有 `startTrackerMockGitHub()`（内部 `startMockGitHubServer({ port })`）自起 mock；`mock-github-server.ts` 新增 `GET /repos/{owner}/{repo}/labels` 路由（按 `per_page`（默认/最大 100）与 `page`（≥1）精确分页；仅当该 repo 标签总数超过当前页末尾时返回 `Link: <http://127.0.0.1:<port>/repos/{owner}/{repo}/labels?per_page=<perPage>&page=<page+1>>; rel="next"`；空数组/最后一页无 Link；非法 `per_page`/`page` 按 GitHub 约束返回 422/400，不静默忽略）与按 repo key 的标签夹具读写 helper（`seedRepoLabels(repoFullName, labels)`、`setRepoLabels(repoFullName, labels)`、`reset()` 清空）；保持既有 Issue/PR/Check/OAuth mock 行为与真实约束（拒绝非法状态等）不回归。**Mock 必须忠于真实对端**：`Link` 仅在确有下一页时出现；`per_page`/`page` 精确切片；不得总返回成功/忽略分页参数制造假绿。
- **每个用例独立用户/租户**：`createFrontUser()` + 唯一后缀创建控制器、工作目录、GitHub 账号/安装 fixture、工作区与 Redis 键；不跨用例共享可变状态；`finally`/`afterEach` 清理本用例创建的 `workingdirectories`/`controllers`/`controllerkeys`/`githubaccounts`/`githubinstallations`/`cloud_host_github_bindings`/`cloudhosts` 等（按记录 id/唯一后缀，复用 `cleanupTrackerResources` 并补充 `:labels` Redis 键清理）；禁止 `db.dropDatabase()`、`syncIndexes` 或删除非本用例数据；Redis 清理仅限本用例记录/唯一后缀的 `github:tracker:*` 键。
- fake controller 经真实 `controller-api` Socket.IO 注册并持续心跳；`github:tracker` responder 记录命令并按 `result`/延迟/静默/错误码配置回执 `github:tracker:result`；用例结束 `harness.dispose()` 并清理定时器。
- **直接 DB 写入白名单（仅夹具/模拟外部状态，必须在用例注释说明）**：
  1. `githubaccounts`、`githubinstallations`：使用 `seedGithubAccountFixture` 按真实模型字段插入（`repos[].fullName/permissions.read`、`accountLogin/accountType/installationId` 等；**不写 `managementUrl`**——模型无持久化字段，由服务端按 `accountType/accountLogin/installationId` 动态派生）；使用 `updateInstallationFixture` 调整仓库权限/账号类型等变体；不得写入真实生产凭据（token 用测试占位值）。
  2. `workingdirectories`、`cloud_host_github_bindings`、`cloudhosts`、`controllers`：仅构造工作目录/绑定/离线或云容器 RUNNING 夹具；优先使用 `createWorkspace`/`setupTrackerHarness` 等既有 helper；binding/云容器异常态按白名单直写并清理。
  3. `github mock` 标签数据：仅通过测试内 mock server helper 设置，不写 DB；不伪造 GraphQL 响应绕过服务端。
  4. 禁止直写任何缓存键/结果键伪造业务结果；Redis 断言必须在真实 API 调用后观察（除清理）。
- 所有异步收敛使用 `waitFor`（轮询 150~500ms，超时 15s~30s，失败输出用例 ID、目标字段与当前可安全展示的响应/文档摘要）；不以固定短 `sleep` 作为通过条件；超时路径（gh 等待约 12s）允许等待至 16s 并用 `waitFor` 断言返回。GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].extensions.code` 与 `message` 逐字/包含（按契约允许）以及 `extensions.managementUrl`/`extensions.retryAfterSeconds`（若适用），并断言对应 DB/Redis/上游调用无副作用。断言不打印完整 token/Authorization/请求体；需要断言响应包体不存在标记字符串时输出截断断言上下文。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址（默认 `http://localhost:10001/graphql`） |
| `CONTROLLER_API_URL` | 必需（gh 回退用例） | controller-api 基础地址（不带 `/graphql`/尾斜杠） |
| `GITHUB_API_BASE` | 必需（App 通道/mock GitHub 用例） | 指向测试进程内 mock GitHub 的固定端口；服务端已按此启动；缺失时 mock 用例显式 skip/失败并标注 |
| `INTERNAL_API_TOKEN` | 必需（开户/团队租户与成员内部 REST fixture） | agent-api/controller-api 内部鉴权 token；缺失时显式失败并标注 |
| `MONGODB_URI` | 必需（授权/工作目录/团队/清理断言与允许的 DB 夹具） | 直读直插夹具；缺失相关用例 `it.skipIf(!HAS_MONGO)`/运行期 skip 并标注（与既有套件一致） |
| `REDIS_URL` | 必需（缓存键/TTL/结果键断言与清理） | 直读 `github:tracker:*` 键与 TTL；不清理非本用例键 |
| `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_ID`（App 配置） | 必需（App 只读 token 签发路径） | mock GitHub 签发假 token 仍走既有 JWT 签发；缺失时 App 通道 mock 用例显式失败/标注（与既有 `github-project-token.test.ts` 的 `HAS_SIGNING` 约定一致） |
| `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` / `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` / `HARNESS_ENABLED` / `CLOUD_HOST_MODEL_BASE_URL` | 不需要 | 本 spec 不涉及 admin-api/cloud-controller/真实云容器/真实模型；云容器 RUNNING 以直插 `cloudhosts` 夹具模拟 |
| 新增服务环境变量 | 无 | 本需求不新增 env；不修改服务进程级 env；`GITHUB_API_BASE` 在服务启动时已注入 |

### 2.3 helpers（复用/扩展 `tests/api/src/agent-api/github-tracker-support.ts` 与 `mock-github-server.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| 既有 `gql` / `gqlRaw` / `gqlError` / `waitFor` / `getDb` / `oid` / `createFrontUser` / `createTeamWorkspaceFixture` / `addTeamMember` / `getRedis` / `deleteRedisKey` / `closeMongo` / `closeRedis` | GraphQL 请求/错误提取、Mongo/Redis 直连、独立用户/团队工作区、轮询、清理 | 全部 |
| `startTrackerMockGitHub` / `startMockGitHubServer`（修改 `mock-github-server.ts`） | mock GitHub REST/GraphQL、installation token 签发（返回受控 token/失败注入）、限流响应头、`Link` 响应头；新增标签 REST 路由与 helper `seedRepoLabels`/`setRepoLabels`、`setLabelsInvalidJsonOnce`（200 + 非数组/非法 JSON 响应注入） | API-LBL1~5、8、9 |
| `setupTrackerHarness`（复用）+ `setLabelTrackingResponder`（新增薄封装） | 注册在线 local fake controller + 工作目录 + `git:status` origin 控制；`setResponder` 按 `action:'label_list'` 返回 fixture/自定义数据/错误码/延迟/静默，记录 `trackerCommands` | API-LBL6~9 |
| `seedGithubAccountFixture` / `updateInstallationFixture`（复用）+ `seedBindingForWorkspace`（复用） | 插入 `githubaccounts`/`githubinstallations` 授权快照变体（大小写、`read=false`、多账号、User/Organization 管理链接）；binding 夹具 | API-LBL1~5、8、9 |
| `REPO_LABELS`（新增 GraphQL 文档常量）+ `queryRepoLabels(harness/options)`（新增） | 请求 `repoLabels(repoFullName, refresh, controllerId, workingDirectoryId)` 选择 `items { name color description } source fetchedAt truncated`；返回原始 `errors/data` | API-LBL1~10 |
| `REPO_ISSUES` / `REPO_ISSUE_DETAIL` / `defaultTrackerResult` / `TRACKER_PROTOCOL_FIXTURE`（复用） | 既有 Tracker 标签筛选/详情回归；共享 `requests.label_list`/`results.label_list`/`handlerExpectations.label_list` | API-LBL6、API-LBL10 |
| `seedLabelFixture` / `seedGithubAuthFixture`（新增组合 helper） | 组合：用户/工作区 + App 授权仓库 + mock 标签数据 + 清理记录（含 `:labels` Redis 键标记）；避免各用例重复样板 | API-LBL1~5、8 |
| `readLabelsRedisKeys(pattern)` / `cleanupLabelResources`（新增薄封装） | 直读本用例 `github:tracker:app:*:labels` / `github:tracker:gh:*:labels` 键与 TTL、记录清理键；复用 `cleanupTrackerResources` | API-LBL3、6~9 |

> 通用约定：GraphQL 查询/Mutation 均用变量传参（避免字符串拼接）；断言错误优先 `extensions.code`，无 code 的既有错误（`Not authenticated`/`Working directory not found` 等）逐字断言 message；每个用例断言「零写入/零上游调用」时比较调用前后 mock `calls` 记录/DB 文档快照（除允许夹具字段）；测试代码不得 `console.log` 敏感数据/完整 token/完整标签描述。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 用户/租户/个人全局工作区、团队工作区 | 每用例 `createFrontUser()` 独立用户；团队/只读全局工作区场景用 `createTeamWorkspaceFixture(user.token, username, role)` + `addTeamMember`（带 `x-workspace-id` 调用 GraphQL） | 全部；不跨用例共享；清理本用例文档 |
| F2 | fake 控制器（local/cloud）+ 工作目录 | `setupTrackerHarness(user, { tag, workspacePaths, defaultOrigin })`（内部 `registerFakeController` + `createWorkspace`）；在线状态查询/离线使用 `setControllerStatus` 白名单夹具；云容器夹具额外直插 `cloudhosts`（`status:'RUNNING'`, `deletedAt:null`）并确保 controller.type='cloud'；`git:status` origin 可配置（`git@github.com:owner/repo.git`、`git@github.com:owner/other.git`、`https://gitlab.com/owner/repo.git` 等） | API-LBL4、6~9 |
| F3 | GitHub App 授权快照 | `seedGithubAccountFixture` 直插 `githubaccounts`/`githubinstallations` 按真实模型字段（`accountId`/`githubUserId`/`installationId`/`accountLogin`/`accountType`/`repos:[{repoId,repoName,fullName,private,permissions:{read,write}}]`；**不写 `managementUrl`**）；变体：命中 `owner/repo`、大小写不同 `Owner/Repo`、`read=false`、仅他工作区、无账号、多账号按 createdAt 排序首个命中、User/Organization 两形态；`updateInstallationFixture` 调整权限/账号类型 | API-LBL1、3~5、8、9 |
| F4 | mock GitHub 标签数据 | `seedRepoLabels('owner/repo', [...])` / `setRepoLabels(...)`：常规集合（如 `bug`（`d73a4a`/描述）、`P1`（`#00AAFF`）、`docs`（`color:null`/description:null）、`Bug` 大小写重复、空名/空格名、超 50 字符名、非法色值 `red`、长描述 >200 字符含 emoji、乱序名称）；空数组（空仓库）；批量生成 100/250/500/501 条用于分页/截断；配合 `failNext`/`failNextWithHeaders`/`setInstallationTokenFailure` 注入 404/403/422/429/5xx/非法 JSON | API-LBL1~5、8、9 |
| F5 | gh 回退夹具 | 用户无 App 授权（或 App 未授权目标仓库）+ F2 在线 local fake controller + 工作目录 W（origin 指向 `owner/repo`）；`setLabelTrackingResponder` 按 `contracts/fixtures/github-tracker-protocol.json` `requests.label_list`/`results.label_list` 回执（记录收到命令）；可配置 `truncated:true`/501 条 items、重复/非法条目、延迟 100~300ms、静默不回执（超时路径）、错误码 `GH_NOT_FOUND`/`GH_SCOPE_INSUFFICIENT`/`GH_RATE_LIMITED`（带 `retryAfterSeconds`）/`GH_UNAVAILABLE`/`INVALID_PAYLOAD`；同时可挂另一用户/另一工作目录/另一控制器 responder 返回不同标签集合（如 `OWNER_A`/`OWNER_B`）验证隔离 | API-LBL6~9 |
| F6 | 隔离/多租户夹具 | 团队租户 `createTeamWorkspaceFixture` 得到 global/normal 工作区；同团队两个成员 A/B 共享同一 App 授权工作区/账号（A 有账号可见，B 为同租户成员且共享可见口径按既有规则构造）；用户 B 独立控制器/工作目录与 gh responder 返回不同数据；用户 A 在另一工作区绑定不同安装快照；跨工作区头 `x-workspace-id` 请求不可见仓库/控制器 | API-LBL4、8、9 |
| F7 | 既有 Tracker 回归夹具 | 复用既有 `github-tracker-support.ts` 的 Issue 夹具（`seedIssue` 含 `bug`+`p1` 标签）与 App 授权仓库；`REPO_ISSUES` 带 `labels:['bug','p1']`、`labels:['BUG','P1']`（AND+大小写）与 `labels:['BUG']`（单标签大小写，命中 #1/#2）验证 AND/大小写；`REPO_ISSUE_DETAIL` 验证标签字段 `{name,color,description}` 同形；既有 `github:tracker` 其余 action responder 回归 | API-LBL10 |

> 清理顺序：先删除本用例创建的 `workingdirectories`/`controllers`/`controllerkeys`/`githubaccounts`/`githubinstallations`/`cloud_host_github_bindings`/`cloudhosts`/团队工作区相关测试文档，再断开 fake controller 并清理定时器；mock GitHub `reset()` 在 `beforeEach`/`afterEach`；Redis 仅删除本用例记录的 `github:tracker:*` 键（尤其 `:labels` 键与结果键）；清理失败输出可读上下文但不掩盖主断言失败；禁止清理共享集合中非本用例文档。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**未授权/跨工作区/不存在统一 `GITHUB_REPO_NOT_AUTHORIZED`，不泄露仓库存在性**；**授权判定永远先于缓存，未授权请求不触达上游、不读/不写缓存、不做负缓存**；**App 缓存键按 `app:{tenantId}:{workspaceId}:{repoLower}:labels` 共享，gh 缓存键按 `gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:labels` 严格隔离且不与 App 互通**；**`repoLabels` 最多返回 500 项并按名称大小写不敏感去重/升序，`truncated` 仅表示超上限而非错误**；**`github:tracker` `label_list` 只读（固定载荷白名单、无新增字段、不写 GitHub/落盘），结果键 `github:tracker:{requestId}` EX 60 读取后 DEL**；**响应/错误/日志不出现 token、Authorization、GitHub 原始响应体、内部路径或标签描述正文**。

### 4.1 App 通道读取、归一、分页、缓存与错误（API-LBL1~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-LBL1 | App 通道 `repoLabels` 基本读取与统一归一（名称/颜色/描述/去重/升序/空仓库） | 用户 A 经 `seedGithubAccountFixture` 绑定 App 授权仓库 `owner/repo`（`permissions.read=true`，installation `accountType:'User'`）；mock `seedRepoLabels('owner/repo', [...])`：① `{name:' beta ', color:'#00AAFF', description:' 描述B '}`；② `{name:'Alpha', color:'d73a4a', description:'   '}`；③ `{name:'alpha', color:'FFFFFF', description:'重复同名'}`；④ `{name:'   ', color:'123456', description:'空名'}`；⑤ `{name:'x'.repeat(51), color:'123456', description:'超长名'}`；⑥ `{name:'gamma', color:'red', description:'bar'}`；⑦ `{name:'emoji😀', color:'ABCDEF', description:'长'.repeat(205)+'😀'}`；⑧ `{name:'no-desc', color:null, description:null}`；清空本用例 `:labels` Redis 键与 mock calls；调 `queryRepoLabels({repoFullName:'owner/repo'})`（不传 `refresh`/上下文）；随后 `setRepoLabels('owner/repo', [])` 并 `refresh:true` 查询空仓库（或另建空仓库夹具） | 无 errors；`source==='GITHUB_APP'`；`fetchedAt` 为合法 ISO 字符串（接近当前时间）；`truncated===false`；`items` 按名称大小写不敏感升序（`Alpha`/`beta`/`emoji😀`/`gamma`/`no-desc`，同值排序稳定可接受）；空名与 51 Unicode 字符名被过滤；大小写重复只保留首次 `Alpha`（颜色 `d73a4a`、描述 `null`，非 `FFFFFF`）；`beta` 名称/描述 trim 且颜色归一 `00aaff`；`gamma` 非法色值→`color=null`；`emoji😀` 颜色 `abcdef`，描述非空且 `Array.from(description).length <= 200`、长描述带截断标注且不切裂 emoji 代理对；无描述项 `description=null`；items 仅含 5 项且全字段符合 `RepoIssueLabel { name, color, description }`；mock 收到 `GET /repos/owner/repo/labels?per_page=100&page=1`（查询参数精确，读取 1 页）；空仓库返回 `items=[]`、`truncated=false`、`source==='GITHUB_APP'`；响应全文不含 token/Authorization |
| API-LBL2 | App 通道分页与上限：固定 `per_page=100`、最多 5 页、短页提前结束、`Link rel="next"` 判 `truncated` | 用户 A App 授权 `owner/repo`；通过 mock `seedRepoLabels` 分别构造（每子场景清空 `:labels` 缓存与 mock calls，必要时使用独立用户/仓库键避免串缓存）：① 250 条标签（名称唯一可排序，如 `label-000..249`）；② 恰好 100 条；③ 恰好 500 条；④ 501 条；⑤ 550 条；分别调 `queryRepoLabels({repoFullName:'owner/repo'})`；读取 mock `calls` 过滤 `/repos/owner/repo/labels` | ① 请求恰好 3 次：`?per_page=100&page=1`、`?page=2`、`?page=3`；返回 `items.length===250`、`truncated===false`（第 3 页 50 条无 next，提前结束）；② 请求 1 次 `page=1`，返回 `items.length===100`、`truncated===false`（总数恰 100 无 next）；③ 请求恰好 5 次 `page=1..5`，返回 `items.length===500`、`truncated===false`（第 5 页无 next，即使刚好 100 条）；④ 请求恰好 5 次 `page=1..5`，**不请求 page=6**；返回 `items.length===500`、`truncated===true`（第 5 页 `Link` 含 `rel="next"` 表示存在第 501 条）；⑤ 同④：5 次、`items.length===500`、`truncated===true`；所有子场景 mock URL 均 `per_page=100`（不出现其他 per_page 或 `perPage+1` 探测），无 `items.length>500`，`source==='GITHUB_APP'`；被截断场景仍返回前 500 项并升序（不报错） |
| API-LBL3 | App 标签缓存：`:labels` 键/TTL 60s、命中不重复上游、`refresh:true` 穿透更新、失败不覆盖旧缓存、无负缓存 | 用户 A App 授权 `owner/repo`，mock `seedRepoLabels('owner/repo', [{name:'bug',color:'d73a4a',description:'缺陷'},{name:'p1',color:'00aaff',description:null}])`；清空本用例 `:labels` 键与 mock calls；① 调 `queryRepoLabels({repoFullName:'owner/repo'})` 得到 `fetchedAt1` 并记 calls 数 `n1`；直读 Redis 键与 TTL（键名用用户/工作区 `tenantId/workspaceId` 与 `repoLower` 拼装）；② 立即再调同查询记 `fetchedAt2`、calls 数 `n2`；③ mock 更新标签集合为 `[bug,p1,enhancement]` 后先 `await sleep(20)`（仅用于跨越 ISO 毫秒边界、不作异步收敛条件）再调 `refresh:true` 记 `fetchedAt3`、calls 数 `n3` 并读 Redis；④ 先对测试账号预热 token 缓存（见 §2.1/API-LBL5 约定）并清 `:labels` 键/或使用 `refresh:true`，mock `failNext(500,1,'SECRET_UPSTREAM_BODY_MARKER')` 后调 `refresh:true`（预期失败），再调不带 refresh 的同查询，再清失败后调 `refresh:true` 恢复；⑤ 另建新用户/仓库（无旧缓存；先预热 token 缓存或按路径定向注入使失败命中 `/labels`）注入 500 调 `queryRepoLabels({repoFullName,...})` 后查 Redis | ① 无 errors；Redis 存在且仅存在 App 键 `github:tracker:app:${tenantId}:${workspaceId}:owner/repo:labels`（`owner/repo` 小写）；TTL 为 `>0 && <=60`（建议 ≥50）；缓存 JSON 含 `data.items`/`data.truncated`、`fetchedAt`、`source==='GITHUB_APP'`，不含 token/Authorization；`n1>=1`；② `n2===n1`（命中缓存，不重复请求上游）；`fetchedAt2===fetchedAt1`；③ `n3===n1+1`（跳过读缓存请求上游），响应含 `enhancement` 且 `fetchedAt3` 更新（≥`fetchedAt1` 且不等于旧值；已用 `sleep(20)` 跨越毫秒边界避免同毫秒假失败）；Redis 值被覆盖为新数据且 TTL 重置 `<=60`；④ 失败响应 `errors[0].extensions.code==='GITHUB_UPSTREAM_ERROR'` 且不含 `SECRET_UPSTREAM_BODY_MARKER`；Redis 中旧缓存仍保留成功写入的数据（含 `enhancement`/`fetchedAt3`，未被失败覆盖）；紧接着的非 refresh 查询仍返回旧缓存数据（`n` 不再增加，不报错）；恢复后 `refresh:true` 成功并可覆盖缓存；⑤ 无旧缓存时上游失败不写入任何 `:labels` 键（无负缓存），Redis 该 repo 键不存在；错误码不写入缓存值 |
| API-LBL4 | 授权边界、参数校验、多租户/跨工作区与只读角色可读 | ① 未登录调用 `queryRepoLabels({repoFullName:'owner/repo'})`（不带 token）；② 用户 N 无任何 `githubaccounts` 且不传上下文调 `owner/repo`；③ 用户 A 绑定 App 授权 `owner/allowed`（read=true）与 `owner/unread`（read=false）两个仓库安装；调 `owner/allowed`、`OWNER/ALLOWED`（大小写变体）、`owner/other`（未授权）、`nobody/none`（不存在）、另一工作区仓库（用团队夹具/`x-workspace-id` 切到不可见工作区后请求）分别记录错误；④ 参数校验：`repoFullName` 为 `'bad repo'`/`'a/b/c'`/`''`/`'   '`；仅传 `controllerId` 不传 `workingDirectoryId`、反向单传，以及一侧非空 + 另一侧为空串（`{controllerId:'ctrl-only', workingDirectoryId:''}` 与反向），调 `repoLabels`；⑤ 兼容性核对：`controllerId:''` 且 `workingDirectoryId:''` 同时为空串按既有 `validatePair` 等价于两者均未提供（走 App 通道或 `GITHUB_NOT_BOUND`，**不**返回 `GITHUB_VALIDATION_ERROR`；可单独作为子步骤断言），并验证 App 授权命中时携带任意成对上下文仍优先 App 通道；⑥ 只读角色/全局只读工作区：团队夹具 `developer` 成员带 `x-workspace-id: globalWorkspaceId`，注入共享可见账号授权 `owner/repo`（或按现有工作区共享可见规则有读权限）后调 `repoLabels`；⑦ 请求 `owner/unread` 后检查 Redis 键 | ① `errors[0].message==='Not authenticated'`，mock 标签 calls 为 0；② `errors[0].extensions.code==='GITHUB_NOT_BOUND'`，mock calls 0；③ `owner/allowed` 与 `OWNER/ALLOWED` 成功且 `source==='GITHUB_APP'`、均返回同一仓库标签；`owner/other`/`nobody/none`/跨工作区以及 `owner/unread` 全部 `errors[0].extensions.code==='GITHUB_REPO_NOT_AUTHORIZED'`，`message` 统一 `repository is not authorized`（不出现仓库名/存在性差异/`GITHUB_REPO_NOT_FOUND`）；对未授权/不存在/跨工作区/`read=false` 的请求 mock 标签上游 calls 为 0；④ 非法 `repoFullName` 与单边提供上下文（含另一侧为空串）均 `errors[0].extensions.code==='GITHUB_VALIDATION_ERROR'`（message 可读安全，如 `invalid repository name`/`controllerId and workingDirectoryId must be provided together`），mock calls 0 且 Redis 未生成对应 `:labels` 键；⑤ 两者均为空串等价于未提供，不返回 `GITHUB_VALIDATION_ERROR`（按用户账号状态返回 App 成功结果或 `GITHUB_NOT_BOUND`），与既有 `validatePair`/`github-tracker-auth.ts` 语义一致；App 命中时即使携带成对上下文仍返回 `source==='GITHUB_APP'` 且不调用 gh 命令；⑥ 只读角色/全局只读工作区查询成功（无 `global workspace is read-only` 拦截），`source==='GITHUB_APP'`，并可按当前工作区作用域读取缓存；⑦ `owner/unread` 无 `:labels` Redis 键写入；全流程响应/错误不含 token/Authorization/上游响应体 |
| API-LBL5 | 权限不足/限流/上游错误映射、`managementUrl` 动态派生、`retryAfterSeconds` 与脱敏/无负缓存 | 用户 A App 授权 `owner/repo`（分别用两个独立用户/安装夹具覆盖 `accountType:'User',accountLogin:'octo-user',installationId:123` 与 `accountType:'Organization',accountLogin:'octo-org',installationId:456`；不写 `managementUrl` 字段）；**对每个测试账号先做一次正常 `repoLabels` 调用预热 `readRepoTokenCache`（随后清空该 repo 的 `:labels` 键以确保 cache miss），或使用 mock 按路径定向失败注入，避免 `mock.failNext*` 的全局 `failures` 队列拦截 `POST /app/installations/:id/access_tokens` 而非 `/labels` REST（① token 签发失败子场景除外）**：① `mock.setInstallationTokenFailure(422)` 调 `repoLabels`（User 安装），随后 reset 并用 Organization 安装重复；② 预热后清 `:labels` 键，mock `failNext(403,1,'forbidden SECRET_UPSTREAM_BODY_MARKER')`（无 rate limit 头）调 `repoLabels`；③ 预热后清 `:labels` 键，mock `failNextWithHeaders(429, {'retry-after':'17'},1,'SECRET_BODY_MARKER')` 调 `repoLabels`；④ 预热后清 `:labels` 键，mock `failNextWithHeaders(403, {'x-ratelimit-remaining':'0','x-ratelimit-reset': String(Math.floor(Date.now()/1000)+20)},1,'SECRET_BODY_MARKER')`；⑤ 预热后清 `:labels` 键，mock `failNext(500,1,'SECRET_UPSTREAM_BODY_MARKER')` 与 `failNext(502,1,...)`；⑥ mock 令 `/labels` 返回 200 但 body 为非数组/非法 JSON（mock helper `setLabelsInvalidJsonOnce` 或等价注入）调 `repoLabels`；⑦ 上述失败后检查响应/错误全文与 Redis；⑧ 清除失败注入后 `refresh:true` 调 `repoLabels` 成功并再查缓存 | ① `errors[0].extensions.code==='GITHUB_SCOPE_INSUFFICIENT'`；User 安装 `extensions.managementUrl==='https://github.com/settings/installations/123'`，Organization 安装 `==='https://github.com/organizations/octo-org/settings/installations/456'`（证明按真实模型字段动态派生、未误读不存在字段）；② 同样 `GITHUB_SCOPE_INSUFFICIENT`（可附匹配安装 managementUrl），不返回不完整标签；③ `GITHUB_RATE_LIMITED`，`extensions.retryAfterSeconds===17`（非负整数）；④ `GITHUB_RATE_LIMITED`，`extensions.retryAfterSeconds` 为基于 reset 的非负整数（约 18~21，允许 ±2 误差，类型 number）；⑤ 两项均 `GITHUB_UPSTREAM_ERROR`；⑥ 解析失败 `GITHUB_UPSTREAM_ERROR`（不返回空列表假成功、不泄露响应体）；⑦ 所有错误 `message`/`extensions`/整个响应 JSON 不含 `SECRET_UPSTREAM_BODY_MARKER`/`SECRET_BODY_MARKER`/`Bearer`/`Authorization`/实际 mock token/内部路径；失败请求未写任何 `:labels` 缓存（无负缓存）；⑧ 恢复后成功返回标签并写入 `:labels` 键，后续非 refresh 命中缓存；错误对象不包含上游响应体或 token |

### 4.2 gh 回退、来源隔离与既有回归（API-LBL6~10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-LBL6 | gh 只读回退全链路：`label_list` 白名单载荷、结果键 DEL、来源 GH_CLI、gh `:labels` 缓存与防御性归一/截断 | 用户 A 无可用 App 授权（无 `githubaccounts` 或仅绑定未授权仓库）但有在线 local fake controller F + 工作目录 W（`setupTrackerHarness`，默认 origin `git@github.com:owner/repo.git`）；`setLabelTrackingResponder(harness, { result: TRACKER_PROTOCOL_FIXTURE.results.label_list })` 记录命令与 requestId；清空本用例 `:labels` 键与结果键；① 调 `queryRepoLabels({repoFullName:'owner/repo', controllerId:F.controllerId, workingDirectoryId:W.workspaceId})` 记 `fetchedAt1`；② 立即重复同查询（非 refresh）；③ `refresh:true` 再查；④ 切换 responder 返回自定义 `{success:true,data:{items:[合法+重复大小写+空名+超50字符+非法色+长描述],truncated:false}}`（必要时新用户/清键/refresh 隔离）验证 agent-api 防御性归一；⑤ 再切 responder 返回 501 条 items 且 `truncated:false` 验证切片与 `truncated=true`；⑥ 检查 `trackerCommands` 中收到的命令集合与 Redis 键/TTL/结果键 | ① 无 errors；`source==='GH_CLI'`；`fetchedAt1` 为合法 ISO；`items`/`truncated` 与共享 fixture `results.label_list.data` 归一后一致（升序/去重/颜色归一/描述有界）；fake 收到 `github:tracker` 事件载荷字段仅为白名单 `type/requestId/controllerId/path/action/repoFullName`（`action==='label_list'`、`repoFullName==='owner/repo'`、`path===W.workspacePath`，无 `number/state/labels/page/perPage/checkRunId/jobId/runId`、无 token/Authorization/额外字段）；responder 收到的 `requestId` 对应 Redis `github:tracker:{requestId}` 在 API 返回后不存在（读取后 DEL，`exists===0`）；Redis 存在 `github:tracker:gh:{A.userId}:{F.controllerId}:{W.workspaceId}:owner/repo:labels`，TTL `>0 && <=60`，缓存值含 `data.items/truncated`、`fetchedAt`、`source==='GH_CLI'`，无 token/Authorization/路径；② 命中缓存：无新 `github:tracker` 命令，`fetchedAt` 不变；③ `refresh:true` 新请求命令/新 requestId、结果键再次被 DEL、`fetchedAt` 更新且缓存覆盖、新命令载荷仍白名单；④ 防御性归一丢弃空名/超 50 字符项、非法色→`null`、大小写去重保留首次、升序、描述 ≤200 code point 截断；⑤ 501 条输入返回 `items.length===500`、`truncated===true`（即使控制器结果 `truncated:false`，agent-api 仍按上限置 true）；⑥ 命令记录与 Redis 键精确匹配上述前缀/字段，无会话上下文键（`session:*` 不出现） |
| API-LBL7 | gh 回退边界与错误：仓库一致/工作目录归属/控制器离线/静默超时/错误码/旧控制器降级/App 优先 | 基于 F2/F5 在线 local fake controller + 工作目录 W（origin `git@github.com:owner/repo.git`）与无 App 用户 A；每个子场景清理缓存/结果键/命令记录：① 将工作目录 origin 改为 `git@github.com:owner/other.git`（或新建指向 other 的 harness）调 `queryRepoLabels({repoFullName:'owner/repo', controllerId, workingDirectoryId})`；② 用户 B（不同用户/工作区）带 A 的 controllerId/workingDirectoryId 调 `owner/repo`；③ 将 F 置 offline（`setControllerStatus`）后调（带上下文、无缓存）；恢复 online；④ `harness.setSilent(true)` 后调 `queryRepoLabels`（记录开始时间，等待返回上限 16s），恢复 silent；⑤ responder 依次返回 `TRACKER_PROTOCOL_FIXTURE.results.errors.GH_NOT_FOUND`/`GH_SCOPE_INSUFFICIENT`/`GH_RATE_LIMITED`（含 `retryAfterSeconds:30`）/`GH_UNAVAILABLE`/`INVALID_PAYLOAD`，各调一次（每次清缓存/使用 refresh）；⑥ 用户 S 同时有 App 授权 `owner/repo` 与一个离线/失效的 gh 上下文（controllerId/workingDirectoryId 指向离线控制器），调 `queryRepoLabels` 带该上下文；⑦ 检查所有失败响应/错误文本与 Redis 键 | ① `errors[0].extensions.code==='GITHUB_REPO_NOT_AUTHORIZED'`（仓库不一致拒绝，统一安全文案），fake 未收到或只收到不执行的请求（优先断言标签命令数为 0），不写 `:labels` 缓存；② 统一安全错误（`Working directory not found` 或 `GITHUB_REPO_NOT_AUTHORIZED`，按既有归属校验口径不泄露存在性），fake 标签命令数 0，不创建缓存；③ `GITHUB_GH_UNAVAILABLE`；④ 在约 12s（≤16s）内返回 `GITHUB_GH_UNAVAILABLE`，不挂起、不产生 `internal error`；⑤ 分别得到：`GH_NOT_FOUND→GITHUB_REPO_NOT_AUTHORIZED`（`label_list` 为仓库级，不映射 `GITHUB_ISSUE_NOT_FOUND`/`GITHUB_PR_NOT_FOUND`）、`GH_SCOPE_INSUFFICIENT→GITHUB_SCOPE_INSUFFICIENT`、`GH_RATE_LIMITED→GITHUB_RATE_LIMITED` 且 `extensions.retryAfterSeconds===30`、`GH_UNAVAILABLE→GITHUB_GH_UNAVAILABLE`、`INVALID_PAYLOAD→GITHUB_UPSTREAM_ERROR`（旧控制器/中继降级）；所有失败均未写入 `:labels` 缓存（无负缓存），错误不含 gh stderr/token/内部路径/上游响应体；⑥ App 通道优先，无 errors、`source==='GITHUB_APP'`、返回 App 标签数据，不调用 gh `label_list`（fake 无新标签命令），不因无效 gh 上下文失败；⑦ 失败请求无 `:labels` 键残留、结果键不残留，错误 `message` 为安全短语 |
| API-LBL8 | 来源与作用域隔离：App 同工作区共享、gh 按用户/控制器/工作目录隔离、App/gh 互通禁止 | ① 复用团队工作区夹具（`createTeamWorkspaceFixture` + `addTeamMember`，按既有 `github-tracker.test.ts` API-GH7 的共享工作区/可见账号构造方式）创建同工作区成员 A/B，对同一 `owner/repo` 具有同等 App 授权可见性；清缓存/mock calls；A 调 `repoLabels` 成功，B 立即调同一 `repoLabels`；断言 mock `/labels` 调用次数与 Redis App 键；② 用户 C 与用户 D 各自无 App 授权、各自在线 fake controller + 工作目录（同一 `owner/repo`），C responder 返回仅 `label-c`、D responder 返回仅 `label-d`；C 查询成功后 D 查询（各自携带自己的 controllerId/workingDirectoryId）；断言各自返回数据与各自 Redis gh 键、命令记录；③ 同用户 C 新建第二个工作目录 W2/或第二控制器（不同 context），responder 返回仅 `label-w2`，C 用 W2 查询；断言与 W1 键隔离、数据不串；④ 另建用户 E 有 App 授权 `owner/repo`（App mock 返回仅 `app-label`），E 查询 `repoLabels`（App 优先）返回 `app-label`，与 C/D 的 gh 数据/键对比；⑤ 检查 Redis 中 App/gh 键集合与返回数据 marker | ① A/B 均无 errors、`source==='GITHUB_APP'`、返回同一组标签；App 上游 `/labels` 总调用次数为 1（A 写缓存后 B 通过授权快照校验并命中共享 App 键，不重复请求上游——若实现为 B 重新签发/校验授权但不拉取，调用次数仍为 1）；Redis 仅共享键 `github:tracker:app:{tenantId}:{workspaceId}:owner/repo:labels`，无按用户隔离的 App 键；② C 返回 `label-c`、D 返回 `label-d`（无串用）；C 键 `github:tracker:gh:{C.userId}:{C.controllerId}:{C.workspaceId}:owner/repo:labels` 与 D 键 `github:tracker:gh:{D.userId}:{D.controllerId}:{D.workspaceId}:owner/repo:labels` 均存在且不同；C 二次查询不新增命令命中自身缓存，D 首次必须收到自己的 `github:tracker` `label_list` 命令（未读 C 缓存）；③ C 的 W1/W2 数据不串，W2 键以 `{C.userId}:{C.controllerId}:{W2.workspaceId}` 区分（或控制器/工作目录组合），后续切换回 W1 仍命中各自缓存；④ E 返回 `app-label` 且 `source==='GITHUB_APP'`，存在独立 App 键，未读 C/D gh 键、未发 gh 命令；C/D 未出现 App 数据；⑤ Redis 键集合符合来源隔离命名空间，值互不混用，响应/缓存值不含 token/Authorization |
| API-LBL9 | 未授权不读/不写缓存、无负缓存与 Redis 键精确断言 | ① 用户 A（工作区 W1、tenant T1）App 授权 `owner/repo`，调 `repoLabels` 成功并记录 App 缓存键值（`label-ok`）；② 用户 B 在独立租户/工作区 T2/W2 下绑定一个仅授权其他仓库（如 `other/repo`）的 `GitHubAccount`/`GitHubInstallation` 夹具（不含 `owner/repo`），调 `repoLabels({repoFullName:'owner/repo'})` 并再调一次；另建/另用无任何 GitHub 账号的用户 B0（无 gh 上下文）调 `repoLabels({repoFullName:'owner/repo'})` 一次作为独立子步骤；③ 用户 C 绑定 App 安装但 `permissions.read=false` 调 `repoLabels`，记录 Redis 键；④ 随后 `updateInstallationFixture` 将该仓库 `permissions` 改为 `read=true`（或补授权），C 再调 `repoLabels`；⑤ 用户 D 有在线 gh 上下文（origin `owner/repo`）先成功查询写入 gh 键，再请求 `owner/other`（origin 不一致）记录错误与键；⑥ 直读 Redis 检查本用例涉及键名/TTL，并扫描值 | ① A 成功并存在 `github:tracker:app:${W1.tenantId}:${W1.workspaceId}:owner/repo:labels`；② B 两次均 `GITHUB_REPO_NOT_AUTHORIZED`（有账号但未授权目标仓库，不返回 A 的 `label-ok`，不泄露仓库存在性），mock 标签 calls 不增加，B 的 tenant/workspace 作用域无任何 `:labels` 键、无负缓存键；B0 按既有 `resolveTrackerAuthorization` 语义返回 `GITHUB_NOT_BOUND`，同样不返回 A 缓存、不触达上游、不产生任何 `:labels` 键/负缓存；③ C `GITHUB_REPO_NOT_AUTHORIZED` 且无上游调用、无对应 `:labels` 键；④ 权限变更后 C 立即调用成功（证明授权实时解析、未缓存失败/拒绝结论），返回标签并写入缓存；⑤ D `owner/repo` 成功写入 `github:tracker:gh:{D.userId}:{D.controllerId}:{D.workingDirectoryId}:owner/repo:labels`；请求 `owner/other` 返回 `GITHUB_REPO_NOT_AUTHORIZED`、fake 无新标签命令、无 `owner/other` 键；⑥ 键名精确匹配 `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:labels` / `github:tracker:gh:{userId}:{controllerId}:{workingDirectoryId}:{repoLower}:labels`（`repoLower` 小写、无 token/原始标签名/路径泄露），TTL 均 `>0 && <=60`；键值无 token/Authorization/错误码；未授权/失败不读写缓存 |
| API-LBL10 | 既有 Tracker 契约与标签筛选零回归（`repoIssues(labels)` AND、详情标签同形、`repoLabels` 无新集合/错误码） | 复用既有 App 授权仓库与 Issue 夹具（`seedIssue`：Issue #1 标签 `bug`+`p1`、Issue #2 仅 `bug`、Issue #3 仅 `p1`、Issue #4 无标签，均 OPEN；mock GraphQL 按既有 AND 过滤）：① 调 `repoIssues(repoFullName:'owner/repo', state:OPEN, labels:['bug','p1'], page:1, perPage:20)`；② 调 `repoIssues(..., labels:['BUG','P1'])`（大小写变体 + AND）与单独 `repoIssues(..., labels:['BUG'])`（大小写变体 + 单标签）；③ 调 `repoIssueDetail(repoFullName:'owner/repo', number:1)`；④ 调 `repoLabels(repoFullName:'owner/repo')` 与既有查询并列读取；⑤ 检查 Redis 键集合与 DB 集合列表；⑥ 调既有 `repoPullRequests`/`repoPullRequestDetail`（或既有 API-GH 夹具）做轻量回归 | ① 无 errors；仅返回同时含 `bug` 与 `p1` 的 Issue #1（AND 语义未变）；每条 Issue 的 `labels` 元素仍为 `{name,color,description}` 同形；`source==='GITHUB_APP'`、`fetchedAt` ISO；② ②a `labels:['BUG','P1']`（大小写变体 + AND）仅返回同时含 `bug` 与 `p1` 的 Issue #1；②b 单独调 `labels:['BUG']`（大小写变体、单标签）返回 Issue #1 与 Issue #2（两者均含 `bug`），不包含 #3/#4（既有 mock/服务大小写不敏感匹配与 AND 口径不回归）；③ 详情 `issue.labels` 字段同形（name/color/description）且内容与既有夹具一致；④ `repoLabels` 返回 `{items, source, fetchedAt, truncated}`，元素类型与 Issue 标签同形；既有 issues 缓存键仍为 `github:tracker:app:{tenantId}:{workspaceId}:owner/repo:issues:OPEN:{labelsHash}:1:20`（含 `labelsHash`）且与 `:labels` 键并存、不互相覆盖/读取；⑤ `:labels` 键与既有 issues 键均存在且 TTL 正确（列表 30s、标签 60s，各在合法范围）；MongoDB `listCollections` 不出现新的标签集合（如 `repolabels`），无新增索引/迁移副作用；⑥ 既有 PR 查询与错误码（含无 `GITHUB_REPO_NOT_FOUND`）不回归；错误码枚举不新增 |

## 5. 失败判定与执行纪律

### 5.1 失败判定（任一条件触发用例失败/阻断验收）

1. 任一显式断言失败（GraphQL `data` 字段/排序/去重/颜色/描述/截断、错误 `extensions.code`/`message`/`managementUrl`/`retryAfterSeconds`、Redis 键名/TTL/值、mock 调用次数/URL/头、fake 命令载荷/结果键状态）。
2. **安全与权限红线**：未授权/不存在/跨工作区未统一 `GITHUB_REPO_NOT_AUTHORIZED` 或泄露仓库存在性差异；未授权请求触达上游或读/写缓存/生成负缓存；响应、错误、缓存值或测试输出出现 token、`Authorization`、mock 上游密钥/响应体标记（`SECRET_UPSTREAM_BODY_MARKER` 等）、内部路径；跨用户/跨控制器/跨工作目录/App 与 gh 缓存串用；`source`/`fetchedAt` 在 App/gh 通道混用。
3. **语义红线**：`repoLabels` 超过 500 项或 `truncated` 判定与 `Link`/501 规则不符（含第 5 页仍 next 未置 true、恰好 500 条误置 true、请求超过 5 页）；名称未按 Unicode code point 判长/大小写不敏感去重/升序；`refresh:true` 未穿透或失败覆盖旧缓存；`label_list` 载荷出现新增字段/非白名单字段/结果键未 DEL/错误码映射错误（`GH_NOT_FOUND` 映射为 Issue/PR not found 等）；`INVALID_PAYLOAD` 未降级为 `GITHUB_UPSTREAM_ERROR`。
4. **测试实现红线**：使用固定 `sleep` 代替 `waitFor` 作为通过条件；跳过/删除/弱化既有断言或修改既有 API-GH 用例适配新实现；直接写入缓存/结果键/DB 伪造被测业务结果；未清理本用例创建的文档/fake controller/定时器/mock 状态导致后续用例污染；未按 `tests/api/AGENTS.md` 串行执行，或与 `tests/e2e` 并行同一套服务；缺环境未显式 skip/标注原因即静默通过。
5. **实现门禁**：`tests/api` 或后端/controller/agent-gear/前端构建、lint、单测/浏览器测试任一失败；`graphql:check` 失败或生成物未提交；既有 Tracker/工作流/会话/多租户回归失败；出现未处理 Promise rejection/进程级 `internal error`（除契约预期错误外）。

### 5.2 回归执行清单（与新增用例串行）

```bash
# 建议执行顺序（同一套 Aspire 服务；全部串行）
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test
pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test
pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web test

# L3 API（先新增后既有回归，串行；禁止与 E2E 并行）
pnpm --dir tests/api test -- run src/agent-api/github-tracker-labels.test.ts
pnpm --dir tests/api test -- run src/agent-api/github-tracker.test.ts src/agent-api/github.test.ts src/agent-api/github-binding-workspace.test.ts src/agent-api/github-project-token.test.ts src/agent-api/github-webhook.test.ts src/agent-api/github-issues-webhook.test.ts src/agent-api/session-git-changes.test.ts src/agent-api/session-queue.test.ts src/agent-api/session-readonly.test.ts src/agent-api/session.test.ts src/agent-api/multi-tenant.test.ts src/agent-api/schema-index-invariants.test.ts src/agent-api/workflow.test.ts
pnpm --dir tests/api test

# L4 既有回归（与 API 串行；本需求不新增 E2E spec）
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e run test:isolated
```

- 新增 `tests/api/src/agent-api/github-tracker-labels.test.ts` 必须覆盖 `API-LBL1~10` 全部 ID（`describe`/`it` 标题保留 ID 便于筛选与验收追踪）；任一用例因环境缺失显式 skip 时必须在用例标题/输出标注原因（`API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`GITHUB_API_BASE`/`GITHUB_APP_PRIVATE_KEY`/`MONGODB_URI`/`REDIS_URL`），并在验收记录中写明可执行环境下的通过结果。
- 不修改既有 API-GH1~24 测试来适配新实现；如共享 fixture 追加字段/样例导致既有测试计数断言需要同步（仅更新期望样例清单），不得删除/弱化权限、隔离、错误文案与不变量断言。
- 测试执行前后确认无敏感信息输出（token/Authorization/上游响应体/完整标签描述）；Redis 清理仅限本用例记录的 `:labels`/结果键；失败时输出用例 ID、目标字段与脱敏摘要。

### 5.3 交付判定

- [ ] `tests/api/src/agent-api/github-tracker-labels.test.ts` 与 `github-tracker-support.ts`/`mock-github-server.ts` 扩展已提交；在 Aspire 环境下串行运行 `API-LBL1~10` 全绿。
- [ ] 新增/既有后端/controller/agent-gear/前端单测与回归全绿；`graphql:check` + `build` + `lint` 零错误；`apps/admin-web` 回归通过。
- [ ] `tests/e2e` `typecheck` 与既有相关回归通过（与 API 串行）；未新增 E2E spec、未把纯 UI/后端分支上浮 E2E。
- [ ] 全文测试未泄露/输出敏感凭据、上游响应体或未授权仓库数据；每个用例独立可重复执行、清理完整；领域模型与最终实现/契约一致。

