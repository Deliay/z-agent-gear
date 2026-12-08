---
description: 轮次级 Git Checkpoint 与一键回滚（Revert to Message）提案——Git plumbing 零污染轮次快照（私有 ref + skippedPaths commit trailer）、控制器侧预览 RPC 与临时索引还原（显式删除清单 + 索引回 HEAD）、pre-revert 保护快照（revertMode/undoneAt）、CODE_ONLY / CODE_AND_CONVERSATION 双模式回滚与 acp:rebuild 同会话热重建（前序轮次上下文装配可复用、失败 resume 兜底）、SessionCheckpoint 聚合与 checkpoint 命令族/事件契约、守卫矩阵（共享仓库根 + Redis 锁 + 在途写拦截）与零分裂兜底的技术设计（不含实施步骤）
type: Permanent
---

# 轮次级 Git Checkpoint 与一键回滚（Revert to Message）- 技术提案

**功能名称**: 轮次级 Git Checkpoint 与一键回滚
**关联 PRD**: `docs/product/draft/20261208-git-checkpoint-revert.md`
**关联 Issue**: Deliay/z-agent-gear#721（父方案 #718 Phase 1 / P0-2，参考调研 #616）
**技术提案版本**: v1.0
**创建日期**: 2026-12-08
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261208-git-checkpoint-revert`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（聚合清单 + SessionCheckpoint 聚合、消息模型 `checkpointId`/`reverted`（标记含目标轮次）、领域事件 `git:checkpoint:*`（preview/revert/prune）/ `acp:rebuild` / `session:checkpoint` / SSE `checkpoint:changed`、核心不变量与口径陷阱）+ `50-会话与交互/01-聚合与实体.md`（SessionCheckpoint 字段级明细含 `revertMode`/`undoneAt`、AcpMessage 增量字段）+ `30-控制器/00-上下文概览.md`（agent-controller Git 快照与回滚命令族、`acp:rebuild` 热重建、对外契约覆盖）+ `01-通用语言-术语表.md`（轮次快照 / pre-revert 保护快照 / 回滚到此轮次 / 已回滚消息）+ `02-上下文地图.md`（集成事件清单补 `git:checkpoint:*` / `acp:rebuild` / `session:checkpoint` / SSE `checkpoint:changed`）；`00-领域模型库-索引.md` 无文档增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#721](https://github.com/Deliay/z-agent-gear/issues/721)（Phase 1 / P0-2，父方案 #718）要求：Git 仓库 / Worktree 会话中，每轮用户消息执行前由 `agent-controller` 自动记录轻量级 Git 快照（**不污染用户 `git log` 与暂存区**）；消息操作栏提供「回滚到此轮次」，支持两种模式（#718 评审已确认）：

- **CODE_ONLY（仅回滚代码）**：不动 ACP 进程与对话历史，直接还原 Git 快照并在时间线插入系统 `notice`，支持「撤销回滚」；
- **CODE_AND_CONVERSATION（回滚代码与对话，对标 T3 Code「Edit from here」）**：还原代码 + 后续消息折叠标记 `reverted: true` + 在同一 Session & Worktree 内重建干净 ACP 运行时（注入回滚点前上下文），并支持把目标轮次原用户消息回填至 `InputBox` 修改重发。

规避 T3 Code 曾踩过的两个坑（Issue 硬约束）：

1. **防状态分裂**：回滚磁盘前先打 `pre-revert` 保护快照；若后续 ACP 运行时重建失败，自动回退磁盘至 `pre-revert`；
2. **防共享目录误伤**：非 Worktree 且同目录存在其他活跃 `running`/`idling` 会话时，禁止执行代码回滚并给出清晰提示。

现状缺口（按代码事实）：

| 层级 | 现状 |
|---|---|
| `packages/agent-controller` | `git-handler.ts` 仅 `check()` / `init()`；`worktree-handler.ts` 管理会话级 Worktree（`add/remove/list/status/commit`）；**无任何快照/回滚能力**（全仓无 checkpoint 语义代码） |
| `packages/agent-controller`（ACP） | `acp/bridge.ts` `sendInput` → `processPrompt` 是用户消息执行的唯一物理入口（含 `inputQueue` 出队路径），是快照捕获的天然挂点；`acpmessages` 追加式留档、**无轮次序号字段** |
| `servers/agent-api` | `AcpMessage` 模型无 `checkpointId` / `reverted`；无 `SessionCheckpoint` 聚合；`assertSessionWritable` 只读六场景现成可复用 |
| `servers/controller-api` | `session-command.ts` `dispatchCommand` 已有 8 个 `git:*` 命令分支（RPC + Redis 结果键模式）可直接套用；无 checkpoint 命令 |
| `apps/agent-web` | `MessageActions.tsx` 仅 2 个复制操作且**仅挂载于 assistant 文本消息**，user 消息无操作栏；`InputBox` 无外部回填通道；折叠/确认弹窗/Toast 范式（`AcpCard` 受控折叠、`ConfirmDialog`、`sonner`）现成可复用 |
| SDK 约束 | `@agentclientprotocol/sdk@2.12.0` 仅支持整会话 `session/fork`，**无原生 `session/rollback` 或按消息游标回退接口**——「回滚代码与对话」只能平台侧重建 ACP 运行时 |

### 1.2 目标

1. **零污染轮次快照**：`agent-controller` 在每轮用户消息执行前以 Git plumbing（独立临时索引）捕获快照写入私有引用 `refs/zag/checkpoints/<sessionId>/<turnSeq>`，不动工作区/暂存区/`HEAD`/`git log`；非 Git 目录静默跳过；大文件降级 `partial`；单会话保留上限 50 个。
2. **双模式一键回滚**：`revertSessionToCheckpoint(mode)` 支持 `CODE_ONLY` / `CODE_AND_CONVERSATION`；还原使用「临时索引写出目标树 + 显式删除清单 + 真实索引回 HEAD」机制（`skippedPaths` 全程排除，索引语义可控）；执行前自动创建 `pre-revert` 保护快照（`undoCheckpointRevert` 的还原点）。
3. **零分裂兜底**：`CODE_AND_CONVERSATION` 经同会话热重建专用命令 `acp:rebuild`（**不写 `ended`、不吊销 MCP endpoint、不触发生命周期终止消费**，同步结果键等待，全量运行时配置同构下发）在同一 Session & Worktree 内重建干净 ACP 运行时（注入回滚点前上下文，装配模块抽象为可复用、供 P1-6 Handoff 复用）；重建成功后写回新 `externalSessionId`，失败自动回退磁盘至 `pre-revert`、目标范围 `reverted` 幂等复位（标记仅成功后写入），并尽力 `acp:resume` 恢复旧运行时（不覆盖旧 `externalSessionId`；恢复失败的最终态与提示口径明确）。
4. **留痕不删史**：回滚不物理删除消息——`AcpMessage.reverted: true` 折叠留痕 + 系统 `notice` 留痕；`CODE_AND_CONVERSATION` 下**目标轮次 input 消息一并标记 `reverted`**（原文经 `restoredPromptText` 回填输入框，时间线不重复、上下文装配只取该轮之前未回滚消息）。
5. **守卫矩阵**：仅 `idling` 可回滚；`assertSessionWritable` 只读六场景逐字拦截；共享 Git 仓库（非 Worktree 会话按 top-level 根判定，含父子目录）拒绝；回滚在途期间拒绝新消息与队列派发（Redis 锁）；路径边界严禁穿越。

### 1.3 范围

**在范围内**：

- `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md` 的快照与回滚契约增量（本提案 §3）。
- `packages/agent-controller`：快照捕获（Git plumbing 零污染）、还原执行（read-tree + untracked 清理 + pre-revert 保护快照）、保留清理、快照上报与回滚命令 RPC、`processPrompt` 捕获钩子。
- `servers/controller-api`：`git:checkpoint:*` 命令转发与结果回流、快照上报落库中继。
- `servers/agent-api`：`SessionCheckpoint` 聚合、快照落库与 `AcpMessage.checkpointId` 回写、回滚编排（守卫矩阵 + 模式编排 + 失败自动回退）、`reverted` 标记批量更新、`checkpoint:changed` SSE、GraphQL Query/Mutation。
- `apps/agent-web`：消息操作栏「回滚到此轮次」入口、回滚确认弹窗（影响预览 + 模式切换）、完成 Toast（含「撤销回滚」）、时间线 `reverted` 折叠区块、原消息回填 `InputBox`。
- `docs/knowledges/domain` 领域模型同步（见头部「领域模型影响」）。

**不在范围内**：

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点）。
- 对 ACP 协议 / SDK 的任何扩展（无原生 rollback；不引入 `session/rollback`，不改 `session/fork` 语义）。
- 「撤销回滚」对 `CODE_AND_CONVERSATION` 的支持（已重建 ACP 运行时，撤销会造成对话-运行时状态分裂；PRD 验收仅对 CODE_ONLY 要求撤销，#718 评审口径）。
- 跨会话 / 跨工作区的快照共享、快照内容上云存储（快照仅存控制器本地私有 ref，平台仅存元数据）。
- 非 Git 会话（纯对话）的任何快照能力；Worktree 创建/删除链路变更（复用现有 `git:worktree:*`）。
- 历史消息补快照（功能上线前的无快照消息不展示入口，不做回填）。
- 快照的差异内容浏览（diff 查看器）——预览仅到「文件清单 + 变更类型 + 数量统计」粒度。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TD
    subgraph FE[apps/agent-web]
        MA[MessageActions<br/>回滚到此轮次入口]
        RD[RevertConfirmDialog<br/>影响预览 + 模式切换]
        ML[MessageList<br/>reverted 折叠区块]
        IB[InputBox<br/>原消息回填]
    end

    subgraph API[servers/agent-api]
        GQL[GraphQL<br/>sessionCheckpoints / preview / revert / undo]
        CS[CheckpointService<br/>守卫矩阵 + 模式编排]
        CP[SessionCheckpoint Model<br/>唯一写方]
        AC[AcpMessage<br/>checkpointId / reverted]
        SSE[SessionSSEService<br/>checkpoint:changed]
    end

    subgraph CAPI[servers/controller-api]
        SC[session-command<br/>git:checkpoint:revert 转发]
        WS[socketio<br/>快照上报 / 结果回流]
    end

    subgraph AC2[packages/agent-controller]
        CH[CheckpointHandler<br/>Git plumbing 零污染快照 / read-tree 还原]
        BR[AcpSessionBridge.processPrompt<br/>轮次捕获钩子]
        GIT[(Git 私有引用<br/>refs/zag/checkpoints/…)]
    end

    MA -->|确认回滚| RD --> GQL
    GQL --> CS
    CS -->|git:checkpoint:revert| SC --> WS --> CH
    CH --> GIT
    BR -->|每轮捕获 + 上报 git:checkpoint:created| WS
    WS -->|Redis session:checkpoint| CP
    CS --> AC
    CS --> SSE --> ML
    CS -.->|restoredPromptText| IB
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript strict、Tailwind v4、Apollo Client、sonner | 复用 `ConfirmDialog` / `AcpCard` 受控折叠 / `NoticeCard` 既有范式 |
| 后端 | Node.js 24+ / Express v5 / GraphQL-Yoga / Mongoose | agent-api 编排与落库唯一写方 |
| 执行侧 | agent-controller（Node CLI）+ Git plumbing（`git add -A` / `write-tree` / `commit-tree` / `read-tree`） | 独立临时索引 `GIT_INDEX_FILE`，不触碰用户索引与 HEAD |
| 通信 | Socket.IO（命令 RPC + 上报）、Redis Pub/Sub（事件信令与结果键）、SSE（前端推送） | 全部复用既有通道模式 |
| 缓存 | Redis 结果键（`git:checkpoint:*:{requestId}`，EX 60） | 与 `git:worktree:*` 同款轮询模式 |

### 2.3 模块划分

```mermaid
flowchart LR
    P[processPrompt 轮次钩子] --> CK[CheckpointHandler.capture]
    CK --> RP[上报 git:checkpoint:created]
    RV[git:checkpoint:revert RPC] --> PV[pre-revert 保护快照]
    PV --> RS[read-tree 还原 + untracked 清理]
    RS --> CO{模式}
    CO -->|CODE_ONLY| NO[notice 留痕 + 撤销入口]
    CO -->|CODE_AND_CONVERSATION| RB[ACP 运行时重建<br/>前序轮次上下文装配]
    RB -->|失败| FB[回退 pre-revert + 撤销标记]
    RB -->|成功| MK[reverted 批量标记 + 折叠]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `CheckpointHandler`（agent-controller，新增） | 零污染快照捕获、pre-revert 快照、回滚影响预览（当前磁盘含 untracked → 目标树）、目标树还原（临时索引写出 + 显式删除清单）、边界内 untracked 清理、私有 ref 保留清理 | 独立 `GIT_INDEX_FILE` 临时索引；完整 `skippedPaths` 存快照 commit trailer（不依赖平台截断）；`shellQuote` 参数转义（沿用 `worktree-handler.ts` 既有纪律）；路径边界校验 |
