---
description: 轮次级 Git Checkpoint 与一键回滚（Revert to Message）提案——Git plumbing 零污染轮次快照（私有 ref）与 pre-revert 保护快照、CODE_ONLY / CODE_AND_CONVERSATION 双模式回滚与 ACP 运行时重建（前序轮次上下文装配可复用）、SessionCheckpoint 聚合与 checkpoint 命令族/事件契约、守卫矩阵与零分裂兜底的技术设计（不含实施步骤）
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
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（聚合清单 + SessionCheckpoint 聚合、消息模型 `checkpointId`/`reverted`、领域事件 `git:checkpoint:*` / `session:checkpoint` / SSE `checkpoint:changed`、核心不变量与口径陷阱）+ `50-会话与交互/01-聚合与实体.md`（SessionCheckpoint 字段级明细、AcpMessage 增量字段）+ `30-控制器/00-上下文概览.md`（agent-controller Git 快照与回滚命令族、对外契约覆盖）+ `01-通用语言-术语表.md`（轮次快照 / pre-revert 保护快照 / 回滚到此轮次 / 已回滚消息）+ `02-上下文地图.md`（集成事件清单补 `git:checkpoint:*` / `session:checkpoint` / SSE `checkpoint:changed`）；`00-领域模型库-索引.md` 无文档增删不改。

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
2. **双模式一键回滚**：`revertSessionToCheckpoint(mode)` 支持 `CODE_ONLY` / `CODE_AND_CONVERSATION`；还原使用 `git read-tree --reset -u` + 边界内 untracked 清理；执行前自动创建 `pre-revert` 保护快照（`undoCheckpointRevert` 的还原点）。
3. **零分裂兜底**：`CODE_AND_CONVERSATION` 在同一 Session & Worktree 内重建干净 ACP 运行时（注入回滚点前上下文，装配模块抽象为可复用、供 P1-6 Handoff 复用）；重建失败自动回退磁盘至 `pre-revert` 并撤销 `reverted` 标记。
4. **留痕不删史**：回滚不物理删除消息——`AcpMessage.reverted: true` 折叠留痕 + 系统 `notice` 留痕；目标轮次原文经 `restoredPromptText` 回填输入框。
5. **守卫矩阵**：仅 `idling` 可回滚；`assertSessionWritable` 只读六场景逐字拦截；共享非 Worktree 目录（存在其他活跃会话）拒绝；路径边界严禁穿越。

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
| `CheckpointHandler`（agent-controller，新增） | 零污染快照捕获、pre-revert 快照、read-tree 还原、边界内 untracked 清理、私有 ref 保留清理 | 独立 `GIT_INDEX_FILE` 临时索引；`shellQuote` 参数转义（沿用 `worktree-handler.ts` 既有纪律）；路径边界校验 |
| `AcpSessionBridge.processPrompt`（agent-controller） | 轮次捕获钩子（出队执行前） | best-effort：非 Git / 超时 / 异常静默跳过，不阻塞 prompt 派发 |
| `CheckpointService`（agent-api，新增） | 守卫矩阵、回滚模式编排、pre-revert 落库、失败自动回退编排、`restoredPromptText` 返回 | 复用 `assertSessionWritable`；per-session 回滚互斥 |
| `SessionCheckpoint` 模型（agent-api，新增） | 快照元数据持久化（唯一写方） | 无 userId/tenantId，靠会话归属鉴权（同 `acpmessages`） |
| `session-command` / `socketio`（controller-api） | `git:checkpoint:revert` 转发 + `git:checkpoint:created` 上报中继 | 沿用 8 个 `git:*` 命令的 RPC + Redis 结果键模式 |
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
  # 回滚代码与对话：还原代码 + 后续消息 reverted 折叠 + 同会话重建 ACP 运行时（注入回滚点前上下文）+ 原消息回填；不支持撤销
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
  createdAt: String!
}

