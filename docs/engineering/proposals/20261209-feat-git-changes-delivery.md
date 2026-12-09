---
description: 会话内 Git 变更总览与一键交付闭环提案——三维度 Diff 派生读模型（未提交 / 对比 Base / 单轮 Checkpoint 区间）、GitHandler execFile 命令族（status/diff/stage/commit/push/prFallback）与防注入纪律、CommitSettings + commitWithBot 提交身份注入、模型网关 AI 生成 Commit Message、GitHub App PR 创建与 gh 回退、默认分支防强推与只读六场景守卫矩阵的技术设计（不含实施步骤）
type: Permanent
---

# 会话内 Git 变更总览与一键交付闭环 - 技术提案

**功能名称**: 会话内 Git 变更总览与一键交付闭环（Diff + Commit + Push + PR）
**关联 PRD**: `docs/product/draft/20261209-git-changes-delivery.md`
**关联 Issue**: Deliay/z-agent-gear#722（父方案 #718 Phase 1 / P0-3，参考调研 #616，联动 #515）
**技术提案版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-git-changes-delivery`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（新增「会话内 Git 变更总览与一键交付闭环」节、领域事件 `git:diff` / `git:stage` / `git:push` / `git:pr` 命令族、核心不变量与口径陷阱）+ `A0-GitHub集成/00-上下文概览.md`（新增「应用内 PR 创建与查看」节、对外契约补 `contracts/agent-session.graphql`）+ `30-控制器/00-上下文概览.md`（agent-controller Git 变更与交付命令族、execFile 纪律、对外契约覆盖）+ `01-通用语言-术语表.md`（Git 变更总览 / 一键交付闭环 / AI 生成提交说明）+ `02-上下文地图.md`（集成事件清单补 Git 交付命令族）；`00-领域模型库-索引.md` 无文档增删不改；`50-会话与交互/01-聚合与实体.md` 无字段级变更（本方案零新增持久化聚合，Git 变更总览为派生读模型）。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#722](https://github.com/Deliay/z-agent-gear/issues/722)（Phase 1 / P0-3，父方案 #718）要求：在现有分屏预览区新增「Git 变更」Tab，支持按 **未提交变更 / 对比 Base 分支 / 单轮 Checkpoint**（联动 P0-2）三种维度查看全量变更文件与 Diff，并提供 UI 内一键 **Stage / Unstage / Commit（AI 生成 Commit Message、复用 `CommitSettings` 与 `commitWithBot`）/ Push / 创建或查看 PR** 闭环。边界（#718 评审确认）：本 Issue 聚焦当前会话 Worktree 的 Diff / Commit / Push / 创建 PR；应用内 Issue 列表与 PR Review 评论浏览归属 #515。

现状缺口（按代码事实）：

| 层级 | 现状 |
|---|---|
| `packages/agent-controller` | `git-handler.ts` 仅 `check()` / `init()`，且经 `promisify(exec)` shell 字符串执行；`worktree-handler.ts` 有 `status`（`isClean` 粗粒度）与 `commit`（`git add -A` + message **shell 字符串插值，存在命令注入风险**，且 `socketio-client.ts` 将 `git:status`/`git:commit` 路由给它）；`checkpoint-handler.ts`（P0-2）有 `diff-tree`/`status --porcelain -z` 等 plumbing 与 `shellQuote` 纪律；**无 diff/stage/push/PR 能力** |
| Socket 协议 | 已有 `git:check` / `git:init` / `git:status` / `git:commit` / `git:worktree:*` / `git:checkpoint:*`；**无 `git:diff` / `git:stage` / `git:push` / `git:pr`** |
| `servers/agent-api` | `commit-settings-service.ts`（`CommitSettings` / `commitWithBot` / `resolveWorktreeCommitter`）与 `github.ts`（App JWT、`mintRepoToken`（含 `pull_requests: write`）、`getRepoDefaultBranch`）现成可复用；`workspace-default-branch.ts` 解析工作区默认 Base 分支；`session.ts` `assertSessionWritable` 只读六场景守卫现成；**无 Git 变更/交付编排服务** |
| `apps/agent-web` | `stores/preview.ts` 的 `PreviewTab = 'file' \| 'review'`；`session/DiffView.tsx`（`diff@9`）仅接受 `{oldText, newText}` 全文 diff、**不支持 unified diff `patch` 渲染**（需新增 `UnifiedDiffView`）；`PreviewPane` 差异页签「上游文本直渲、不发请求」；**无 Git 变更面板、`SessionHeader` 无预览页签入口** |
| 联动 | P0-2 `SessionCheckpoint`（`commitSha` / `treeSha` / `baseHeadSha`）是「单轮变更」维度的区间锚点事实源 |

### 1.2 目标

1. **三维度变更总览**：GraphQL Query `sessionGitStatus`（分支 / base / ahead-behind / staged-unstaged-untracked 文件清单）与 `sessionGitDiff`（`WORKING_TREE` / `VS_BASE` / `CHECKPOINT_RANGE` 三 scope；目录 stat 汇总 + 单文件 patch 按需拉取，单文件上限 512KB 截断标注 `truncated`）。
2. **一键交付闭环**：Mutation `stageSessionGitFiles` / `commitSessionChanges` / `pushSessionBranch` / `createSessionPullRequest`，提交身份经 `resolveWorktreeCommitter` 精确注入（`GIT_AUTHOR_*` / `GIT_COMMITTER_*` env + `Co-authored-by` trailer，committer 载荷复用 `SessionCommandPayload.committer` 既有形状），`generateSessionCommitMessage`（**仅可写会话**）经平台模型网关基于 Diff Stat + 截断 Diff 生成 Commit Message（模型选型回退链 + `BillingApiKey` 即用即销）。
3. **安全底线**：全部 Git/gh 命令 `execFile` 参数数组执行（**严禁 `shell: true` 拼接用户输入**）；路径参数校验不得越出 `worktreePath ?? cwd`；默认分支禁止 `--force`；写操作强制 `assertSessionWritable`（只读六场景逐字拦截）。
4. **PR 双通道**：优先 GitHub App Installation REST（`mintRepoToken`），无绑定仓库回退控制器本机 `gh pr create` / `gh pr view --json`；已有 PR 幂等返回（不重复创建）。

### 1.3 范围

**在范围内**：

- `contracts/agent-session.graphql`（GraphQL 增量）与 `contracts/agent-session-websocket.md`（`git:*` 命令族增量）的契约设计（本提案 §3）。
- `packages/agent-controller`：`GitHandler` 扩展（`status` / `diff` / `stage` / `unstage` / `commit` / `push` / `prFallback`，`execFile` 参数数组纪律）与 `socketio-client.ts` 事件接线。
- `servers/controller-api`：`git:diff` / `git:stage` / `git:push` / `git:pr` 命令转发与结果回流（沿用 `git:*:{requestId}` Redis 结果键模式）。
- `servers/agent-api`：Git 变更/交付编排服务（守卫矩阵、base 分支解析、提交身份注入、AI 生成提交说明、PR 创建/查看双通道）、GraphQL Query/Mutation。
- `apps/agent-web`：`SessionHeader`「Git 变更」入口（角标）、`GitChangesPanel`（维度切换 / 文件树 / Diff 展示 / 交付栏）、预览页签模型 `kind: 'git'` 增量。
- `docs/knowledges/domain` 领域模型同步（见头部「领域模型影响」）。

**不在范围内**：

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点）。
- 应用内 Issue 列表、PR Review 评论/内联评论的浏览与回复（#515 联动推进；本方案仅预留入口）。
- 强推（force push）、rebase / merge / cherry-pick / stash / 分支管理等 Git 操作面扩展。
- 跨会话 / 跨工作区的变更聚合；平台侧持久化 Diff 内容（Diff 为派生读模型，实时取自控制器工作区）。
- 对 `worktree-handler.ts` 的 `add` / `configureCoAuthor` / `list` / `remove`（worktree 生命周期）与 `checkpoint-handler.ts` 的重构（仅复用其纪律与 plumbing 口径）；`worktree-handler.status/commit` 随 `git:status`/`git:commit` 路由切换至 `GitHandler` 后自然退役（行为兼容口径见 §3.2，**一并消除存量 shell 注入面**，但不改会话删除清理链路的对外语义）。
- ACP 协议 / SDK 变更（本方案完全在平台侧 Git 命令族内闭环）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TD
    subgraph FE[apps/agent-web]
        SH[SessionHeader<br/>Git 变更入口 + 角标]
        GCP[GitChangesPanel<br/>维度切换 / 文件树 / 交付栏]
        UDV[UnifiedDiffView<br/>unified diff patch 渲染（新增）]
        DV[DiffView<br/>行样式复用（不动）]
        PS[preview store<br/>kind: git 页签]
    end

    subgraph API[servers/agent-api]
        GQL[GraphQL<br/>sessionGitStatus / sessionGitDiff / 交付 Mutations]
        GCS[GitChangesService<br/>守卫矩阵 + 三维度取数编排]
        CS[CommitSettingsService<br/>committer / commitWithBot 解析]
        GH[github.ts<br/>App JWT / mintRepoToken / PR REST]
        BR[workspace-default-branch<br/>Base 分支解析]
        LLM[模型网关 OpenAI 兼容入口<br/>AI 生成 Commit Message]
    end

    subgraph CAPI[servers/controller-api]
        SC[session-command<br/>git:* 命令转发 + 结果回流]
    end

    subgraph AC[packages/agent-controller]
        GH2[GitHandler<br/>execFile 参数数组命令族]
        PR[prFallback<br/>gh pr create / view]
        GIT[(会话 Worktree Git 仓库)]
    end

    SH -->|打开页签| PS --> GCP
    GCP -->|Query / Mutation| GQL --> GCS
    GCS -->|git:status / git:diff / git:stage / git:commit / git:push / git:pr| SC --> GH2 --> GIT
    GH2 -.->|无 App 绑定回退| PR --> GIT
    GCS --> CS
    GCS -->|GitHub App REST| GH
    GCS --> BR
    GCS -->|Diff Stat + 截断 Diff| LLM
    GCP --> DV
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript strict、Tailwind v4、Apollo Client | 新增 `UnifiedDiffView`（unified diff 解析渲染，复用 `DiffView`（`diff@9`）行样式）、preview 页签模型、`ConfirmDialog` / sonner 既有范式 |
| 后端 | Node.js 24 + Express v5 + GraphQL-Yoga + Mongoose | 服务薄层化，业务逻辑进 service |
| 执行侧 | `packages/agent-controller`（Node.js CLI） | `execFile` 参数数组执行 `git` / `gh` 子进程 |
| 数据库 | MongoDB（无新增集合） | 复用 `user_commit_settings` / `sessioncheckpoints` 等既有聚合 |
| 缓存 | Redis（RPC 结果键） | 沿用 `git:*:{requestId}` EX 60 轮询模式 |
| 其他 | GitHub REST v3（App Installation Token）、`gh` CLI（回退）、平台模型网关（OpenAI 兼容） | PR 创建/查看双通道；AI 生成提交说明 |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph 执行侧
        A[GitHandler<br/>status/diff/stage/unstage/commit/push] --> B[prFallback<br/>gh 回退]
    end
    subgraph 平台侧
        C[GitChangesService<br/>编排 + 守卫] --> D[CommitSettingsService<br/>身份解析]
        C --> E[github.ts<br/>PR REST]
        C --> F[workspace-default-branch<br/>Base 解析]
    end
    subgraph 前端
        G[GitChangesPanel] --> H[UnifiedDiffView 新增<br/>DiffView 行样式复用]
        G --> I[preview store 增量]
    end
    G --> C --> A
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `agent-controller` GitHandler | Git/gh 命令执行与结果归一化（**统一切管 `git:status`/`git:commit` 路由**） | `execFile` 参数数组（严禁 `shell: true`）；`-z` porcelain/numstat 解析；diff 512KB 截断 + untracked 预探测；默认分支防强推；路径 `--` 分隔；committer env + trailer 单一来源 |
| `controller-api` session-command / socketio / worktree-service | `git:*` 命令转发、结果回执注册与回流 | 沿用 `session:command` → socket 定向 emit → Redis 结果键（EX 60）模式，新增 4 个命令分支 + `git:status`/`git:commit` 载荷透传（`socketio.ts` 结果监听注册、`worktree-service.ts` 下发路径同步） |
| `agent-api` GitChangesService | 三维度取数编排、交付闭环编排、守卫矩阵 | `assertSessionWritable` 只读六场景；`worktreePath ?? cwd` 路径边界；committer 解析；base 分支解析；错误码归一 |
| `agent-api` github.ts | GitHub App PR 创建/查看 | `mintRepoToken`（repo 级、`pull_requests: write`）→ `POST /repos/{o}/{r}/pulls`；已有 PR 幂等查询 |
| `agent-api` 模型调用面 | AI 生成 Commit Message | 平台模型网关 OpenAI 兼容入口 + 会话级网关代理 Token（`BillingApiKey` scope=session，#685 签发/吊销口径） |
| `agent-web` GitChangesPanel | 三维度 UI + 交付栏 | 维度切换器 / 分组文件树（MM 双分组按 `staged` 分别看差异）/ 勾选暂存 / `UnifiedDiffView` 懒加载 / 交付栏与 PR 弹窗 |
| `agent-web` preview store | 页签模型 | `PreviewTab` 增 `kind: 'git'` 单例页签（open/activate/close 复用既有 reducer 范式） |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/agent-session.graphql` 增量口径）