| `AcpSessionBridge.processPrompt`（agent-controller） | 轮次捕获钩子（出队执行前）；`acp:rebuild` 同会话热重建（停旧启新 + 上下文注入双路径） | best-effort：非 Git / 超时 / 异常静默跳过，不阻塞 prompt 派发；热重建不写 `ended`、不触发 MCP 吊销 |
| `CheckpointService`（agent-api，新增） | 守卫矩阵、回滚模式编排、pre-revert 落库、失败自动回退编排、`restoredPromptText` 返回 | 复用 `assertSessionWritable`；Redis 分布式回滚锁 + 在途写拦截 |
| `SessionCheckpoint` 模型（agent-api，新增） | 快照元数据持久化（唯一写方）；`revertMode` / `undoneAt` 支撑 undo 校验与保留窗口 | 无 userId/tenantId，靠会话归属鉴权（同 `acpmessages`） |
| `session-command` / `socketio`（controller-api） | `git:checkpoint:preview` / `git:checkpoint:revert` / `git:checkpoint:prune` 转发 + `git:checkpoint:created` 上报中继 + `acp:rebuild` 转发 | 沿用 8 个 `git:*` 命令的 RPC + Redis 结果键模式 |
| 前端会话组件（agent-web） | 回滚入口、确认弹窗、折叠区块、回填输入框、Toast 撤销 | 复用 `ConfirmDialog` / `AcpCard` / `NoticeCard`；`InputBox` 新增外部回填通道 |

## 3. API 契约设计

> 本节为下游更新 `contracts/agent-session.graphql` 与 `contracts/agent-session-websocket.md` 的唯一输入口径。

### 3.1 GraphQL 契约（`contracts/agent-session.graphql` 增量口径）

#### 3.1.1 新增枚举与类型

```graphql
# 回滚模式（#718 评审确认的两档语义）
enum CheckpointRevertMode {
  # 仅回滚代码：不动 ACP 进程与对话历史，notice 留痕，支持撤销回滚
  CODE_ONLY
  # 回滚代码与对话：还原代码 + 目标轮次及其之后消息 reverted 折叠 + 同会话热重建 ACP 运行时（注入回滚点前上下文）+ 原消息回填；不支持撤销
  CODE_AND_CONVERSATION
}

# 回滚影响的文件变更类型（相对当前磁盘 → 目标快照）
enum CheckpointFileChangeType {
  modified
  added
  deleted
}

# 轮次级代码快照（元数据；快照内容存控制器本地私有引用）
type SessionCheckpoint {
  id: ID!
  sessionId: ID!
  # 该快照对应的轮次用户消息（快照在该消息执行前创建）；pre-revert 保护快照为 null
  turnMessageId: ID
  # 会话内单调递增轮次序号（私有引用命名与保留上限排序用）
  turnSeq: Int!
  # 快照提交（父提交 = 捕获时 HEAD）
  commitSha: String!
  # 快照树
  treeSha: String!
  # 捕获时 HEAD（还原基线参照；pre-revert 快照同口径）
  baseHeadSha: String
  # 快照相对 base 的变更文件数
  changedFilesCount: Int!
  # true = 存在超限跳过文件（大文件降级），还原不覆盖被跳过文件
  partial: Boolean!
  # true = 回滚前保护快照（「撤销回滚」的还原点）
  isPreRevert: Boolean!
  # 该 pre-revert 快照来源的回滚模式（isPreRevert=true 时非空）：
  # undoCheckpointRevert 仅接受 revertMode=CODE_ONLY（CODE_AND_CONVERSATION 报 UNDO_NOT_SUPPORTED）
  revertMode: CheckpointRevertMode
  # 撤销消费时间（被 undoCheckpointRevert 消费后非空；撤销窗口据此判定，消费后不再特殊保留）
  undoneAt: String
  createdAt: String!
}

# 回滚影响预览（确认弹窗用；经 git:checkpoint:preview RPC 在控制器侧计算）
type CheckpointRevertPreview {
  # 将受影响的文件列表（相对会话工作目录路径；当前磁盘含 untracked → 目标 treeSha 的净差异）
  files: [CheckpointRevertFile!]!
  modifiedCount: Int!
  addedCount: Int!
  deletedCount: Int!
  # 目标快照为 partial 时为 true（被跳过的超大文件不在还原范围、不会被删除）
  partial: Boolean!
  # partial 时被跳过的文件路径（控制器侧完整清单截断展示；还原排除以控制器侧完整清单为准）
  skippedPaths: [String!]!
  # 快照后 HEAD 已被用户手工推进（baseHeadSha ≠ 当前 HEAD）：
  # 回滚仅还原文件内容、不回退提交历史（提示文案用）
  headAdvanced: Boolean!
  # 快照后新增提交数（headAdvanced=true 时 > 0）
  commitsSince: Int!
}

type CheckpointRevertFile {
  path: String!
  changeType: CheckpointFileChangeType!
}

type RevertCheckpointPayload {
  success: Boolean!
  # 回滚前保护快照 id（undoCheckpointRevert 入参）；失败时为 null
  preRevertCheckpointId: ID
  # 目标轮次原用户消息文本（回填输入框）；无原文时为 null
  restoredPromptText: String
  # success=false 时的失败原因（如 ACP 运行时重建失败，磁盘已自动回退）
  error: String
}
```

#### 3.1.2 `AcpMessage` 类型增量

```graphql
type AcpMessage {
  # …既有字段不变…
  # 关联的轮次快照 id（该消息执行前创建；其余消息为 null）——「回滚到此轮次」入口判定
  checkpointId: ID
  # true = 已被「回滚代码与对话」标记折叠（不物理删除，前端默认折叠为「已回滚 N 条消息」；
  # CODE_AND_CONVERSATION 标记范围含目标轮次 input，见 §3.1.3 语义约定）
  reverted: Boolean!
}
```

#### 3.1.3 新增 Query / Mutation

```graphql
type Query {
  # 会话快照列表（turnSeq 升序；含 pre-revert 保护快照）
  sessionCheckpoints(sessionId: ID!): [SessionCheckpoint!]!
  # 回滚影响预览（确认弹窗）：目标 checkpoint 必须属于该会话
  previewCheckpointRevert(sessionId: ID!, checkpointId: ID!): CheckpointRevertPreview!
}

type Mutation {
  # 回滚到指定快照（仅 idling；守卫矩阵见 §3.6；返回 pre-revert 保护快照 id 与目标轮次原文）
  revertSessionToCheckpoint(
    sessionId: ID!
    checkpointId: ID!
    mode: CheckpointRevertMode!
  ): RevertCheckpointPayload!

  # 撤销回滚：以 pre-revert 保护快照为还原点再次执行同口径还原（仅撤销 CODE_ONLY 回滚；
  # 对 CODE_AND_CONVERSATION 的 pre-revert 调用报 UNDO_NOT_SUPPORTED）
  undoCheckpointRevert(sessionId: ID!, preRevertCheckpointId: ID!): Boolean!
}
```

**语义约定**：

