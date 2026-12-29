---
description: 应用内 GitHub Issue / PR 面板与 CI 失败 / Review 评论一键回传修复技术提案（Issue #892 / #515）：只读派生模型与双通道读取（GitHub App 只读 token + 本地 gh 只读回退）、Redis 30/60s 作用域缓存、Issue 一键创建 Worktree 会话与结构化初始任务入队、失败 Check 日志与未解决 Review Thread 裁剪（单条 8KB / 总计 24KB）并经 SessionQueuedPrompt 入队或纠偏、权限/限流降级与前端 PR 页签
type: Permanent
---

# 应用内 GitHub Issue / PR 面板与反馈一键回传修复 - 技术提案

**功能名称**: 应用内 GitHub Issue / PR 面板与 CI / Review 反馈回传修复
**关联 PRD**: [[../../product/draft/20261224-in-app-github-issue-pr-panel.md]]
**关联 Issue**: Deliay/z-agent-gear#892（父方案 #888 · Phase 1 / P0-4；落地 #515，联动 #722 / #720）
**技术提案版本**: v1.0
**创建日期**: 2026-12-24
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261224-in-app-github-issue-pr-panel`
**领域模型影响**: 更新 `docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`docs/knowledges/domain/A0-GitHub集成/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本方案同一分支、同一 PR 提交）

> **节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 核心机制 / 决策 / 非功能），不写实现步骤、任务拆解、测试矩阵、上线单与代码级文件改动；这些由下游「实现方案」节点负责。§3 为下游更新 `contracts/` 与类型定义的唯一输入口径。

## 1. 概述

### 1.1 背景

会话内 Git 交付闭环（Issue #722）已实现当前会话 Worktree 的 Diff / Stage / Commit / Push 与 PR 创建/查看（GitHub App REST 优先、无绑定回退控制器 `gh`），并在 `SessionPullRequest.url` 上为 #515 预留应用内 PR 浏览入口；会话待发队列与运行中纠偏（Issue #720）已提供持久化 `SessionQueuedPrompt`、`STEER` 优先 FIFO 消费与安全中断纠偏。当前缺口（按代码事实）：

| 层级 | 现状 | 缺口 |
|---|---|---|
| 契约 | `contracts/github.graphql` 仅有账号/安装/提交设置；`contracts/agent-session.graphql` 仅有 `sessionPullRequest` / `createSessionPullRequest` 等 Git 交付面 | 无 Issue / PR 列表详情、Review Thread、Check Run 读取契约；无从 Issue 创建会话与 PR 反馈回传契约 |
| `servers/agent-api` | `github.ts` 有 `GitHubAccount` / `GitHubInstallation` 授权快照、`resolveRepoAccount`、`createRepoScopedToken` / `mintRepoToken`、PR 创建/查询；`git-changes-service.ts` 可解析会话分支 PR；`session-queue*.ts` 可入队/纠偏 | 无 GitHub Tracker 读服务、无仓库授权来源解析与只读 token 档案、无 Issue/PR 读取、无 Check 日志/Review Thread 拉取与裁剪、无 Issue 建会话编排、无 PR 反馈回传服务 |
| `servers/controller-api` + `packages/agent-controller` | `git:*` 命令族含 `git:pr`（仅 PR create/view）；`gh` wrapper 按当前目录项目申请项目级 token | 无只读 Issue/PR/Check/Review 查询命令族，App 未绑定场景无法经控制器只读 `gh` 取数 |
| `apps/agent-web` | `GitChangesPanel` 展示 PR 基础状态与创建/查看外链；`PreviewPane` 页签仅 `file` / `review` / `git` / `terminal`；无项目/工作目录 GitHub 面板 | 无 Issues & PRs 面板、无 PR 详情页签、无反馈多选与回传交互 |
| 领域模型 | `A0-GitHub集成` 仅记录 PR 创建与查看（含 #515 预留占位） | 未同步应用内 Issue/PR 读取与 CI/Review 回传链路 |

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 安全的 GitHub Tracker 只读读取 | 仅访问当前工作区可见且已授权仓库；未授权/跨工作区统一拒绝且不泄露存在性；App 优先、本地 gh 只读回退；30s/60s Redis 缓存与 `refresh` 强制刷新 |
| G2 | Issue 与 PR 完整只读视图 | `repoIssues` / `repoIssueDetail` / `repoPullRequests` / `repoPullRequestDetail` / `sessionPullRequestDetails` 返回 Issue/PR 列表、Markdown 正文、评论、Review Threads（路径/行号/Diff Hunk/评论/已解决）与 Check Runs（状态/结论/摘要/失败摘录） |
| G3 | Issue 一键拉起带上下文 Worktree 会话 | `createSessionFromIssue` 预校验授权与 Issue 可读 → 自动开启独立 Worktree（`issue-<编号>` 后缀）→ 结构化 Issue 初始任务经 `SessionQueuedPrompt` 入队 → 会话就绪后自动派发 |
| G4 | PR 反馈一键回传修复 | `dispatchPrFeedbackToSession` 校验目标会话与所选 PR 匹配、会话可写、所选反馈仍有效；失败 Check 日志尾部与未解决 Review Thread 组装为结构化修复指令（单条 ≤8KB、单条 Thread ≤4KB、总计 ≤24KB），复用人队/纠偏链路（`QUEUE` / `STEER`） |
| G5 | 错误与降级可理解 | `GITHUB_SCOPE_INSUFFICIENT` / `GITHUB_RATE_LIMITED` / `GITHUB_GH_UNAVAILABLE` / `GITHUB_FEEDBACK_STALE` 等错误码与前端中文映射明确；限流保留旧数据；授权不足提供更新授权指引 |
| G6 | 前端闭环体验 | 项目/工作目录新增「Issues & PRs」面板；`GitChangesPanel` PR 状态区增加 CI/Review 汇总与入口；`PreviewPane` 新增 `kind: 'pr'` 单例页签；多选、补充说明、QUEUE/STEER 操作与只读/加载/空态/异常态完善 |
| G7 | 领域模型与契约同步 | 上述 GraphQL 契约增量落地；领域模型文档随同 PR 更新；不新增持久化集合与迁移 |

### 1.3 范围

**在范围内**

- GraphQL 契约增量：`contracts/github.graphql`（Tracker 读模型、查询、错误码枚举）与 `contracts/agent-session.graphql`（`createSessionFromIssue`、`dispatchPrFeedbackToSession`、`sessionPullRequestDetails` 及 `CreateSessionPayload` 可选结果字段）。
- `servers/agent-api`：
  - GitHub Tracker 服务（授权解析、只读 token、REST/GraphQL 读取、缓存、错误归一、来源回退）。
  - `github.ts` 只读仓库级 token 档案与 GitHub REST/GraphQL 读取能力扩展（保持既有 PR 写入链路零回归）。
  - Issue 建会话编排服务（结构化的 Issue 初始任务、Worktree 创建、入队与就绪后自动派发、失败补偿口径）。
  - PR 反馈回传服务（目标 PR 校验、最新反馈复核、Check 日志尾部与 Review Thread 裁剪、提示词装配、复用 `SessionQueuedPrompt` 与 `SessionQueueSteeringService`）。
  - GraphQL schema/resolver 接线与错误映射。
- `servers/controller-api` + `packages/agent-controller`：只读 `github:tracker` 命令族（App 未授权仓库时的控制器 `gh` 只读回退），参数白名单与 `execFile` 纪律、结果键回流。
- `apps/agent-web`：Issues & PRs 面板、Issue 详情的创建会话确认、PR 详情与反馈选择组件、`GitChangesPanel` PR 状态区汇总、`PreviewPane` `kind: 'pr'` 页签与 `preview` store 扩展、错误文案映射与生成类型接入。
- 领域模型文档同步与对应测试（分层策略见 §8）。

**不在范围**

- 应用内写回 GitHub 的操作（创建/编辑/关闭 Issue、发表评论、提交 Review、重跑 Actions、Merge/关闭 PR）。
- PR 全量 Diff 浏览、Actions 日志全文浏览器、通知订阅/后台自动修复。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与精确文件改动清单（下游「实现方案」节点）。
- 多托管平台适配（仍仅 `github.com`）、GitHub Enterprise Server、GraphQL 订阅/Webhook 新事件。
- 修改 `SessionQueuedPrompt` 既有状态机与字段结构、修改 `SessionPullRequest` 既有字段结构（均只读复用；无迁移）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["apps/agent-web"]
        Entry["入口：HostsPanel 工作目录行「Issues & PRs」/ 顶部全局入口 · WorkingDirectorySection 快捷入口<br/>→ Main Stage 路由 /github"]
        Page["GitHubTrackerPage（Main Stage /github，可带 ?controllerId&workingDirectoryId&tab&repo）<br/>Issues & PRs 主从视图 / 移动端单列钻取"]
        Panel["GitHubTrackerPanel<br/>仓库解析/选择/筛选/分页/列表详情"]
        IssueDialog["创建会话确认<br/>控制器 / 工作目录 / Harness"]
        GitPanel["GitChangesPanel<br/>PR 状态区 CI/Review 汇总"]
        PrTab["PreviewPane · kind:pr<br/>PR 详情与反馈选择"]
        Feedback["PrFeedbackSelector<br/>多选 / 补充说明 / QUEUE·STEER"]
        PreviewStore["preview store<br/>openPr 单例页签"]
        Entry --> Page --> Panel
        Panel --> IssueDialog
        Panel --> Feedback
        GitPanel -->|openPr| PreviewStore --> PrTab --> Feedback
    end

    subgraph API["servers/agent-api"]
        GQL["GraphQL schema / resolvers<br/>github.graphql · agent-session.graphql"]
        Tracker["GitHubTrackerService<br/>授权解析 · 缓存 · REST/GraphQL 映射"]
        GH["github.ts<br/>GitHub App 授权快照 + 只读仓库 token"]
        IssueSvc["GitHubIssueSessionService<br/>Worktree 会话 + Issue 初始任务"]
        FeedbackSvc["PrFeedbackDispatchService<br/>校验 · 抓取 · 裁剪 · 提示词装配"]
        Queue["SessionQueueService / Dispatcher<br/>SessionQueuedPrompt"]
        Steer["SessionQueueSteeringService<br/>安全中断 + 优先续发"]
        SessionSvc["SessionService<br/>create / assertSessionWritable / 就绪事件"]
        GQL --> Tracker
        GQL --> IssueSvc
        GQL --> FeedbackSvc
        Tracker --> GH
        IssueSvc --> Tracker
        IssueSvc --> SessionSvc
        FeedbackSvc --> Tracker
        FeedbackSvc --> Queue
        FeedbackSvc --> Steer
    end

    subgraph Ctl["servers/controller-api + packages/agent-controller"]
        Cmd["session:command<br/>github:tracker 转发 + 结果键"]
        H["GitHubTrackerHandler<br/>只读 gh execFile 白名单"]
        Cmd --> H
    end

    subgraph Data["MongoDB / Redis"]
        Mongo[("sessions · sessionqueuedprompts<br/>githubaccounts · githubinstallations<br/>已有集合，无新增模型")]
        Redis[("Redis<br/>github:tracker:* 缓存 30/60s<br/>github:tracker:{requestId} 结果键 EX 60<br/>session:queue / session:command")]
    end

    GH -->|REST + GraphQL| GHCloud[(GitHub API)]
    Tracker -->|App 未授权仓库且具备工作目录/会话上下文| Cmd
    Tracker <--> Redis
    FeedbackSvc --> Mongo
    Queue --> Mongo
    SessionSvc --> Mongo
    Redis --> Queue
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/github.graphql`、`contracts/agent-session.graphql`） | 追加式类型/枚举/查询/Mutation；错误通过 `GraphQLError.extensions.code` 与既有 payload 字段表达；前端由 GraphQL Codegen 生成类型 |
| 后端 | Node.js 24 + TypeScript strict、Express v5、GraphQL-Yoga、Mongoose | 业务逻辑均落在 service；resolver 保持薄层；无新集合、无迁移 |
| GitHub 读取 | GitHub App Installation Token（只读权限档案）+ REST v3 + GraphQL v4 | REST：Issues、PRs、Check Runs、Actions Job Logs；GraphQL：Review Threads（含 `isResolved` / `diffHunk` / 行号 / 评论） |
| 本地回退 | `gh` CLI（固定参数 `execFile`，只读） | 仅当仓库未被 App 授权且具备当前工作目录/会话上下文；不落库、不写 GitHub |
| 队列 / 纠偏 | 既有 `SessionQueuedPrompt`（`QUEUE` / `STEER`）与 `SessionQueueDispatcher` / `SessionQueueSteeringService` | 不新增队列、状态机与字段；复用 `session:queue` SSE 快照 |
| 缓存 | Redis（`github:tracker:*`，列表 30s / 详情 60s） | 授权先于缓存读取；缓存键含工作区作用域；`refresh: true` 绕过读并回写 |
| 前端 | React 19 + TypeScript strict、Apollo Client、Tailwind v4、既有 UI 组件与 Markdown 安全渲染器 | 复用 `MarkdownContent`、`Checkbox`、`Button`、`SegmentedControl`、`Dialog`、`toast`；遵循 UI/UX 规范 |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph 前端模块
        A1[GitHubTrackerPanel<br/>仓库选择/筛选/分页/列表详情] --> A2[IssueSessionDialog]
        A1 --> A3[PrFeedbackSelector]
        A4[GitChangesPanel PR 状态区] --> A5[PreviewPane PR 页签]
        A5 --> A3
    end
    subgraph 平台服务模块
        B1[GitHubTrackerService<br/>授权/缓存/读取/映射] --> B2[GitHubAuthResolver<br/>App 快照 / gh 上下文]
        B1 --> B3[GitHubApiClient<br/>REST + GraphQL 错误归一]
        B4[GitHubIssueSessionService] --> B1
        B4 --> B5[IssueContextPromptBuilder]
        B6[PrFeedbackDispatchService] --> B1
        B6 --> B7[PrFeedbackPromptBuilder<br/>抓取/裁剪/装配]
        B6 --> B8[Queue / Steering 既有服务]
    end
    subgraph 执行侧模块
        C1[controller-api github:tracker 转发] --> C2[agent-gear GitHubTrackerHandler<br/>gh 只读命令白名单]
    end
    A1 -->|GraphQL| B1
    A2 -->|createSessionFromIssue| B4
    A3 -->|dispatchPrFeedbackToSession| B6
    A5 -->|sessionPullRequestDetails| B1
    B1 -.->|App 未授权 + 上下文可用| C1
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 契约层 | GitHub Tracker 读模型、查询、Mutation、错误码；工作目录仓库解析 | 追加式 SDL；`WorkingDirectoryGitHubRepo` / `workingDirectoryGitHubRepo`；详情含 `repoFullName/source/fetchedAt`；列表连接分页；`refresh` 强制刷新；`CreateSessionPayload` 可选结果字段 |
| `GitHubAuthResolver`（agent-api 逻辑模块） | 解析仓库来源与授权边界 | App：`GitHubAccount`（shared 工作区可见集）+ `GitHubInstallation.repos` 大小写不敏感匹配 + `actorFilter`；gh：工作目录/会话上下文、控制器在线、origin/binding 归一与请求一致；`workingDirectoryGitHubRepo` 提供来源发现 |
| `GitHubTrackerService` | 列表/详情读取编排、缓存、错误映射 | 授权先于缓存；App 键按 `app:{tenantId}:{workspaceId}`、gh 键按 `gh:{userId}:{controllerId}:{contextKey}` 严格隔离；列表 30s/详情 60s；`refresh` 跳过读；App 优先、gh 回退；错误不泄露上游响应体 |
| `GitHubApiClient` 扩展（`github.ts`） | 只读仓库 token 签发与 REST/GraphQL 调用 | 只读权限档案 + 独立缓存键，不覆盖既有写 token 缓存；10s 超时；Issue 列表 GraphQL `repository.issues`、PR 列表 REST `state=all`、GraphQL Review Threads；Check/Job 日志有界读取 |
| `GitHubTrackerHandler`（agent-controller）+ `controller-api` 转发 | 本地只读 `gh` 查询与按需日志 | `execFile('gh', argv)` 固定子命令/字段白名单（含 `check_log`）；仓库/编号/状态/标签/日志 ID 校验；输出上限与超时；不写 GitHub |
| `GitHubIssueSessionService` | Issue → Worktree 会话 → 结构化初始任务 | 预校验；`enableWorktree: true` + 服务端生成 `issue-<编号>` 后缀；`SessionQueuedPrompt` 入队；就绪后直接 `tryDispatch`（不嵌套 `runExclusive`）；部分失败口径 |
| `PrFeedbackDispatchService` | PR 反馈回传修复 | 归属 → 显式 `ended` 拦截 → `assertWorkspaceWritable`/`assertSessionWritable` → 会话 PR 与请求 PR 一致；最新反馈复核；日志尾部抓取（含 `check_log`）；单条/总预算裁剪；复用入队/纠偏 |
| 前端 Main Stage 页面与组件 | 浏览、选择、确认、回传与状态呈现 | `/github` 独立路由（归属 hosts 领域高亮）；HostsPanel 工作目录行/全局入口与 WorkingDirectorySection 快捷入口；列表/详情响应式；PR 页签单例；选择保持与草稿保留；只读/加载/空态/异常态 |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/github.graphql` 增量）

#### 3.1.1 枚举与错误码

```graphql
# 列表状态筛选（Issues: OPEN/CLOSED/ALL；PRs: OPEN=未关闭(含草稿)，CLOSED=已关闭含已合并，ALL=全部）
enum RepoListState {
  OPEN
  CLOSED
  ALL
}