命名沿用契约既有风格：类型 `Session*` 前缀 PascalCase；文件变更/动作枚举 lowercase（对齐 `CheckpointFileChangeType`）；错误码 SCREAMING（对齐 `AcpProvidersSyncResult.error.code`）。

#### 3.1.1 新增枚举与类型

```graphql
# 变更查看维度（三维度总览）
enum GitDiffScope {
  WORKING_TREE
  VS_BASE
  CHECKPOINT_RANGE
}

# 文件变更类型（口径对齐 CheckpointFileChangeType，扩展 renamed/untracked）
enum GitFileChangeType {
  modified
  added
  deleted
  renamed
  untracked
}

# Git 交付闭环错误码（payload.code，SCREAMING 口径）
enum GitErrorCode {
  GIT_NOT_A_REPO
  PATH_OUT_OF_BOUNDS
  CHECKPOINT_NOT_FOUND
  BASE_REF_NOT_FOUND
  DIFF_UNAVAILABLE
  NOTHING_TO_COMMIT
  NOTHING_TO_PUSH
  PUSH_REJECTED_NON_FAST_FORWARD
  PUSH_DEFAULT_BRANCH_BLOCKED
  PR_HEAD_EQUALS_BASE
  PR_DETACHED_HEAD
  PR_HEAD_NOT_PUSHED
  GITHUB_NOT_BOUND
  GH_UNAVAILABLE
  MODEL_UNAVAILABLE
  INSUFFICIENT_BALANCE
  CONTROLLER_UNAVAILABLE
  VALIDATION_ERROR
  UNKNOWN
}

# 变更文件条目（清单粒度；additions/deletions 为 stat 口径，二进制为 null）
type GitFileEntry {
  path: String!
  oldPath: String          # renamed 时的原路径，其余为 null
  changeType: GitFileChangeType!
  binary: Boolean!
  additions: Int           # numstat 口径；二进制为 null
  deletions: Int
}

# 会话 Worktree 级 Git 状态（派生读模型，实时取自控制器，不落库）
type SessionGitStatus {
  isGitRepo: Boolean!
  currentBranch: String
  baseBranch: String       # 工作区默认分支解析口径；解析失败为 null
  ahead: Int!
  behind: Int!
  staged: [GitFileEntry!]!
  unstaged: [GitFileEntry!]!
  untracked: [GitFileEntry!]!
  totalCount: Int!         # 变更文件数（去重；入口角标口径）
}

# 单文件 Diff 汇总条目（目录 stat 汇总）
type GitDiffFileSummary {
  path: String!
  oldPath: String
  changeType: GitFileChangeType!
  binary: Boolean!
  additions: Int
  deletions: Int
}

# 三维度 Diff 取数结果：files 为目录汇总（stat），patch 仅 filePath 给定时返回
type SessionGitDiff {
  scope: GitDiffScope!
  baseBranch: String       # VS_BASE 时的基准分支
  fromRef: String          # CHECKPOINT_RANGE 时的起点快照 commitSha
  toRef: String            # 终点快照 commitSha；toCheckpointId 缺省时为 null（= 当前工作区）
  filePath: String
  patch: String            # 单文件 unified diff；filePath 给定时返回
  truncated: Boolean!      # patch 超 512KB 截断标注
  sizeBytes: Int!          # 截断前 patch 原始字节数
  files: [GitDiffFileSummary!]!
  generatedAt: String!
}

# AI 生成的 Commit Message
type GeneratedCommitMessage {
  message: String!
  model: String            # 生成所用模型标识（可观测口径）
  truncatedInput: Boolean! # 输入 Diff 是否被截断
}

# PR 事实（双通道归一）
type SessionPullRequest {
  number: Int!
  url: String!
  title: String!
  state: String!           # open | closed | merged
  draft: Boolean!
  baseBranch: String!
  headBranch: String!
  source: String!          # github_app | gh_cli（可观测口径）
}

type StageGitFilesPayload {
  success: Boolean!
  status: SessionGitStatus # 成功时返回操作后最新状态（刷新原子化）
  code: GitErrorCode
  error: String
}

type CommitChangesPayload {
  success: Boolean!
  commitSha: String       # 映射自 WS 回执 commitHash（沿用存量字段名）
  status: SessionGitStatus
  code: GitErrorCode
  error: String
}

type PushBranchPayload {
  success: Boolean!
  branch: String          # 前置失败（如 GIT_NOT_A_REPO / PR_DETACHED_HEAD / CONTROLLER_UNAVAILABLE）时为 null，不造兜底值
  remote: String
  ahead: Int
  behind: Int
  code: GitErrorCode
  error: String
}

type CreatePrPayload {
  success: Boolean!
  created: Boolean!        # false = 分支已有 PR，复用返回（幂等）
  pullRequest: SessionPullRequest
  code: GitErrorCode
  error: String
}
```