# 回滚影响预览（确认弹窗用）
type CheckpointRevertPreview {
  # 将受影响的文件列表（相对会话工作目录路径）
  files: [CheckpointRevertFile!]!
  modifiedCount: Int!
  addedCount: Int!
  deletedCount: Int!
  # 目标快照为 partial 时为 true（被跳过的超大文件不在还原范围）
  partial: Boolean!
  # partial 时被跳过的文件路径（提示用）
  skippedPaths: [String!]!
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
  # true = 已被「回滚代码与对话」标记折叠（不物理删除，前端默认折叠为「已回滚 N 条消息」）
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
| 目标校验 | `checkpointId` / `preRevertCheckpointId` 必须属于 `sessionId`，否则 `checkpoint not found`（不泄露存在性）；`previewCheckpointRevert` 目标为 `isPreRevert` 快照时报 `BAD_USER_INPUT`（保护快照不是回滚目标） |
| 还原语义 | 将 `worktreePath ?? cwd` 的文件树还原至目标快照 `treeSha`：`git read-tree --reset -u` + 清理目标树中不存在的 untracked 文件（严格限定目录边界内，严禁路径穿越）；`partial` 快照被跳过的文件不参与还原（预览 `skippedPaths` 提示） |
| `restoredPromptText` | 目标轮次 `turnMessageId` 对应 input 消息的合并文本（`AcpMessage.content` 同口径）；消息缺失/为空返回 `null`（不影响代码回滚） |
| `CODE_AND_CONVERSATION` 成功后 | 目标轮次**之后**的消息（`createdAt` 大于目标轮次 input 消息，含目标轮次之后的 input/output/notice 等全部）批量置 `reverted: true`；目标轮次本身不标记；插入系统 `notice` 留痕 |
| `CODE_ONLY` 成功后 | 不改任何消息标记；插入系统 `notice` 留痕（含目标轮次、模式、`preRevertCheckpointId` 撤销入口信息） |
| 撤销回滚 | 仅接受 `isPreRevert` 快照且仅对 `CODE_ONLY` 回滚开放；成功后插入 `notice`「已撤销回滚」留痕（追加式，不删除原 notice） |
| ACP 运行时重建失败 | `success=false` + `error`（**不抛 GraphQL 错误**，需携带自动回退结果）：磁盘已自动回退至 `pre-revert`、`reverted` 标记已撤销，前端提示可重试 |
| 一次一会话 | 同一会话同时仅允许一个回滚在途（进程内互斥 + `idling` 守卫）；并发第二个请求拒绝 `revert in progress` |

### 3.2 WS 命令契约（`contracts/agent-session-websocket.md` §3 增量口径）

#### 快照上报（Controller → Server，自动捕获）

| 事件 | 载荷 | 说明 |
|---|---|---|
| `git:checkpoint:created` | `{ sessionId, path, turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial, skippedPaths?, turnMessageId? }` | `processPrompt` 出队执行前捕获成功后上报；`turnMessageId` 取自 `session:message` input 载荷新增字段 `checkpointTurnId`（agent-api 在下发 input 消息时附带该消息平台 id）；非 Git / 失败不上报 |

服务端行为：controller-api 校验会话存在后经 Redis `session:checkpoint`（`event: created`）转发，agent-api 落库 `SessionCheckpoint` 并按 `turnMessageId` 回写 `AcpMessage.checkpointId`（同 `acpmessages`「controller-api 上报后落库」口径）。`turnSeq` 由 agent-controller 分配（§5.1）。

#### 回滚执行（Server → Controller RPC，沿用 `git:*` 结果键模式）

| 事件 | 载荷 | 回执 |
|---|---|---|
| `git:checkpoint:revert` | `{ requestId, sessionId, path, treeSha, commitSha, baseHeadSha }` | `git:checkpoint:revert:result` `{ requestId, success, preRevert: { turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial }, revertedFileCount?, error? }` |
| `git:checkpoint:prune` | `{ requestId, sessionId, path, keep: 50 }`（`keep=0` 表示全清） | `git:checkpoint:prune:result` `{ requestId, success, prunedCount, error? }` |

服务端行为（与 `git:worktree:add` 逐字同款）：等待回执（30s 超时）→ 成功结果缓存 Redis `git:checkpoint:revert:{requestId}` / `git:checkpoint:prune:{requestId}`（EX 60）供 agent-api 轮询；**`preRevert` 快照由 agent-api 从 revert 回执落库为 `SessionCheckpoint(isPreRevert: true)`**（不走 `git:checkpoint:created` 上报通道，保证 Mutation 响应内 `preRevertCheckpointId` 确定性可得）。

还原语义（执行侧）：执行前**先捕获 pre-revert 保护快照**（同 §5.1 零污染口径，`isPreRevert` 语义位由调用方回执标记）→ `git read-tree --reset -u <treeSha>` → 清理目标树中不存在的 untracked 文件（限定 `worktreePath ?? cwd` 边界内，逐路径校验 `realpath` 不越界）→ 回执成功/失败；**任何中途失败回执 `success=false` 并保持磁盘于 pre-revert 状态**（不做部分还原后放弃）。

### 3.3 Redis 事件契约（agent-api 进程间）

| 通道 | 载荷 | 语义 |
|---|---|---|
| `session:checkpoint` | `{ sessionId, event: created \| reverted \| undone \| rebuild-failed, checkpoint?/preRevertCheckpointId?/revertedMessageIds?/error? }` | 快照落库与回滚结果信封（agent-api 发布、`session-sse` 订阅回环）；驱动 SSE `checkpoint:changed` |
| `session:message`（既有，增量） | input 载荷新增 `checkpointTurnId`（该 input 消息平台 id） | 供 agent-controller 捕获快照时回带 `turnMessageId` |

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
    "revertedMessageIds": ["…"],    // event=reverted（CODE_AND_CONVERSATION 受影响消息，前端局部 patch，不整页重拉）
    "error": "…"                    // event=rebuild-failed
  }
}
```

口径：事件驱动前端刷新快照列表、时间线折叠区块与 notice；`revertedMessageIds` 用于局部 patch（数量 ≤ 单会话消息量，可控），避免整页重拉；**不复用 `session_error`**（其为 configId 专用，同 #720 `queue:error` 先例）。

### 3.5 错误码

| 错误（extensions.code / message） | 场景 | 处理方 |
|---|---|---|
| （逐字）`Session not found` | 会话不存在或非归属用户 | 既有口径，不泄露存在性 |
| （逐字）`session is ended` | 只读六场景（`assertSessionWritable`） | 既有口径 |
| `BAD_USER_INPUT` / `checkpoint not found` | checkpointId / preRevertCheckpointId 不存在或不属于该会话 | 前端提示并刷新快照 |
| `BAD_USER_INPUT` / `checkpoint is not revertible` | 对 `isPreRevert` 保护快照发起回滚 / 对非保护快照发起撤销 | 前端不应触发 |
| `SESSION_NOT_IDLING` / `session is not idling` | 会话 `running`（含 `requires_action`）/ `disconnected` / `ended` 等非 `idling` 发起回滚 | 前端提示稍后再试 |
| `REVERT_BLOCKED_SHARED_PATH` / `workspace is shared by other active sessions` | 非 Worktree 且同控制器同路径存在其他活跃 `running`/`idling` 会话 | 前端提示风险，引导改用 Worktree 会话 |
| `REVERT_IN_PROGRESS` / `revert in progress` | 同一会话并发第二个回滚请求 | 前端提示等待 |
| `UNDO_NOT_SUPPORTED` / `undo is only available for code-only revert` | 对 `CODE_AND_CONVERSATION` 回滚的 pre-revert 调用撤销 | 前端不应触发（Toast 不提供入口） |
| `ACP_REBUILD_FAILED`（payload `success=false`，非 GraphQL error） | `CODE_AND_CONVERSATION` 运行时重建失败（磁盘已自动回退至 pre-revert） | 前端提示可重试 |

- 非业务异常一律走既有 `SESSION_WRITE_ERROR_WHITELIST` 解析器模式：白名单外文案遮蔽为 `internal error`。
- 快照捕获失败（非 Git / 超时 / Git 异常）**不产生任何用户可见错误**（best-effort，§5.1）。

### 3.6 鉴权与多租户边界

| 维度 | 口径 |
|---|---|
| 归属校验 | 全部入口复用 `sessionService.findById`（`actorFilter(userId)` 归属）；非归属/不存在统一 `Session not found` |
| 写权限 | `revertSessionToCheckpoint` / `undoCheckpointRevert` 复用 `assertSessionWritable` → `assertControllerWritable`（只读六场景 → 逐字 `session is ended`，含 `WORKGROUP_MEMBER_FAILED` 仅放行 resume 的例外——回滚照旧拒绝）；读路径（`sessionCheckpoints` / `previewCheckpointRevert`）随会话归属校验，只读会话允许查看 |
| 租户/工作区隔离 | `SessionCheckpoint` 不设 `userId`/`tenantId`/`workspaceId`、不挂 tenant-scope / workspace-scope 插件（对齐 `acpmessages` 口径），访问控制完全经会话归属链继承 |
| 状态守卫 | 回滚仅 `Session.status = idling`（`requires_action` 映射 `running` 同拒）；同一会话进程内回滚互斥 |
| 共享目录守卫 | 非 Worktree（`worktreePath` 为空）且同控制器同 `cwd` 存在其他活跃（`running`/`idling`）会话 → 拒绝（`REVERT_BLOCKED_SHARED_PATH`）；Worktree 会话天然目录隔离，不做该检查 |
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
| partial | Boolean | 默认 false | 存在超限跳过文件（还原不覆盖被跳过文件） |
| skippedPaths | [String] | 默认 [] | 被跳过的超大文件相对路径（≤ 100 条，超出截断） |
| isPreRevert | Boolean | 默认 false | 回滚前保护快照（撤销回滚还原点） |
| createdAt | Date | timestamps | — |

- **索引**：`{ sessionId: 1, turnSeq: -1 }`（列表与保留上限排序）、`{ sessionId: 1, turnMessageId: 1 }`（回写 `AcpMessage.checkpointId` 关联查询）。
- **写方唯一**：agent-api（agent-gear 捕获上报 / controller-api 回执转述后落库）；controller-api / agent-gear 不读不写。
- **无 TTL**：快照元数据随会话留存审计；控制器侧私有引用按保留上限清理（§5.5）；会话删除级联 `deleteMany`。
- **不含代码内容**：快照内容仅存控制器本地私有引用（Git 对象库），平台只存上表元数据（隐私面最小化）。

#### acpmessages（AcpMessage）— 增量字段

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| checkpointId | ObjectId → SessionCheckpoint | 可空，默认 null | 该 input 消息执行前创建的轮次快照（回滚入口判定）；其余消息恒 null |
| reverted | Boolean | 默认 false | 已被「回滚代码与对话」标记折叠（不物理删除；目标轮次不标记） |

- 既有索引不变；`reverted` 不加索引（折叠为渲染态，按消息页内计算）。
- `reverted` 批量更新（CODE_AND_CONVERSATION 成功后按 `createdAt > 目标轮次` 批量 `updateMany`）与撤销标记（rebuild-failed 自动回退时批量还原）均在 agent-api 事务外分批执行（单会话消息量可控）。

### 4.2 缓存与内存状态（Redis / 进程内）

| 项 | 口径 |
|---|---|
| Redis `git:checkpoint:revert:{requestId}` / `git:checkpoint:prune:{requestId}` | RPC 结果键（EX 60），agent-api 轮询（30 次 × 1s，同 `git:worktree:*` 模式） |
| Redis `session:checkpoint` | Pub/Sub 事件信封（非缓存），驱动 SSE `checkpoint:changed` |
| per-session 回滚互斥 | 进程内 `Map<sessionId, Promise>` 串行链（同 #720 派发互斥模式）：守卫 → pre-revert → 还原 → 编排原子可见；`REVERT_IN_PROGRESS` 防并发双回滚 |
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

    AP->>AP: 守卫矩阵（idling / 只读 / 共享目录 / 互斥）
    AP->>CA: git:checkpoint:revert {treeSha, …}
    CA->>CK: RPC 转发
    CK->>CK: ① 捕获 pre-revert 保护快照（同 5.1 口径）
    CK->>CK: ② git read-tree --reset -u <treeSha>
    CK->>CK: ③ 清理目标树中不存在的 untracked 文件（边界内）
    CK-->>CA: result {success, preRevert: {…}}
    CA-->>AP: Redis 结果键
    AP->>AP: 落库 pre-revert SessionCheckpoint(isPreRevert=true)
    alt CODE_ONLY
        AP->>AP: 插入 notice 留痕（含撤销入口）
    else CODE_AND_CONVERSATION
        AP->>AP: ACP 运行时重建（5.3）
    end
```

