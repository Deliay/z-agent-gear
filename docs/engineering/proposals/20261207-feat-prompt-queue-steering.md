---
description: 会话消息队列（Prompt Queue）与运行中纠偏（Steering）提案——SessionQueuedPrompt 持久化队列与 agent-api 唯一事实源、轮次结束 idle 边沿 FIFO 派发器与并发 CAS、Steering「安全中断 → 优先续发」兜底与 mid-run inject 预留能力位、queue:changed SSE 与队列管理交互的技术设计（不含实施步骤）
type: Permanent
---

# 会话消息队列（Prompt Queue）与运行中纠偏（Steering）- 技术提案

**功能名称**: 会话消息队列与运行中纠偏
**关联 PRD**: `docs/product/draft/20261207-prompt-queue-steering.md`
**关联 Issue**: Deliay/z-agent-gear#720（父方案 #718，参考调研 #616）
**技术提案版本**: v1.0
**创建日期**: 2026-12-07
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261207-prompt-queue-steering`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（新增 SessionQueuedPrompt 聚合、队列消费与 Steering 状态流转、领域事件 `session:queue`、SSE `queue:changed`、口径陷阱）+ `50-会话与交互/01-聚合与实体.md`（SessionQueuedPrompt 字段级明细）+ `30-控制器/00-上下文概览.md`（能力矩阵 25→26 项，新增预留能力位 `prompt.midRunInject`）+ `01-通用语言-术语表.md`（待发队列 / 运行中纠偏术语）+ `02-上下文地图.md`（集成事件清单补 `session:queue` 与 SSE `queue:changed`）；`00-领域模型库-索引.md` 无文档增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#720](https://github.com/Deliay/z-agent-gear/issues/720)（Phase 1 / P0-1，父方案 #718）要求在会话 `running`（含 `requires_action`）状态下解除输入限制：用户可将多条提示词**加入待发队列**（持久化、可视化管理），当前轮次收敛到 `idling` 后按 FIFO 自动顺序消费；并支持**运行中纠偏（Steering）**——底层 Harness 声明支持 mid-run inject 时直推，一期通用兜底为「安全中断 `cancelGeneration` → 等待 `idle` 边沿 → 自动优先续发纠偏内容」（#718 评审已确认）。

现状缺口（按代码事实）：

| 层级 | 现状 |
|---|---|
| `apps/agent-web` | `InputBox.tsx` 运行态提交按钮仅「停止」（`input-stop`），无排队入口；无队列可视化管理；刷新后无队列恢复来源 |
| `servers/agent-api` | `sendSessionMessage` 无论运行态一律即写即发（`sessionService.addMessage`），无队列概念、无排队持久化；`session-lifecycle-subscriber.ts` 已感知 `running → idling`（`promptCompleted`）边沿但无派发消费 |
| `servers/controller-api` | 无队列相关链路（`session:message` 即时转发、`session:command acp:cancel` 现成可用） |
| `packages/agent-controller` | `acp/bridge.ts` 已有边沿触发状态机与内存 `inputQueue`（仅防重入），但**不持久化、刷新即丢**，用户不可见、不可管理；`capabilities.ts` 无 mid-run inject 能力位 |

**核心架构约束（Issue 评审确认，本提案全程遵守）**：`agent-api` 必须作为持久化队列 `SessionQueuedPrompt` 的**唯一事实源**；`agent-controller` 侧 `inputQueue` 仅作并发防重入保护，严禁双端同时排队导致顺序错乱或重复下发。

### 1.2 目标

1. **持久化待发队列**：定义 `SessionQueuedPrompt` 聚合（agent-api 唯一写方），运行态多条提示词入队、可编辑/删除/置顶纠偏，刷新与断线不丢失。
2. **FIFO 自动消费**：在 `running | requires_action → idle` 边沿自动派发队首（STEER 优先、`createdAt` 升序），严格 FIFO、不重复、不乱序；每次消费机会至多派发一条。
3. **Steering 闭环**：`steerSession` 入口（新建/提升 STEER 项）→ 原生 mid-run inject 能力位预留直推路径 → 一期通用兜底「安全中断 → `idle` 边沿 → 优先续发」，含超时兜底不卡死、不丢内容。
4. **实时可视化**：SSE `queue:changed` 快照推送 + `Session.queuedPrompts` 刷新恢复，队列管理（查看/编辑/删除/置顶纠偏）实时一致。
5. **零回归**：权限校验、工作区隔离、只读六场景拦截与 `sendSessionMessage` / `cancelGeneration` 完全一致；空闲态发送/停止行为不变；`sendSessionMessage` 既有语义不变。

### 1.3 范围

**在范围内**：

- `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md` 的队列与 Steering 契约增量（本提案 §3）。
- `servers/agent-api`：`SessionQueuedPrompt` 模型、队列服务（入队/编辑/删除/置顶）、派发器（idle 边沿 FIFO 消费 + 并发 CAS）、Steering 编排（安全中断 + 优先续发 + 超时兜底）、`queue:changed` SSE 事件、GraphQL Query/Mutation。
- `packages/agent-controller`：`capabilities.ts` 新增预留能力位 `prompt.midRunInject`（一期恒 `none`，直推路径仅预留设计）；`bridge.ts` 内存 `inputQueue` 维持防重入职责不变。
- `apps/agent-web`：输入区运行态提交区（加入队列 / 立即纠偏 / 停止）、`QueuedPromptBar` 队列管理条、`SessionView` 队列状态同步与刷新恢复。
- `docs/knowledges/domain` 领域模型同步（见头部「领域模型影响」）。

**不在范围内**：

- `servers/controller-api` 功能变更：派发复用 `session:message`（input 转发）、纠偏复用 `session:command acp:cancel`，均沿用现链路，无新增 WS 事件、无模型变更。
- 原生 mid-run inject 的协议对接与 Harness 侧实现（仅预留能力位与直推分支设计；一期所有 Harness 走兜底路径）。
- 队列的跨设备离线推送（仅会话页在线 SSE 同步 + 刷新恢复）。
- 队列持久化历史回放（成功派发即从队列移除，消息本体由 `AcpMessage` 承载，不在队列留痕）。
- 任务拆解、测试矩阵、上线单、文件级改动（下游「实现方案」节点）。
- 工作流节点会话 / 工作组角色会话的队列语义定制（复用同一链路，无特殊编排）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart LR
    subgraph FE[apps/agent-web]
        IB[InputBox<br/>运行态提交区]
        QB[QueuedPromptBar<br/>队列管理条]
        SV[SessionView<br/>队列状态容器]
    end

    subgraph API[servers/agent-api]
        GQL[GraphQL<br/>QueuedPrompt CRUD + steerSession]
        QS[SessionQueuedPrompt Service<br/>唯一事实源]
        DP[派发器 Dispatcher<br/>idle 边沿 FIFO / CAS]
        LC[SessionLifecycleSubscriber<br/>running→idling 边沿]
        SSE[SessionSSEService<br/>queue:changed]
    end

    subgraph CTRL[servers/controller-api]
        SC[session-command<br/>input 转发 / acp:cancel]
    end

    subgraph GEAR[packages/agent-controller]
        BR[AcpSessionBridge<br/>inputQueue 防重入]
    end

    DB[(MongoDB<br/>sessionqueuedprompts / acpmessages)]
    R[(Redis<br/>session:message / session:command / session:queue / session:status)]

    IB -->|enqueue / update / remove / steer| GQL
    GQL --> QS
    QS --> DB
    QS -->|session:queue| R
    R --> SSE
    SSE -->|SSE queue:changed| SV
    SV --- QB
    SV --- IB

    R -->|session:status promptCompleted| LC
    LC --> DP
    QS --- DP
    DP -->|复用 addMessage 下发链路| DB
    DP -->|session:message input| R
    R --> SC
    SC -->|acp:message| BR
    BR -->|state_update idle| SC
    SC -->|session:status| R
    DP -.->|steering: 安全中断 acp:cancel| R
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TS strict + Vite + Tailwind CSS v4 | 会话页既有栈；状态容器沿用 zustand store 模式 |
| 后端 | Node.js 24+ / Express v5 / GraphQL-Yoga / Mongoose | agent-api 既有栈；队列与派发器均在 agent-api |
| 数据库 | MongoDB（`sessionqueuedprompts` 新集合） | 复用既有连接与迁移机制 |
| 缓存/通道 | Redis Pub/Sub（新增 `session:queue` 频道） | 事件通道而非缓存；派发防重入为进程内互斥 |
| 实时推送 | SSE（既有 `/api/session/:id/stream`） | 新增 `queue:changed` 事件 |
| 契约 | `contracts/agent-session.graphql` + `contracts/agent-session-websocket.md` | 契约先行，L1 codegen 生成前端类型 |

### 2.3 模块划分

```mermaid
graph LR
    M1[契约层<br/>GraphQL + SSE 事件] --> M2[队列服务<br/>SessionQueuedPrompt CRUD]
    M2 --> M3[派发器<br/>idle 边沿 FIFO 消费]
    M3 --> M4[既有下发链路<br/>addMessage → session:message]
    M2 --> M5[Steering 编排<br/>安全中断 + 优先续发]
    M5 --> M3
    M2 --> M6[实时推送<br/>session:queue → queue:changed]
    M7[前端队列交互<br/>InputBox / QueuedPromptBar / SessionView] --> M1
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 契约层 | `QueuedPrompt` 类型/枚举、4 个 Mutation、`Session.queuedPrompts`、SSE `queue:changed` | 向后兼容增量；L1 codegen |
| 队列服务（agent-api） | `SessionQueuedPrompt` 唯一写方：入队/编辑/删除/置顶，上限与内容校验，快照读取 | per-session 进程内互斥串行；校验口径复用 `addMessage` |
| 派发器（agent-api） | `running\|requires_action → idle` 边沿触发，STEER 优先 + FIFO 取队首，原子 CAS 认领，复用 `addMessage` 内部下发链路 | `findOneAndUpdate` CAS `PENDING → DISPATCHING`；每次消费机会至多一条 |
| Steering 编排（agent-api） | `steerSession`：新建/提升 STEER 项；能力位直推预留；兜底「安全中断 → idle 边沿 → 优先续发」与超时兜底 | 复用 `cancelGeneration` 的 `session:command acp:cancel`；进程内超时计时器 |
| 实时推送（agent-api） | 队列变更/错误 → Redis `session:queue`（摘要投影信封）→ SSE `queue:changed` / `queue:error` | 对齐 `session:plan` → `plan:changed` 既有口径；投影口径见 §3.1.4 |
| 前端队列交互 | 运行态提交区、`QueuedPromptBar`、队列状态容器、SSE 同步与刷新恢复 | 对齐 `ui-ux-standards.md`；L2 unit + browser 测试 |