#### 3.1.2 新增 Query / Mutation

```graphql
type Query {
  # 会话 Worktree 级 Git 状态（入口角标 + 面板清单 + ahead/behind 徽标）
  sessionGitStatus(sessionId: ID!): SessionGitStatus!

  # 三维度 Diff：目录汇总恒返回；filePath 给定时附单文件 patch（512KB 截断）
  # CHECKPOINT_RANGE 由 fromCheckpointId / toCheckpointId 解析为快照 commitSha 区间
  # staged 仅 WORKING_TREE + filePath 生效：true=仅暂存改动（--cached）/ false=仅未暂存改动 / 缺省=HEAD 合并视图
  sessionGitDiff(
    sessionId: ID!
    scope: GitDiffScope!
    filePath: String
    staged: Boolean
    baseBranch: String
    fromCheckpointId: ID
    toCheckpointId: ID
  ): SessionGitDiff!

  # 当前分支既有 PR：open 优先，无 open 时取最近一次 closed/merged（state 如实返回）；null = 无 PR
  # 「查看 PR #xxx」入口与创建前幂等检查共用（幂等判定只认 open PR）
  sessionPullRequest(sessionId: ID!): SessionPullRequest
}

type Mutation {
  # AI 生成 Commit Message（服务端经平台模型网关，基于 Diff Stat + 截断 Diff）
  # 仅可写会话可调用（assertSessionWritable；已结束会话禁用防计费滥用与 Key 泄漏）
  generateSessionCommitMessage(sessionId: ID!, scope: GitDiffScope = WORKING_TREE): GeneratedCommitMessage!

  # 暂存 / 取消暂存（paths 相对工作区根；staged=false 为取消暂存）
  stageSessionGitFiles(sessionId: ID!, paths: [String!]!, staged: Boolean!): StageGitFilesPayload!

  # 提交：stageAll=true 全量（git add -A 口径），false 仅提交已暂存内容
  # 提交身份按用户 CommitSettings 注入（含 commitWithBot 的 Co-authored-by）
  commitSessionChanges(sessionId: ID!, message: String!, stageAll: Boolean = true): CommitChangesPayload!

  # 推送当前分支（无 force 面；默认分支硬禁强推；无 upstream 自动 --set-upstream）
  pushSessionBranch(sessionId: ID!): PushBranchPayload!

  # 创建 PR（幂等：分支已有 PR 时 created=false 并返回既有 PR）
  createSessionPullRequest(
    sessionId: ID!
    title: String!
    body: String
    baseBranch: String
    draft: Boolean = false
  ): CreatePrPayload!
}
```

> Issue 给定的 Mutation 签名保持逐字；`StageGitFilesPayload` 为 `stageSessionGitFiles` 返回最新 `SessionGitStatus` 的显式化（比裸返回 `SessionGitStatus` 多错误码通道）；`sessionPullRequest` Query 为「查看 PR / 创建幂等检查」新增（Issue UI 要求的派生需要）；`sessionGitDiff` 的 `staged` 可选参数为 MM 文件分侧查看新增（评审收敛项）。

### 3.2 WS 命令契约（`contracts/agent-session-websocket.md` §3 增量口径）

沿用「`session:command` → controller-api 定向 emit → 控制器回 `<op>:result` → Redis 结果键 `{op}:{requestId}`（EX 60）」既有 RPC 模式：

| 事件（Server → Controller） | 回执 | 载荷增量 |
|---|---|---|
| `git:status`（增强，additive） | `git:status:result` | 请求 `{requestId, path, baseBranch?}`；回执在既有 `isClean` 之上**新增** `currentBranch / baseBranch / ahead / behind / gitTopLevel / originUrl / staged[] / unstaged[] / untracked[]`（条目 `{path, oldPath?, changeType, binary, additions?, deletions?}`）。存量消费方（会话删除清理）只读 `isClean`，语义零变化 |
| `git:diff`（新增） | `git:diff:result` | 请求 `{requestId, path, scope, filePath?, staged?, baseBranch?, fromRef?, toRef?}`；回执 `{files[], filePath?, patch?, truncated, sizeBytes, error?, code?}`。无 `filePath` 仅 stat 汇总；有 `filePath` 附单文件 patch（>512KB 截断 + `truncated`） |
| `git:stage`（新增） | `git:stage:result` | 请求 `{requestId, path, paths[], staged}`；回执 `{success, error?, code?}` |
| `git:commit`（扩展，additive） | `git:commit:result` | 请求在既有 `{requestId, path, message}` 之上**新增可选** `stageAll?`（缺省 `true` = 存量「全量暂存后提交」行为）、`committer?: {name, email, coAuthorName?, coAuthorEmail?}`（**复用 `SessionCommandPayload.committer` 既有白名单形状**，见 §3.2 要点「身份注入」）；回执沿用存量 `commitHash?` 字段名（GraphQL 层映射为 `CommitChangesPayload.commitSha`，与 `SessionCheckpoint.commitSha` 命名对齐） |
| `git:push`（新增） | `git:push:result` | 请求 `{requestId, path, remote?, branch?, setUpstream?}`；回执 `{success, branch?, remote?, ahead?, behind?, code?, error?}`（前置失败态字段可空，见 `PushBranchPayload`） |
| `git:pr`（新增，gh 回退专用） | `git:pr:result` | 请求 `{requestId, path, action: create\|view, title?, body?, baseBranch?, draft?}`；回执 `{success, number?, url?, existed, code?, error?}` |