- **pre-revert 保护快照**：还原执行前**必须**先打保护快照（同零污染口径），其 `preRevert` 描述随回执返回、由 agent-api 落库（`isPreRevert: true`），作为「撤销回滚」与「重建失败自动回退」的还原点。
- **还原三步**：① pre-revert 快照 → ② `git read-tree --reset -u <treeSha>` → ③ 清理目标树中不存在的 untracked 文件；②③ 严格限定 `worktreePath ?? cwd` 内（逐路径 `realpath` 边界校验），部分失败即回执 `success=false` 并恢复至 pre-revert 状态。
- **撤销回滚（undo）**：对 `isPreRevert` 快照再次执行同口径还原（即还原回回滚前磁盘），插入 `notice`「已撤销回滚」留痕；**仅 `CODE_ONLY` 回滚开放**（`CODE_AND_CONVERSATION` 已重建 ACP 运行时，撤销会造成对话-运行时分裂 → `UNDO_NOT_SUPPORTED`）。

### 5.3 CODE_AND_CONVERSATION：ACP 运行时重建与上下文装配

```mermaid
flowchart TD
    A[还原代码至目标快照] --> B[停止旧 acpSessionId<br/>同 Session & Worktree]
    B --> C[前序轮次上下文装配<br/>回滚点之前的对话上下文]
    C --> D[同一 Session & Worktree 拉起新 ACP 运行时<br/>systemPrompt / 首轮上下文注入]
    D --> E{拉起成功?}
    E -->|否| F[自动回退磁盘至 pre-revert<br/>撤销 reverted 标记<br/>success=false + error]
    E -->|是| G[目标轮次之后消息批量 reverted: true]
    G --> H[插入 notice 留痕]
    H --> I[SSE checkpoint:changed<br/>前端折叠 + 原消息回填输入框]
```