| 约定 | 口径 |
|---|---|
| 目标校验 | `checkpointId` / `preRevertCheckpointId` 必须属于 `sessionId`，否则 `checkpoint not found`（不泄露存在性）；`previewCheckpointRevert` 目标为 `isPreRevert` 快照时报 `BAD_USER_INPUT`（保护快照不是回滚目标）；`undoCheckpointRevert` 仅接受 `isPreRevert && revertMode=CODE_ONLY && undoneAt=null` 的快照（`CODE_AND_CONVERSATION` 来源报 `UNDO_NOT_SUPPORTED`，已消费报 `checkpoint not found`） |
| 预览链路 | `previewCheckpointRevert` 经 `git:checkpoint:preview` RPC 在**控制器侧**计算（Git 对象库与工作区均在 agent-controller，agent-api 不持有文件树）：以临时索引构建「当前磁盘树（含修改 + untracked，遵循 `.gitignore`）」再与目标 `treeSha` 做 tree 级差异；控制器离线/超时统一 `CHECKPOINT_PREVIEW_UNAVAILABLE`（口径见 §3.5） |
| 还原语义 | 将 `worktreePath ?? cwd` 的文件内容还原至目标快照 `treeSha`：临时索引 `read-tree <treeSha>` + `checkout-index` 写出目标文件 + 按「显式删除清单」（tracked 且不在目标树）删除多余文件 + 清理目标树中不存在的 untracked 文件；**全部步骤排除 `skippedPaths`（完整清单以控制器侧快照 commit trailer 为准）**；严格限定目录边界内，严禁路径穿越；**不移动 HEAD、不产生任何提交** |
| 索引语义 | 还原完成后真实 `.git/index` **重置为当前 HEAD**（`reset --mixed` 仅索引、不动工作区）：回滚差异全部呈现为「未暂存修改」（新增文件为 untracked），暂存区干净——与「用户手工把文件改回该轮状态」同观感；回滚前的暂存内容被回滚语义覆盖（破坏性操作二次确认已告知）。零污染约束（§6.2）仅约束**快照捕获**路径 |
| HEAD 已推进 | 快照后用户手工提交推进过 HEAD（`baseHeadSha ≠ 当前 HEAD`）：回滚**仅还原文件内容、不回退提交历史**（HEAD/分支/`git log` 一律不动）；预览返回 `headAdvanced` + `commitsSince` 供前端提示 |
| `restoredPromptText` | 目标轮次 `turnMessageId` 对应 input 消息的合并文本（`AcpMessage.content` 同口径）；消息缺失/为空返回 `null`（不影响代码回滚） |
| `CODE_AND_CONVERSATION` 成功后 | **目标轮次 input 消息及其之后**的全部消息（`createdAt ≥ 目标轮次`，含 input/output/notice 等）批量置 `reverted: true`（状态已退回该轮执行前、原文已回填输入框，时间线折叠为「已回滚 N 条消息」避免与重发消息重复）；插入系统 `notice` 留痕 |
| `CODE_ONLY` 成功后 | 不改任何消息标记；插入系统 `notice` 留痕（含目标轮次、模式、`preRevertCheckpointId` 撤销入口信息） |
| 撤销回滚 | 仅对 `CODE_ONLY` 回滚开放（校验见「目标校验」行）；以 pre-revert 快照为还原点再次执行同口径还原，成功后置 `undoneAt`（消费态）并插入 `notice`「已撤销回滚」留痕（追加式，不删除原 notice） |
| ACP 运行时重建 | 经 `acp:rebuild` 同会话热重建（§5.3）；重建失败返回 `success=false` + `error`（**不抛 GraphQL 错误**，需携带自动回退结果）：磁盘已自动回退至 `pre-revert`、`reverted` 标记已撤销，并尽力 `acp:resume` 恢复旧运行时 |
| 一次一会话 | 同一会话同时仅允许一个回滚在途（**Redis 分布式锁**，支持多副本部署）；在途期间该会话的 `sendSessionMessage` / 队列派发一并拒绝（`REVERT_IN_PROGRESS`，防回滚中被新消息并发改盘）；并发第二个回滚请求同拒 |

### 3.2 WS 命令契约（`contracts/agent-session-websocket.md` §3 增量口径）

#### 快照上报（Controller → Server，自动捕获）

| 事件 | 载荷 | 说明 |
|---|---|---|
| `git:checkpoint:created` | `{ sessionId, path, turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial, skippedPaths?, turnMessageId? }` | `processPrompt` 出队执行前捕获成功后上报；`turnMessageId` 取自 `session:message` input 载荷新增字段 `checkpointTurnId`（agent-api 在下发 input 消息时附带该消息平台 id）；非 Git / 失败不上报 |

服务端行为：controller-api 校验会话存在后经 Redis **`session:checkpoint:ingest`**（上报落库专用频道，评审阻塞项 2）转发，agent-api `checkpoint-subscriber` **幂等落库**（`{sessionId, turnSeq}` 唯一索引 + upsert，多副本重复消费仅首次插入者生效）并按 `turnMessageId` 回写 `AcpMessage.checkpointId`（同 `acpmessages`「controller-api 上报后落库」口径），随后二次发布含 `checkpoint.id` 的已落库信封至 `session:checkpoint` 供 SSE 转发。`turnSeq` 由 agent-controller 分配（§5.1）。

#### 回滚执行（Server → Controller RPC，沿用 `git:*` 结果键模式）

| 事件 | 载荷 | 回执 |
|---|---|---|
| `git:checkpoint:preview` | `{ requestId, sessionId, path, treeSha, commitSha, baseHeadSha }` | `git:checkpoint:preview:result` `{ requestId, success, files: [{path, changeType}], modifiedCount, addedCount, deletedCount, partial, skippedPaths, headAdvanced, commitsSince, error? }` |
| `git:checkpoint:revert` | `{ requestId, sessionId, path, treeSha, commitSha, baseHeadSha, skippedPaths?, skipPreRevert? }` | `git:checkpoint:revert:result` `{ requestId, success, preRevert: { turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial }?, revertedFileCount?, error? }` |
| `git:checkpoint:prune` | `{ requestId, sessionId, path, keep: 50 }`（`keep=0` 表示全清） | `git:checkpoint:prune:result` `{ requestId, success, prunedCount, error? }` |

- **预览计算口径（`preview`）**：Git 对象库与工作区均在 agent-controller 侧，预览必须在控制器侧计算——以独立临时索引 `GIT_INDEX_FILE` 执行 `git add -A` 构建「当前磁盘树」（含修改 + untracked，遵循 `.gitignore`），再 `git diff-tree -r` 比对「当前磁盘树 ↔ 目标 `treeSha`」得到 `modified / added / deleted`（覆盖 untracked，弥补裸 `diff-tree` 只能比对既有 tree 的不足）；`skippedPaths` 从目标快照 commit trailer 读取（完整清单，载荷 `commitSha` 用于定位快照提交），`headAdvanced` / `commitsSince` 由 `merge-base`/`rev-list <baseHeadSha>..HEAD` 求得（载荷 `baseHeadSha` 为基线）。全程零污染（临时索引、不写任何 ref）。
- **预览错误口径**：控制器离线、30s 等待超时、回执 `success=false` 统一抛 `CHECKPOINT_PREVIEW_UNAVAILABLE`（`checkpoint preview unavailable`，见 §3.5），前端在弹窗内提示「预览不可用（控制器离线或超时），无法安全回滚」并禁止确认（不放行无预览的盲回滚）。
- **还原执行口径（`revert`）**：执行前**先捕获 pre-revert 保护快照**（同 §5.1 零污染口径，`isPreRevert` 语义位由调用方回执标记；**`skipPreRevert: true` 时跳过该步**——失败兜底回退与 undo 撤销复用本命令时传 `true`，避免兜底/撤销动作自身再生多余 pre-revert 私有引用）→ 临时索引 `read-tree <treeSha>` + `checkout-index` 写出目标文件 + 按显式删除清单删除多余 tracked 文件 + 清理目标树中不存在的 untracked 文件（**全部排除 `skippedPaths`**：被跳过文件保持磁盘现状，绝不删除/覆盖）→ 真实索引 `reset --mixed` 回当前 HEAD（索引语义见 §3.1.3）→ 回执成功/失败；**任何中途失败回执 `success=false` 并恢复磁盘于 pre-revert 状态**（不做部分还原后放弃；`skipPreRevert` 场景恢复至调用方给定的还原起点）；全程**不移动 HEAD、不产生提交**。

服务端行为（与 `git:worktree:add` 逐字同款）：等待回执（30s 超时）→ 成功结果缓存 Redis `git:checkpoint:preview:{requestId}` / `git:checkpoint:revert:{requestId}` / `git:checkpoint:prune:{requestId}`（EX 60）供 agent-api 轮询；**`preRevert` 快照由 agent-api 从 revert 回执落库为 `SessionCheckpoint(isPreRevert: true, revertMode: <本次模式>)`**（不走 `git:checkpoint:created` 上报通道，保证 Mutation 响应内 `preRevertCheckpointId` 确定性可得）。

#### 同会话热重建（Server → Controller RPC，`acp:rebuild`）

| 事件 | 载荷 | 回执 |
|---|---|---|
| `acp:rebuild` | `{ requestId, sessionId, serverType, cwd, mcpEndpoint?, mcpServers?, additionalDirectories?, modeId?, modelId?, providersSync?, systemPrompt?, context: { systemPrompt? \| prependBlocks? } }` | `acp:rebuild:result` `{ requestId, success, acpSessionId?, error? }` |

- **运行时配置全量下发（`runAcpBridgeStart` 必需，评审阻塞项 1）**：载荷中的 `serverType`/`cwd`/`mcpEndpoint`/`mcpServers`/`additionalDirectories`/`modeId`/`modelId`/`providersSync` 与 `acp:start`/`acp:resume` **同构全量下发**，由 agent-api 在编排时按 `resumeLocked` 同口径重派生（MCP endpoint 重签发、`providersSync` 重下发、mode/model 取会话当前值），保证重建后 MCP 工具集、模型/模式选择与 Provider 配置不丢失；`systemPrompt` 为**会话原始系统提示词**，与 `context.systemPrompt`（回滚点前上下文）**拼接而非覆盖**（原系统提示词在前、回滚上下文在后，`mode:'append'` 语义；路径 B 前置注入仅承载回滚上下文，原系统提示词照常走能力门控）。

- **专用命令而非 `acp:stop` + `acp:start` 串联**（生命周期闭环，评审阻塞项 4）：现有 `stopSessionWithAck` 会把 `Session.status` 写为 `ended` 并广播 `session:status: ended`，连带触发 `McpEndpointRevokeSubscriber` 吊销 MCP endpoint token 与 `session-lifecycle-subscriber` 终止态消费（影响工作流/工作组编排）；`acp:rebuild` 在**同一 Session & Worktree**内「停旧 `acpSessionId` → 拉新 ACP 运行时」但**全程不写 `ended`、不广播终止态、不吊销 MCP endpoint**，会话状态保持 `idling` 语义位（重建期间置瞬态 `running` 防并发，收敛回 `idling`）。
- **同步结果等待**：`acp:rebuild:result` 经 Redis 结果键 `acp:rebuild:{requestId}`（EX 60）回流（**区别于 fire-and-forget 的 `acp:start`**），`revertSessionToCheckpoint` Mutation 等待成功/失败（超时按失败处理，走 §5.3 兜底）。
- **`externalSessionId` 切换语义（评审阻塞项 1）**：重建**成功**后 controller-api 将回执 `acpSessionId` 写回 `Session.externalSessionId` 并刷新 Redis `session:{id}:acpSessionId` 缓存（`completeSessionStart` 同口径）；**失败不覆盖**旧 `externalSessionId`——兜底 `acp:resume` 仍以旧 `externalSessionId` 恢复旧运行时（否则 resume/fork 会拿到已废弃的 id）。