> **存量路由迁移（Issue #722 一并消除注入面）**：`socketio-client.ts` 当前把 `git:status` / `git:commit` 路由给 `worktreeHandler.status/commit`（`worktree-handler.ts` 的 `commit` 为 shell 字符串插值，存在命令注入风险）。本方案将这两个事件**统一切换为新 `GitHandler`（`execFile` 参数数组）承接**：回执保留 `isClean`（status）与 `commitHash`（commit）、`stageAll` 缺省 `true`（`git add -A` + commit）等存量语义，会话删除清理链路（`chore: workspace cleanup code stash`）行为兼容；`worktree-handler.ts` 仅保留 `add` / `configureCoAuthor` / `list` / `remove`（worktree 生命周期）与其 `status`/`commit` 方法自然退役，**存量 shell 注入面随路由迁移一并关闭**。

要点：

- **执行纪律**：全部命令经 `execFile('git' | 'gh', argv[])` 参数数组执行（cwd 固定为校验后的工作区根），**严禁 `shell: true` / 字符串拼接用户输入**；路径类参数以 `--` 分隔符传递，`baseBranch` 等修订名参数经引用名校验（`git check-ref-format` 口径或等价白名单）后作为独立 argv 传入。
- **路径边界**：`paths[]` / `filePath` 逐路径校验——拒绝绝对路径与 `..` 段，`realpath` 后必须位于 `worktreePath ?? cwd` 之内，越界即 `PATH_OUT_OF_BOUNDS`（复用 P0-2 还原链路的边界纪律）。
- **身份注入（committer 形状与 trailer 单一来源）**：`committer` 统一为 `SessionCommandPayload.committer` 既有白名单形状 `{name, email, coAuthorName?, coAuthorEmail?}`（与 `git:worktree:add` 一致，**不引入 `coAuthorTrailer` 异形字段**）；解析自 `CommitSettings`（agent-api 侧 `resolveWorktreeCommitter`，custom+校验通过 → 成员身份，`commitWithBot` → bot 共同作者，失败降级仅成员；UNSET → 载荷不带 `committer`）。控制器仅执行——`GIT_AUTHOR_NAME/EMAIL` 与 `GIT_COMMITTER_NAME/EMAIL` 经子进程 env 注入，`Co-authored-by: name <email>` trailer 由 `GitHandler` 按 `coAuthorName/coAuthorEmail` 格式化并 `grep -qF` 同口径去重追加；**并以 `git -c zag.coAuthorName=… -c zag.coAuthorEmail=…` 显式覆盖 worktree `prepare-commit-msg` hook 读取的 config 值**（与本次载荷一致、载荷缺省即置空），保证 trailer 注入单一来源——用户将 CommitSettings 切回 UNSET 时不会因 worktree 残留 `zag.coAuthorName` 误加 trailer。
- **diff 口径**（全部经 `execFile` argv，无任何 shell 替换）：
  - `WORKING_TREE` = `git diff HEAD -- …`（含暂存+未暂存）+ untracked 按「相对 /dev/null 的新增文件」并入；**空仓库（unborn branch，无 HEAD）退化为对比空树** `4b825dc642cb6eb9a060e54bf8d69288fbee4904`（`git diff <empty-tree>` 口径）+ 暂存区 + untracked，不报 `unknown revision`。
  - **MM 文件（同时有暂存与未暂存改动）**：清单在 staged / unstaged 两组各出一条；单文件 patch 由 `sessionGitDiff` 可选参数 `staged` 区分——`staged: true` = `git diff --cached -- <file>`（仅暂存改动）、`staged: false` = `git diff -- <file>`（仅未暂存改动）、缺省 = `git diff HEAD -- <file>`（合并视图，兼容口径）。
  - `VS_BASE` = **两步 `execFile`**：`git merge-base <baseRef> HEAD` 得 `<mb>` 后 `git diff <mb> HEAD -- …`（不使用 `$(…)` 替换，也不叠加三点语法）；`<baseRef>` 解析回退顺序：本地 `<baseBranch>` → `refs/remotes/origin/<baseBranch>`（本地无同名分支但远端有）→ 均无则 `BASE_REF_NOT_FOUND`。
  - `CHECKPOINT_RANGE` = `git diff <fromSha> <toSha> -- …`，`toCheckpointId` 缺省时以临时索引建当前磁盘树（复用 `checkpoint-handler` 机制）得终点树。
  - **untracked 前置探测**：对 untracked 文件先 `stat` 取大小 + 二进制探测（NUL 字节嗅探/已知扩展名），超限或二进制**不生成 patch**，直接返回 `truncated: true` / `binary: true` 与增删计数，避免超大文件整体读入内存。
  - stat 汇总用 `--numstat -z`（binary 行 `-\t-` 归一 `binary: true, additions/deletions: null`），patch 用 `--` + 单文件路径按需生成。
- **push 纪律**：接口无 `force` 参数；`GitHandler.push` 对默认分支（`main` / `master` / 工作区默认分支，payload `baseBranch` 提示值参与判定）**硬禁 `--force`**（防御纵深，即便未来扩展参数）；非快进拒绝归一 `PUSH_REJECTED_NON_FAST_FORWARD`。
- **prFallback 纪律**：`gh` 经既有 wrapper 口径（项目级 token 注入失败降级原生 `gh`，退出码语义恒为 `gh`）；token 仅进单次子进程 env，不进 argv、不落盘、不进日志。

### 3.3 Redis 事件契约（agent-api 进程间）

无新增 pub/sub 信道。RPC 结果键沿用既有模式：`git:status:{requestId}`（既有键扩展字段）、`git:diff:{requestId}`、`git:stage:{requestId}`、`git:commit:{requestId}`（既有）、`git:push:{requestId}`、`git:pr:{requestId}`，统一 `EX 60`；`session:command` 载荷 `type` 值即 §3.2 事件名。

### 3.4 SSE 事件契约

**本方案不新增 SSE 通道**（决策 D7）：变更状态是用户操作驱动的低频读模型，面板刷新走「Mutation 返回最新 `SessionGitStatus` + 手动刷新 + 低频轮询（入口角标）」，不引入实时推送复杂度；后续若有高频协同需求再评估 `git:changed` 信道。

### 3.5 错误码

| code | 触发 | 用户侧口径 |
|---|---|---|
| `GIT_NOT_A_REPO` | 工作目录非 Git 仓库 | 「当前会话不在 Git 仓库中」（入口隐藏/空态） |
| `PATH_OUT_OF_BOUNDS` | 路径越出 `worktreePath ?? cwd` | 「文件路径不在当前会话工作区内」 |
| `CHECKPOINT_NOT_FOUND` | `fromCheckpointId`/`toCheckpointId` 不存在或非本会话 | 「所选轮次快照不可用」 |
| `BASE_REF_NOT_FOUND` | VS_BASE 的 `baseBranch` 本地与 `origin/<baseBranch>` 均无法解析 | 「基准分支不存在，无法对比」 |
| `DIFF_UNAVAILABLE` | diff 计算失败 / 超时 | 「差异获取失败，请稍后重试」 |
| `NOTHING_TO_COMMIT` | 无可提交内容（空提交防御） | 「没有可提交的变更」 |
| `NOTHING_TO_PUSH` | 分支无新提交 | 「没有可推送的新提交」 |
| `PUSH_REJECTED_NON_FAST_FORWARD` | 远端领先（非快进） | 「远端有新提交，请先拉取整合后重试」 |
| `PUSH_DEFAULT_BRANCH_BLOCKED` | 对默认分支的强推防御触发 | 「默认分支禁止强推」 |
| `PR_HEAD_EQUALS_BASE` | 当前分支 == `baseBranch` | 「当前分支与目标分支相同，无法创建 PR」 |
| `PR_DETACHED_HEAD` | detached HEAD 状态发起创建 PR | 「当前处于分离头状态，请先切换到分支」 |
| `PR_HEAD_NOT_PUSHED` | 当前分支无 upstream / 远端无该分支（REST 会 422 head invalid） | 「当前分支尚未推送到远端，请先推送后再创建 PR」 |
| `GITHUB_NOT_BOUND` | 无 GitHub App 绑定且 `gh` 回退不可用 | 「未绑定 GitHub，无法创建 PR」+ 替代指引 |
| `GH_UNAVAILABLE` | 控制器无 `gh` / `gh` 执行失败 | 「当前环境不支持创建/查看 PR」 |
| `MODEL_UNAVAILABLE` | AI 生成调用失败/超时/无可用模型 | 「AI 生成失败，请手写提交说明」 |
| `INSUFFICIENT_BALANCE` | 模型网关 402 / `InsufficientBalanceError` | 「模型余额不足，无法生成提交说明」 |
| `CONTROLLER_UNAVAILABLE` | 控制器离线 / RPC 超时（30×1s 轮询尽） | 「执行环境离线或超时，请稍后重试」 |
| `VALIDATION_ERROR` | 入参校验失败（空 message、非法路径形态、超长 title/body） | 逐字校验文案（对齐既有校验风格） |
| `UNKNOWN` | 兜底 | 通用失败文案 |