- **同会话重建**：在同一 Session & Worktree 上停止旧 `acpSessionId` 并拉起新 ACP 运行时（不新建 Session、不迁移工作区），保证 `Session.externalSessionId` 等会话身份平滑切换（沿用 `acp:start`/`resume` 的状态收敛口径）。
- **上下文装配（可复用模块）**：抽取「前序轮次上下文装配」模块——按目标轮次之前的 input/output 消息装配上下文（经 `systemPrompt` 或首轮上下文注入），**后续 P1-6 Handoff 直接复用同一模块**（Issue 明确的抽离要求）。
- **零分裂兜底**：拉起失败（进程异常 / 超时 / 协商失败）→ 自动以 `pre-revert` 快照回退磁盘 + 批量撤销 `reverted` 标记 + `rebuild-failed` 事件，确保代码、消息标记、运行时三者一致（**宁可整体回退也不留分裂**）。
- **消息留痕**：成功后目标轮次**之后**消息批量 `reverted: true`（目标轮次本身不标记），不物理删除；notice 记录模式、目标轮次与结果。

### 5.4 守卫矩阵（回滚前置检查）

| # | 守卫 | 条件 | 拒绝口径 |
|---|---|---|---|
| G1 | 归属 | `findById` `actorFilter(userId)` | `Session not found` |
| G2 | 只读 | `assertSessionWritable`（六场景，含 `WORKGROUP_MEMBER_FAILED` 例外照旧拒绝） | 逐字 `session is ended` |
| G3 | 状态 | `Session.status = idling`（`running`/`requires_action`/`disconnected`/`ended` 拒绝） | `SESSION_NOT_IDLING` |
| G4 | 共享目录 | 非 Worktree 且同控制器同 `cwd` 有其他活跃 `running`/`idling` 会话 | `REVERT_BLOCKED_SHARED_PATH` |
| G5 | 目标合法 | checkpoint 属于该会话、非 `isPreRevert`（回滚）/ 是 `isPreRevert`（撤销） | `checkpoint not found` / `checkpoint is not revertible` |
| G6 | 互斥 | 同会话无在途回滚 | `REVERT_IN_PROGRESS` |