### 3.3 Redis 事件契约（agent-api 进程间）

| 通道 | 载荷 | 语义 |
|---|---|---|
| `session:checkpoint:ingest` | `{ sessionId, event: created, checkpoint: { turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial, skippedPaths?, turnMessageId? } }` | 轮次快照**上报落库专用**（controller-api 发布 → agent-api `checkpoint-subscriber` 订阅；**不经 session-sse**，防未落库脏事件透传前端，评审阻塞项 2）；落库幂等（`{sessionId, turnSeq}` 唯一索引 + upsert，多副本重复消费仅首插者二次发布） |
| `session:checkpoint` | `{ sessionId, event: created \| reverted \| undone \| rebuild-failed, checkpoint?/preRevertCheckpointId?/revertedMessageIds?/error? }` | 快照落库与回滚结果信封（**仅 agent-api 发布、`session-sse` 订阅回环**；`created` 携带含 `checkpoint.id` 的已落库全量信封，session-sse 仅转发含 `checkpoint.id` 者）；驱动 SSE `checkpoint:changed` |
| `session:message`（既有，增量） | input 载荷新增 `checkpointTurnId`（该 input 消息平台 id） | 供 agent-controller 捕获快照时回带 `turnMessageId`；**手动发送与 #720 待发队列派发同链路**（队列派发消息由 `addMessage` 落库后同走 `session:message` input 转发）——入参白名单随 `addMessage` 统一附加，排队消息执行前捕获的快照同样能正确回写 `AcpMessage.checkpointId` |
| `acp:rebuild`（`session:command` 增量） | 见 §3.2 | 同会话热重建下行；结果键 `acp:rebuild:{requestId}`（EX 60）供 Mutation 同步等待（区别于 fire-and-forget 的 `acp:start`） |
| RPC 结果键 | `git:checkpoint:preview:{requestId}` / `git:checkpoint:revert:{requestId}` / `git:checkpoint:prune:{requestId}`（EX 60） | agent-api 轮询（30 次 × 1s，同 `git:worktree:*` 模式） |
| 回滚分布式锁 | `session:revert-lock:{sessionId}`（SET NX EX 120，持有者续期） | 同一会话回滚互斥（多副本部署安全）；在途期间 `sendSessionMessage` / 队列派发一并拒绝（`REVERT_IN_PROGRESS`） |

### 3.4 SSE 事件契约（`contracts/agent-session-websocket.md` §4 增量口径）

#### `checkpoint:changed`（agent-api → 前端）

```jsonc
{
  "type": "checkpoint:changed",
  "data": {
    "sessionId": "…",
    "event": "created" | "reverted" | "undone" | "rebuild-failed",
    "checkpoint": { /* SessionCheckpoint 全量，event=created */ },
    "preRevertCheckpointId": "…",   // event=reverted / rebuild-failed
    "revertedMessageIds": ["…"],    // event=reverted（CODE_AND_CONVERSATION 受影响消息，含目标轮次 input，前端局部 patch，不整页重拉）
    "error": "…"                    // event=rebuild-failed
  }
}
```

口径：事件驱动前端刷新快照列表、时间线折叠区块与 notice；`revertedMessageIds` 用于局部 patch（数量 ≤ 单会话消息量，可控），避免整页重拉；**不复用 `session_error`**（其为 configId 专用，同 #720 `queue:error` 先例）。
**`event: created` 的前端局部 patch**：`git:checkpoint:created` 是异步上报回写 `AcpMessage.checkpointId`，而消息本体在发送时已推送前端——前端收到 `checkpoint:changed(event: created)` 时按 `checkpoint.turnMessageId` 局部 patch 对应消息的 `checkpointId`，确保「回滚到此轮次」按钮**无需刷新即可出现**（与消息本体到达顺序无关，patch 幂等：消息未到达时缓存 patch、消息到达时套用）。

### 3.5 错误码

| 错误（extensions.code / message） | 场景 | 处理方 |
|---|---|---|
| （逐字）`Session not found` | 会话不存在或非归属用户 | 既有口径，不泄露存在性 |
| （逐字）`session is ended` | 只读六场景（`assertSessionWritable`） | 既有口径 |
| `BAD_USER_INPUT` / `checkpoint not found` | checkpointId / preRevertCheckpointId 不存在或不属于该会话 | 前端提示并刷新快照 |
| `BAD_USER_INPUT` / `checkpoint is not revertible` | 对 `isPreRevert` 保护快照发起回滚 / 对非保护快照发起撤销 | 前端不应触发 |
| `SESSION_NOT_IDLING` / `session is not idling` | 会话 `running`（含 `requires_action`）/ `disconnected` / `ended` 等非 `idling` 发起回滚 | 前端提示稍后再试 |
| `CHECKPOINT_PREVIEW_UNAVAILABLE` / `checkpoint preview unavailable` | 预览 RPC 控制器离线 / 30s 超时 / 回执失败（统一口径，不细分） | 前端弹窗内提示并**禁止确认**（不放行无预览盲回滚） |
| `REVERT_BLOCKED_SHARED_PATH` / `workspace is shared by other active sessions` | 非 Worktree 且同 Git 仓库根（top-level）下存在其他活跃 `running`/`idling` 会话（含父子目录嵌套） | 前端提示风险，引导改用 Worktree 会话 |
| `REVERT_IN_PROGRESS` / `revert in progress` | 同一会话并发第二个回滚请求；或回滚在途期间 `sendSessionMessage` / 队列派发 | 前端提示等待（在途写一并拦截，防回滚中并发改盘） |
| `UNDO_NOT_SUPPORTED` / `undo is only available for code-only revert` | 对 `CODE_AND_CONVERSATION` 回滚的 pre-revert（`revertMode=CODE_AND_CONVERSATION`）调用撤销 | 前端不应触发（Toast 不提供入口） |
| `ACP_REBUILD_FAILED`（payload `success=false`，非 GraphQL error） | `acp:rebuild` 拉起失败/超时（磁盘已自动回退至 pre-revert、`reverted` 标记已撤销；随后尽力 `acp:resume` 恢复旧运行时） | 前端提示结果：恢复成功 → 可继续对话并重试回滚；恢复失败 → 提示「代码已回滚还原，会话运行环境未能恢复，请手动恢复会话」（会话按既有 resume 失败口径落 `disconnected`/`ended`，用户可手动 resume） |

- 非业务异常一律走既有 `SESSION_WRITE_ERROR_WHITELIST` 解析器模式：白名单外文案遮蔽为 `internal error`。
- 快照捕获失败（非 Git / 超时 / Git 异常）**不产生任何用户可见错误**（best-effort，§5.1）。

### 3.6 鉴权与多租户边界

| 维度 | 口径 |
|---|---|
| 归属校验 | 全部入口复用 `sessionService.findById`（`actorFilter(userId)` 归属）；非归属/不存在统一 `Session not found` |
| 写权限 | `revertSessionToCheckpoint` / `undoCheckpointRevert` 复用 `assertSessionWritable` → `assertControllerWritable`（只读六场景 → 逐字 `session is ended`，含 `WORKGROUP_MEMBER_FAILED` 仅放行 resume 的例外——回滚照旧拒绝）；读路径（`sessionCheckpoints` / `previewCheckpointRevert`）随会话归属校验，只读会话允许查看 |
| 租户/工作区隔离 | `SessionCheckpoint` 不设 `userId`/`tenantId`/`workspaceId`、不挂 tenant-scope / workspace-scope 插件（对齐 `acpmessages` 口径），访问控制完全经会话归属链继承 |
| 状态守卫 | 回滚仅 `Session.status = idling`（`requires_action` 映射 `running` 同拒）；同一会话**Redis 分布式锁**回滚互斥（`session:revert-lock:{sessionId}`，多副本安全） |
| 在途写拦截 | 回滚在途（持锁）期间同一会话的 `sendSessionMessage` / #720 队列派发一并拒绝（`REVERT_IN_PROGRESS`），防回滚过程中被新消息/自动派发并发改盘 |
| 共享目录守卫 | 非 Worktree（`worktreePath` 为空）会话按 **Git 仓库根（`git rev-parse --show-toplevel` 归一化 realpath）**判定共享：同仓库根下存在其他活跃（`running`/`idling`）会话（**含 `/repo` 与 `/repo/packages/foo` 这类父子目录嵌套**）即拒（`REVERT_BLOCKED_SHARED_PATH`）——回滚按 `worktreePath ?? cwd` 边界执行，但父子目录会话共享同一 Git 仓库对象库与彼此文件，必须一并拦截；Worktree 会话天然目录隔离，不做该检查 |
| 路径边界 | 还原与 untracked 清理严格限定 `worktreePath ?? cwd` 内，逐路径 `realpath` 校验不越界（严禁路径穿越与符号链接逃逸） |
| 生命周期 | 会话删除级联 `deleteMany`（同 `acpmessages` 口径）；会话关闭/归档触发 `git:checkpoint:prune` 清理控制器侧私有引用 |

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### sessioncheckpoints（SessionCheckpoint）— 新增聚合

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| sessionId | ObjectId → Session | 必填，index | 所属会话 |
| turnMessageId | ObjectId → AcpMessage | 可空 | 对应轮次 input 消息；pre-revert 保护快照为 null |
| turnSeq | Number | 必填 | 会话内单调递增轮次序号（私有引用 `refs/zag/checkpoints/<sessionId>/<turnSeq>` 命名位；由 agent-controller 分配并上报） |
| commitSha | String | 必填 | 快照提交（`commit-tree` 产物，父 = 捕获时 HEAD） |
| treeSha | String | 必填 | 快照树（`write-tree` 产物，还原目标） |
| baseHeadSha | String | 可空 | 捕获时 HEAD（非 Git 基线/无 HEAD 仓库为 null） |
| changedFilesCount | Number | 默认 0 | 快照相对 base 的变更文件数 |
| partial | Boolean | 默认 false | 存在超限跳过文件（大文件降级；还原不覆盖、不删除被跳过文件） |
| skippedPaths | [String] | 默认 [] | 被跳过的超大文件相对路径（**平台侧 ≤ 100 条截断，仅供展示**；完整清单由 agent-gear 存于快照 commit message trailer `zag-skipped:`，还原/清理排除以控制器侧完整清单为准——防 5,000 文件截断后超出部分被静默误删） |
| isPreRevert | Boolean | 默认 false | 回滚前保护快照（撤销回滚还原点） |
| revertMode | String | 可空 | `CODE_ONLY` / `CODE_AND_CONVERSATION`：该 pre-revert 快照来源的回滚模式（`isPreRevert=true` 时非空）；`undoCheckpointRevert` 仅接受 `CODE_ONLY`（否则 `UNDO_NOT_SUPPORTED`） |
| undoneAt | Date | 可空 | 撤销消费时间（被 `undoCheckpointRevert` 消费后置位）；undo 校验要求 `undoneAt=null`（防重复撤销），消费后退出「撤销窗口」特殊保留 |
| createdAt | Date | timestamps | — |