只读六场景拦截沿用现有逐字文案 `session is ended`（`assertSessionWritable` 抛错通道，不进 `GitErrorCode`）。

### 3.6 鉴权与多租户边界

- **归属**：所有 Query/Mutation 经会话归属校验（`actorFilter`），无 userId/tenantId 字段下沉（口径同 `acpmessages` / `sessioncheckpoints`）。
- **写守卫**：`stageSessionGitFiles` / `commitSessionChanges` / `pushSessionBranch` / `createSessionPullRequest` **与 `generateSessionCommitMessage`** 强制 `assertSessionWritable`（只读六场景：WORKSPACE_MISSING / CONTROLLER_MISSING / CLOUD_HOST_DESTROYED / WORKGROUP_MEMBER_DESTROYED / WORKGROUP_MEMBER_FAILED / WORKGROUP_ARCHIVED，逐字 `session is ended`）——AI 生成是交付链路的一环，只读/已结束会话放行既无业务闭环价值又产生计费滥用与 `BillingApiKey` 泄漏风险（详见 §5.5）；纯读接口（`sessionGitStatus` / `sessionGitDiff` / `sessionPullRequest`）保留只读会话可查（PRD 口径：查看能力保留）。
- **共享仓库**：沿用 P0-2 守卫口径——非 Worktree 会话按 Git top-level 根判定共享冲突（同根活跃他会话存在时写操作拒绝），Worktree 会话天然隔离。`gitTopLevel` **不在 `Session` 模型落库**：由控制器侧探测获得（`git:status` 回执附带 `gitTopLevel`，缺失时经 `git:check` 补测），服务层复用 P0-2 `resolveGitRoot` 口径 + 进程内 memo（TTL 3600s），避免逐请求重复探测。
- **路径边界**：`paths[]` / `filePath` 校验不越出 `worktreePath ?? cwd`（realpath 逐路径校验，见 §3.2）。
- **多租户**：`GitHubAccount` 可见集 = 本工作区 ∪ 本租户全局工作区（A0 口径不变）；PR 创建前对绑定仓库做授权快照校验（`GitHubInstallation.repos`）；`UserCommitSetting` 唯一键 userId（无作用域插件），跨工作区同口径复用。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

**零新增持久化集合、零字段变更**——Git 变更总览与 Diff 是派生读模型，实时取自控制器工作区。复用既有聚合：

| 聚合 | 复用点 |
|---|---|
| `user_commit_settings`（UserCommitSetting） | 提交身份解析：`committerType` / `customName` / `customEmail` / `commitWithBot` → `resolveWorktreeCommitter(userId)`（custom+校验通过 → 成员身份；`commitWithBot` 追加 bot 共同作者，失败降级仅成员） |
| `sessioncheckpoints`（SessionCheckpoint） | `CHECKPOINT_RANGE` 维度区间锚点：`commitSha` / `treeSha` / `baseHeadSha` / `turnSeq`（单轮变更 = 该轮快照 → 下一轮快照（无下一轮 = 当前工作区）） |
| `ControllerWorkspace.defaultBranch` | `baseBranch` 解析（存储值 → GitHub API `default_branch` → 候选探测，`workspace-default-branch.ts` 口径） |
| `CloudHostGithubBinding` / `GitHubInstallation` | PR 创建仓库定位（`findBoundRepoFullName` / origin 归一）与授权校验 |
| `BillingApiKey`（scope=session） | AI 生成提交说明经模型网关的会话级代理 Token——**按次临时铸造 + `finally` `revokeApiKeyById` 即用即销**（agent-api 不持久化 secret，防 24h Key 堆积泄漏） |

### 4.2 缓存与内存状态（Redis / 进程内）

| 项 | 策略 |
|---|---|
| RPC 结果键 `git:*:{requestId}` | 沿用 `EX 60`，等待器 30×1s 轮询（`checkpoint-service.ts` `waitForResult` 同口径） |
| PR 事实 | 不落库、不缓存；查询即取（GitHub API / `gh pr view`），前端查询时机收敛到「打开面板 / 交付栏 / 创建后」 |
| Diff 内容 | 不缓存（派生读模型，操作后即变）；单文件 512KB 截断上限防传输放大 |
| GitHub repo token | 沿用进程内缓存 + 5 分钟硬余量（A0 不变量 8） |
| AI 生成 | 无缓存（同一 Diff 两次生成允许不同）；输入 Diff 组装预算上限（stat 全量 + patch 截断至预算内）；会话级网关 Token 按次铸造、调用后即用即销（见 §5.5） |

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 三维度取数口径

```mermaid
flowchart TD
    A[sessionGitDiff scope] --> B{scope}
    B -->|WORKING_TREE| C["git diff HEAD（暂存+未暂存）<br/>+ untracked 按新增文件并入"]
    B -->|VS_BASE| D["两步 execFile：merge-base → diff<br/>（分支已提交累计；baseRef 回退 origin/）"]
    B -->|CHECKPOINT_RANGE| E{toCheckpointId?}
    E -->|给定| F["git diff fromSha toSha<br/>（两快照树区间）"]
    E -->|缺省| G["临时索引建当前磁盘树 →<br/>git diff fromSha toTree"]
```

- **维度正交**：WORKING_TREE=未提交变更（含 untracked）、VS_BASE=分支已提交累计、CHECKPOINT_RANGE=快照区间——三者不重叠，切换维度即切换 ref 对。
- **单轮变更**：该轮快照（锚定 `AcpMessage.checkpointId` / `turnMessageId`）→ 下一轮快照；无下一轮则 → 当前工作区（含未提交）。`fromCheckpointId`/`toCheckpointId` 由服务端解析为快照 `commitSha` 作 `fromRef`/`toRef` 下发（控制器不感知 checkpoint 语义）。
- **清单与 patch 分离**：目录汇总（`--numstat -z`）恒返回（文件数角标 / 文件树数据源）；单文件 patch 按选中懒加载，>512KB 截断 + `truncated: true`（保留头部与增删统计），二进制 `binary: true` 无 patch。

### 5.2 提交身份注入（CommitSettings 复用）

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as 前端
    participant API as agent-api
    participant C as controller-api
    participant AC as agent-controller
    U->>FE: 提交（提交说明 + stageAll）
    FE->>API: commitSessionChanges
    API->>API: assertSessionWritable（只读六场景）
    API->>API: resolveWorktreeCommitter(userId)<br/>（custom 校验 / commitWithBot → bot co-author）
    API->>C: session:command git:commit<br/>{message, stageAll, committer{name,email,coAuthorName,coAuthorEmail}}
    C->>AC: git:commit
    AC->>AC: env GIT_AUTHOR_*/GIT_COMMITTER_*<br/>+ Co-authored-by trailer（grep -qF 去重）<br/>+ git -c zag.coAuthor* 覆盖 hook config
    AC->>AC: execFile git add（stageAll）/ git commit
    AC-->>C: git:commit:result {commitHash}
    C-->>API: Redis git:commit:{requestId}
    API-->>FE: CommitChangesPayload（commitSha ← commitHash 映射）+ 最新 SessionGitStatus