### 5.5 保留与清理

- **单会话保留上限 50 个私有引用**：捕获成功后本地自清理（按 `turnSeq` 升序淘汰最旧）；最近一次回滚的 `pre-revert` 快照在「撤销入口存在期间」优先保留（不被上限淘汰）。
- **会话关闭 / 归档**：异步下发 `git:checkpoint:prune`（`keep=0` 全清）清理控制器侧私有引用；快照元数据随会话留存审计（会话删除才级联 `deleteMany`）。
- **pre-revert 快照生命周期**：随同一保留上限管理；被撤销消费后不再特殊保留。

### 5.6 前端交互模型（设计口径）

| 交互 | 口径 |
|---|---|
| 回滚入口 | `MessageActions` 扩展挂载条件至「带 `checkpointId` 的 user 消息」（沿用悬浮显现约定）；无快照消息不渲染入口 |
| 确认弹窗 | 复用 `ConfirmDialog`（破坏性操作二次确认）：`previewCheckpointRevert` 影响预览（modified/added/deleted 分组 + 数量统计 + `partial` 时 `skippedPaths` 提示）、模式切换（仅回滚代码 / 回滚代码与对话（可修改重发））与模式说明、确认按钮文案随模式变化 |
| 完成反馈 | `sonner` Toast：`CODE_ONLY` 附「撤销回滚」快捷按钮（`undoCheckpointRevert`）；`CODE_AND_CONVERSATION` 不提供撤销（提示已重建，可修改重发） |
| 时间线折叠 | 连续 `reverted: true` 消息折叠为「已回滚 N 条消息（点击展开查看）」（复用 `AcpCard` 受控折叠 + `expandedOverrides` 模式）；notice 复用 `NoticeCard` 渲染回滚留痕 |
| 原消息回填 | `InputBox` 新增外部回填通道（imperative handle 或 composer store 动作，规避受控化重构）：`CODE_AND_CONVERSATION` 完成后将 `restoredPromptText` 回填输入框供修改重发；既有草稿持久化（localStorage）口径不变 |
| 实时同步 | `checkpoint:changed` 事件驱动：`created` 刷新快照、`reverted`/`undone` 局部 patch 消息折叠态与 notice、`rebuild-failed` 提示并还原折叠态 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 快照载体 | Git plumbing 私有引用（临时索引 + write-tree/commit-tree） | `git stash` / 临时分支 commit | **A** | B 会触碰暂存区/`HEAD`/`git log`（违背「零污染」硬要求）；私有引用不进用户历史、不占分支位 |
| D2 | 快照粒度 | 轮次级（`processPrompt` 执行前） | 消息发送时 / 定时 | **A**（Issue 规定） | 执行前捕获反映真实执行起点；运行中排队消息在实际执行前捕获才与「回滚到此轮次」语义对齐 |
| D3 | 轮次序号 | 会话内单调递增 `turnSeq`（controller 分配 + 冷启动扫描恢复） | 毫秒时间戳 / 消息 id | **A** | ref 命名稳定可排序、保留上限语义清晰；会话内 prompt 串行（bridge 出队）天然无并发冲突 |
| D4 | 捕获失败策略 | best-effort 静默跳过 | 失败阻塞 prompt / 报错 | **A** | 快照是增强能力，绝不允许拖垮消息主链路；无快照 = 无入口，自然降级 |
| D5 | 还原语义 | `read-tree --reset -u` + 边界内 untracked 清理 | `git reset --hard <commit>` | **A**（Issue 方案） | `reset --hard` 难以精确控制 untracked 清理范围与路径边界；read-tree 可逐路径边界校验 |
| D6 | 状态分裂防护 | pre-revert 保护快照 + 重建失败自动回退 | 重建失败仅报错 | **A**（Issue 硬约束，T3 Code 教训） | 报错不回退会留下「代码已回滚但运行时/消息未回滚」的分裂现场 |
| D7 | 撤销回滚范围 | 仅 `CODE_ONLY` 开放 | 两模式都支持 | **A**（#718 评审 + PRD 验收口径） | `CODE_AND_CONVERSATION` 已重建 ACP 运行时，撤销会造成对话-运行时分裂（与 D6 矛盾）；反悔路径 = 回填原消息修改重发 |
| D8 | 消息留痕 | `reverted` 标记折叠（不物理删除） | 物理删除 / 无留痕 | **A**（Issue 硬要求） | 历史可审计、可展开查看；折叠是渲染态不是数据态 |
| D9 | 运行时重建 | 同 Session & Worktree 重建 + 上下文装配 | 新建 Session 分叉 | **A**（Issue 口径「同一 Session & Worktree 内重建」） | 保持会话身份/工作区/配置连续；`session/fork` 是整会话语义且会产生新会话，不符合「Edit from here」体验 |
| D10 | 上下文装配 | 抽离可复用「前序轮次上下文装配」模块 | 内联在回滚编排里 | **A**（Issue 明确要求） | P1-6 Handoff 直接复用，避免两处实现漂移 |
| D11 | pre-revert 落库通道 | revert 回执转述落库 | 走 `git:checkpoint:created` 上报 | **A** | Mutation 响应需确定性携带 `preRevertCheckpointId`；上报通道异步有竞态 |
| D12 | `reverted` 同步 | SSE 事件携带 `revertedMessageIds` 局部 patch | 整页重拉消息 | **A** | 局部 patch 秒级、无闪烁、不丢滚动位置；消息量可控 |
| D13 | 回填输入框 | `InputBox` imperative handle / composer store 动作 | 受控化重构 | **A** | 受控化波及既有草稿持久化与 IME 处理（frontend-rules 输入陷阱），imperative 通道增量最小 |
| D14 | 快照内容存储 | 控制器本地私有引用（平台仅存元数据） | 快照内容上云存储 | **A** | 代码内容不出用户执行环境（隐私面最小）；元数据足够支撑预览与审计 |
| D15 | 重建失败可见性 | payload `success=false` + `error` | 抛 GraphQL error | **A** | 需携带「已自动回退至 pre-revert」的结果信息，error 形态无法结构化表达；守卫类前置失败仍走 GraphQL error（§3.5） |
| D16 | 共享目录判定 | 非 Worktree + 同控制器同 `cwd` 活跃会话即拒 | 仅提示不拒 | **A**（Issue 硬约束，T3 Code 教训） | 同目录多会话回滚会误伤其他会话的磁盘改动，必须硬拦截 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `git-handler.ts` / `worktree-handler.ts`（Git 命令封装纪律、`shellQuote` 转义）、`AcpSessionBridge.processPrompt` 出队链、`session-command.ts` 命令分发与 Redis 结果键模式、`assertSessionWritable` 只读判定、`session-sse` 广播、前端 `ConfirmDialog`/`AcpCard`/`NoticeCard`/`sonner` | 全部为既有链路/范式复用 |
| 依赖 | `contracts/agent-session.graphql` / `agent-session-websocket.md` 增量（§3） | 契约先行；前端 L1 codegen 依赖契约落地 |
| 约束 | **ACP SDK 无原生 rollback**（`@agentclientprotocol/sdk@2.12.0` 仅整会话 `session/fork`）：`CODE_AND_CONVERSATION` 仅能平台侧重建运行时（D9） | Issue 现状基线 |
| 约束 | 快照与还原**零污染**：不触碰用户暂存区 / `HEAD` / `git log` / 工作区文件（还原时刻除外） | Issue 硬要求（D1/D5） |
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
| 回滚预览 | `previewCheckpointRevert` P95 ≤ 1s（`git diff-tree` 元数据级计算，不读文件内容） |
| 回滚执行 | 还原三步（pre-revert + read-tree + untracked 清理）P95 ≤ 5s（正常规模改动）；ACP 重建另计（拉起 Harness 固有耗时） |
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