- **索引**：`{ sessionId: 1, turnSeq: -1 }` **unique**（列表与保留上限排序 + **幂等落库唯一约束**——多副本重复上报/重复消费唯一键冲突忽略，评审阻塞项 2）、`{ sessionId: 1, turnMessageId: 1 }`（回写 `AcpMessage.checkpointId` 关联查询）。
- **写方唯一**：agent-api（agent-gear 捕获上报 / controller-api 回执转述后落库）；controller-api / agent-gear 不读不写。
- **无 TTL**：快照元数据随会话留存审计；控制器侧私有引用按保留上限清理（§5.5）；会话删除级联 `deleteMany`。
- **不含代码内容**：快照内容仅存控制器本地私有引用（Git 对象库），平台只存上表元数据（隐私面最小化）。

#### acpmessages（AcpMessage）— 增量字段

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| checkpointId | ObjectId → SessionCheckpoint | 可空，默认 null | 该 input 消息执行前创建的轮次快照（回滚入口判定）；其余消息恒 null |
| reverted | Boolean | 默认 false | 已被「回滚代码与对话」标记折叠（不物理删除，前端折叠为「已回滚 N 条消息」）。**标记范围含目标轮次 input 消息本身**（`createdAt ≥ 目标轮次`）：状态已退回该轮执行前、原文已回填输入框，避免时间线「未折叠无回复的原消息 + 折叠回复 + 重发新消息」的重复割裂；上下文装配只取目标轮次**之前**且 `reverted=false` 的消息 |

- 既有索引不变；`reverted` 不加索引（折叠为渲染态，按消息页内计算）。
- `reverted` 批量更新（CODE_AND_CONVERSATION 成功后按 `createdAt ≥ 目标轮次` 批量 `updateMany`，**含目标轮次 input**）与撤销标记（rebuild-failed 自动回退时批量还原）均在 agent-api 事务外分批执行（单会话消息量可控）。

### 4.2 缓存与内存状态（Redis / 进程内）

| 项 | 口径 |
|---|---|
| Redis `git:checkpoint:preview:{requestId}` / `git:checkpoint:revert:{requestId}` / `git:checkpoint:prune:{requestId}` / `acp:rebuild:{requestId}` | RPC 结果键（EX 60），agent-api 轮询（30 次 × 1s，同 `git:worktree:*` 模式）；`acp:rebuild` 为同步结果等待（区别于 fire-and-forget `acp:start`） |
| Redis `session:checkpoint` | Pub/Sub 事件信封（非缓存），驱动 SSE `checkpoint:changed` |
| 回滚分布式锁 | **Redis 锁 `session:revert-lock:{sessionId}`**（SET NX EX 120 + 持有者续期，释放校验持有 token）：守卫 → pre-revert → 还原 → 编排原子可见，`REVERT_IN_PROGRESS` 防并发双回滚，**多副本部署安全**（评审建议 2；进程内 `Map` 仅作单副本快速短路，不作正确性依据）；持锁期间该会话 `sendSessionMessage` / 队列派发经同名键存在性检查一并拒绝 |
| 快照捕获计数器 | agent-controller 进程内 `Map<sessionId, turnSeq>`；冷启动/丢失时扫描 `refs/zag/checkpoints/<sessionId>/` 最大序号 +1 恢复（§5.1） |
| 无会话状态缓存 | 回滚守卫一律读库（`Session.status`）判定 |

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 零污染轮次快照（capture）

```mermaid
sequenceDiagram
    participant BR as AcpSessionBridge.processPrompt
    participant CK as CheckpointHandler
    participant G as Git（私有引用）
    participant CA as controller-api
    participant AP as agent-api

    BR->>BR: inputQueue 出队、prompt 派发前
    BR->>CK: capture(path, sessionId, turnSeq, turnMessageId)
    CK->>CK: 非 Git 目录 → 静默跳过（debug）
    CK->>G: GIT_INDEX_FILE=<临时索引> git add -A
    CK->>G: git write-tree → treeSha
    CK->>G: git commit-tree <treeSha> -p <HEAD> → commitSha
    CK->>G: update-ref refs/zag/checkpoints/<sessionId>/<turnSeq>
    CK->>CA: git:checkpoint:created 上报
    CA->>AP: Redis session:checkpoint(created)
    AP->>AP: 落库 SessionCheckpoint + 回写 AcpMessage.checkpointId
    BR->>BR: 继续 prompt 派发（快照失败不阻塞）
```

- **零污染口径**：全程使用独立临时索引（`GIT_INDEX_FILE=<tmp>`），不触碰用户暂存区、`HEAD`、工作区与 `git log`；`git add -A` 遵循 `.gitignore`、包含 untracked 文件；快照提交以捕获时 `HEAD` 为父提交（纯元数据关系，不移动任何分支引用）。
- **捕获时机**：`processPrompt` 出队执行前（含 `inputQueue` 全部出队路径）；运行中排队的消息在**实际执行前**捕获（反映最新磁盘状态）。
- **turnSeq 分配**：会话内单调递增（进程内计数器；冷启动扫描同会话既有私有引用最大序号 +1 恢复），ref 名 `refs/zag/checkpoints/<sessionId>/<turnSeq>`。
- **降级与保护**：非 Git 目录静默跳过（不报错不阻塞、不上报）；捕获整体超时（预算 5s）视为失败跳过；单文件 > 50MB 跳过该文件并 `partial: true`（`skippedPaths` 记录）；总变更文件数超限（如 5,000）截断标记 `partial`。**任何捕获失败均不影响 prompt 派发**（该轮无快照 = 该轮无回滚入口）。

### 5.2 还原与 pre-revert 保护（revert / undo）

```mermaid
sequenceDiagram
    participant AP as agent-api CheckpointService
    participant CA as controller-api
    participant CK as CheckpointHandler

    AP->>AP: 守卫矩阵（idling / 只读 / 共享仓库 / Redis 锁）
    AP->>CA: git:checkpoint:revert {treeSha, skippedPaths?, …}
    CA->>CK: RPC 转发
    CK->>CK: ① 捕获 pre-revert 保护快照（同 5.1 口径，skippedPaths 全量入 commit trailer）
    CK->>CK: ② 临时索引 read-tree <treeSha> + checkout-index 写出目标文件
    CK->>CK: ③ 显式删除清单删除多余 tracked 文件（排除 skippedPaths）
    CK->>CK: ④ 清理目标树中不存在的 untracked 文件（排除 skippedPaths）
    CK->>CK: ⑤ 真实索引 reset --mixed 回当前 HEAD（不动工作区/HEAD）
    CK-->>CA: result {success, preRevert: {…}}
    CA-->>AP: Redis 结果键
    AP->>AP: 落库 pre-revert SessionCheckpoint(isPreRevert=true, revertMode=本次模式)
    alt CODE_ONLY
        AP->>AP: 插入 notice 留痕（含撤销入口）
    else CODE_AND_CONVERSATION
        AP->>AP: ACP 热重建（5.3）
    end
```

- **pre-revert 保护快照**：还原执行前**必须**先打保护快照（同零污染口径），其 `preRevert` 描述随回执返回、由 agent-api 落库（`isPreRevert: true, revertMode: 本次模式`），作为「撤销回滚」与「重建失败自动回退」的还原点。
- **还原五步（替代裸 `read-tree --reset -u`，评审阻塞项 2）**：① pre-revert 快照 → ②**临时索引** `read-tree <treeSha>` + `checkout-index` 写出目标文件 → ③ 按**显式删除清单**（tracked 且不在目标树）删除多余文件 → ④ 清理目标树中不存在的 untracked 文件 → ⑤**真实索引 `reset --mixed` 回当前 HEAD**；②③④ 严格限定 `worktreePath ?? cwd` 内（逐路径 `realpath` 边界校验），任一步失败即回执 `success=false` 并恢复至 pre-revert 状态（不做部分还原后放弃）。
- **`skippedPaths` 全程排除（防 partial 误删，评审阻塞项 2）**：被跳过的超大文件**不在目标树中**，裸 `read-tree -u`/untracked 清理会将其**删除**——故 ②③④ 全部显式排除 `skippedPaths`（保持磁盘现状，不覆盖不删除）。清单来源**双保险**：控制器侧从目标快照 commit message trailer `zag-skipped:` 读取**完整清单**（权威），RPC 载荷 `skippedPaths`（平台截断数组）仅兜底——即使触发 5,000 文件上限、平台落库截断至 100 条，超出部分仍由 trailer 兜住，**不存在静默永久删除路径**。
- **索引语义（评审阻塞项 2）**：裸 `read-tree --reset -u` 覆写真实 `.git/index` 会让回滚差异全部进入 staged 区（暂存区污染）；临时索引方案下真实索引又会与工作区脱节。裁决：还原完成后**真实索引 `reset --mixed` 回当前 HEAD**（不动工作区）——回滚差异全部呈现为「未暂存修改」（新增文件为 untracked），暂存区干净，与「用户手工把文件改回该轮状态」同观感；回滚前的暂存内容被回滚语义覆盖（破坏性操作二次确认已告知）。§6.2「不触碰用户暂存区」约束**仅约束快照捕获路径**。
- **HEAD 已推进（评审阻塞项 2）**：快照后用户手工提交推进过 HEAD（`baseHeadSha ≠ 当前 HEAD`）：回滚**从不移动 HEAD、不产生提交、不改写 `git log`**——只把文件内容还原至目标快照；用户其后手工提交的**提交对象保留在历史中**，仅其文件内容被回滚覆盖。预览返回 `headAdvanced` / `commitsSince`，前端提示「快照后已有 N 个新提交，回滚仅还原文件内容，不回退提交历史」。
- **撤销回滚（undo）**：对 `isPreRevert && revertMode=CODE_ONLY && undoneAt=null` 的快照再次执行同口径还原（即还原回回滚前磁盘），成功后置 `undoneAt`（消费态，退出撤销窗口特殊保留）并插入 `notice`「已撤销回滚」留痕（追加式，不删除原 notice）；`revertMode=CODE_AND_CONVERSATION` → `UNDO_NOT_SUPPORTED`（已热重建运行时，撤销会分裂）。