# 数据来源（可观测/降级口径）
enum GitHubTrackerSource {
  GITHUB_APP
  GH_CLI
}

enum RepoIssueState {
  OPEN
  CLOSED
}

enum RepoPullRequestState {
  OPEN
  CLOSED
  MERGED
}

enum RepoCheckStatus {
  QUEUED
  IN_PROGRESS
  COMPLETED
}

enum RepoCheckConclusion {
  SUCCESS
  FAILURE
  NEUTRAL
  CANCELLED
  SKIPPED
  TIMED_OUT
  ACTION_REQUIRED
  STALE
  STARTUP_FAILURE
}

# GitHub Tracker 统一错误码：GraphQL errors[].extensions.code 与 CreateSessionPayload.code 共用
# 约定：未授权与不存在统一为 GITHUB_REPO_NOT_AUTHORIZED（不泄露私有仓库存在性）；
# 授权快照命中但 App 能力/安装授权不足为 GITHUB_SCOPE_INSUFFICIENT，此时可附
# extensions.managementUrl（匹配到的 GitHubInstallation.managementUrl，供前端直接打开更新授权页）；
# 限流可附 extensions.retryAfterSeconds（非负整数秒）。
enum GitHubTrackerErrorCode {
  GITHUB_VALIDATION_ERROR
  GITHUB_REPO_NOT_AUTHORIZED
  GITHUB_NOT_BOUND
  GITHUB_SCOPE_INSUFFICIENT
  GITHUB_RATE_LIMITED
  GITHUB_ISSUE_NOT_FOUND
  GITHUB_PR_NOT_FOUND
  GITHUB_GH_UNAVAILABLE
  GITHUB_UPSTREAM_ERROR
  GITHUB_ISSUE_CONTEXT_QUEUE_FAILED
  GITHUB_FEEDBACK_EMPTY
  GITHUB_FEEDBACK_STALE
  PR_SESSION_MISMATCH
  CONTROLLER_UNAVAILABLE
  SESSION_NOT_WRITABLE
}
```

#### 3.1.2 读模型类型

```graphql
type RepoIssueLabel {
  name: String!
  color: String
  description: String
}

type RepoIssueSummary {
  id: ID!
  repoFullName: String!
  number: Int!
  title: String!
  state: RepoIssueState!
  authorLogin: String
  authorAvatarUrl: String
  labels: [RepoIssueLabel!]!
  commentCount: Int!
  createdAt: String!
  updatedAt: String!
  url: String!
}

type RepoIssueComment {
  id: ID!
  authorLogin: String
  authorAvatarUrl: String
  body: String!
  createdAt: String!
  updatedAt: String!
  url: String
}

type RepoIssueDetail {
  repoFullName: String!
  source: GitHubTrackerSource!
  fetchedAt: String!
  issue: RepoIssueSummary!
  body: String!
  comments: [RepoIssueComment!]!
  commentsTruncated: Boolean!
}

type RepoIssueConnection {
  items: [RepoIssueSummary!]!
  page: Int!
  perPage: Int!
  hasMore: Boolean!
  source: GitHubTrackerSource!
  fetchedAt: String!
}

type RepoPullRequestSummary {
  id: ID!
  repoFullName: String!
  number: Int!
  title: String!
  state: RepoPullRequestState!
  draft: Boolean!
  authorLogin: String
  authorAvatarUrl: String
  headBranch: String!
  baseBranch: String!
  createdAt: String!
  updatedAt: String!
  url: String!
}

type RepoCheckRun {
  id: ID!
  name: String!
  status: RepoCheckStatus!
  conclusion: RepoCheckConclusion
  summary: String
  # 详情读取阶段来自 Check Run output summary/text 的有界摘录；无则 null。
  # 回传修复时服务端另行按需拉取 Actions Job 日志尾部并受 8KB 限制，不在此字段无限展开。
  failureExcerpt: String
  url: String
  startedAt: String
  completedAt: String
}

type RepoReviewComment {
  id: ID!
  authorLogin: String
  authorAvatarUrl: String
  body: String!
  createdAt: String!
  url: String
}

type RepoReviewThread {
  id: ID!
  path: String!
  line: Int
  side: String
  diffHunk: String!
  body: String!
  authorLogin: String
  isResolved: Boolean!
  isOutdated: Boolean!
  comments: [RepoReviewComment!]!
  url: String
}

type RepoPullRequestDetail {
  repoFullName: String!
  source: GitHubTrackerSource!
  fetchedAt: String!
  pullRequest: RepoPullRequestSummary!
  body: String!
  additions: Int!
  deletions: Int!
  changedFiles: Int!
  commits: Int!
  comments: [RepoIssueComment!]!
  reviewThreads: [RepoReviewThread!]!
  checkRuns: [RepoCheckRun!]!
  reviewThreadsTruncated: Boolean!
  checkRunsTruncated: Boolean!
}

type RepoPullRequestConnection {
  items: [RepoPullRequestSummary!]!
  page: Int!
  perPage: Int!
  hasMore: Boolean!
  source: GitHubTrackerSource!
  fetchedAt: String!
}
```

字段口径：

- 时间字段统一 ISO 8601 字符串；未知作者（已删除账号/ghost）`authorLogin=null`、`authorAvatarUrl=null`。
- `RepoIssueDetail` 与 `RepoPullRequestDetail` 均携带 `repoFullName`、`source`（`GITHUB_APP | GH_CLI`）与 `fetchedAt`（本次获取/缓存生成时间），供详情页、会话 PR 页签展示来源与更新时间，并作为 `dispatchPrFeedbackToSession` 的稳定入参（无需前端解析 URL）；摘要类型也返回 `repoFullName` 便于跨页复用。
- `RepoPullRequestSummary.state`：`merged_at` 非空优先归一 `MERGED`；其余 `OPEN` / `CLOSED`。
- `RepoReviewThread`：以 GitHub GraphQL `reviewThreads.nodes` 为唯一事实源；`line` 为空时保留 `originalLine` 语义（展示为原行号或 null），`isOutdated` 反映 `isOutdated`；`diffHunk` 原样返回（前端等宽展示）；`comments` 按时间升序，`body` 为首条评论正文。
- `RepoCheckRun` 排序：失败类优先、其余按 `completedAt` 降序/名称升序稳定排序；`failureExcerpt` 截断到 2KB 以内（详情展示用），完整到 8KB 的日志尾部仅回传时按需拉取。
- 评论/Check/Thread 单次读取上限 100 条，超出置 `*Truncated=true` 并在前端提示；不静默丢失状态。

#### 3.1.3 查询

```graphql
type WorkingDirectoryGitHubRepo {
  # 工作目录当前对应仓库（仅接受 github.com origin / CloudHostGithubBinding 归一结果）；无法解析为 null
  repoFullName: String
  # App 授权命中为 GITHUB_APP；未命中但工作目录在线且可走只读 gh 回退为 GH_CLI；无法解析/不可用为 null
  source: GitHubTrackerSource
  # 是否可直接调用本方案 Tracker 查询（App 授权命中，或 gh 回退前置条件满足）
  canBrowse: Boolean!
  # 不可浏览/未解析原因码（null 表示正常）；仅返回安全错误码，不泄露内部路径或 token
  code: GitHubTrackerErrorCode
}