## 3. API 契约设计

> 本节为下游更新 `contracts/agent-session.graphql`、`contracts/agent-session-websocket.md` 的唯一输入口径。

### 3.1 GraphQL 契约（`contracts/agent-session.graphql` 增量口径）

#### 3.1.1 新增枚举与类型

```graphql
# 待发提示词消费模式：QUEUE 排队按 FIFO 消费；STEER 立即纠偏（必要时安全中断当前轮次后优先续发）
enum QueuedPromptMode {
  QUEUE
  STEER
}

# 待发提示词状态：PENDING 待发；DISPATCHING 派发中（瞬时）；CANCELLED 已取消（用户删除或连续派发失败终态）
enum QueuedPromptStatus {
  PENDING
  DISPATCHING
  CANCELLED
}

# 提示词片段（输出形态）。type 为归一化字符串（text | image | audio | resource | resource_link），
# 不复用输入枚举 PromptPartType（仅 text | image）：attachments 经 attachmentToPromptPart 归一化
# 会产生 audio / resource / resource_link，若用枚举输出会在读取 QueuedPrompt.parts 时序列化报错
type PromptPart {
  type: String!
  text: String
  # base64（不含 data: 前缀，仅 image/audio）；列表态与实时快照投影中恒为 null（见 §3.1.4 投影口径）
  data: String
  mimeType: String
  name: String
  # 以下为 resource / resource_link 附件归一化字段（与 MessageAttachmentInput 对齐）
  uri: String
  description: String
  size: Int
  title: String
}

type QueuedPrompt {
  id: ID!
  sessionId: ID!
  # 合并文本（多片段文本拼接，与 AcpMessage.content 口径一致）
  content: String!
  # 有序全量片段（含图片等非文本块）；无片段时为空数组（字段 resolver 归一化，防 Mongoose 空子文档物化）
  # 投影口径：列表态（Session.queuedPrompts）与实时快照（queue:changed）中非文本块 data 恒为 null；
  # 完整 data 仅在单条全量查询（queuedPrompt）与派发下发（服务端直读库）时携带，见 §3.1.4
  parts: [PromptPart!]!
  mode: QueuedPromptMode!
  status: QueuedPromptStatus!
  # 派发连续失败终态的原因（可空；用户删除为 null）
  error: String
  createdAt: String!
  updatedAt: String!
}
```

#### 3.1.2 `Session` 类型增量

```graphql
type Session {
  # 既有字段省略……
  # 待发队列（PENDING + DISPATCHING；STEER 优先，其余 createdAt 升序）
  queuedPrompts: [QueuedPrompt!]!
}
```

#### 3.1.3 新增 Query / Mutation

```graphql
type Query {
  # 单条队列项全量读取（编辑态用）：parts 携带完整 data（含 base64）
  queuedPrompt(sessionId: ID!, queuedPromptId: ID!): QueuedPrompt
}

type Mutation {
  # 入队（运行态主操作；空闲态入队即由派发器立即消费）。parts 非空时优先，attachments 归一化追加，口径同 sendSessionMessage
  enqueueSessionPrompt(
    sessionId: ID!
    content: String!
    parts: [PromptPartInput!]
    attachments: [MessageAttachmentInput!]
    # 仅接受 QUEUE（默认）；STEER 一律经 steerSession 语义化入口
    mode: QueuedPromptMode = QUEUE
  ): QueuedPrompt!

  # 编辑排队内容（仅 PENDING 可编辑）；parts 覆盖/保留语义见语义约定
  updateQueuedPrompt(
    sessionId: ID!
    queuedPromptId: ID!
    content: String!
    parts: [PromptPartInput!]
  ): QueuedPrompt!

  # 删除排队项（PENDING → CANCELLED 软取消，返回 true）
  removeQueuedPrompt(sessionId: ID!, queuedPromptId: ID!): Boolean!

  # 运行中纠偏：content 提供时新建 STEER 项；queuedPromptId 提供时将既有 PENDING 项提升为 STEER（此时 content 可空）
  steerSession(
    sessionId: ID!
    content: String
    parts: [PromptPartInput!]
    attachments: [MessageAttachmentInput!]
    queuedPromptId: ID
  ): QueuedPrompt!

  # 恢复确认「继续发送」/ 手动立即派发：按 STEER 优先 + FIFO 立即派发队首一条（不改 mode、不依赖前端传 id）
  # 仅当会话 idling 且无在途派发门控（见 §5.2）时生效；无可派发项时幂等返回 null（不报错）
  dispatchQueuedPrompt(sessionId: ID!): QueuedPrompt
}
```

**语义约定**：