### 5.3 CODE_AND_CONVERSATION：ACP 运行时热重建与上下文装配

```mermaid
flowchart TD
    A[还原代码至目标快照] --> B[acp:rebuild 同会话热重建<br/>停旧 acpSessionId → 拉新运行时<br/>不写 ended / 不吊销 MCP / 同步结果键]
    B --> C[前序轮次上下文装配<br/>目标轮次之前且 reverted=false 的消息<br/>长度截断预算]
    C --> D[上下文注入双路径<br/>systemPrompt 能力位 or 首条 prompt 前置注入]
    D --> E{重建成功?}
    E -->|否| F[自动回退磁盘至 pre-revert<br/>reverted 幂等复位<br/>（标记仅成功后写入）]
    F --> G[acp:resume 尽力恢复旧 externalSessionId]
    G --> H{恢复成功?}
    H -->|是| I[会话回 idling<br/>success=false 提示可重试]
    H -->|否| J[按既有 resume 失败口径落 disconnected/ended<br/>提示手动恢复会话<br/>代码与消息标记已一致，无分裂]
    E -->|是| K[目标轮次 input 及其之后消息<br/>批量 reverted: true]
    K --> L[插入 notice 留痕]
    L --> M[SSE checkpoint:changed<br/>前端折叠 + 原消息回填输入框]
```

- **热重建专用命令 `acp:rebuild`（评审阻塞项 4）**：**不可**直接串联现有 `acp:stop` + `acp:start`——`stopSessionWithAck` 会把 `Session.status` 写为 `ended` 并广播 `session:status: ended`，连带触发 `McpEndpointRevokeSubscriber` 吊销 MCP endpoint token 与 `session-lifecycle-subscriber` 终止态消费（影响工作流/工作组编排）；且 `acp:start` 是 fire-and-forget，无同步结果。`acp:rebuild` 在同一 Session & Worktree 内「停旧 `acpSessionId` → 拉新 ACP 运行时」，**全程不写 `ended`、不广播终止态、不吊销 MCP endpoint**（MCP endpoint 与会话身份保持有效），重建期间置瞬态 `running` 防并发、收敛回 `idling`；结果经 Redis 结果键 `acp:rebuild:{requestId}` **同步等待**（超时按失败处理走兜底）。
- **上下文装配（可复用模块）**：抽取「前序轮次上下文装配」模块——**只取目标轮次之前且 `reverted=false` 的消息**（目标轮次 input 已随回滚标记 `reverted`，不得混入），按轮次装配 input/output 摘要；**长度截断预算**：合并文本上限对齐 `systemPrompt` 既有 32,000 字符口径（token 预算按模型上下文留余量），超限**从最旧轮次起截断**（保留最近轮次），截断事实记入 notice/元数据；**后续 P1-6 Handoff 直接复用同一模块**（Issue 明确的抽离要求）。
- **上下文注入双路径（评审阻塞项 4）**：`resolveSystemPrompt()` 仅在 Agent 声明 `session.systemPrompt` 能力时下发、否则静默丢弃——故：
  - **路径 A（能力位命中）**：装配上下文经 `systemPrompt` 注入新运行时（既有能力门控口径不变）；
  - **路径 B（能力位未命中）**：由 bridge 在**重建后首轮 prompt 前置注入**（装配上下文作为内部前置块随首条 prompt 下发），该注入块标记**内部片段不落前端消息流**（沿用 `session_info_update` 元信息事件不落 `acpmessages` 的先例，`metadata.internalContext` 标记 + 上报侧过滤），前端时间线不出现污染。
- **失败兜底闭环（评审阻塞项 4）**：重建失败（进程异常 / 超时 / 协商失败 / 结果键超时）→ ① 自动以 `pre-revert` 快照回退磁盘（复用 `git:checkpoint:revert` + `skipPreRevert: true`）+ **目标范围 `reverted=false` 幂等复位**（`reverted` 标记仅在重建**成功后**写入，正常失败路径下此步为零操作；覆盖「标记已写、响应未成」的崩溃窗口，与 §5.6/API 断言口径一致）+ `rebuild-failed` 事件（代码/消息已一致）→ ② **尽力 `acp:resume` 恢复旧 `externalSessionId`**（失败兜底不覆盖 `Session.externalSessionId`，见 §3.2）：恢复成功 → 会话回 `idling`（与回滚前同态），payload `success=false` 提示「已恢复到回滚前状态，可重试」；恢复失败 → 会话按**既有 resume 失败口径**落 `disconnected`/`ended`，提示「代码已回滚还原，会话运行环境未能恢复，请手动恢复会话」——**代码、消息标记、运行时三者不一致状态绝不遗留**（运行时缺失有明确用户动作兜底）。
- **消息留痕**：成功后**目标轮次 input 消息及其之后**全部批量 `reverted: true`（`createdAt ≥ 目标轮次`；状态已退回该轮执行前、原文已回填输入框，时间线折叠避免与重发消息重复割裂），不物理删除；notice 记录模式、目标轮次与结果。

### 5.4 守卫矩阵（回滚前置检查）

| # | 守卫 | 条件 | 拒绝口径 |
|---|---|---|---|
| G1 | 归属 | `findById` `actorFilter(userId)` | `Session not found` |
| G2 | 只读 | `assertSessionWritable`（六场景，含 `WORKGROUP_MEMBER_FAILED` 例外照旧拒绝） | 逐字 `session is ended` |
| G3 | 状态 | `Session.status = idling`（`running`/`requires_action`/`disconnected`/`ended` 拒绝） | `SESSION_NOT_IDLING` |
| G4 | 共享仓库 | 非 Worktree 会话按 **Git top-level 根（归一化 realpath）**判定：同仓库根下存在其他活跃 `running`/`idling` 会话（**含父子目录嵌套**，如 `/repo` 与 `/repo/packages/foo` 共享同一仓库与彼此文件） | `REVERT_BLOCKED_SHARED_PATH` |
| G5 | 目标合法 | checkpoint 属于该会话、非 `isPreRevert`（回滚）/ `isPreRevert && revertMode=CODE_ONLY && undoneAt=null`（撤销） | `checkpoint not found` / `checkpoint is not revertible` / `UNDO_NOT_SUPPORTED` |
| G6 | 互斥 | Redis 分布式锁 `session:revert-lock:{sessionId}` 获取成功（多副本安全） | `REVERT_IN_PROGRESS` |
| G7 | 在途写拦截 | 回滚持锁期间，该会话 `sendSessionMessage` / #720 队列派发入口先查锁存在性 | `REVERT_IN_PROGRESS`（防回滚中被新消息/自动派发并发改盘） |

### 5.5 保留与清理

- **单会话保留上限 50 个私有引用**：捕获成功后本地自清理（按 `turnSeq` 升序淘汰最旧）；最近一次回滚的 `pre-revert` 快照在「撤销窗口」内（`isPreRevert=true && undoneAt=null` 且撤销入口存在）优先保留（不被上限淘汰）。
- **撤销消费态**：`undoCheckpointRevert` 成功后置 `undoneAt`——退出撤销窗口特殊保留（随上限正常淘汰），且防重复撤销（`undoneAt ≠ null` 再调报 `checkpoint not found`）；`CODE_AND_CONVERSATION` 来源的 pre-revert（`revertMode=CODE_AND_CONVERSATION`）无撤销窗口（`UNDO_NOT_SUPPORTED`），仅作失败回退还原点。
- **会话关闭 / 归档**：异步下发 `git:checkpoint:prune`（`keep=0` 全清）清理控制器侧私有引用；快照元数据随会话留存审计（会话删除才级联 `deleteMany`）。
- **pre-revert 快照生命周期**：随同一保留上限管理；被撤销消费（`undoneAt` 置位）后不再特殊保留。

### 5.6 前端交互模型（设计口径）