extend type Query {
  # 工作目录 → 仓库解析（工作目录默认定位与「无 App 绑定仅本地 gh」场景的唯一发现入口）：
  # - 校验 controllerId + workingDirectoryId 归属与当前用户可见性（不存在/不可见统一 Working directory not found）；
  # - 解析顺序：CloudHostGithubBinding 路径匹配 → 控制器 git:status origin 归一（仅 github.com）；
  # - 随后按 §3.2.1 判定 App 授权命中 / 本地 gh 只读回退可用性；不缓存授权失败结果。
  workingDirectoryGitHubRepo(controllerId: ID!, workingDirectoryId: ID!): WorkingDirectoryGitHubRepo!

  # 可选上下文参数（controllerId + workingDirectoryId 必须成对提供）：
  # 仅在仓库未被平台 GitHub App 授权时用于本地 gh 只读回退，且必须经工作目录 git origin/binding
  # 解析出的仓库与 repoFullName 一致；未提供且 App 未授权 → GITHUB_REPO_NOT_AUTHORIZED / GITHUB_NOT_BOUND。
  repoIssues(
    repoFullName: String!
    state: RepoListState = OPEN
    labels: [String!]
    page: Int = 1
    perPage: Int = 20
    refresh: Boolean = false
    controllerId: ID
    workingDirectoryId: ID
  ): RepoIssueConnection!

  repoIssueDetail(
    repoFullName: String!
    number: Int!
    refresh: Boolean = false
    controllerId: ID
    workingDirectoryId: ID
  ): RepoIssueDetail!

  repoPullRequests(
    repoFullName: String!
    state: RepoListState = OPEN
    page: Int = 1
    perPage: Int = 20
    refresh: Boolean = false
    controllerId: ID
    workingDirectoryId: ID
  ): RepoPullRequestConnection!

  repoPullRequestDetail(
    repoFullName: String!
    number: Int!
    refresh: Boolean = false
    controllerId: ID
    workingDirectoryId: ID
  ): RepoPullRequestDetail!
}
```

参数校验（不通过统一 `BAD_USER_INPUT` 或 `GITHUB_VALIDATION_ERROR`，消息可读）：

- `repoFullName`：trim 后匹配 `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`，否则拒绝。
- `page` `1..1000`；`perPage` `1..50`（默认 20）；`number` 正整数（Issue/PR 编号）；`labels` 最多 10 个，每个 trim 后非空且 ≤50 字符，多标签为 AND（同时包含）。
- `controllerId` 与 `workingDirectoryId` 恰好同时提供或同时省略；仅提供其一时 `BAD_USER_INPUT`。
- 列表 `hasMore` 判定见 §5.1：Issue 列表基于 GitHub GraphQL `repository.issues`（天然排除 PR、支持多标签 AND），PR 列表基于 REST `/pulls?state=all` 的 `perPage+1` 探测；gh 回退同口径归一。

#### 3.1.4 `contracts/agent-session.graphql` 增量

```graphql
# 新增（与 github.graphql 中 GitHubTrackerErrorCode / RepoPullRequestDetail 共享）
enum PrFeedbackDeliveryMode {
  QUEUE
  STEER
}

input CreateSessionFromIssueInput {
  repoFullName: String!
  issueNumber: Int!
  controllerId: ID!
  workingDirectoryId: ID!
  # 缺省 opencode；须为当前控制器可用 Harness（沿用既有 assertHarnessKey / 云容器 harnessTypes 校验）
  acpServerType: String! = "opencode"
  modeId: ID
  modelId: ID
}

input DispatchPrFeedbackInput {
  repoFullName: String!
  pullRequestNumber: Int!
  # 选中失败类 Check Run id 列表（GitHub check run id 字符串）；可为空数组
  checkRunIds: [ID!] = []
  # 选中未解决 Review Thread id 列表（GitHub GraphQL node id）；可为空数组
  reviewThreadIds: [ID!] = []
  # 可选补充说明：trim 后 ≤2000 字符；空白归一为 null
  customInstruction: String
  deliveryMode: PrFeedbackDeliveryMode = QUEUE
}

# CreateSessionPayload 追加可选结果字段（既有 createSession 调用返回 null，向后兼容）
type CreateSessionPayload {
  session: Session!
  # 仅 createSessionFromIssue 填充：已入队的结构化 Issue 初始任务；其余入口为 null
  queuedPrompt: QueuedPrompt
  # 仅 createSessionFromIssue 填充：初始任务是否成功入队；其余入口为 null
  contextAccepted: Boolean
  # 初始任务入队失败时的错误码与可读文案（其余入口为 null）
  code: GitHubTrackerErrorCode
  error: String
}

extend type Query {
  # 当前会话分支关联 PR 的完整详情（等价于从 sessionPullRequest 解析 repo + number 后读取 repoPullRequestDetail）
  # 返回 RepoPullRequestDetail（自带 repoFullName / source / fetchedAt，供页签展示来源与更新时间并直接用于反馈回传入参）。
  # 会话不存在/不可见按既有归属口径处理；无 PR 或 PR 无法解析返回 null；
  # 授权/限流/仓库不可见错误按 GitHubTrackerErrorCode 抛出；已结束/只读会话允许只读查询。
  sessionPullRequestDetails(sessionId: ID!): RepoPullRequestDetail
}

extend type Mutation {
  # 从 Issue 一键创建带结构化上下文的 Worktree 会话：
  # - 预校验失败（未授权/Issue 不可见/控制器不可用/工作目录不可用/无写权限）抛错且不建会话；
  # - 会话创建成功但初始任务入队失败：保留会话，payload 返回 contextAccepted=false + code/error；
  # - 成功：contextAccepted=true，queuedPrompt 为已入队项（PENDING 或已开始派发）。
  createSessionFromIssue(input: CreateSessionFromIssueInput!): CreateSessionPayload!

  # 将选中 PR 反馈回传至当前/关联会话；成功返回本次入队的 QueuedPrompt（或纠偏项）。
  # 校验顺序：归属 → 显式拦截 session.status==='ended' → assertWorkspaceWritable/assertSessionWritable →
  # 会话当前分支 PR 与 repoFullName+pullRequestNumber 一致 → 反馈非空 → 最新 PR 详情复核所选反馈 →
  # 抓取/裁剪 → 组装提示词 → 入队或纠偏（复用既有队列守卫与上限）。
  dispatchPrFeedbackToSession(sessionId: ID!, input: DispatchPrFeedbackInput!): QueuedPrompt!
}
```

`dispatchPrFeedbackToSession` 语义：

- `checkRunIds` 与 `reviewThreadIds` 均去重、丢弃空白；两列表均空且 `customInstruction` 为空白 → `GITHUB_FEEDBACK_EMPTY`。
- 单次选择总数（`checkRunIds` + `reviewThreadIds`）上限 50；`customInstruction` ≤2000 字符；越界 `BAD_USER_INPUT`（或 `GITHUB_VALIDATION_ERROR`，前端映射同一文案）。
- 成功返回 `QueuedPrompt`：`deliveryMode=STEER` 时 `mode=STEER`；`QUEUE` 时 `mode=QUEUE`；空闲会话可能已立即派发并返回 `DISPATCHING` 快照，与既有 `enqueueSessionPrompt` / `steerSession` 返回口径一致（由既有队列服务生成并发布 `session:queue`）。
- 错误码口径：
  - 会话不存在/不可见：既有 `Session not found`（不泄露存在性）。
  - **已结束会话**：`dispatchPrFeedbackToSession` 必须显式拦截 `session.status === 'ended'`（返回逐字 `session is ended`）；既有 `assertSessionWritable` 只判定六类只读场景、不含 `ended`，不得单独依赖它。
  - 会话只读（六场景）/全局工作区只读/工作区不可写：既有 `session is ended`（逐字）或 `SESSION_NOT_WRITABLE`（用于非六场景的写权限拒绝；前端统一映射可读原因）。
  - 控制器不可用（瞬时离线未能下发指令）：既有 `CONTROLLER_UNAVAILABLE` 或队列派发失败口径；不把瞬时离线等同于会话只读（会话仍可入队，恢复后派发）。
  - 队列已满：既有 `QUEUE_FULL` / `queue is full`；纠偏超时：既有 `steer_timeout` 事件。
  - 目标会话当前分支关联 PR 与 `repoFullName` + `pullRequestNumber` 不一致：`PR_SESSION_MISMATCH`。
  - 所选反馈已不再满足可回传条件（Check 不再是失败类/已完成、Thread 已解决或不存在）：`GITHUB_FEEDBACK_STALE`；不发送部分内容。
  - GitHub 权限/限流/gh 不可用：`GITHUB_SCOPE_INSUFFICIENT`（可附 `extensions.managementUrl`）/ `GITHUB_RATE_LIMITED` / `GITHUB_GH_UNAVAILABLE` 等。

### 3.2 鉴权、多租户与错误映射

#### 3.2.1 仓库访问授权解析（唯一入口）

```mermaid
flowchart TD
    A[请求 userId + workspaceContext + repoFullName] --> B{repoFullName 格式合法?}
    B -->|否| E1[GITHUB_VALIDATION_ERROR / BAD_USER_INPUT]
    B -->|是| C[App 通道: GitHubAccount 可见集 + GitHubInstallation.repos 匹配]
    C -->|命中 account + repo read=true| D[签发/复用只读仓库级 token]
    D --> D1[来源 = GITHUB_APP]
    C -->|未命中| F{提供 controllerId + workingDirectoryId?}
    F -->|否| E2[GITHUB_REPO_NOT_AUTHORIZED 或 GITHUB_NOT_BOUND]
    F -->|是| G[校验工作目录归属/可见 + 控制器可见且在线]
    G -->|失败| E3[GITHUB_GH_UNAVAILABLE / 工作目录不可见统一拒绝]
    G --> H[经 git:status / 绑定解析工作目录仓库 origin]
    H -->|无法解析或与 repoFullName 不一致| E4[GITHUB_REPO_NOT_AUTHORIZED]
    H -->|一致且 gh 可用| I[只读 github:tracker 命令]
    I -->|成功| I1[来源 = GH_CLI]
    I -->|gh 不可用/未登录/超时| E5[GITHUB_GH_UNAVAILABLE]
