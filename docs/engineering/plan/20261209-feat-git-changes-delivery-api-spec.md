---
description: 会话内 Git 变更总览与一键交付闭环（#722）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖三维度 Diff 与状态查询（API-GDC1~6）、暂存与提交含身份注入与 AI 生成（API-GDC7~11）、推送与默认分支防强推（API-GDC12~14）、PR 双通道与幂等（API-GDC15~19）、守卫矩阵（API-GDC20）、校验与零回归（API-GDC21~22）
type: Permanent
---

# 会话内 Git 变更总览与一键交付闭环 - API 集成测试 Spec（spec-git-changes-delivery-api）

**功能名称**: 会话内 Git 变更总览与一键交付闭环（Issue #722）
**关联 PRD**: [[../../product/draft/20261209-git-changes-delivery.md]]
**关联实现计划**: [[20261209-feat-git-changes-delivery.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-git-changes-delivery`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`A0-GitHub集成/00-上下文概览.md`、`30-控制器/00-上下文概览.md`）

> 本 spec 是 [[20261209-feat-git-changes-delivery.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/session-git-changes.test.ts`（fake controller 与 mock GitHub 扩展见实现计划 §3.5）落地全部用例。
> 契约口径以 [[../proposals/20261209-feat-git-changes-delivery.md]] §3 与 `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md` 为准（错误码、枚举取值与文案**逐字**断言；`PushBranchPayload` 前置失败态字段可空不造兜底值；`git:commit` 回执沿用 `commitHash`）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| Git 状态与三维度 Diff | GraphQL `sessionGitStatus` / `sessionGitDiff` → `git:status`/`git:diff` RPC（fake 应答） | 功能点 1（三维度变更总览） |
| 暂存 / 取消暂存 | `stageSessionGitFiles` → `git:stage` RPC + 返回最新状态 | 功能点 2 |
| 一键提交（身份注入 + AI 生成） | `commitSessionChanges` → `git:commit` RPC（committer 载荷）；`generateSessionCommitMessage` → 模型网关（billing-openai）+ `BillingApiKey` 铸造/吊销 | 功能点 3 |
| 一键推送 | `pushSessionBranch` → `git:push` RPC（无 force 面） | 功能点 4 |
| PR 创建 / 查看双通道 | `createSessionPullRequest` / `sessionPullRequest` → GitHub App REST（mock-github）或 `git:pr` RPC（gh 回退） | 功能点 5 |
| 守卫矩阵与鉴权 | 全部 Query/Mutation 前置检查（归属 / 只读六场景 / 共享仓库 / 路径边界 / 参数校验） | PRD §4.2 安全性、多租户隔离 |
| 既有回归面 | `session.test.ts`（会话删除清理链路 `git:status`/`git:commit`）、`worktree.test.ts`（`git:worktree:*`/`git:check`）全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（入口角标、面板维度切换、MM 分侧点击、交付栏状态机、PR 弹窗）——由前端单测 `T-GDCW*` / browser `T-GDCWB*` 与 E2E `E2E-GDC1/2` 覆盖（实现计划 §5）。
- `GitHandler` 的 Git 命令内部行为（argv 形态、trailer 注入、空树退化、截断细节）——`packages/agent-controller` 单测 `T-GDCH*` 覆盖；本 spec 断言到 Socket.IO 事件载荷、GraphQL 响应与 Mongo/Redis 为止。
- AI 生成的 prompt 拼装与输出归一化细节——单测 `T-GDCS6` 覆盖；本 spec 断言调用链（Key 铸造/吊销、错误映射、载荷）与返回字段。
- 真实 GitHub API 与真实 `gh` 行为——mock-github-server 忠实复现约束（含 422 head invalid）；真实环境验证列上线单冒烟（实现计划 §7.1）。
- 应用内 PR Review 浏览（#515）、强推/rebase 等操作面、跨会话聚合（提案 §1.3 范围外）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
GITHUB_API_BASE=<mock-github-server 地址（默认 http://localhost:19418）> \
pnpm --dir tests/api test
# 或定位执行：vitest run src/agent-api/session-git-changes.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`sessionGitStatus` / `sessionGitDiff` / `sessionPullRequest` / 5 个 Mutation） |
| `CONTROLLER_API_URL` | 必需 | fake controller Socket.IO 注册与 `git:*` 收发 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错，`front-users.ts` 口径） |
| `MONGODB_URI` | **核心用例必需** | `user_commit_settings`/`sessioncheckpoints`/`githubinstallations`/`cloudhostgithubbindings` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅纯 API 断言用例可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | `git:*:{requestId}` 结果键、`git:root:*` memo 断言（`watchRedis` 先例） |
| `GITHUB_API_BASE` | PR 通道用例必需 | agent-api GitHub REST 指向 `mock-github-server`（`tests/api/src/mock-github-server.ts`）；缺省时 App 通道用例显式 skip 并标注 |
| `CLOUD_HOST_MODEL_BASE_URL` | AI 生成用例必需 | 模型网关入口指向 mock（chat-completions canned 响应）；缺省时 AI 生成用例断言 `MODEL_UNAVAILABLE` 降级分支并标注 |
| — | — | 无 K8s/HARNESS_ENABLED 依赖；无新增运行时开关（实现计划 D13） |

### 2.3 fake controller / mock 服务应答清单（新增/扩展）

| 命令/事件 | 应答 | 断言用途 |
|---|---|---|
| `git:status`（定向下行） | `git:status:result`（canned 增强回执：`isClean`/`currentBranch`/`baseBranch`/`ahead`/`behind`/`gitTopLevel`/`originUrl`/`staged[]`/`unstaged[]`/`untracked[]`；变体：非 Git（`isGitRepo:false` 语义经 `isClean`+空清单）、无 origin（`originUrl:null`）、非 clean） | 状态与角标断言（API-GDC1/2）、提交/暂存后原子刷新断言 |
| `git:diff`（定向下行） | `git:diff:result`（canned `files[]`（numstat 归一）/`patch`/`truncated`/`sizeBytes`；变体：binary 条目、512KB 截断、`BASE_REF_NOT_FOUND`、`DIFF_UNAVAILABLE` 失败、不应答（超时））；**应答前断言收到的载荷 `{path, scope, filePath?, staged?, baseBranch?, fromRef?, toRef?}` 逐字** | 三维度与截断断言（API-GDC3~6） |
| `git:stage`（定向下行） | `git:stage:result {success, error?, code?}`；载荷捕获断言 `paths[]`/`staged` 透传 | 暂存断言（API-GDC7/8） |
| `git:commit`（定向下行） | `git:commit:result {success, commitHash}`（canned sha）；失败变体 `success:false, code: NOTHING_TO_COMMIT`；**载荷捕获断言 `message`/`stageAll`（缺省 `true`）/`committer` 形状逐字**（custom/`commitWithBot`/UNSET 三态） | 提交与身份断言（API-GDC9/10） |
| `git:push`（定向下行） | `git:push:result {success, branch, remote, ahead, behind}`；变体：`NOTHING_TO_PUSH`/`PUSH_REJECTED_NON_FAST_FORWARD`/`PUSH_DEFAULT_BRANCH_BLOCKED`（`success:false` + code）；**载荷断言无 `force` 字段** | 推送断言（API-GDC12~14） |
| `git:pr`（定向下行，gh 回退） | `git:pr:result {success, number?, url?, title?, state?, draft?, baseBranch?, headBranch?, existed, code?, error?}`（view 逐字回传；create 尽可能回传）；变体：`GH_UNAVAILABLE`；载荷捕获断言 `action`/`title`/`body`/`baseBranch`/`draft` 透传 | gh 回退断言（API-GDC19） |
| `git:check`（共享仓库判定 RPC） | `git:check:result` 带 `topLevel`（canned per-path map） | 共享仓库判定（API-GDC20） |
| mock-github-server（`GITHUB_API_BASE`） | `POST /repos/{o}/{r}/pulls`（canned PR 事实；422 head invalid 变体）、`GET .../pulls?head=<owner>:<branch>&state=open\|all`（canned 列表）、`GET /repos/{o}/{r}`（`default_branch`）、App installation token 端点（**忠实复现上游约束，禁放宽**） | PR 双通道断言（API-GDC15~18） |
| mock 模型网关（`CLOUD_HOST_MODEL_BASE_URL`） | `POST /v1/chat/completions`（canned 提交说明；402 `INSUFFICIENTBalance` 变体、超时变体） | AI 生成断言（API-GDC11） |
| （`startDelayMs` 延迟/不应答变体） | 任意应答延迟 N ms / 不应答 | 慢执行竞态复跑（Test Pitfalls，防假绿/假红） |

> 通用约定：fake controller 经主 WebSocket 与 controller-api 交互（`register {key, hostname, version:'2.0.0'}` 先例，`session.test.ts:196-212`；`git:*` 应答模式 `client.on('git:X', req => client.emit('git:X:result', {requestId: req.requestId, ...}))` 先例，`worktree.test.ts:82-111`）；断言以 fake 捕获的事件载荷 + Mongo 文档为准，GraphQL 回读为辅。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话 + fake controller | `createFrontUser`（`support/front-users.ts`）→ 注册 fake controller（捕获事件）→ `createSession`（auto-ack `acp:start`；`worktreePath` 非空（Worktree 会话）与为空（共享仓库形态）两变体） | 每用例独立（防状态互污） |
| F2 | Git 状态构造器 | helper：`makeStatus(overrides?)`（canned `isClean`/分支/ahead-behind/清单）、`makeDiffResult(files, patch?)`、`makeFileEntry(changeType)`（含 renamed/untracked/binary 变体） | API-GDC1~6、7~14 |
| F3 | CommitSettings 三态 | Mongo 直写 `user_commit_settings`：custom（`customName`/`customEmail`）+ `commitWithBot:true` / custom 无 bot / `committerType:'unset'` | API-GDC9、11 |
| F4 | 只读/归档会话 | 只读六场景构造（对齐 `session-readonly.test.ts` 口径：`seedLocalSession` + 删除 controller/workspace、`seedCloudController` STOPPED 等；直插 CONTROLLER_MISSING / WORKSPACE_MISSING 两场景逐一断言，其余四场景共用判定链） | API-GDC20 |
| F5 | 他人会话 | 用户 B 独立建会话（跨用户/跨租户） | API-GDC20 |
| F6 | GitHub 绑定与授权 | Mongo 直插 `GitHubAccount`/`GitHubInstallation`（`repos[]` 授权快照含 `fullName`/`permissions.write`）+ `CloudHostGithubBinding`；fake `git:status` canned `originUrl` 多形态（`https://github.com/owner/repo.git` / `git@github.com:owner/repo.git` / 大小写变体 / 未授权仓库） | API-GDC15~19 |
| F7 | Checkpoint 区间锚点 | Mongo 直插 `SessionCheckpoint`（canned `commitSha`/`turnSeq`）构造 `fromCheckpointId`/`toCheckpointId`（含「无下一轮 = 当前工作区」形态） | API-GDC5 |
| F8 | Mongo/Redis 直连 | `MONGODB_URI`（mongoose 直写/断言）、`REDIS_URL`（结果键与 memo 观测） | 全部 DB 断言 |
| F9 | PR/推送/AI 变体 | `prVariant`（open PR 存在/不存在/422/gh 不可用）、`pushVariant`（成功/三失败码）、`aiVariant`（成功/402/超时/网关缺省） | API-GDC11~19 |
| F10 | 共享仓库环境 | 同 controller 多会话（A `cwd=/repo`、B `cwd=/repo/packages/foo`，`worktreePath` 均空）+ fake `git:check:result` canned `topLevel` 映射（同 `/repo`）；对照组 Worktree 会话 | API-GDC20 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 `extensions.code`/文案与 payload `code`/`error` **逐字**比对；写操作后状态以 fake 捕获载荷 + Mutation 返回的 `SessionGitStatus` 双向断言；SSE 断言本 spec 不涉及（无新增信道）。

## 4. 用例清单与断言

> 断言口径：错误码/枚举取值/文案**逐字**比对；不变量（任一命中即失败）：**默认分支永不 `--force`**（fake 侧 push 载荷无 `force` 字段且默认分支防御触发）、**committer 形状逐字**（`{name, email, coAuthorName?, coAuthorEmail?}`，UNSET 不带 `committer`）、**`BillingApiKey` 即用即销**（用例结束无活跃 Key 残留）、**路径永不越界**（越界请求必拒）、**存量语义零变化**（`isClean`/`commitHash`/`stageAll` 缺省）。

### 4.1 状态与三维度 Diff（API-GDC1~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GDC1 | `sessionGitStatus` 黄金路径 | F1（Worktree 会话）→ fake 应答增强回执（含 staged/unstaged/untracked 三清单、MM 文件双分组、renamed `oldPath`、ahead=2/behind=1）→ Query 回读 | fake 收 `git:status` 载荷逐字（`requestId`/`path`=worktreePath/`baseBranch` 透传）；GraphQL `SessionGitStatus` 字段逐字（`isGitRepo`/`currentBranch`/`baseBranch`/`ahead`/`behind`/`gitTopLevel` 经 `originUrl` 透传面、三清单条目 `changeType` 小写枚举与 `additions`/`deletions`、**`totalCount` 去重口径**（MM 文件计 1）） |
| API-GDC2 | 非 Git / 归属 / 只读可查 | ① fake 应答非 Git 变体；② F5 他人会话 Query；③ F4 只读会话 Query | ① `isGitRepo:false` + 空清单 + `totalCount:0`（不抛错，前端隐藏入口口径）；② `Session not found` 逐字（不泄露存在性）；③ 只读会话**正常返回**（查看能力保留，提案 §3.6） |
| API-GDC3 | `sessionGitDiff` WORKING_TREE | F1 → fake 应答（files 含 untracked 条目）→ Query（不带 `filePath`）→ Query（`filePath` + `staged:true`/`false`/缺省三变体） | 目录汇总 `files` 恒返回（stat 口径）；fake 收载荷 `scope:'WORKING_TREE'` 且 `staged` 三态逐字透传（`true`→`--cached` 语义 / `false` / 缺省合并视图——由单测 T-GDCH3 锁定命令形态，本用例锁定载荷）；`filePath` 给定时 `patch` 非空、`truncated:false`、`sizeBytes` 逐字；`generatedAt` 非空 |
| API-GDC4 | VS_BASE 口径与回退 | ① Query（`scope:'VS_BASE'`，`baseBranch` 缺省——fake `git:status` canned `baseBranch`）；② `baseBranch` 显式指定；③ fake 回执 `BASE_REF_NOT_FOUND` | ①② fake 收载荷 `scope:'VS_BASE'` + `baseBranch` 逐字（缺省时取工作区默认分支解析值）；`baseBranch` 字段回显；③ payload `code:'BASE_REF_NOT_FOUND'` + 文案「基准分支不存在，无法对比」逐字 |
| API-GDC5 | CHECKPOINT_RANGE 区间解析 | F7 构造两快照 → Query（`fromCheckpointId`+`toCheckpointId`）→ Query（仅 `fromCheckpointId`）→ Query（不存在的 checkpointId） | fake 收载荷 `fromRef`/`toRef` **逐字 = 对应 `SessionCheckpoint.commitSha`**（控制器不感知 checkpoint 语义）；`toCheckpointId` 缺省时 `toRef` 为 **null**（不造兜底值）；`fromRef`/`toRef` GraphQL 回显；不存在 → payload/错误 `CHECKPOINT_NOT_FOUND` + 文案「所选轮次快照不可用」逐字（非本会话 checkpoint 同口径，不泄露存在性） |
| API-GDC6 | 截断 / 二进制 / 失败 | ① fake 应答 512KB 截断变体（`truncated:true`）+ binary 条目（`binary:true` + null 计数）；② fake 回执 `DIFF_UNAVAILABLE`；③ fake 不应答（超时） | ① `truncated`/`sizeBytes` 逐字（截断前字节数）、binary 条目 `additions`/`deletions` 为 **null**；②③ `DIFF_UNAVAILABLE` / 文案「差异获取失败，请稍后重试」逐字（统一口径） |

### 4.2 暂存与提交（API-GDC7~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GDC7 | 暂存 / 取消暂存黄金路径 | F1 → `stageSessionGitFiles(paths:['src/a.ts','src/b.ts'], staged:true)` → fake 应答成功（增强 status 回执）→ `staged:false` 一发 | fake 收 `git:stage` 载荷逐字（`paths[]` 原样、`staged` 布尔）；响应 `success:true` + `status` **= 操作后最新状态**（原子化刷新，fake 回执逐字映射）；`code`/`error` 为 null |
| API-GDC8 | 路径越界拒绝 | ① `paths:['../etc/passwd']`；② `paths:['/abs/path']`；③ fake 侧回执 `PATH_OUT_OF_BOUNDS` | ①② 服务端校验先行拒绝（fake **零收到** `git:stage`）；③ 透传归一：全部 `code:'PATH_OUT_OF_BOUNDS'` + 文案「文件路径不在当前会话工作区内」逐字、`success:false` |
| API-GDC9 | 提交身份注入三态 | F3 三态各一发 `commitSessionChanges(message:'feat: x', stageAll:false)` | fake 收 `git:commit` 载荷：custom 无 bot → `committer:{name,email}` 无 coAuthor 字段；custom+`commitWithBot` → `committer:{name,email,coAuthorName,coAuthorEmail}`（bot 身份逐字）；**UNSET → 载荷无 `committer` 字段**；`stageAll:false` 逐字、`message` 逐字；响应 `commitSha` **逐字 = 回执 `commitHash`**（映射口径）+ `success:true` + 最新 `status` |
| API-GDC10 | stageAll 两口径与空提交 | ① 缺省 `commitSessionChanges`（不传 `stageAll`）；② fake 回执 `NOTHING_TO_COMMIT` | ① fake 收载荷 **无 `stageAll` 或 `stageAll:true`**（缺省 = 存量「全量暂存后提交」语义）；② 响应 `success:false` + `code:'NOTHING_TO_COMMIT'` + 文案「没有可提交的变更」逐字、`commitSha:null`（不抛 GraphQL 错误） |
| API-GDC11 | AI 生成提交说明 | ① 可写会话 + mock 网关成功（canned「feat: …」）；② mock 网关 402 变体；③ mock 网关超时/缺省 `CLOUD_HOST_MODEL_BASE_URL`；④ F4 只读会话调用 | ① `message` 非空（归一化后）、`model` 非空、`truncatedInput:false`；**BillingApiKey 生命周期断言**：调用期间 admin-api 侧铸造 1 枚 scope=session Key、用例结束（含 ②③ 失败路径）**零活跃 Key 残留**（`finally revokeApiKeyById`，即用即销红线）；② `code:'INSUFFICIENT_BALANCE'` + 文案「模型余额不足，无法生成提交说明」逐字；③ `code:'MODEL_UNAVAILABLE'` + 文案「AI 生成失败，请手写提交说明」逐字；④ 抛错 `session is ended` 逐字（**AI 生成纳入写守卫**，fake/mock 零调用） |

### 4.3 推送（API-GDC12~14）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GDC12 | 推送黄金路径 | F1 → `pushSessionBranch` → fake 应答 `{success:true, branch:'feat/x', remote:'origin', ahead:0, behind:0}`（无 upstream 形态：fake 断言载荷 `setUpstream` 透传） | fake 收 `git:push` 载荷逐字（`requestId`/`path`/`remote?`/`branch?`/`setUpstream?`，**无 `force` 字段**）；响应 `success:true` + `branch`/`remote`/`ahead`/`behind` 逐字、`code`/`error` null |
| API-GDC13 | 无新提交 / 非快进拒绝 | ① fake 回执 `NOTHING_TO_PUSH`；② fake 回执 `PUSH_REJECTED_NON_FAST_FORWARD` | ① `code:'NOTHING_TO_PUSH'` + 文案「没有可推送的新提交」逐字；② `code:'PUSH_REJECTED_NON_FAST_FORWARD'` + 文案「远端有新提交，请先拉取整合后重试」逐字；两分支 `branch` 等字段**按回执如实**（前置失败可空不造兜底值） |
| API-GDC14 | 默认分支防强推 | fake 回执 `PUSH_DEFAULT_BRANCH_BLOCKED`（模拟防御触发）；对照：fake 捕获全量 push 载荷审计 | `code:'PUSH_DEFAULT_BRANCH_BLOCKED'` + 文案「默认分支禁止强推」逐字；**红线**：全部 `git:push` 载荷逐字无 `force`/`--force` 形态字段（API 无 force 面 + handler 硬禁双保险） |

### 4.4 PR 双通道与幂等（API-GDC15~19）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GDC15 | `sessionPullRequest` 状态口径 | F6 构造：① 分支有 open PR（mock-github）；② 仅 closed/merged 历史 PR；③ 无 PR → Query 三发 | ① 返回 open PR 事实（`number`/`url`/`title`/`state:'open'`/`draft`/`baseBranch`/`headBranch`/`source` 逐字）；② 返回最近一次 closed/merged（`state` 如实返回）；③ `null`；非归属 `Session not found` |
| API-GDC16 | App REST 通道创建 | F6（originUrl 多形态：https/.git 后缀/SSH/大小写）→ `createSessionPullRequest(title, body, baseBranch, draft)` → mock-github 收 `POST /repos/{o}/{r}/pulls` | `normalizeOriginToRepoFullName` 归一正确（多 URL 形态命中同一 repo）；mock 收 body 逐字（`title`/`body`/`base`/`head`=当前分支/`draft`）；响应 `success:true`/`created:true` + `pullRequest.source:'github_app'`；授权快照未命中（未授权仓库）→ 不发 POST，走 gh 回退/`GITHUB_NOT_BOUND` |
| API-GDC17 | 幂等 view-or-create | F6（分支已有 **open** PR）→ `createSessionPullRequest` | mock-github 先收 `GET .../pulls?head=<owner>:<branch>&state=open` 查询；**恰零次 POST**（不重复创建）；响应 `created:false` + 既有 PR 事实逐字（UI 切「查看 PR #编号」口径）；**closed/merged 历史 PR 不阻断新建**（对照组照常 POST） |
| API-GDC18 | PR 前置边界三码 | ① 当前分支 == `baseBranch`（fake status canned 同名）；② detached HEAD（`currentBranch:null`/`(HEAD detached...)` 形态）；③ 分支未推送（fake status `ahead>0` 且无 upstream、mock 远端无分支） | ① `code:'PR_HEAD_EQUALS_BASE'` + 文案「当前分支与目标分支相同，无法创建 PR」；② `code:'PR_DETACHED_HEAD'` + 文案「当前处于分离头状态，请先切换到分支」；③ `code:'PR_HEAD_NOT_PUSHED'` + 文案「当前分支尚未推送到远端，请先推送后再创建 PR」——三码**校验先行**（fake/mock 零创建调用）、逐字比对 |
| API-GDC19 | gh 回退与双通道不可用 | ① 无 GitHub 绑定 + fake `git:pr` view 命中 open PR → `created:false` 复用；view 未命中/closed → `create` 成功（`existed:false`）；view 失败 → 回退 create；② fake 回执 `GH_UNAVAILABLE`；③ 无绑定且 fake 无 `gh`（回执 `GH_UNAVAILABLE`）且 origin 归一未命中 | ① `pullRequest.source:'gh_cli'`，view 事实逐字（title/state/draft/base/head），fake 收 `git:pr` 载荷逐字（`action`/`title`/`body`/`baseBranch`/`draft`）；②③ `code:'GH_UNAVAILABLE'` / 文案「当前环境不支持创建/查看 PR」或 `GITHUB_NOT_BOUND` / 文案「未绑定 GitHub，无法创建 PR」+ 替代指引逐字 |

### 4.5 守卫矩阵、校验与回归（API-GDC20~22）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-GDC20 | 守卫矩阵 | ① F5 他人会话执行全部 3 Query + 5 Mutation；② F4 只读六场景（CONTROLLER_MISSING / WORKSPACE_MISSING 逐一，其余四场景共用判定链）执行写 Mutation（含 `generateSessionCommitMessage`）；③ F10 共享仓库（A 发起写操作，B 活跃）；④ 对照 Worktree 会话 | ① 全部 `Session not found` 逐字；② 全部 `session is ended` 逐字（`WORKGROUP_MEMBER_FAILED` 照拒；**AI 生成同样拒绝**，mock 网关零调用）；读接口只读会话放行；③ 共享仓库写拒绝（`git:check` `topLevel` 通道命中，文案/码按 `GitErrorCode` 归一逐字）；④ Worktree 会话正常放行（fake 收对应 `git:*` 命令） |
| API-GDC21 | 零回归聚焦（存量路由语义） | ① 触发会话删除清理链路（fake `git:status` 非 clean → `git:commit` → `git:worktree:remove`）；② `git:check`/`git:worktree:*` 既有调用各一发 | ① fake 收 `git:status`（`path`=worktreePath）与 `git:commit`（`message:'chore: workspace cleanup code stash'` 逐字、**缺省全量暂存语义**），链路行为与响应逐字不变（`isClean` 消费兼容）；② 既有字段与消费方零破坏（additive 字段不回传也兼容） |
| API-GDC22 | 参数校验 | ① `commitSessionChanges(message:'')`；② `createSessionPullRequest(title: 超长)`；③ `stageSessionGitFiles(paths:[])`；④ `sessionGitDiff` 非法 `filePath` 形态（`..`/绝对路径） | ①②③ `code:'VALIDATION_ERROR'` + 校验文案逐字；④ 路径边界按 plan D5 归 `PATH_OUT_OF_BOUNDS` + 文案「文件路径不在当前会话工作区内」；fake/mock 零调用（校验先行） |

> 实现期追加用例（同一文件内）：`API-GDC5b` CHECKPOINT_RANGE `toCheckpointId` 指向更早快照（区间反向）载荷透传断言；`API-GDC9b` `commitWithBot` 但 bot 身份解析失败降级仅成员（committer 无 coAuthor 字段）；`API-GDC11b` AI 生成输入 `truncatedInput:true`（大 Diff 截断输入）；`API-GDC17b` 同分支连续两次创建（第一次创建后幂等命中）。

`tests/api` 既有全量（重点：`session.test.ts` 删除清理链路、`worktree.test.ts`、`session-readonly.test.ts`）+ `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测/集成 + `apps/agent-web` unit/browser 全绿——全绿为零回归证明（发送/队列/纠偏链路逐字不变）。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案/枚举取值逐字不匹配、committer 载荷形状破坏（UNSET 带 `committer` / `commitWithBot` 缺 coAuthor）、`commitHash`→`commitSha` 映射破坏、`totalCount` 去重口径破坏、checkpoint → `fromRef`/`toRef` 解析不逐字均判红。
2. **不变量红线即失败**：`git:push` 载荷出现 `force` 形态字段或默认分支强推成功；路径越界请求被放行（fake 收到越界 `paths`）；**用例结束 `BillingApiKey` 有活跃 Key 残留**（即用即销破坏）；只读会话写操作/AI 生成被放行；`git:commit` message 进入 shell 拼接形态（fake 载荷断言 + 单测 T-GDCH1 双锁定）→ 立即判红并输出事件序列与 Mongo 文档快照（留证）。
3. **载荷完整性红线即失败**：`git:status` 下行缺 `path`/回执缺 `isClean`（存量消费方破坏）；`git:commit` 载荷缺 `message`；`git:diff` 载荷缺 `scope` 或 `fromRef`/`toRef` 与 `SessionCheckpoint.commitSha` 不逐字；`git:pr` 载荷缺 `action`（契约漂移）→ 判红。
4. **超时即失败**：fake 应答/事件超过用例上限未到达 → 失败并输出 fake 事件序列与 Mongo 文档快照（留证）；超时类断言（RPC 30×1s / AI 30s）留 ±2s 容差。
5. **禁止静默跳过**：核心用例（API-GDC1 / 3 / 5 / 7 / 9 / 11 / 12 / 14 / 16 / 17 / 20）不允许 skip；其余依赖用例缺 `MONGODB_URI`/`GITHUB_API_BASE`/`CLOUD_HOST_MODEL_BASE_URL` 时显式 `skipIf` 且标题标注「(需 …)」，套件汇总输出跳过清单。
6. **假失败甄别**：fake `startDelayMs` / 不应答变体复跑时序类用例（API-GDC6③ / 11③ / 20）确认非竞态假绿/假红（Test Pitfalls）；E2E 与 API 串行执行（禁并行）。
7. **幂等类用例**（API-GDC17 二次创建、API-GDC21 清理链路复跑）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
8. **失败留证**：输出 fake 事件序列（含 `git:*` 载荷全文）、mock-github 请求序列、Mongo 文档快照（`user_commit_settings`/`sessioncheckpoints`/`githubinstallations`/`billingapikeys` 计数）、GraphQL 响应全文。
9. **跨用例隔离**：F1 每用例独立用户/会话/fake controller；共享仓库用例（API-GDC20③）显式清理活跃会话后断言放行分支；AI 生成用例结束断言 Key 清零防跨用例残留误判。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（GitHandler status/diff）/ D3（三维度口径）/ D4（additive 扩展）/ 提案 §3.1.1 类型、§5.1 取数口径、§3.5 错误码 |
| §4.2 | 实现计划 §3.2（commit 身份）/ D2（committer 单一来源）/ D9（AI 生成即用即销）/ 提案 §5.2 身份注入、§5.5 AI 生成 |
| §4.3 | 实现计划 §3.2（push）/ 提案 §3.2 push 纪律、§3.5 `PUSH_*` 错误码 |
| §4.4 | 实现计划 §3.2（github.ts PR 双通道）/ D7（三来源解析）/ D8（前置边界与幂等）/ 提案 §5.4、PRD 功能点 5 |
| §4.5 | 实现计划 §3.2（GitChangesService 守卫）/ D5/D6 / 提案 §5.6 守卫矩阵、§3.6 鉴权边界；PRD §4.3 零回归 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R1~R12 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261209-feat-git-changes-delivery.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261209-feat-git-changes-delivery.md]]（契约 §3 冻结口径、错误码 §3.5、鉴权与多租户 §3.6、核心机制 §5）
- 关联 PRD：[[../../product/draft/20261209-git-changes-delivery.md]]（功能点 1~5、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/agent-api/worktree.test.ts`（fake `git:*` 应答样板）、`tests/api/src/agent-api/session-queue.test.ts`（FakeController 变体样板）、`tests/api/src/agent-api/session-readonly.test.ts`（只读六场景构造）、`tests/api/src/mock-github-server.ts`（mock 协议保真）、`tests/api/src/support/front-users.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