| 约定 | 口径 |
|---|---|
| 内容校验 | 与 `sendSessionMessage` 逐字一致：parts **非空**则 parts 组装优先（显式空数组 `parts: []` 等价未提供，走纯文本 `content`，不触发 `empty prompt`）、`content` 为兼容合并文本；空文本片段服务端过滤；全空 → `BAD_USER_INPUT`（`empty prompt`）；parts 合计 >12MB → `prompt parts too large`；attachments 经 `attachmentToPromptPart` 归一化为有序片段追加（产生 `image/audio/resource/resource_link` 全类型，故输出 `PromptPart.type` 为 `String!` 而非 `PromptPartType` 枚举） |
| `updateQueuedPrompt` 的 `parts` 覆盖/保留 | **`parts` 缺省（null/未提供）**：保留原有非文本片段（image/audio/…）及其顺序，仅以 `content` 重建文本片段（原 text 片段原位替换，原无 text 片段则置于首位），服务端重算 `content` 合并文本覆盖入参；**`parts` 显式提供为非空数组**：全量替换有序片段列表，归一化过滤后由服务端重算 `content` 覆盖入参（校验与 12MB 口径同 `addMessage` parts 分支，全空 → `empty prompt`）；**`parts` 显式为空数组 `[]`（特例）**：**不走 parts 归一化重算**（`addMessage` parts 分支遇全空会抛 `empty prompt`，不可直接复用）——按纯文本口径校验 `content.trim()` 非空（空则 `BAD_USER_INPUT('empty prompt')`），落库 `parts = []` 且 `content = content.trim()`，派发时 `parts` 为空不传 parts、走纯文本下发路径（与手动纯文本发送同形）。**不接收 `attachments`**（全类型附件仅入队/纠偏创建入口，编辑以片段列表为准） |
| 空闲态后置派发与返回值 | `enqueueSessionPrompt` / `steerSession` / `dispatchQueuedPrompt` 的后置派发在 **Mutation 内 `await` 完成后返回**（非 fire-and-forget，调用方可确定性断言）；后置派发按 STEER 优先 + FIFO 自取队首（未必是本次操作项）；返回值为**本次操作项**派发后的快照——被认领则返回认领快照（`status='DISPATCHING'`，随后即移除，与 `dispatchQueuedPrompt` 口径一致）、未被认领（含认领了其它队首 / 门控中）则返回 `PENDING` 项；`dispatchQueuedPrompt` 无可派发时仍幂等返回 `null` |
| `steerSession` 参数校验 | `content` 与 `queuedPromptId` 至少其一；`queuedPromptId` 目标必须为 `PENDING`，提升为 `mode=STEER` 并置于队首语义位；`content` 模式新建 `mode=STEER` 项 |
| `enqueueSessionPrompt` 的 `mode` | 仅接受 `QUEUE`（默认）；传 `STEER` → `BAD_USER_INPUT`（`use steerSession for steering`），保证纠偏语义单入口 |
| `dispatchQueuedPrompt` 幂等 | 成功派发返回被派发项的认领快照（`status=DISPATCHING`，随后即从队列移除）；队列为空 / 会话非 `idling` / 在途派发门控未解除 → 返回 `null`（幂等、不报错）；**不修改项的 `mode`**（区别于 `steerSession` 的提升语义），前端「继续发送」不传具体 id、多端并发不误报 `QUEUED_PROMPT_NOT_FOUND` |
| 编辑/删除/提升范围 | 仅 `PENDING`；`DISPATCHING`（瞬时）与已取消/已派发项 → `queued prompt not found or already dispatched`（`DISPATCHING` 滞留项由 §5.2 滞留复查自愈，无需用户手动清理） |
| 派发成功 | 队列项即刻移除（删除文档）；消息本体由 `AcpMessage` 承载（`direction=input`，与手动发送同形），自动标题等 `addMessage` 既有行为不变；**`AcpMessage.metadata` 记录 `queuedPromptId` 幂等键**（防「addMessage 成功但删除前崩溃」重复派发，见 §5.2） |
| `Session.queuedPrompts` | 返回 `PENDING + DISPATCHING`，`STEER` 优先、其余 `createdAt` 升序；`CANCELLED` 不返回；**列表投影剥离非文本块 `data`**（见 §3.1.4） |

#### 3.1.4 投影口径（载荷放大防护）

- **全量形态**：仅 `queuedPrompt` 单条 Query、各 Mutation 返回值与派发下发（服务端直读库，不经 GraphQL）携带 `parts[].data`（base64）。
- **摘要投影**：`Session.queuedPrompts`（列表态）与 `queue:changed`（实时快照）中，非文本块（image/audio/resource/resource_link）的 `data` 恒为 `null`，保留 `type/mimeType/name/uri/description/size/title` 元数据；文本块 `text` 原样保留（体积可控）。
- **原因**：单条 parts 上限 12MB × 20 条 PENDING；若快照携带 base64 全量，4~5 条截图提示词单次变更即 15~25MB、连续操作呈 O(N²) 放大，会触发 Redis `client-output-buffer-limit pubsub`（默认 32MB 硬限 / 8MB 持续 60s）强制断连，并引发 Node.js 序列化卡顿与浏览器 SSE 内存暴涨；摘要投影使快照稳定在 KB 级。
- **前端口径**：队列栏对图片/资源片段渲染占位卡片（类型/名称/大小）；编辑或查看完整内容时经 `queuedPrompt` 单条 Query 按需拉取（单会话 ≤20 条、按需单条加载）。

### 3.2 SSE 事件契约（`contracts/agent-session-websocket.md` §4 增量口径）

#### `queue:changed`（agent-api → 前端）

```jsonc
{
  "type": "queue:changed",
  "data": {
    "sessionId": "…",
    "queuedPrompts": [
      {
        "id": "…",
        "sessionId": "…",
        "content": "…",
        // 摘要投影（§3.1.4）：非文本块 data 恒为 null，仅元数据；文本块保留 text
        "parts": [
          { "type": "text", "text": "…" },
          { "type": "image", "data": null, "mimeType": "image/png", "name": "shot.png", "size": 482133 }
        ],
        "mode": "QUEUE",            // QUEUE | STEER
        "status": "PENDING",        // PENDING | DISPATCHING | CANCELLED
        "error": null,
        "createdAt": "2026-12-07T…",
        "updatedAt": "2026-12-07T…"
      }
    ]
  }
}
```

- **全量快照语义**（非增量）：每次队列变更推送当前 `PENDING + DISPATCHING` 快照（≤20 条、KB 级摘要投影），消费方整体覆盖本地状态，天然抗乱序/丢事件（对齐 `plan:changed` 口径）。
- **触发点**：入队 / 编辑 / 删除 / 提升为 STEER / 派发认领（`DISPATCHING`）/ 派发成功移除 / 派发失败回退 / 派发终态取消 / Steering 超时。
- **连接初态**：不进 SSE 连接快照序列（维持 `history → status → subagents` 不变）；前端刷新恢复经 GraphQL `Session.queuedPrompts` 直读（口径同 `Session.plans`，同为摘要投影）。

#### `queue:error`（agent-api → 前端）

```jsonc
{
  "type": "queue:error",
  "data": {
    "sessionId": "…",
    "queuedPromptId": "…",          // 可空（如「继续发送」无目标项）
    "kind": "dispatch_failed",      // dispatch_failed | steer_timeout
    "message": "队列消息自动发送失败，已取消该条（3 次未成功）"
  }
}
```

- **独立事件，不复用 `session_error`**：既有 `session_error` 载荷固定为 `{ sessionId, configId, error }`（`session-sse.broadcastSessionError`），前端 `SessionView` 强依赖 `configId` 且固定按「配置项设置失败」渲染——队列错误若并入会被静默丢弃或误判为配置项失败。故队列/纠偏错误走独立 `queue:error`，`session_error` 保持 configId 专用零回归。
- **触发点**：派发连续失败终态（`dispatch_failed`，对应 `CANCELLED` + `error`）、Steering 二次超时放弃（`steer_timeout`，STEER 项保留在队首）。与 `queue:changed` 成对推送（错误事件 + 快照）。
- **前端消费口径**：`queue:error` 按 `kind` 分流文案弹 toast（不写入 `configOptionError`）；`dispatch_failed` 项随快照移除/标记，`steer_timeout` 项保留在队列展示「将随本轮结束优先发送」。

### 3.3 Redis 事件契约（agent-api 进程间）

