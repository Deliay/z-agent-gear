---
description: 应用内 GitHub Issue / PR 面板与 CI 失败 / Review 评论一键回传修复（Issue #892 / #515）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 精确文件任务：GraphQL 与 github:tracker 只读命令族契约、Agent API 仓库授权/只读 token/来源隔离缓存/双通道读取、workingDirectoryGitHubRepo 工作目录发现、Issue 一键创建 Worktree 会话与就绪派发、PR 反馈最新状态复核/8KB·4KB·24KB 裁剪与 QUEUE·STEER 投递、controller-api 与 agent-gear 只读 gh 白名单、agent-web Main Stage /github 面板与 PreviewPane PR 页签、TDD/DDD 落点、测试矩阵、无迁移数据模型与 Redis 键、上线单与计划期裁决
type: Permanent
tags: [GitHub, Issue, PullRequest, 实现方案, 实现计划]
---

# 应用内 GitHub Issue / PR 面板与 CI / Review 反馈回传修复 - 实现方案

**功能名称**：应用内 GitHub Issue / PR 面板与 CI / Review 反馈一键回传修复（Issue #892 / #515）
**关联提案**：[[../proposals/20261224-feat-in-app-github-issue-pr-panel.md]]（技术提案 v1.0，评审通过）
**关联 PRD**：[[../../product/draft/20261224-in-app-github-issue-pr-panel.md]]（PRD v1.0）
**关联 Issue**：[Deliay/z-agent-gear#892](https://github.com/Deliay/z-agent-gear/issues/892)（父方案 #888 · Phase 1 / P0-4），落地 [#515](https://github.com/Deliay/z-agent-gear/issues/515)，联动 #722（会话内 Git 交付闭环）与 #720（会话待发队列与运行中纠偏）
**计划版本**：v1.0
**创建日期**：2026-12-24
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261224-in-app-github-issue-pr-panel`
**主 PR**：[Deliay/z-agent-gear#901](https://github.com/Deliay/z-agent-gear/pull/901)（base: `main`；本实现方案、独立 API 集成测试 spec 与领域模型微调随本 PR 追加提交）
**领域模型影响**：上游提案已同步 `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`A0-GitHub集成/01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`。本计划**不新增聚合、字段、集合、索引或状态机**；按审核待确认 1 在计划期对齐「PR 列表 App REST `Link` 响应头判 `hasMore`」口径并回写 `A0-GitHub集成/00-上下文概览.md` 与 `01-聚合与实体.md`（仅口径修正，不改领域事实/契约）。

> 本计划是已评审 [[../proposals/20261224-feat-in-app-github-issue-pr-panel.md]]（技术提案 v1.0）与 [[../../product/draft/20261224-in-app-github-issue-pr-panel.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、核心机制与决策以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、子项目任务（contract / backend / frontend / infra / qa）与精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261224-feat-in-app-github-issue-pr-panel-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/github-tracker.test.ts` 与 `github-tracker-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 拆解为可执行任务，落地以下七组改动：

1. **契约与静态防线（contract）**：`contracts/github.graphql` 追加 `RepoListState`、`GitHubTrackerSource`、`RepoIssueState`、`RepoPullRequestState`、`RepoCheckStatus`、`RepoCheckConclusion`、`GitHubTrackerErrorCode`、`RepoIssueLabel` / `RepoIssueSummary` / `RepoIssueComment` / `RepoIssueDetail` / `RepoIssueConnection` / `RepoPullRequestSummary` / `RepoCheckRun` / `RepoReviewComment` / `RepoReviewThread` / `RepoPullRequestDetail` / `RepoPullRequestConnection`、`WorkingDirectoryGitHubRepo` 与 `workingDirectoryGitHubRepo` / `repoIssues` / `repoIssueDetail` / `repoPullRequests` / `repoPullRequestDetail`；`contracts/agent-session.graphql` 追加 `PrFeedbackDeliveryMode`、`CreateSessionFromIssueInput`、`DispatchPrFeedbackInput`、`CreateSessionPayload` 可空增量字段（`queuedPrompt` / `contextAccepted` / `code` / `error`）、`sessionPullRequestDetails`、`createSessionFromIssue`、`dispatchPrFeedbackToSession`；`contracts/agent-session-websocket.md` 追加只读 `github:tracker` 命令族与 `github:tracker:result`/结果键约定；新增共享协议 fixture `contracts/fixtures/github-tracker-protocol.json`。`servers/agent-api/src/graphql/schemas/{github,session}.ts` 逐字段镜像并新增/更新双写守卫测试。
2. **GitHub Tracker 只读读取服务（backend / agent-api）**：`github.ts` 扩展只读仓库级 token 档案（独立缓存键、不覆盖既有写 token 缓存）与 REST/GraphQL 读取（Issue GraphQL `repository.issues` 游标切片、PR REST `state=open|closed|all` + `Link` 响应头 `hasMore`、Review Threads GraphQL、Check Runs REST、Actions Job 日志尾部有界读取、10s 超时与错误归一）；新增 `github-tracker-errors.ts`、`github-tracker-auth.ts`、`github-tracker-service.ts` 实现 App 优先 / 工作目录或会话上下文 `gh` 只读回退、来源隔离 Redis 30s/60s 缓存、`refresh` 穿透、错误/限流/权限降级、`workingDirectoryGitHubRepo` 工作目录仓库发现与全部读模型映射/排序/截断。
3. **Issue 一键创建 Worktree 会话（backend / agent-api）**：新增 `github-tracker-prompt.ts`（Issue 初始任务与 PR 反馈提示词装配、UTF-8 安全预算裁剪）与 `github-issue-session.ts`（预校验 → 读取 Issue → 结构化初始任务 → `sessionService.create(enableWorktree:true, worktreeBranchSuffix:"issue-<编号>")` → `SessionQueuedPrompt` 入队 → 会话就绪 `idling` 一次性直接 `sessionQueueDispatcher.tryDispatch` 派发，禁止外层重复 `runExclusive`；入队失败保留会话并返回 `contextAccepted=false` + `code=GITHUB_ISSUE_CONTEXT_QUEUE_FAILED`）。
4. **PR 反馈回传修复（backend / agent-api）**：新增 `pr-feedback-dispatch.ts` 完成固定顺序守卫（归属 → 显式拦截 `session.status === 'ended'` 逐字 `session is ended` → `assertWorkspaceWritable` / `assertSessionWritable` → 会话 PR 与入参一致 `PR_SESSION_MISMATCH` → 去重/上限/空选择校验 → 绕过缓存重读最新 PR 详情复核失败类 Check 与未解决 Thread，失效整单 `GITHUB_FEEDBACK_STALE` → 失败 Check 日志尾部获取/降级 → 8KB/4KB/24KB 预算提示词 → 复用 `SessionQueueService.enqueue + settleAfterMutation`（QUEUE）或 `SessionQueueSteeringService.steer`（STEER））；`git-changes-service.ts` 暴露会话当前分支 PR 解析 helper 供复核；`sessionPullRequestDetails` 复用既有 PR 解析与 Tracker 详情读取。
5. **控制器只读 gh 回退（backend / controller-api + packages/agent-controller）**：`controller-api` 新增 `GitHubTrackerRelayService`（`github:tracker` 命令参数白名单/二次校验、向控制器转发 `github:tracker`、结果写 Redis `github:tracker:{requestId}` EX 60、控制器不可用或非法载荷即时写失败回执），接线 `session-command.ts` 与 `socketio.ts` 结果回流；`agent-gear` 新增 `GitHubTrackerHandler`（固定 `gh` 子命令/字段白名单、`execFile` 参数数组禁 shell、10s 超时、输出上限、仅保留 ≤8KB 日志尾部并标注截断、仓库与 path origin 一致校验、错误分类不透传原文），接线 `socketio-client.ts`；两端用共享 `contracts/fixtures/github-tracker-protocol.json` 做双向协议测试。
6. **前端闭环体验（frontend / agent-web）**：新增 Main Stage 独立路由 `/github`（归属 hosts 领域高亮，不新增 Activity Rail/底部导航）、`GitHubTrackerPage` / `GitHubTrackerPanel` 主从列表详情与深链、入口（HostsPanel 顶部全局入口 + WorktreeSidebarGroup 工作目录/项目行入口 + WorkingDirectorySection 设置快捷入口）、Issue 详情创建会话确认弹窗、PR 详情 Checks/Review Threads 与反馈选择器（多选/全选未解决/补充说明 2000 字草稿/「加入队列」「立即纠偏」/只读禁用与恢复提示）、`GitChangesPanel` PR 状态区 CI/Review 汇总与「查看 PR 详情」、`PreviewPane` 新增 `kind: 'pr'` 单例页签与 `PreviewTabBar`/`preview` store 扩展、错误码中文映射与 GraphQL Codegen 类型接入；复用 `MarkdownContent`、`Checkbox`、`Button`、`SegmentedControl`、`Dialog`、`toast`，遵循 UI/UX 规范。
7. **测试与文档收口（qa / infra）**：后端单测/迁移守卫/build、controller/agent-gear 协议与 handler 测试、前端 L1/L2 unit+browser 测试、独立 L3 API spec 落地与既有回归、≤1~2 条 L4 黄金路径（与 API 串行）；无数据库迁移/新集合/新索引/新增必需环境变量；领域模型微调、上线单与验收 checklist 完成。

### 1.2 在范围

- **contract**：`contracts/github.graphql`、`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/fixtures/github-tracker-protocol.json`；`servers/agent-api/src/graphql/schemas/{github,session}.ts` 与守卫测试。
- **backend**：`servers/agent-api`（GitHub 读取/token/授权/缓存/错误、工作目录发现、Issue 建会话、PR 反馈回传、GraphQL resolver 接线与错误映射）；`servers/controller-api`（`github:tracker` 转发与结果键）；`packages/agent-controller`（只读 `GitHubTrackerHandler` 与 socket 接线）。**不改动 `servers/admin-api`、`servers/cloud-controller`、`servers/admin-web`**（审计理由见 §3.2.4 / §3.3.2）。
- **frontend**：仅 `apps/agent-web`（路由/页面/组件/入口/预览 store/Git 面板汇总/GraphQL 操作与错误文案/测试）；复用的既有 UI 组件与 `MarkdownContent` 不改语义。
- **infra / docs / qa**：本实现方案、独立 API 集成测试 spec、领域模型 A0 两处口径微调、`tests/api` 新套件与既有回归、`tests/e2e` 精简黄金路径与既有回归、`tests/api/src/mock-github-server.ts` 的 Tracker mock 扩展。

### 1.3 不在范围

- **应用内写回 GitHub**：不实现创建/编辑/关闭 Issue、发表/回复评论、提交 Review、重跑 Actions、Merge/关闭 PR；`github:tracker` 严格只读。
- **PR 全量 Diff 浏览 / Actions 日志全文浏览器 / 通知订阅或后台自动修复**：仅展示变更统计与 Review Thread 的 Diff Hunk，仅回传失败 Check 的有界日志尾部。
- **从 PR 一键创建新会话**：本期 PR 反馈只回传到当前或关联会话，不提供绕过会话 PR 关联的任意注入入口。
- **`servers/admin-api`、`servers/cloud-controller`、`apps/admin-web`**：零改动（无新契约消费、无 GitHub Tracker 业务或 UI，不触碰容器生命周期/模型计费/管理员配置）。
- **数据库变更**：不新增集合/字段/索引/迁移，不修改 `SessionQueuedPrompt` / `SessionPullRequest` 字段集合或状态机，不改 `SessionReadOnlyReason` 六场景与队列/纠偏语义。
- **环境与部署编排**：不新增必需环境变量、Redis 频道、SSE 通道、依赖包、端口、Volume；`aspire/**`、`deploy/**` 文件零改动（agent-gear 新代码随既有 worker 镜像自举/发布产物更新，见 §7.1）。
- **多托管平台**：仍仅 `github.com`；不支持 GitLab / Bitbucket / GitHub Enterprise Server；不做 GraphQL 订阅/Webhook 新事件。
- **测试边界**：不依赖真实 GitHub 网络、真实 K8s/云容器、真实 LLM；不新增 UI 穷举 E2E（纯 UI/溢出下沉 L2，后端分支下沉 L3）；不在 `tests/api` 内杀/重启服务进程。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与守卫<br/>contracts/*.graphql + agent-session-websocket.md + 协议 fixture<br/>agent-api schemas 镜像 + 双写守卫测试（先红）"]
    P1["Phase 1 agent-api 读取底座<br/>github.ts 只读 token/REST/GraphQL<br/>errors/auth/tracker service + prompt<br/>单测：授权/缓存/映射/错误/预算"]
    P2["Phase 2 agent-api 编排服务<br/>git-changes-service 会话 PR helper<br/>github-issue-session / pr-feedback-dispatch<br/>单测：预检查/就绪派发/复核/守卫/投递"]
    P3["Phase 3 GraphQL 接线<br/>resolvers/github.ts + session.ts<br/>错误映射/参数校验/resolver 单测"]
    P4["Phase 4 控制器只读回退<br/>controller-api relay/session-command/socketio<br/>agent-gear handler/socket 接线<br/>共享 fixture 双向协议测试"]
    P5["Phase 5 agent-web L1/L2<br/>codegen + 操作/错误映射/路由/入口<br/>页面与组件 + preview store/PR 页签<br/>GitChangesPanel 汇总 + unit/browser 测试"]
    P6["Phase 6 QA 收口<br/>API-GH1~24 落地 + 串行回归<br/>E2E 黄金路径 + 领域模型口径微调<br/>上线单与验收 checklist"]

    P0 --> P1
    P1 --> P2
    P2 --> P3
    P0 --> P4
    P4 --> P3
    P0 --> P5
    P3 --> P5
    P3 --> P6
    P4 --> P6
    P5 --> P6
```

- **Phase 0 契约先行**：先改 `contracts/github.graphql`、`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/fixtures/github-tracker-protocol.json`，同步 `servers/agent-api/src/graphql/schemas/{github,session}.ts` 与 `*.test.ts` 双写守卫（RED→GREEN）；随后在 `apps/agent-web` 执行 `graphql:codegen` 生成类型（生成物不手改；前端操作文档在 Phase 5 写入后再执行一次 codegen）。
- **Phase 1 读取底座**：依赖契约与 schema；先写 `github.test.ts` / `github-tracker-{errors,auth,service,prompt}.test.ts` 锁定 token 权限档案/缓存键/TTL/`refresh`/映射/排序/截断/错误码/UTF-8 预算（RED→GREEN），再实现 `github.ts` 扩展与新增服务。App 通道与 gh 命令协议适配可先用 mock Redis/发布函数单测，不依赖 controller-api。
- **Phase 2 编排服务**：依赖 Phase 1；先写 `git-changes-service.test.ts`（会话 PR 上下文解析）与 `github-issue-session.test.ts`、`pr-feedback-dispatch.test.ts`（预检查零副作用、就绪触发器直接 `tryDispatch` 不嵌套锁、显式 `ended` 拦截、固定守卫顺序、最新详情复核、QUEUE/STEER 委托与提示词预算），再实现 `git-changes-service.ts` helper、`github-issue-session.ts`、`pr-feedback-dispatch.ts`。
- **Phase 3 GraphQL 接线**：依赖 Phase 2 与 Phase 4（gh 回退可由 Phase 1/2 mock 先测）；先改 `resolvers/github.ts`、`resolvers/session.ts` 与 `github.test.ts`/`session.test.ts`（未认证/参数校验/错误码/managementUrl/retryAfterSeconds/新增查询与 mutation），再确保 `resolvers/index.ts` 合并清单无需新增类型级 resolver（审计见 §3.2.1）。
- **Phase 4 控制器只读回退**：可与 Phase 1~3 并行；先写共享 fixture 与两端测试（`controller-api` relay/command/socketio、`agent-gear` handler/socket 接线），再实现 `GitHubTrackerRelayService`、`GitHubTrackerHandler` 与接线；两端使用同一 fixture 同步提交。
- **Phase 5 前端**：依赖 Phase 0 契约与 Phase 3 GraphQL 字段稳定（Mock 可先于后端联调）；顺序：`graphql:codegen` + `github-tracker.ts` 操作/错误映射/纯 helper/路由与 store 测试（RED→GREEN）→ 入口（HostsPanel/WorktreeSidebarGroup/WorkingDirectorySection）→ `GitHubTrackerPage`/`GitHubTrackerPanel` → Issue 详情/创建会话弹窗 → PR 详情/反馈选择器 → `GitChangesPanel` 汇总与 `PreviewPane` PR 页签 → browser 溢出/窄屏/焦点用例 → `graphql:check` + `build` + `lint` + `test:unit` + `test:browser`。
- **Phase 6 QA 收口**：按独立 API spec 落地 `tests/api/src/agent-api/github-tracker.test.ts` + support（先写 RED，禁止放宽断言），扩展 `tests/api/src/mock-github-server.ts`；启动 Aspire 后逐组修复；最后**串行**跑新增 + 既有 API 回归，再**串行**跑 E2E（严禁 API 与 E2E 并行同一套服务）；完成领域模型口径微调、上线单与 checklist。
- **发布顺序**：先发布 `controller-api` 与带 `GitHubTrackerHandler` 的 `agent-gear`（否则旧控制器收到 `github:tracker` 不识别会超时归一 `GITHUB_GH_UNAVAILABLE`，功能降级但服务不崩）→ 发布 `agent-api`（新契约/读取/建会话/回传）→ 再发布 `agent-web`（消费新字段与 `/github` 路由）；`admin-api`/`cloud-controller` 保持原版本；无数据库迁移与特殊顺序。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 既有文件变更；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts(x)` 一并更新；本表列出关键测试文件与覆盖点，完整测试矩阵见 §5。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/github.graphql` | 修改 | 追加提案 §3.1.1~§3.1.3 全部增量：枚举 `RepoListState` / `GitHubTrackerSource` / `RepoIssueState` / `RepoPullRequestState` / `RepoCheckStatus` / `RepoCheckConclusion` / `GitHubTrackerErrorCode`（无 `GITHUB_REPO_NOT_FOUND`）；读模型 `RepoIssueLabel` / `RepoIssueSummary` / `RepoIssueComment` / `RepoIssueDetail` / `RepoIssueConnection` / `RepoPullRequestSummary` / `RepoCheckRun` / `RepoReviewComment` / `RepoReviewThread` / `RepoPullRequestDetail` / `RepoPullRequestConnection` / `WorkingDirectoryGitHubRepo`；`extend type Query` 追加 `workingDirectoryGitHubRepo(controllerId: ID!, workingDirectoryId: ID!)`、`repoIssues`、`repoIssueDetail`、`repoPullRequests`、`repoPullRequestDetail` 及参数默认值/注释（`repoFullName` 格式、`page 1..1000`、`perPage 1..50`、`labels` ≤10/+50 字符、`controllerId`/`workingDirectoryId` 成对、`refresh`、`state` 语义、详情含 `repoFullName/source/fetchedAt`、截断标志、限流 `retryAfterSeconds` 与 `GITHUB_SCOPE_INSUFFICIENT.extensions.managementUrl`、`session:{sessionId}` gh 上下文口径说明）。 | 提案 §3.1.1~§3.1.3；PRD 功能点 1/4；审核结论 |
| `contracts/agent-session.graphql` | 修改 | 追加 `enum PrFeedbackDeliveryMode { QUEUE STEER }`、`input CreateSessionFromIssueInput`（`repoFullName` / `issueNumber` / `controllerId` / `workingDirectoryId` / `acpServerType = "opencode"` / `modeId` / `modelId`）、`input DispatchPrFeedbackInput`（`repoFullName` / `pullRequestNumber` / `checkRunIds = []` / `reviewThreadIds = []` / `customInstruction` / `deliveryMode = QUEUE`）；`type CreateSessionPayload` 追加可空字段 `queuedPrompt: QueuedPrompt`、`contextAccepted: Boolean`、`code: GitHubTrackerErrorCode`、`error: String`（其余入口 null）；`extend type Query` 追加 `sessionPullRequestDetails(sessionId: ID!): RepoPullRequestDetail`；`extend type Mutation` 追加 `createSessionFromIssue(input: CreateSessionFromIssueInput!): CreateSessionPayload!` 与 `dispatchPrFeedbackToSession(sessionId: ID!, input: DispatchPrFeedbackInput!): QueuedPrompt!` 及固定校验顺序/错误码注释（显式拦截 `status==='ended'`、`PR_SESSION_MISMATCH`、`GITHUB_FEEDBACK_STALE`、`GITHUB_FEEDBACK_EMPTY`、只读六场景/队列守卫复用）。 | 提案 §3.1.4 / §3.2.1 / §5.2~§5.3；PRD 功能点 2/3 |
| `contracts/agent-session-websocket.md` | 修改 | 在命令族/结果事件表与 `session:command` 详节追加只读 `github:tracker`（`issue_list` / `issue_detail` / `pr_list` / `pr_detail` / `check_log`；载荷字段白名单、数字/形态/长度/范围校验、`action=check_log` 至少 `checkRunId` 或 `jobId`、`check_log` 返回 `{text,truncated,source}` 仅保留尾部 ≤8KB 且成功可 `text=null`）与 `github:tracker:result`；结果键 `github:tracker:{requestId}` JSON `EX 60`，载荷 `{success, data?, code?, error?, retryAfterSeconds?}`、`code ∈ GH_UNAVAILABLE / GH_SCOPE_INSUFFICIENT / GH_RATE_LIMITED / GH_NOT_FOUND / INVALID_PAYLOAD`；明确不下发/不返回凭据、不落盘、不写 GitHub、不新增 SSE。 | 提案 §3.3 / §3.4；`controller-api/AGENTS.md` 跨服务协议双向验证约束 |
| `contracts/fixtures/github-tracker-protocol.json` | 新增 | 共享真实协议 fixture：至少覆盖 `github:tracker` 请求（`issue_list` / `issue_detail` / `pr_list` / `pr_detail` / `check_log` 含 `jobId+runId`）与 `github:tracker:result` 成功/失败码/`check_log` 超长尾部样例；供 `servers/controller-api` 与 `packages/agent-controller` 双向测试直接读取（不各自复制 mock 载荷）；含预期错误码分类样例（限流/权限/不可用/非法载荷）。 | `controller-api/AGENTS.md` 跨服务协议约束；提案 §3.3 |
| `servers/agent-api/src/graphql/schemas/github.ts` | 修改 | 与 `contracts/github.graphql` 逐字段镜像新增枚举/类型/查询（含注释或关键语义保持同步）；保留既有 GitHub 账号/安装/提交设置定义不变。 | 提案 §3.1；`backend-rules.md` |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 与 `contracts/agent-session.graphql` 逐字段镜像新增 `PrFeedbackDeliveryMode`、两个 input、`CreateSessionPayload` 可空字段、`sessionPullRequestDetails` 查询与两个 mutation；不修改既有 `CreateSessionInput` / `SessionPullRequest` 字段。 | 提案 §3.1.4；`backend-rules.md` |
| `servers/agent-api/src/graphql/schemas/github.test.ts` | 新增 | 契约双写守卫：两份 SDL 的新增枚举成员（`GitHubTrackerErrorCode` 逐项且确认无 `GITHUB_REPO_NOT_FOUND`）、`Repo*`/`WorkingDirectoryGitHubRepo` 字段名与可空性、`workingDirectoryGitHubRepo` / 四个 Tracker 查询参数默认值与返回类型逐字一致；既有 GitHub 账号/提交设置字段不回归。 | 提案 §3.1；`backend-rules.md` 双写守卫 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约双写守卫更新：`PrFeedbackDeliveryMode`、`CreateSessionFromIssueInput`/`DispatchPrFeedbackInput` 字段与默认值、`CreateSessionPayload` 新可空字段、`sessionPullRequestDetails`/`createSessionFromIssue`/`dispatchPrFeedbackToSession` 签名；既有字段/枚举/查询计数断言同步且不回归。 | 提案 §3.1.4；`backend-rules.md` |
| `servers/agent-api/src/graphql/schemas/index.ts` / `servers/agent-api/src/graphql/resolvers/index.ts` | 零改动（审计） | `githubTypeDefs` 与 `sessionTypeDefs` 已注册；新查询/mutation 在既有 `githubResolvers`/`sessionResolvers` 的 `Query`/`Mutation` 合并；读模型均为普通对象映射，不新增类型级字段 resolver。实现时若新增类型级 resolver 必须在 `resolvers/index.ts` 登记并补单测。 | `backend-rules.md` resolver 合并清单 |

**契约影响声明**：全部为**追加式兼容变更**（新增枚举值、可空字段、新类型、新查询/新 mutation）；旧客户端不查询新字段可继续工作；既有 `CreateSessionPayload` 调用返回新字段为 `null`；既有 `sessionPullRequest` / `createSessionPullRequest` / `git:*` 命令与 `githubAccounts` 等字段不重命名、不删除、不收紧可空性。`contracts/admin-*.graphql`、`contracts/cloud-host.graphql`、`contracts/observability.md` 不改；`contracts/agent-session-websocket.md` 仅追加只读命令族说明。

### 3.2 backend

#### 3.2.1 agent-api GitHub Tracker 读取、授权与缓存

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/github.ts` | 修改 | ① **只读 token 档案**：新增 `readRepoTokenCache`（独立于既有 `repoTokenCache`，key 仍按 `accountId:repoLower` 且加只读档案前缀/独立 Map；导出 `resetReadRepoTokenCache` 或扩展 reset 同时清空两档，既有 `resetRepoTokenCache` 行为不回归）；新增 `createRepoScopedReadToken(accountId, repoFullName)` 与按用户解析的只读授权方法（返回匹配的 `accountId` / `installationId` / `managementUrl` / 仓库快照），请求权限 `metadata: read` 隐式 + `contents/issues/pull_requests/checks/actions: read`；token 签发/创建 422/403 权限类错误返回可归一为 `GITHUB_SCOPE_INSUFFICIENT` 的错误（附 matched `managementUrl`），错误信息不包含 GitHub 响应体/token；若同仓库写 token 未临近过期可选择复用读，但只读档案必须保证仅有读权限的安装可用；既有 `createRepoScopedToken` / `createRepoScopedTokenForUser` / `mintRepoToken` 写档案行为与缓存不变（既有 PR 创建/查看零回归）。② **只读 REST/GraphQL 客户端能力**：新增 10s 超时 + 注入 `GITHUB_API_BASE` 的读取方法/helper：`fetchRepoIssuesGraphQL(repoFullName, {state, labels, page, perPage})`（GraphQL `repository.issues(states, labels, first, after)` 从首页游标推进到目标逻辑页并切片、最多 10 个上游批次、取 `pageInfo.hasNextPage/endCursor` 与评论总数、天然排除 PR）、`fetchRepoIssueDetail`（GraphQL `repository.issue` 含 body/labels/author/comments 连接；评论上限 100 + `commentsTruncated`）、`fetchRepoPullRequestsREST(repoFullName, {state, page, perPage})`（`GET /repos/{o}/{r}/pulls?state=open / closed / all&sort=updated&direction=desc&page=&per_page=`，**精确 page/per_page，解析响应头 `Link` 是否含 `rel="next"` 作为 `hasMore`**，不偏移 `perPage+1`）、`fetchRepoPullRequestDetail`（先取 PR 基础 `head.sha`/统计，再并行取 issue comments（`per_page=100`）、GraphQL `pullRequest.reviewThreads(first:100)`（`id,isResolved,isOutdated,path,line,originalLine,diffHunk,comments(first:50){nodes{id,body,author{login,avatarUrl},createdAt,url}}`）、REST `commits/{head.sha}/check-runs?per_page=100`；Check output 摘要摘录 ≤2KB；任一子读取权限类失败整体报 `GITHUB_SCOPE_INSUFFICIENT`，不返回不完整详情冒充成功）、`fetchCheckRunJobLogTail(repoFullName, checkRun)`（从 `details_url` 解析 Actions `job_id`/`run_id`，`GET /repos/{o}/{r}/actions/jobs/{job_id}/logs` 跟随重定向、10s 超时、流式/有界读取最多 1MiB 并只保留尾部 ≤8KB，失败返回 null 由调用方降级 output 摘要；不缓存/不写日志/不落库）。③ 新增纯函数 `parseGitHubPullRequestUrl(url)`（仅 `https://github.com/{o}/{r}/pull/{n}` 形态，拒绝其他 host）供会话 PR 校验复用；既有 `resolveRepoFullNameForSession` / `normalizeOriginToRepoFullName` / PR 创建查询保持不变。④ `GITHUB_API_BASE` 沿用既有配置，不新增 env。 | 提案 §3.1.2 / §3.2.1 / §4.2 / §5.1 / §5.3；审核待确认 1 |
| `servers/agent-api/src/services/github-tracker-errors.ts` | 新增 | 定义 `GitHubTrackerErrorCode`（与契约逐项一致，无 `GITHUB_REPO_NOT_FOUND`）、`GitHubTrackerError`（`code`/安全 `message`/可选 `managementUrl`/`retryAfterSeconds`）与 `toGitHubTrackerGraphQLError(err)`；归一工具：HTTP/上游状态→错误码（404 仓库→`GITHUB_REPO_NOT_AUTHORIZED`、Issue 404→`GITHUB_ISSUE_NOT_FOUND`、PR 404→`GITHUB_PR_NOT_FOUND`、403 权限/422 token 权限→`GITHUB_SCOPE_INSUFFICIENT`、429 或 403 + `x-ratelimit-remaining:0`→`GITHUB_RATE_LIMITED` 并从 `Retry-After`/`x-ratelimit-reset` 计算非负 `retryAfterSeconds`、网络/超时/5xx→`GITHUB_UPSTREAM_ERROR`、参数错误→`GITHUB_VALIDATION_ERROR`）、gh 结果 `GH_*`→契约错误码（`GH_UNAVAILABLE`→`GITHUB_GH_UNAVAILABLE`、`GH_SCOPE_INSUFFICIENT`→`GITHUB_SCOPE_INSUFFICIENT`、`GH_RATE_LIMITED`→`GITHUB_RATE_LIMITED`、`GH_NOT_FOUND`→按调用上下文映射 Issue/PR/仓库未授权、`INVALID_PAYLOAD`→`GITHUB_UPSTREAM_ERROR`）；禁止把上游响应体/请求头/token/gh stderr 放入 `message`/`extensions`。 | 提案 §3.2.1 / §3.2.5 降级矩阵 / §5.5 |
| `servers/agent-api/src/services/github-tracker-auth.ts` | 新增 | `GitHubTrackerAuthResolver`（或纯函数集合）：① App 通道：用 `GitHubAccount.find(actorFilter(userId))`（共享读：当前工作区 ∪ 本租户全局工作区）遍历账号，经现有 `installationsForAccount` 口径关联 `GitHubInstallation`（禁止按 repoFullName 全局查安装），`repos[].fullName` 大小写不敏感精确匹配且 `permissions.read === true`；返回 `{source:'GITHUB_APP', accountId, installationId, managementUrl}`，否则 null/抛未授权；② `gh` 回退前置校验：必须提供 `controllerId + workingDirectoryId`（成对）或内部会话上下文（`sessionId` + 会话控制器/路径）；工作目录经 `WorkingDirectory`/兼容旧集合读取并按当前用户可见性与控制器归属校验；控制器在线（本地 `status==='online'`；云容器还要求 `CloudHost.status==='RUNNING'` 且 `deletedAt:null`）；仓库解析顺序 `CloudHostGithubBinding` 路径匹配（复用/抽取 `findBoundRepoFullName`）→ 控制器 `git:status` 返回的 `originUrl` 经 `githubService.normalizeOriginToRepoFullName` 归一（仅 github.com；注意 `detectGitRepo` 的 `git:check` 不返回 origin，必须取 `git:status`/等价只读命令）；解析结果与请求 `repoFullName` 大小写不敏感比较一致，否则 `GITHUB_REPO_NOT_AUTHORIZED`；控制器离线/超时/缺失→`GITHUB_GH_UNAVAILABLE`；无任何可见 GitHub 账号/安装且无可用上下文→`GITHUB_NOT_BOUND`，有账号但未命中/不可见/只读权限缺失→统一 `GITHUB_REPO_NOT_AUTHORIZED`；③ `workingDirectoryGitHubRepo` 发现逻辑：校验 `controllerId + workingDirectoryId` 归属/可见（不存在/不可见统一 `Working directory not found`），按上述 binding → `git:status` 解析 `repoFullName`，App 命中返回 `{repoFullName, source:'GITHUB_APP', canBrowse:true, code:null}`；未命中但控制器在线且上下文有效返回 `{repoFullName, source:'GH_CLI', canBrowse:true, code:null}`；控制器离线返回 `canBrowse:false` + `GITHUB_GH_UNAVAILABLE`；无法解析/无来源返回 `{repoFullName:null, source:null, canBrowse:false, code:null}`；**不缓存授权结论**、不泄露内部路径/token。 | 提案 §3.2.1 / §3.1.3 / §4.2 纪律 6；代码事实 `findBoundRepoFullName` / `normalizeOriginToRepoFullName` / `actingFilter` |
| `servers/agent-api/src/services/github-tracker-service.ts` | 新增 | 主服务 `githubTrackerService`（及测试可注入依赖/构造器）：① 输入校验：`repoFullName` trim + 正则 `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`；`page 1..1000`、`perPage 1..50`、`number` 正整数、`labels` ≤10 且每个 trim 非空 ≤50 字符、`controllerId`/`workingDirectoryId` 成对；非法抛 `GITHUB_VALIDATION_ERROR` 或 `BAD_USER_INPUT`；② 授权先行：先调 `github-tracker-auth` 得到来源/权限（失败不读/不写缓存、不做负缓存），再读缓存；③ 缓存：Redis 键严格按提案 §4.2：`github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:issues:{state}:{labelsHash}:{page}:{perPage}` / `...:issue:{number}` / `...:prs:{state}:{page}:{perPage}` / `...:pr:{number}`（列表 30s、详情 60s；`labelsHash` 为排序规范化标签短哈希）；`github:tracker:gh:{userId}:{controllerId}:{contextKey}:{repoLower}:...`（`contextKey=workingDirectoryId` 或 `session:{sessionId}`；绝不跨用户/控制器/上下文/来源共享）；值 `{data, fetchedAt, source}`；`refresh:true` 跳过读、成功覆盖并更新 `fetchedAt`，失败不覆盖旧缓存；Redis 读写异常只 warn（`{ err }`）并降级直连；缓存值反序列化/结构校验失败丢弃重拉；④ 读取编排：App 走 `github.ts` 读取方法；gh 经 `session:command` 发布 `{type:'github:tracker', requestId, controllerId, path, action, repoFullName, ...}` 并轮询 Redis `github:tracker:{requestId}`（约 12s 超时），读取成功即 `del`，结果码归一错误；映射为契约读模型（Issue/PR 摘要与详情 `repoFullName/source/fetchedAt`、状态/作者 null/ISO 时间、PR `merged_at` 优先 `MERGED`、Check 排序失败类优先 + `completedAt` 降序/名称升序、`failureExcerpt` ≤2KB、评论/Thread/Check 单次上限 100 并置 `commentsTruncated`/`reviewThreadsTruncated`/`checkRunsTruncated`、Review Thread `line` 空回退 `originalLine` 语义/`isOutdated`/`comments` 时间升序/`body` 首条正文）；⑤ 暴露给编排服务使用的内部读取入口（支持会话上下文：`{userId, repoFullName, sessionId, controllerId, workingDirectoryId?, path}` 与强制 `refresh`/绕过缓存），以及 `workingDirectoryGitHubRepo`、`repoIssues`、`repoIssueDetail`、`repoPullRequests`、`repoPullRequestDetail`、`fetchCheckLogTail`（仅回传路径按需调用；gh 走 `action=check_log`，App 走 Actions Job 日志尾部；不可得返回 null 由 prompt 降级）；⑥ 日志：`component:'github-tracker'`，字段 `userId`/`workspaceId`/`repoFullName`/`number`/`source`/`cacheHit`/`durationMs`/`itemCount`/`checkCount`/`threadCount`/`truncated`；不记录 token/请求头/响应体/Issue/PR 正文/完整提示词。 | 提案 §3.1.2~§3.1.3 / §3.2 / §3.3 / §4.2 / §5.1 / §6.3；审核结论 |
| `servers/agent-api/src/services/github-tracker-prompt.ts` | 新增 | 纯函数/常量：① UTF-8 安全截断工具（按 code point/字节计数，不切裂多字节/代理对；保留开头/保留尾部两种模式，截断附明确标注如 `…（已截断）`、`…（日志前部已截断）`）；② `buildIssueContextPrompt(detail)`：节包含 `[GitHub Issue 任务]`、仓库、Issue `#编号 标题`、状态（Closed 明示）、作者、标签、链接、正文 Markdown、最近评论（最新优先纳入剩余预算，含作者/时间/正文）、任务要求（理解问题→在当前 Worktree 定位实现/修复→运行验证→必要时按会话既有 Git 交付流程提交/推送/创建 PR；不修改无关内容）；总预算 ≤24KB（24576 字节），正文超过 16KB 截断并标注，截断后仍保留链接；③ `buildPrFeedbackPrompt({pullRequestDetail, selectedCheckRuns, selectedReviewThreads, checkLogTails, customInstruction, generatedAt})`：固定头部（`[GitHub PR 反馈修复]`、仓库、PR `#编号 标题`、链接、`head → base`、生成时间、目标/验证/提交要求）、用户补充说明（清洗控制字符、trim、≤2000 字符，前置醒目）、失败 CI Checks 节（id/名称/结论/链接/摘要/日志尾部摘录，日志用 fenced code block 包裹并安全转义反引号序列/使用更长 fence）、未解决 Review Threads 节（id、`path:line` 或 `line unknown`、作者、outdated、Diff Hunk fenced block、评论正文与回复摘要）；预算算法：固定头部+补充说明 → 每条目标最小标识（Check 名称/结论/链接；Thread path:line/作者/outdated）保底 → 按输入顺序填摘录（单条 Check ≤8KB、单条 Thread ≤4KB、总 ≤24KB）→ 超总预算标「摘要因上下文长度上限省略，请分批发送」并列出标识行；最终 UTF-8 字节校验 ≤24KB；日志不可得时注明「日志摘录不可用」不阻塞；输出仅含被选中反馈与固定头部/补充说明，不夹带其他 PR 内容/token/内部路径；④ 导出预算常量（`TRACKER_PROMPT_MAX_BYTES=24576` 等）供单测与日志 `promptBytes` 复用。 | 提案 §5.2 / §5.3 提示词装配与预算；PRD 功能点 2/3 |

#### 3.2.2 agent-api Issue 建会话与 PR 反馈回传

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/git-changes-service.ts` | 修改 | 新增公共只读方法 `resolveSessionPullRequestContext(sessionId, userId)`（名称可按实现微调但职责固定）：复用既有 `requireSession` + `status` + `resolveRepoFullNameForSession` + App/`git:pr view` 解析路径，返回 `{pullRequest: PullRequestView, repoFullName: string, number: number}` 或 `null`；`repoFullName` 由 `parseGitHubPullRequestUrl(pullRequest.url)` 优先，回退 `resolveRepoFullNameForSession(origin/binding)` 归一；不改变既有 `getPullRequest` 行为与错误口径；`pr-feedback-dispatch.ts` 与 `sessionPullRequestDetails` 复用此 helper。补 `git-changes-service.test.ts` 覆盖 App/gh/无 PR/URL 解析失败回退。 | 提案 §5.3 目标 PR 一致性 / §5.4 会话 PR 解析 |
| `servers/agent-api/src/services/github-issue-session.ts` | 新增 | `githubIssueSessionService.createSessionFromIssue(userId, input)`：① 校验/守卫：`assertWorkspaceWritable(getWorkspaceContext())`（全局只读工作区拒绝 `global workspace is read-only`）；`repoFullName`/`issueNumber` 形态校验；`controllerId + workingDirectoryId` 归属当前用户且工作目录属于该控制器、控制器在线（云容器 RUNNING 且未删除）；`acpServerType` 经 `assertHarnessKey` 与云容器 `harnessTypes/harnessKeys` 允许集合校验；`modeId`/`modelId` 可选透传；② 读取 Issue：调用 `githubTrackerService.repoIssueDetail`（携带 `controllerId + workingDirectoryId` 作为 gh 回退上下文；未授权/不可见→`GITHUB_REPO_NOT_AUTHORIZED`，不存在→`GITHUB_ISSUE_NOT_FOUND`；Closed 不拒绝）；③ 生成初始任务 `buildIssueContextPrompt(detail)`；④ 创建会话：`sessionService.create(userId, {controllerId, workingDirectoryId, acpServerType, modeId?, modelId?, enableWorktree:true, worktreeBranchSuffix: 'issue-'+issueNumber})`（服务端派生后缀，不接受客户端覆盖；复用既有 `provisionWorktree`/`resolveWorktreeCommitter`；创建失败按既有清理，不残留会话）；⑤ 入队：`sessionQueueService.enqueue(sessionId, userId, {content: prompt, mode:'QUEUE'})`；成功返回 `{session, queuedPrompt, contextAccepted:true, code:null, error:null}` 并注册一次性就绪触发器；入队失败**不删除会话**，返回 `{session, queuedPrompt:null, contextAccepted:false, code:'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED', error:<安全可读原因>}` 并记 warn 日志（不含 prompt 正文）；⑥ 就绪触发器：`sessionService.onSessionStatus` 监听 `status==='idling'` + 立即检查一次当前 `getSessionStatusRaw(sessionId)`（避免竞态漏触发）；进程内按 `sessionId` 去重；超时上限 60s（定时器 `unref`）；触发时用 `resolveSessionWorkspaceByDoc(session)` 恢复会话所属工作区并通过 `runWithWorkspace(workspace, ...)`（个人/无 workspace 时 `undefined` 口径）**直接调用 `sessionQueueDispatcher.tryDispatch(sessionId, 'enqueue')`**，**禁止外层再包 `sessionQueueService.runExclusive`/`runExclusive`**（`KeyedMutex` 非可重入会抛 `KeyedMutex re-entrant lock detected`）；会话已 `ended`/超时则保留 `PENDING`（用户可在队列栏手动继续发送/重发）；不新增队列/消息字段，`metadata.queuedPromptId` 幂等键沿用既有派发；⑦ 日志 `component:'github-issue-session'` 含 `userId`/`workspaceId`/`repoFullName`/`number`/`controllerId`/`promptBytes`/`contextAccepted` 等，不记录正文。 | 提案 §5.2 / §3.2.1 会话维度 / §4.2；PRD 功能点 2；代码事实 `session.ts` 的 `onSessionStatus`/`getSessionStatusRaw`/`create`、`session-queue-dispatcher.ts` `tryDispatch` 内部 `runExclusive` |
| `servers/agent-api/src/services/pr-feedback-dispatch.ts` | 新增 | `prFeedbackDispatchService.dispatchPrFeedbackToSession(userId, sessionId, input)`：① **固定顺序守卫**：`Session.findOne({_id: sessionId, ...actorFilter(userId)})` 不存在抛 `Session not found`；**显式** `if (session.status === 'ended') throw session is ended`（逐字；不得只依赖 `assertSessionWritable`）；`assertWorkspaceWritable(getWorkspaceContext())`；`await sessionService.assertSessionWritable(sessionId, userId)`（只读六场景逐字 `session is ended`；`WORKGROUP_MEMBER_FAILED` 既有口径保留）；控制器瞬时离线（未解绑）不标只读；② 输入归一/校验：`repoFullName` 格式、`pullRequestNumber` 正整数、`checkRunIds`/`reviewThreadIds` 去重去空白、两列表合计 ≤50、`customInstruction` trim 后 ≤2000（空白归一 null）；两列表空且补充说明空→`GITHUB_FEEDBACK_EMPTY`；越界抛 `BAD_USER_INPUT`/`GITHUB_VALIDATION_ERROR`；③ PR 一致性：`gitChangesService.resolveSessionPullRequestContext(sessionId, userId)`；无 PR 或 `repoFullName`（大小写不敏感）/`number` 与入参不一致→`PR_SESSION_MISMATCH`；④ 最新反馈复核：调用 tracker 内部读取接口**绕过缓存**拉取最新 `RepoPullRequestDetail`（会话上下文带 `sessionId`/controllerId/workingDirectoryId/路径，支持 App/gh）；所选 checkRunId 必须存在于最新 `checkRuns` 且 `status==='COMPLETED'` 且结论 ∈ `{FAILURE,TIMED_OUT,ACTION_REQUIRED,CANCELLED,STARTUP_FAILURE}`；所选 reviewThreadId 必须存在且 `isResolved===false`；任一失效整单抛 `GITHUB_FEEDBACK_STALE`（不发送部分内容）；⑤ 失败 Check 日志尾部：对每条所选失败 Check 按来源获取（App：`failureExcerpt/summary` 基础摘要 + `details_url` 解析 Actions job 日志尾部；gh：经 tracker `fetchCheckLogTail` → `github:tracker` `action=check_log` 传 `checkRunId`/`jobId?`/`runId?`）；日志不可得时保留摘要并标注「日志摘录不可用」，不阻塞；⑥ 提示词：调 `buildPrFeedbackPrompt` 产出 UTF-8 ≤24KB 文本；⑦ 投递复用：`deliveryMode==='STEER'` → `sessionQueueSteeringService.steer(sessionId, userId, {content: prompt})`；否则 `const item = await sessionQueueService.enqueue(sessionId, userId, {content: prompt, mode:'QUEUE'}); return sessionQueueDispatcher.settleAfterMutation(sessionId, String(item.id ?? ''), item, 'enqueue')`（与既有 `enqueueSessionPrompt` 一致，空闲立即派发返回 `DISPATCHING` 快照，运行中保留 `PENDING`）；不通过 `addMessage` 绕过队列、不新建状态/集合/SSE；⑧ 日志 `component:'github-tracker-feedback'` 含 `userId`/`workspaceId`/`sessionId`/`repoFullName`/`number`/`checkCount`/`threadCount`/`promptBytes`/`truncated`/`deliveryMode`/`durationMs`，错误进 `err`，不含正文/token；⑨ 错误透传原样（`QUEUE_FULL`/`STEER` 超时既有口径等）。 | 提案 §3.1.4 / §3.2.1 会话维度 / §3.2 控制器瞬时离线 / §5.3 / §5.5；PRD 功能点 3/4；代码事实 `assertSessionWritable` 不含 ended、`SessionQueueService.enqueue/createSteer` 不拦截 ended、`GitChangesService.assertWritable` 显式拦截 ended |
| `servers/agent-api/src/graphql/resolvers/github.ts` | 修改 | 在既有 `Query` 对象新增：`workingDirectoryGitHubRepo`（`requireUser` → `githubTrackerService.workingDirectoryGitHubRepo(userId, controllerId, workingDirectoryId)`）、`repoIssues`、`repoIssueDetail`、`repoPullRequests`、`repoPullRequestDetail`（`requireUser` → 调 tracker 服务；参数校验/错误由服务层抛 `GitHubTrackerError`，经统一映射转 `GraphQLError`，保留 `extensions.code`/`managementUrl`/`retryAfterSeconds`；未认证 `Not authenticated`）；既有 `githubAccounts`/`githubAppUrl`/`commitSettings`/`personalGithubAccounts`/mutation 不变。 | 提案 §3.1.3 / §3.2.1；PRD 功能点 1/4 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | 在既有 `Query` 新增 `sessionPullRequestDetails`（`requireUser` → 会话归属校验 → 解析会话 PR 上下文；无 PR 返回 `null`；已结束/只读会话允许只读查询；错误走统一映射）；在 `Mutation` 新增 `createSessionFromIssue`（`requireUser` → `githubIssueSessionService.createSessionFromIssue`，返回 `CreateSessionPayload` 全字段，预检查错误映射，入队失败正常返回 payload 而非抛错）与 `dispatchPrFeedbackToSession`（`requireUser` → `prFeedbackDispatchService.dispatchPrFeedbackToSession`，返回 `QueuedPrompt`，既有 `/GitHubTrackerError` 错误映射、`Session not found`/`session is ended`/队列错误原样透传）；更新 `mapGitChangesError` 或新增统一映射确保 `GitHubTrackerError` 带 extensions；既有 `createSession`/`forkSession`/`handoffSession` 返回对象保持 `session` 且新字段为 null（GraphQL 可空）。 | 提案 §3.1.4 / §3.2 / §5.3~§5.4；PRD 功能点 2/3/4；`resolvers/session.ts` 既有 `mapGitChangesError` |
| `servers/agent-api/src/services/session.ts` | 零改动（审计） | 已有 `create`（含 `enableWorktree` / `worktreeBranchSuffix` / `workingDirectoryId` / `acpServerType` / mode/model）、`assertSessionWritable`、`assertWorkspaceWritable`、`onSessionStatus`、`getSessionStatusRaw` 满足需求；本需求仅在服务层调用，不修改状态机/只读六场景/消息结构。 | 提案 §4.1 / §6.2；代码事实核对 |
| `servers/agent-api/src/services/session-queue*.ts` | 零改动（审计） | `SessionQueueService.enqueue`/`createSteer`、`SessionQueueDispatcher.tryDispatch`/`settleAfterMutation`、`SessionQueueSteeringService.steer` 既有签名与 20 条上限/幂等/超时兜底满足复用需求；调用方必须按 plan 顺序调用（尤其不嵌套 `runExclusive`）。 | 提案 §5.2~§5.3；#720 既有纪律 |
| `servers/agent-api/src/models/**` / `migrations/**` / `config/index.ts` | 零改动（审计） | 无新集合/字段/索引/迁移；复用既有 `githubaccounts`/`githubinstallations`/`workingdirectories`/`controllers`/`cloudhosts`/`cloud_host_github_bindings`/`sessions`/`sessionqueuedprompts`/`acpmessages`；不新增必需环境变量（复用 `GITHUB_API_BASE` / App 配置 / `REDIS_URI` 等）。 | 提案 §4.1 / §6.2；PRD 非功能约束 |

#### 3.2.3 controller-api + packages/agent-controller（只读 `github:tracker`）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/github-tracker-service.ts` | 新增 | `GitHubTrackerRelayService`：① `handleTracker(requestId, controllerId, payload)` 二次校验载荷白名单（`action ∈ issue_list / issue_detail / pr_list / pr_detail / check_log`；`path` 非空字符串；`repoFullName` 正则；`number`/`page`/`perPage` 范围；`state ∈ open / closed / all`；`labels` 数量/长度；`checkRunId`/`jobId`/`runId` 形态与 `check_log` 至少一项；拒绝未知键/非法值→写 Redis `github:tracker:{requestId}` `{success:false, code:'INVALID_PAYLOAD'}`，绝不抛未处理异常）；② 解析控制器（`Controller.findById`）与当前 online socket（`sessionService.getSocketId`）；控制器不存在/离线/socket 不存在→即时写 `{success:false, code:'GH_UNAVAILABLE'}` 到结果键；否则 `socket.emit('github:tracker', withTraceMeta({requestId, ...校验后的白名单字段}))`；③ `handleTrackerResult(requestId, result)` 将结果（限制为安全字段与合理大小，禁止控制字段注入）写 Redis `github:tracker:{requestId}` JSON `EX 60`；结果载荷 `{success, data?, code?, error?, retryAfterSeconds?}`，错误文案不透传 gh 原文；日志 `component:'github-tracker-relay'` 含 `requestId`/`controllerId`/`action`/`code`/`durationMs`，不打印路径敏感信息/token/完整日志。 | 提案 §3.3；`controller-api/AGENTS.md` 不可信载荷防护/跨服务协议 |
| `servers/controller-api/src/services/session-command.ts` | 修改 | `dispatchCommand` 增加分支：`command.type === 'github:tracker' && command.requestId && command.controllerId && command.path` → 调 `githubTrackerRelayService.handleTracker(...)`（把白名单字段透传，不接受的字段忽略/由 relay 再校验）；不改变既有 `git:*`/`acp:*`/`fs:*` 路由与顺序；`SessionCommandPayload` 类型可按需追加联合字段（不要求严格类型化但避免 any 扩散）。 | 提案 §3.3；代码事实 `session-command.ts` 分支模式与 `git:pr` 分支 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | 在认证 socket 事件监听区新增 `onEvent(socket, 'github:tracker:result', async (payload: {requestId: string} & Record<string, unknown>) => { if (!authenticated) return; await githubTrackerRelayService.handleTrackerResult(payload.requestId, payload); })`；不新增连接/鉴权/心跳逻辑。 | 提案 §3.3 结果回流；`socketio.ts` 既有 `git:pr:result` 模式 |
| `servers/controller-api/src/services/worktree-service.ts` | 零改动（审计） | 既有 `emitToController` 私有逻辑由新 relay 服务按同口径实现（或抽取共享 helper 亦可，但不得改变 worktree-service 既有行为/测试）；不把 GitHub Tracker 混入 Git 交付服务。 | 提案 §7 模块边界 |
| `packages/agent-controller/src/github-tracker-handler.ts` | 新增 | `GitHubTrackerHandler`（构造可注入 logger/exec 函数便于单测）：① **只读命令白名单**与参数校验（再次校验形态/长度/范围/action；`--repo owner/repo` 必须与 `path` 的 `git remote get-url origin` 归一仓库一致，origin 非 github / 不一致→`INVALID_PAYLOAD`/`GH_NOT_FOUND` 安全码，不读其他仓库）；② 全部 `execFile('gh', argv)` 参数数组，禁止 `shell:true`/字符串拼接/用户输入进 argv 未校验；`cwd: path`；单次命令超时 10s；stdout 上限 1MiB（超出按失败/截断标记，日志尾部读取仅保留尾部窗口不整体入内存）；stderr 仅分类后丢弃原文（debug 可记脱敏摘要）；③ 动作实现约定：`issue_list` → `gh issue list --repo <repo> --state <open/closed/all> --json number,title,state,author,labels,comments,createdAt,updatedAt,url --limit <page*perPage+1>`（标签多值重复 `--label`，切片返回 `{items, page, perPage, hasMore}`）；`issue_detail` → `gh issue view <number> --repo <repo> --json number,title,state,author,labels,body,comments,createdAt,updatedAt,url`（评论上限/截断标记）；`pr_list` → `gh pr list --repo <repo> --state <open/closed/all> --json number,title,state,isDraft,author,headRefName,baseRefName,createdAt,updatedAt,url --limit <page*perPage+1>` 切片与 `merged` 归一；`pr_detail` → `gh pr view <number> --repo <repo> --json ...` 基础/统计/评论 + `gh api graphql` Review Threads 查询 + `gh api repos/<o>/<r>/commits/<headSha>/check-runs?per_page=100`（或等价只读 `gh` 子命令）并映射 Threads/Checks（上限 100/截断标志/failureExcerpt ≤2KB）；`check_log` → 至少 `checkRunId` 或 `jobId`：只读 Check Run output/annotations（`gh api repos/<o>/<r>/check-runs/<id>` / `/annotations`）及可得 Actions Job 日志（`gh run view <runId> --job <jobId> --log` 或 `gh api repos/<o>/<r>/actions/jobs/<jobId>/logs`），返回 `{text, truncated, source}`，文本仅保留 UTF-8 安全尾部 ≤8KB 并在前缀加「…（日志前部已截断）」；不可得成功返回 `text:null`；④ 错误分类：可执行文件缺失/未登录/超时/非零退出→`GH_UNAVAILABLE`；权限/403 scope→`GH_SCOPE_INSUFFICIENT`；限流（429/403 rate limit/输出含 rate limit）→`GH_RATE_LIMITED`（尽量 `retryAfterSeconds`）；404/不存在→`GH_NOT_FOUND`；参数/仓库不一致/非法→`INVALID_PAYLOAD`（或按契约映射）；错误信息不含原始 stdout/stderr/token/env/完整路径；⑤ 不落盘、不写 GitHub、不修改本地仓库、不输出 token/env；日志 `component:'github-tracker-handler'` 无正文。 | 提案 §3.3 / §6.3 安全与可观测性；`packages/agent-controller/AGENTS.md` Secret 脱敏/跨服务协议 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | 引入 `githubTrackerHandler`；新增 `GitHubTrackerPayload` 接口与 `socket.on('github:tracker', async (data) => { const result = await githubTrackerHandler.handle(data); socket.emit('github:tracker:result', { requestId: data.requestId, ...result }); })`（仿 `git:pr` 接线；仅认证连接后注册）；不改变既有事件分发/重连/心跳/scope 逻辑。 | 提案 §3.3；代码事实 `socketio-client.ts` 既有 `git:pr` 事件 |
| `packages/agent-controller/src/github/*` / `git-handler.ts` | 零改动（审计） | `gh` wrapper / 项目级 token / 提交身份逻辑沿用；`GitHubTrackerHandler` 直接调用 `gh`，由既有 wrapper 负责项目级 token 申请与降级；不为 Tracker 修改 `git:pr` 行为。 | 提案 §3.3 / §6.2 |

#### 3.2.4 admin-api / cloud-controller / admin-web 审计（零改动）

| 子项目 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 仅负责管理员认证、第三方登录配置、全局模型/Harness/规格/工作负载、租户与计费；不消费 `contracts/github.graphql`/`agent-session.graphql` 的 Tracker 增量，不提供 GitHub 仓库 Tracker 查询或会话队列接口；GitHub OAuth 登录配置与 App 仓库授权快照无关；不改管理端契约/REST/集合写权。 |
| `servers/cloud-controller` | 零改动 | 负责云容器/PVC/工作负载生命周期与内部 REST；本需求不新增 /worker 事件或容器协议，`gh` 只读命令由容器内既有 `agent-gear` 进程执行；不改容器模型/路由/定时任务/镜像构建文件。 |
| `apps/admin-web` | 零改动 | 不消费 `contracts/github.graphql`/`agent-session.graphql`，无 Issues & PRs 页面；codegen 仅覆盖 `admin-*.graphql`；无需页面/测试改动。 |
| `aspire/**` / `deploy/**` / `packages/observability/**` | 零改动 | 无新服务/端口/环境变量/频道/依赖；`agent-gear` 新 handler 随既有构建与 worker 镜像自举发布；观测模块沿用既有 pino 字段，不手改 vendor 副本。 |

### 3.3 frontend

#### 3.3.1 agent-web 源码与组件

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/github-tracker.ts` | 新增 | 新增 Tracker 操作与标准 `fragment`（禁止 JS 字符串拼接字段）：`WORKING_DIRECTORY_GITHUB_REPO`、`REPO_ISSUES`、`REPO_ISSUE_DETAIL`、`REPO_PULL_REQUESTS`、`REPO_PULL_REQUEST_DETAIL`、`SESSION_PULL_REQUEST_DETAILS`、`CREATE_SESSION_FROM_ISSUE`、`DISPATCH_PR_FEEDBACK_TO_SESSION`（查询/变更选择集覆盖提案 §3.1 全字段：`WorkingDirectoryGitHubRepo`、列表连接 `items/page/perPage/hasMore/source/fetchedAt`、详情 `repoFullName/source/fetchedAt`、Issue/PR 摘要、评论、Check Runs、Review Threads、`CreateSessionPayload` 新字段、`QueuedPrompt` 必要字段）；复用既有 `GET_GITHUB_ACCOUNTS` 作 App 仓库池（不重复定义）。 | 提案 §3.1；`frontend-rules.md` L1 |
| `apps/agent-web/src/graphql/generated/schema.ts` / `operations.ts` | 重新生成 | 运行 `pnpm --dir apps/agent-web run graphql:codegen` 从更新后的 `contracts/*.graphql` 与本文件操作生成；**禁止手改生成物**；`graphql:check` + `build` 为门禁。 | `frontend-rules.md` L1；`frontend-testing-architecture.md` §3 |
| `apps/agent-web/src/lib/github-tracker-errors.ts` | 新增 | `GITHUB_TRACKER_ERROR_MESSAGES`（覆盖 `GitHubTrackerErrorCode` 全量中文文案：未授权「仓库未授权或不存在」、权限不足+所需权限类别/更新入口、限流+建议重试时间、Issue/PR 不存在、本地 gh 不可用原因、队列满、反馈已更新/已解决、会话只读原因、PR 不匹配、未选择反馈、上游错误等；未知回退「操作失败，请稍后重试」）；`extractGitHubTrackerError(error): {code, message, managementUrl?, retryAfterSeconds?}` 与 `githubTrackerErrorMessage(...)`；读取 `GraphQLError.extensions`，缺少 `managementUrl` 时由调用方使用 `githubAccounts` 安装信息兜底；单测覆盖全码映射/未知码/extension 透传。 | 提案 §3.2.1 错误格式 / §5.5 降级矩阵；PRD 功能点 4 |
| `apps/agent-web/src/lib/github-tracker.ts` | 新增 | 纯 helper：来源标注（`GITHUB_APP`→「平台 GitHub 授权」、`GH_CLI`→「本地只读来源」）、状态/结论中文与语义色 key 映射（Open/Closed/已合并/Draft、QUEUED/IN_PROGRESS/COMPLETED、FAILURE/TIMED_OUT/ACTION_REQUIRED/CANCELLED/STARTUP_FAILURE 等失败类判定、`isSelectableCheckRun`/`isSelectableReviewThread`）、`reconcileSelection(detail, selection)`（刷新后保留仍存在且可回传项、失效项自动取消并返回移除列表）、CI 汇总计算（通过/失败/进行中/其它计数与未解决 Thread 数）、URL 查询参数解析/序列化（`controllerId`/`workingDirectoryId`/`tab=issues` 或 `pulls`/`repo`、`state`/`labels` 可选）、草稿键生成（按 `sessionId`/PR 号/项目 PR 隔离）、`formatFetchedAt`；单测覆盖选择规则/汇总/协调/URL/草稿键。 | 提案 §5.3 反馈条目展示 / §5.4 刷新与草稿保持；PRD 功能点 1/3/4 |
| `apps/agent-web/src/lib/sidebar-prefs.ts` | 修改 | `domainFromPathname` 追加 `if (pathname.startsWith('/github')) return 'hosts'`（`/github` 归属 hosts 领域高亮；不新增 Activity Rail 一级导航项）。 | 提案 §5.4 页面宿主；`ui-ux-standards.md` §4.1；审核结论 |
| `apps/agent-web/src/App.tsx` | 修改 | 在 `ProtectedRoute → MainLayout` 下新增 `<Route path="github" element={<GitHubTrackerPage />} />`（与其它主舞台路由同级；支持深链与刷新恢复）。 | 提案 §5.4 页面宿主 |
| `apps/agent-web/src/pages/GitHubTrackerPage.tsx` | 新增 | Main Stage 页面：读取/同步 URL 查询参数（`controllerId`/`workingDirectoryId` 成对、`tab`、`repo`，浏览器后退保留历史）；并行查询 `GET_GITHUB_ACCOUNTS` 与（若有上下文）`WORKING_DIRECTORY_GITHUB_REPO`：优先自动选中工作目录解析出的 `canBrowse=true` 仓库（`GH_CLI` 时保留上下文并作为本地只读来源选项），否则展示 App 已授权仓库列表；两者皆空展示空态 + 前往设置绑定引导；无工作目录上下文时全局入口仅展示 App 授权仓库；选择仓库后按 tab 加载 `REPO_ISSUES`/`REPO_PULL_REQUESTS` 与详情；移动端 `<768px` 作为全屏单列钻取页（顶部返回按钮回历史/列表、列表与详情切换、弹窗全宽、无横向溢出）；桌面端左右分栏列表+详情；统一 toast/inline 错误/刷新保留旧数据；创建会话成功后跳转 `/sessions/:id` 并提示；`githubAccounts` 兜底管理页链接。 | 提案 §5.4；PRD 功能点 1/2/4、§5.1/§5.4；`ui-ux-standards.md` |
| `apps/agent-web/src/components/github/GitHubTrackerPanel.tsx` | 新增 | 顶部工具条（仓库选择器、Issues/Pull Requests 页签、状态筛选 Open/Closed/All、Issues 标签多选/输入筛选、手动刷新按钮、来源标注、数据更新时间、加载态）；主从布局：左侧列表（Issue/PR 摘要项：编号+标题+状态/草稿徽标+元信息；骨架加载不清空已有内容；分页「加载更多」触发 page+1；空态「暂无 Issue / 暂无 Pull Request」/筛选无结果「没有符合条件的条目」/错误内联+重试）、右侧详情容器（未选中引导态）；Issue/PR 状态与筛选变更重置 page/选中详情并保留合法 URL；IPC props 传入 `onRefresh`/`refresh`/`fetchPolicy`（不自动高频轮询）；桌面双栏/窄屏上下或单列切换；`min-w-0`/`truncate`/`wrap-anywhere` 防线。 | 提案 §5.1 / §5.4；PRD 功能点 1、§5.1；`ui-ux-standards.md` |
| `apps/agent-web/src/components/github/GitHubIssueDetail.tsx` | 新增 | Issue 详情：顶栏编号+标题+状态徽标+「在 GitHub 打开」外链（`target="_blank" rel="noopener noreferrer"`）+「创建会话处理此 Issue」按钮（非可写工作区/加载中禁用并说明原因）；元信息（作者/头像/标签/创建/更新时间/评论数）；正文用既有 `MarkdownContent` 安全渲染（长内容容器滚动/换行不溢出）；评论区按时间展示作者/时间/Markdown 正文，`commentsTruncated` 时提示前往 GitHub 查看全部；已关闭 Issue 顶栏提示；支持 `onCreateSession` 回调与 `readOnly`/`createDisabledReason`。 | 提案 §5.1 / §5.2；PRD 功能点 1/2 |
| `apps/agent-web/src/components/github/IssueSessionDialog.tsx` | 新增 | 「创建会话处理此 Issue」精简确认弹窗：展示仓库/编号/标题/状态（Closed 显示「该 Issue 当前为已关闭状态」）；控制器选择仅展示当前用户可见且在线控制器（离线不出现/不可选）；工作目录选择仅该控制器下可见且启用工作目录，默认带入页面上下文/最近选择；Harness 选择（复用既有控制器可用 Harness 查询/类型，默认最近或默认 Harness）；可选 mode/model（界面支持时）；只读说明「将创建独立 Worktree 会话并把 Issue 上下文作为初始任务加入队列」；未完整选择/提交中按钮禁用；提交防重复（pending 锁）调用 `CREATE_SESSION_FROM_ISSUE`，成功 `onCreated(session)`，`contextAccepted===false` 时保留会话并提示「Issue 上下文未成功加入队列」+ 进入会话/手动重试引导；预检查失败展示错误不关弹窗；无障碍标签/焦点管理/`min-w-0`。 | 提案 §5.2；PRD 功能点 2、§5.1；`ui-ux-standards.md` |
| `apps/agent-web/src/components/github/GitHubPullRequestDetail.tsx` | 新增 | PR 详情（项目 PR 详情与会话 PR 页签复用）：顶栏状态徽标（Open/Closed/已合并/Draft）+分支 `head → base`+作者/更新时间/外链；正文 `MarkdownContent` + 变更统计（文件/新增/删除/提交数）；「CI Checks」区按失败优先展示名称/状态结论徽标/摘要与失败摘录（可展开收起）/外链/勾选框（仅 `COMPLETED` 失败类可勾选，其余禁用或隐藏；失败类高亮；`checkRunsTruncated` 提示）；「Review Threads」区未解决优先、路径:行号等宽（`line`/`originalLine` 缺失明确「行号不可用」/过期「已过期」）、作者、Diff 片段（等宽可折叠）、首条正文+回复、已解决折叠且不可选、`isOutdated` 标注、`reviewThreadsTruncated` 提示；普通评论区；注入 `feedbackSlot`（反馈选择器）或 `renderFeedback`、`onRefresh`、`loading/error`（保留旧数据）；只读会话允许浏览、反馈区域由选择器禁用说明。 | 提案 §5.1 / §5.3 / §5.4；PRD 功能点 1/3、§5.1 |
| `apps/agent-web/src/components/github/PrFeedbackSelector.tsx` | 新增 | 反馈选择与回传：接收 `detail`（最新 `RepoPullRequestDetail`）、`sessionId`（或 `targetSessionSelector` 的候选回调）、`readOnlyReason`、`deliveryBusy`、`onDispatch`、`onRefresh`、`draftKey`；选中状态仅失败类完成 Check 与未解决 Thread；全选未解决反馈/取消全选/已选数量；刷新/轮询保留仍有效勾选并自动取消失效项，失效项提示；补充说明 `<Textarea maxLength={2000}>` 受控 + localStorage 草稿键隔离（刷新/页签切换不丢）；「加入队列」「立即纠偏」按钮及差异说明、禁用逻辑（无选择且无补充说明/会话只读/提交中/无目标会话）；项目 PR 详情显示目标会话选择器（候选当前工作目录/控制器下可写会话，默认分支与 `pr.headBranch` 一致，最终由服务端校验）；成功 toast + 清空本次勾选/草稿（保留会话选择）+ 交由父级刷新；`GITHUB_FEEDBACK_STALE` 提示并自动刷新详情；`QUEUE_FULL`/只读/控制器瞬离提示保留选择；错误码集中经 `github-tracker-errors.ts`；无障碍/`wrap-anywhere`/吸底布局由父级容器负责。 | 提案 §5.3；PRD 功能点 3、§5.1/§5.4；`frontend-rules.md` 草稿规则 |
| `apps/agent-web/src/components/session/preview/PrDetailPanel.tsx` | 新增 | 会话 PR 页签内容：按 `sessionId` 查询 `SESSION_PULL_REQUEST_DETAILS`（`fetchPolicy:'cache-and-network'`、`notifyOnNetworkStatusChange:false`、加载条件 `loading && !data`；页面可见且激活时允许低频静默刷新（如 30s，可在测试/配置中关闭，绝不卸载内容）；无 PR/返回 null 显示「当前会话分支暂无关联 PR」与「前往 Git 变更面板」指引；有 PR 时展示 `GitHubPullRequestDetail` + `PrFeedbackSelector`（目标会话固定当前会话，不显示选择器）；刷新期间保留勾选/补充说明/焦点；成功投递后刷新队列由既有队列 SSE 处理；只读会话展示只读原因并禁用回传）。 | 提案 §5.3 / §5.4；PRD 功能点 3、§5.3；`frontend-rules.md` Apollo 轮询守则 |
| `apps/agent-web/src/components/session/preview/GitChangesPanel.tsx` | 修改 | 在既有 PR 状态区（`openPullRequest`/`historyPullRequest` 展示处）新增：当存在 PR 时查询 `SESSION_PULL_REQUEST_DETAILS`（`skip: !pullRequest`，失败 inline 保留旧数据，不阻塞 Git 面板其余区域）；展示 CI 状态汇总（如「CI：2 通过 · 1 失败 · 1 进行中」/「暂无检查项」）、未解决 Review 汇总（「未解决评论：N」）；新增「查看 PR 详情」按钮调用可选 prop `onOpenPrDetails`（打开 `PreviewPane` PR 页签）；PR 创建成功后刷新详情/入口（复用既有 `handlePrCreated` 后刷新）；无 PR 保持既有创建 PR 入口不变；只读会话仍允许查看汇总和打开 PR 页签（回传按钮在页签内禁用）。 | 提案 §5.3 反馈条目展示 / §5.4 会话内 PR 页签；PRD 功能点 3、§5.2 |
| `apps/agent-web/src/components/session/preview/PreviewPane.tsx` | 修改 | 将 `onOpenPrDetails={() => store.openPr()}` 传入 `GitChangesPanelLazy`；新增 `active.kind === 'pr'` 分支懒加载 `PrDetailPanel`（传 `sessionId`、`readOnly`；`key` 固定单例；不卸载其它 tab 既有状态）；保持 `git`/`review`/`file`/`terminal` 分支与移动端预览限制提示不变。 | 提案 §5.4；PRD 功能点 3、§5.3 |
| `apps/agent-web/src/components/session/preview/PreviewTabBar.tsx` | 修改 | `tabLabel` 新增 `if (tab.kind === 'pr') return 'PR'`（或含当前 PR 编号扩展时由 panel 头部展示）；渲染 `GitPullRequest` lucide 图标（不用 Emoji）；关闭按钮 `aria-label="关闭PR"` 沿用既有样式；不改变终端/Review/Git 标签行为。 | 提案 §5.4；PRD §5.3；`ui-ux-standards.md` |
| `apps/agent-web/src/stores/preview.ts` | 修改 | 新增 `PreviewPrTab { id: 'tab-pr'; kind: 'pr' }` 纳入 `PreviewTab` 联合；`PreviewAction` 新增 `{ type:'openPr' }`；`reduceTabs` 新增 `openPr` 单例语义（已存在仅激活、不存在追加并激活）；`PreviewStoreApi`/store 工厂新增 `openPr(): void`；`emptyPreviewState`/`destroy` 行为保持。 | 提案 §5.4 preview store 扩展；PRD 功能点 3、§5.3 |
| `apps/agent-web/src/components/sidebar/HostsPanel.tsx` | 修改 | 在主机与网关视图顶部/领域工具行新增全局「Issues & PRs」入口按钮（带 lucide 图标/`aria-label`/title，`navigate('/github')`，无工作目录上下文）；将工作目录/项目行入口所需回调或导航能力传入 `WorktreeSidebarGroup`（或在子组件内 `useNavigate`）；不改变控制器树/网关/新建会话既有布局与测试夹具。 | 提案 §5.4 触发入口②；PRD 功能点 1、§5.1；审核路径修正 |
| `apps/agent-web/src/components/worktree/WorktreeSidebarGroup.tsx` | 修改 | 每个启用工作目录/项目行增加「Issues & PRs」操作入口（worktree 场景在各 worktree 行操作区/DropdownMenuItem 增入口；无 worktree 默认目录行增入口按钮；均跳转 `/github?controllerId=<controllerId>&workingDirectoryId=<workingDirectoryId>`，带 `aria-label="Issues & PRs"`/title 与 lucide 图标，不占满行/不挤压既有会话标题）；保留新建会话/实例化工作流/删除 Worktree 行为。 | 提案 §5.4 触发入口①；PRD 功能点 1、§5.1；代码实际路径 `components/worktree/WorktreeSidebarGroup.tsx` |
| `apps/agent-web/src/components/settings/WorkingDirectorySection.tsx` | 修改 | 每个已启用 Git 工作目录行增加「Issues & PRs」快捷入口按钮（`disabled` 条件与新入口一致：控制器在线且工作目录启用；跳转 `/github?controllerId=...&workingDirectoryId=...`；`navigate` 复用路由）；不影响历史会话/删除/清空/默认分支/Git 初始化逻辑与既有测试。 | 提案 §5.4 触发入口③；PRD 功能点 1、§5.1 |
| `apps/agent-web/src/pages/MainLayout.tsx` | 零改动（审计） | 移动端既有分支 `showBottomNav` 仅白名单 `/`、`/sessions`、`/workflows`、`/settings`，`/github` 默认渲染 `<Outlet />` 且不新增底部导航；`activeRailKey` 通过 `domainFromPathname` 已能映射 `hosts`；`github` 路由由页面顶部返回按钮处理。回归测试覆盖。 | 提案 §5.4；`ui-ux-standards.md` §4.2；代码事实核对 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 零改动（审计） | `readOnly`/`gitStatus` 已传入 `PreviewPane`；`GitChangesPanel` 的 `onOpenPrDetails` 由 `PreviewPane` 内部通过 store 接线，无需 SessionView 新增状态或查询。 | 提案 §5.4；代码事实核对 |

#### 3.3.2 admin-web 审计（零改动）

`apps/admin-web` 零改动：不消费 `contracts/github.graphql` / `contracts/agent-session.graphql`，无 GitHub Tracker 页面或操作；`codegen.ts` 仅加载 `admin-*.graphql`；不需要 codegen、页面、样式或测试更新。

#### 3.3.3 前端测试文件

| 文件 | 改动 | 覆盖点 |
|---|---|---|
| `apps/agent-web/src/lib/__tests__/github-tracker-errors.test.ts` | 新增 | 全错误码中文映射；未知码回退；`extensions.code`/`managementUrl`/`retryAfterSeconds` 提取；`GITHUB_SCOPE_INSUFFICIENT` 缺失 managementUrl 时兜底路径（用账号列表）可注入；不泄露原始响应。 |
| `apps/agent-web/src/lib/__tests__/github-tracker.test.ts` | 新增 | 来源/状态映射文案；可回传 Check（仅 COMPLETED+失败类）与 Thread（仅未解决）判定；`reconcileSelection` 保留/移除失效项；CI 汇总计数（通过/失败/进行中/其它/未解决）；URL 参数解析/序列化（成对控制）；草稿键隔离。 |
| `apps/agent-web/src/lib/__tests__/sidebar-prefs.test.ts` | 修改 | `domainFromPathname('/github')==='hosts'`、`/github?...` 仍 hosts；既有路径映射不回归。 |
| `apps/agent-web/src/graphql/__tests__/github-tracker.test.ts` | 新增 | GraphQL 操作/selection 字段守卫（所有契约新字段被查询选择、CreateSessionFromIssuePayload 字段、DispatchPrFeedback 参数、`sessionPullRequestDetails` 等）；`GET_GITHUB_ACCOUNTS` 复用不重复；标准 fragment 使用。 |
| `apps/agent-web/src/stores/__tests__/preview.test.ts` | 修改 | `openPr` 单例幂等（重复打开仅激活）、关闭后回退邻近 tab 且可再打开；`destroyPreviewStore` 清理；既有 file/review/git/terminal 用例不回归。 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.test.tsx` | 新增 | 路由参数恢复/深链；App 授权仓库池 + `workingDirectoryGitHubRepo` 自动选中（App/GH_CLI/不可用/空态）；tab 切换与 URL 同步；无上下文全局入口；创建会话成功跳转/失败保留会话提示；空态引导到设置；仓库来源标注与刷新错误保留旧数据；移动端返回按钮/单列。 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPanel.test.tsx` | 新增 | 状态筛选/标签多选 AND 参数/筛选无结果/分页加载更多/加载骨架不清空/手动刷新 `refresh:true`/错误内联重试/列表项信息与状态徽标（PR merged/draft）/未选中右侧引导。 |
| `apps/agent-web/src/components/github/__tests__/GitHubIssueDetail.test.tsx` | 新增 | Markdown 安全渲染（脚本/危险 HTML 不执行、外链新窗口 rel）、长内容不溢出容器、评论截断提示、Closed 提示、创建会话按钮只读/加载/成功/失败禁用态、无权限原因提示。 |
| `apps/agent-web/src/components/github/__tests__/IssueSessionDialog.test.tsx` | 新增 | 仅在线可见控制器/对应工作目录/可用 Harness（缺失禁用）；默认带入上下文；Closed 提示；重复点击只调一次 mutation；`contextAccepted=false` 保留会话并提示重试；预检查错误展示不关闭。 |
| `apps/agent-web/src/components/github/__tests__/GitHubPullRequestDetail.test.tsx` | 新增 | CI Checks 失败优先排序/状态结论/摘要展开/不可选态/`checkRunsTruncated`；Review Threads 未解决优先/行号缺失与过期标注/Diff 折叠/已解决不可选/回复展示/`reviewThreadsTruncated`；普通评论；Markdown 安全；PR 状态徽标与统计。 |
| `apps/agent-web/src/components/github/__tests__/PrFeedbackSelector.test.tsx` | 新增 | 仅合法项可勾选；全选未解决/取消全选/已选数量；2000 字上限与草稿持久（刷新/切换不丢）；加入队列/立即纠偏调用与按钮禁用原因；项目 PR 目标会话候选筛选/默认分支匹配/无候选禁用；只读/无选择/提交中禁用；`GITHUB_FEEDBACK_STALE` 自动刷新提示并保留选择处理；`QUEUE_FULL` 保留选择；成功清空勾选与草稿。 |
| `apps/agent-web/src/components/session/preview/__tests__/PrDetailPanel.test.tsx` | 新增 | 有 PR 渲染详情与固定当前会话选择器隐藏；无 PR 空态与前往 Git 变更指引；`loading && !data` 轮询不卸载输入/焦点；只读会话可浏览禁回传；刷新错误保留旧数据；JSON 返回 `null` 空态。 |
| `apps/agent-web/src/components/session/preview/__tests__/GitChangesPanel.test.tsx` / `.browser.test.tsx` | 修改 | 有 PR 时展示 CI 汇总与未解决评论数、「查看 PR 详情」触发回调；无 PR 不请求详情且保留创建 PR；详情加载失败保留旧内容/不阻塞其他区域；既有 Git 变更/提交/推送/PR 创建用例全部回归。 |
| `apps/agent-web/src/components/session/preview/__tests__/PreviewPane.test.tsx`、`PreviewTabBar.test.tsx` | 修改 | `kind:'pr'` 渲染 PrDetailPanel、`PreviewTabBar` 标签/图标/关闭无障碍名；GitChangesPanel 传入 `onOpenPrDetails` 打开 store PR 页签；既有 tab 行为不回归。 |
| `apps/agent-web/src/components/sidebar/__tests__/HostsPanel.test.tsx`（或现有宿主测试）、`apps/agent-web/src/components/worktree/WorktreeSidebarGroup.test.tsx`、`apps/agent-web/src/components/settings/__tests__/WorkingDirectorySection.test.tsx` | 新增/修改 | 顶部全局入口跳转 `/github`；每个工作目录/worktree 行入口带正确 `controllerId`/`workingDirectoryId` 查询参数；设置快捷入口仅启用/在线可点击；既有控制器树/工作目录操作回归。 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.browser.test.tsx`、`GitHubPullRequestDetail.browser.test.tsx`（或合并页面 browser 用例） | 新增 | 真实 Chromium + Tailwind v4：375px 移动端全屏单列钻取/无横向溢出（超长无空格路径、Diff Hunk、Markdown 表格/长链接、`expectNoHorizontalOverflow`）；桌面分栏布局；详情长内容滚动/换行；弹窗全宽/键盘焦点/勾选框可访问名称；吸底反馈栏在详情列内；focus/IME 在后台刷新时不丢。 |
| `apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | 回归 | 新增组件无 `<12px` 微字号、无硬编码色值（仅语义 token）、无原生 Emoji、无 `dangerouslySetInnerHTML` 未净化注入；如需扩展扫描路径仅追加不改规则口径。 |

#### 3.3.4 前端命令参考

```bash
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
```

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| 数据库 / 集合 / 索引 / 迁移 | 零改动 | 本需求不新增 Mongoose 模型、字段、索引或迁移文件；不修改 `docs/knowledges/domain/` 中既有模型结构说明；上线不执行数据回填。 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 无新服务/容器/端口/Volume/镜像参数/依赖包/env 注入；`agent-gear` 新 handler 随既有包构建与 worker/本地进程更新（云容器自举安装/升级沿用既有链路）；无需重新 `aspire publish` 才能本地启动。 |
| `packages/observability/**` 与各运行时 `src/observability/**` | 零改动 | 不新增字段字典/脱敏规则/指标/span 通道；新服务沿用 pino 原生签名 `logger.<level>({ ... }, 'msg')`、`logger.child({ component })`；不手改 vendor 副本（如需统一变更走 `packages/observability/src` + `node scripts/sync-observability.mjs`，但本需求无此需要）。 |
| Redis 缓存键（新增运行期键，无部署配置变更） | 运行期 | 按提案 §4.2 新增 `github:tracker:app:{tenantId}:{workspaceId}:...`（列表 30s / 详情 60s）与 `github:tracker:gh:{userId}:{controllerId}:{contextKey}:...`（列表 30s / 详情 60s）、`github:tracker:{requestId}`（gh 回退结果，EX 60）；不新增 Redis 频道/Stream；Redis 故障降级直连数据源。 |
| `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`01-聚合与实体.md` | 修改（口径对齐） | 按审核待确认 1 / 计划期裁决：PR 列表 App REST 用精确 `page/per_page` + `Link` 响应头 `rel="next"` 判 `hasMore`；gh 回退 PR 以 `--limit page*perPage+1` 切片；不改其他领域事实/状态机/权限口径（本提交已完成）。 |
| `docs/engineering/plan/20261224-feat-in-app-github-issue-pr-panel.md`、`...-api-spec.md` | 新增 | 本实现方案与独立 API 集成测试 spec，随本 PR 提交。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261224-feat-in-app-github-issue-pr-panel.md` | 新增（本文件） | 实现方案；随 PR 提交。 |
| `docs/engineering/plan/20261224-feat-in-app-github-issue-pr-panel-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `contracts/fixtures/github-tracker-protocol.json` | 新增 | controller-api 与 agent-gear 两端共享协议 fixture（见 §3.1）。 |
| `tests/api/src/mock-github-server.ts` | 修改 | 在既有进程内 mock GitHub 上扩展 Tracker 路由与夹具能力（不新增第二套协议 mock）：REST Issues/PRs/Pull 详情/comments/check-runs/actions job logs、GraphQL `/graphql`（`repository.issues`/`repository.issue`/`pullRequest.reviewThreads`）、installation token 权限档案控制（可按请求权限签发/返回 422/403）、限流响应头（429/403 + `x-ratelimit-*`/`Retry-After`）、`Link` 响应头（`rel="next"`）与分页精确行为、可配置 issue/PR 详情/评论/Threads/Checks/日志数据与调用记录、`setIssueState`/`setPullRequestState`/`setThreadResolved`/`setCheckRunStatus`/`setLogText` 等状态变更 helper、`reset` 清理新增状态；保持既有 Check Runs/OAuth/PR 路由回归。 |
| `tests/api/src/agent-api/github-tracker-support.ts` | 新增 | 本套件夹具/helper：复用 `workflow-resource-scope-support.ts`/`support/front-users.ts`/`support/workspace-fixtures.ts`（`gql/gqlError/waitFor/getDb/oid/createUser/createWorkspace/registerFakeController/createTeamWorkspaceFixture/addTeamMember` 等）；新增 GraphQL 文档常量与请求封装（`workingDirectoryGitHubRepo`、Tracker 查询、`sessionPullRequestDetails`、`createSessionFromIssue`、`dispatchPrFeedbackToSession`、CreateSessionPayload 旧入口校验）；DB 夹具白名单 helper（`seedGithubAccountFixture` 插入 `githubaccounts`/`githubinstallations` 按实际字段；`unsetGithubAccount`；`seedCloudHostRunning`；`setSessionStatus`；`seedStaleSession` 等；直插 `githubaccounts`/`githubinstallations`/`workingdirectories`/`cloud_host_github_bindings`/`cloudhosts` 等仅用于夹具并在用例注释说明）；fake controller `github:tracker` 应答器（可配置结果/延迟/静默超时；`check_log` 结果）、`waitForSessionMessage`、读取 `acpMessages`/`sessionqueuedprompts`/`sessions` 文档、`resetGitHubTrackerMock`、`cleanupFixtures`；不新增第二套协议 mock（strict 复用现有 fake controller + mock-github-server）。 |
| `tests/api/src/agent-api/github-tracker.test.ts` | 新增 | 按独立 API spec 落地 `API-GH1~24`；不得以修改既有用例替代。 |
| 后端单元测试 | 运行 | `servers/agent-api`：新增/修改 schema 守卫、`github.test.ts`、`github-tracker-{errors,auth,service,prompt}.test.ts`、`git-changes-service.test.ts`、`github-issue-session.test.ts`、`pr-feedback-dispatch.test.ts`、resolvers `github.test.ts`/`session.test.ts`、no-console 守卫；`servers/controller-api`：`github-tracker-service.test.ts`、`session-command.test.ts`、`socketio.test.ts` 等；`packages/agent-controller`：`github-tracker-handler.test.ts`、`socketio-client.github-tracker.test.ts`（共享 fixture 双向校验）；全部 `pnpm --dir ... run build && pnpm --dir ... test` 通过。 |
| 既有 API 回归 | 运行（串行） | `tests/api/src/agent-api/session-git-changes.test.ts`、`session-queue.test.ts`、`session.test.ts`、`session-readonly.test.ts`、`github.test.ts`、`github-binding-workspace.test.ts`、`github-webhook.test.ts`、`github-issues-webhook.test.ts`、`github-project-token.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts`、`workflow*.test.ts` 等全部通过；确认无新增失败（**API 与 E2E 禁止并行同一套服务**）。 |
| 前端回归 | 运行 | `apps/agent-web` `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 全通过；`apps/admin-web` 既有 build/test 回归（零改动确认）。 |
| 既有 E2E 回归 + 精简黄金路径 | 运行（与 API 串行） | `tests/e2e` 既有相关 session/git/settings 黄金路径回归；新增 ≤1~2 条 `isolated` 黄金路径（优先独立 `tests/e2e/src/github-tracker.spec.ts`，不新增 `@smoke` 除非评审确认；覆盖：工作目录入口打开 Issues & PRs → App 授权仓库浏览 Issue → 创建带 Worktree 会话并看到初始任务；或项目/会话 PR 详情勾选失败 Check/未解决 Thread → 加入队列/纠偏反馈成功；以及一条未授权拒绝/只读禁用路径若成本低）；运行 `typecheck` 与 `playwright test --list` 验证分组合规；不把纯 UI 溢出/表单边界上浮 E2E。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

按可独立演进的垂直切片推进，每切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，一次只锁定一个可观察行为：

1. **契约双写守卫切片**：先在 `servers/agent-api/src/graphql/schemas/github.test.ts`（新增）与 `session.test.ts` 写断言（RED）→ 改两份 `contracts/*.graphql`、`contracts/agent-session-websocket.md` 与 `schemas/{github,session}.ts` 镜像（GREEN）→ 加共享 `contracts/fixtures/github-tracker-protocol.json` → 跑 `graphql:codegen`。验证枚举/字段/默认值/可空性一致；不动既有字段。
2. **错误/授权/只读 token 切片**：先写 `github-tracker-errors.test.ts`（全码映射、限流秒数、managementUrl、脱敏）与 `github-tracker-auth.test.ts` / `github.test.ts`（只读 token 权限档案、独立缓存键、写 token 缓存不覆盖、App 共享读快照匹配/大小写/read=false、工作目录可见性/控制器在线/云容器 RUNNING、binding 与 origin 一致/不一致、`workingDirectoryGitHubRepo` 状态矩阵）→ 实现错误模块、auth 模块与 `github.ts` 只读 token 能力（GREEN）。不提前写 UI 或 controller。
3. **读取映射与缓存切片**：先写 `github-tracker-service.test.ts`（Issue GraphQL 游标切片/10 批次上限/标签 AND；PR REST state 映射/`Link` 判 `hasMore` 不跳页；PR 详情 Threads/Checks 排序与截断 100/failureExcerpt 2KB；缓存键（App/gh 作用域分离、TTL 30/60、`refresh` 穿透、失败不覆盖、反序列化丢弃、Redis 故障降级）；错误归一/无负缓存/不泄露；gh RPC 结果键轮询/删除/12s 超时/错误码；日志字段）→ 实现服务（GREEN）。再写 `github-tracker-prompt.test.ts`（Issue/PR 结构、正文 16KB、单条 8KB/4KB、总 24KB、反引号 fence、控制字符清洗、多字节/代理对 UTF-8 截断、日志不可得降级、标识保底）→ 实现 prompt builder（GREEN）。
4. **Issue 建会话切片**：先写 `github-issue-session.test.ts`（预检查失败零创建：只读工作区/未授权/Issue 不存在/控制器离线+H极/工作目录不可见/harness 不支持；成功：`enableWorktree:true` + `issue-<编号>` 后缀、初始任务内容、入队 QUEUE、就绪触发器立即 idling 与后续事件两条路径均**直接调用 `tryDispatch`**、不得出现 `runExclusive` 嵌套（断言初始化调用顺序/异常文案）、60s 超时保留 PENDING、入队失败保留会话返回 `contextAccepted:false`/`GITHUB_ISSUE_CONTEXT_QUEUE_FAILED`、Closed Issue 提示、prompt 预算）→ 实现 `github-issue-session.ts`（GREEN）。
5. **PR 反馈回传切片**：先写 `git-changes-service.test.ts`（会话 PR 上下文解析 App/gh/null/URL 回退）与 `pr-feedback-dispatch.test.ts`（固定顺序：不存在 `Session not found` → 显式 ended `session is ended`（即使只读六场景均通过）→ 全局/会话只读 → PR 不一致/无 PR `PR_SESSION_MISMATCH` → 空选择/上限/去重 → 最新详情绕过缓存复核 stale/未知 ID/已解决/成功 Check → 日志尾部获取与降级 → 提示词预算/内容 → QUEUE `enqueue + settleAfterMutation` / STEER `steer` 委托、队列满错误透传、控制器瞬离不误判只读、日志字段无正文）→ 实现 `pr-feedback-dispatch.ts`（GREEN）。
6. **GraphQL 接线切片**：先改 `resolvers/github.test.ts` / `session.test.ts`（未认证、参数校验、查询返回字段、错误 `extensions.code`/`managementUrl`/`retryAfterSeconds`、mutation 返回 payload/QueuedPrompt、既有 createSession/fork/handoff 兼容）→ 接线 resolver（GREEN）；核对 `resolvers/index.ts` 无需新增类型级键。
7. **控制器只读协议切片**：先写 `contracts/fixtures/github-tracker-protocol.json` 与两端测试（controller-api：`github-tracker-service.test.ts` 校验白名单/非法载荷即时 `INVALID_PAYLOAD`/控制器缺失或离线即时 `GH_UNAVAILABLE`/结果写 `github:tracker:{requestId}` EX 60/参数不泄露；`session-command.test.ts` 路由、`socketio.test.ts` 结果事件；agent-gear：`github-tracker-handler.test.ts` 每 action 的 argv 白名单/`execFile` 无 shell/cwd/repo 与 origin 一致/10s 超时/输出上限/日志尾部 8KB 多字节前缀/错误分类无原文/不落盘；`socketio-client.github-tracker.test.ts` 事件分发与 `github:tracker:result` 回执）→ 实现 relay 服务、handler 与接线（GREEN），两端共用 fixture。
8. **前端 L1→纯 helper→组件切片**：契约稳定后 `graphql:codegen`；先写 `github-tracker-errors.test.ts`、`github-tracker.test.ts`、`sidebar-prefs.test.ts`、`preview.test.ts`（RED）→ 实现错误映射/helper/sidebar-prefs/preview store（GREEN）；再按 `GitHubTrackerPage`/`HostsPanel`/`WorktreeSidebarGroup`/`WorkingDirectorySection` 入口 → `GitHubTrackerPanel` → `GitHubIssueDetail`/`IssueSessionDialog` → `GitHubPullRequestDetail`/`PrFeedbackSelector`/`PrDetailPanel` → `GitChangesPanel`/`PreviewPane`/`PreviewTabBar` 顺序补/写测试（RED→GREEN）；补 browser 窄屏溢出/焦点/草稿保持用例；最后 `graphql:check` + `build` + `lint`。
9. **L3 API 切片**：按独立 API spec 先写 `tests/api/src/agent-api/github-tracker.test.ts` + support 与 `mock-github-server.ts` 扩展（未实现接口先 RED，禁止放宽断言）；`aspire start` 后逐组修复；最后串行跑新增 + 既有 API 回归（禁止与 E2E 并行）。
10. **L4 收口与领域模型微调**：新增/扩展 `isolated` E2E 黄金路径并串行执行；复核 `docs/knowledges/domain/A0-GitHub集成/{00-上下文概览,01-聚合与实体}.md` 的 `Link` 口径与实现一致；完成上线单与验收 checklist；确认无新增 `console`、日志/错误脱敏达标。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `A0-GitHub集成`（外部事实源只读派生模型 + 授权应用服务） | `GitHubAccount` / `GitHubInstallation` 只读授权快照；只读 token 档案与独立缓存；`RepoIssue*`/`RepoPullRequest*`/`RepoReviewThread`/`RepoCheckRun` 为**不落库派生读模型**，经 `GitHubTrackerService` 映射并写入来源隔离 Redis 短缓存（App 同工作区共享 / gh 绑定用户+控制器+上下文）；`workingDirectoryGitHubRepo` 为只读发现查询（不缓存授权结论）；`github:tracker` 为只读外部命令族，不产生 GitHub 写操作。 | 授权判定永远先于缓存；App 与 gh 缓存不可互通、不跨用户/控制器/上下文；未授权/不存在/跨工作区统一 `GITHUB_REPO_NOT_AUTHORIZED` 不泄露存在性；token/上游响应体不进日志/错误/响应；字段级口径以 `contracts/github.graphql` 与领域模型 `A0/01` 为准。 |
| `50-会话与交互`（会话聚合 / 队列聚合复用） | `createSessionFromIssue` 通过 `SessionService.create` 创建独立 Worktree 会话（不新增会话字段/模型，`worktreePath`/`worktreeBranch`/`workingDirectoryId` 既有字段表达）；初始任务与 PR 反馈均为普通文本提示词复用 `SessionQueuedPrompt`（`QUEUE`/`STEER`）与 `SessionQueueDispatcher`/`SessionQueueSteeringService`；`dispatchPrFeedbackToSession` 显式拦截 `session.status==='ended'` 并复用只读六场景/工作区写权限/队列守卫；Issue 初始任务就绪触发器仅属新建会话链路，直接 `tryDispatch`（不嵌套 `runExclusive`），不改变「裸 idling 不自动派发存量 PENDING」全局口径。 | 唯一队列事实源 MongoDB；`SessionQueuedPrompt` 状态机/字段不变；不新增 SSE/消息类型；只读六场景/工作区只读不破坏；控制器瞬时离线不误标只读；`ended` 显式守卫不依赖不含 ended 的 `assertSessionWritable`；提示词预算是应用服务约束（8KB/4KB/24KB + 标识保底），不把截断责任下推前端。 |
| `30-控制器` / `40-云资源与Harness`（只读依赖） | 工作目录归属/可见性、控制器在线（本地）与云容器 `RUNNING`/未删除、`CloudHostGithubBinding` 路径匹配、`WorkingDirectory` 兼容读取均复用既有模型/服务；不写控制器/工作目录/云资源字段。 | 不新增权限点或跨工作区可见性；不修改控制器 WS/注册/心跳协议；不影响云容器生命周期/单一写方边界。 |
| `20-工作区` / 租户隔离 | 所有查询/写操作按当前请求工作区 ALS 与 `actorFilter` 校验归属/可见性；App 缓存按 `{tenantId}:{workspaceId}` 共享；gh 回退严格按用户+控制器+上下文隔离；团队只读全局工作区拒绝写操作。 | 不改 `WorkspaceContext`/`actorFilter`/插件规则；不在无请求上下文的服务调用中泄露或复用错误工作区（就绪触发器按会话归属还原 `runWithWorkspace`）；不跨租户/跨工作区读取或缓存。 |
| `E0-资源进程域` / ACP / 观测边界 | 不修改 ACP 协议、会话消息结构、`ResourceScope` 状态机、队列事件信封；新增日志仅沿用 pino 结构化字段；不新增高频 span。 | `SessionQueuedPrompt` 派发仍走既有 `queuedPromptId` 幂等键与 `addMessage`；不绕过派发门控/回滚锁；观测遵循 `contracts/observability.md` 脱敏与字段字典。 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（`graphql:codegen` + `graphql:check` + `tsc -b`/build）、L2 前端 unit/browser（Vitest）、L3 后端 API 集成（独立 spec `20261224-feat-in-app-github-issue-pr-panel-api-spec.md`，落地 `tests/api/src/agent-api/github-tracker.test.ts`）、L4 精简 E2E（黄金路径/既有回归）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 契约双写守卫 | GraphQL SDL 与运行时 schema 的枚举/字段/默认值/可空性/查询与 mutation 签名一致；无 `GITHUB_REPO_NOT_FOUND`；既有字段不回归 | `servers/agent-api/src/graphql/schemas/github.test.ts`、`session.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/schemas/github.test.ts src/graphql/schemas/session.test.ts` |
| 后端 unit | 错误与授权/只读 token | 全错误码映射、限流秒数、managementUrl 透传；App 共享读快照匹配/大小写/read=false；只读 token 独立缓存与写 token 隔离；gh 上下文工作目录可见/控制器在线/云容器 RUNNING/binding 与 origin 一致；`workingDirectoryGitHubRepo` 矩阵；不泄露上游/路径/token | `services/github-tracker-errors.test.ts`、`github-tracker-auth.test.ts`（名称按实现）、`github.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/github.test.ts src/services/github-tracker-errors.test.ts src/services/github-tracker-auth.test.ts` |
| 后端 unit | Tracker 读取/缓存/映射/gh 适配 | Issue GraphQL 游标切片/标签 AND；PR REST state/Link `hasMore` 不跳页/merged/draft；详情统计/评论顺序/Threads 字段/Checks 失败优先排序/2KB 摘录/100 截断/`source`/`fetchedAt`；缓存键与 30/60s TTL/`refresh`/失败不覆盖/Redis 降级/反序列化丢弃；gh 结果键轮询删除/12s 超时/错误归一；日志无敏感 | `services/github-tracker-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/github-tracker-service.test.ts` |
| 后端 unit | 提示词与预算 | Issue 结构/Closed/正文 16KB/最新评论/总 24KB；PR 头部/补充说明/Check 与 Thread 标识保底/单条 8KB·4KB/总 24KB/fence 转义/日志不可得降级/多字节安全截断/无 token 与未选内容 | `services/github-tracker-prompt.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/github-tracker-prompt.test.ts` |
| 后端 unit | Issue 建会话 | 预校验零会话（只读工作区/未授权/Issue 不存在/控制器离线/工作目录/harness）；成功 Worktree `issue-<编号>` 与入队；就绪触发器立即/后续 `idling` 直接 `tryDispatch` 无嵌套锁；60s 超时保留 PENDING；入队失败 payload `contextAccepted=false`/`GITHUB_ISSUE_CONTEXT_QUEUE_FAILED`；Closed 支持 | `services/github-issue-session.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/github-issue-session.test.ts` |
| 后端 unit | PR 反馈回传 | 固定守卫顺序/归属/显式 ended 逐字 `session is ended`/只读六场景/全局只读/PR mismatch/空选择/上限/去重；绕过缓存最新详情复核与 `GITHUB_FEEDBACK_STALE`；日志尾部获取与降级；预算；QUEUE 委托 `enqueue+settleAfterMutation`、STEER 委托 `steer`；QUEUE_FULL 透传；控制器瞬离不标只读；日志脱敏 | `services/pr-feedback-dispatch.test.ts`、`services/git-changes-service.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/pr-feedback-dispatch.test.ts src/services/git-changes-service.test.ts` |
| 后端 unit | GraphQL resolver 与兼容 | 未认证/参数校验/错误 extensions/managementUrl/retryAfterSeconds；读模型字段；`sessionPullRequestDetails`；mutation payload；既有 createSession/fork/handoff 返回新字段 null、旧查询不回归 | `graphql/resolvers/github.test.ts`、`graphql/resolvers/session.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/resolvers/github.test.ts src/graphql/resolvers/session.test.ts` |
| controller-api unit/集成 | `github:tracker` 转发与结果键 | 命令路由/白名单校验/非法载荷即时 `INVALID_PAYLOAD`/控制器缺失或离线即时 `GH_UNAVAILABLE`/socket emit 字段/socket 结果监听写 `github:tracker:{requestId}` EX 60/不泄露敏感；共享 fixture 双向校验 | `servers/controller-api/src/services/github-tracker-service.test.ts`、`session-command.test.ts`、`socketio.test.ts` | `pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test` |
| agent-gear unit | `GitHubTrackerHandler` 与接线 | 五 action 固定 argv 白名单/execFile 无 shell/cwd/repo origin 一致校验；10s 超时；输出上限/日志尾部 8KB 多字节前缀/截断标注；错误码分类不透传原文；不落盘/不写 GitHub/无 token env；socket 事件分发与 `github:tracker:result`；共享 fixture | `packages/agent-controller/src/github-tracker-handler.test.ts`、`socketio-client.github-tracker.test.ts` | `pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test` |
| 后端 build/守卫 | 编译与日志守卫 | 各服务 `tsc` 严格编译通过；`no-console` 守卫覆盖新增源码/测试通过；无未登记 resolver 合并键；新增 mock 代码不引入 console（tests 不在守卫范围但源码不得 console） | `servers/agent-api`、`servers/controller-api`、`packages/agent-controller` | `pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test`（其余同上） |
| 前端 L1 | 契约与生成物 | `graphql:codegen` 后生成物无漂移；`graphql:check` + `build`（`tsc -b`）通过；新查询/mutation 类型可编译；`GET_GITHUB_ACCOUNTS` 复用 | `apps/agent-web/src/graphql/github-tracker.ts`、`generated/*` | `pnpm --dir apps/agent-web run graphql:codegen && pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` |
| 前端 L2 unit | 纯函数/错误/store/操作 | 错误码文案与 extensions；来源/状态/可回传判定/协调/汇总/URL/草稿键；`sidebar-prefs` `/github`→hosts；preview `openPr` 单例/关闭回退；GraphQL 操作字段守卫 | `lib/__tests__/github-tracker-errors.test.ts`、`github-tracker.test.ts`、`sidebar-prefs.test.ts`、`stores/__tests__/preview.test.ts`、`graphql/__tests__/github-tracker.test.ts` | `pnpm --dir apps/agent-web run test:unit` |
| 前端 L2 unit/browser | 面板/详情/弹窗/反馈/入口/Git 汇总/PR 页签 | 页面深链/仓库发现/筛选分页/加载空错/刷新；Issue Markdown 安全/评论截断/Closed/按钮禁用；弹窗控制器在线/工作目录/Harness/防重复/contextAccepted false；PR Checks/Threads 选择规则/全选/草稿保持/只读/目标会话/stale/队列满；PR 页签无 PR 空态/轮询不卸载/只读；GitChangesPanel 汇总与入口；Hosts/Worktree/WorkingDirectory 入口参数；375px 无横向溢出/吸底/焦点/无障碍；无微字/硬编码色/Emoji | `components/github/__tests__/*`、`components/session/preview/__tests__/*`、`components/sidebar/__tests__/*`、`components/worktree/__tests__/*`、`components/settings/__tests__/WorkingDirectorySection.test.tsx`、`__tests__/ui-ux-standards.test.ts` | `pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser` |
| L3 API 集成 | 端到端可观察行为 | 独立 spec `API-GH1~24`：工作目录发现/授权与多租户隔离/App 读取(List/Detail 筛选分页截断)/缓存 refresh 与来源隔离/错误权限限流脱敏/gh 只读回退与 check_log/Issue 建会话成功与预检查零副作用与预算截断/sessionPullRequestDetails/QUEUE·STEER 回传与最新复核/只读 ended/队列满/瞬离/预算裁剪/gh 回传/回归 | `tests/api/src/agent-api/github-tracker.test.ts` + `github-tracker-support.ts` + `mock-github-server.ts` | `pnpm --dir tests/api test -- run src/agent-api/github-tracker.test.ts` |
| L3 API 回归 | 既有套件 | `session-git-changes`、`session-queue`、`session-readonly`、`session`、`github*`、`multi-tenant`、`schema-index-invariants`、`workflow*` 等全部通过（串行；禁止与 E2E 并行） | `tests/api/src/agent-api/*.test.ts` | `pnpm --dir tests/api test`（串行） |
| L4 E2E 回归 + 黄金路径 | 跨服务核心闭环 | 既有相关 spec 通过；新增 ≤1~2 条 `isolated` 黄金路径（工作目录入口浏览 Issue→创建 Worktree 会话→初始任务；PR 详情勾选反馈→QUEUE/STEER 成功；可选越权拒绝）；不新增 UI 穷举 | `tests/e2e/src/github-tracker.spec.ts`（或扩展既有 spec，按 `tests/e2e/AGENTS.md` 登记） | `pnpm --dir tests/e2e run typecheck` + 与 API 串行执行 `pnpm --dir tests/e2e run test:smoke` / 相关 spec |

**回归底线**：既有 `session-git-changes.test.ts`、`session-queue.test.ts`、`session.test.ts`、`session-readonly.test.ts`、`github.test.ts`、`github-binding-workspace.test.ts`、`github-project-token.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts`、`workflow*.test.ts`、`servers/agent-api` 既有单测、`controller-api`/`agent-controller` 既有测试、`apps/agent-web` 既有 Git/Preview/workflow/status 相关测试与 `apps/admin-web` 既有测试必须全部通过；不得弱化权限/隔离/错误文案/不变量断言；不得删除或跳过既有测试。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引 / 缓存映射

| 数据 / 存储 | 字段 / 类型 | 本次变动 | 写入/读取口径 | 迁移 / 索引 |
|---|---|---|---|---|
| `githubaccounts` / `githubinstallations`（A0，已有） | 既有字段 | 零改动 | `agent-api` 只读授权快照（App 通道共享读当前工作区 ∪ 本租户全局工作区；安装经可见账号关联，禁止全局按 repo 查）；不改 schema/数据 | 既有索引不变 |
| `workingdirectories` / `controllers` / `cloudhosts` / `cloud_host_github_bindings`（已有） | 既有字段 | 零改动 | 只读：工作目录归属/可见性、控制器在线、云容器 `RUNNING` 且未删除、binding 路径匹配仓库；不写 | 既有索引不变 |
| `sessions`（已有） | 既有字段（`worktreePath` / `worktreeBranch` / `workingDirectoryId` / `controllerId` / `status` 等） | 零改动（不新增字段） | `createSessionFromIssue` 复用 `sessionService.create`；反馈回传只读会话 PR 解析与状态；初始任务通过队列项表达，不落新字段 | 既有索引不变 |
| `sessionqueuedprompts`（已有） | `mode`/`status`/`content`/`parts`/`attempts`/`error` | 零改动 | Issue 初始任务与 PR 反馈均为 `content` 文本、`parts=[]`；`QUEUE` 经 `enqueue` + `settleAfterMutation`（Issue 就绪后 `tryDispatch`），`STEER` 经 `steer`；状态机与 20 条上限不变 | 既有索引 `{sessionId,status,createdAt}` 不变 |
| `acpmessages`（已有） | 既有字段 + `metadata.queuedPromptId` 幂等键 | 零改动 | 既有队列派发落消息，不新增消息类型/字段 | 既有索引不变 |
| `github:tracker:*` Redis 缓存/结果键（运行期新增，不落 Mongo） | 值 JSON `{data, fetchedAt, source}`（列表 30s/详情 60s）；结果键 `{success,data?,code?,error?,retryAfterSeconds?}` EX 60 | 运行期新增键 | App 键 `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:...`（同工作区授权用户共享）；gh 键 `github:tracker:gh:{userId}:{controllerId}:{contextKey}:{repoLower}:...`（`contextKey=workingDirectoryId` 或 `session:{sessionId}`；不跨用户/控制器/上下文/来源共享）；回传复核绕过缓存；失败不覆盖旧缓存/不做负缓存/Redis 故障降级 | 无 DB 迁移；Redis 键带 TTL 自动过期；回滚可安全删除 `github:tracker:*`（不影响 DB/既有队列） |
| 只读 token 进程内缓存（`github.ts`，运行期） | `accountId:repoLower` + 只读档案前缀/独立 Map | 运行期新增内存结构 | 到期前 5 分钟作废；独立于既有写 `repoTokenCache`，不落库/不写日志 | 无迁移；进程重启自动清空 |

### 6.2 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 契约与运行时 schema<br/>contracts/*.graphql + schemas 镜像<br/>共享协议 fixture"] --> B["2. 发布 controller-api + agent-gear<br/>只读 github:tracker handler/relay<br/>（旧 agent-api 不受影响）"]
    B --> C["3. 发布 agent-api<br/>无迁移/无回填；新增读服务/建会话/回传/解析器<br/>复用既有集合与 Redis 配置"]
    C --> D["4. 发布 agent-web<br/>codegen 生成物 + /github 页面与 PR 页签"]
    D --> E["5. 验收核对<br/>App/gh 读取、建会话、回传、队列/只读守卫<br/>缓存键隔离与日志脱敏"]
```

1. **无数据库迁移、无字段回填、无索引创建**：不新增 Mongoose 模型/迁移文件；不修改 `SessionQueuedPrompt`/`SessionPullRequest` 既有字段集；既有集合/索引/租户插件全部不变。
2. **无新增必需环境变量/服务依赖**：复用既有 `GITHUB_API_BASE`、GitHub App 配置、`GITHUB_TOKEN_ENCRYPTION_KEY`、`MONGODB_URI`、`REDIS_URI`/`REDIS_CONNECTION_STRING` 等；`aspire`/`deploy` 无需新增编排配置；Redis 新键/频道为零（仅新 key 前缀与既有缓存模式）；无新依赖包（后端沿用 Node 内置 fetch/child_process/现有库，前端沿用 React/Apollo/Tailwind/既有 UI 组件与 lucide 图标）。
3. **启动顺序**：`controller-api` 与 `agent-gear` 可先于/并行于 `agent-api` 发布（旧 `agent-api` 不调用 `github:tracker` 无影响；新 `agent-api` 面对旧 `agent-gear` 时 `github:tracker` 无响应，等待约 12s 超时归一 `GITHUB_GH_UNAVAILABLE`，不崩溃/不误判授权）；`agent-api` 启动无需迁移或新后台任务，仅注册既有 resolver；最后发布 `agent-web` 消费新 GraphQL 字段。
4. **索引一致性**：无新索引；现有 `githubaccounts`/`githubinstallations`/`sessions`/`sessionqueuedprompts`/`workingdirectories`/`cloud_host_github_bindings` 查询沿用既有索引（`githubinstallations` 经 `accountId`/`githubUserId` 关联、`sessionqueuedprompts {sessionId,status,createdAt}`、`session {controllerId,workingDirectoryId}` 等）。
5. **回滚数据影响**：回滚无需 DB 脚本；新 Redis 键 TTL 自然过期或可按前缀清理；新代码不写新 DB 字段/集合，旧版本可直接运行；已入队的 Issue 初始任务/PR 反馈是既有 `SessionQueuedPrompt` 文本，回滚后仍可被既有队列派发（不丢任务）。
6. **命令参考**（均按既有仓库口径，前后端/单测/集成分开执行）：

```bash
# 服务编排（禁止直接用 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api

# 后端构建与单测
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test
pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test

# 前端 L1/L2
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# L3 API（串行；禁止与 E2E 并行同一套服务）
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/github-tracker.test.ts

# L4 E2E（与 API 串行）
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e run test:smoke
```

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前门禁：契约双写守卫（`schemas/{github,session}.test.ts`）通过；`agent-api` `build` + 全部单测（新增 `github-tracker-*` / `github-issue-session` / `pr-feedback-dispatch` / `git-changes-service` / resolvers 测试与既有全量）通过；`controller-api`、`packages/agent-controller` `build` + 测试（含共享协议 fixture 双向测试）通过；`agent-web` `graphql:codegen` 后 `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 通过；`tests/api` 新增 `API-GH1~24` 与全部既有回归**串行**通过；`tests/e2e` 既有相关黄金路径与新增精简路径**串行**通过（**API 与 E2E 禁止并行同一套服务**）。
   - 发布前确认：生产 `GITHUB_API_BASE` 未误指向测试 mock；GitHub App 授权/私钥/加密 key 配置与既有 GitHub 功能一致；MongoDB `sessions`/`sessionqueuedprompts`/`githubaccounts`/`githubinstallations`/`workingdirectories`/`cloud_host_github_bindings` 正常可写/可读；Redis 可写并确认 `github:tracker:*` 无历史冲突键（本需求首次使用该前缀）；无新增必填环境变量/无 DB 迁移（见 §7.4）。
2. **发布 `controller-api` 与带 `GitHubTrackerHandler` 的 `agent-gear`**
   - 部署 `controller-api` 新镜像（含 `github:tracker` 转发与结果键）；确认既有 controller 连接/注册/心跳不受影响；旧控制器可继续正常服务既有功能，新 `github:tracker` 命令到旧控制器会无回执→由 `agent-api` 12s 超时归一 `GITHUB_GH_UNAVAILABLE`（不阻塞其他链路）。
   - 构建/发布包含 `packages/agent-controller` 新 handler 的 `agent-gear` 包与云容器 worker 镜像（`deploy/images/worker` 运行时从内网源安装/自升级最新 agent-gear；确认本地/云控制器最终运行的版本包含 `GitHubTrackerHandler`）；验证 `agent-gear --version`、容器内 `gh --version` 与既有 `git:pr` 回退不受影响。
3. **发布 `agent-api`**
   - 部署 `agent-api`（无迁移；仅新增服务/解析器/契约）。启动后确认既有 GitHub 账号绑定/PR 创建/查看/会话队列/工作流服务正常，无新增启动错误；检查 `github-tracker` / `github-tracker-feedback` / `github-issue-session` 日志无未预期 `error`。
   - 回归冒烟：GraphQL `workingDirectoryGitHubRepo` 对可见工作目录返回预期 `repoFullName/source/canBrowse`；App 授权仓库 `repoIssues`/`repoPullRequests` 返回 `source=GITHUB_APP` 与 `fetchedAt`；未授权仓库统一 `GITHUB_REPO_NOT_AUTHORIZED` 且不泄露存在性；`createSession` 旧响应字段仍在（新增字段 null）。
4. **发布 `agent-web`**
   - 部署新前端静态资源；确认主舞台 `/github` 路由可直达/深链刷新恢复、归属「主机与网关」高亮且未新增 Activity Rail/底部导航项；HostsPanel 工作目录行/顶部全局入口与 WorkingDirectorySection 快捷入口可跳转且带正确上下文；移动端全屏钻取无横向溢出。
   - 验证：Issue 列表/详情/Markdown 安全渲染与 `创建会话处理此 Issue` 弹窗；PR 详情 CI/Review 展示与多选/补充说明/「加入队列」「立即纠偏」；`GitChangesPanel` PR 状态区汇总与「查看 PR 详情」打开 `PreviewPane` PR 单例页签；刷新/轮询不卸载输入与勾选；错误码中文文案与权限不足管理链接可用。
5. **发布后验证（测试/试点控制器，不污染生产数据）**
   - App 通道：用授权测试仓库浏览 Issue/PR 列表详情、标签筛选分页、手动刷新；确认 Redis 生成 `github:tracker:app:{tenantId}:{workspaceId}:...` 键且 TTL 合理；第二次请求命中缓存（日志 `cacheHit=true`）且 `refresh:true` 穿透。
   - Issue 建会话：在测试工作目录确认关闭/开放 Issue 均可创建带 `issue-<编号>` Worktree 的会话，队列出现初始任务并在会话 `idling` 后自动派发为第一条 input 消息；确认无 `KeyedMutex re-entrant lock detected` 日志。
   - PR 回传：用测试 PR 勾选失败 Check 与未解决 Review Thread，验证「加入队列」「立即纠偏」分别产生 `SessionQueuedPrompt` 并在队列/会话消息中可见；验证续发到同一会话的第二条反馈绕过缓存读取最新 PR（不基于旧勾选）；验证只读/已结束会话被拒。
   - gh 回退：用无 App 授权的本地工作目录与已登录 `gh` 的测试控制器，验证「本地只读来源」发现与浏览；检查 `github:tracker` 命令/结果键与日志，确认只读、无 token/路径泄露；模拟控制器离线/仓库不一致确认 `GITHUB_GH_UNAVAILABLE` / `GITHUB_REPO_NOT_AUTHORIZED`。
   - 观测一个缓存 TTL 周期：日志无 token/请求头/上游响应体/Issue/PR 正文/完整提示词；错误码分布无异常尖峰；限流/权限不足文案与恢复入口可理解。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| `agent-web` 异常（白屏/字段报错/布局问题/无法提交反馈） | 回滚 `agent-web` 静态资源到上一版本 | 新 `agent-api` 仍完全兼容旧前端（追加式契约、旧字段不变）；旧前端不显示 Issues & PRs 入口与 PR 页签，不影响会话/队列/工作流核心功能；无需回滚 `agent-api`，除非需要完全关闭新能力。 |
| `agent-api` 新功能严重异常（读取/建会话/回传/解析器错误） | 回滚 `agent-api` 镜像到上一版本；保留全部 DB 数据与 Redis 键 | 无 DB 迁移/新字段；旧版本不识别新 GraphQL 查询/mutation，`agent-web` 需同步回滚或隐藏入口；已入队的 Issue 初始任务/PR 反馈是既有 `SessionQueuedPrompt` 文本，旧版本队列派发链仍可消费，不丢内容；新 Redis `github:tracker:*` 键 TTL 自然过期，可手工 `DEL` 前缀键（不影响其他缓存/队列键）；无需 DB 回滚脚本。 |
| `controller-api` 或 `agent-gear` 新 handler 异常 | 回滚 `controller-api` 镜像与 agent-gear 包/worker 镜像版本 | 既有 `git:*`/ACP/会话链路不受影响；新 `agent-api` 的 `github:tracker` 回退可能超时归一 `GITHUB_GH_UNAVAILABLE`，App 通道读取、Issue 建会话（App 仓库）、PR 回传（App 仓库）仍可用；不会写坏 DB/本地仓库。 |
| Redis 新缓存故障/错键污染 | 允许读取降级直连；确认 `github:tracker:*` 前缀按需清理 | 授权先于缓存且无负缓存，清理仅造成短时更多 GitHub 请求；不得清理非 `github:tracker:*` 键（`session:queue`、`git:*`、结果键等）。 |
| 权限/限流导致 GitHub 上游拒绝 | 降低前端刷新频率/使用缓存；检查 App 安装权限与限流窗口；必要时回滚前端部署 | 服务端已按 `GITHUB_SCOPE_INSUFFICIENT`/`GITHUB_RATE_LIMITED` 返回可读错误并保留旧数据；不自动重试风暴；不回退数据库。 |
| 误发现重大安全/泄露缺陷（token/响应体入日志/越权缓存） | 立即回滚 `agent-api`（及必要时 `controller-api`/`agent-web`）并清理 `github:tracker:*` 缓存键 | 按事故流程排查日志脱敏/缓存键作用域；不要仅删除 Redis 键而保留存在漏洞的服务版本；复核 `docs/knowledges/domain` 与本计划安全口径后重新发布。 |

### 7.3 监控告警

- **日志事件**（pino JSON，统一字段见 `contracts/observability.md`；不记录 token/请求头/响应体/Issue/PR 正文/完整提示词/本地路径）：
  - `component: 'github-tracker'`：读取成功/失败、缓存命中（`cacheHit`）、`refresh` 穿透、gh 回退、日志尾部不可用降级（warn）、错误码分布（`code`）、`durationMs`、`itemCount`/`checkCount`/`threadCount`/`truncated`。
  - `component: 'github-issue-session'`：创建成功/预检查失败/入队失败（`contextAccepted=false`，warn）/就绪触发派发结果/60s 超时（warn）/无嵌套锁异常。
  - `component: 'github-tracker-feedback'`：回传成功（`deliveryMode`/`promptBytes`/`checkCount`/`threadCount`/`truncated`）、`GITHUB_FEEDBACK_EMPTY`/`GITHUB_FEEDBACK_STALE` 计数、权限/限流/gh 不可用降级、日志尾部不可用 warn、耗时。
  - `component: 'github-tracker-relay'`（controller-api）与 `component: 'github-tracker-handler'`（agent-gear）：命令接收/非法载荷/控制器离线/结果写键/gh 错误分类/超时；不打印完整 gh 输出。
- **建议告警（基于既有日志/指标管道，不新增高基数指标通道）**：
  - `GITHUB_RATE_LIMITED` / `GITHUB_SCOPE_INSUFFICIENT` / `GITHUB_UPSTREAM_ERROR` 在短时间内显著升高（关注 GitHub App 限流、权限被回收/安装权限变化、上游故障）。
  - `github:tracker` 缓存命中率异常下降或 `refresh`/gh 回退失败率升高；Redis 降级 warn 增多（排查 Redis 可用性/网络）。
  - `github-issue-session` 的 `contextAccepted=false` 或就绪触发超时比例升高（排查队列/会话启动 `acp:start` 失败/控制器离线）。
  - `GITHUB_FEEDBACK_STALE` 比例升高（用户长时间停留旧详情或上游变化频繁，观察前端刷新/缓存 TTL 是否合理）；`QUEUE_FULL`/`session is ended`/`PR_SESSION_MISMATCH` 异常升高（排查前端目标会话选择/只读状态同步）。
  - `github:tracker` 命令超时（约 12s）或 `GH_UNAVAILABLE` 激增（排查 controller-api/agent-gear 版本不一致、控制器离线、`gh` 未登录/未安装）。
  - 日志中出现疑似 `token`/`Authorization`/私有仓库名异常暴露迹象（由既有日志审计/脱敏规则告警，立即按安全事件处理）。
- **排障面**：
  - GraphQL `workingDirectoryGitHubRepo`、`repoIssues`/`repoIssueDetail`/`repoPullRequests`/`repoPullRequestDetail`、`sessionPullRequestDetails` 直接观测读模型与错误码/extensions。
  - Redis `github:tracker:app:*` / `github:tracker:gh:*`（TTL/命中/来源隔离是否正确，是否混入不应共享用户数据）与 `github:tracker:{requestId}`（短时结果，读取后删除）。
  - MongoDB `sessions`（`worktreePath`/`worktreeBranch` 是否含 `issue-<编号>`、`status`）、`sessionqueuedprompts`（`mode/status/content` 长度、是否滞留 `PENDING`/`DISPATCHING`）、`acpMessages`（`metadata.queuedPromptId` 幂等与消息内容长度，不在告警中打印正文）。
  - 控制器/agent-gear 版本与 `gh` 可用性/登录态（既有探针）；`controller-api` `github:tracker` 路由与结果写入日志。

### 7.4 环境变量清单

| 变量 | 默认值/缺省行为 | 作用域 | 说明 |
|---|---|---|---|
| **新增必需变量** | 无 | — | 本需求不新增任何必需/可选环境变量（无新配置迁移） |
| `GITHUB_API_BASE`（既有） | 默认 `https://api.github.com` | `servers/agent-api`（及既有测试 mock） | Tracker REST/GraphQL、installation token、Actions Job 日志统一走既有 base；生产保持官方默认，测试可指向进程内 mock；**发布前确认未误配为测试地址** |
| `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` / `GITHUB_APP_URL` / `GITHUB_SETUP_URL`（既有） | 既有配置 | `servers/agent-api` | GitHub App JWT / 安装回调配置；Tracker 只读 token 签发沿用；缺失时 App 通道不可用（已有行为） |
| `GITHUB_TOKEN_ENCRYPTION_KEY`（既有） | 既有配置（生产不可用测试默认） | `servers/agent-api` | GitHub 账号 access token 加解密；不因本需求变更 |
| `MONGODB_URI` / `MONGODB_CONNECTION_STRING`（既有） | 既有配置 | `servers/agent-api`（共享 Mongo） | 读取授权快照/会话/工作目录；无迁移/回填；不新增集合 |
| `REDIS_URI` / `REDIS_CONNECTION_STRING`（既有） | 既有配置 | `servers/agent-api` / `controller-api` | 既有缓存/结果键基础设施；新增 `github:tracker:*` 键沿用同实例，不需要新 Redis 实例/频道 |
| `INTERNAL_API_TOKEN`（既有，测试/内部） | 既有配置 | `agent-api`/`controller-api`/测试 | API 测试开户/团队夹具等内部鉴权；生产不变 |
| `GH` 运行时凭据/环境（本地/容器） | 既有 `gh` wrapper / 登录态 | 控制器宿主/agent-gear | 本地只读回退复用既有 `gh` 安装与登录态、项目级 token wrapper；**不新增 token env**，不在日志打印凭据；无 App 授权且无可用 `gh` 时降级 `GITHUB_GH_UNAVAILABLE` |

> 上线检查确认生产 `GITHUB_*`/`MONGODB_*`/`REDIS_*` 与既有配置无改动；`aspire/manifest/docker-compose.yaml` 与 `deploy/k8s/**` 无需因本需求追加配置键；云容器 worker 镜像无需新增 build-arg/env（只需保证自举/发布的 `agent-gear` 版本包含新 handler）。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（实现必须以当前代码实际位置/签名为准）

| 事项 | 代码事实（当前分支） | 对实现的影响 |
|---|---|---|
| 入口实际路径 | `HostsPanel` 位于 `apps/agent-web/src/components/sidebar/HostsPanel.tsx`；工作目录/worktree 行渲染在 `apps/agent-web/src/components/worktree/WorktreeSidebarGroup.tsx`；设置工作目录区在 `apps/agent-web/src/components/settings/WorkingDirectorySection.tsx`（技术提案 §7 的 `components/layout/HostsPanel` 为目录标注偏差）。 | 按实际文件修改/新增，不创建不存在的 `components/layout/HostsPanel.tsx`；审核待确认 2 已记录。 |
| 预览区/PR 页签落点 | `PreviewPane`、`PreviewTabBar`、`GitChangesPanel` 位于 `apps/agent-web/src/components/session/preview/`；store 为 `apps/agent-web/src/stores/preview.ts`（`useSyncExternalStore` 手写工厂，`PreviewTab` 联合含 file/review/git/terminal）。 | 新增 `PreviewPrTab {id:'tab-pr',kind:'pr'}`、`openPr` 单例 action 与 `PrDetailPanel`；不改既有 tab 迁移。 |
| 路由与移动端 | `App.tsx` 在 `ProtectedRoute → MainLayout` 下声明路由；`MainLayout.tsx` 移动端 `showBottomNav` 仅白名单 `/`、`/sessions`、`/workflows`、`/settings`，其余渲染 `<Outlet />`；`sidebar-prefs.ts` `domainFromPathname` 当前不含 `/github`。 | 只新增 `App.tsx` 路由与 `domainFromPathname('/github')→hosts`；`MainLayout.tsx` 无需改；移动端页面自行提供顶部返回。 |
| 会话只读与 ended | `SessionService.assertSessionWritable`（`session.ts:486`）仅判六类只读场景，不含 `ended`；`GitChangesService.assertWritable`（`git-changes-service.ts:875`）显式拦截 `session.status==='ended'` 抛逐字 `session is ended`；`SessionQueueService.enqueue/createSteer`（`session-queue.ts:167/181`）也不拦截 `ended`。 | `dispatchPrFeedbackToSession` 必须显式先判 `session.status==='ended'`（逐字 `session is ended`）再 `assertSessionWritable`/队列写；不得只依赖 `assertSessionWritable` 或队列服务。 |
| 就绪派发与锁 | `SessionQueueDispatcher.tryDispatch`（`session-queue-dispatcher.ts:71`）内部调用 `sessionQueueService.runExclusive(sessionId, () => dispatchWithinLock(...))`，`KeyedMutex` 非可重入；会话状态通用通道 `SessionService.onSessionStatus`（`session.ts:315`）与 `getSessionStatusRaw` 已存在；`resolveSessionWorkspaceByDoc` 在 `session-workspace.ts`。 | Issue 就绪触发器直接 `sessionQueueDispatcher.tryDispatch(sessionId,'enqueue')`，禁止外层 `runExclusive`；用 `onSessionStatus` + 立即检查一次 + 60s 超时 + 去重；触发时用 `runWithWorkspace` 还原会话工作区。 |
| 现有 GitHub token 能力 | `GitHubService.createRepoScopedToken` / `createRepoScopedTokenForUser` / `mintRepoToken` 固定写权限档（actions/checks/contents/deployments/environments/issues/pull_requests/workflows:write），进程内 `repoTokenCache` key `accountId:repoLower`；`installationsForAccount` 按 `githubUserId`/`accountId` 关联；`getAccounts` 走 `actorFilter(userId)`；`GitHubAccount` 有 workspace/tenant 作用域共享读口径。 | 新增只读 token 档案必须独立缓存键/缓存 Map，不能覆盖写档案；`mintRepoToken` 不能直接改成只读（避免破坏既有 PR 创建/Check Run 等写链路）；复用 `actorFilter`/`installationsForAccount` 口径并禁止全局按 repo 查安装。 |
| 工作目录仓库解析 | `working-directory-default-branch.ts` 有 `findBoundRepoFullName(controllerId, workspacePath)`（遍历该 controller 全部 `CloudHostGithubBinding` 按 clone 路径严格匹配）；`githubService.normalizeOriginToRepoFullName` 仅接受 github.com；`working-directory.ts` `detectGitRepo` 走 `git:check`（返回 branches 等，不含 originUrl），而 `git:status` 返回 `originUrl`（见 `git-changes-service.ts` `status`/fake `git:status` 结果）。`WorkingDirectory` 模型字段 `isEnabled/path/controllerId` 等；`workingDirectoryService.findById` 校验可见性。 | `workingDirectoryGitHubRepo` 解析 origin 必须走 `git:status`（或等价只读命令）而非仅 `detectGitRepo`；binding 优先；复用 `findBoundRepoFullName`/`normalizeOriginToRepoFullName`；不缓存授权结论。 |
| 会话 PR 解析 | `GitChangesService.getPullRequest` 先 App `findOpenPullRequest`/`listRecentPullRequest`，失败/无绑定回退 `git:pr action='view'`；`github.ts` 有 `resolveRepoFullNameForSession`、`parse` `SessionPullRequestFact` 含 `number/url/title/state/draft/baseBranch/headBranch`；`git-changes-service.ts` 的 `rpc` 轮询等待 `git:pr:{requestId}`。 | PR 一致性校验复用 `getPullRequest` 解析链并补仓库解析 helper（URL parser + `resolveRepoFullNameForSession` 回退）；不改变既有 `sessionPullRequest` 行为。 |
| `git:*` 协议与结果键模式 | `controller-api` `session-command.ts` 分支路由 → `worktree-service.ts` `emitToController`/`handle*Result` 写 `git:*:{requestId}` EX 60；`socketio.ts` 用 `onEvent(socket, 'git:pr:result', ...)` 监听；`agent-gear` `socketio-client.ts` 用 `socket.on('git:pr', ...)` 调 `gitHandler.prFallback` 并 emit `git:pr:result`；`socketio-client.git.test.ts` 验证路由；`controller-api/AGENTS.md` 要求跨服务协议修改使用共享真实 fixture。 | 新 `github:tracker` 严格仿照该模式但独立服务/前缀 `github:tracker:{requestId}`，不混用 `git:*`；新增共享 `contracts/fixtures/github-tracker-protocol.json` 并两端双向测试；不用 `git:pr` 通道承载 Tracker 读。 |
| 现有错误与日志基础设施 | `resolvers/errors.ts` `rethrowAsGraphQLError`；`resolvers/session.ts` `mapGitChangesError` 对 `GitChangesError` 透传 `extensions.code`；`common-rules.md`/`contracts/observability.md` 要求 pino 原生签名、禁 console、migrations 同规格；`no-console` 守卫扫描 `src/**/*.ts`。 | 新错误统一 `GraphQLError` + `extensions.code`/可选 `managementUrl`/`retryAfterSeconds`；新服务使用 `logger.child({ component })`，禁止 console/variadic warn；不把上游响应体/gh stderr/token 写入 message/extensions/日志。 |
| 环境配置与数据库 | `config/index.ts` 已有 `githubApiBaseUrl`（`GITHUB_API_BASE`）、App 配置、`redisUri`（`REDIS_URI`/`REDIS_CONNECTION_STRING`）；无新 env 计划；当前无 Tracker 集合/迁移/索引需求；`SessionQueuedPrompt` 模型无 `userId/tenantId/workspaceId` 作用域插件（经会话归属链鉴权）；`SessionQueuedPrompt` 上限 `QUEUE_MAX_PENDING=20`、派发失败 3 次终态。 | 复用既有配置/集合/上限；不新增迁移/模型；服务层对队列项归属/权限沿用既有守卫；`dispatchPrFeedbackToSession` 不绕过 `assertOwnedSession`/队列写入口。 |
| 前端既有能力 | `MarkdownContent`（`components/session/MarkdownContent.tsx`，react-markdown + remark-gfm，代码块/表格换行约束）；UI 组件 `Button`/`Checkbox`/`SegmentedControl`/`Dialog`/`Textarea`/`toast`；`GitChangesPanel` 内部已用 `SESSION_PULL_REQUEST` 查询 PR 并展示 PR 状态区；`PreviewPane` 渲染 `GitChangesPanelLazy` 并区分 `active.kind`；Apollo v4 轮询守则 `loading && !data`。 | 复用 `MarkdownContent` 安全渲染，不直接注入未净化 HTML；`GitChangesPanel` 新增详情查询 `skip: !pullRequest`；`PreviewPane` 保持 tab 复用与懒加载模式；PR 页签轮询不卸载输入/勾选。 |

### 8.2 计划期裁决（评审通过后待确认事项与实现口径）

1. **采纳审核待确认 1 — PR 列表 App REST `hasMore` 使用 `Link` 响应头**：App 通道 `GET /repos/{owner}/{repo}/pulls` 使用精确 `page`/`per_page`（不改写 `perPage+1`），按响应头 `Link` 是否含 `rel="next"` 判定 `hasMore`；`RepoListState` 映射 `OPEN→state=open`、`CLOSED→state=closed`、`ALL→state=all`，不合并两次请求，`merged_at` 非空优先归一 `MERGED`。`gh` 回退 `pr_list` 仍以 `--limit page*perPage+1` 从头切片判 `hasMore`（结果语义与 App 一致，不引入跳过记录）。契约字段不变；领域模型 `A0-GitHub集成/{00-上下文概览,01-聚合与实体}.md` 已按此回写。
2. **采纳审核待确认 2 — 文档路径与文案以代码事实为准**：实现/测试清单使用实际路径 `apps/agent-web/src/components/sidebar/HostsPanel.tsx` 与 `apps/agent-web/src/components/worktree/WorktreeSidebarGroup.tsx`（不在 `components/layout/` 新建 HostsPanel）；技术提案正文已锁定不修改，`复用人队` 错字、版本号与 PRD 个别措辞按文档维护惯例在合并前由文档负责人统一订正（不影响本计划实现）；若实现中发现代码与领域模型不一致，以代码为准回写领域模型并在 PR 说明。
3. **审核待确认 3 — 主 PR 描述与关联关闭语法**：主 PR #901 描述与 `Closes #515` 去除反引号由 PR 维护者在合并前处理（不在代码/文档改动范围）；本计划与 API spec 作为后续提交追加到同一 PR。
4. **`GITHUB_SCOPE_INSUFFICIENT` 的来源与前端回退**：服务端从命中的 `GitHubInstallation.managementUrl` 生成 `extensions.managementUrl`；未命中安装（例如仅凭上传出权限不足）则省略扩展，前端回退使用已有 `githubAccounts.installations[].managementUrl` 或引导前往设置绑定；任何情况下不把 GitHub 403/422 响应体或 token 泄漏给客户端。
5. **Issue 列表与 PR 列表分页口径**：Issue 使用 GraphQL `repository.issues`，状态 `OPEN→[OPEN]`、`CLOSED→[CLOSED]`、`ALL→[OPEN,CLOSED]`，标签多值为 AND，逻辑页由首页游标推进切片（最多 10 个上游批次，超出 `GITHUB_VALIDATION_ERROR` 提示缩小筛选）；gh 回退 `gh issue list --limit page*perPage+1` 切片；`labelsHash` 使用排序规范化标签的短哈希（如 sha1/md5 截断），保证相同筛选命中同缓存键且不泄露原文到 Redis key 以外日志。
6. **`check_log` 与日志尾部裁剪口径**：`github:tracker` 的 `check_log` 只传 `checkRunId?` / `jobId?` / `runId?` 的白名单值（`check_log` 至少其一）；执行侧与 agent-api 双侧都对结果做 UTF-8 安全「仅保留尾部 ≤8KB」并加前缀标注；读取上限 1MiB/超时 10s/等待结果 12s；不可得时成功返回 `text=null` 由 `PrFeedbackPromptBuilder` 降级 `summary/failureExcerpt` 或「日志摘录不可用」；完整日志永不写日志/缓存/DB/响应。
7. **缓存作用域与授权先行**：App 缓存键 `github:tracker:app:{tenantId}:{workspaceId}:...`；gh 缓存键 `github:tracker:gh:{userId}:{controllerId}:{contextKey}:...`（`contextKey=workingDirectoryId` 或 `session:{sessionId}`）；授权失败/未命中不读不写不做负缓存；`refresh:true` 失败不覆盖旧值；`dispatchPrFeedbackToSession` 永远绕过缓存重读最新 PR 详情；`workingDirectoryGitHubRepo` 不缓存授权结论。
8. **统一未授权口径**：契约与代码均不提供 `GITHUB_REPO_NOT_FOUND`；未授权/不存在/跨工作区/私有不可见统一 `GITHUB_REPO_NOT_AUTHORIZED`；无任何可见 GitHub 账号/安装且无 gh 上下文时用 `GITHUB_NOT_BOUND`；工作目录不可见/不存在统一 `Working directory not found`（不泄露存在性）。
9. **只读会话/控制器瞬离口径**：Issue/PR 浏览允许只读工作区角色与只读会话（含已结束会话）；`createSessionFromIssue` 写操作受 `assertWorkspaceWritable`/控制器在线/Harness 校验；`dispatchPrFeedbackToSession` 固定顺序包含显式 `ended` 拦截（逐字 `session is ended`）与 `assertSessionWritable`；控制器瞬时离线（未解绑）不是只读六场景：`QUEUE` 可入队保留 `PENDING`，`STEER` 沿用既有超时/队首保留口径，不把会话误标只读；控制器解绑/缺失等只读场景仍 `session is ended`。
10. **测试实现边界**：`tests/api` 的入队失败补偿（`contextAccepted=false`）难以在不注入故障的情况下稳定触发，由 `servers/agent-api/src/services/github-issue-session.test.ts` 单测锁定，API spec 覆盖成功链路、预检查零副作用、重建/派发与预算截断；Redis 故障降级/Token 权限档案细节/日志模型/控制器 handler argv 白名单由后端/agent-gear 单测锁定；公开 API 与 DB/Redis 可观察行为由 `API-GH1~24` 覆盖；不新增真实 GitHub/K8s/LLM 依赖。

## 9. 验收 checklist

### 9.1 契约与静态防线

- [ ] `contracts/github.graphql` 与 `contracts/agent-session.graphql` 按提案 §3.1 完成增量，无 `GITHUB_REPO_NOT_FOUND`、无破坏性变更；`contracts/agent-session-websocket.md` 已补 `github:tracker` 命令/结果契约；`contracts/fixtures/github-tracker-protocol.json` 已提交并被两端测试使用。
- [ ] `servers/agent-api/src/graphql/schemas/{github,session}.ts` 与契约逐字段镜像，双写守卫测试通过；`resolvers/index.ts` 无遗漏合并键；`resolvers/index.ts`/`schemas/index.ts` 审计结论成立。
- [ ] `apps/agent-web` 执行 `graphql:codegen` 后生成物已提交且 `graphql:check` + `build`（`tsc -b`）零错误；`lint` 通过。

### 9.2 后端（agent-api / controller-api / agent-gear）

- [ ] 只读 token 档案独立缓存键/权限集合（metadata/contents/issues/pull_requests/checks/actions: read），不覆盖既有写 token 缓存；既有 `createRepoScopedToken`/PR 创建/查看/Check Run/Cloud Host 凭据链路回归通过；权限不足 422/403 映射 `GITHUB_SCOPE_INSUFFICIENT` 且附匹配 `managementUrl`、响应体/token 不泄露。
- [ ] App 通道读取：Issue GraphQL `repository.issues`（排除 PR/多标签 AND/游标切片/10 批上限/`hasMore`）、PR REST `state=all`/精确分页与 `Link` `hasMore`、详情统计/评论/GraphQL Review Threads/REST Check Runs/排序/100 截断/2KB 摘录、`repoFullName`/`source`/`fetchedAt` 全部符合契约；404/限流/上游错误映射正确且不泄露。
- [ ] 缓存：App/gh 键作用域与 TTL（30/60s）、`refresh` 穿透与失败不覆盖、反序列化失败丢弃、Redis 故障降级、授权先于缓存、无负缓存、gh 不跨用户/控制器/上下文/来源共享，单测/API 验证通过。
- [ ] `workingDirectoryGitHubRepo` 覆盖 binding → `git:status` origin（仅 github.com）解析、App 命中/纯本地 gh 在线可浏览/离线 `canBrowse=false`+`GITHUB_GH_UNAVAILABLE`/无法解析空态/工作目录不可见统一错误，不缓存授权结论。
- [ ] `createSessionFromIssue`：预检查失败不建会话/不残留 Worktree；成功始终 `enableWorktree:true` + `issue-<编号>` 后缀；结构化初始任务 ≤24KB、正文 16KB 截断、评论最新纳入、Closed 保留状态；`SessionQueuedPrompt` QUEUE 入队；就绪触发器（立即检查 + `onSessionStatus` + 60s 超时 + 去重 + 还原工作区）**直接调用 `tryDispatch`** 无外层 `runExclusive` 且不出现 `KeyedMutex re-entrant lock detected`；入队失败保留会话并返回 `{contextAccepted:false, code:'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED', error}`。
- [ ] `dispatchPrFeedbackToSession`：固定顺序（归属→显式 ended 逐字 `session is ended`→`assertWorkspaceWritable`/`assertSessionWritable`→PR 一致 `PR_SESSION_MISMATCH`→空/上限/去重→绕过缓存最新反馈复核 `GITHUB_FEEDBACK_STALE`→日志尾部/降级→提示词→QUEUE/STEER）；已结束会话被拦截；只读六场景/全局只读/队列满/PR 不匹配/失效反馈均整单拒绝无副作用；控制器瞬时离线不误标只读；提示词含全部必需内容且单条 Check ≤8KB/Thread ≤4KB/总 ≤24KB、所有目标最小标识保底、截断标注可见、日志不可得不阻塞。
- [ ] `sessionPullRequestDetails` 返回含 `repoFullName/source/fetchedAt` 的详情，无 PR 返回 null，已结束/只读会话允许只读查询，错误码正确；`CreateSessionPayload` 新字段可空且既有 `createSession`/`forkSession`/`handoffSession` 返回兼容（新增字段 null）。
- [ ] controller-api：`github:tracker` 命令白名单/二次校验/非法载荷即时 `INVALID_PAYLOAD`/控制器缺失或离线即时 `GH_UNAVAILABLE`/结果键 `github:tracker:{requestId}` EX 60 与读取后删除；既有命令路由/结果键零回归。
- [ ] agent-gear：`GitHubTrackerHandler` 五 action 均 `execFile` 参数数组无 shell、固定子命令/字段白名单、cwd/repo 与 path origin 一致、10s 超时、输出上限、日志尾部仅尾部 ≤8KB UTF-8 安全截断并标注、错误码分类不透传原始输出/token/env/路径、不落盘/不写 GitHub；共享协议 fixture 双向测试通过。
- [ ] 无新增 `console`（`no-console` 守卫全部通过）；pino 日志按 `component` 记录安全字段，错误进 `err`，无 token/请求头/响应体/Issue/PR 正文/完整提示词/本地路径；`pnpm --dir servers/agent-api run build && test`、`controller-api`、`packages/agent-controller` 全部通过。

### 9.3 前端（agent-web）

- [ ] Main Stage 路由 `/github` 可进入、深链/刷新恢复 `controllerId`/`workingDirectoryId`/`tab`/`repo`；归属 hosts 领域高亮；未新增 Activity Rail 一级导航图标或底部导航项；移动端 `<768px` 全屏单列钻取页、顶部返回、无横向溢出。
- [ ] 入口齐全且参数正确：HostsPanel 顶部全局入口 `/github`；WorktreeSidebarGroup 每个启用工作目录/项目行入口带 `controllerId+workingDirectoryId`；WorkingDirectorySection 已启用 Git 工作目录快捷入口带上下文；会话内 `GitChangesPanel` PR 状态区「查看 PR 详情」打开预览区 PR 页签。
- [ ] 面板：仓库选择器显示 App 授权仓库池 + 工作目录自动定位/本地只读来源（无 App 绑定仅本地 gh 可发现）；Issues/PRs 页签、状态筛选、Issue 标签多选 AND、分页加载更多、手动 `refresh:true`、来源与 fetchedAt 标注、加载/空/筛选无结果/错误重试/刷新失败保留旧内容；Issue/PR 详情字段与 Markdown 安全渲染、评论截断提示、已关闭提示、变更统计、CI Checks 失败优先与不可选态、Review Threads 未解决优先/行号缺失或过期标注/Diff 折叠/已回复/已解决折叠不可选、截断提示。
- [ ] Issue 创建会话弹窗：仅在线可见控制器/工作目录/可用 Harness，默认带入上下文，Closed 提示，重复提交防抖，`contextAccepted=false` 保留会话并提示恢复，成功后跳转会话并提示。
- [ ] PR 反馈：仅失败类已完成 Check 与未解决 Thread 可勾选；全选未解决/取消全选/已选数量；补充说明 ≤2000 字且刷新/切换/轮询不丢（草稿键按 session/PR 隔离）；「加入队列」「立即纠偏」及差异说明；会话 PR 页签固定当前会话；项目 PR 详情目标会话选择器只列可写关联候选并默认分支匹配，无候选禁用；只读/已结束禁用并说明原因，控制器瞬离可入队保留；`GITHUB_FEEDBACK_STALE` 自动刷新并提示；`QUEUE_FULL` 保留选择；成功后清空勾选/草稿。
- [ ] `PreviewPane` `kind:'pr'` 单例页签：重复打开仅激活、关闭回退邻近且可重开；无关联 PR 显示空态与前往 Git 变更指引；轮询/刷新不卸载输入与勾选、不丢焦点；只读允许浏览禁回传；`PreviewTabBar` 标签/图标/关闭可访问名正确。
- [ ] 错误映射集中覆盖全部 `GitHubTrackerErrorCode`，中文可操作且不泄露上游响应/凭据/内部路径；权限不足显示所需权限类别与更新授权入口（extensions 缺失时回退 `githubAccounts` 安装 `managementUrl`）。
- [ ] UI/UX 合规：无 `<12px` 微字、无硬编码色值、无原生 Emoji、语义状态色、数值/行号等宽数字、长路径/Diff/Markdown 表格/长链接不溢出、键盘操作/焦点可见/无障碍名称、按钮加载禁用态；`ui-ux-standards.test.ts` 通过；`test:unit` + `test:browser` 全通过。

### 9.4 测试与上线收口

- [ ] 独立 API 集成测试 spec `API-GH1~24` 全部落地并在 `tests/api` 串行通过；既有 `session-git-changes`/`session-queue`/`session-readonly`/`github*`/`multi-tenant`/`schema-index-invariants`/`workflow*` 等回归全通过（API 与 E2E 未并行同一套服务）。
- [ ] `tests/e2e` 既有相关回归与新增 ≤1~2 条 `isolated` 黄金路径通过；`typecheck` 与 `playwright test --list` 验证分组无遗漏/无重叠；未把纯 UI/后端分支上浮 E2E。
- [ ] `apps/admin-web` 既有 build/test 回归通过（零改动确认）；`docs/knowledges/domain/A0-GitHub集成/{00-上下文概览,01-聚合与实体}.md` 的 `Link` 口径与实现/代码一致；PR 描述列出受影响领域模型文档。
- [ ] 上线单已确认：无 DB 迁移/回填/新集合/新索引、无新增必需 env/服务/端口/频道；发布顺序 `controller-api`+`agent-gear` → `agent-api` → `agent-web`；回滚步骤、监控告警事件与排障面、环境变量清单齐全；PR #901 描述更新与 `Closes #515` 语法由维护者合并前落实。