| 交互 | 口径 |
|---|---|
| 回滚入口 | `MessageActions` 扩展挂载条件至「带 `checkpointId` 的 user 消息」（沿用悬浮显现约定）；无快照消息不渲染入口；`checkpoint:changed(event: created)` 按 `checkpoint.turnMessageId` **局部 patch 消息 `checkpointId`**（patch 幂等：消息未达时缓存、到达时套用），按钮**无需刷新即可出现** |
| 确认弹窗 | 复用 `ConfirmDialog`（破坏性操作二次确认）：`previewCheckpointRevert` 影响预览（modified/added/deleted 分组 + 数量统计 + `partial` 时 `skippedPaths` 提示 + `headAdvanced` 时「快照后已有 N 个新提交，回滚仅还原文件内容」提示）、模式切换（仅回滚代码 / 回滚代码与对话（可修改重发））与模式说明、确认按钮文案随模式变化；**预览不可用（`CHECKPOINT_PREVIEW_UNAVAILABLE`）时提示并禁用确认**（不放行无预览盲回滚） |
| 完成反馈 | `sonner` Toast：`CODE_ONLY` 附「撤销回滚」快捷按钮（`undoCheckpointRevert`）；`CODE_AND_CONVERSATION` 不提供撤销（提示已重建，可修改重发） |
| 时间线折叠 | 连续 `reverted: true` 消息折叠为「已回滚 N 条消息（点击展开查看）」（**含目标轮次 input**，N = 目标轮次及其之后的全部标记消息；复用 `AcpCard` 受控折叠 + `expandedOverrides` 模式）；notice 复用 `NoticeCard` 渲染回滚留痕 |
| 原消息回填 | `InputBox` 新增外部回填通道（imperative handle 或 composer store 动作，规避受控化重构）：`CODE_AND_CONVERSATION` 完成后将 `restoredPromptText` 回填输入框供修改重发（原消息已折叠，时间线不重复）；既有草稿持久化（localStorage）口径不变 |
| 实时同步 | `checkpoint:changed` 事件驱动：`created` 刷新快照 + patch 消息入口、`reverted`/`undone` 局部 patch 消息折叠态与 notice、`rebuild-failed` 提示并还原折叠态 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 快照载体 | Git plumbing 私有引用（临时索引 + write-tree/commit-tree） | `git stash` / 临时分支 commit | **A** | B 会触碰暂存区/`HEAD`/`git log`（违背「零污染」硬要求）；私有引用不进用户历史、不占分支位 |
| D2 | 快照粒度 | 轮次级（`processPrompt` 执行前） | 消息发送时 / 定时 | **A**（Issue 规定） | 执行前捕获反映真实执行起点；运行中排队消息在实际执行前捕获才与「回滚到此轮次」语义对齐 |
| D3 | 轮次序号 | 会话内单调递增 `turnSeq`（controller 分配 + 冷启动扫描恢复） | 毫秒时间戳 / 消息 id | **A** | ref 命名稳定可排序、保留上限语义清晰；会话内 prompt 串行（bridge 出队）天然无并发冲突 |
| D4 | 捕获失败策略 | best-effort 静默跳过 | 失败阻塞 prompt / 报错 | **A** | 快照是增强能力，绝不允许拖垮消息主链路；无快照 = 无入口，自然降级 |
| D5 | 还原语义 | 临时索引写出 + 显式删除清单 + 真实索引回 HEAD（`skippedPaths` 全程排除） | `git read-tree --reset -u <treeSha>` | **A**（评审阻塞项 2 修正） | 裸 `read-tree --reset -u` ① 覆写真实 `.git/index` 造成暂存区污染（回滚差异全进 staged）② 无法排除 `skippedPaths`（partial 快照会**删除**被跳过文件）；临时索引 + 显式删除清单可控排除，`reset --mixed` 回 HEAD 使结果呈「未暂存修改」与手工改回同观感 |
| D6 | 状态分裂防护 | pre-revert 保护快照 + 重建失败自动回退 | 重建失败仅报错 | **A**（Issue 硬约束，T3 Code 教训） | 报错不回退会留下「代码已回滚但运行时/消息未回滚」的分裂现场 |
| D7 | 撤销回滚范围 | 仅 `CODE_ONLY` 开放 | 两模式都支持 | **A**（#718 评审 + PRD 验收口径） | `CODE_AND_CONVERSATION` 已重建 ACP 运行时，撤销会造成对话-运行时分裂（与 D6 矛盾）；反悔路径 = 回填原消息修改重发 |
| D8 | 消息留痕 | `reverted` 标记折叠（不物理删除）；**`CODE_AND_CONVERSATION` 标记范围含目标轮次 input**（`createdAt ≥ 目标轮次`） | 物理删除 / 无留痕 / 目标轮次不标记 | **A**（Issue 硬要求 + 评审阻塞项 5 修正） | 历史可审计、可展开查看（折叠是渲染态不是数据态）；目标轮次不标记会导致「未折叠无回复的原消息 + 折叠回复 + 重发新消息」重复割裂，且上下文装配会误拼未执行的原消息——一并标记后装配只取该轮之前 `reverted=false` 消息，语义闭合 |
| D9 | 运行时重建 | `acp:rebuild` 同会话热重建（不写 `ended`、不吊销 MCP、同步结果键） | 串联 `acp:stop` + `acp:start` | **A**（评审阻塞项 4 修正） | `acp:stop` 写 `ended` 并广播终止态会连带吊销 MCP endpoint token、触发工作流/工作组终止消费；`acp:start` fire-and-forget 无同步结果。热重建保持会话身份/工作区/配置连续，`session/fork` 整会话语义亦不符合「Edit from here」体验 |
| D10 | 上下文装配 | 抽离可复用「前序轮次上下文装配」模块 | 内联在回滚编排里 | **A**（Issue 明确要求） | P1-6 Handoff 直接复用，避免两处实现漂移 |
| D11 | pre-revert 落库通道 | revert 回执转述落库 | 走 `git:checkpoint:created` 上报 | **A** | Mutation 响应需确定性携带 `preRevertCheckpointId`；上报通道异步有竞态 |
| D12 | `reverted` 同步 | SSE 事件携带 `revertedMessageIds` 局部 patch | 整页重拉消息 | **A** | 局部 patch 秒级、无闪烁、不丢滚动位置；消息量可控 |
| D13 | 回填输入框 | `InputBox` imperative handle / composer store 动作 | 受控化重构 | **A** | 受控化波及既有草稿持久化与 IME 处理（frontend-rules 输入陷阱），imperative 通道增量最小 |
| D14 | 快照内容存储 | 控制器本地私有引用（平台仅存元数据） | 快照内容上云存储 | **A** | 代码内容不出用户执行环境（隐私面最小）；元数据足够支撑预览与审计 |
| D15 | 重建失败可见性 | payload `success=false` + `error` | 抛 GraphQL error | **A** | 需携带「已自动回退至 pre-revert」的结果信息，error 形态无法结构化表达；守卫类前置失败仍走 GraphQL error（§3.5） |
| D16 | 共享目录判定 | 非 Worktree 按 **Git top-level 根**（归一化 realpath）判定，含父子目录嵌套 | `cwd` 字符串全等比对 | **A**（Issue 硬约束 + 评审建议 3 修正） | `/repo` 与 `/repo/packages/foo` 共享同一 Git 仓库与彼此文件，`cwd` 全等会漏判；按仓库根判定才真正防误伤 |
| D17 | 预览计算位置 | 控制器侧 `git:checkpoint:preview` RPC（临时索引建当前磁盘树 + `diff-tree`） | agent-api 侧计算 | **A**（评审阻塞项 1） | Git 对象库与工作区均在 agent-controller，agent-api 无文件树；临时索引构建当前磁盘树可覆盖 untracked（裸 `diff-tree` 只能比对既有 tree）；离线/超时统一 `CHECKPOINT_PREVIEW_UNAVAILABLE` 并禁确认 |
| D18 | `skippedPaths` 完整性 | 完整清单存快照 commit message trailer（`zag-skipped:`），平台数组仅展示 | 仅依赖平台落库数组（≤100 截断） | **A**（评审阻塞项 2） | 5,000 文件上限截断后超出 100 条的跳过文件会被静默永久删除；trailer 随快照对象保存、控制器本地可完整读取，还原/清理排除以此为准（RPC 载荷兜底） |
| D19 | undo 校验与消费态 | `SessionCheckpoint` 增 `revertMode` + `undoneAt` | 仅 `isPreRevert` 布尔 | **A**（评审阻塞项 3） | `UNDO_NOT_SUPPORTED` 需按来源模式区分、防重复撤销与撤销窗口退出需消费态字段，仅布尔无法表达 |
| D20 | 重建失败运行时兜底 | 回退磁盘 + 撤销标记后**尽力 `acp:resume` 旧 `externalSessionId`**，恢复失败落既有 resume 失败终态 + 明确提示 | 仅回退磁盘/标记 | **A**（评审阻塞项 4） | 旧进程已退出、`startSession` 失败会置 `ended`——不补运行时兜底会留下「代码已回退但会话不可用」的隐性分裂；resume 成功回 `idling`（同态可重试），失败有明确用户动作（手动恢复会话） |
| D21 | 上下文注入 | 双路径：`systemPrompt` 能力位命中走注入；未命中走**首轮 prompt 前置注入**（内部片段不落消息流） | 仅 `systemPrompt` | **A**（评审阻塞项 4） | `resolveSystemPrompt()` 对未声明能力的 Agent 静默丢弃，单路径会让无 `systemPrompt` 能力的 Harness 丢失回滚点前上下文；前置注入沿用元信息事件不落 `acpmessages` 先例防时间线污染 |
| D22 | 回滚互斥 | Redis 分布式锁 + 在途写拦截（`sendSessionMessage` / 队列派发同拒） | 进程内 `Map` 互斥 | **A**（评审建议 2） | 多副本部署下进程内锁失效；回滚在途不拦新消息会被自动/手动消息并发改盘 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `git-handler.ts` / `worktree-handler.ts`（Git 命令封装纪律、`shellQuote` 转义）、`AcpSessionBridge.processPrompt` 出队链、`session-command.ts` 命令分发与 Redis 结果键模式、`assertSessionWritable` 只读判定、`session-sse` 广播、前端 `ConfirmDialog`/`AcpCard`/`NoticeCard`/`sonner` | 全部为既有链路/范式复用 |
| 依赖 | `contracts/agent-session.graphql` / `agent-session-websocket.md` 增量（§3） | 契约先行；前端 L1 codegen 依赖契约落地 |
| 约束 | **ACP SDK 无原生 rollback**（`@agentclientprotocol/sdk@2.12.0` 仅整会话 `session/fork`）：`CODE_AND_CONVERSATION` 仅能平台侧重建运行时（D9） | Issue 现状基线 |
| 约束 | **快照捕获零污染**：不触碰用户暂存区 / `HEAD` / `git log` / 工作区文件；**回滚**是用户显式破坏性操作，会整体改写工作区并将真实索引 `reset --mixed` 回 HEAD（暂存内容随回滚覆盖，二次确认告知），但从不移动 HEAD、不产生提交 | Issue 硬要求（D1/D5） |
| 约束 | 权限/隔离/只读六场景拦截与 `sendSessionMessage` / `cancelGeneration` 逐字一致（含 `WORKGROUP_MEMBER_FAILED` 例外） | §3.6 |
| 约束 | 还原路径严格限定 `worktreePath ?? cwd` 边界内，严禁路径穿越 | §3.6 / D5 |
| 约束 | `AcpMessage` 为追加式留档 + v2 `messageId` upsert 合并语义：`reverted` 批量标记按文档维度更新，不改写消息内容 | §4.1 |
| 约束 | GraphQL `SessionStatus` 枚举不新增破坏性取值；`AcpMessageType` 不新增枚举值（notice 复用既有值） | 既有契约红线 |
| 约束 | 提案/领域模型与实现同分支同 PR；实现阶段发现不一致以代码为准回写领域模型 | `common-rules.md` Domain Model Sync |

## 7. 非功能需求

### 7.1 性能

| 指标 | 口径 |
|---|---|
| 快照捕获延迟 | 正常规模仓库 P95 ≤ 500ms；整体超时 5s 降级跳过（绝不阻塞 prompt 派发，D4） |
| 回滚预览 | `git:checkpoint:preview` RPC 全链 P95 ≤ 1s（临时索引构建 + tree 级差异，元数据级计算不读文件内容）；控制器离线/超时即失败禁确认，不阻塞弹窗打开 |
| 回滚执行 | 还原五步（pre-revert + 临时索引 read-tree/checkout-index + 显式删除清单 + untracked 清理 + 真实索引回 HEAD）P95 ≤ 5s（正常规模改动）；ACP 重建另计（拉起 Harness 固有耗时） |
| SSE 载荷 | `checkpoint:changed` 事件 KB 级（`revertedMessageIds` 仅 id 列表）；无 base64 / 无代码内容 |
| 存储 | 私有引用复用 Git 对象库（增量对象，天然去重）；单会话上限 50 个 + 大文件降级防膨胀 |

### 7.2 安全