| 频道 | 方向 | 载荷 | 说明 |
|---|---|---|---|
| `session:queue` | agent-api → agent-api（SSE 订阅） | 信封 `{ sessionId, event: 'changed' \| 'error', queuedPrompts?, error?, _meta? }` | `event='changed'` 为队列摘要投影快照（§3.1.4，**不含 base64 `data`**）→ SSE `queue:changed`；`event='error'` 为 `{ queuedPromptId?, kind, message }` → SSE `queue:error`。由队列服务在每次变更/错误时发布，`session-sse` 订阅回环（对齐 `session:message` 模式，多实例就绪） |

- 派发下发**复用**既有 `session:message`（`direction=input`）频道，不新增。
- Steering 安全中断**复用**既有 `session:command`（`type=acp:cancel`）频道，不新增。
- 载荷经 `publishJson` 注入 `_meta.traceparent`（既有链路追踪口径）；**频道载荷同样走摘要投影**，避免 Redis Pub/Sub 输出缓冲放大（见 §3.1.4）。

### 3.4 错误码

| 错误（extensions.code / message） | 场景 | 处理方 |
|---|---|---|
| `BAD_USER_INPUT` / `empty prompt` | 入队/编辑/纠偏内容全空（复用既有逐字文案） | 前端提示，输入保留 |
| `BAD_USER_INPUT` / `prompt parts too large` | parts 合计 >12MB（复用既有逐字文案） | 前端提示 |
| `BAD_USER_INPUT` / `use steerSession for steering` | `enqueueSessionPrompt` 传 `mode=STEER` | 前端不应触发 |
| `BAD_USER_INPUT` / `provide either content or queuedPromptId` | `steerSession` 两者皆空 | 前端不应触发 |
| `QUEUE_FULL` / `queue is full` | 单会话 `PENDING` ≥ 20 | 前端提示上限，保留输入 |
| `QUEUED_PROMPT_NOT_FOUND` / `queued prompt not found or already dispatched` | 更新/删除/提升目标不存在、非 `PENDING` 或已消费 | 前端刷新队列快照 |
| （逐字）`Session not found` | 会话不存在或非归属用户 | 既有口径，不泄露存在性 |
| （逐字）`session is ended` | 只读六场景（`assertSessionWritable`） | 既有口径 |

- 非业务异常一律走既有 `SESSION_WRITE_ERROR_WHITELIST` 解析器模式：白名单外文案遮蔽为 `internal error`（避免 Yoga 错误掩蔽差异）。
- 派发失败（内部链路）不产生用户可见 GraphQL 错误：回退/终态经 `queue:changed` + `queue:error` 通知（见 §3.2 / §5.2），不复用 `session_error`（其为 configId 专用，见 §3.2）。

### 3.5 鉴权与多租户边界

| 维度 | 口径 |
|---|---|
| 归属校验 | 全部入口复用 `sessionService.findById`（`actorFilter(userId)` 归属）；非归属/不存在统一 `Session not found` |
| 写权限 | `enqueueSessionPrompt` / `updateQueuedPrompt` / `removeQueuedPrompt` / `steerSession` 复用 `assertSessionWritable` → `assertControllerWritable`（只读六场景 → 逐字 `session is ended`）；与 `sendSessionMessage` / `cancelGeneration` 完全一致，含 `WORKGROUP_MEMBER_FAILED` 仅放行 resume 的例外（队列写照旧拒绝） |
| 租户/工作区隔离 | `SessionQueuedPrompt` 不设 `userId`/`tenantId`/`workspaceId`、不挂 tenant-scope / workspace-scope 插件（对齐 `acpmessages` / `sessionterminals` 口径），访问控制完全经会话归属链继承 |
| Steering 特权 | `steerSession` 触发的 `acp:cancel` 与 `cancelGeneration` 同链路同校验，不新增任何特权路径 |
| 读路径 | `Session.queuedPrompts` 随 `Session` 归属校验一并生效，不单独开口 |
| 生命周期 | 会话删除级联 `deleteMany`（同 `acpmessages` 口径）；`CANCELLED` 项随会话留存可审计 |

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### sessionqueuedprompts（SessionQueuedPrompt）— 新增聚合

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| sessionId | ObjectId → Session | 必填，index | 所属会话 |
| mode | String | 默认 QUEUE | QUEUE / STEER（STEER 派发优先） |
| status | String | 默认 PENDING | PENDING / DISPATCHING / CANCELLED（CAS 单调迁移） |
| content | String | 必填 | 合并文本（多片段文本拼接，同 `AcpMessage.content` 口径） |
| parts | Mixed | 默认 [] | 有序全量片段 JSON（含 image 等非文本块，同 `AcpMessage.metadata.parts` 口径）；GraphQL 输出经字段 resolver 归一化为空数组（防 Mongoose 空子文档物化） |
| attempts | Number | 默认 0 | 连续派发失败计数（≥3 → CANCELLED 终态） |
| error | String | 可空 | 派发连续失败终态原因（截断 ≤500） |
| createdAt / updatedAt | Date | timestamps | — |

- **索引**：`{ sessionId: 1, status: 1, createdAt: 1 }`（派发取队首 + 上限计数共用）。
- **写方唯一**：agent-api；controller-api / agent-gear 不读不写。
- **上限**：单会话 `status=PENDING` ≤ 20（服务层在 per-session 串行段内计数判定）。
- **状态迁移（CAS 单调）**：

```mermaid
stateDiagram-v2
    [*] --> PENDING: 入队 / steerSession 新建或提升
    PENDING --> DISPATCHING: 派发器原子 CAS 认领（findOneAndUpdate）
    DISPATCHING --> [*]: 派发成功（删除文档，消息由 AcpMessage 承载）
    DISPATCHING --> PENDING: 派发失败回退（attempts+1，< 3）
    DISPATCHING --> CANCELLED: 连续失败 ≥ 3（error 记因）
    PENDING --> CANCELLED: 用户删除（软取消）
```

- **无 TTL**：`CANCELLED` 项随会话留存审计，会话删除级联清理；成功派发项删除不留痕（消息本体在 `acpmessages`）。
- **派发幂等键**：下发时在 `AcpMessage.metadata` 记录 `queuedPromptId`（`metadata = JSON.stringify({ parts, queuedPromptId })`），作为「addMessage 已成功但 deleteOne 前崩溃」的防重复派发锚点。
- **`DISPATCHING` 滞留复查（自愈闭环）**：滞留阈值 `updatedAt < now - DISPATCH_STALE_MS`（建议 60s）；**每次派发器入口**（`idle` 边沿、显式派发 `dispatchQueuedPrompt`、`steerSession`、`resumeSession` 后）在 per-session 串行段内统一先做滞留复查：
  1. 按幂等键查 `acpmessages`（`{sessionId, 'metadata.queuedPromptId': id}`）——**已落库则补删队列项**（视为已派发，不重发）；
  2. **未落库才 CAS 回退 `PENDING`**（`attempts+1`；`attempts ≥ 3` → `CANCELLED` + `error` + `queue:error`）。
  - 覆盖**非断连场景**（agent-api 进程崩溃/重启、会话未断连、无 `resumeSession`）：滞留项最迟 60s 自愈，不会永久滞留、也不会因无条件超时回退而重复下发。

### 4.2 缓存与内存状态（Redis / 进程内）