```

授权规则：

1. **App 通道**：
   - `GitHubAccount` 读取走既有 `actorFilter(userId)` + workspace-scope 共享读口径（当前工作区 ∪ 本租户全局工作区）；写/绑定仍仅当前工作区，不变。
   - `GitHubInstallation` 不挂工作区作用域插件，但只能通过当前用户可见的 `GitHubAccount.githubUserId` / `accountId` 关联读取（沿用 `github.ts` 的 `installationsForAccount` 口径），禁止直接按 `repoFullName` 全局查安装。
   - 仓库授权匹配大小写不敏感；仓库快照 `permissions.read !== true` 时视为未授权；未命中不得区分「不存在」与「无权限」，统一 `GITHUB_REPO_NOT_AUTHORIZED`。
   - **只读 token 档案**：扩展 `github.ts` 仓库级 token 能力，增加只读权限档案（`metadata: read` 隐式、`contents: read`、`issues: read`、`pull_requests: read`、`checks: read`、`actions: read`）与独立缓存键（避免覆盖既有 `createRepoScopedToken` 的写档案缓存）；token 请求/创建失败（如 GitHub 422 表明安装未授予对应权限）归一为 `GITHUB_SCOPE_INSUFFICIENT`，响应体不进入日志/错误文案。若已存在同仓库写 token 且未临近过期，可复用写 token 读（减少签发），但只读档案必须可用以保证只授予读权限的安装也可用。
2. **本地 gh 只读回退**：
   - **发现入口**：`workingDirectoryGitHubRepo(controllerId, workingDirectoryId)` 先校验工作目录归属与当前用户可见性，再按「`CloudHostGithubBinding` 路径匹配 → 控制器 `git:status` origin 归一（仅 `github.com`）」解析 `repoFullName`，并返回 `source` / `canBrowse` / `code`。前端据此决定默认仓库与是否传 `controllerId + workingDirectoryId`；无 App 账号且仅本地 `gh` 时也由该查询发现可浏览仓库（无需前端猜测 URL）。
   - `repoIssues` / `repoIssueDetail` / `repoPullRequests` / `repoPullRequestDetail` / `createSessionFromIssue` 的 gh 回退必须同时满足：提供了 `controllerId` + `workingDirectoryId`（或来自会话上下文，服务端解析出会话的 `controllerId` 与 `workingDirectoryId`/路径） / 工作目录在当前用户可见集且属于该控制器 / 控制器在线（`status === 'online'`，云容器还需 `CloudHost.status === 'RUNNING'` 且未删除）/ 工作目录 origin（`github.com`，经既有 `normalizeOriginToRepoFullName` 口径）或 `CloudHostGithubBinding` 归一得到的仓库与请求 `repoFullName` 完全一致。`workingDirectoryGitHubRepo` 解析 origin 时若控制器瞬时离线则 `canBrowse=false` + `GITHUB_GH_UNAVAILABLE`（不泄露路径）。
   - 不允许用户指定任意路径或任意仓库调用 `gh`；命令固定使用该工作目录路径作为 `cwd`；只读命令族不写 GitHub、不修改本地仓库；检查日志动作 `check_log` 同样受此上下文与仓库一致校验。
   - `gh` 不可用/未安装/未登录/超时/离线：统一 `GITHUB_GH_UNAVAILABLE`（具体中文提示由前端映射，不泄露内部路径或 token）。
3. **会话维度**：
   - `sessionPullRequestDetails` / `dispatchPrFeedbackToSession` / `createSessionFromIssue` 均先做当前用户会话/控制器/工作目录归属校验（`actorFilter`），再走上述仓库授权。
   - `createSessionFromIssue` 属于写操作：先 `assertWorkspaceWritable`（全局工作区只读角色拒绝），控制器/工作目录须当前用户可见、控制器在线、Harness 在当前控制器可用；复用 `sessionService.create` 的完整校验（含云容器 RUNNING、`assertWorkspaceWritable`）。
   - `dispatchPrFeedbackToSession` 写操作（顺序固定）：
     1. 归属查询 `Session.findOne({_id: sessionId, ...actorFilter(userId)})` → 不存在抛 `Session not found`（不泄露存在性）；
     2. **显式拦截** `session.status === 'ended'` → 抛逐字 `session is ended`（代码事实：`assertSessionWritable` 仅判六类只读场景、不含 `ended`；`SessionQueueService.enqueue/createSteer` 亦不拦截 `ended`；与 `GitChangesService.assertWritable` 同口径必须显式拦截）；
     3. `assertWorkspaceWritable`（全局工作区只读/工作区不可写拒绝）与 `sessionService.assertSessionWritable(sessionId, userId)`（只读六场景统一 `session is ended`，`WORKGROUP_MEMBER_FAILED` 照旧拒绝队列写）；
     4. 再复用 `SessionQueueService` / `SessionQueueSteeringService` 既有归属与写入口校验（不绕过）。
   - **控制器瞬时离线口径**：本地控制器 `status !== 'online'`（未解绑）不属于 `SessionReadOnlyReason` 六场景，不把会话标记为只读；`dispatchPrFeedbackToSession` 仍可把反馈写入队列（`QUEUE` 落在 `PENDING`，控制器恢复/会话恢复后派发）；`STEER` 若无法下发中断/派发，按既有纠偏超时/队列错误口径提示并保留队首；若控制器已被解绑/缺失则属 `CONTROLLER_MISSING` 只读场景，逐字 `session is ended`。
4. **读操作与只读工作区**：Issue/PR 查询为只读，允许全局工作区只读角色与只读会话（含已结束会话）浏览；不因为只读会话而拒绝读取 PR 详情。
5. **GraphQL 错误格式**：
   - 抛出 `GraphQLError`：`message` 为安全英文短语（或沿用既有逐字文案如 `session is ended` / `Session not found`），`extensions.code` 为 `GitHubTrackerErrorCode`（或既有队列错误码）；限流可附 `extensions.retryAfterSeconds`；`GITHUB_SCOPE_INSUFFICIENT` 可附 `extensions.managementUrl`（匹配到的 `GitHubInstallation.managementUrl`，以安装管理页更新授权；未命中安装时省略，前端回退查询既有 `githubAccounts.installations.managementUrl` 或引导前往设置绑定）。
   - 禁止把 GitHub 响应体、请求头、安装 token、GraphQL 原始错误（可能含私有仓库名/节点）带入 `message`/`extensions`/日志；日志只记录内部安全字段。
   - 前端集中维护错误码 → 中文文案映射；未知错误回退通用文案「操作失败，请稍后重试」。

### 3.3 内部接口：只读 `github:tracker` 命令族

App 未授权仓库且具备工作目录上下文时，走既有 `session:command` → controller-api → 控制器 Socket.IO → Redis 结果键模式：

- **请求命令**：`type: 'github:tracker'`，载荷：
  - `requestId`（唯一）、`controllerId`、`path`（服务端已校验的工作目录/会话路径）、`action`（`issue_list | issue_detail | pr_list | pr_detail | check_log`）、`repoFullName`、`number?`（Issue/PR 编号）、`state?`（`open|closed|all`）、`labels?`、`page?`、`perPage?`。
  - `check_log` 专用参数：`checkRunId?`（Check Run 数字/ID 字符串）、`jobId?`（Actions Job id，可由服务端从 Check Run `details_url` 安全解析）、`runId?`（Actions Run id，可选）；用于按需读取失败 Check 的 output/annotations 或 Actions Job 日志尾部（固定只读命令：`gh api .../check-runs/{id}` / `annotations`，及可得的 `gh run view <runId> --job <jobId> --log` 或 Actions jobs logs 只读端点）。
  - `repoFullName`、`number`、`labels`、`checkRunId`、`jobId`、`runId` 等经服务端白名单/数字形态校验；控制器侧再次校验形态、长度与范围；`action=check_log` 必须至少提供 `checkRunId` 或 `jobId` 之一。
- **结果回流**：`github:tracker:result`，controller-api 写 Redis `github:tracker:{requestId}`（JSON，`EX 60`）；agent-api 轮询/读取结果键并删除；载荷 `{success, data?, code?, error?, retryAfterSeconds?}`；`code` 取 `GH_UNAVAILABLE | GH_SCOPE_INSUFFICIENT | GH_RATE_LIMITED | GH_NOT_FOUND | INVALID_PAYLOAD`。
- **用日志尾部截断**：`check_log` 的 `data` 返回 `{text, truncated, source}`；`text` 由执行侧/服务端按 UTF-8 安全**仅保留尾部 ≤8KB**（前缀标注「…（日志前部已截断）」），执行侧读取上限受控（如 1MiB，防止内存放大）且超时 10s；不可得时成功回执可返回 `text=null`（服务端降级为 Check output 摘要），执行失败按 `GH_*` 码归一；禁止将完整日志回传上游或写日志。
- **agent-gear 执行侧**：
  - `GitHubTrackerHandler` 只允许固定只读 `gh` 子命令与字段（Issue 列表/详情、PR 列表/详情、PR review threads GraphQL、Check Runs、Check/Job 日志尾部），全部 `execFile('gh', argv)` 参数数组，禁止 shell 拼接；`--repo owner/repo` 必须与路径 origin 匹配且由服务端校验传入。
  - 单次命令超时 10s；stdout 读取设上限（如 1MiB，超出截断并标记/返回失败，日志读取仅保留尾部窗口），标准错误分类为上述 `code` 后丢弃原文（仅在内部 debug 日志记录脱敏摘要）。
  - 不落盘、不写 GitHub、不输出 token/env。
- **幂等与超时**：`requestId` 每次查询唯一；结果键 `EX 60` 与既有 `git:*` 一致；调用方等待超时（建议 12s）归一 `GITHUB_GH_UNAVAILABLE`。

### 3.4 事件与实时刷新

- **不新增 SSE 通道与 Redis 频道**：反馈回传复用 `SessionQueuedPrompt` 的 `session:queue` 事件（`queue:changed` 全量快照 / `queue:error`），纠偏复用 `session:queue` 与 `steer_timeout` 既有语义；`session:queue` 已在 agent-api → SSE 映射 `queue:changed` / `queue:error`。
- **Issue/PR 数据刷新**：不引入 Webhook 或公网推送；前端在面板/PR 页签激活时按需拉取 + 手动刷新；PR 页签激活且页面可见时允许低频静默刷新（建议 30s，可配置关闭），刷新期间保持已渲染内容与用户输入/勾选，不卸载组件。
- **队列项内容**：回传提示词经 `SessionQueuedPrompt` 承载（`parts=[]`、`content=<文本>`），派发时按既有 `acpmessages.metadata.queuedPromptId` 幂等键落消息，不新增消息类型/字段。

## 4. 数据模型

### 4.1 数据库

**不新增持久化集合、不新增字段、不新增索引与迁移。**

| 数据 | 归属 | 本方案用法 |
|---|---|---|
| `githubaccounts` / `githubinstallations`（已有） | A0-GitHub集成 | 读取授权快照与账号可见集；不改 schema 与数据 |
| `workingdirectories` / `controllers` / `cloud_host_github_bindings`（已有） | 30-控制器 / 40-云资源 / A0 | 校验工作目录归属、控制器在线、仓库 origin/binding；只读 |
| `sessions`（已有） | 50-会话与交互 | `createSessionFromIssue` 复用 `sessionService.create`；记录现有 `worktreePath` / `worktreeBranch` / `workingDirectoryId` 等，无新字段 |
| `sessionqueuedprompts`（已有） | 50-会话与交互 | 复用 `SessionQueuedPrompt` 承载 Issue 初始任务与 PR 反馈修复任务；`QUEUE` / `STEER`、`PENDING` / `DISPATCHING` / `CANCELLED` 状态机与 `attempts` / `error` 字段不变 |
| `acpmessages`（已有） | 50-会话与交互 | 队列派发消息沿用 `metadata.queuedPromptId` 幂等键；不新增 `AcpMessageType` |
| Issue/PR 读模型 | GitHub（外部事实源） | 派生读模型，不落库；仅短暂 Redis 缓存（见 §4.2） |

领域模型同步说明：不新增持久化聚合，但新增「应用内 Issue / PR 只读派生模型」「Issue 初始任务入队」「PR 反馈回传」领域语义与约束，需同步 `docs/knowledges/domain/**`（见头部领域模型影响与 §6/§7）。

### 4.2 缓存设计（Redis）

| Key 模式 | 值 | TTL | 说明 |
|---|---|---|---|
| `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:issues:{state}:{labelsHash}:{page}:{perPage}` | `{ data: RepoIssueConnection, fetchedAt, source }` | 30s | **App 来源专用**；`labelsHash` 为排序后规范化标签的短哈希 |
| `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:issue:{number}` | `{ data: RepoIssueDetail, fetchedAt, source }` | 60s | 详情含评论，TTL 稍长；`commentsTruncated` 一并缓存 |
| `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:prs:{state}:{page}:{perPage}` | `{ data: RepoPullRequestConnection, fetchedAt, source }` | 30s | 列表 |
| `github:tracker:app:{tenantId}:{workspaceId}:{repoLower}:pr:{number}` | `{ data: RepoPullRequestDetail, fetchedAt, source }` | 60s | 含 Review Threads / Check Runs 摘要 |
| `github:tracker:gh:{userId}:{controllerId}:{contextKey}:{repoLower}:issues:{state}:{labelsHash}:{page}:{perPage}` | `{ data: RepoIssueConnection, fetchedAt, source: GH_CLI }` | 30s | **gh 来源专用**；`contextKey = workingDirectoryId`（工作目录上下文）或 `session:{sessionId}`（会话上下文）；不跨用户、不跨控制器、不跨工作目录/会话 |
| `github:tracker:gh:{userId}:{controllerId}:{contextKey}:{repoLower}:issue:{number}` | `{ data: RepoIssueDetail, fetchedAt, source: GH_CLI }` | 60s | 同上 |
| `github:tracker:gh:{userId}:{controllerId}:{contextKey}:{repoLower}:prs:{state}:{page}:{perPage}` | `{ data: RepoPullRequestConnection, fetchedAt, source: GH_CLI }` | 30s | 同上 |
| `github:tracker:gh:{userId}:{controllerId}:{contextKey}:{repoLower}:pr:{number}` | `{ data: RepoPullRequestDetail, fetchedAt, source: GH_CLI }` | 60s | 同上 |
| `github:tracker:{requestId}` | `github:tracker` 命令结果 | 60s | 与既有 `git:*` 结果键同口径，读取后删除；仅短时传递，按请求路径/用户隔离 |
| `github:token:read:{accountId}:{repoLower}`（进程内/可选 Redis） | 只读 repo token 缓存 | 到期前 5 分钟作废 | 与既有写 token 缓存分离（`github.ts` 既有进程内缓存）；不落库、不写日志 |

缓存纪律：

1. **授权先于缓存**：每次请求先完成 §3.2 授权解析（判断来源与权限），再读缓存。**App 与 gh 缓存严格隔离且不互通**：App 键按工作区维度（`app:{tenantId}:{workspaceId}`），同工作区授权用户共享；gh 键必须绑定 `gh:{userId}:{controllerId}:{contextKey}`，因为本地 `gh` 的仓库访问权来自该用户本机登录态（同一工作区其他成员可设置指向私有仓库的 git remote origin，但无权读取其内容），不得跨用户共享或与 App 缓存复用。授权失败不读/不写缓存、不做负缓存。
2. **`refresh: true`**：跳过读缓存，直接向 GitHub/gh 拉取；成功后覆盖对应来源缓存并更新 `fetchedAt`；失败不覆盖旧缓存、返回错误（UI 保留当前已渲染数据）。
3. **缓存故障降级**：Redis 读写失败只记 warn（`err` 字段）并降级直连数据源，不阻断正常读取；缓存值必须每次按当前 schema 反序列化失败可忽略（丢弃缓存重新拉取）。
4. **PR 反馈回传不复用详情缓存**：`dispatchPrFeedbackToSession` 必须绕过缓存重新拉取最新 PR 详情与 Check/Thread 状态，防止基于过期勾选生成错误修复任务；回传成功后可主动写入最新详情缓存或留给 TTL 过期（写入时沿用当前来源隔离键）。
5. **限流保护**：列表/详情短 TTL + 前端不自动高频轮询；GitHub 返回 429/403（`x-ratelimit-remaining: 0`）归一 `GITHUB_RATE_LIMITED`，尽量从 `Retry-After` / `x-ratelimit-reset` 计算 `retryAfterSeconds` 并随错误返回；不自动重试风暴；`gh` 回退按同样口径映射。
6. **`workingDirectoryGitHubRepo` 不缓存授权结论**：每次调用实时校验工作目录归属与控制器在线/授权来源，避免授权变更或控制器状态变化后读到过期来源；仅允许对工作目录 origin 解析结果做极短进程内/best-effort memo（可选，不跨用户复用）。

## 5. 关键机制与技术设计

> 以下为设计级流程与规则，不包含实现步骤或代码级细节。

### 5.1 Issue / PR 读取与双通道

```mermaid
sequenceDiagram
    participant FE as agent-web
    participant API as agent-api Tracker
    participant AUTH as 授权解析
    participant CACHE as Redis 缓存
    participant GH as GitHub API
    participant CTL as controller-api / agent-gear

    FE->>API: repoIssues / repoIssueDetail / repoPullRequests / repoPullRequestDetail
    API->>AUTH: 解析 userId + 工作区 + repoFullName (+ controllerId/workingDirectoryId)
    AUTH-->>API: {source: GITHUB_APP, accountId} 或 {source: GH_CLI, path} 或 拒绝
    API->>CACHE: 读作用域缓存（refresh=false 才读）
    alt 命中且未过期
        CACHE-->>API: 缓存数据
        API-->>FE: connection/detail + source + fetchedAt
    else 未命中 / refresh=true
        alt source=GITHUB_APP
            API->>GH: 只读 token → GraphQL repository.issues + REST PRs/Checks + GraphQL reviewThreads
            GH-->>API: 原始数据 / 403·429·404
        else source=GH_CLI
            API->>CTL: github:tracker 只读命令（cwd=工作目录/会话路径）
            CTL-->>API: 归一 JSON / GH_UNAVAILABLE / GH_RATE_LIMITED / GH_SCOPE_INSUFFICIENT
        end
        API->>API: 映射读模型 / 排序 / 截断 / 错误归一
        API->>CACHE: 成功时写缓存（refresh=true 覆盖）
        API-->>FE: connection/detail
    end
```

设计要点：

- **Issue 列表**：**GitHub GraphQL `repository.issues(states: [OPEN|CLOSED], labels: [...], first, after)`**（天然排除 PR，标签 AND 语义由 GitHub 原生保证；同时取 `pageInfo.hasNextPage/endCursor` 与评论总数）。为维持契约 `page/perPage` 语义，服务端从首页游标推进到目标逻辑页并切片（单次请求最多推进 10 个上游游标批次，超出返回 `GITHUB_VALIDATION_ERROR` 提示缩小筛选）；`hasMore` 由 `pageInfo.hasNextPage` 或切片后仍有剩余节点判定。gh 回退 `gh issue list --repo ... --state ... --label ... --json ... --limit <page*perPage+1>` 后切片，天然不含 PR，同口径判定 `hasMore`。
- **Issue 详情**：GitHub GraphQL `repository.issue(number)`（含 body/labels/author/comments 连接）或 REST Issue 详情 + comments（`per_page=100`，按时间升序）；gh 回退 `gh issue view ... --comments --json ...`；超过上限置 `commentsTruncated`。无论哪种来源，详情返回 `repoFullName` / `source` / `fetchedAt`。
- **PR 列表**：REST `GET /repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&page=&per_page=`（**原生支持 `state=all`**，由返回项 `state`/`merged_at` 映射 OPEN/CLOSED/MERGED；OPEN/CLOSED 筛选同样走 `state=all` 后按归一状态过滤或直接传 `open`/`closed`，不合并两次请求）；gh 回退 `gh pr list --state ...`。映射 `merged_at → MERGED`、`draft`。
- **PR 详情**：
  - PR 基础与统计：REST `GET /repos/{owner}/{repo}/pulls/{number}`（`additions` / `deletions` / `changed_files` / `commits`；如遇到 GitHub 尚未计算统计的竞争窗口，允许返回 0 并标注/下次刷新，不阻塞）。
  - 普通评论：REST `GET /repos/{owner}/{repo}/issues/{number}/comments?per_page=100`。
  - Review Threads：GitHub GraphQL `repository.pullRequest.reviewThreads(first: 100)` 获取 `id, isResolved, isOutdated, path, line, originalLine, diffHunk, comments(first: 50){nodes{id, body, author{login, avatarUrl}, createdAt, url}}`；gh 回退 `gh api graphql` 同查询。
  - Check Runs：REST `GET /repos/{owner}/{repo}/commits/{headSha}/check-runs?per_page=100` 获取 `id, name, status, conclusion, output.title/summary/text, details_url, html_url, started_at, completed_at`；映射 `failureExcerpt` 为 `output.summary` 或 `output.text` 的有界摘录（≤2KB）；gh 回退从 `gh pr view --json statusCheckRollup` 或 `gh api` 获取并归一。
  - 顺序：先取 PR 基础确定 `head.sha`，再并行取评论、Review Threads、Check Runs（独立失败可降级：例如 Review Threads 权限不足时整体报 `GITHUB_SCOPE_INSUFFICIENT`，不返回不完整详情冒充成功；gh 回退某子项不可得时对应列表为空并保留 `source=GH_CLI`，失败摘录可为 null）；详情返回 `repoFullName` / `source` / `fetchedAt`，会话 PR 页签直接消费该字段，无需解析 URL。
- **分页与排序**：列表默认 `page=1, perPage=20`；Issue 按 GraphQL `repository.issues` 游标推进/切片并以 `pageInfo.hasNextPage` 判 `hasMore`，PR 按 REST `/pulls` 的 `perPage+1` 探测判 `hasMore`；Issue 默认按更新时间倒序（GitHub 默认），PR 默认按更新时间倒序。
- **Markdown 安全**：后端原样返回 Markdown 文本；前端复用既有 `MarkdownContent` 渲染（不直接注入 `dangerouslySetInnerHTML` 未净化内容）；外链使用 `target="_blank" rel="noopener noreferrer"`。

### 5.2 Issue 一键创建 Worktree 会话

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web
    participant API as agent-api IssueSessionService
    participant TR as GitHubTrackerService
    participant S as SessionService
    participant Q as SessionQueueService/Dispatcher
    participant C as controller-api / agent-gear

    U->>FE: 确认控制器 / 工作目录 / Harness
    FE->>API: createSessionFromIssue(input)
    API->>API: assertWorkspaceWritable + 入参/归属/在线/Harness 校验
    API->>TR: 读取 Issue 详情（App 优先 / 工作目录 gh 只读回退）
    TR-->>API: RepoIssueDetail 或错误（不建会话）
    API->>API: 生成结构化 Issue 初始任务（≤24KB，截断标注）
    API->>S: create(userId, {controllerId, workingDirectoryId, acpServerType, modeId?, modelId?, enableWorktree:true, worktreeBranchSuffix:"issue-<编号>"})
    S->>C: acp:start（既有建会话链路，含 MCP / 模型 / providers 装配）
    S-->>API: Session（status=creating）
    API->>Q: enqueue(sessionId, userId, {content: issuePrompt, mode:"QUEUE"})
    alt 入队成功
        Q-->>API: QueuedPrompt(PENDING)
        API-->>FE: CreateSessionPayload{session, queuedPrompt, contextAccepted:true}
        Note over API,Q: 后台一次性等待会话就绪（idling）后触发派发
        S-->>API: session status → idling
        API->>Q: 直接调用 tryDispatch(sessionId, "enqueue")（内部自行加队列串行锁，禁止外层再包 runExclusive）
        Q->>C: 下发首条 input 消息（queuedPromptId 幂等）
    else 入队失败
        API-->>FE: CreateSessionPayload{session, contextAccepted:false, code:GITHUB_ISSUE_CONTEXT_QUEUE_FAILED, error}
    end
    FE-->>U: 跳转会话页 / 展示入队失败提示
```

设计要点：

- **输入与校验**：校验 `repoFullName` / `issueNumber` 形态与范围；`workingDirectoryId` 必须属于 `controllerId` 且当前用户可见；控制器在线；`acpServerType` 沿用 `assertHarnessKey` 与云容器 `harnessTypes` 允许集合；`modeId` / `modelId` 可选透传，若提供按既有校验；写入权限 `assertWorkspaceWritable`。
- **Issue 读取**：复用 `GitHubTrackerService`（含 gh 回退：携带 `controllerId` + `workingDirectoryId` 上下文）；未授权/不可见统一 `GITHUB_REPO_NOT_AUTHORIZED`；Issue 不存在 `GITHUB_ISSUE_NOT_FOUND`；不因 Issue 为 Closed 拒绝创建，但初始任务注明关闭状态。
- **Worktree 与分支命名**：调用既有 `sessionService.create` 并固定 `enableWorktree: true`；`worktreeBranchSuffix = "issue-" + issueNumber`（服务端派生，不接受客户端覆盖，避免分支注入/冲突）；实际分支/路径由既有 `provisionWorktree` 生成（`<workspaceName>/issue-<编号>-<unique>`），自然唯一且满足 `issue-<编号>` 语义；提交人身份走既有 `resolveWorktreeCommitter`（不发散新规则）；失败按既有 `WORKTREE_ADD_FAILED` 口径，不创建会话残留。
- **结构化 Issue 初始任务（`IssueContextPromptBuilder`）**：
  - 内容节：`[GitHub Issue 任务]`、仓库 `owner/repo`、Issue `#编号 标题`、状态、作者、标签、链接、正文 Markdown、最近评论（按时间取尾部/最新若干条，评论作者+时间+正文）、任务要求（理解问题 → 在当前 Worktree 定位并实现/修复 → 运行相关验证 → 必要时按会话既有 Git 交付流程提交/推送/创建 PR；不要直接修改与 Issue 无关的内容）。
  - 预算：整个初始任务 UTF-8 字节数 ≤ 24KB；Issue 正文超过 16KB 时截断并标注 `…（Issue 正文已截断）`；评论按最新优先纳入并受剩余预算限制；截断采用 UTF-8 安全切分（不切裂多字节字符/代理对）；保留 Issue 链接便于 Agent 追溯完整内容。
- **入队与就绪派发**：
  - 新会话创建时 status 为 `creating`（`acp:start` 异步）；将初始任务以 `QUEUE` 入队（`SessionQueuedPrompt`，`PENDING`）。新建会话 PENDING 数为 0，不会触发队列上限（除非极端并发/外部写入）。
  - **就绪后自动开始**：既有队列派发只在 `running | requires_action → idling(promptCompleted)` 边沿自动触发，会话初次 `acp:start` 成功落 `idling` 为裸 idling（不带 `promptCompleted`），因此 `GitHubIssueSessionService` 需要在入队后注册一次性「会话就绪后派发」触发器（监听会话状态 `idling`；同时立即检查一次当前状态，避免竞态漏触发；进程内按会话去重、超时上限如 60s。等待器在后台异步执行，不阻塞 Mutation 返回）。触发时按会话所属工作区恢复 `runWithWorkspace` 上下文，**直接调用** `sessionQueueDispatcher.tryDispatch(sessionId, 'enqueue')`：`tryDispatch` 内部已执行 `sessionQueueService.runExclusive(sessionId, () => dispatchWithinLock(...))`，调用方**不得**在外层再包 `sessionQueueService.runExclusive`——`KeyedMutex` 非可重入，同上下文嵌套会立即抛 `KeyedMutex re-entrant lock detected` 导致初始任务派发必崩（与 `dispatchQueuedPrompt` resolver 的既有调用方式一致）。显式触发不看 `promptCompleted`，但仍校验 `idling`、可写、在途门控与回滚锁；若会话已 ended / 超时则保留 `PENDING`，用户可在队列栏手动「继续发送」或重新发送。若后续扩展需要与其它队列写在同一临界区组合，只能使用 `sessionQueueService.runExclusive(sessionId, () => sessionQueueDispatcher.dispatchWithinLock(sessionId, 'enqueue'))`（已持锁入口），禁止调用会再次取锁的 `tryDispatch`。
  - 与既有 #720 纪律一致：不新增第二套队列，不直接 `addMessage` 绕过队列；派发仍经 `SessionQueuedPrompt` CAS 与 `queuedPromptId` 幂等键。
- **部分失败与补偿**：
  - 预检查（授权、Issue 读取、控制器/工作目录/Harness）失败：不创建会话，抛错。
  - 会话创建失败：按 `sessionService.create` 既有失败清理（含 Worktree 回滚/删除已建会话）返回错误。
  - 会话创建成功但入队失败（如数据库/队列异常）：不删除会话（避免用户丢失已建 Worktree），返回 `contextAccepted=false`、`code=GITHUB_ISSUE_CONTEXT_QUEUE_FAILED`、`error` 可读原因；`queuedPrompt=null`；前端提示并允许用户进入会话手动发送/重试。记录结构化告警日志（不含 prompt 正文）。
- **兼容既有字段**：`CreateSessionPayload` 新增字段全部可空，既有 `createSession` / `forkSession` 等返回不变；`CreateSessionInput` 不修改，避免暴露内部字段。

### 5.3 PR 反馈回传修复

```mermaid
sequenceDiagram
    participant FE as agent-web
    participant API as agent-api PrFeedbackDispatchService
    participant TR as GitHubTrackerService
    participant S as SessionService
    participant Q as Queue / Steering

    FE->>API: dispatchPrFeedbackToSession(sessionId, input)
    API->>S: 归属查询 + 显式拦截 status==='ended' + assertWorkspaceWritable + assertSessionWritable
    API->>S: 解析会话当前分支关联 PR（github.ts/git-changes 既有解析）
    alt 无 PR 或与 input.repoFullName/pullRequestNumber 不一致
        API-->>FE: PR_SESSION_MISMATCH（或会话无 PR 的既有错误）
    end
    API->>API: 去重/校验 checkRunIds + reviewThreadIds + customInstruction 非空/上限
    API->>TR: 绕过缓存读取最新 PR 详情（按会话上下文支持 App/gh）
    TR-->>API: 最新 reviewThreads / checkRuns（及 headSha）
    API->>API: 校验所选 ID 全部存在且仍可回传（失败类 Check / 未解决 Thread）
    alt 任一失效
        API-->>FE: GITHUB_FEEDBACK_STALE
    end
    API->>TR: 按需拉取所选失败 Check 的日志尾部（有界 ≤8KB/条）
    API->>API: PrFeedbackPromptBuilder 装配结构化修复指令（总预算 ≤24KB）
    alt deliveryMode=STEER
        API->>Q: sessionQueueSteeringService.steer(sessionId, userId, {content})
    else deliveryMode=QUEUE
        API->>Q: enqueue(sessionId, userId, {content, mode:"QUEUE"}) + settleAfterMutation
    end
    Q-->>API: QueuedPrompt（DISPATCHING 或 PENDING）
    API-->>FE: QueuedPrompt
```

设计要点：

- **目标 PR 一致性（关键安全边界）**：
  - 由 `sessionId` 解析会话当前分支 PR：沿用 #722 既有 `sessionPullRequest(sessionId)` 解析（GitHub App 优先、`gh` 回退），从 `SessionPullRequest.url` 或解析上下文得到 `repoFullName` 与 `number`；与输入 `repoFullName`、`pullRequestNumber` 规范化比较（仓库大小写不敏感）。不一致返回 `PR_SESSION_MISMATCH`；会话没有关联 PR 时也返回 `PR_SESSION_MISMATCH`（或明确「当前会话暂无关联 PR」文案由 code 映射）。
  - 项目 PR 详情面板的目标会话选择器由前端基于既有 `sessions` 数据过滤（同一控制器 + 工作目录、未结束/可写、`worktreeBranch === pr.headBranch` 优先默认），但**最终以服务端校验为准**；不提供绕过会话 PR 关联的任意消息注入入口。
- **只读与可写校验**：顺序固定为 ①归属查询（`actorFilter`，不存在 `Session not found`）→ ②显式拦截 `session.status === 'ended'`（逐字 `session is ended`；代码事实：`assertSessionWritable` 只判六类只读场景、不含 `ended`，`SessionQueueService.enqueue/createSteer` 亦不拦截 `ended`，与 `GitChangesService.assertWritable` 同口径必须显式拦截）→ ③`assertWorkspaceWritable` + `sessionService.assertSessionWritable`（只读六场景统一 `session is ended`）→ ④再复用 `SessionQueueService` / `SessionQueueSteeringService` 既有归属与写入口校验（不绕过）。队列上限 `QUEUE_MAX_PENDING=20` 与在途派发门控保持既有口径。
- **控制器瞬时离线 vs 只读**：控制器未解绑但 `status !== 'online'` 不属于只读六场景；`QUEUE` 仍可入队（`PENDING` 保留，控制器/会话恢复后派发）；`STEER` 无法下发中断时按既有超时/失联兜底保留队首并提示，不把会话误标为只读；仅控制器缺失（解绑/软删）等只读场景返回 `session is ended`。
- **最新状态复核**：回传不使用 PR 详情缓存；重新拉取 `RepoPullRequestDetail`（含 reviewThreads + checkRuns）。校验规则：
  - `checkRunIds`：存在于最新 `checkRuns`，`status === COMPLETED` 且 `conclusion` ∈ `{FAILURE, TIMED_OUT, ACTION_REQUIRED, CANCELLED, STARTUP_FAILURE}`；否则 `GITHUB_FEEDBACK_STALE`。
  - `reviewThreadIds`：存在于最新 `reviewThreads`，`isResolved === false`；否则 `GITHUB_FEEDBACK_STALE`。
  - 任一失效则整单拒绝（不发送部分内容），前端收到该 code 自动刷新详情；空选择且无补充说明 → `GITHUB_FEEDBACK_EMPTY`。
- **Check 失败日志尾部获取**：
  - 来源 1（App）：`checkRun.failureExcerpt`（`output.summary` / `output.text`）先作为基础摘要；若需要更完整的日志尾部，解析 `details_url` 中 Actions Job 链接（`https://github.com/{owner}/{repo}/actions/runs/{run_id}/job/{job_id}`）得到 `job_id`，调用 `GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs`（跟随重定向，10s 超时，只读取尾部窗口/流式截断，最大读取上限受控，不把完整日志载入内存或缓存）。权限不足/日志不可得时降级为 Check Run output 摘要；仍无则 `summary=null`、`failureExcerpt=null` 并在提示词中注明「日志摘录不可用」。
  - 来源 2（gh）：经 `github:tracker` 的 `action=check_log`（§3.3）按需读取 Check Run output/annotations 或 Actions Job 失败日志尾部（`checkRunId` + 由 `details_url` 安全解析的 `jobId`/`runId`），执行侧与返回链路统一按 8KB 尾部窗口与 10s 超时截断；不可得/无对应 action 能力时成功返回 `text=null` 并降级为 output 摘要，不阻塞回传。
  - **截断策略**：日志保留**尾部**（失败通常发生在末尾），按 UTF-8 字节安全截取最后 ≤8KB，前缀标注 `…（日志前部已截断）`；摘要/正文保留开头并在末尾标注 `…（已截断）`。任何截断都必须在文本中可见，不能静默丢内容。
- **修复提示词装配（`PrFeedbackPromptBuilder`）**：
  - 固定头部：`[GitHub PR 反馈修复]`、仓库、PR `#编号 标题`、链接、分支 `head → base`、生成时间、目标说明（在当前会话工作区定位并修复以下问题；完成后运行相关测试验证；按会话既有 Git 流程提交/推送更新 PR，不强制推送；若某项无需修改请说明原因）。
  - 用户补充要求（如有，置于前部醒目节点，清洗控制字符、≤2000 字符）。
  - 失败 CI Checks 节：每条含 `id`、名称、结论、链接、摘要与日志尾部摘录（使用 fenced code block 包裹日志避免 Markdown 注入结构；内容中的 ``` 序列做安全转义/换较长 fence）。
  - 未解决 Review Threads 节：每条含 `id`、`path:line`（行号缺失时标注 `line unknown`）、作者、是否 outdated、Diff Hunk（fenced code block）、评论正文与回复摘要（有界）。
  - 预算算法（设计级）：
    1. 先计算固定头部与用户补充要求（若补充要求自身 >4KB，截断并标注）。
    2. 为每个选中目标写入「最小标识行」（Check：名称/结论/链接；Thread：path:line/作者/outdated），保证所有选中项都被提及；若仅标识行已超总预算（理论上受 50 项上限约束不会），则按顺序保留前若干项并在末尾列出未包含项数量。
    3. 在剩余预算内按输入顺序填充各项摘录：单条 Check 摘录 ≤8KB、单条 Thread 摘录 ≤4KB；超出单条上限先截断；总预算 24KB 用尽后，后续条目标注「摘要因上下文长度上限省略，请分批发送」并列出标识。
    4. 最终以 UTF-8 字节校验总长度 ≤24KB（24576 字节）；如超限继续裁剪最后一个摘录块或省略说明中的冗余文本；输出前统一换行。
  - 约束：总上下文包含固定头部与用户补充说明在内 ≤24KB；不包含 token/内部路径/未授权仓库信息；仅包含被选中的反馈，不夹带其他 PR 内容。
- **投递复用**：
  - `QUEUE`：`sessionQueueService.enqueue(sessionId, userId, {content: prompt, mode:'QUEUE'})` 后 `sessionQueueDispatcher.settleAfterMutation(sessionId, itemId, item, 'enqueue')`（与 `enqueueSessionPrompt` 一致：空闲会话立即派发，运行中保留 `PENDING` 待本轮结束 FIFO 消费）；返回实际项（可能是 `DISPATCHING` 快照）。
  - `STEER`：`sessionQueueSteeringService.steer(sessionId, userId, {content: prompt})`（与 `steerSession` 一致：新建 `STEER` 项；空闲立即派发；运行中触发 `acp:cancel` 安全中断，`idle` 边沿优先续发；30s 重发 cancel、60s 超时保留队首并推 `steer_timeout`）。不新建纠偏机制。
  - 入队/纠偏均须在队列写前经过会话可写与工作区/队列守卫；失败返回既有错误码/文案，由前端映射；不吞异常。
- **反馈条目展示与选择状态**：
  - 前端以 `RepoPullRequestDetail` 数据为唯一展示源；默认选中空；`Select all unresolved` 仅勾选可回传条目；刷新时保留仍存在的条目勾选，消失/已解决/已成功的条目自动取消勾选并提示。
  - 会话 `GitChangesPanel` 的 PR 状态区可直接从既有 `SESSION_PULL_REQUEST` 数据与新增 `sessionPullRequestDetails` 摘要（或轻量统计字段由该查询提供）得到汇总：若 `GitChangesPanel` 已展示 PR 信息，可在 PR 状态区发起 `sessionPullRequestDetails` 查询（或由父级 SessionView 统一查询传入），统计失败/进行中/通过 Check 数与未解决 Thread 数；无 PR 时不发请求。

### 5.4 会话 PR 页签与预览区集成

- **preview store 扩展**：新增 `PreviewPrTab { id: 'tab-pr', kind: 'pr' }`；新增 action `openPr`（幂等：已存在则仅激活；不存在则追加并激活）、关闭按既有 `closeTab` 逻辑回退邻近 `tab`；`prev/next` 等既有 reducer 行为不变；`destroy(sessionId)` 清理不变。页签单例语义与服务端 PR 详情按会话当前分支实时查询一致；若会话分支切换/PR 变化，页签刷新后展示最新结果（无 PR 时展示空态）。
- **PreviewPane**：`active.kind === 'pr'` 渲染 `PrDetailPanel`（会话 ID 固定，调用 `sessionPullRequestDetails`；不含目标会话选择器，反馈固定回传当前会话）；`PreviewTabBar` 为 `kind: 'pr'` 提供图标与标签（`PR` 或 `PR #number`，无 PR 时 `PR`），关闭按钮与既有页签一致。
- **页面宿主与入口（三层外壳对齐）**：
  - **Main Stage 独立路由 `/github`**：新增 `GitHubTrackerPage` 挂在 `App.tsx` 的 `ProtectedRoute → MainLayout` 下，由桌面 Main Stage `<Outlet />` 渲染；`/github` 归属「主机与网关（hosts）」领域高亮（扩展 `domainFromPathname` / `railOverride` 映射，**不新增 Activity Rail 一级导航项**，保持 ui-ux-standards §4.1 的 56px 轨与六个一级领域不变）。URL 查询参数：`controllerId` / `workingDirectoryId`（可选，工作目录上下文）、`tab=issues|pulls`、`repo=owner/repo`（可选；缺省自动定位），支持深链与刷新恢复；浏览器后退保留历史。
  - **触发入口**：① `HostsPanel`（主机与网关 Context Panel）中每个启用工作目录的 `WorktreeSidebarGroup` 行增加「Issues & PRs」操作，跳转 `/github?controllerId=<id>&workingDirectoryId=<id>`；② `HostsPanel` 顶部/领域工具行提供全局「Issues & PRs」入口跳转 `/github`（无工作目录上下文，浏览 App 已授权仓库）；③ 设置中心 → 控制器配置 → `WorkingDirectorySection` 每个启用 Git 工作目录行增加「Issues & PRs」快捷入口（同上带上下文）；④ 会话内保留 `GitChangesPanel` PR 状态区 → `PreviewPane` `kind:'pr'` 页签入口（不跳离会话）。
  - **默认仓库解析**：`GitHubTrackerPage` 加载时并行读取既有 `githubAccounts`（App 授权仓库池）与（若有上下文）`workingDirectoryGitHubRepo(controllerId, workingDirectoryId)`：优先暴露工作目录解析出的仓库（`canBrowse=true` 时自动选中；App 未授权但 `source=GH_CLI` 时作为「本地只读来源」选项并传入上下文参数）；无工作目录上下文或解析失败时展示 App 授权仓库列表；两者皆空时展示空态 + 前往设置绑定引导。仅 `source=GITHUB_APP` 仓库可不带上下文查询；选中 `GH_CLI` 仓库时必须携带 `controllerId + workingDirectoryId`（页面从路由参数或入口来源取得）。
  - **桌面与移动端**：桌面端 Main Stage 内为「左侧列表 + 右侧详情」双栏（同屏可查看反馈勾选），底部吸底反馈栏固定在详情列内；`< 768px` 由 MainLayout 移动分支直接渲染 `<Outlet />`（`/github` 作为钻取页，不新增底部导航项；`showBottomNav` 保持原有四项白名单，页面顶部提供返回按钮回到进入前页面/列表），列表与详情切换为单列全屏，反馈栏在详情底部固定，无横向溢出。会话 PR 页签在移动端沿用既有预览区提示（不新增移动预览实现）。
  - **会话内 PR 页签**：`GitChangesPanel` PR 状态区展示 CI 汇总与未解决 Review 汇总，并提供「查看 PR 详情」按钮触发 `openPr`；`PreviewPane` 新增 `kind: 'pr'` 单例页签，调用 `sessionPullRequestDetails` 获取含 `repoFullName`/`source`/`fetchedAt` 的详情；PR 创建成功后刷新状态并更新入口；无 PR 保持既有创建入口；只读会话允许打开 PR 页签浏览，但回传按钮禁用并展示只读原因（服务端同样拒绝）。
- **会话 PR 解析**：`sessionPullRequestDetails` 复用 #722 的 PR 解析来源（origin 归一 → 绑定仓库 → `gh` 回退）与 `sessionPullRequest` 返回的 `url` 解析 `repoFullName`/`number`；PR 详情读取复用 `GitHubTrackerService`（按会话所属工作区与控制器上下文支持 gh 回退）；返回 `RepoPullRequestDetail`，无 PR 返回 `null`。
- **刷新与草稿保持**：PR 页签使用 Apollo 查询；加载态写成 `loading && !data`（避免轮询卸载输入框）；补充说明以受控状态 + 本地草稿键（按 `sessionId`/PR 号隔离）保存，刷新/切换页签不丢失；后台刷新不重置勾选（除非条目失效）。

### 5.5 降级与错误处理矩阵

| 触发条件 | 服务端识别 | 错误码 / 行为 | 前端展示与恢复 |
|---|---|---|---|
| 仓库格式非法 | 正则校验失败 | `BAD_USER_INPUT` / `GITHUB_VALIDATION_ERROR` | 参数错误提示，不发起后续请求 |
| 未授权 / 跨工作区 / 私有不可见 | App 快照未命中且无可用 gh 上下文；统一口径 | `GITHUB_REPO_NOT_AUTHORIZED` | 「仓库未授权或不存在」；不暴露存在性 |
| 未绑定任何 GitHub 账号且无 gh 上下文 | App/gh 均不可用 | `GITHUB_NOT_BOUND` | 引导前往设置绑定 GitHub |
| App 安装缺少 Issues/PR/Checks/Actions 读取权限 | token 创建 422 / GitHub 403 权限类错误 | `GITHUB_SCOPE_INSUFFICIENT`，可附 `extensions.managementUrl`（匹配到的安装管理页；前端缺失时回退查询 `githubAccounts` 兜底） | 说明缺少权限 + 通过返回的链接或查询已绑定安装的 `managementUrl` 前往更新授权 |
| GitHub 限流 | 429 或 403 + rate limit 头 | `GITHUB_RATE_LIMITED`，可带 `retryAfterSeconds` | 「请求过于频繁，请稍后重试（约 N 秒）」；保留旧数据 |
| Issue/PR 不存在或编号不可见 | 404 / GraphQL not found | `GITHUB_ISSUE_NOT_FOUND` / `GITHUB_PR_NOT_FOUND` | 详情错误态 + 返回列表 |
| 本地 gh 不可用/控制器离线/工作目录不可用/仓库不匹配 | 控制器状态或 gh 结果分类 | `GITHUB_GH_UNAVAILABLE` / `GITHUB_REPO_NOT_AUTHORIZED` | 说明本地只读来源不可用原因与替代路径（`github:tracker` 调用失败则 `GITHUB_GH_UNAVAILABLE`；来源发现 `workingDirectoryGitHubRepo` 返回 `canBrowse=false` + code） |
| 会话无 PR 或与请求 PR 不一致 | 服务端解析与比较 | `PR_SESSION_MISMATCH` | 「目标会话与当前 PR 不匹配」/无关联 PR 提示 |
| 未选择任何反馈且无补充说明 | 输入归一后为空 | `GITHUB_FEEDBACK_EMPTY` | 提示至少选择一项或填写补充说明（界面按钮已禁用） |
| 所选反馈已失效/变化 | 最新详情复核失败 | `GITHUB_FEEDBACK_STALE` | 提示刷新并自动刷新详情，清空失效项勾选 |
| 会话已结束（`status === 'ended'`） | 显式拦截 | `session is ended` | 按钮禁用并展示只读原因；绕过提交时同一文案 |
| 会话只读（六场景）/工作区只读 | `assertSessionWritable` / `assertWorkspaceWritable` | `session is ended` / 写权限错误 | 按钮禁用并展示只读原因；绕过提交时展示同文案 |
| 控制器瞬时离线（未解绑） | 控制器 `status !== 'online'` | 非只读；`QUEUE` 入队成功保留 `PENDING`，派发失败/超时按既有队列错误口径；`STEER` 中断失败按 `steer_timeout` 保留队首 | 提示控制器离线、反馈已保留待恢复；不误标会话只读 |
| 队列已满 20 条 | `SessionQueueService` | `QUEUE_FULL` / `queue is full` | 提示清理待发队列，保留输入与勾选 |
| 纠偏中断超时 | 既有 steering timer | 保留 STEER 项队首 + `queue:error(steer_timeout)` | 既有纠偏超时提示，内容不丢失 |
| GitHub 暂不可用/超时/5xx | 超时/5xx 归一 | `GITHUB_UPSTREAM_ERROR` | 可读错误 + 重试；保留旧数据 |
| Issue 初始任务入队失败 | 队列异常 | `CreateSessionPayload{contextAccepted:false, code:GITHUB_ISSUE_CONTEXT_QUEUE_FAILED}` | 保留会话并提示重试/在会话中手动发送 |

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 决策点 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| PR Review Threads 数据源 | REST `pulls/{n}/comments` | GitHub GraphQL `reviewThreads` | **GraphQL**（gh 回退用 `gh api graphql`） | REST 不提供 `isResolved` / `diffHunk` / 线程聚合；GraphQL 一次返回线程、行号、已解决状态与评论，减少请求与映射不确定性 |
| GitHub API 访问 | 复用写权限 repo token | 只读权限档案独立缓存 | **只读档案（可复用未过期写 token）** | 最小权限；兼容仅授予读权限的 App 安装；独立缓存键避免覆盖既有 PR 写入 token 缓存 |
| 本地无 App 绑定 | 全部拒绝 | 控制器只读 `gh` 回退 | **按需只读回退（受上下文与仓库一致校验限制）** | 满足本地开发场景；严格限制为只读命令且仅访问工作目录/会话对应仓库，不扩大攻击面 |
| 缓存策略 | 不做缓存 | 30s/60s 作用域 Redis 缓存 + `refresh` | **短 TTL 来源隔离缓存** | 防 GitHub 限流与重复请求；App 键 `app:{tenantId}:{workspaceId}` 与 gh 键 `gh:{userId}:{controllerId}:{contextKey}` 严格隔离（防同工作区成员跨用户命中本地 gh 私有缓存）；授权先行、TTL 短保新鲜度、回传强制新鲜校验 |
| 工作目录仓库发现 | 前端解析仓库/URL | 新增 `workingDirectoryGitHubRepo` 服务端解析 | **服务端解析查询** | 工作目录默认定位与无 App 绑定仅本地 gh 场景必须有契约发现入口；服务端校验归属并按 binding/origin 归一，避免前端猜测与越权；不缓存授权结论 |
| 已结束会话守卫 | 仅依赖 `assertSessionWritable` | 显式拦截 `status === 'ended'` | **显式拦截** | 代码事实：`assertSessionWritable` 只判六类只读场景、不含 `ended`，队列服务亦不拦截；与 `GitChangesService.assertWritable` 同口径，防向已结束会话回传反馈 |
| Issue 列表数据源 | REST `/issues`（混返 PR，需过滤/补页） | GraphQL `repository.issues` | **GraphQL `repository.issues`** | 天然排除 PR、原生多标签 AND 与游标分页，避免 hasMore/条数失真；PR 列表用 REST `/pulls?state=all` 原生 all |
| gh 日志尾部协议 | 仅摘要不取日志 | 新增只读 `check_log` 动作 | **`github:tracker action=check_log`** | 与详情摘要/回传日志尾部分层一致；固定参数白名单、`checkRunId?/jobId?/runId?`、10s 超时与 8KB 尾部窗口，不可得降级摘要 |
| Issue 建会话初始任务传递 | 直接 `addMessage` | `SessionQueuedPrompt` 入队 | **`SessionQueuedPrompt`（QUEUE）** | 复用 #720 持久化队列、幂等键与派发门控；不绕过队列；新建会话就绪后一次性显式派发 |
| 初始任务派发时机 | 仅依赖 `promptCompleted` 边沿 | 就绪后一次性 `tryDispatch` | **就绪后一次性显式派发（不嵌套锁）** | 新会话首次 `acp:start` 落裸 `idling`（无 `promptCompleted`），不补触发会导致初始任务滞留；`tryDispatch` 内部已加 `runExclusive`，外层禁止重复加锁（`KeyedMutex` 非可重入）；仅在本次新建会话链路触发，不放宽既有裸 idling 不自动派发 PENDING 的全局纪律 |
| PR 反馈投递 | 新增专用消息/队列 | 复用 SessionQueuedPrompt（QUEUE/STEER） | **复用既有队列与纠偏** | 复用 FIFO/上限/持久化/SSE/超时兜底与既有 UI 队列栏；零新模型与状态机 |
| 反馈日志摘取 | 详情全量拉取日志 | 详情只取 output 摘要，回传时按需取日志尾部 | **详情摘要 + 回传按需日志尾部** | 避免列表/详情请求过多 Actions 日志与限流；回传时按选中项逐个取尾部并严格截断 |
| 反馈上下文裁剪 | 超限报错拒发 | 单条+总预算截断并保留标识 | **标识保底 + 摘录预算裁剪** | 满足 8KB/24KB 硬上限、保证每条目标均被提及、不因大日志丢失修复任务 |
| 目标 PR 校验 | 仅前端选择 | 服务端按会话关联 PR 强校验 | **服务端强校验（输入仓库+编号与会话 PR 一致）** | 防止向不匹配会话注入反馈或跨 PR 串扰；前端选择器仅做体验优化 |
| 前端 PR 页签 | 新增独立路由页面 | `PreviewPane` `kind:'pr'` 单例页签 | **单例页签** | 复用预览区分屏、SessionView 数据与既有 store 模式；与会话上下文同屏 |
| 权限校验复用 | 新写一套校验 | 复用 `assertSessionWritable` / `assertWorkspaceWritable` / 队列守卫 + 显式 `ended` 拦截 | **复用既有守卫并补 `ended` 显式拦截** | 只读六场景、工作区只读、队列上限与工作区上下文还原口径一致；`assertSessionWritable` 与队列服务均不含 `ended`，必须显式补足才能拦截已结束会话 |
| 数据库 | 新增持久化 PR/Issue 表 | 派生读模型 + Redis 短缓存 | **不落库** | GitHub 为事实源；需求为只读展示与短时缓存，避免同步/一致性与迁移成本 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 GitHub App 账号绑定与仓库授权快照（`GitHubAccount` / `GitHubInstallation`） | 未改动绑定/解绑与权限快照结构 |
| 依赖 | 既有 `github.ts` 仓库级 token 签发、授权快照校验、PR 创建/查询与 gh 回退 | 扩展只读档案与读取方法，不破坏既有写链路 |
| 依赖 | 既有 `SessionService.create` / `assertSessionWritable` / `assertWorkspaceWritable` / `provisionWorktree` | Issue 建会话与反馈回传复用 |
| 依赖 | 既有 `SessionQueuedPrompt` + `SessionQueueDispatcher` + `SessionQueueSteeringService` + `session:queue` SSE | 队列/纠偏事实源与 UI 队列栏 |
| 依赖 | GitHub REST v3 / GraphQL v4、Actions Job Logs、`gh` CLI（本地回退） | `GITHUB_API_BASE` 沿用既有配置；测试可覆写 |
| 依赖 | 既有 `MarkdownContent` 渲染器、`PreviewPane`/`preview` store、`GitChangesPanel`、Apollo Codegen | 前端复用与增量扩展 |
| 约束 | 仓库仅支持 `github.com`；`normalizeOriginToRepoFullName` 既有口径不变 | 非 GitHub host 不误投，走 gh 回退或拒绝 |
| 约束 | 仅追加式 GraphQL 契约；`CreateSessionPayload` 新增字段均可空 | 旧客户端不受影响；新前端依赖本版后端 |
| 约束 | 不新增数据库集合/字段/迁移，不修改 `SessionQueuedPrompt` / `SessionPullRequest` 字段集 | 降低上线风险与回滚成本 |
| 约束 | 环境变量不新增必需项（复用 `GITHUB_API_BASE`、Redis、既有加密/App 配置） | 无配置迁移；测试可通过现有配置注入 |
| 约束 | `SessionQueuedPrompt` 单会话 PENDING ≤20、`SessionReview` / `Session` 既有状态机不变 | 反馈与初始任务遵循既有队列上限与错误语义 |
| 约束 | 领域模型同步必须与方案同一分支、同一 PR | 见 `common-rules.md` Domain Model Sync |

### 6.3 非功能需求

**性能**

- Issue/PR 列表与详情请求受 Redis 短缓存保护（列表 30s / 详情 60s），`refresh` 强制穿透；同一请求内 PR 详情的评论/Threads/Checks 并行获取（例如 `Promise.allSettled` 但按整体成功口径收敛，避免串行增加延迟）。
- GitHub API / gh 命令单次超时 10s；`github:tracker` 结果等待超时约 12s；失败快速返回明确错误码，不无限挂起。
- 日志尾部获取限制读取字节与超时，避免将大日志完整载入内存或缓存；详情 `failureExcerpt` ≤2KB。
- 前端列表分页（默认 20 条）按需加载；PR 页签仅激活时查询/低频静默刷新，不首屏预拉所有仓库数据；视图切换保持已加载数据不闪烁。
- 缓存值仅存映射后的安全的读模型数据，不存 token/请求头/原始响应。

**安全与隐私**

- 所有 GitHub 访问经统一授权解析；App 通道按当前用户可见 `GitHubAccount` / `GitHubInstallation` 关联；gh 通道严格校验工作目录/会话归属、控制器在线与仓库 origin 一致；不提供任意路径/仓库参数绕过。**缓存按来源隔离**：App 缓存仅同工作区共享，gh 缓存绑定 `userId + controllerId + contextKey`，禁止跨用户命中或与 App 缓存互通。
- 未授权、跨工作区、仓库不存在、私有不可见统一文案与错误码（`GITHUB_REPO_NOT_AUTHORIZED`，不存在单独的 `*_NOT_FOUND` 仓库错误码），不泄露存在性；日志不记录其他仓库探针结果。
- 反馈回传显式拦截 `session.status === 'ended'`（`assertSessionWritable` 不含 `ended`），并复用只读六场景/工作区写权限/队列守卫；控制器瞬时离线不误判为只读。
- token 不落库、不进日志、不进错误文案、不进 `graphql` 响应；上游响应体不透出；日志错误对象走 `err` 字段并脱敏。
- `gh` 执行全部参数数组 + 白名单校验，禁止 shell；仓库/编号/标签/路径严格形态校验；输出上限防内存放大。
- 外部 Markdown / Diff / 日志在界面安全渲染：复用既有安全 Markdown 渲染器；代码块与日志用纯文本/等宽容器，禁止未净化 HTML 注入；外链安全目标。
- 只读角色/只读会话：前端禁用并解释，服务端强校验；所有写操作复用既有守卫。

**可观测性**

- 结构化日志（pino）贯穿：`component: 'github-tracker'`、`component: 'github-tracker-feedback'`、`component: 'github-issue-session'`；字段包括 `userId`、`workspaceId`、`repoFullName`、`number`、`source`、`cacheHit`、`durationMs`、`itemCount`、`checkCount`、`threadCount`、`promptBytes`、`truncated`、`deliveryMode`；错误进 `err` 字段；不记录 token、请求头、响应体、Issue/PR 正文与完整提示词。
- 成功/失败事件级别：生命周期结果 `info`；缓存命中/刷新等高频细节 `debug`；降级（Redis 失败、日志尾部不可用、gh 回退）`warn`；未预期错误 `error`。
- 关键指标（日志聚合可得）：缓存命中率、GitHub 错误码分布（限流/权限/不可用）、反馈回传耗时与 prompt 字节数、Issue 建会话成功/入队失败次数、`GITHUB_FEEDBACK_STALE` 次数。
- 不新增高频 span（无新 SSE 流）；单次 GraphQL 查询/回传可按既有 trace 上下文记录关键操作 span，遵循 observability 契约。

**兼容性与可访问性**

- GraphQL 仅追加；旧客户端与服务端既有查询/变更零回归；既有 `git:pr` 命令与 `github.graphql` 既有字段保持兼容。
- 前端生成类型须经 `graphql:check` 与 TypeScript strict 构建；组件遵循最小 12px 字号、语义色 Token、中文文案与键盘可操作。
- 无数据库迁移与配置变更；上线不要求特殊顺序（除前端新功能需新后端支持外）。

## 7. 模块与代码组织（设计级）

> 仅描述模块归属与职责边界，不展开文件级改动清单（由下游「实现方案」负责）。

```
contracts/
  github.graphql                  # Tracker 读模型类型、查询、错误码枚举
  agent-session.graphql           # CreateSessionPayload 增量、Issue 建会话、PR 反馈回传、会话 PR 详情

servers/agent-api/
  graphql/                        # schema 定义与 resolver 接线（薄层，透传/错误映射）
  services/
    github.ts                     # GitHub App 授权快照、只读 token 档案、REST/GraphQL 读取扩展
    github-tracker-service.ts     # 授权解析、双通道读取、缓存、映射、错误归一
    github-tracker-prompt.ts      # Issue 初始任务 / PR 反馈提示词装配与预算裁剪
    github-issue-session.ts       # Issue → Worktree 会话 → 入队 → 就绪派发
    pr-feedback-dispatch.ts       # PR 反馈校验、最新详情复核、日志尾部抓取、投递队列/纠偏
  models/                         # 不新增模型（复用既有集合）
  tests/                          # 对应单测（服务/工具/映射/错误）

servers/controller-api/
  services/                       # session-command 新增 github:tracker 转发与结果键；socket 结果回流

packages/agent-controller/
  src/                            # 只读 GitHubTrackerHandler（固定 gh 命令白名单 + execFile）

apps/agent-web/
  src/pages/                       # GitHubTrackerPage（Main Stage 路由 /github）
  src/components/github/           # Issues & PRs 主从面板、仓库解析/选择、PR 详情、反馈选择器、Issue 会话确认弹窗
  src/components/layout/           # HostsPanel 工作目录行/全局「Issues & PRs」入口
  src/components/settings/         # WorkingDirectorySection 工作目录「Issues & PRs」快捷入口
  src/components/session/          # GitChangesPanel PR 汇总、PreviewPane PR 页签/内容
  src/stores/preview.ts            # 新增 kind:'pr' 视图状态与 openPr
  src/lib/sidebar-prefs.ts         # `/github` 路由归属 hosts 领域高亮（不新增 Activity Rail 项）
  src/graphql/                     # 查询/Mutation、Codegen 生成类型、错误文案映射
```

## 8. 测试策略

> 仅给出分层策略与覆盖面，测试矩阵、具体用例与验收步骤由下游「实现方案」负责。

| 层级 | 工具/手段 | 覆盖范围 |
|---|---|---|
| L1 契约与静态防线 | GraphQL Codegen、`graphql:check`、TypeScript strict | 新增 schema 类型/查询/Mutation 可生成且前后端类型一致；旧查询无破坏 |
| L2 前端单元与浏览器组件测试 | Vitest `unit` + `browser`（真实 Chromium + Tailwind） | 面板筛选/分页/加载/空态/错误态；Markdown 安全渲染与长内容不溢出；Issue 创建弹窗校验与禁用态；PR 反馈勾选规则（仅失败 Check/未解决 Thread）、全选、补充说明草稿保持、QUEUE/STEER 按钮与只读禁用、移动端单列无横向溢出；preview store `openPr` 单例与关闭激活；PR 页签刷新不卸载输入 |
| L3 后端服务单测 | Vitest（服务 mock GitHub/Redis/Mongoose） | 授权解析（App 命中/未命中、跨工作区拒绝、不泄露存在性、gh 上下文与仓库一致校验）；只读 token 档案与权限不足映射；缓存键作用域、TTL、`refresh` 绕过与失败不覆盖；Issue/PR 映射（PR 过滤、merged/draft、Review Threads、Check 排序/摘录截断）；Error 归一；Issue 提示词生成与 UTF-8 截断；反馈复核（失效 `STALE`）、空选择、上限校验、日志尾部 8KB/总 24KB 预算与标识保底; `createSessionFromIssue` 预检查/入队失败 payload/就绪后派发; `dispatchPrFeedbackToSession` 权限/只读/PR 不匹配/队列满/STEER 委托 |
| L3 后端 API 集成测试 | `tests/api`（真实 Mongo/Redis + fake GitHub/controller/agent） | GraphQL 查询/Mutation 全链路；未授权/跨工作区隔离；授权不足/限流/gh 回退；Issue 建会话（Worktree 创建、队列 PENDING、就绪后派发、入队失败保留会话）；PR 反馈回传（QUEUE/STEER、队列上限、过期反馈拒绝、提示词内容与体积上限）；既有 `sessionPullRequest` / Git 交付回归 |
| controller/执行侧 | 控制器单测 + controller-api 集成 | `github:tracker` 命令转发与结果键；`gh` 白名单/超时/输出上限/禁止 shell；错误码分类；仓库不匹配拒绝 |
| L4 全栈 E2E（精简） | 既有 E2E 框架 | 至多 1~2 条黄金路径：授权仓库浏览 Issue → 一键建 Worktree 会话 → 生成 PR 后从 PR 页签勾选失败 Check/未解决 Review 评论 → 队列/纠偏回传成功；以及一条越权拒绝路径（若纳入 E2E 范围） |

测试数据要求：fake GitHub 响应须覆盖空列表、分页边界、`commentsTruncated`、非失败/失败 Check、未解决/已解决/outdated Thread、超长日志与多字节 UTF-8 截断；fake controller 引入可控延迟覆盖 gh 回退与超时；所有测试不得依赖真实 GitHub 网络。

## 9. 部署与兼容

- **无数据库迁移、无新增必需环境变量、无新增外部服务依赖**；复用现有 Redis、MongoDB、GitHub App 配置与 `GITHUB_API_BASE`。
- 契约与实现同分支交付；GraphQL 增量向后兼容，旧前端不受影响；新前端面板/PR 页签依赖新后端字段，遵循既有发布顺序（先后端后前端）。
- 既有 GitHub 账号绑定/解绑、PR 创建/查看、队列/纠偏、会话创建与工作流链路保持原行为；本方案不修改 `SessionQueuedPrompt` 与 `SessionPullRequest` 结构，回滚风险低。
- 领域模型文档与代码/契约在同一 PR 提交，评审时核对 `docs/knowledges/domain/**` 变更。

## 10. 验收标准（技术）

- [ ] `contracts/github.graphql` 与 `contracts/agent-session.graphql` 增量契约评审通过，前端 Codegen / `graphql:check` / TypeScript 构建通过。
- [ ] 仓库授权解析覆盖 App 与 gh 回退；未授权/跨工作区/仓库不一致全部拒绝且不泄露存在性；只读 token 档案权限不足映射 `GITHUB_SCOPE_INSUFFICIENT`。
- [ ] Redis 缓存作用域、TTL、`refresh` 强制刷新与故障降级符合 §4.2；回传绕过缓存复核最新反馈。
- [ ] `createSessionFromIssue` 仅创建独立 Worktree 会话、自动入队结构化 Issue 任务并在就绪后派发；入队失败保留会话并正确返回 payload 错误字段。
- [ ] `dispatchPrFeedbackToSession` 完成目标会话/PR 一致性校验、只读六场景与工作区写权限拦截、反馈失效拒绝、日志/Review 裁剪（单条 Check ≤8KB、单条 Thread ≤4KB、总 ≤24KB）并通过既有 QUEUE/STEER 链路投递。
- [ ] `sessionPullRequestDetails` 返回当前会话 PR 详情，无 PR 返回 null，错误码正确。
- [ ] 前端 Issues & PRs 面板、Issue 创建会话弹窗、GitChangesPanel PR 汇总、PreviewPane `kind: 'pr'` 页签与反馈选择/投递交互满足 PRD 验收标准与 UI/UX 规范。
- [ ] 领域模型文档（A0 / 50 / 术语表 / 上下文地图 / 索引）已同步更新并与实现事实一致。
- [ ] 分层测试覆盖 §8 且全部通过；无新增 `console`、日志与错误脱敏符合 observability 规范。

## 11. 相关文档

- 产品方案（PRD）：[[../../product/draft/20261224-in-app-github-issue-pr-panel.md]]
- 关联契约：`contracts/github.graphql`、`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`（`github:tracker` 只读命令族扩展说明）
- 领域模型：
  - [[../../knowledges/domain/A0-GitHub集成/00-上下文概览.md]]
  - [[../../knowledges/domain/A0-GitHub集成/01-聚合与实体.md]]
  - [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]
  - [[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
  - [[../../knowledges/domain/01-通用语言-术语表.md]]
  - [[../../knowledges/domain/02-上下文地图.md]]
- 既有方案参考：
  - [[20261209-feat-git-changes-delivery.md]]（#722 会话内 Git 变更总览与一键交付闭环）
  - [[20261207-feat-prompt-queue-steering.md]]（#720 会话待发队列与运行中纠偏）
- 关联 Issue：[#892](https://github.com/Deliay/z-agent-gear/issues/892)、[#515](https://github.com/Deliay/z-agent-gear/issues/515)、[#888](https://github.com/Deliay/z-agent-gear/issues/888)
- 开发规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