- **快照零污染（核心回归）**：捕获前后断言用户 `git status --porcelain` / 暂存区（`git diff --cached`）/ `HEAD` / `git log` 逐字节不变；untracked 文件纳入快照、`.gitignore` 遵循；非 Git 目录静默跳过；大文件跳过 `partial` 降级与 `skippedPaths`。
- **还原语义**：modified/added/deleted 三类文件准确还原；untracked 清理仅限目标树不存在者；路径边界（含符号链接逃逸用例）拒绝越界；`partial` 快照不覆盖被跳过文件。
- **pre-revert 与撤销**：pre-revert 快照创建与落库；`CODE_ONLY` 撤销恢复回滚前状态 + notice 留痕；`CODE_AND_CONVERSATION` 撤销报 `UNDO_NOT_SUPPORTED`。
- **零分裂兜底（重点回归）**：模拟 ACP 重建失败（拉起异常/超时/协商失败）——断言磁盘自动回退至 pre-revert、`reverted` 标记批量撤销、`rebuild-failed` 事件与提示，三态一致。
- **守卫矩阵**：G1-G6 逐场景拒绝与逐字文案断言（只读六场景、`running` 拦截、共享目录拦截含「其他活跃会话存在/不存在」边界、并发双回滚互斥）。
- **消息留痕**：`reverted` 批量标记范围（目标轮次之后、目标轮次不标记）；notice 插入内容；不物理删除断言。
- **契约载荷**：`SessionCheckpoint`/`CheckpointRevertPreview`/`RevertCheckpointPayload` 字段口径、`checkpoint:changed` 事件四种 event 形态、`restoredPromptText` 缺失降级、错误码逐字。
- **前端**：user 消息回滚入口显隐（有/无 `checkpointId`）、确认弹窗影响预览与模式切换、Toast 撤销入口（仅 `CODE_ONLY`）、reverted 折叠/展开（「已回滚 N 条消息」）、原消息回填与修改重发、长路径/长消息防横向溢出（L2 browser `expectNoHorizontalOverflow`）。
- **分层落位**：L1 codegen 契约一致（`graphql:check` + `tsc -b`）；L2 unit（守卫矩阵/标记范围/序号分配纯逻辑）+ browser（弹窗/折叠/回填交互）；L3 `tests/api`（快照上报落库、回滚编排、重建失败回退、只读拦截，fake controller 延迟变体）；L4 黄金路径 E2E ≤ 2 条（CODE_ONLY 回滚+撤销；CODE_AND_CONVERSATION 回滚+重发）。
- **既有基线**：`sendSessionMessage` / 队列 / 纠偏存量测试零回归；Git 命令封装沿用 `shellQuote` 转义测试口径。