| 项 | 口径 |
|---|---|
| Redis `session:queue` | Pub/Sub 事件通道（非缓存，无 TTL 概念），载荷为**摘要投影**快照/错误信封（§3.3，不含 base64 `data`） |
| per-session 派发互斥 | 进程内 `Map<sessionId, Promise>` 串行链（同 `resumeMutex` / controller-api `enqueueSessionLifecycle` 模式），保证「滞留复查 → 上限计数 → 认领 → 下发」原子可见；多实例扩展时上限判定退化为近似值，以 Mongo CAS 保证不重复派发（约束见 §6.2） |
| **在途派发门控 `dispatchInFlight`** | 进程内 `Map<sessionId, { since }>`：派发成功后置位，**解除条件**为收到 `session:status` 的 `running` / `idling(promptCompleted)` / `ended` / `disconnected` / `removed` 任一事件，或 `DISPATCH_IN_FLIGHT_TTL_MS`（建议 10s）兜底超时。门控期间的显式派发/边沿派发一律幂等返回（请求项保留 `PENDING`，待下一 `idle` 边沿），封堵「`addMessage` 不改 `Session.status`、状态翻转回写前窗口内二次派发 → 落入 bridge `inputQueue`」的双发竞态（见 §5.2） |
| Steering 超时计时器 | 进程内 `Map<sessionId, timer>`（**每会话单例**）：发起安全中断后 30s 未见 `idle` 边沿重发一次 `acp:cancel`，60s 二次超时放弃并保留 STEER 项 + `queue:error(steer_timeout)`（见 §5.3）；**后续 `steerSession` 复用在途计时器与在途取消，不重复下发 `acp:cancel`、不覆盖/泄露前一个 timer**；进程重启后计时器丢失，由队列项保持 `PENDING+STEER` 自愈（轮次结束仍优先消费） |
| 无会话状态缓存 | 会话运行态一律读库（`Session.status`）判定派发条件，不引入新缓存层 |

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 队列消费状态机

```mermaid
stateDiagram-v2
    [*] --> 排队: running/requires_action 中入队
    [*] --> 纠偏待发: steerSession 新建/提升 STEER
    排队 --> 纠偏待发: 队列项一键转纠偏（提升 STEER）
    排队 --> 已编辑: updateQueuedPrompt
    已编辑 --> 排队
    排队 --> 已取消: removeQueuedPrompt
    纠偏待发 --> 已取消: removeQueuedPrompt
    排队 --> 派发中: idle 边沿 / 显式动作后派发器 CAS 认领
    纠偏待发 --> 派发中: 同上（STEER 优先）
    派发中 --> [*]: 派发成功（删除，落 AcpMessage）
    派发中 --> 排队: 派发失败回退（attempts+1）
    派发中 --> 已取消: 连续失败≥3（error）
```

### 5.2 轮次结束边沿派发（FIFO 自动消费）

```mermaid
sequenceDiagram
    participant AG as agent-gear (bridge)
    participant CA as controller-api
    participant R as Redis
    participant AA as agent-api
    participant DB as MongoDB

    AG->>CA: acp:session:state (state=idle) / prompt:complete
    CA->>DB: CAS Session.status running→idling
    CA->>R: publish session:status {promptCompleted:true}
    R->>AA: SessionLifecycleSubscriber 收到 idle 边沿
    AA->>AA: 派发器（per-session 串行）：会话可写且 status=idling?
    AA->>DB: findOneAndUpdate 认领队首<br/>（STEER 优先, createdAt 升序, CAS PENDING→DISPATCHING）
    AA->>DB: 复用 addMessage 下发链路<br/>（写 AcpMessage + 自动标题）
    AA->>R: publish session:message (direction=input)
    AA->>DB: 派发成功删除队列项
    AA->>R: publish session:queue {queuedPrompts}
    R-->>AA: SSE 广播 queue:changed
    R->>CA: session:message → forwardToController
    CA->>AG: acp:message（进入新一轮）
```

**派发规则**：

1. **触发点**：① `running | requires_action → idle` 边沿（`session:status` 且 `promptCompleted:true`，与 `notifySessionIdled` 同一边沿）；② 显式动作后置派发（空闲态 `enqueueSessionPrompt` / 空闲态 `steerSession` / `dispatchQueuedPrompt`（恢复确认「继续发送」））。
2. **消费条件**：`Session.status === 'idling'` 且会话可写（`assertSessionWritable` 同口径）；`disconnected` / `ended` 不派发；**且无在途派发门控**（见第 6 条）。
3. **滞留复查先行**：派发器入口先执行 §4.1 的 `DISPATCHING` 滞留复查（幂等键核对补删/回退），再进入取序认领。
4. **取序与认领**：`findOneAndUpdate(filter, update, { sort: { mode: -1, createdAt: 1, _id: 1 } })` 原子 CAS 认领——**注意字符串序 `'QUEUE' < 'STEER'`，`mode` 降序才是 STEER 优先**（或等价两段认领：先 `{mode:'STEER'}` 未命中再 `{mode:'QUEUE'}`）；`createdAt` 升序保证同 mode 内 FIFO（多条 STEER 之间同为 `createdAt` 升序），`_id` 兜底同毫秒乱序；`filter = {_id, sessionId, status:'PENDING'}`，未命中即被他处认领/取消，直接放弃（幂等）。**每次消费机会至多认领一条**（一轮一提示词，杜绝连发雪崩与乱序）。
5. **下发**：复用 `sessionService.addMessage` 内部链路（内容校验已前置、`AcpMessage` 写入并在 `metadata` 记录 `queuedPromptId` 幂等键、`session:message` 投递、自动标题），与 `sendSessionMessage` 同源。
6. **在途派发门控（封堵 idling→running 异步窗口双发）**：`addMessage` **不更新 `Session.status`**，状态要经 `Redis → controller-api → Socket.IO → agent-gear → acp:prompt:start/state_update(running) → 回写` 完整往返才翻转（典型几十~数百毫秒）。该窗口内 `Session.status` 仍为 `idling`，若第二次显式动作（连点「继续发送」、双击、多端并发提交）直接放行会**同轮双发并落入 bridge `inputQueue`**（违背 D1 与「一轮一条」）。故派发成功后立即置位 per-session `dispatchInFlight`（§4.2）：门控期间一切派发入口幂等返回（请求项保留 `PENDING`，待下一 `idle` 边沿），收到 `session:status` 任一 `running / idling(promptCompleted) / ended / disconnected / removed` 事件或 10s TTL 兜底后解除。
7. **成败收敛**：成功 → 删除队列项 + `session:queue` 快照（`event='changed'`）；失败 → CAS 回退 `PENDING`（`attempts+1`），下次消费机会重试；`attempts ≥ 3` → `CANCELLED` + `error` + `queue:changed` + **`queue:error(kind='dispatch_failed')`** 通知（不静默、不走 `session_error`，遵循「兜底后必须升级」）。
8. **防重入边界**：agent-gear `bridge.inputQueue` 保留现状职责——若下发瞬间状态恰好翻转为 `running`，bridge 侧内存排队吸收竞态（不落库、不回流），与 agent-api 持久化队列**单向解耦**，严禁双端同时排队；第 6 条门控保证常态下不会触发 bridge 侧排队。

### 5.3 Steering 链路（运行中纠偏）

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web
    participant AA as agent-api
    participant CA as controller-api
    participant AG as agent-gear

    U->>FE: 点击「立即纠偏」（新内容 或 队列项转纠偏）
    FE->>AA: steerSession(content | queuedPromptId)
    AA->>AA: 校验（归属/可写/内容）→ 新建或提升 STEER 项（PENDING）
    AA->>FE: 返回 QueuedPrompt + queue:changed
    alt 会话当前 idling（无需中断）
        AA->>AA: 派发器立即消费 STEER 项
    else 运行中（含 requires_action）· 一期通用兜底
        AA->>R: publish session:command {type:acp:cancel}
        R->>CA: dispatchCommand → acp:cancel
        CA->>AG: bridge.cancel()（安全中断当前 prompt）
        AG-->>CA: state_update(idle) → prompt:complete
        CA->>R: session:status {promptCompleted:true}
        R->>AA: idle 边沿 → 派发器优先消费 STEER 项
    end
    Note over AA: 超时兜底：30s 无 idle 边沿重发 acp:cancel 一次；<br/>60s 二次超时 → 保留 STEER 项于队首 + queue:changed + queue:error(steer_timeout) 提示，<br/>轮次结束仍自动优先发送（内容不丢失、不卡死）