- 归属/只读/状态/共享目录守卫见 §3.6 / §5.4；不新增任何越权路径。
- **路径边界**：还原与 untracked 清理逐路径 `realpath` 校验限定 `worktreePath ?? cwd` 内（防路径穿越与符号链接逃逸）。
- **隐私面**：快照代码内容仅存控制器本地私有引用；平台仅存元数据（sha/计数/路径 ≤ 100 条截断）；`skippedPaths`/文件路径按 `REDACT_PATHS` 脱敏口径进日志；提示词原文（`restoredPromptText`）不进日志。
- 还原属破坏性操作：前端二次确认（`ConfirmDialog`）+ 影响预览 + pre-revert 可撤销（`CODE_ONLY`）。

### 7.3 可观测性

- **日志**（pino 契约口径，`component: 'git-checkpoint'`）：快照捕获成功 / 降级跳过（`partial`/非 Git/超时）、回滚发起 / 成功 / 失败、pre-revert 自动回退、ACP 重建失败、prune 清理各 `info`/`error` 至多一次（含 `sessionId`、`turnSeq`、`changedFilesCount`、`durationMs`）；捕获细节 `debug`；错误对象进 `err` 字段；禁 `console`、禁 variadic 签名（`no-console` 守卫覆盖）。
- **链路**：快照捕获与回滚编排入口各开一个 span（每轮一次/用户操作一次，低频链路，不逐条开 span）；Redis 发布经 `publishJson` 携带 `_meta.traceparent`；Socket.IO 回调入口显式 `runWithLogContext` 保上下文延续。
- **指标口径**（埋点位置设计）：快照捕获成功率 / `partial` 率 / 捕获耗时分布、回滚发起数（按模式）/ 成功率 / 失败自动回退次数、ACP 重建成功率、prune 清理数量。

## 8. 项目结构（模块落位）

> 仅模块落位（设计口径）；文件级改动清单与任务拆解由下游「实现方案」负责。

| 位置 | 落位内容 |
|---|---|
| `contracts/` | `agent-session.graphql`（§3.1）、`agent-session-websocket.md`（§3.2/§3.4） |
| `packages/agent-controller/src/` | `CheckpointHandler`（快照捕获 / pre-revert / read-tree 还原 / 边界清理 / prune）；`acp/bridge.ts` `processPrompt` 捕获钩子；`socketio-client.ts` `git:checkpoint:created` 上报与 `git:checkpoint:revert`/`prune` RPC |
| `servers/controller-api/src/services/` | `session-command.ts` `git:checkpoint:*` 分支与白名单字段；`socketio.ts` 上报受理与结果回流（Redis 结果键） |
| `servers/agent-api/src/models/` | `SessionCheckpoint` Mongoose 模型（§4.1）；`AcpMessage` 增量字段 |
| `servers/agent-api/src/services/` | `CheckpointService`（守卫矩阵 / 模式编排 / pre-revert 落库 / 失败自动回退 / 上下文装配调用）；`session-sse` `checkpoint:changed` 广播 |
| `servers/agent-api/src/graphql/` | `SessionCheckpoint`/`CheckpointRevertPreview`/`RevertCheckpointPayload` schema、Query/Mutation resolver、白名单错误口径 |
| `apps/agent-web/src/components/session/` | `MessageActions` 回滚入口、回滚确认弹窗（影响预览 + 模式切换）、`MessageList` reverted 折叠区块、`InputBox` 回填通道、Toast 撤销入口 |
| `apps/agent-web/src/graphql/` | Query/Mutation 文档与 codegen 类型（`graphql:codegen` 生成物随代码提交） |
| `docs/knowledges/domain/` | 领域模型同步（见头部「领域模型影响」） |

## 9. 测试策略（设计维度）

> 仅测试设计维度（覆盖面策略），逐用例矩阵由下游「实现方案」按 TDD（红-绿-重构）展开。

- **快照零污染（核心回归）**：捕获前后断言用户 `git status --porcelain` / 暂存区（`git diff --cached`）/ `HEAD` / `git log` 逐字节不变；untracked 文件纳入快照、`.gitignore` 遵循；非 Git 目录静默跳过；大文件跳过 `partial` 降级与 `skippedPaths`；#720 队列派发消息执行前捕获同样回写 `checkpointId`。
- **还原语义**：modified/added/deleted 三类文件准确还原；untracked 清理仅限目标树不存在者；路径边界（含符号链接逃逸用例）拒绝越界；**索引语义断言**（还原后 `git diff --cached` 为空、差异呈未暂存）；**HEAD 已推进场景**（不移动 HEAD、不回退提交、`headAdvanced` 提示）。
- **partial 保护（重点回归）**：被跳过文件（tracked 与 untracked 两种）在还原/清理后**原样保留**；5,000 文件上限截断下平台数组仅 100 条时，trailer 完整清单兜底不误删（评审阻塞项 2）。
- **pre-revert 与撤销**：pre-revert 快照创建与落库（`revertMode` 正确）；`CODE_ONLY` 撤销恢复回滚前状态 + notice 留痕 + `undoneAt` 置位防重复撤销；`CODE_AND_CONVERSATION` 撤销报 `UNDO_NOT_SUPPORTED`。
- **热重建闭环（重点回归）**：`acp:rebuild` 全程不写 `ended` / 不吊销 MCP endpoint / 不触发终止态消费；同步结果键超时按失败处理；**重建失败兜底**——磁盘回退 pre-revert、`reverted` 撤销、`acp:resume` 恢复旧 `externalSessionId` 成功回 `idling` / 失败落既有 resume 失败终态并提示，代码/消息/运行时三态一致。
- **上下文装配**：只取目标轮次之前且 `reverted=false` 的消息（目标轮次 input 不混入）；长度截断预算（从最旧截断）；`systemPrompt` 能力位双路径（未命中走首轮 prompt 前置注入且不落前端消息流）。
- **守卫矩阵**：G1-G7 逐场景拒绝与逐字文案断言（只读六场景、`running` 拦截、**共享仓库根判定含父子目录嵌套**、Redis 锁并发双回滚互斥、**在途写拦截**（回滚中 `sendSessionMessage`/队列派发被拒））。
- **消息留痕**：`reverted` 批量标记范围（**含目标轮次 input**，`createdAt ≥ 目标轮次`）；notice 插入内容；不物理删除断言。
- **契约载荷**：`SessionCheckpoint`（`revertMode`/`undoneAt`）/`CheckpointRevertPreview`（`skippedPaths`/`headAdvanced`/`commitsSince`）/`RevertCheckpointPayload` 字段口径、`checkpoint:changed` 事件四种 event 形态（含 `created` 的 `turnMessageId` patch 幂等）、`restoredPromptText` 缺失降级、错误码逐字（含 `CHECKPOINT_PREVIEW_UNAVAILABLE`）。
- **前端**：user 消息回滚入口显隐（有/无 `checkpointId`）与 `created` 事件免刷新出现、确认弹窗影响预览与模式切换、**预览不可用禁确认**、Toast 撤销入口（仅 `CODE_ONLY`）、reverted 折叠/展开（「已回滚 N 条消息」含目标轮次）、原消息回填与修改重发、长路径/长消息防横向溢出（L2 browser `expectNoHorizontalOverflow`）。
- **分层落位**：L1 codegen 契约一致（`graphql:check` + `tsc -b`）；L2 unit（守卫矩阵/标记范围/序号分配纯逻辑）+ browser（弹窗/折叠/回填交互）；L3 `tests/api`（快照上报落库、回滚编排、热重建失败回退、只读与在途写拦截，fake controller 延迟变体）；L4 黄金路径 E2E ≤ 2 条（CODE_ONLY 回滚+撤销；CODE_AND_CONVERSATION 回滚+重发）。
- **既有基线**：`sendSessionMessage` / 队列 / 纠偏存量测试零回归；Git 命令封装沿用 `shellQuote` 转义测试口径。

## 10. 验收标准

1. **零污染快照**：Git 会话每轮 prompt 前自动生成私有引用快照（含队列派发消息），用户 `git log` / `git status` / 暂存区完全不受影响；非 Git 目录静默降级（PRD 功能点 1）。
2. **影响预览**：带 `checkpointId` 的用户消息展示「回滚到此轮次」入口（`created` 事件免刷新出现），确认弹窗经控制器侧 RPC 准确展示受影响文件与增删统计、`partial` 与 `headAdvanced` 提示；预览不可用禁确认（PRD 功能点 2）。
3. **CODE_ONLY**：准确还原修改/新增/删除文件（被跳过文件原样保留、暂存区干净、HEAD 不动），插入系统 `notice` 且支持「撤销回滚」（恢复回滚前状态、防重复撤销）（PRD 功能点 3）。
4. **CODE_AND_CONVERSATION**：不物理删除历史消息（`reverted` 折叠留痕，**含目标轮次 input**），经 `acp:rebuild` 同会话热重建干净 ACP 运行时（不写 `ended`/不吊销 MCP，注入回滚点前上下文双路径），支持原提示词回填输入框（PRD 功能点 4）。
5. **零分裂**：热重建失败时自动回退磁盘至 `pre-revert` 并撤销标记，尽力恢复旧运行时（恢复失败落既有终态并明确提示），代码/消息/运行时三态一致（PRD 功能点 4/5）。
6. **守卫**：`running` 状态、共享 Git 仓库根（含父子目录）与在途回滚并发写正确拦截并给出明确提示；只读六场景与归属校验与现有发送口径逐字一致（PRD 功能点 5）。
7. **契约与领域模型同步**：`contracts/` 与 `docs/knowledges/domain/` 同步更新；快照零污染单测、大文件 `partial` 降级与防误删、共享仓库拦截、热重建失败自动回退、前端折叠与回填交互测试齐备（TDD，矩阵由下游展开）。

## 11. 相关文档

- PRD：`docs/product/draft/20261208-git-checkpoint-revert.md`
- Issue：[#721 本需求](https://github.com/Deliay/z-agent-gear/issues/721) / [#718 父方案](https://github.com/Deliay/z-agent-gear/issues/718) / [#616 参考调研](https://github.com/Deliay/z-agent-gear/issues/616)
- 契约：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/observability.md`（日志/脱敏/传播口径）
- 领域模型：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 规范：`docs/engineering/backend-rules.md`、`frontend-rules.md`、`frontend-testing-architecture.md`、`ui-ux-standards.md`、`common-rules.md`
- 相关提案：`docs/engineering/proposals/20261207-feat-prompt-queue-steering.md`（per-session 互斥 / Redis 结果键 / SSE 事件先例）、`20260523-feat-git-worktree-support.md`（Worktree 命令族先例）、`20261205-feat-acp-session-experience.md`（ACP 运行时操作先例）
