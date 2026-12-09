---
description: 会话内 Git 变更总览与一键交付闭环实现计划——GitHandler execFile 命令族（status/diff/stage/unstage/commit/push/prFallback）与 git:status/git:commit 路由切管（关闭 worktree-handler 注入面）、三维度 Diff 口径（WORKING_TREE 空树退化 / VS_BASE 两步 merge-base / CHECKPOINT_RANGE 区间，MM staged 三态、512KB 截断、untracked 预探测）、GitChangesService 守卫矩阵与交付编排（CommitSettings 身份注入 + trailer 单一来源、AI 生成提交说明模型回退链 + BillingApiKey 即用即销、PR 三来源解析与幂等 view-or-create）、agent-web GitChangesPanel + UnifiedDiffView + preview kind:'git' 页签；含 F1~F18 代码事实核对、D1~D16 计划期裁决、T-GDC*/API-GDC*/E2E-GDC* 测试矩阵与上线单
type: Permanent
---

# 会话内 Git 变更总览与一键交付闭环 - 实现计划

**功能名称**: 会话内 Git 变更总览与一键交付闭环（Diff + Commit + Push + PR）
**关联提案**: [[../proposals/20261209-feat-git-changes-delivery.md]]
**关联 PRD**: [[../../product/draft/20261209-git-changes-delivery.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-09
**feat-branch**: `feature/20261209-git-changes-delivery`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（「会话内 Git 变更总览与一键交付闭环」节、`git:diff`/`git:stage`/`git:push`/`git:pr` 命令族、核心不变量 #10、口径陷阱 #14）+ `A0-GitHub集成/00-上下文概览.md`（「应用内 PR 创建与查看」节、对外契约补 `contracts/agent-session.graphql`）+ `30-控制器/00-上下文概览.md`（「Git 变更与交付命令族」节、execFile 纪律与路由接管）+ `01-通用语言-术语表.md` + `02-上下文地图.md`（提案节点已按「方案预对齐」同步，返工增量已随 commit 1e8bff8d 收敛；本计划 §4.2 列实现期以代码为准的回写清单）；零新增持久化聚合，`50-会话与交互/01-聚合与实体.md` 无字段级变更不改；`00-领域模型库-索引.md` 无文档增删不改。

> 本计划是 [[../proposals/20261209-feat-git-changes-delivery.md]]（技术方案，PR #735 复审 Approved）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地；PR #735 复审确认提案 §3 契约为下游 `contracts/` 更新与本拆解的唯一输入口径（§8.3）。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地「三维度变更总览 + 一键交付闭环」四层全栈：

1. **契约增量**：`contracts/` 两文件落地提案 §3 冻结口径（`GitDiffScope`/`GitFileChangeType`/`GitErrorCode` 三枚举、`GitFileEntry`/`SessionGitStatus`/`GitDiffFileSummary`/`SessionGitDiff`/`GeneratedCommitMessage`/`SessionPullRequest`/四 Payload 类型、3 Query（`sessionGitStatus`/`sessionGitDiff`/`sessionPullRequest`）与 5 Mutation（`generateSessionCommitMessage`/`stageSessionGitFiles`/`commitSessionChanges`/`pushSessionBranch`/`createSessionPullRequest`）；WS `git:status`/`git:commit` additive 增强 + `git:diff`/`git:stage`/`git:push`/`git:pr` 四新事件），契约双写守卫先红。
2. **执行侧命令族（agent-controller）**：`GitHandler` 扩展 `status`/`diff`/`stage`/`unstage`/`commit`/`push`/`prFallback`（**全量 `execFile` 参数数组，严禁 `shell: true`**）+ `git:status`/`git:commit` **路由统一切管 `GitHandler`**（兼容 `isClean`/`stageAll` 缺省 `true`/`commitHash` 存量语义，**随迁移关闭 `worktree-handler.commit` shell 注入面**）+ `socketio-client.ts` 事件接线。
3. **平台编排（controller-api + agent-api）**：`git:*` 命令转发与结果键回流（`git:*:{requestId}` EX 60）；`GitChangesService`（守卫矩阵、三维度取数编排、交付闭环编排、base 分支解析、提交身份注入、AI 生成提交说明、PR 创建/查看双通道）与 GraphQL Query/Mutation 接线。
4. **前端（agent-web）**：`SessionHeader`「Git 变更」入口 + 变更文件数角标、`GitChangesPanel`（维度切换 / 分组文件树 / Diff 展示 / 交付栏）、`UnifiedDiffView`（unified diff patch 渲染，`DiffView` 存量零回归）、preview 页签模型 `kind: 'git'`。
5. **收口**：API 集成测试 spec 独立交付（API-GDC\*）、TDD 全链路覆盖、领域模型按代码事实回写、上线单。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- 应用内 Issue 列表、PR Review 评论/内联评论的浏览与回复（#515 联动推进；本方案仅预留 `SessionPullRequest.url` 入口）。
- 强推（force push）、rebase / merge / cherry-pick / stash / 分支管理等 Git 操作面扩展。
- 跨会话 / 跨工作区变更聚合；平台侧持久化 Diff 内容（Diff 为派生读模型，实时取自控制器工作区）。
- 对 `checkpoint-handler.ts` 的重构（仅复用其纪律与 plumbing 口径，见 D3/D6）；`worktree-handler.ts` 的 `add`/`configureCoAuthor`/`list`/`remove`（worktree 生命周期）零改动。
- ACP 协议 / SDK 变更（本方案完全在平台侧 Git 命令族内闭环）。
- SSE `git:changed` 实时推送（决策 D7 提案已排除；刷新走 Mutation 返回 + 手动刷新 + 低频轮询）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>两文件增量 + 双写守卫 T-GDCSEQ1 先红] --> P1[Phase 1 agent-controller 执行侧<br/>GitHandler execFile 命令族 + 路由切管<br/>+ socketio 事件接线<br/>T-GDCH* / T-GDCB* 先红]
    P1 --> P2[Phase 2 controller-api 中继<br/>dispatchCommand 四分支 + 载荷透传<br/>+ worktree-service 结果键 + socketio 受理<br/>T-GDCC* 先红]
    P2 --> P3[Phase 3 agent-api 编排<br/>GitChangesService + git-root 抽取<br/>+ github.ts PR 双通道 + llm-api 补全<br/>T-GDCS* 先红]
    P3 --> P4[Phase 4 agent-api GraphQL<br/>3 Query / 5 Mutation + resolver<br/>T-GDCG* 先红]
    P4 --> P5[Phase 5 agent-web 前端<br/>入口 + kind:'git' 页签 + GitChangesPanel<br/>+ UnifiedDiffView + 交付栏<br/>T-GDCW* / T-GDCWB* 先红]
    P5 --> P6[Phase 6 QA 收口<br/>tests/api API-GDC* + tests/e2e E2E-GDC1/2<br/>+ 全量回归]
    P6 --> P7[Phase 7 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；执行侧（Phase 1）是中继（Phase 2）与编排（Phase 3）的被调方，可与 Phase 2 并行开发（按契约 fixture 双向测试）；agent-api 编排（Phase 3）硬依赖 Phase 1/2 的 RPC 行为；GraphQL（Phase 4）依赖 Phase 3 服务层；前端（Phase 5）硬依赖 Phase 4 的 GraphQL 面。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：agent-gear → controller-api → agent-api → agent-web；任意单版本回退安全（§7.2），无灰度开关依赖。
- **改动收敛**：改动集中在 `contracts/`、`packages/agent-controller/src/{git-handler.ts,worktree-handler.ts,socketio-client.ts}`、`servers/controller-api/src/services/{session-command.ts,worktree-service.ts,socketio.ts}`、`servers/agent-api/src/{services,graphql}`、`apps/agent-web/src/{components/session,stores,lib,graphql}`、`tests/{api,e2e}/src` 与 `docs/knowledges/domain/`，随 `feature/20261209-git-changes-delivery` 同 PR（主 PR #735 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session.graphql` | 修改 | 提案 §3.1 全量增量：`enum GitDiffScope { WORKING_TREE VS_BASE CHECKPOINT_RANGE }`、`enum GitFileChangeType { modified added deleted renamed untracked }`、`enum GitErrorCode`（19 项 SCREAMING，注释逐字对齐提案 §3.1.1）；类型 `GitFileEntry`/`SessionGitStatus`/`GitDiffFileSummary`/`SessionGitDiff`/`GeneratedCommitMessage`/`SessionPullRequest`/`StageGitFilesPayload`/`CommitChangesPayload`/`PushBranchPayload`/`CreatePrPayload`（可空字段注释逐字对齐：`PushBranchPayload` 前置失败态可空不造兜底值、`CommitChangesPayload.commitSha` 映射口径、`CreatePrPayload.created` 幂等语义）；`type Query`（:908 块内）增 `sessionGitStatus(sessionId: ID!)` / `sessionGitDiff(sessionId, scope, filePath, staged, baseBranch, fromCheckpointId, toCheckpointId)` / `sessionPullRequest(sessionId: ID!)`（注释含「open 优先、其次最近 closed/merged；幂等只认 open」口径）；`type Mutation`（:955 块内）增 `generateSessionCommitMessage(sessionId, scope = WORKING_TREE)`（注释含「仅可写会话」）/ `stageSessionGitFiles(sessionId, paths, staged)` / `commitSessionChanges(sessionId, message, stageAll = true)` / `pushSessionBranch(sessionId)`（注释含「无 force 面；默认分支硬禁强推」）/ `createSessionPullRequest(sessionId, title, body, baseBranch, draft = false)`（签名与语义逐字对齐提案 §3.1.2） | 提案 §3.1 |
| `contracts/agent-session-websocket.md` | 修改 | ① §3.20/§3.21 `git:status`（Server → Controller / 回执）增强：请求 `{requestId, path, baseBranch?}`；回执在既有 `isClean` 之上**加性增** `currentBranch`/`baseBranch`/`ahead`/`behind`/`gitTopLevel`/`originUrl`/`staged[]`/`unstaged[]`/`untracked[]`（条目 `{path, oldPath?, changeType, binary, additions?, deletions?}`），存量消费方（会话删除清理）只读 `isClean` 语义零变化；② §3.22/§3.23 `git:commit` 扩展：请求加性增 `stageAll?`（缺省 `true` = 存量「全量暂存后提交」）与 `committer?: {name, email, coAuthorName?, coAuthorEmail?}`（复用 `SessionCommandPayload.committer` 白名单形状，见 §3.2 要点）；回执沿用 `commitHash?`；③ 新增 § 小节：`git:diff`（请求 `{requestId, path, scope, filePath?, staged?, baseBranch?, fromRef?, toRef?}`，回执 `{files[], filePath?, patch?, truncated, sizeBytes, error?, code?}`）、`git:stage`（请求 `{requestId, path, paths[], staged}`，回执 `{success, error?, code?}`）、`git:push`（请求 `{requestId, path, remote?, branch?, setUpstream?}`，回执 `{success, branch?, remote?, ahead?, behind?, code?, error?}`）、`git:pr`（请求 `{requestId, path, action: create\|view, title?, body?, baseBranch?, draft?}`，回执 `{success, number?, url?, title?, state?, draft?, baseBranch?, headBranch?, existed, code?, error?}`，view 逐字回传 gh 事实、create 尽可能回传）及各自 `:result`（形态对齐 §3.20-3.23 先例）；④ 结果键表（:2163-2207 区）补 `git:diff:{requestId}` / `git:stage:{requestId}` / `git:push:{requestId}` / `git:pr:{requestId}`（EX 60 同款）；⑤ §3 服务端处理流程/事件总览表（:1578-1581 区）同步增量 | 提案 §3.2；F2/F4/F6 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展（**先红**，仿既有枚举/字段/签名比对用例 :51-213）：三枚举取值逐字双向同现、十类型字段名与类型集、3 Query 与 5 Mutation 签名（`describeField` 形态）、`GitFileChangeType` 与 Mongoose 无涉（纯 GraphQL 枚举）但 `SessionGitStatus` 非空字段集比对 | F13 |
| `contracts/mcp-forward-redis.md` / `contracts/agent-session.openapi.yaml` | 不改 | **零变更**：本方案零新增 pub/sub 信道（结果键沿用 `git:*:{requestId}` 既有模式，提案 §3.3）、零新增 SSE 通道（提案 §3.4/D7）——显式核对无需登记 | 提案 §3.3/§3.4；D14 |

### 3.2 backend

#### agent-controller / agent-gear（执行侧：execFile 命令族 + 路由切管）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/git-handler.ts` | 修改 | `GitHandler` 扩展为命令族唯一出口：① 内建 `execGitFile(file: 'git'\|'gh', args: string[], opts)`（`execFile` + promisify，`cwd` 固定校验后的工作区根，`maxBuffer` 上限；**严禁 `shell: true`**，D1）；② `status(path, baseBranch?)`——`git status --porcelain -z`（`parseNameStatus` 同口径归一 M/A/D/R/?、MM 双分组、rename `oldPath`）+ `rev-parse --abbrev-ref HEAD` + `rev-list --left-right --count <baseRef>...HEAD`（ahead/behind）+ `rev-parse --show-toplevel`（`gitTopLevel`）+ `remote get-url origin`（`originUrl`，失败 null）+ `merge-base` 解析 `baseBranch`；回执含 `isClean`（= 无 staged/unstaged/untracked）兼容存量；③ `diff(path, {scope, filePath?, staged?, baseBranch?, fromRef?, toRef?})`——三维度口径（D3）：`WORKING_TREE` = `git diff HEAD -- …` + untracked 并入（unborn HEAD 退化空树 `4b825dc642cb6eb9a060e54bf8d69288fbee4904`）、`VS_BASE` = 两步 `execFile`（`merge-base <baseRef> HEAD` → `diff <mb> HEAD`，`baseRef` 回退 `refs/remotes/origin/<baseBranch>`，均无回执 `BASE_REF_NOT_FOUND`）、`CHECKPOINT_RANGE` = `diff <fromRef> <toRef>`（`toRef` 缺省以临时索引建当前磁盘树，复用 `checkpoint-handler.buildDiskTree` 机制）；stat 汇总 `--numstat -z`（binary `-\t-` 归一 `binary: true, additions/deletions: null`）；MM 文件 `staged` 三态（`--cached` / `diff` / `diff HEAD`）；单文件 patch 512KB 截断（`truncated` + `sizeBytes`）；untracked 前置 `stat` + NUL 嗅探（超限/二进制不出 patch）；④ `stage(path, paths, staged)` / `unstage`——`git add --` / `git reset --` argv + 逐路径 `realpath` 边界校验（`safeRealpathBoundary` 同口径，越界 `PATH_OUT_OF_BOUNDS`）；⑤ `commit(path, {message, stageAll = true, committer?})`——`stageAll` 缺省 `git add -A`（存量行为）；committer env 注入 `GIT_AUTHOR_*`/`GIT_COMMITTER_*` + `Co-authored-by` trailer（`grep -qF` 去重追加）+ `git -c zag.coAuthorName=… -c zag.coAuthorEmail=…` 覆盖 hook config（载荷缺省即置空，D2）；回执 `commitHash`（正则兼容 `worktree-handler.commit` 存量解析）；空提交防御 `NOTHING_TO_COMMIT`；⑥ `push(path, {remote?, branch?, setUpstream?})`——**无 force 面**，对默认分支（`main`/`master`/工作区默认分支，payload `baseBranch` 提示值参与判定）硬禁 `--force`（防御纵深），无 upstream 自动 `--set-upstream`，非快进归一 `PUSH_REJECTED_NON_FAST_FORWARD`；⑦ `prFallback(path, {action: 'create'\|'view', title?, body?, baseBranch?, draft?})`——`gh pr create` / `gh pr view --json number,url,state`（wrapper 项目级 token 纪律沿用：token 仅进单次子进程 env，不进 argv/日志），无 `gh`/失败归一 `GH_UNAVAILABLE`；⑧ 修订名/分支名经引用名形态校验后独立 argv 传递，路径参数 `--` 分隔 | 提案 §3.2/§5；D1/D2/D3/D4 |
| `packages/agent-controller/src/worktree-handler.ts` | 修改 | **`status()`（:373-381）与 `commit()`（:383-394）删除退役**（路由切管后自然退役，**存量 `commit -m "${message}"` shell 注入面随删除关闭**，D1）；`add`/`configureCoAuthor`/`list`/`remove` 与 `renderCoAuthorHook`/`applyWorktreeCommitter` 零改动；`WorktreeCommitter`/`GitStatusResult`/`GitCommitResult` 类型随方法移除或迁移至 `git-handler.ts` | 提案 §1.3/§3.2 存量路由迁移；F2 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① `git:status`/`git:commit` 路由从 `worktreeHandler.status/commit`（:1943-1951）**切换至 `gitHandler.status/commit`**（回执保留 `isClean`/`commitHash`，载荷新增 `baseBranch`/`stageAll`/`committer` 透传）；② 新增 `git:diff`/`git:stage`/`git:push`/`git:pr` 命令处理 + `:result` 回执（:1869-1961 `git:*` 族同款分发模式）；③ 载荷接口块（:344-430 区）增 `GitDiffPayload`/`GitStagePayload`/`GitPushPayload`/`GitPrPayload` 与 `GitStatusPayload`/`GitCommitPayload` 加性扩展 | 提案 §3.2；F4 |
| 测试（先红后绿，§5） | 新增/修改 | `src/git-handler.test.ts`（修改/扩展，T-GDCH\*：execFile argv 逐字断言、注入载荷不进 shell、三维度口径、截断/二进制、committer env+trailer+`-c` 覆盖、防强推、路径越界、gh 回退）；`src/worktree-handler.test.ts`（修改：`status`/`commit` 用例随方法移除，生命周期用例零改动）；`src/socketio-client.test.ts`（修改：路由切管 + 新事件分发/回执，T-GDCB\*） | TDD §4.1 |

#### controller-api（中继 / 结果键）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/session-command.ts` | 修改 | `dispatchCommand`（:189-322）增 `git:diff`/`git:stage`/`git:push`/`git:pr` 四分支（→ worktree-service 新 handler）；`git:status`（:292-293）/`git:commit`（:294-295）载荷透传加性扩展（`baseBranch`/`stageAll`/`committer`）；`SessionCommandPayload` 白名单（:26-99）加性增 `scope`/`filePath`/`staged`/`paths`/`fromRef`/`toRef`/`remote`/`setUpstream`/`action`/`title`/`body`/`draft` 字段（仍为封闭白名单，不开放任意 git 命令） | 提案 §3.2；F6 |
| `servers/controller-api/src/services/worktree-service.ts` | 修改 | 增 `handleDiff`/`handleStage`/`handlePush`/`handlePr`（`emitToController`（:20-30）同款 socket 下发）+ 结果键 `git:diff:{requestId}` / `git:stage:{requestId}` / `git:push:{requestId}` / `git:pr:{requestId}`（`redis.set(..., 'EX', 60)`，:106-114 同款）；`handleStatus`/`handleCommit`（:88-94）载荷同步透传新字段 | 提案 §3.2/§3.3；F6 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | 结果受理块（:922-1041）增 `git:diff:result`/`git:stage:result`/`git:push:result`/`git:pr:result` 注册（→ worktree-service `handle*Result`）；`git:status:result`（:1023-1026）/`git:commit:result`（:1028-1031）受理不变（结果形状兼容） | 提案 §3.2；F6 |
| 测试（先红后绿） | 修改 | `src/services/session-command.test.ts`（四分支分发与载荷透传）、`src/services/worktree-service.test.ts`（四 handler 结果键 EX 60）、`src/services/socketio.test.ts`（新 result 受理） | TDD §4.1 |

#### agent-api（模型 / 编排 / GraphQL）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/git-changes-service.ts` | 新增 | `GitChangesService`（编排唯一入口）：① 守卫矩阵（D5）：归属（`actorFilter` + `sessionService.findById`）→ 只读六场景（`assertSessionWritable`，**含 `generateSessionCommitMessage`**，逐字 `session is ended`）→ 非 Git（`GIT_NOT_A_REPO`）→ 共享仓库（`git-root` helper，D6）→ 路径边界（realpath ⊆ `worktreePath ?? cwd`，`PATH_OUT_OF_BOUNDS`）→ 参数校验（message/title/body 长度、paths 非空、引用名形态，`VALIDATION_ERROR`）→ 默认分支防强推（`PUSH_DEFAULT_BRANCH_BLOCKED`）；② `status(sessionId)`/`diff(sessionId, input)`：三维度取数编排——`fromCheckpointId`/`toCheckpointId` 经 `SessionCheckpoint`（#721）解析为快照 `commitSha` 作 `fromRef`/`toRef` 下发（控制器不感知 checkpoint 语义，`CHECKPOINT_NOT_FOUND`）；`baseBranch` 缺省取 `resolveWorkspaceDefaultBranch`（F10）；`gitTopLevel`/`originUrl` 由 `git:status` 回执透传（不落库）；③ `stage`/`commit`/`push`：RPC 编排（`publish('session:command')` + `waitForResult` 30×1s，D5）；`commit` 经 `commitSettingsService.resolveWorktreeCommitter(userId)`（F8）组装 `committer` 载荷（UNSET → 不带 `committer`），回执 `commitHash` 单点映射 `commitSha`（D4）；④ `createPullRequest`/`getPullRequest`：PR 三来源解析与幂等 view-or-create（D7/D8）；⑤ `generateCommitMessage`：AI 生成编排（D9）；错误码归一入 `GitErrorCode`（提案 §3.5 逐字） | 提案 §3.5/§3.6/§5；D5 |
| `servers/agent-api/src/services/git-root.ts` | 新增 | 从 `checkpoint-service.ts` 抽取共享 helper：`resolveGitRoot(controllerId, path)`（:660-677，Redis memo `git:root:{controllerId}:{path}` EX 3600 + sentinel `'-'`）与共享仓库判定（`assertSharedRepoFree` :620-644 + `pathsOverlap` :655-658 通用化为 `assertGitWriteTargetFree(session)`，错误文案与 code 按 `GitErrorCode` 归一）；`CheckpointService` 改引此模块，**行为零变化**（重构收口单一来源）；`GitChangesService` 写操作复用 | 提案 §3.6「复用 P0-2 resolveGitRoot 口径」；D6 |
| `servers/agent-api/src/services/github.ts` | 修改 | ① 新增 `normalizeOriginToRepoFullName(originUrl)` 独立 helper（`github.com/owner/repo(.git)`/SSH/大小写归一，F9 现状为文档口径待落地）；② 新增 PR REST 方法（仿 `createIssueComment` :671-690 先例）：`createPullRequest(accountId, repoFullName, {title, body, base, head, draft})`（`POST /repos/{o}/{r}/pulls`，经 `createRepoScopedToken`（:502-526，已含 `pull_requests: 'write'`））、`findOpenPullRequest(...)`（`GET .../pulls?head=<owner>:<branch>&state=open`）、`listRecentPullRequest(...)`（`state=all` 按 updated 取最近）；③ 新增 `resolveRepoFullNameForSession(userId, controllerId, workspacePath, originUrl?)`（三来源编排：origin 归一 → 授权快照（`resolveRepoAccount` :692-704）→ `CloudHostGithubBinding`（`findBoundRepoFullName` 提为导出，`workspace-default-branch.ts` :28-45）） | 提案 §5.4；D7 |
| `servers/agent-api/src/services/workspace-default-branch.ts` | 修改 | `findBoundRepoFullName`（:28-45）由模块私有提为导出（供 `github.resolveRepoFullNameForSession` 复用）；`resolveWorkspaceDefaultBranch`（:60-108）零改动复用 | D7 |
| `servers/agent-api/src/services/llm-api.ts` | 修改 | 扩展既有 OpenAI SDK 实例（:90）新增 `chatCompletion({model, messages, timeoutMs})` helper（agent-api **首个服务端补全调用**，F12）；baseUrl 取 `config.cloudHostModelBaseUrl`（config/index.ts:68，`CLOUD_HOST_MODEL_BASE_URL` 同源网关），缺省/失败归一 `MODEL_UNAVAILABLE` | 提案 §5.5；D9 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 提案 §3.1 全量：三枚举 + 十类型；`extend type Query`（:710 块）增 `sessionGitStatus`/`sessionGitDiff`/`sessionPullRequest`；`extend type Mutation`（:745 块）增 5 个 Mutation（注释含错误码与语义约定逐字，对齐 `sendSessionMessage` 注释风格） | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | 3 Query resolver（归属校验同 `sessionMessages`，只读会话允许查看——提案 §3.6 读接口口径）+ 5 Mutation resolver（仿 `sendSessionMessage` :738-784：`SESSION_WRITE_ERROR_WHITELIST`（:34）白名单逐字透传、白名单外遮蔽 `internal error`（`mapCheckpointError` :37-48 同构）；写 Mutation 业务失败走 payload `code/error` 不抛 GraphQL 错误（D15））；**不新增类型级 resolver**（规避 `resolvers/index.ts` 登记陷阱，backend-rules） | 提案 §3.1.2/§3.5；F13 |
| `servers/agent-api/src/services/commit-settings-service.ts` / `billing-client.ts` / `models/*` | 零改动 | 复用：`resolveWorktreeCommitter`（:152-175）、`createSessionApiKey`（:405-423）+ `revokeApiKeyById`（:441-446）、`UserCommitSetting`/`SessionCheckpoint`/`GitHubInstallation`/`CloudHostGithubBinding` 模型均原样引用 | 提案 §4.1 |
| 测试（先红后绿，§5） | 新增/修改 | `services/git-changes-service.test.ts`（新增，T-GDCS\*：守卫矩阵逐场景逐字、三维度编排、提交身份载荷、push/PR 编排、AI 生成）；`services/git-root.test.ts`（新增/迁移自 checkpoint-service 既有断言，行为零变化回归）；`services/github.test.ts`（修改：`normalizeOriginToRepoFullName`、PR REST 方法）；`services/llm-api.test.ts`（修改：`chatCompletion`）；`graphql/resolvers/session.test.ts`（修改，T-GDCG\*）；`graphql/schemas/session.test.ts`（修改，T-GDCSEQ1）；`services/checkpoint-service.test.ts`（回归：抽取后零变化） | TDD §4.1 |

#### admin-api（零改动）

无改动。理由：本能力不触达 admin-api 独占写集合；`BillingApiKey` 铸造/吊销经既有 `billingClient` 内部接口（`/internal/billing/api-keys`）完成，admin-api 侧无需变更（模型网关 `billing-openai` 契约不变）。

#### cloud-controller（零改动）

无改动。理由：Git 变更/交付经 controller-api 标准 Socket.IO 与 Redis 通道承载，与云电脑 `/worker` 工作负载/升级通道无关（提案 §2.1 架构图无 cloud-controller 参与）。

### 3.3 frontend

#### agent-web（入口 + GitChangesPanel + UnifiedDiffView + 交付栏）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | 新增 `SESSION_GIT_STATUS`（全字段）、`SESSION_GIT_DIFF`（files/patch/truncated/sizeBytes/scope/baseBranch/fromRef/toRef）、`SESSION_PULL_REQUEST`（命名与形态对齐 `PREVIEW_CHECKPOINT_REVERT` :337 先例） | 提案 §3.1 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | 新增 `GENERATE_SESSION_COMMIT_MESSAGE` / `STAGE_SESSION_GIT_FILES` / `COMMIT_SESSION_CHANGES` / `PUSH_SESSION_BRANCH` / `CREATE_SESSION_PULL_REQUEST`（命名对齐 `REVERT_SESSION_TO_CHECKPOINT` :1217 先例） | 提案 §3.1.2 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | `pnpm run graphql:codegen` 再生成（禁止手改；`graphql:check` + `tsc -b` 门禁） | frontend-rules L1 |
| `apps/agent-web/src/stores/preview.ts` | 修改 | `PreviewGitTab`（`kind: 'git'` 单例页签，id 固定 `tab-git`）+ action `openGit`（幂等打开/激活）+ `reduceTabs`（:61-146）增量分支；`PreviewTab` union（:14-31）扩展 | 提案 §5.7；F14 |
| `apps/agent-web/src/lib/unified-diff.ts` | 新增 | unified diff 解析器：`@@` hunk 头、双栏行号、上下文行/新增/删除行归一、截断尾部容错（「内容已截断」收尾行）、CRLF 容错（对齐 `lib/diff.ts` 口径） | 提案 §5.7/D11 |
| `apps/agent-web/src/lib/diff-styles.ts` | 新增 | `DiffView` 行样式类提取为共享常量（`removed`/`added`/`default` 三类 + 前缀字符，`DiffView.tsx` :32-46 原值），`DiffView` 改引常量**行为零变化**、`UnifiedDiffView` 引同源防两处漂移 | D11；F14 |
| `apps/agent-web/src/components/session/UnifiedDiffView.tsx` | 新增 | patch 渲染组件（消费 `lib/unified-diff.ts`）：hunk 分组、双栏行号（`diff-old-line-number`/`diff-new-line-number` testid 同款）、400 行高亮降级口径（`DiffView` :66-67 同款）、截断提示、二进制提示「二进制文件，不展示差异」、空 patch 提示 | 提案 §5.7/D11 |
| `apps/agent-web/src/components/session/preview/GitChangesPanel.tsx` | 新增 | 面板主组件（`ReviewPanelLazy` 动态懒加载同款 seam，`PreviewPane.tsx` :179-194 先例）：顶部维度切换器（未提交变更 / 对比基准分支 / 单轮变更+快照选择）+ 刷新 + 分支名与 ahead/behind 徽标；左侧文件树按 staged / unstaged / untracked 分组（变更类型标记、renamed 旧→新名、单文件勾选暂存/取消暂存；**MM 文件两组各出一条，点击哪组即按 `staged` 参数查看该组差异**）；右侧 `UnifiedDiffView` 懒加载；底部交付栏（提交说明输入框 + 「AI 生成」+ 提交 / 推送 / 创建 PR 或「查看 PR #编号」外链，#515 入口占位）；错误码文案常量表（`lib/git-error-messages.ts` 单源，提案 §3.5 逐字） | PRD 功能点 1-5；提案 §5.7 |
| `apps/agent-web/src/components/session/preview/CreatePrDialog.tsx` | 新增 | 创建 PR 弹窗（`Dialog*` 范式）：标题、描述（可选）、目标分支（缺省 baseBranch）、草稿标记；前置边界错误（`PR_HEAD_EQUALS_BASE`/`PR_DETACHED_HEAD`/`PR_HEAD_NOT_PUSHED`）内联提示；长文本 `min-w-0`/`truncate`/`wrap-anywhere` 防溢出（ui-ux-standards §5.3） | PRD 功能点 5 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | 「Git 变更」入口 + 变更文件数角标（`sessionGitStatus.totalCount`，30s 低频轮询 + 窗口聚焦/操作后刷新，无变更隐藏角标）：桌面工具栏（:512 区，能力按钮+计数角标 :513-526 同款）+ 移动溢出菜单（:382 区）；点击 `getPreviewStore(id).openGit()`（`openReview` SessionView.tsx:451 同款 imperative）；非 Git 会话入口隐藏 | PRD 功能点 1；提案 §5.7；F15 |
| `apps/agent-web/src/components/session/preview/PreviewPane.tsx` + `PreviewTabBar.tsx` | 修改 | `PreviewPane` per-kind 分发（:82-96 区）增 `kind === 'git'` 分支（懒加载 `GitChangesPanel`）；`PreviewTabBar` `tabLabel()`（:21-26）增 Git 页签标签「Git 变更」（`data-tab-kind="git"` 锚点自动沿用） | 提案 §5.7；F15 |
| 测试（先红后绿，§5） | 新增/修改 | `__tests__/GitChangesPanel.test.tsx`（新增：维度切换/MM 分侧/勾选暂存/交付栏状态机/错误码文案/只读禁用，T-GDCW4）；`__tests__/UnifiedDiffView.test.tsx` + `lib/__tests__/unified-diff.test.ts`（新增：解析器与渲染，T-GDCW2/3）；`__tests__/GitChangesPanel.browser.test.tsx`（新增：真实交互闭环 + 长路径窄视口 `expectNoHorizontalOverflow`，T-GDCWB1/2）；`stores/__tests__/preview.test.ts`（修改：`kind: 'git'` 单例页签，T-GDCW1）；`SessionHeader` 测试（修改：入口显隐与角标，T-GDCW5）；`__tests__/DiffView.test.tsx`（回归：样式常量提取后零变化） | TDD §4.1 |

#### admin-web（零改动）

无改动。理由：管理后台无会话对话场景（PRD 目标页面均在 agent-web 会话页）。

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 迁移 | **零迁移**（零新增集合/零字段变更，提案 §4.1；F17 现最大编号 036 不动） |
| 部署 | 无新增服务/端口/入口；全部经既有 GraphQL/Redis/Socket.IO 鉴权链路；发布顺序见 §7.1（agent-gear → controller-api → agent-api → agent-web） |
| Aspire | 编排零变更（无新容器、无新 env 注入） |
| 日志 | `component: 'git-changes'`（agent-api 编排）/ `'git-handler'`（执行侧），pino 契约口径：commit（含 commitSha）/ push（含 ahead/behind）/ PR 创建与复用（含 number/source）/ AI 生成（含 model/truncatedInput/耗时）`info` 至多一次；stat/diff 高频细节 `debug`；错误进 `err` 字段；**Diff 内容、message/title/body 原文、token 零日志**（`REDACT_PATHS` 脱敏，contracts/observability.md §6） |
| 链路 | 交付闭环入口（commit/push/PR/AI 生成）各 1 个 span（低频链路）；Redis 发布经 `publishJson` 携带 `_meta.traceparent`（`middleware/publish.ts:13-15`）；Socket.IO 回调入口显式 `runWithLogContext` 保上下文延续（backend-rules 口径） |
| 指标 | `sessionGitStatus`/`sessionGitDiff` RPC 成功率与耗时分布、diff 512KB 截断率、AI 生成成功率与降级率（MODEL_UNAVAILABLE/INSUFFICIENT_BALANCE）、push 拒绝率、PR 双通道占比（`source`）、幂等复用率（`created=false`） |
| 环境变量 | **零新增**（D13：512KB、AI 30s、RPC 30×1s、EX 60、memo EX 3600、轮询 30s 全取代码常量；模型网关地址复用 `CLOUD_HOST_MODEL_BASE_URL`） |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/session-git-changes.test.ts` | 新增 | API-GDC\* 全量用例（范围/环境/数据准备/断言/失败判定见独立 spec [[20261209-feat-git-changes-delivery-api-spec.md]]） | 提案 §9 |
| `tests/api/src/agent-api/` fake controller 扩展 | 修改/新增 | fake `git:status`（增强回执：`isClean`+清单+`gitTopLevel`/`originUrl`/ahead-behind，非 Git/无 origin 变体）、`git:diff`（canned files/patch，truncated/binary/BASE_REF_NOT_FOUND/失败变体）、`git:stage`、`git:commit`（`commitHash`；载荷捕获 `committer`/`stageAll`；失败变体）、`git:push`（成功/NOTHING_TO_PUSH/PUSH_REJECTED_NON_FAST_FORWARD/PUSH_DEFAULT_BRANCH_BLOCKED 变体）、`git:pr`（create/view/existed/GH_UNAVAILABLE 变体）、`git:check`（`topLevel` canned）；延迟/不应答变体（`startDelayMs`）；对齐 `worktree.test.ts:63-131` `git:*` 应答样板、`session-queue.test.ts:180-270` `FakeController` 变体、`acp-baseline-fix.test.ts:160-192` `openSse` | api-spec §2.3 |
| `tests/api/src/mock-github-server.ts` | 修改 | PR 通道 mock（忠实复现上游约束）：`POST /repos/{o}/{r}/pulls`（含 422 head invalid 变体）、`GET .../pulls?head=<owner>:<branch>&state=open\|all`、`GET /repos/{o}/{r}`（`default_branch`）、App installation token 端点；`GITHUB_API_BASE` 接入 | api-spec §2.3；F16 |
| `tests/e2e/src/session-git-changes.spec.ts` | 新增 | E2E-GDC1 看变更 → 提交 → 推送黄金路径（fake controller）；E2E-GDC2 三维度查看 + 单轮变更联动 P0-2；共 ≤2 条（`isolated` project） | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `tests/api` 全量 + `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测/集成 + `apps/agent-web` unit/browser 全绿（§5 回归行） | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`graphql/schemas/session.test.ts` T-GDCSEQ1）→ Phase 0 先红（schema 未改即红）。
  - `GitHandler`（T-GDCH\*）→ Phase 1 先红：execFile argv 逐字断言（命令/参数数组逐字比对，含注入载荷（`"; rm -rf"`、反引号、`$(…)`）不进 shell、逐字作为单 argv）；三维度 diff 口径（两步 merge-base / 快照区间 / untracked 并入 / unborn HEAD 空树退化 / MM `staged` 三态）；512KB 截断与二进制归一、untracked 前置探测；committer env + trailer 注入与 `-c zag.coAuthor*` 覆盖（UNSET 不误加）；默认分支防强推；路径越界拒绝；`gh` 回退降级。
  - socketio 路由（T-GDCB\*）→ Phase 1 先红：`git:status`/`git:commit` 切管兼容（`isClean`/`stageAll=true` 缺省/`commitHash` 回执、清理链路 `chore: workspace cleanup code stash` 行为不变、注入载荷安全）+ 四新事件分发/回执。
  - controller-api（T-GDCC\*）→ Phase 2 先红：四分支转发、结果键 EX 60、`git:status`/`git:commit` 载荷透传。
  - agent-api 服务层（T-GDCS\*）→ Phase 3 先红：守卫矩阵逐场景逐字文案（含 `generateSessionCommitMessage` 只读拒绝）；base 分支解析回退链；PR 幂等 view-or-create、三来源解析与前置边界三码；AI 生成模型回退链、`BillingApiKey` 即用即销（`finally` revoke 断言）、402 → `INSUFFICIENT_BALANCE`；`commitHash`→`commitSha` 映射。
  - GraphQL（T-GDCG\*）→ Phase 4 先红：权限矩阵、错误白名单透传、payload code 逐字、无新增类型级 resolver。
  - 前端（T-GDCW\*/T-GDCWB\*）→ Phase 5 先红：preview store 单例页签、unified-diff 解析器（hunk 头/双栏行号/截断尾部容错）、`UnifiedDiffView` 渲染、面板交互（维度切换 / MM 双分组分侧 / 勾选暂存 / 交付栏状态机 / 错误码文案 / 只读禁用）、浏览器层防横向溢出。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如 `GitHandler` 先落命令族单机行为，PR 双通道编排后置到服务层）。
- **重构**：全绿后收敛单一来源——Git 调用收口 `execGitFile`（不复制执行/校验实现）、`git-root` 共享 helper 抽取（checkpoint-service 行为零变化回归护航）、行样式常量提取 `lib/diff-styles.ts`、错误文案收口常量表（`lib/git-error-messages.ts` / 服务层 `GitErrorCode` 映射表）。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：`worktree-handler.status/commit` 删除后全局检索其单测断言同步移除；`git:status`/`git:commit` 回执字段扩展（additive）后既有消费方（`session.ts` 删除清理链）断言基线核对零破坏；`checkpoint-service` 重构后既有断言全绿。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐」同步领域模型（黑板产物「领域模型变更」所列 5 文件，返工增量已随 commit 1e8bff8d 收敛），实现期**以代码为准回写**（把预对齐标注核对为代码事实，字段/事件名与实现逐字核对）：

- **50-会话与交互**（`00-上下文概览.md`「会话内 Git 变更总览与一键交付闭环」节）：三维度口径、`git:diff`/`git:stage`/`git:push`/`git:pr` 命令族字段、守卫矩阵、`commitHash`→`commitSha` 映射、核心不变量 #10 与口径陷阱 #14 → 按实现逐字核对回写。
- **A0-GitHub集成**（`00-上下文概览.md`「应用内 PR 创建与查看」节）：三来源仓库解析（`normalizeOriginToRepoFullName` 落点）、双通道、前置边界三码、幂等 view-or-create 与状态口径、`contracts/agent-session.graphql` 对外契约 → 按实现回写。
- **30-控制器**（`00-上下文概览.md`「Git 变更与交付命令族」节）：execFile 纪律、路由切管（`worktree-handler.status/commit` 退役口径）、diff 边界口径（unborn HEAD 空树 / `origin/` 回退 / MM `staged` 三态 / untracked 预探测）、committer/trailer 单一来源、默认分支防强推 → 按实现回写。
- **01-通用语言-术语表.md / 02-上下文地图.md**：术语「Git 变更总览（三维度）」「一键交付闭环」「AI 生成提交说明」与集成事件清单（`git:*` 命令族）→ 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改；`50-会话与交互/01-聚合与实体.md` 无字段级变更（零新增持久化聚合）不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **GDC**（Git Changes & Delivery）：`T-GDCSEQ/GDCH/GDCB/GDCC/GDCS/GDCG/GDCW/GDCWB*` 单测 / `API-GDC*` API 集成 / `E2E-GDC1/2` E2E；已检索全仓无编号冲突（`T-GC*`/`T-GD*` 分别被 20261021/20261126 计划占用，故取 GDC，F18）。方法组合沿用「fake controller 全链路 stub + 真实 Mongo/Redis + SSE 接收」分层覆盖（Test Pitfalls：fake 需带延迟/不应答变体暴露竞态）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-GDCSEQ1 | schema 双写守卫 | 契约↔`schemas/session.ts` 双向同现（三枚举取值、十类型字段集、3 Query/5 Mutation 签名）；**先红** |
| 单测（GitHandler） | T-GDCH1 | execFile 防注入 | 命令/argv 逐字断言；注入载荷（message/路径含 `"; rm -rf"`、`$(…)`、反引号）逐字作为单 argv 不进 shell；全程无 `shell: true` |
| 单测 | T-GDCH2 | status 口径 | porcelain -z 解析（M/A/D/R/? 归一、MM 双分组、rename `oldPath`）；`isClean` 兼容口径；`currentBranch`/`baseBranch`/`ahead`/`behind`/`gitTopLevel`/`originUrl`（失败 null） |
| 单测 | T-GDCH3 | diff 三维度 | WORKING_TREE（暂存+未暂存、untracked 并入、**unborn HEAD 空树退化**）；VS_BASE 两步 merge-base + `origin/<base>` 回退 + `BASE_REF_NOT_FOUND`；CHECKPOINT_RANGE `fromRef`/`toRef`；MM `staged` 三态（`--cached`/`diff`/`diff HEAD`） |
| 单测 | T-GDCH4 | diff 截断与二进制 | 512KB 截断 + `truncated` + `sizeBytes`；numstat `-\t-` 归一 `binary:true` + null 计数；untracked 前置 stat/NUL 嗅探（超限/二进制不出 patch） |
| 单测 | T-GDCH5 | stage/unstage | `git add --`/`git reset --` argv；路径越界（绝对路径/`..`/符号链接逃逸）拒绝 `PATH_OUT_OF_BOUNDS` |
| 单测 | T-GDCH6 | commit 身份 | env `GIT_AUTHOR_*`/`GIT_COMMITTER_*` 注入；trailer 追加 + `grep -qF` 去重；`-c zag.coAuthor*` 覆盖（**UNSET 不误加**、载荷缺省置空）；`stageAll` 缺省 `true`（`git add -A`）/`false` 分支；`NOTHING_TO_COMMIT`；`commitHash` 回执 |
| 单测 | T-GDCH7 | push 防强推 | 无 force 面；默认分支（main/master/工作区默认分支）硬禁 `--force`；`--set-upstream` 自动；非快进归一 `PUSH_REJECTED_NON_FAST_FORWARD` |
| 单测 | T-GDCH8 | prFallback | `gh pr create`/`gh pr view --json` argv；token 仅 env 不进 argv/日志；无 `gh`/失败归一 `GH_UNAVAILABLE` |
| 单测（socketio） | T-GDCB1 | 路由迁移回归 | `git:status`/`git:commit` 切管 GitHandler；`isClean`/`commitHash`/`stageAll` 缺省兼容；清理链路 `chore: workspace cleanup code stash` 语义不变；`worktree-handler.status/commit` 已移除（注入面关闭） |
| 单测 | T-GDCB2 | 新事件接线 | `git:diff`/`git:stage`/`git:push`/`git:pr` 分发与 `:result` 回执（含失败回执 code） |
| 单测（controller-api） | T-GDCC1~2 | 转发与结果键 | 四新分支下发载荷逐字；`git:status`/`git:commit` 载荷透传（`baseBranch`/`stageAll`/`committer`）；结果键 `git:*:{requestId}` EX 60 双分支 |
| 单测（agent-api 服务） | T-GDCS1 | 守卫矩阵 | 非归属 `Session not found` 逐字；只读六场景 `session is ended` 逐字（**含 `generateSessionCommitMessage` 拒绝**）；`GIT_NOT_A_REPO`；参数校验 `VALIDATION_ERROR` 逐字 |
| 单测 | T-GDCS2 | 共享仓库与路径边界 | top-level 双通道（前缀 + `git:root` memo）；Worktree 会话豁免；memo 命中不重复 RPC；`PATH_OUT_OF_BOUNDS` |
| 单测 | T-GDCS3 | 三维度编排 | checkpoint 解析为 `fromRef`/`toRef`（`CHECKPOINT_NOT_FOUND`）；base 解析回退链；错误码归一 |
| 单测 | T-GDCS4 | 提交编排 | committer 载荷三态（custom/`commitWithBot` coAuthor/UNSET 无 committer）逐字；`stageAll` 透传；`commitHash`→`commitSha`；返回最新 `SessionGitStatus` |
| 单测 | T-GDCS5 | push/PR 编排 | 前置边界三码（`PR_HEAD_EQUALS_BASE`/`PR_DETACHED_HEAD`/`PR_HEAD_NOT_PUSHED`）；幂等 view-or-create（`created:false` + 既有 open PR）；三来源解析（origin 归一优先）；`sessionPullRequest` open 优先其次最近 |
| 单测 | T-GDCS6 | AI 生成 | 模型回退链（配置 → `currentModelId` → `availableModels` 首个 → `MODEL_UNAVAILABLE`）；`BillingApiKey` **`finally` revoke 断言**（成功/失败/超时均回收）；402/`InsufficientBalanceError` → `INSUFFICIENT_BALANCE`；输出归一（trim/去代码块/长度上限）；只读拒绝 |
| 单测（GraphQL） | T-GDCG1~2 | 权限与错误通道 | 归属/只读矩阵；`SESSION_WRITE_ERROR_WHITELIST` 白名单外遮蔽 `internal error`；写 Mutation 业务失败走 payload 不抛错；`resolvers/index.ts` 无新增类型级 resolver |
| 前端（unit） | T-GDCW1 | preview store | `kind: 'git'` 单例页签 open/activate/close 幂等 |
| 前端 | T-GDCW2 | unified-diff 解析 | hunk 头/双栏行号/上下文行/截断尾部容错/CRLF |
| 前端 | T-GDCW3 | UnifiedDiffView 渲染 | 增删行样式区分（共享常量）、截断提示、二进制提示、空 patch |
| 前端 | T-GDCW4 | 面板交互 | 维度切换即时更新；MM 双分组分侧（点击组带 `staged` 参数）；勾选暂存/取消；交付栏状态机（`stageAll` 缺省/分批提示）；错误码文案；只读禁用 |
| 前端 | T-GDCW5 | 入口与角标 | 非 Git 会话隐藏；`totalCount` 角标（无变更隐藏）；点击开/激活页签 |
| 前端（browser） | T-GDCWB1~2 | 交互与溢出 | 面板真实交互闭环（看变更→暂存→提交→推送→PR 弹窗）；长路径/长 patch 窄视口 `expectNoHorizontalOverflow`（`grid-cols-1`+`min-w-0`+`wrap-anywhere` 三件套） |
| API 集成 | API-GDC\* | 见独立 spec | [[20261209-feat-git-changes-delivery-api-spec.md]] §4（API-GDC1~22） |
| E2E | E2E-GDC1 | 交付黄金路径 | 看变更 → 提交（AI 生成可选）→ 推送闭环（`isolated`） |
| E2E | E2E-GDC2 | 三维度查看 | 未提交/对比基准/单轮变更联动 P0-2（`isolated`） |
| 回归 | 既有全量 | 零回归 | 清理链路 `git:status`/`git:commit` 兼容（`session.test.ts` 删除链路）；`git:check`/`git:worktree:*` 全绿；`DiffView` 消费方（`ContentBlockRenderer`/`ToolCallCard`）零回归；checkpoint-service 重构后全绿；发送/队列/纠偏存量逐字不变 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261209-feat-git-changes-delivery-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准（**零新增持久化集合、零字段变更**——Git 变更总览与 Diff 是派生读模型）；本节只给复用落点与迁移执行顺序：

| 聚合 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `user_commit_settings`（UserCommitSetting） | agent-api | 已有（unique `{userId}`） | 提交身份解析复用 `resolveWorktreeCommitter(userId)`（custom+校验 → 成员身份；`commitWithBot` → bot 共同作者，失败降级仅成员） | 无 |
| `sessioncheckpoints`（SessionCheckpoint） | agent-api（#721） | 已有 | `CHECKPOINT_RANGE` 维度区间锚点**只读复用**（`commitSha`/`turnSeq` 解析为 `fromRef`/`toRef`），零写入 | 无 |
| `ControllerWorkspace.defaultBranch` | agent-api | 已有 | `baseBranch` 解析（存储值 → GitHub API → 候选探测，`workspace-default-branch.ts` 口径） | 无 |
| `CloudHostGithubBinding` / `GitHubInstallation` | agent-api | 已有 | PR 创建仓库定位（三来源解析）与授权快照校验（`repos`） | 无 |
| `BillingApiKey`（scope=session） | admin-api | 已有 | AI 生成提交说明按次临时铸造 + `finally revokeApiKeyById` 即用即销（agent-api 不持久化 secret） | 无 |
| Git 变更清单 / Diff 内容 | — | — | **不落库**（派生读模型，实时取自控制器工作区；`gitTopLevel`/`originUrl` 经 RPC 回执 + memo，不落 Session 模型） | 无 |

**迁移执行顺序**：无迁移（零新增集合/零字段，提案 §4.1 冻结）。实现顺序即 §2 Phase 0→7；`git-root.ts` 抽取（Phase 3）须在 checkpoint-service 全量回归绿后合入。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 两文件与实现双写全等，T-GDCSEQ1 先红后绿）；全量单测 + `pnpm -r run build` + `pnpm --dir apps/agent-web run lint` + `pnpm --dir apps/agent-web run graphql:check` 全绿（servers 包无 lint 脚本，以 `tsc` build 为准）。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-gear**（GitHandler 命令族 + 路由切管；旧平台不下发新命令零行为变化；`git:status`/`git:commit` 新旧载荷兼容——旧 controller-api 载荷无 `baseBranch`/`stageAll`/`committer` 时缺省即存量行为，`isClean`/`commitHash` 回执不变）；
   2. **controller-api**（四命令转发 + 载荷透传 + 结果键；旧 agent-gear 不应答新命令由结果键超时兜底 `CONTROLLER_UNAVAILABLE`，不阻塞）；
   3. **agent-api**（`GitChangesService`/`git-root`/GraphQL + AI 生成；对旧 controller-api/agent-gear 的新命令按 RPC 超时降级提示，读接口空态）；
   4. **agent-web**（入口/面板/交付栏；对旧 agent-api 提前发布会因请求新 GraphQL 字段报错，**必须最后发**）。
3. **无灰度开关**：入口由用户显式操作触发；止损即版本回退（§7.2）。
4. **验证冒烟**：① Git 会话打开「Git 变更」面板，三维度切换清单/差异正确、MM 文件分侧查看；② 勾选暂存/取消暂存即时刷新；③ AI 生成提交说明可编辑后提交，署名（含 bot 共同作者）与 CommitSettings 一致；④ 推送成功 ahead/behind 刷新、非快进提示不覆盖远端、默认分支禁强推；⑤ 创建 PR（App 通道）与查看 PR 外链；gh 回退（本地控制器）闭环；⑥ 只读会话写操作拦截文案正确、AI 生成禁用；⑦ 非 Git 会话入口隐藏；⑧ 会话删除清理链路（`chore: workspace cleanup code stash`）行为不变。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api → controller-api → agent-gear（与发布相反；**前端必须先退**——旧 agent-api 无新 GraphQL 字段，新前端查询会报错）。
- **交叉兼容**：旧 agent-web 无入口即无请求；旧 agent-api 不发新命令（agent-gear 新 handler 闲置零副作用）；旧 controller-api 丢弃新载荷字段（`stageAll` 缺省 `true`、`committer` 缺省不注入 = 存量行为，`git:status` 仍回 `isClean`）；旧 agent-gear 不应答 `git:diff`/`git:stage`/`git:push`/`git:pr` 与增强 `git:status`（结果键超时 → `CONTROLLER_UNAVAILABLE` 提示，不阻塞会话其他功能）。
- **数据兼容**：零新增集合/字段，零数据回滚负担；`worktree-handler.status/commit` 删除仅限 agent-gear 内部（协议面 `isClean`/`commitHash` 兼容，回退旧 agent-gear 即恢复旧实现）。
- **运行期止损**：无独立开关（D13）；如需紧急静默，回退 agent-web 即切断入口（提交/推送/PR 均为用户显式操作，无后台副作用）。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'git-changes'`/`'git-handler'`；commit（含 commitSha）、push（含 ahead/behind）、PR 创建/复用（含 number/source）、AI 生成（含 model/truncatedInput/耗时）`info` 至多一次；stat/diff 细节 `debug`；错误进 `err`；**Diff 内容、提交说明/PR 正文原文、GitHub token / gh 凭据 / 模型网关 Token 零日志**（`REDACT_PATHS` 脱敏红线）。
- **指标口径**（提案 §7.3）：RPC 成功率/耗时分布、diff 截断率、AI 生成成功率与降级原因分布、push 拒绝率、PR 双通道占比与幂等复用率。
- **告警口径**：① `CONTROLLER_UNAVAILABLE` 突增（控制器离线或旧版本未升级）；② AI 生成 `MODEL_UNAVAILABLE`/`INSUFFICIENT_BALANCE` 突增（网关/余额异常）；③ `PUSH_REJECTED_NON_FAST_FORWARD` 突增（协作冲突或分支漂移）；④ `GH_UNAVAILABLE`/`GITHUB_NOT_BOUND` 突增（绑定失效/gh 环境异常）；⑤ `PATH_OUT_OF_BOUNDS`/`PUSH_DEFAULT_BRANCH_BLOCKED` 命中即告警（安全防御触发审计）。
- **不变量看护**：默认分支永不 `--force`（API 无 force 面 + handler 硬禁）；路径永不越出 `worktreePath ?? cwd`；只读六场景逐字拦截（含 AI 生成）；`worktree-handler.commit` 注入面保持关闭（message 永不进 shell 拼接）；trailer 单一来源（UNSET 不误加共同作者）；`BillingApiKey` 即用即销（无 24h Key 堆积）；`git:status`/`git:commit` 存量消费方（会话删除清理）语义零变化。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 512KB 截断、AI 生成 30s、AI 输入预算、RPC 轮询 30×1s、结果键 EX 60、`git:root` memo EX 3600、角标轮询 30s 均取代码常量（提案冻结值，D13）；如后续需运行期调整再按 UPPER_SNAKE_CASE 补 env |
| `CLOUD_HOST_MODEL_BASE_URL` | agent-api | 复用 | `''`（缺省即 `MODEL_UNAVAILABLE` 降级） | AI 生成提交说明的模型网关入口（admin-api `billing-openai` 同源，config/index.ts:68） |
| `MONGODB_URI` / `REDIS_URL` | agent-api / controller-api | 复用 | — | 既有持久化与 `session:command` / `git:*:{requestId}` 结果键 / `git:root:*` memo 通道 |
| `GITHUB_APP_ID` / `GITHUB_APP_PRIVATE_KEY` 等 | agent-api | 复用 | — | GitHub App 通道（`mintRepoToken` 既有配置面） |
| `OTEL_*` | 全部 | 复用 | — | 可观测性导出（未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 零外发） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `git-handler.ts`（81 行）仅 `check()`（:22-65，`GitCheckResult` :6-14 含 `topLevel?` :12）/`init()`（:67-78）；`exec` shell 字符串 + `{cwd}`（:24/:33-35/:69-70）无转义；**无 execFile/argv 先例、无 numstat/diff/二进制探测 helper**（全仓 `numstat` 仅文档命中）→ 新命令族执行面全部新建（D1） |
| F2 | `worktree-handler.ts`（396 行）：`status()`（:373-381）`git status --porcelain` → `{isClean}`（`GitStatusResult` :125-128）；`commit()`（:383-394）`git add -A` + `git commit -m "${message}"` **message 双引号插值未转义（注入面 :387）**，hash 解析 `/\[[\w\/]+ ([a-f0-9]+)\]/`（:389）；`GitCommitResult`（:130-134）`{success, commitHash?, error?}`；`WorktreeCommitter`（:42-47）`{name, email, coAuthorName?, coAuthorEmail?}`；生命周期方法 `add`/`configureCoAuthor`/`list`/`remove`（:143-171/:212-238/:330-354/:356-371）保留 |
| F3 | co-author 机制：`renderCoAuthorHook()`（worktree-handler :55-71）运行时生成 `prepare-commit-msg` hook，读 `git config --get zag.coAuthorName/Email`（:61-62）、`grep -qF` 去重（:65）、`git interpret-trailers --in-place --trailer`（:66-67）；config 写入/清除（`applyWorktreeCoAuthor` :260-294 / `clearWorktreeCoAuthor` :302-328）→ **`git -c zag.coAuthorName=…` 可覆盖 hook 读取值**；另有全局变体 `github/commit-identity.ts`（`MANAGED_HOOK_NAME` :38） |
| F4 | `socketio-client.ts`（2287 行）：`git:status`/`git:commit` 路由 `worktreeHandler.status/commit`（:1943-1951）——**迁移点**；`git:*` 分发模式（:1869-1961，`socket.on('<op>')` → `emit('<op>:result', {requestId, ...})`）；载荷接口块 :344-430（`GitStatusPayload` :393-396 仅 `{requestId, path}`、`GitCommitPayload` :398-402 仅 `{requestId, path, message}`）；`GitWorktreeAddPayload.committer`（:367-375）既有白名单形状 |
| F5 | `checkpoint-handler.ts`（700 行）纪律与 plumbing 复用面：`execGit`（:684-698）+ `shellQuote`（:77-80）；路径边界 `isWithin`（:86-89）/`resolveBoundary`（:582-590）/`safeRealpathBoundary`（:601-608）；临时索引 `createTempIndex`（:640-643）+ `GIT_INDEX_FILE` 注入；`buildDiskTree`（:412-430，CHECKPOINT_RANGE 终点树机制）；`parseNameStatus`（:669-681）；`listUntracked`（:467-471，`ls-files -o -z --exclude-standard`）；`-c` config 覆盖先例 `ZAG_COMMITTER`（:24） |
| F6 | controller-api 中继：`session-command.ts` `dispatchCommand`（:189-322；`git:status` :292-293、`git:commit` :294-295、`git:checkpoint:*` :296-320）；`SessionCommandPayload.committer` 白名单（:71-78，注释 :70「仅此白名单字段」）；`worktree-service.ts` `emitToController`（:20-30）+ `handleStatus`/`handleCommit`（:88-94）+ 结果键 `redis.set(..., 'EX', 60)`（:106-114，checkpoint :128-153 同款）；`socketio.ts` 结果受理块 :922-1041（`git:status:result` :1023-1026、`git:commit:result` :1028-1031） |
| F7 | RPC 链路：agent-api `publish('session:command')`（`middleware/publish.ts:13-15` 注入 `_meta.traceparent`）→ controller-api `dispatchCommand` → socket 定向 emit → `<op>:result` → 结果键 EX 60 → agent-api 轮询（`checkpoint-service.waitForResult` :709-724，`RPC_POLL_INTERVAL_MS=1_000`/`RPC_POLL_ATTEMPTS=30` :19-20；inline 30×1s 先例 `session.ts:735-753`/`:1644-1653`） |
| F8 | 提交身份：`commit-settings-service.ts` `ResolvedWorktreeCommitter`（:28-33）`{name, email, coAuthorName?, coAuthorEmail?}`、`resolveWorktreeCommitter(userId)`（:152-175）（custom+校验 → 成员身份；`commitWithBot` → `githubService.resolveAppBotIdentity()`（github.ts :803-838）bot 共同作者，失败降级仅成员）；`UserCommitSetting`（`models/user-commit-setting.ts`，unique `{userId}` :44）；与 `git:worktree:add` committer 载荷同源（session.ts:720-732） |
| F9 | GitHub 面：`github.ts` `mintRepoToken`（:577-616，**`pull_requests: 'write'` :604**，进程内缓存 `repoTokenCache` :55）；`createRepoScopedToken`（:502-526）/`createRepoScopedTokenForUser`（:532-553）；`getRepoDefaultBranch`（:618-633）；`resolveRepoAccount`（:692-704，`repo not authorized`）；REST helper 先例 `createIssueComment`（:671-690）/`githubHeaders`（:706-712）；**无 PR 创建代码、无 `normalizeOriginToRepoFullName`**（仅文档命中）；`findBoundRepoFullName` 私有于 `workspace-default-branch.ts`（:28-45）；`GitHubInstallation.repos` 授权快照（`models/github-installation.ts` :3-23）；`CloudHostGithubBinding`（`models/cloud-host-github-binding.ts`，unique `{controllerId, repoFullName}`） |
| F10 | base 分支解析：`workspace-default-branch.ts` `resolveWorkspaceDefaultBranch`（:60-108）：`ControllerWorkspace.defaultBranch`（:71）→ 绑定仓库 GitHub API `default_branch`（:73-79 + backfill :47-53）→ 候选探测 `['main','master','release']`（:90-98）→ null；`DEFAULT_BRANCH_CANDIDATES` :9 |
| F11 | 守卫与写路径：`session.ts` `assertSessionWritable`（:338-342）→ `assertControllerWritable`（:345-351，逐字 `'session is ended'` :350）；只读六场景 `resolveReadOnlyReason`（:377-441，`SessionReadOnlyReason` :179-185）；归属 `actorFilter`（`workspace-context.ts:84-86`）；**会话删除清理链 `delete()`（:1634-1696）消费 `git:status.isClean` 与 `git:commit`（`'chore: workspace cleanup code stash'` :1663）——路由迁移兼容面**；`Session` 模型 `cwd`/`worktreePath`/`worktreeBranch`/`currentModelId`（`models/session.ts` :26-35） |
| F12 | 计费与模型网关：`billing-client.ts` `createSessionApiKey`（:405-423，scope=session TTL 24h）/`revokeApiKeyById`（:441-446）/`InsufficientBalanceError`（:153-160，code `INSUFFICIENT_BALANCE`）；铸造先例 `gateway-provider-assembly.ts:119-133`；**agent-api 现无服务端 chat-completions 调用**（`llm-api.ts` 仅模型目录：`new OpenAI` :90、`fetchModelCatalog` :65-78）；网关 = admin-api `billing-openai`（契约 `contracts/billing-openai.openapi.yaml`）；agent-api 网关地址 config `cloudHostModelBaseUrl`（`config/index.ts:68`，`CLOUD_HOST_MODEL_BASE_URL`） |
| F13 | GraphQL 面：`contracts/agent-session.graphql` `type Query`（:908）/`type Mutation`（:955）现无本特性任何符号（grep 确认）；`schemas/session.ts`（811 行，`extend type Query` :710 / `extend type Mutation` :745）；`resolvers/session.ts` `SESSION_WRITE_ERROR_WHITELIST`（:34）、错误透传 `mapCheckpointError`（:37-48，`extensions.code` + 白名单外遮蔽 `internal error`）、`sendSessionMessage` resolver（:738-784）；契约双写守卫 `schemas/session.test.ts`（读 `../../contracts/agent-session.graphql` :19-22，枚举/字段/签名比对 :51-213）；backend-rules「resolver 合并清单陷阱」 |
| F14 | 前端页签与 Diff：`stores/preview.ts` `PreviewTab = PreviewFileTab \| PreviewReviewTab`（:14-31）、action union（:46-50）、`reduceTabs`（:61-146）、`getPreviewStore`（:204）；`PreviewTabBar` `data-tab-kind`（:40）锚点先例；`DiffView.tsx` props `{oldText?, newText, filePath?, inline?}`（:8-13）+ `lib/diff.ts` `diff@9`（`computeDiff` :45、截断 :76-78）+ 行样式（:32-38）+ 400 行高亮降级（:66-67），消费方 `ContentBlockRenderer.tsx:149-150`/`ToolCallCard.tsx:105-108`（**不可改**） |
| F15 | 前端入口与面板：`SessionHeader.tsx`（734 行）桌面工具栏 `session-header-toolbar`（:512，能力按钮+计数角标 :513-526 先例）、移动溢出菜单（:382）；`PreviewPane.tsx` per-kind 分发（file :82-91 / review :92-96）+ 懒加载 seam（:179-194）+ diff 上游文本直渲（:124）；imperative 打开先例 `getPreviewStore(id).openReview`（`SessionView.tsx:451`）；`ConfirmDialog`（`confirmDisabled` :22）；sonner `toast.error(..., {description})` 先例（`SessionView.tsx:1261-1263`）；`useSessionStream.ts` switch（:52-79，`checkpoint:changed` no-op :72-74——SessionView 自持 EventSource） |
| F16 | 测试基建：tests/api fake controller `git:*` 应答样板（`worktree.test.ts:63-131`）、`registerFakeController`（`session.test.ts:169-212`）、`FakeController` 延迟变体（`session-queue.test.ts:180-270`）、`openSse`（`acp-baseline-fix.test.ts:160-192`）、`watchRedis`（`session-experience-support.ts:402-445`）、只读夹具（`session-readonly.test.ts:347-405`/`:51-108`）、`createFrontUser`（`support/front-users.ts:117-150`）；mock GitHub（`tests/api/src/mock-github-server.ts`，`GITHUB_API_BASE`）；前端 `src/test/browser/`（`renderWithProviders` :43、`VIEWPORTS` :12-18、`expectNoHorizontalOverflow` :37-48） |
| F17 | migrations 现最大编号 **036**（`036-session-checkpoints.ts`）；本特性零新增集合/字段（提案 §4.1）→ **零迁移**；`SessionCheckpoint`（#721）`commitSha`/`treeSha`/`turnSeq` 是 CHECKPOINT_RANGE 区间锚点（`models/session-checkpoint.ts`） |
| F18 | 测试编号空间：`T-GDC*`/`API-GDC*`/`E2E-GDC*` 全仓检索无冲突（`T-GC*`/`T-GD*` 分别被 `20261021-feat-github-workload`/`20261126-feat-gateway-mcp-endpoint` 计划占用，故取 GDC）；tests/api 惯例 `it('API-XXn: …')` + 计划文档镜像编号；E2E `isolated`/`serial` project 划分与 `@smoke` 不扩充口径（tests/e2e/AGENTS.md） |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | `GitHandler` 内建 `execGitFile(file, args[], opts)`（`execFile` + promisify，cwd 固定校验后工作区根，`maxBuffer` 上限）为新命令族唯一执行出口；**不改 `checkpoint-handler.execGit`**（shell 串既有纪律，零回归优先）；**`git:status`/`git:commit` 路由统一切管 `GitHandler`，`worktree-handler.status/commit` 删除退役**（方法与对应单测同步移除，**存量 `commit -m "${message}"` 注入面随删除关闭**），回执兼容 `isClean`/`commitHash`/`stageAll` 缺省 `true`（清理链路 `chore: workspace cleanup code stash` 零改动） | F1/F2/F4/F11；提案 §3.2 存量路由迁移、D1/D2；关闭注入面需删除而非闲置 |
| D2 | committer 注入：载荷 `committer` 复用 `SessionCommandPayload.committer` 白名单形状 `{name, email, coAuthorName?, coAuthorEmail?}`（F6 :71-78 逐字，**不引入 `coAuthorTrailer` 异形字段**）；`GitHandler.commit` 以子进程 env 注入 `GIT_AUTHOR_*`/`GIT_COMMITTER_*`，`Co-authored-by` trailer 由 GitHandler 按 `coAuthorName/coAuthorEmail` 格式化并 `grep -qF` 同口径去重追加，**并以 `git -c zag.coAuthorName=… -c zag.coAuthorEmail=…` 显式覆盖 worktree hook config 读取值**（载荷缺省即置空）→ trailer 单一来源、UNSET 不误加 | F3/F8；提案 §3.2 要点、D9 |
| D3 | diff 口径细节（全 `execFile` argv）：`WORKING_TREE` = `git diff HEAD` + untracked 并入，unborn HEAD 退化空树 `4b825dc642cb6eb9a060e54bf8d69288fbee4904`；`VS_BASE` 两步 `execFile`（`merge-base <baseRef> HEAD` → `diff <mb> HEAD`，不使用 shell 替换/三点语法），`baseRef` 回退 `refs/remotes/origin/<baseBranch>`，均无回执 `BASE_REF_NOT_FOUND`；`CHECKPOINT_RANGE` 服务端解析快照 `commitSha` 作 `fromRef`/`toRef` 下发，`toRef` 缺省以临时索引建当前磁盘树（复用 `buildDiskTree` 机制）；stat `--numstat -z`（`-\t-` 归一 `binary:true` + null 计数）；MM 文件 `staged` 三态（`--cached`/`diff`/`diff HEAD`）；单文件 patch 512KB 截断；untracked 先 `stat` + NUL 嗅探（超限/二进制不出 patch） | 提案 §3.2 diff 口径 / D3/D8；F5 |
| D4 | `git:status`/`git:commit` additive 扩展口径：status 回执在 `isClean` 之上增 `currentBranch`/`baseBranch`/`ahead`/`behind`/`gitTopLevel`/`originUrl`/三清单（ahead/behind 基于 `baseRef` 与 `HEAD` 的 `rev-list --left-right --count`，与 VS_BASE 同源口径）；commit 请求增 `stageAll?`（缺省 `true`）与 `committer?`，回执沿用 `commitHash`（GraphQL 层单点映射 `commitSha`，与 `SessionCheckpoint.commitSha` 命名对齐） | 提案 §3.2/D2/D12；F2/F11 |
| D5 | agent-api 编排唯一入口 `GitChangesService`（`services/git-changes-service.ts`）：守卫矩阵按「归属 → 只读六场景（**含 `generateSessionCommitMessage`**）→ 非 Git → 共享仓库 → 路径边界 → 参数校验 → 默认分支防强推」顺序执行；RPC 统一 `publish('session:command')` + `waitForResult`（30×1s，`checkpoint-service` 同口径）；错误码归一入 `GitErrorCode`（payload 通道） | 提案 §5.6/§3.6/§3.5；F7/F11 |
| D6 | 共享仓库守卫复用：把 `checkpoint-service` 的 `resolveGitRoot`（:660-677，memo `git:root:{controllerId}:{path}` EX 3600）与共享判定（`assertSharedRepoFree` :620-644 + `pathsOverlap` :655-658）抽为 `services/git-root.ts` 公共 helper（通用化 `assertGitWriteTargetFree`），`CheckpointService` 与 `GitChangesService` 共用；checkpoint 行为零变化（既有断言回归护航），重构收口单一来源 | 提案 §3.6「复用 P0-2 resolveGitRoot 口径 + memo」；F11 |
| D7 | PR 三来源解析与双通道落点：`github.ts` 新增 `normalizeOriginToRepoFullName`（origin 归一）与 PR REST 方法（`createPullRequest`/`findOpenPullRequest`/`listRecentPullRequest`，仿 `createIssueComment` 先例，经 `createRepoScopedToken`（已含 `pull_requests: write`））；`resolveRepoFullNameForSession` 编排三来源（originUrl 归一 → 授权快照 → `CloudHostGithubBinding`（`findBoundRepoFullName` 提为导出））；均未命中 → `git:pr` gh 回退；双通道均不可用 → `GITHUB_NOT_BOUND`/`GH_UNAVAILABLE` | 提案 §5.4（D4 决策）；F9 |
| D8 | PR 前置边界与幂等：创建前校验先行 `PR_HEAD_EQUALS_BASE`（当前分支 == baseBranch）/ `PR_DETACHED_HEAD` / `PR_HEAD_NOT_PUSHED`（无 upstream 且远端无分支，**不做隐式自动 push**）；view-or-create **只认 open PR**（`GET .../pulls?head=<owner>:<branch>&state=open`）→ 命中 `created: false` + 既有 PR 事实；`sessionPullRequest` open 优先、无 open 取最近 closed/merged（`state=all` 按 updated） | 提案 §5.4 |
| D9 | AI 生成调用面：**agent-api 首个服务端补全调用**，扩展 `llm-api.ts` 既有 OpenAI SDK 实例（:90）新增 `chatCompletion` helper（baseUrl 取 `config.cloudHostModelBaseUrl`（F12），缺省/失败 → `MODEL_UNAVAILABLE`），不新建第三份客户端；`BillingApiKey` 按次临时铸造（`gateway-provider-assembly.ts:119-133` 同口径）+ **`finally revokeApiKeyById` 即用即销**（成功/失败/超时均回收）；模型回退链（配置模型 → `Session.currentModelId` → `availableModels` 首个 → `MODEL_UNAVAILABLE`）；402/`InsufficientBalanceError` → `INSUFFICIENT_BALANCE`；30s 超时预算；输入 = diff stat 全量 + patch 截断至预算（`truncatedInput` 标注）；输出归一（trim/去包裹代码块/长度上限）；**纳入 `assertSessionWritable`**（只读会话禁用防计费滥用与 Key 泄漏） | 提案 §5.5/D5；F12 |
| D10 | controller-api 转发扩展落点：`dispatchCommand` 增 `git:diff`/`git:stage`/`git:push`/`git:pr` 四分支 + `git:status`/`git:commit` 载荷透传（`baseBranch`/`stageAll`/`committer`，`SessionCommandPayload` 白名单加性扩展仍封闭）；`worktree-service.ts` 增四 handler + 结果键（`emitToController` + `redis.set('EX', 60)` 同款）；`socketio.ts` 受理块（:922-1041）增四个 `:result` 注册；**不新建 relay 文件**（单一 Git RPC 出口） | 提案 §2.3/§3.2；F6 |
| D11 | 前端渲染与页签：新增 `UnifiedDiffView`（`lib/unified-diff.ts` 解析器）**不改 `DiffView` 语义**；行样式类提取 `lib/diff-styles.ts` 共享常量（`DiffView` 改引常量行为零变化、防两处漂移）；preview store 增 `kind: 'git'` 单例页签（`openGit` 幂等）；`SessionHeader` 入口落桌面工具栏 + 移动溢出菜单；MM 文件双分组按 `staged` 参数分侧查看（点击 staged 组 → `staged: true`） | 提案 §5.7/D11；F14/F15 |
| D12 | 刷新一致性与降级：写 Mutation 返回最新 `SessionGitStatus` 原子刷新（`StageGitFilesPayload.status` 等）；入口角标 30s 低频轮询 + 窗口聚焦/操作后刷新；**无新增 SSE 通道**（提案 D7）；非 Git 会话入口隐藏；只读会话写操作禁用 + 原因提示；旧控制器 RPC 超时按 `CONTROLLER_UNAVAILABLE` 提示 | 提案 §5.7/D7 |
| D13 | 阈值常量零新增 env：512KB、AI 30s、AI 输入预算、RPC 30×1s、结果键 EX 60、`git:root` memo EX 3600、角标轮询 30s 全取代码常量（提案冻结值）；模型网关地址**复用 `CLOUD_HOST_MODEL_BASE_URL`**（F12），不新增环境变量 | 提案 §6.2/§7.1；同 #720/#721 D15 先例 |
| D14 | 契约落点**两文件 + 双写守卫**：`agent-session.graphql`（§3.1 全量）+ `agent-session-websocket.md`（§3.20-3.23 增强 + 四新事件 + 结果键表）；**无 `mcp-forward-redis.md`/openapi 变更**（零新增 pub/sub 频道、零新增 SSE 通道，提案 §3.3/§3.4）；`schemas/session.test.ts` 双写守卫扩展先红 | 提案 §3；F13 |
| D15 | GraphQL 错误通道：写 Mutation 业务失败一律 payload（`success`/`code`/`error`）**不抛 GraphQL 错误**（`NOTHING_TO_COMMIT`/`PUSH_*`/`PR_*`/`MODEL_*`/`INSUFFICIENT_BALANCE`/`VALIDATION_ERROR` 等）；守卫类走抛错通道（`Session not found`/`session is ended` 逐字，`SESSION_WRITE_ERROR_WHITELIST` 白名单外遮蔽 `internal error`，`mapCheckpointError` 同构） | 提案 §3.5；F13 |
| D16 | 前端交付栏口径：缺省「暂存内容 + 未暂存一并提交」（`stageAll: true`）；文件树存在勾选暂存动作时提示分批口径（`stageAll: false` 仅提交已暂存）；AI 生成仅建议稿可编辑、失败保留输入框既有内容；创建 PR 弹窗复用 `Dialog` 范式 + 前置边界错误内联提示；错误码文案常量表单源（`lib/git-error-messages.ts`，提案 §3.5 逐字） | 提案 §5.7；PRD 功能点 3/5 |

### 8.3 PR #735 复审结论承接

PR #735 复审结论 **Approved**（2026-12-09，审核人 Deliay）：上一轮 10 项评审意见已在 commit `1e8bff8d` 全部闭环——① `git:status`/`git:commit` 路由切管 `GitHandler` 消除注入面（→ D1/T-GDCB1）；② `committer` 复用既有形状 + `git -c zag.coAuthor*` 覆盖（→ D2/T-GDCH6）；③ `UnifiedDiffView` 承接 patch 渲染、`DiffView` 零回归（→ D11/T-GDCW3）；④ `generateSessionCommitMessage` 纳入写守卫 + 模型回退链 + `BillingApiKey` 即用即销 + `INSUFFICIENT_BALANCE`（→ D9/T-GDCS6）；⑤ VS_BASE 两步 execFile + `origin/<base>` 回退、unborn HEAD 空树退化、MM `staged` 分侧、untracked 预探测（→ D3/T-GDCH3/4）；⑥ `originUrl`/`gitTopLevel` 透传、PR 三来源与前置边界（`PR_HEAD_EQUALS_BASE`/`PR_DETACHED_HEAD`/`PR_HEAD_NOT_PUSHED`）、`PushBranchPayload` 失败态可空、`controller-api` 模块落位（→ D4/D7/D8/D10）。评审确认提案已达作为下游 `contracts/` 更新与实现方案拆解**唯一输入口径**的标准——本计划无需打回或追加整改，按提案冻结口径直接拆解（对应关系即上表）。

## 9. 命令参考

```bash
# 单测（先红后绿）
pnpm --dir packages/agent-controller test -- --run src/git-handler.test.ts
pnpm --dir packages/agent-controller test -- --run src/socketio-client.test.ts
pnpm --dir servers/controller-api test -- --run src/services/session-command.test.ts
pnpm --dir servers/agent-api test -- --run src/services/git-changes-service.test.ts
pnpm --dir servers/agent-api test -- --run src/services/git-root.test.ts

# 全量单测 / 构建（servers 包无 lint 脚本，以 tsc 为准）
pnpm -r test && pnpm -r run build

# 前端契约与测试（apps/agent-web）
pnpm --dir apps/agent-web run graphql:codegen   # 契约变更后重新生成
pnpm --dir apps/agent-web run graphql:check     # 契约一致性门禁
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web test                  # unit + browser
pnpm --dir apps/agent-web run test:browser      # 仅 L2 真实浏览器

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<uri> REDIS_URL=<uri> GITHUB_API_BASE=<mock-github 地址> \
pnpm --dir tests/api test -- run src/agent-api/session-git-changes.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:isolated
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 注入面复开（message/路径/修订名拼接进 shell） | `execGitFile` 唯一出口 + argv 逐字断言（T-GDCH1）+ api-spec §5 载荷红线；`worktree-handler.commit` 删除（D1）不留闲置注入面 |
| R2 | 路由迁移破坏会话删除清理链路（`isClean`/`commitHash` 消费方） | 兼容口径 D4 + T-GDCB1 + API-GDC21 专项断言；发版顺序 agent-gear 先行（§7.1） |
| R3 | trailer 双注入/误加（worktree hook 残留 `zag.coAuthor*` 导致 UNSET 仍加共同作者） | `-c zag.coAuthor*` 覆盖 + `grep -qF` 去重（D2）；T-GDCH6 UNSET/双跑断言 |
| R4 | MM 文件分侧错乱（暂存/未暂存差异看串） | `staged` 三态口径（D3）+ T-GDCH3 + API-GDC3 载荷断言 |
| R5 | 大 Diff 传输放大 / 超大 untracked 读爆内存 | 512KB 截断 + untracked 前置 stat/NUL 嗅探（D3）；T-GDCH4 |
| R6 | 默认分支强推防御绕过 | API 无 force 面 + handler 硬禁（提案约束）；T-GDCH7 + API-GDC14 载荷级断言 |
| R7 | PR 重复创建 / 前置边界漏判（422 head invalid 后置报错） | 幂等 view-or-create + 三码先行（D8）；T-GDCS5 + API-GDC17/18 |
| R8 | AI 生成 `BillingApiKey` 泄漏（每次点击堆积 24h 活跃 Key） | 按次铸造 + `finally` revoke（D9）；T-GDCS6 成功/失败/超时三态 revoke 断言 + API-GDC11 |
| R9 | fake controller 秒回掩盖竞态（RPC 超时、慢应答） | fake 延迟/不应答变体（api-spec §2.3）；时序类用例复跑确认非假绿/假红（Test Pitfalls） |
| R10 | `DiffView` 存量回归（`ContentBlockRenderer`/`ToolCallCard` 消费方） | `DiffView` 零语义改动（仅样式常量提取，D11）+ 既有测试全绿回归行 |
| R11 | 路径穿越/符号链接逃逸（stage/diff 越界破坏用户目录外文件） | 形态校验（拒绝对路径/`..`）+ 逐路径 `realpath` 边界（D3/F5）；T-GDCH5 + api-spec §5 红线 |
| R12 | origin 归一误判（SSH URL/大小写/`.git` 后缀）导致走错 PR 通道 | `normalizeOriginToRepoFullName` 单测 + API-GDC16 多 URL 形态断言 |

回滚：版本回退与交叉兼容见 §7.2；零数据回滚负担（§6）。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 两文件落地：GraphQL 三枚举 + 十类型 + 3 Query/5 Mutation、WS `git:status`/`git:commit` 增强 + `git:diff`/`git:stage`/`git:push`/`git:pr` 四事件 + 结果键表；双写守卫 T-GDCSEQ1 先红后绿；**PR #735 复审 10 项闭环点已在 §8.3 逐项承接**）。
- [ ] 功能点 1（Git 变更总览面板）验收逐条过：入口+角标、三维度切换即时生效、staged/unstaged/untracked 分组与变更类型标记、对比基准分支 ahead/behind、单轮变更快照选择联动 P0-2、单文件差异与截断提示。
- [ ] 功能点 2（暂存/取消暂存）验收逐条过：单文件操作即时刷新；不可写会话禁用并提示。
- [ ] 功能点 3（一键提交）验收逐条过：AI 生成可编辑后提交；提交人设置（含机器人共同作者）正确应用；`stageAll` 两口径；提交后清单/角标/分支状态即时刷新；无变更不产生空提交（`NOTHING_TO_COMMIT` 提示）。
- [ ] 功能点 4（一键推送）验收逐条过：成功后 ahead/behind 刷新；无新提交提示；非快进拒绝提示不覆盖远端；默认分支禁止强推。
- [ ] 功能点 5（创建/查看 PR）验收逐条过：创建成功展示编号与跳转；分支已有 PR 显示「查看 PR #编号」不重复创建；未绑定 GitHub 提示替代指引；云电脑（App 通道）与本地控制器（gh 回退）双环境闭环。
- [ ] 安全约束逐条过：`execFile` 参数数组无 shell 注入（含注入载荷用例）；路径不越出 `worktreePath ?? cwd`；只读六场景逐字拦截（**含 AI 生成禁用**）；PR 前置边界三码文案；`BillingApiKey` 即用即销。
- [ ] TDD 全链路覆盖（§5 矩阵：契约/执行侧/中继/编排/GraphQL/前端均有红-绿记录）；API 测试通过（API-GDC1~22，细则见 api-spec）；E2E 通过（E2E-GDC1/2）；既有套件全绿为零回归证明。
- [ ] 领域模型同步完成（§4.2 按代码事实核对回写 5 文件）；`contracts/` 与 `docs/knowledges/domain/` 同步更新（Issue #722 验收标准）。
- [ ] 上线单就绪（§7 发布顺序/回滚交叉兼容/监控告警/环境变量核对）；日志脱敏红线核对（Diff 内容与提交说明/PR 正文原文、token 零日志）；全量单测 + build + graphql:check + 前端 lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261209-feat-git-changes-delivery.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 D1-D12、非功能 §7、模块落位 §8、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261209-git-changes-delivery.md]]（功能点 1~5、验收标准、异常与边界 §3.5）
- 独立测试 spec：[[20261209-feat-git-changes-delivery-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#722](https://github.com/Deliay/z-agent-gear/issues/722)（父方案 [#718](https://github.com/Deliay/z-agent-gear/issues/718)、参考调研 [#616](https://github.com/Deliay/z-agent-gear/issues/616)、联动 [#515](https://github.com/Deliay/z-agent-gear/issues/515)）；主 PR：[Deliay/z-agent-gear#735](https://github.com/Deliay/z-agent-gear/pull/735)（`feature/20261209-git-changes-delivery` → `main`）
- 关联 Contract：`contracts/agent-session.graphql`（修改）、`contracts/agent-session-websocket.md`（修改）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`A0-GitHub集成/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261208-feat-git-checkpoint-revert.md`（P0-2：`resolveGitRoot`/守卫/结果键/RPC 轮询先例）、`20260523-feat-git-worktree-support.md`（`git:worktree:*` 命令族先例）、`tests/api/src/agent-api/worktree.test.ts`（fake `git:*` 应答样板）、`tests/api/src/agent-api/session-queue.test.ts`（FakeController 变体样板）