```

**分支口径**：

| 分支 | 设计 |
|---|---|
| 原生 mid-run inject（预留） | `capabilities.ts` 新增能力位 `prompt.midRunInject`（一期所有 Harness 恒 `none`）；快照声明支持时 `steerSession` 直推内容至运行中的 Agent（不经 `acp:cancel`），STEER 项认领后即刻消费。一期不实现协议对接，仅保留分支判定位 |
| 通用兜底（一期唯一生效路径） | 「安全中断 `cancelGeneration` 同链路 → 等待 `idle` 边沿 → 优先续发」；`idle` 边沿到达后 STEER 项自然优先（无需额外插队逻辑） |
| **多条 STEER 顺序** | STEER 项之间按 `createdAt` 升序（先进先出，与 QUEUE 内部一致）——**最新纠偏不插队**，保证用户可见顺序 = 提交顺序；`idle` 边沿每次仍只消费一条 |
| **在途 `acp:cancel` 复用** | per-session steering 状态（`idle` / `cancelling`）：第一次 `steerSession` 下发 `acp:cancel` 并启动**单例**超时计时器；短时间内第二次 `steerSession` 仅追加/提升 STEER 项，**不重复下发 `acp:cancel`、不新建/覆盖前一个 timer**（避免计时器泄露与重复中断），同一次「安全中断 → `idle` 边沿」统一收敛后按序逐条消费所有 STEER 项 |
| 与「停止」的语义边界 | `cancelGeneration` 保持现状（仅中断不发新内容）；`steerSession` = 中断 + 续发，两者独立入口、互不混用 |
| 纠偏 vs 队列 | STEER 项是队列一等成员：可被 `updateQueuedPrompt` 编辑、`removeQueuedPrompt` 删除；派发序上恒优先于 QUEUE 项 |
| 错误提示 | Steering 二次超时经 `queue:error(kind='steer_timeout')` 提示（不复用 `session_error`，见 §3.2） |

### 5.4 并发与幂等

| 场景 | 保障 |
|---|---|
| **`idling → running` 异步窗口双发（连点/双端并发）** | `addMessage` 不改 `Session.status`，窗口内二次显式派发会误判 `idling` 同轮双发——由 **`dispatchInFlight` 在途门控**封堵（§5.2 第 6 条）：门控期间一律幂等返回、请求项保留 `PENDING` 待下一 `idle` 边沿 |
| 双端并发派发（多实例/边沿重入） | Mongo CAS 认领（`PENDING→DISPATCHING`）唯一成功方；失败方幂等放弃；`dispatchInFlight` 为进程内门控（单实例约束内严格，多实例退化为近似但 CAS 仍防同项双发） |
| **崩溃于「addMessage 成功、deleteOne 之前」** | `AcpMessage.metadata.queuedPromptId` 幂等键 + 滞留复查（§4.1/§5.2 第 3 条）：已落库补删、未落库才回退，杜绝重复派发 |
| 同会话并发入队/编辑/删除 | per-session 进程内互斥串行（含滞留复查与上限计数），落库序 = `createdAt` 序 = 消费序 |
| `session:status` 重复/乱序 | 沿用既有边沿幂等口径（同态快照忽略）；派发器以「门控 + 认领 + 可写 + idling 复查」多重条件兜底 |
| 派发 vs 用户删除竞态 | 认领 CAS 与删除 CAS 互斥（同为 `status:'PENDING'` 条件更新），一方成功另一方报 `QUEUED_PROMPT_NOT_FOUND` |
| steer 重复点击 | 每次生成独立 STEER 项按 `createdAt` 逐条续发；`queuedPromptId` 提升对已提升项幂等；**在途 `acp:cancel` 与超时计时器复用**（不重复下发、不覆盖 timer，见 §5.3） |
| 「落库后推送」顺序 | 队列变更先落库后 `publish('session:queue')`（per-key 串行），快照全量抗乱序（backend-rules 并发口径） |

### 5.5 中断 / 恢复口径

| 时机 | 行为 |
|---|---|
| `disconnected` / `ended` | 队列项原样保留（`PENDING` 不变），不自动派发、不丢弃；`DISPATCHING` 滞留项由派发器入口滞留复查自愈（幂等键核对补删/回退，见 §4.1） |
| `resumeSession` 成功 | 队列保持待发；**不设持久化暂停位**（见 D5）；前端队列栏高亮提示「N 条待发消息」+「继续发送 / 清空队列」；恢复动作同时触发一次滞留复查 |
| 「继续发送」 | 调用 **`dispatchQueuedPrompt`**（§3.1.3）：按 STEER 优先 + FIFO 立即派发队首一条（**不改 `mode`**、不依赖前端传 id），后续项随各轮 `idle` 边沿逐条消费；多端并发/连点由 `dispatchInFlight` 门控幂等（重复调用返回 `null`，不双发） |
| 「清空队列」 | 逐条 `removeQueuedPrompt`（PENDING → CANCELLED） |
| 用户不处理提示直接继续对话 | 队列不提前发送；本轮结束 `idle` 边沿照常 FIFO 消费（用户随时可删） |

### 5.6 前端交互模型（设计口径）

| 触点 | 设计 |
|---|---|
| `InputBox` 运行态 | `isWorking` 时输入框保持可编辑（解除输入限制）；提交区并列「加入队列」（主）/「立即纠偏」（次）/「停止」（保留）；空闲态保持「发送」+ 既有键位零回归 |
| 键位 | 主提交键 Cmd/Ctrl+Enter 语义随会话状态迁移：空闲=发送、运行中=加入队列；Cmd/Ctrl+Shift+Enter=立即纠偏（见 D7） |
| `QueuedPromptBar` | 输入区上方；默认折叠「待发 N 条」，展开列表（顺序标记、文本预览、编辑、删除、立即纠偏）；图片/资源片段以**占位卡片**呈现（类型/名称/大小，不渲染 base64 缩略）；空队列收起；恢复提示态高亮「继续发送 / 清空队列」 |
| 编辑态 | 编辑单条时经 `queuedPrompt` 单条 Query 拉取全量 `parts`（含 `data`）；保存走 `updateQueuedPrompt`（`parts` 覆盖/保留语义见 §3.1.3） |
| 状态容器 | 会话级队列状态（zustand store 模式）：GraphQL `Session.queuedPrompts`（摘要投影）初始化，SSE `queue:changed` 全量覆盖 |
| 实时同步 | 同会话多端经 SSE 全量快照最终一致；操作冲突（如他端已删）按 `QUEUED_PROMPT_NOT_FOUND` 刷新快照；「继续发送」重复点击由 `dispatchQueuedPrompt` 幂等返回 `null` 静默吸收 |
| 队列错误提示 | SSE `queue:error` 按 `kind` 分流 toast（`dispatch_failed` 提示该条已取消、`steer_timeout` 提示保留在队首待本轮结束）；**不复用 `session_error` / `configOptionError` 渲染链**（其为 configId 专用，见 §3.2） |
| UI/UX 合规 | 语义 token 配色、字号 ≥12px、长文本 `truncate`/`wrap-anywhere` 防横向溢出（L2 browser 断言）、`data-testid` 约定（`queued-prompt-bar` 等），详见 `ui-ux-standards.md` |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 队列事实源 | agent-api 持久化队列 | agent-gear 内存队列持久化上报 | **A**（Issue 核心约束） | 内存队列刷新即丢、不可管理；双端排队必致顺序错乱/重复下发，agent-gear `inputQueue` 仅留防重入 |
| D2 | 派发时机 | 发送即排队（`sendSessionMessage` 运行态改排队） | 仅 idle 边沿 + 显式动作派发 | **B** | 保持 `sendSessionMessage` 既有语义零回归；前端运行态路由到入队/纠偏，单一消费规则（一轮一条）简单可推理 |
| D3 | 纠偏一期路径 | 等待自然轮次结束 | 「安全中断 → idle 边沿 → 优先续发」 | **B**（#718 评审确认） | 通用可用、不依赖 Harness 能力；原生 mid-run inject 以 `prompt.midRunInject` 能力位预留直推分支 |
| D4 | 派发成功收敛 | 状态标记 DISPATCHED 留痕 | 删除队列项（消息由 AcpMessage 承载） | **B** | 避免双份消息事实源；队列只承载「待发」，审计由 `acpmessages` 承担；枚举保持 3 值 |
| D5 | 恢复后消费闸门 | 持久化暂停位（resume 后冻结队列） | 不设暂停位，仅恢复提示 + 用户可随时删 | **B** | 暂停位引入跨端状态同步与卡死风险；派发仅在轮次结束边沿发生，用户有充分窗口「继续/清空/删除」，语义可接受且实现收敛（PRD 异常表已覆盖该口径） |
| D6 | SSE 队列事件 | 增量事件（upsert/remove） | 全量快照 `queue:changed`（摘要投影） | **B** | 快照 ≤20 条、体积可控；整体覆盖天然抗乱序/丢事件，对齐 `plan:changed` 先例；base64 载荷放大另由投影口径防护（D13） |
| D7 | 运行态主快捷键 | Enter=加入队列（改键） | 沿用 Cmd/Ctrl+Enter 主提交键（语义随状态迁移） | **B** | 现 `InputBox` Enter=换行（多行提示词刚需），改键破坏存量习惯且两态键位分裂；Cmd/Ctrl+Shift+Enter=纠偏与主键同手系 |
| D8 | 队列项租户字段 | 挂 tenant/workspace scope | 无租户字段，靠会话归属鉴权 | **B** | 对齐 `acpmessages`/`sessionterminals` 既有口径；会话归属链已含租户隔离，避免双份归属漂移 |
| D9 | 上限判定 | Mongo 事务严格 20 上限 | per-session 串行段内计数 | **B** | agent-api 现状单实例部署，串行段计数严格；引入事务复杂度不成比例（多实例约束见 §6.2） |
| D10 | 编辑/删除范围 | 任意状态可改 | 仅 `PENDING` 可改 | **B** | `DISPATCHING` 为瞬时认领态，可改会与下发内容撕裂；文案统一 `queued prompt not found or already dispatched` |
| D11 | `idling→running` 窗口双发 | 仅以 DB `Session.status` 判定放行 | `dispatchInFlight` 在途门控 + 10s TTL 兜底 | **B** | `addMessage` 不改 `Session.status`，状态回写前窗口内二次显式派发会同轮双发并落入 bridge `inputQueue`（违背 D1）；门控期间请求保留 `PENDING` 待下一 `idle` 边沿 |
| D12 | 「继续发送」契约入口 | 复用 `steerSession(queuedPromptId)` | 显式 `dispatchQueuedPrompt(sessionId)` Mutation | **B** | steer 会把 QUEUE 项污染为 STEER 且依赖前端传 id（多端并发误报 `QUEUED_PROMPT_NOT_FOUND`）；显式入口不改 `mode`、按 STEER 优先+FIFO 自取队首、无可做时幂等返回 `null` |
| D13 | 队列载荷形态 | 快照/列表携带全量 base64 | 摘要投影（剥离 `data`）+ 单条全量按需 | **B** | 12MB×20 全量推送 O(N²) 放大，触发 Redis `client-output-buffer-limit pubsub` 断连与前端 SSE 内存暴涨；摘要投影使快照稳定 KB 级 |
| D14 | 队列/纠偏错误通道 | 复用 SSE `session_error` | 独立 `queue:error`（经 `session:queue` 信封广播） | **B** | `session_error` 载荷固定 `{sessionId, configId, error}` 且前端强依赖 `configId` 按配置项失败渲染，复用会被静默丢弃或误判；独立事件保持 config 链路零回归 |
| D15 | `DISPATCHING` 滞留恢复 | 无条件超时回退 `PENDING` | 幂等键核对后「已落库补删 / 未落库回退」+ 每次派发器入口复查 | **B** | 无条件回退会在「addMessage 成功、deleteOne 前崩溃」时重复派发；幂等键（`AcpMessage.metadata.queuedPromptId`）闭环同时覆盖进程重启等非断连滞留场景 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `sessionService.addMessage` 下发链路、`session-lifecycle-subscriber` 的 `running → idling` 边沿、`cancelGeneration` 的 `acp:cancel` 命令、SSE `session-sse` 广播、`capabilities.ts` 能力快照 | 全部为既有链路复用，无新增服务间协议 |
| 依赖 | `contracts/agent-session.graphql` / `agent-session-websocket.md` 增量（§3） | 契约先行；前端 L1 codegen 依赖契约落地 |
| 约束 | **agent-api 为队列唯一事实源**；agent-gear `inputQueue` 不得参与持久化排队（Issue 核心约束） | D1 |
| 约束 | 权限/隔离/只读六场景拦截与 `sendSessionMessage` / `cancelGeneration` 逐字一致（含 `WORKGROUP_MEMBER_FAILED` 例外） | §3.5 |
| 约束 | agent-api 进程内互斥假设**单实例部署**；多实例横向扩展前需补严格上限（事务/唯一索引）——CAS 已保证不重复派发，仅上限计数为近似 | D9 |
| 约束 | 能力矩阵 25→26 项（+ `prompt.midRunInject`，一期恒 `none`）：能力快照 schema 为加性扩展，向后兼容 | §2.3 / 领域模型 |
| 约束 | GraphQL `SessionStatus` 枚举不新增破坏性取值（`requires_action` 仍映射 `running` + `requiresAction` 透传） | 既有契约红线 |
| 约束 | 提案/领域模型与实现同分支同 PR；实现阶段发现不一致以代码为准回写领域模型 | `common-rules.md` Domain Model Sync |

## 7. 非功能需求

### 7.1 性能

| 指标 | 口径 |
|---|---|
| 入队/编辑/删除延迟 | 正常负载 P95 ≤ 100ms（单文档写 + 快照事件） |
| 派发延迟 | `idle` 边沿到达后 ≤ 一次调度完成认领与下发（无轮询、无定时扫描） |
| SSE 载荷 | `queue:changed` 快照 ≤ 20 条/事件、**KB 级摘要投影（不含 base64 `data`）**，远离 Redis `client-output-buffer-limit pubsub`（32MB 硬限 / 8MB 持续 60s）红线；变更即推，单会话变更频率 ≤ 用户操作频率 |
| 全量内容读取 | `parts.data` 仅单条 Query 按需拉取（单会话 ≤20 条、单条 ≤12MB 上限），不进广播通道 |
| 消费吞吐 | 一轮一条串行消费，与会话轮次节奏一致；无队列扫描型 CPU 开销（滞留复查仅派发器入口触发，非轮询） |
| 内存 | 派发互斥 / `dispatchInFlight` 门控 / 超时计时器均为 O(活跃会话数) 进程内 Map，随会话终态清理 |

### 7.2 安全

- 归属/只读校验见 §3.5；队列读写不新增任何越权路径，`steerSession` 不新增特权。
- 内容校验与 `sendSessionMessage` 同口径：空内容拦截、12MB 上限、attachments 类型白名单归一化。
- 单会话 PENDING 上限 20，防队列滥用膨胀。
- 提示词内容**不进日志**（只记 `sessionId`/条数/尺寸等元数据）；`error` 字段截断 ≤500 后入库。
- 无新增对外端口/公网入口；全部经既有 GraphQL/SSE 鉴权链路。

### 7.3 可观测性

- **日志**（pino 契约口径，`component: 'session-queue'`）：入队 / 派发成功 / 派发失败回退 / 派发终态取消 / steer 发起 / steer 超时 / 队列清空各 `info` 至多一次（含 `sessionId`、`queuedPromptId`、`mode`、`attempts`、`queueSize`、`durationMs`）；派发尝试细节 `debug`；错误对象进 `err` 字段；禁用 `console`、禁用 variadic 签名。
- **链路**：派发与 steering 编排入口各开一个 span（低频链路，非高频通道）；Redis 发布经 `publishJson` 携带 `_meta.traceparent`；Socket.IO/定时器回调入口显式 `runWithLogContext` 保上下文延续（backend-rules 口径）。
- **指标口径**（埋点位置设计）：队列长度（按会话）、派发成功率/失败回退数/终态取消数、steer 发起数与超时数、`idle → 派发完成` 延迟、`queue:changed` 下发速率。

## 8. 项目结构（模块落位）

> 仅模块落位（设计口径）；文件级改动清单与任务拆解由下游「实现方案」负责。

| 位置 | 落位内容 |
|---|---|
| `contracts/` | `agent-session.graphql`（§3.1）、`agent-session-websocket.md`（§3.2/§3.3） |
| `servers/agent-api/src/models/` | `SessionQueuedPrompt` Mongoose 模型（§4.1） |
| `servers/agent-api/src/services/` | 队列服务（CRUD/上限/校验）、派发器（边沿触发 + CAS + 复用 `addMessage`）、Steering 编排（安全中断 + 超时兜底）、`session-lifecycle-subscriber` 边沿挂接、`session-sse` `queue:changed` 广播 |
| `servers/agent-api/src/graphql/` | `QueuedPrompt`/`PromptPart` schema、`Session.queuedPrompts` 字段 resolver、4 个 Mutation（schema + resolver + 白名单错误口径） |
| `packages/agent-controller/src/acp/` | `capabilities.ts` 预留能力位 `prompt.midRunInject`（一期恒 `none`）；`bridge.ts` `inputQueue` 防重入口径不变 |
| `apps/agent-web/src/components/session/` | `InputBox` 运行态提交区（加入队列/立即纠偏/停止）、`QueuedPromptBar` |
| `apps/agent-web/src/stores/` / `graphql/` | 队列状态容器；Mutation 文档与 codegen 类型 |
| `servers/controller-api/` | 无功能变更（复用 `session:message` / `session:command` 链路） |
| `docs/knowledges/domain/` | 领域模型同步（见头部「领域模型影响」） |

## 9. 测试策略（设计维度）

> 仅测试设计维度（覆盖面策略），逐用例矩阵由下游「实现方案」按 TDD（红-绿-重构）展开。

- **队列服务**：入队/编辑/删除/提升的校验链（空内容、12MB、attachments 全类型归一化与 `PromptPart.type: String!` 序列化（audio/resource/resource_link 不炸枚举）、上限 20、仅 PENDING 可改、`mode=STEER` 拒入 `enqueueSessionPrompt`）、`updateQueuedPrompt` 的 `parts` **缺省保留 vs 显式覆盖（含 `[]`）**语义、错误文案逐字断言。
- **派发器**：STEER 优先 + `createdAt` FIFO 严格序（含多条 STEER 之间、同毫秒 `_id` 兜底、`mode` 字典序 `'QUEUE' < 'STEER'` 的降序取序陷阱）、一轮一条、CAS 幂等（并发双认领只出一条）、失败回退 `attempts` 与 ≥3 终态取消 + `queue:error` 通知、`idling` 复查与只读拒派。
- **双发竞态（重点回归）**：`addMessage` 后 `Session.status` 未翻转窗口内连点/多端并发触发显式派发——断言 `dispatchInFlight` 门控生效、第二条保留在 `PENDING` 不双发不落 `bridge.inputQueue`；`running` / `idling(promptCompleted)` / `ended` 事件与 10s TTL 解除门控。
- **崩溃恢复闭环**：模拟「CAS 认领后崩溃」「addMessage 成功后 deleteOne 前崩溃」两种断点——断言滞留复查按幂等键（`AcpMessage.metadata.queuedPromptId`）已落库补删不重发、未落库才回退 `PENDING`（`attempts+1`）；进程重启（非断连）场景 60s 自愈。
- **Steering**：空闲直发、运行中「安全中断 → idle 边沿 → 优先续发」全链、30s/60s 超时兜底（重试 cancel、保留 STEER 项、`queue:error(steer_timeout)` 提示）、在途 `acp:cancel` 与单例 timer 复用（第二次 steer 不重复下发/不泄露 timer）、与 `cancelGeneration` 语义隔离、`queuedPromptId` 提升幂等。
- **契约载荷**：`queue:changed` / `Session.queuedPrompts` 摘要投影（非文本块 `data=null`、体积 KB 级）、`queuedPrompt` 单条全量、`queue:error` 与 `session_error`（configId 专用）互不串线、`dispatchQueuedPrompt` 幂等返回 `null` 语义。
- **权限与隔离**：非归属 `Session not found`、只读六场景逐场景拒绝（含 `WORKGROUP_MEMBER_FAILED` 例外）、会话删除级联清理。
- **中断/恢复**：`disconnected`/`ended` 保留、滞留 `DISPATCHING` 自愈、resume 后「继续发送」（= `dispatchQueuedPrompt`）/清空、不处理直接对话的照常消费。
- **前端**：运行态输入解锁与三按钮态、键位迁移零回归（空闲发送）、`QueuedPromptBar` 增删改/转纠偏/折叠展开、图片占位卡片与编辑态按需全量加载、SSE 全量覆盖与刷新恢复、多端冲突刷新、`queue:error` toast 分流（不写 `configOptionError`）、长文本/图片防横向溢出（L2 browser `expectNoHorizontalOverflow`）。
- **分层落位**：L1 codegen 契约一致（`graphql:check` + `tsc -b`）；L2 unit（派发序/状态机纯逻辑）+ browser（队列条交互与布局）；L3 `tests/api`（fake controller 延迟变体 + 并发连发 + 真实 Mongo/Redis + SSE 接收，暴露 CAS/顺序竞态，含只读六场景 API 拦截）；L4 黄金路径 E2E ≤ 2 条（运行中排队→逐轮消费；纠偏中断→续发）。
- **既有基线**：`sendSessionMessage` / `cancelGeneration` 存量测试零回归；状态语义演进按「Test Pitfalls」回填断言基线。

## 10. 验收标准

1. **运行态排队**：`running` / `requires_action` 下可连续入队多条文本/图片提示词，刷新页面队列持久化不丢失（PRD 功能点 1）。
2. **FIFO 自动消费**：轮次结束队首自动下发，严格 FIFO、不重复、不乱序，与手动发送呈现一致；`idling→running` 异步窗口内连点/多端并发不双发（`dispatchInFlight` 门控），「addMessage 成功但删除前崩溃」不重复派发（幂等键闭环）（PRD 功能点 4）。
3. **队列管理**：查看/编辑/删除/置顶纠偏可用且多端实时同步（PRD 功能点 2）。
4. **Steering 闭环**：「立即纠偏」安全中断当前生成并自动优先续发；超时不卡死、不丢内容；与「停止」语义可区分（PRD 功能点 3）。
5. **中断保留**：`ended`/`disconnected` 保留队列，resume 后经 `dispatchQueuedPrompt`「继续发送」或「清空」显式可选，`DISPATCHING` 滞留项自愈（PRD 功能点 5）。
6. **权限与上限**：超限、非归属、只读六场景均按规范拒绝；`sendSessionMessage` / `cancelGeneration` 既有行为零回归（PRD 功能点 6）。
7. **契约与领域模型同步**：`contracts/` 与 `docs/knowledges/domain/` 同步更新；契约类型生成、后端集成测试、前端单测/组件测试全部通过（TDD，矩阵由下游展开）。

## 11. 相关文档

- PRD：`docs/product/draft/20261207-prompt-queue-steering.md`
- Issue：[#720 本需求](https://github.com/Deliay/z-agent-gear/issues/720) / [#718 父方案](https://github.com/Deliay/z-agent-gear/issues/718) / [#616 参考调研](https://github.com/Deliay/z-agent-gear/issues/616)
- 契约：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 规范：`docs/engineering/backend-rules.md`、`frontend-rules.md`、`frontend-testing-architecture.md`、`ui-ux-standards.md`、`common-rules.md`
- 相关提案：`docs/engineering/proposals/20261206-feat-acp-terminal-stream.md`（SSE/聚合先例）、`20261205-feat-acp-session-experience.md`（SessionPlan 独立存储先例）