```

- 与 Worktree 创建链路的 `git:worktree:add` committer / `git:worktree:coauthor` 同源（`resolveWorktreeCommitter` 单一解析口径）；`commitWithBot` 语义 = 追加平台 bot `Co-authored-by` trailer，解析失败降级仅成员（A0 提交身份口径逐字一致）。
- `stageAll: true` = 提交前全量暂存（存量 `git add -A` 行为）；`stageAll: false` = 仅提交当前已暂存内容（分批提交口径）。
- 空提交防御：`NOTHING_TO_COMMIT`（含「`stageAll: false` 且暂存区为空」场景）。

### 5.3 一键交付闭环时序（Diff → Commit → Push → PR）

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as GitChangesPanel
    participant API as agent-api
    participant GH as GitHub
    participant AC as agent-controller
    U->>FE: 切换维度 / 选中文件
    FE->>API: sessionGitStatus / sessionGitDiff（懒加载）
    API->>AC: git:status / git:diff（RPC）
    AC-->>API: 清单 / patch（512KB 截断）
    API-->>FE: 渲染（UnifiedDiffView，DiffView 行样式复用）
    U->>FE: AI 生成 → 编辑 → 提交
    FE->>API: generateSessionCommitMessage → commitSessionChanges
    U->>FE: 推送
    FE->>API: pushSessionBranch
    API->>AC: git:push（无 force 面）
    AC-->>API: {ahead, behind}
    U->>FE: 创建 PR
    FE->>API: createSessionPullRequest
    alt 有 GitHub App 绑定
        API->>GH: POST /repos/{o}/{r}/pulls（repo 级 token）
        GH-->>API: PR 事实
    else 无绑定（本地控制器）
        API->>AC: git:pr action=create（gh 回退）
        AC-->>API: {number, url}
    end
    API-->>FE: CreatePrPayload（created / 复用既有 PR）
```

### 5.4 PR 创建/查看双通道与幂等

- **仓库解析（三来源，双通道判定）**：
  1. **git origin 归一**（本地控制器与云电脑通用）：`git:status` 回执 `originUrl`（`git remote get-url origin`，失败 null）→ 独立 helper `normalizeOriginToRepoFullName`（`github.com/owner/repo(.git)` 归一）→ 命中 `GitHubInstallation` 授权快照 → **GitHub App REST**（本地控制器绑定了 App 也可走 App 通道，不依赖控制器在线）；
  2. **绑定仓库**：`CloudHostGithubBinding`（`findBoundRepoFullName` 保持私有，云电脑绑定口径）→ 授权校验 → App REST；
  3. 均未命中或未授权 → `git:pr` **gh 回退**（wrapper 项目级 token / 本机 `gh auth`）；双通道均不可用 → `GITHUB_NOT_BOUND` / `GH_UNAVAILABLE` + 替代指引。
- **创建前置边界**（校验先行、错误码入 §3.5）：当前分支 == `baseBranch` → `PR_HEAD_EQUALS_BASE`；detached HEAD → `PR_DETACHED_HEAD`；当前分支无 upstream 且远端无该分支（REST 会 422 head invalid）→ `PR_HEAD_NOT_PUSHED`（提示先推送，不做隐式自动 push）。
- **幂等 view-or-create**：创建前先查既有 **open** PR（App：`GET /repos/{o}/{r}/pulls?head=<owner>:<branch>&state=open`；gh：`gh pr view --json number,url,state`）——命中则 `created: false` + 既有 PR 事实（UI 切「查看 PR #编号」），不重复创建。
- **状态口径**：`sessionPullRequest` 返回**当前分支最近一次 PR——open 优先，无 open 时取最近一次 closed/merged**（`state=all` 按 updated 取最近，`state` 字段如实返回）；**幂等判定只认 open PR**——closed/merged 的历史 PR 不阻断同名分支再次开发后新建 PR。
- **#515 预留**：`SessionPullRequest.url` 既作外链跳转，也作应用内 PR Review 浏览的入口占位（本期不实现应用内浏览）。

### 5.5 AI 生成 Commit Message

- **调用面（仅可写会话）**：`generateSessionCommitMessage` 纳入 `assertSessionWritable` 写守卫——只读/已结束会话禁用（无业务闭环价值，防计费滥用；已结束会话不再触发 `revokeApiKeysBySession`，放行会导致 24h Key 泄漏）。服务端生成（前端不直连模型）——`GitChangesService` 组装输入（diff stat 全量 + patch 截断至输入预算内，`truncatedInput` 标注）→ 平台模型网关 OpenAI 兼容入口（`billing-openai` / `ZAG_MODEL_BASE_URL` 同源）。
- **模型选型回退链**：配置/环境变量指定的「提交说明生成模型」（若配置）→ `Session` 当前模型（`session.currentModelId`）→ 会话工作区可用模型（`availableModels` 首个）→ 全无则 `MODEL_UNAVAILABLE`；`GeneratedCommitMessage.model` 透传实际所用模型（可观测）。
- **Key 生命周期（即用即销）**：经 `billingClient.createSessionApiKey`（`BillingApiKey` scope=session）**按次临时铸造**（agent-api 不持久化 secret），`finally` 中调用 `billingClient.revokeApiKeyById(id)` **即用即销**（请求成功/失败/超时都回收，杜绝每次点击堆积 24h 活跃 Key）；余额不足（网关 402 / `InsufficientBalanceError`）映射 `INSUFFICIENT_BALANCE`。
- **输出约束**：system prompt 约定 Conventional Commits 单段式（type(scope): subject）；服务端归一化（trim、去包裹代码块、长度上限截断）后返回 `message`。
- **失败降级**：模型不可用/超时（30s 预算）→ `MODEL_UNAVAILABLE`，前端保留输入框既有内容，手写提交不受影响；生成结果**仅是建议稿**，提交以用户确认后的文本为准。

### 5.6 守卫矩阵

| 序 | 守卫 | 读接口 | 写接口（stage/commit/push/PR/AI 生成） |
|---|---|---|---|
| 1 | 会话归属（`actorFilter`） | ✓ | ✓ |
| 2 | 只读六场景（`assertSessionWritable`，逐字 `session is ended`） | —（只读会话可查） | ✓（含 `generateSessionCommitMessage`，见 §5.5） |
| 3 | 非 Git 仓库（`GIT_NOT_A_REPO`） | ✓（空态） | ✓ |
| 4 | 共享仓库冲突（非 Worktree 按 top-level 根判定） | — | ✓ |
| 5 | 路径边界（realpath ⊆ `worktreePath ?? cwd`） | ✓（filePath） | ✓（paths） |
| 6 | 参数校验（message/title/body 长度、paths 非空、引用名形态） | ✓ | ✓ |
| 7 | 默认分支防强推（`PUSH_DEFAULT_BRANCH_BLOCKED`） | — | ✓（push） |

### 5.7 前端交互模型（设计口径）