## 10. 验收标准

1. **零污染快照**：Git 会话每轮 prompt 前自动生成私有引用快照，用户 `git log` / `git status` / 暂存区完全不受影响；非 Git 目录静默降级（PRD 功能点 1）。
2. **影响预览**：带 `checkpointId` 的用户消息展示「回滚到此轮次」入口，确认弹窗准确展示受影响文件与增删统计、`partial` 提示（PRD 功能点 2）。
3. **CODE_ONLY**：准确还原修改/新增/删除文件，插入系统 `notice` 且支持「撤销回滚」（恢复回滚前状态）（PRD 功能点 3）。
4. **CODE_AND_CONVERSATION**：不物理删除历史消息（`reverted` 折叠留痕），同一 Session & Worktree 内完成干净 ACP 运行时重建（注入回滚点前上下文），支持原提示词回填输入框（PRD 功能点 4）。
5. **零分裂**：ACP 重建失败时自动回退磁盘至 `pre-revert` 并撤销标记，代码/消息/运行时三态一致（PRD 功能点 4/5）。
6. **守卫**：`running` 状态与共享非 Worktree 目录正确拦截并给出明确提示；只读六场景与归属校验与现有发送口径逐字一致（PRD 功能点 5）。
7. **契约与领域模型同步**：`contracts/` 与 `docs/knowledges/domain/` 同步更新；快照零污染单测、大文件 `partial` 降级、共享目录拦截、ACP 重建失败自动回退、前端折叠与回填交互测试齐备（TDD，矩阵由下游展开）。

## 11. 相关文档

- PRD：`docs/product/draft/20261208-git-checkpoint-revert.md`
- Issue：[#721 本需求](https://github.com/Deliay/z-agent-gear/issues/721) / [#718 父方案](https://github.com/Deliay/z-agent-gear/issues/718) / [#616 参考调研](https://github.com/Deliay/z-agent-gear/issues/616)
- 契约：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/observability.md`（日志/脱敏/传播口径）
- 领域模型：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 规范：`docs/engineering/backend-rules.md`、`frontend-rules.md`、`frontend-testing-architecture.md`、`ui-ux-standards.md`、`common-rules.md`
- 相关提案：`docs/engineering/proposals/20261207-feat-prompt-queue-steering.md`（per-session 互斥 / Redis 结果键 / SSE 事件先例）、`20260523-feat-git-worktree-support.md`（Worktree 命令族先例）、`20261205-feat-acp-session-experience.md`（ACP 运行时操作先例）