- **入口**：`SessionHeader` 新增「Git 变更」按钮 + 变更文件数角标（`sessionGitStatus.totalCount`，30s 低频轮询 + 窗口聚焦/操作后刷新；无变更隐藏角标）；点击打开/激活 preview 页签 `kind: 'git'`（单例，复用 `PreviewTabBar` chip 与 `data-tab-kind` 测试锚点）。
- **面板**：顶部维度切换器（未提交变更 / 对比基准分支 / 单轮变更+快照选择）+ 刷新 + 分支名与 ahead/behind 徽标；左侧文件树按 staged / unstaged / untracked 分组（变更类型标记、renamed 显示旧→新名、单文件勾选暂存/取消暂存；**MM 文件两组各出一条，点击哪组即按 `staged` 参数查看该组差异**——暂存/未暂存分开看，缺省合并视图兜底）；右侧 **`UnifiedDiffView`（新增，见下）** 懒加载（截断提示、二进制提示）；底部交付栏（提交说明输入框 + 「AI 生成」+ 提交 / 推送 / 创建 PR 或「查看 PR #编号」外链（预留 #515 入口））。
- **Diff 渲染组件口径（决策 D11）**：现存 `DiffView` 只接受 `{oldText, newText}`（内部 `diff@9` 全文 diff），**不能直接消费 unified diff `patch`**。方案为**新增独立 `UnifiedDiffView` 组件**（不改动 `DiffView`，其 `ContentBlockRenderer` / `ToolCallCard` 存量消费方零回归）：内置 unified diff 解析器（`@@` hunk 头、双栏行号、上下文行），复用 `DiffView` 行样式与 400 行高亮降级口径，兼容 512KB 截断尾部容错（截断处以「内容已截断」收尾行呈现）。
- **提交口径**：交付栏默认「暂存内容 + 未暂存一并提交」（`stageAll: true`）；文件树存在勾选暂存动作时提示分批口径（`stageAll: false` 仅提交已暂存）。
- **刷新一致性**：所有写操作的 Mutation 返回最新 `SessionGitStatus` 原子化刷新清单与角标；失败时面板状态保持、Toast/内联提示按错误码文案（对齐 `ui-ux-standards.md`：loading 不卸载输入、空/错态规范、防横向溢出三件套）。
- **降级**：非 Git 会话入口隐藏；只读会话写操作禁用 + 原因提示；旧版控制器 RPC 超时按 `CONTROLLER_UNAVAILABLE` 提示。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | Git 命令执行方式 | `execFile` 参数数组 | shell 字符串 + `shellQuote` | **A** | 用户输入（路径/message）零拼接面，防注入从机制上消除；存量 `checkpoint-handler` 的 shell 纪律不重构（零回归优先） |
| D2 | 协议增量方式 | 既有 `git:status`/`git:commit` additive 扩展 + 新增 4 事件 | 全新 `git:changes:*` 事件族 | **A（混合）** | 存量消费方（会话删除清理）语义零改动、协议面增长最小；diff/stage/push/pr 语义独立用新事件。**路由统一切换至 `GitHandler`（execFile）**，兼容 `isClean`/`stageAll=true` 缺省/`commitHash` 回执，一并消除 `worktree-handler.commit` 存量注入面 |
| D3 | VS_BASE diff 口径 | merge-base → HEAD（已提交累计） | 含未提交变更的全量 | **A** | 三维度正交不重复（未提交归 WORKING_TREE）；merge-base 避免 base 领先时的噪声；命令形态为两步 `execFile`（`merge-base` → `diff`），不使用 shell 替换/三点语法叠加 |
| D4 | PR 创建通道 | GitHub App REST 优先 + `gh` 回退 | 仅 `gh` | **A** | 云电脑（App Token）与本地控制器（本机 gh）双环境闭环；App 通道不依赖控制器在线；仓库解析三来源（origin 归一 / 绑定仓库 / gh 回退） |
| D5 | AI 生成调用面 | 服务端经模型网关 | 前端直连模型 | **A** | Diff 不出平台、Token 不进前端、失败可统一降级；模型选型回退链明确；`BillingApiKey` 按次铸造 + `finally` 即用即销；**纳入写守卫（仅可写会话）** |
| D6 | 持久化 | 零新增聚合（派生读模型） | 变更快照落库 | **A** | Git 工作区是唯一事实源，落库即第二事实源（漂移/失效风险）；`sessioncheckpoints` 已提供区间锚点；`gitTopLevel`/`originUrl` 经 RPC 回执 + memo，不落 Session 模型 |
| D7 | 状态推送 | Mutation 返回 + 低频轮询 | 新增 SSE `git:changed` | **A** | 操作驱动的低频读模型，推送复杂度不划算；后续高频协同需求再评估 |
| D8 | 大 Diff 传输 | stat 汇总 + 单文件 512KB 截断 | 全量 patch | **A** | 清单恒快出、单文件按需；untracked 先 stat/二进制探测再决定生成 patch；截断标注 `truncated` 保诚实口径（与 Issue 上限逐字一致） |
| D9 | 提交身份注入 | env（`GIT_AUTHOR_*`/`GIT_COMMITTER_*`）+ trailer | git config 临时写入 | **A** | 单次子进程作用域、零仓库污染、并发安全；committer 载荷复用 `SessionCommandPayload.committer` 既有形状；trailer 由 GitHandler 格式化并以 `git -c zag.coAuthor*` 覆盖 hook config（单一来源，UNSET 不误加） |
| D10 | `stageSessionGitFiles` 返回 | 显式 `StageGitFilesPayload`（含 `status` + `code`） | 裸 `SessionGitStatus!` | **A** | 失败时需要错误码通道，成功时携带最新状态实现刷新原子化 |
| D11 | patch 渲染组件 | 新增 `UnifiedDiffView`（unified diff 解析器 + 复用行样式） | 扩展 `DiffView` 支持 patch 模式 | **A** | `DiffView` 的 `{oldText, newText}` 全文 diff 语义被 `ContentBlockRenderer`/`ToolCallCard` 消费，扩展双模式会波及存量；独立组件职责单一、零回归 |
| D12 | WS 回执字段名 | 沿用存量 `commitHash`（GraphQL 映射 `commitSha`） | 全链路改名 `commitSha` | **A** | WS 面向存量消费方保持兼容（additive 原则）；GraphQL 面向新消费方与 `SessionCheckpoint.commitSha` 命名对齐，服务层单点映射 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | P0-2 `SessionCheckpoint`（#721） | `CHECKPOINT_RANGE` 维度区间锚点（`commitSha`/`turnSeq`） |
| 依赖 | `commit-settings-service` / `resolveWorktreeCommitter` | 提交身份与 `commitWithBot` 同源口径 |
| 依赖 | `github.ts`（App JWT / `mintRepoToken`）与 `workspace-default-branch.ts` | PR 双通道与 base 分支解析 |
| 依赖 | 平台模型网关 OpenAI 兼容入口 + `BillingApiKey`（scope=session，按次铸造即用即销） | AI 生成提交说明（模型选型回退链见 §5.5） |
| 依赖 | 控制器 `gh` CLI（可选） | 无 App 绑定仓库的 PR 回退；wrapper 项目级 token 纪律沿用（A0 不变量 9） |
| 约束 | 全部 Git/gh 命令 `execFile` 参数数组 | 严禁 `shell: true` 拼接用户输入（Issue 硬约束） |
| 约束 | 默认分支禁止 `--force` | API 无 force 面 + handler 硬禁（Issue 硬约束） |
| 约束 | 路径参数 ⊆ `worktreePath ?? cwd` | realpath 逐路径校验（Issue 硬约束） |
| 约束 | 单文件 Diff ≤ 512KB（超出截断标注） | Issue 硬约束 |
| 约束 | 不改 ACP 协议 / 存量 git 命令行为 | 零回归 |

## 7. 非功能需求

### 7.1 性能

- 目录 stat 汇总与单文件 patch 分离：面板首出清单（stat 一次 RPC），patch 按选中懒加载，避免全量 patch 传输放大。
- 单文件 patch 512KB 截断（含二进制跳过），极端大仓库不阻塞清单。
- 入口角标 30s 低频轮询 + 操作后即时刷新；`sessionGitStatus` 单次 RPC 目标 < 1s（本地 git 命令，无网络依赖）。
- AI 生成 30s 超时预算，超时降级 `MODEL_UNAVAILABLE` 不阻塞提交链路。
- RPC 等待器沿用 30×1s 轮询上限（`CONTROLLER_UNAVAILABLE`）。

### 7.2 安全

- **防注入**：Git/gh 一律 `execFile` 参数数组；路径 `--` 分隔 + 形态校验（拒绝绝对路径/`..`）+ realpath 边界；修订名/分支名经引用名形态校验后独立 argv 传递；message/title/body 仅作为单个 argv 传递并做长度上限校验。
- **防强推**：push 接口无 force 参数；`GitHandler.push` 对默认分支（`main`/`master`/工作区默认分支）硬禁 `--force`。
- **写操作守卫**：只读六场景逐字拦截（`session is ended`）+ 共享仓库冲突拒绝（非 Worktree top-level 根判定）。
- **凭据纪律**：GitHub token / gh 凭据仅进单次子进程 env，不进 argv、不落盘、不进日志（`REDACT_PATHS` 脱敏）；模型网关 Token 同口径。
- **身份真实**：提交署名严格按 `CommitSettings` 解析注入，不伪造、不静默替换（bot 共同作者解析失败降级仅成员并留 warn）。

### 7.3 可观测性

- 结构化日志（单行 JSON pino，契约 `contracts/observability.md`）：`component: 'git-changes'`（agent-api 编排）/ `'git-handler'`（执行侧）；RPC 起止、`requestId`、`sessionId`、`scope`、`durationMs` 进字段；错误对象进 `err` 字段。
- 生命周期级 `info` 一次性日志：commit（含 commitSha）、push（含 ahead/behind）、PR 创建/复用（含 number/source）；stat/diff 高频细节进 `debug`。
- AI 生成记录 `model`、`truncatedInput`、耗时（不含 Diff 内容本体）；gh 子进程 stderr 截断后进 `debug`（先脱敏）。
- 禁止 `console`（`no-console` 守卫），禁止 headers/token/body 入日志。

## 8. 项目结构（模块落位）

```
contracts/
├── agent-session.graphql            # §3.1 增量（枚举/类型/Query/Mutation）
└── agent-session-websocket.md       # §3.2 git:* 命令族增量

packages/agent-controller/src/
├── git-handler.ts                   # 扩展 status/diff/stage/unstage/commit/push/prFallback（execFile 纪律）；统一切管 git:status/git:commit
├── worktree-handler.ts              # status/commit 随路由迁移退役（保留 add/configureCoAuthor/list/remove）
└── socketio-client.ts               # git:status/git:commit 路由切至 GitHandler + git:diff/git:stage/git:push/git:pr 事件接线

servers/controller-api/src/
├── services/session-command.ts      # 新增 4 个 git:* 转发分支（结果键回流）
├── services/worktree-service.ts     # git:status/git:commit 既有下发路径改经 GitHandler（载荷透传）
└── services/socketio.ts             # git:*:result 回执监听注册（结果键写回）

servers/agent-api/src/
├── services/
│   ├── git-changes-service.ts       # 三维度取数 + 交付闭环编排 + 守卫矩阵（新增）
│   ├── commit-settings-service.ts   # 复用（resolveWorktreeCommitter）
│   ├── github.ts                    # 扩展 PR 创建/查看（mintRepoToken → REST）+ normalizeOriginToRepoFullName
│   ├── billing-client.ts            # 复用（createSessionApiKey / revokeApiKeyById 即用即销）
│   └── workspace-default-branch.ts  # 复用（baseBranch 解析）
└── graphql/{schemas,resolvers}/session.ts  # §3.1 增量接线

apps/agent-web/src/
├── stores/preview.ts                # PreviewTab 增 kind: 'git' 单例页签
├── lib/unified-diff.ts              # unified diff 解析器（hunk 头/行号/截断容错，新增）
├── components/session/
│   ├── preview/GitChangesPanel.tsx  # 面板主组件（维度切换/文件树/交付栏，新增）
│   ├── UnifiedDiffView.tsx          # patch 渲染组件（新增，复用 DiffView 行样式）
│   └── DiffView.tsx                 # 不动（存量消费方零回归）
└── components/session/SessionHeader.tsx   # 「Git 变更」入口 + 角标
```

## 9. 测试策略（设计维度）

> 行为维度清单（TDD 红-绿-重构输入）；测试矩阵与用例拆解由下游「实现方案」节点负责。

- **执行侧（agent-controller 单测）**：`execFile` 参数数组断言（命令/argv 逐字断言，含注入载荷不进 shell）；**`git:status`/`git:commit` 路由迁移回归**（`isClean` 兼容、`stageAll=true` 缺省行为、`commitHash` 回执、清理链路 `chore: workspace cleanup code stash` 行为不变、注入载荷安全）；三维度 diff 口径（两步 merge-base / 快照区间 / untracked 并入 / unborn HEAD 空树退化 / MM `staged` 三态）；512KB 截断与二进制归一、untracked 前置探测；`CommitSettings` env + trailer 注入与 `-c zag.coAuthor*` 覆盖（UNSET 不误加）；默认分支防强推；路径越界拒绝；`gh` 回退降级。
- **服务层（agent-api 单测）**：守卫矩阵（归属 / 只读六场景逐字（含 `generateSessionCommitMessage` 拒绝）/ 共享仓库（`gitTopLevel` memo）/ 路径边界 / 参数校验）；base 分支解析回退链（本地 → `origin/<base>` → `BASE_REF_NOT_FOUND`）；PR 幂等 view-or-create、三来源仓库解析（origin 归一优先）与前置边界（`PR_HEAD_EQUALS_BASE` / `PR_DETACHED_HEAD` / `PR_HEAD_NOT_PUSHED`）；`sessionPullRequest` 状态口径（open 优先、其次最近）；AI 生成模型选型回退链、`BillingApiKey` 即用即销（`finally` revoke 断言）、402 → `INSUFFICIENT_BALANCE`；错误码归一。
- **契约层（L1）**：`graphql:codegen` + `graphql:check` 一致性（新增类型/Query/Mutation 全量覆盖，可空字段与 `staged` 参数）。
- **API 集成（tests/api）**：GraphQL → `session:command` → fake controller 全链路（含结果键 TTL/超时、只读会话写拦截（AI 生成一并拦截）、`commitSessionChanges` 身份载荷断言、`commitHash`→`commitSha` 映射）；fake controller 延迟变体覆盖慢执行竞态。
- **前端（L2）**：preview store reducer（`kind: 'git'` 页签）；`unified-diff` 解析器（hunk 头/双栏行号/截断尾部容错）；`UnifiedDiffView` 渲染；`GitChangesPanel` 交互（维度切换 / MM 双分组分侧查看 / 勾选暂存 / 交付栏状态机 / 错误码文案 / 截断提示 / 只读禁用）；浏览器层防横向溢出与窄视口断言。
- **E2E（L4，黄金路径 ≤ 2 条）**：看变更 → 提交 → 推送 闭环冒烟（fake controller）；三维度查看 + 单轮变更联动 P0-2。

## 10. 验收标准

- [ ] 技术方案评审通过；§3 契约设计通过评审并作为下游 `contracts/` 增量唯一输入口径。
- [ ] 领域模型已同步更新（`docs/knowledges/domain`，见头部「领域模型影响」）。
- [ ] 三维度 `sessionGitDiff` 口径（WORKING_TREE / VS_BASE / CHECKPOINT_RANGE）与 512KB 截断在契约中明确定义。
- [ ] 提交身份注入（`CommitSettings` + `commitWithBot`）与默认分支防强推、`execFile` 防注入、只读六场景拦截在契约与守卫矩阵中闭合。
- [ ] PR 双通道（GitHub App REST / `gh` 回退）与幂等 view-or-create 语义定义完整。
- [ ] （下游实现完成后）单测、API 集成测试、前端组件测试与 E2E 达标（覆盖率 ≥ 80%，测试矩阵由「实现方案」节点拆解）。

## 11. 相关文档

- 关联 PRD：`docs/product/draft/20261209-git-changes-delivery.md`
- 关联 Issue：[Deliay/z-agent-gear#722](https://github.com/Deliay/z-agent-gear/issues/722)（父方案 #718、参考调研 #616、联动 #515）
- 前序提案：`docs/engineering/proposals/20261208-feat-git-checkpoint-revert.md`（P0-2，`CHECKPOINT_RANGE` 区间锚点与守卫/边界纪律复用）
- 契约：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/observability.md`
- 开发规范：`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`A0-GitHub集成/00-上下文概览.md`、`30-控制器/00-上下文概览.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`
