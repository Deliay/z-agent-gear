---
description: ACP 能力演进 Phase 2 提案——原生 Subagent 子会话树：subagent_update / session_message* 协议归一化、子会话树快照聚合、子会话消息归属与幂等 upsert、GraphQL/SSE 树查询与实时推送、v1 启发式降级与能力上报的技术设计（不含实施步骤）
type: Permanent
---

# ACP 能力演进 Phase 2：原生 Subagent 子会话树 - 技术提案

**功能名称**: 原生 Subagent 子会话树（子会话树展示与钻取）
**关联 PRD**: `docs/product/draft/20261206-native-subagent-tree.md`
**关联 Issue**: Deliay/z-agent-gear#681
**技术提案版本**: v1.0
**创建日期**: 2026-12-06
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261206-native-subagent-tree`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` + `01-聚合与实体.md`（SubagentNode 聚合、AcpMessage `subagentId`/`subagentPath`、子会话状态机与消息归属、`session:subagent` 领域事件）、`30-控制器/00-上下文概览.md`（能力矩阵 21→22、`subagent_update` 归一化转发与 v1 `subagents` 客户端能力声明）、`01-通用语言-术语表.md`（原生 Subagent 子会话树等术语）、`02-上下文地图.md`（集成事件 `session:subagent` 与 SSE 增量）；`00-领域模型库-索引.md` 无文档增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不含实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#681](https://github.com/Deliay/z-agent-gear/issues/681)（Phase 2，总调研 #623，前置 #644 双栈协议适配层已合并）要求全栈落地 ACP v2 **原生 Subagent 子会话树**能力。现状四层各自的缺口：

| 层级 | 现状 | 缺口 |
|---|---|---|
| `packages/agent-controller` | Phase 1 双栈适配层已就位；v2 `IGNORED_PHASE2_UPDATES` 静默丢弃 `subagent_update` / `session_message` / `session_message_chunk`；v1 下三者仅作未知变体透传 | 通知级 `sessionId`（子会话作用域）被适配器丢弃，无法区分主/子会话流；未解析、未归一化子会话事件 |
| `servers/controller-api` | `AcpMessage` 按主会话扁平持久化（`messageQueues` per-session 串行 + Redis `session:message` 广播） | 无 `subagentId` / 父子树建模；`subagent_update` 落入 `default: type='text'` 污染消息流 |
| `servers/agent-api` | GraphQL `sessionMessages` 单层流 + SSE `message`/`status` | 无子会话树查询、无按子会话聚合的事件通道 |
| `apps/agent-web` | `group-messages.ts` 按 `rawInput.subagent_type` 启发式归组渲染 `SubAgentCard`（折叠工具卡片） | 无原生树视图、无子会话消息流、无嵌套导航与实时状态 |

协议事实（`@agentclientprotocol/sdk` `2.12.0`，v1/v2 同构）：

- **`subagent_update`**：`{ sessionId(子会话 id，必填), title?, description?, capabilities?: { cancel? }, state?: StateUpdate, cwd?, additionalDirectories?, _meta? }`，**patch 语义**（缺省=不变、null=清除、具体值=替换）；发往**直接父会话作用域**；对未知 `sessionId` 的首条更新即 announce，且必须先于任何携带该子会话 id 的请求/通知。
- **子会话作用域通知**：`session/update` 通知级 `sessionId` 标识该更新归属的 ACP 会话（子会话更新=子会话 id），主/子消息流以此区分。
- **`session_message` / `session_message_chunk`**：会话间定向消息 upsert（`messageId` 稳定键；`senderSessionId` / `recipientSessionId` / `senderMessageId` / `recipientMessageId` 关联两端；chunk 仅 `messageId + content`）。
- **能力面**：v1 有 `ClientCapabilities.subagents?: {}`（opt-in，声明客户端理解子会话关联、工作状态快照、会话间定向消息与限制会话语义）；v2 无能力字段（baseline 要求）。
- **限制会话语义（restricted session）**：`session/delete|resume|close|list` 拒绝子会话 id（`-32602`）；`session/cancel` 仅当子会话声明 `capabilities.cancel` 时允许。

### 1.2 目标

1. **协议归一化**：v1/v2 适配层完整解析 `subagent_update` 与子会话作用域 `session_message*`（含嵌套子会话与工具调用归属），保留通知级作用域，归一化为统一内部事件上报 `controller-api`。
2. **子会话树持久化与还原**：`controller-api` 持久化子会话元数据快照/变更记录，消息记录携带 `subagentId`（及层级路径）；刷新或历史回放（`session/resume`）幂等还原完整树形结构。
3. **查询与实时推送**：`agent-api` GraphQL 提供子会话树与按子会话消息流查询，SSE 实时推送 `subagent_update` 状态变更与子会话消息。
4. **前端原生树视图**：主对话流锚点卡片 + 可钻取子会话消息流 + 多层嵌套层级导航与状态联动；v1 会话保留启发式 `SubAgentCard` 降级。
5. **能力上报**：`capabilities.ts` 准确上报 Subagent 原生能力支持状态（21→22 项），并声明 v1 `subagents` 客户端能力解锁 v1 原生路径。

### 1.3 范围

**在范围内**：
- `packages/agent-controller`：v1/v2 适配器 `subagent_update` / `session_message*` 解析与归一化（保留通知级 scope）、`capabilities.ts` 能力矩阵扩展与 v1 客户端能力声明、`acp:message` 上报载荷扩展。
- `servers/controller-api`：`SubagentNode` 子会话树快照聚合（announce/patch/终态收敛/乱序兜底）、`AcpMessage` 子会话归属扩展、`session:subagent` 领域事件发布。
- `servers/agent-api`：GraphQL `SubagentNode` / `sessionSubagents` / `sessionMessages(subagentId)` 契约、SSE `subagents`/`subagent` 事件、会话删除级联。
- `apps/agent-web`：原生子会话树视图（锚点卡片 / 钻取消息流 / 嵌套树导航 / 状态联动）、启发式卡片降级路由。
- 契约冻结（§3，文件落地由下游执行）与领域模型同步（本节点已完成）。

**不在范围内（本期不做）**：
- 对子会话的直接操作：`session/cancel`（仅建模 `cancelSupported`）、子会话级 `session/resume|close|delete|list`（协议本身即限制会话语义，平台不发起）。
- 历史导入链路（`acp:list-sessions` / `acp:load-session`）重建子会话树——导入消息维持扁平现状。
- `session_message` 作为「主会话 ↔ 子会话双向对话」的双侧展示（本期单侧归属，见 D4）。
- 多 Plan 并行、只读 Terminal 流、上下文压缩等其余 Phase 2 变体（维持静默容忍）。
- 子会话独立计费/用量归因口径变更（用量仍按会话/容器/模型口径）。
- 任务拆解、测试矩阵、上线单、文件级改动清单（下游「实现方案」）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph 执行侧["packages/agent-controller（agent-gear）"]
        NEG["negotiateProtocol() 双栈协商"]
        V1[AcpV1Adapter<br/>scope 保留 + subagents 能力声明]
        V2["AcpV2Adapter<br/>subagent_update / session_message* 解析<br/>（移出 IGNORED_PHASE2_UPDATES）"]
        BR[AcpSessionBridge<br/>归一化事件 + scopeSessionId]
        CAP["capabilities.ts<br/>subagents.native（21→22）"]
    end
    subgraph 服务端
        CAPI["controller-api<br/>acp-session-manager<br/>SubagentNode 快照聚合 + 消息归属"]
        AAPI["agent-api<br/>GraphQL sessionSubagents / sessionMessages<br/>SessionSSEService"]
        MGDB[("MongoDB<br/>subagentnodes / acpmessages")]
        RDS[("Redis<br/>session:message / session:subagent")]
    end
    WEB[agent-web<br/>锚点卡片 / 钻取流 / 树导航]
    NEG --> V1 & V2
    V1 & V2 -->|onUpdate(scopeSessionId)| BR
    NEG --> CAP
    BR -->|"Socket.IO acp:message(+scopeSessionId)"| CAPI
    CAPI --> MGDB
    CAPI -->|"session:message(+subagentId) / session:subagent"| RDS
    RDS --> AAPI
    AAPI -->|"SSE message / subagent / subagents"| WEB
    WEB -->|"GraphQL sessionSubagents / sessionMessages(subagentId)"| AAPI
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 协议适配 | `@agentclientprotocol/sdk` `2.12.0`（v1 默认出口 + `experimental/v2`） | `SubagentUpdate` / `SessionMessage` / `SessionMessageChunk` 双栈同构类型 |
| 控制器 | Node.js 24 + TypeScript strict（ESM） | 现有 `AcpSessionBridge` / Adapter 分层扩展 |
| 服务端 | Express v5 + GraphQL-Yoga + Mongoose + Socket.IO + Redis Pub/Sub | 现有 `acp-session-manager` / `session-sse` 链路扩展 |
| 前端 | React 19 + Vite + Tailwind v4 + Apollo Client + EventSource(SSE) | 现有 `MessageList` / `AcpCard` 体系扩展 |
| 测试 | Vitest（+ RTL / Playwright）、fake v2 agent 字节流 fixture | 沿用「真实握手 + 协议字节流 + 全链路 stub」三层覆盖 |

### 2.3 模块划分

```mermaid
flowchart LR
    ADP["协议适配层<br/>(adapters/*)"] --> NRM["事件归一化<br/>(bridge)"]
    NRM --> ING["接入与持久化<br/>(controller-api)"]
    ING --> TREE["子会话树聚合<br/>(SubagentNode)"]
    ING --> MSG["消息归属<br/>(AcpMessage+subagentId)"]
    TREE --> EVT["实时推送<br/>(session:subagent / SSE)"]
    MSG --> EVT
    EVT --> QRY["查询与渲染<br/>(GraphQL / 子会话树 UI)"]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 协议适配层（`adapters/v1-adapter.ts` / `v2-adapter.ts`） | 解析 `subagent_update` / `session_message*`、保留通知级 scope | v2 移出忽略清单；v1 透传保留 `params.sessionId`；patch 语义透传 |
| 能力上报（`acp/capabilities.ts`） | `subagents.native` 特征项 + v1 客户端能力声明 | v1 `agentCapabilities.subagents` 判定；v2 baseline 恒 supported |
| 事件归一化（`acp/bridge.ts`） | 统一内部事件经 `acp:message` 上报（+`scopeSessionId`） | 复用 per-session 串行队列保序 |
| 接入与持久化（`acp-session-manager.ts`） | 元事件识别、树快照 upsert、消息归属落库 | `(sessionId, subagentId)` unique + `messageId` upsert 幂等 |
| 子会话树聚合（`SubagentNode` 模型） | announce / patch / 终态收敛 / 乱序兜底 / 变更记录 | patch 语义 `$set`、history 滚动上限 |
| 查询与推送（agent-api GraphQL + `session-sse.ts`） | 树查询、按子会话消息流、`subagents`/`subagent` 事件 | 归属校验同 `sessionMessages` 口径 |
| 子会话树 UI（agent-web `components/session/`） | 锚点卡片、钻取流、嵌套树导航、状态联动、启发式降级 | 按 `subagentId` 分流渲染、祖先链状态派生 |

## 3. API 契约设计

> 本节为下游更新 `contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/observability.md` 的唯一输入口径。

### 3.1 ACP 协议映射契约（内部归一化事件）

**作用域（scope）保留**：适配器 `AcpAdapterCallbacks.onUpdate` 扩展携带 `scopeSessionId`（= 通知级 `sessionId`；子会话作用域为子会话 id，主会话作用域缺省）。Bridge 上报时平台会话 id（`sessionId`）保持路由键不变，作用域以 `scopeSessionId` 随流携带（见 3.2）。

**归一化规则**：

| ACP 变体（v1/v2 同构） | 归一化动作 | 归属 |
|---|---|---|
| `subagent_update` | 元事件：子会话节点快照 upsert（patch 语义透传），不落消息流 | 节点 = `update.sessionId`；父 = scope 对应节点（scope 为主会话/未知 → 根） |
| `session_message_chunk` | 消息分片：按 `messageId` upsert 合并 | scope 子会话优先（见 5.2） |
| `session_message` | 消息完整对象 upsert（含 sender/recipient 关联） | recipient 子会话优先，其次 sender 子会话 |
| 子会话作用域的 `agent_message*` / `agent_thought*` / `tool_call*` / `tool_call_content_chunk` / `plan` | 与主会话同型映射（type 枚举不变），携带归属字段 | scope 子会话 |
| `user_message*`（子会话作用域） | 与主会话同口径丢弃/落 input | scope 子会话 |

**前向兼容口径收窄**：`subagent_update` / `session_message` / `session_message_chunk` 移出「静默容忍」清单（转为一等处理）；`plan_update`、`plan_removed`、`terminal_*`、`compaction_*`、`notice`、`prompt_suggestions_update`、`cursor_update`、`_${string}` 扩展与 `UnknownVariant` 维持静默容忍。

**能力上报**：

| 项 | 口径 |
|---|---|
| `FEATURE_IDS` | 21 → 22：新增 `subagents.native` |
| v1 声明判定 | `agentCapabilities.subagents` 非空 ⇔ `supported`，否则 `unsupported` |
| v2 声明判定 | 协议 baseline，恒 `supported`（实际使用以 `subagent_update` 事件为准） |
| `PLATFORM_SUPPORT` | `subagents.native: 'full'` |
| `CLIENT_CAPABILITIES` | 新增 v1 `subagents: {}`（声明客户端理解子会话关联 / 工作状态快照 / 会话间定向消息 / 限制会话语义，解锁 v1 Agent 原生上报；不支持的 Agent 忽略该声明，行为不变） |

### 3.2 会话 WebSocket 事件契约（`contracts/agent-session-websocket.md` 增量口径）

`acp:message`（Controller → Server，§2.7）Payload 增量：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | 平台 Session ID（路由键，不变） |
| `message` | `AcpMessage`（归一化 SessionUpdate） | 是 | 可为 `subagent_update` / `session_message` / `session_message_chunk` 等变体 |
| `scopeSessionId` | `string` | 否 | 该更新归属的 ACP 子会话 id（= `SubagentNode.subagentId`）；缺省 = 主会话流 |

服务端行为增量：

1. `subagent_update` 按**元事件**处理（对齐 `session_info_update` 口径）：不落 `AcpMessage`、不进 SSE `message`，upsert `SubagentNode` 快照并发布 `session:subagent`。
2. 携带 `scopeSessionId` 的消息类更新落库时写入 `subagentId` / `subagentPath`；`session_message*` 按 `messageId` upsert。
3. 不可信输入截断沿用现状并补齐：`title` ≤ 200、`description` ≤ 2000、`cwd` ≤ 1024（超长截断 + debug 日志）。
4. 其余字段与行为不变（per-session 串行队列、落库序 = 到达序 = 推送序）。

### 3.3 GraphQL 契约（`contracts/agent-session.graphql` 增量口径）

```graphql
enum SubagentState { running requires_action idle }

type SubagentNode {
  id: ID!
  sessionId: ID!
  subagentId: String!          # ACP 子会话 id
  parentSubagentId: String     # null = 主会话直接子节点
  path: [String!]!             # 根→自身 subagentId 链（含自身）
  title: String                # patch 语义，可空
  description: String
  state: SubagentState         # 快照，可空（占位节点）
  stopReason: String
  cancelSupported: Boolean!
  toolCallId: String           # 主/父会话流锚点，可空
  startedAt: String!
  endedAt: String
  updatedAt: String!
}

# Query 增量
sessionSubagents(sessionId: ID!): [SubagentNode!]!

# AcpMessage 增量字段
#   subagentId: String        # 归属子会话 id；null = 主会话流
#   subagentPath: [String!]!  # 归属节点层级路径

# sessionMessages 增量参数
#   sessionMessages(sessionId: ID!, before: ID, limit: Int, subagentId: String): [AcpMessage!]!
```

语义口径：

- `sessionSubagents`：返回该会话全量子会话节点（按 `path` / `createdAt` 升序，含占位节点）；无子会话 → 空列表。
- `sessionMessages`：`subagentId` 缺省 = 主会话流（`subagentId: null`）；指定子会话 id = 该子会话流；未知子会话 id → 空列表（回放容忍，不报错）。`before` / `limit` 游标与 clamp（1–100）口径不变。
- 归属校验同 `sessionMessages` 现口径：先 Session 归属校验（`actorFilter`），再按 `sessionId` 查询；只读会话允许读取。
- `Session` 类型与既有查询/变更为零变更。

### 3.4 领域事件与错误码

**Redis Pub/Sub**：

| 通道 | 载荷 | 语义 |
|---|---|---|
| `session:subagent`（新增） | `{ sessionId, subagent: SubagentNodeDTO }` | 子会话节点快照 upsert（controller-api → agent-api） |
| `session:message`（增量） | 既有载荷 + `message.subagentId` / `message.subagentPath` | 主/子消息流统一通道 |

**SSE（`GET /api/session/:id/stream`）事件增量**：

| 事件 type | 载荷 | 时机 |
|---|---|---|
| `subagents`（新增） | `SubagentNodeDTO[]`（全量树快照） | 连接初态突发（`history` / `status` 之后） |
| `subagent`（新增） | `SubagentNodeDTO` | 运行期快照 upsert |
| `message`（增量） | AcpMessage 增量字段（`subagentId` / `subagentPath`） | 既有推送 |

**错误码**：

| 场景 | 错误码 / 文案 | 说明 |
|---|---|---|
| `sessionMessages.subagentId` 格式非法 | `BAD_USER_INPUT` | 仅校验格式；未知 id 返回空列表 |
| 会话归属校验失败 | `Session not found`（逐字不变） | 不泄露存在性 |
| 子会话节点上限超限 | 不报错（warn 日志 + 丢弃新节点） | 防御性上限，见 5.1 |

### 3.5 鉴权与多租户边界

- `subagentnodes` 与子会话消息**不设 `userId`/`tenantId`、不挂 tenant-scope / workspace-scope 插件**，访问控制完全依赖会话归属校验（与 `acpmessages` 同口径：先校验 Session 归属，再按 `sessionId` 查询）。
- SSE 鉴权（Bearer / `?token=`）与 workspace 解析（`resolveSessionWorkspace`）不变；`subagents` / `subagent` 事件仅随既有会话通道下发，不新增越权可见面。
- 会话删除级联在 `AcpMessage.deleteMany` / `SessionInteraction.deleteMany` 之外新增 **`SubagentNode.deleteMany({ sessionId })`**（`sessionService.delete` 与 `session-import` 两路径同步）。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

**SubagentNode（`subagentnodes`，新增集合）**：

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `sessionId` | ObjectId → Session | 必填，index | 所属会话 |
| `subagentId` | String | 必填 | ACP 子会话 id（与协议三层同一标识） |
| `parentSubagentId` | String | 可空 | null = 主会话直接子节点 |
| `path` | [String] | 默认 [] | 根→自身 `subagentId` 链（含自身） |
| `title` / `description` | String | 可空 | patch 语义（缺省不变 / null 清除） |
| `state` | String | 可空 | `running` / `requires_action` / `idle`（StateUpdate 快照） |
| `stopReason` | String | 可空 | 终态收敛时透传 |
| `cancelSupported` | Boolean | 默认 false | `capabilities.cancel` |
| `toolCallId` | String | 可空 | 锚点工具调用（见 5.4） |
| `cwd` | String | 可空 | 子会话工作目录 |
| `startedAt` | Date | 必填 | 首见 announce 时间 |
| `endedAt` / `stateChangedAt` | Date | 可空 | 终态收敛 / 最近状态变更 |
| `history` | 子文档[] | 默认 [] | `{state, at, detail}` 变更记录，滚动保留最近 50 条 |

索引：`{sessionId, subagentId}` unique、`{sessionId, path}`（multikey）、`{sessionId, createdAt}`。
无 `userId`/`tenantId`；仅靠会话归属鉴权。写方唯一 controller-api（agent-api 只读）。

**AcpMessage（`acpmessages`，增量字段）**：

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `subagentId` | String | 可空，index | 归属子会话 id；null = 主会话流 |
| `subagentPath` | [String] | 默认 [] | 归属节点层级路径（与 `SubagentNode.path` 同口径） |

索引追加：`{sessionId, subagentId, createdAt}`。upsert 键扩展 `subagentId`（`{sessionId, subagentId, messageId, direction, 'content.sessionUpdate'}`）。`type` 枚举（text/image/tool_call/tool_result/plan/error）与 `messageId` 语义不变。

### 4.2 缓存（Redis）

- **无新增缓存键**：子会话树体量有限（节点上限 500/会话）且读路径直查 Mongo（`sessionSubagents` 低频、按需）。
- 新增发布通道 `session:subagent`（见 3.4）；连接初态树快照由 SSE `subagents` 突发 + GraphQL 兜底（与 `status` / `title` 同口径），不引入快照缓存一致性问题。

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 子会话树构建与幂等 upsert

```mermaid
stateDiagram-v2
    [*] --> announced: subagent_update 首见（announce）
    [*] --> placeholder: scope 消息先于 announce（乱序兜底）
    placeholder --> announced: announce 补全
    announced --> running: state=running
    running --> requires_action: state=requires_action
    requires_action --> running: state=running
    running --> idle: state=idle（stopReason 终态收敛）
    requires_action --> idle: state=idle（cancelled 等）
    idle --> running: 后续 state=running（复活，如嵌套续跑）
```

- **announce**：`subagent_update` 携带新 `sessionId` → 创建节点（`startedAt = now`）；`path` = 父节点 `path` + 自身；父 = scope 对应节点，scope 为主会话或未知 → `parentSubagentId = null`（未知父兜底挂根 + warn）。
- **patch 合并**：缺省=不变、null=清除、具体值=替换（`$set` 仅提供字段）；`state` 变更追加 `history`（滚动保留 50 条）并刷新 `stateChangedAt`。
- **终态收敛**：`state=idle` 时写 `endedAt` 与 `stopReason`；同态重复快照幂等忽略（对齐既有 `state_update` 边沿/幂等口径）。
- **乱序兜底**：scope 消息先于 announce → 创建占位节点（`state` 空、`title` 空），announce 到达后补全；不丢消息。
- **防御性上限**：单会话子会话节点数上限 500，超限拒绝创建新节点（warn 日志），既有节点更新不受限。

### 5.2 消息归属与合并

- **归属优先级**（单归属，一经确定不迁移）：
  1. 通知级 scope 指向子会话 → 该子会话流；
  2. `session_message` 的 `recipientSessionId` 为子会话 → 该子会话流（`direction=input`，任务下发）；
  3. 否则 `senderSessionId` 为子会话 → 该子会话流（`direction=output`，结果汇报）；
  4. 均不命中 → 主会话流。
- **upsert 语义**：`session_message` / `session_message_chunk` 按稳定 `messageId` upsert（键含 `subagentId`）；子会话作用域的 `tool_call_update` / `tool_call_content_chunk` 按 `toolCallId` upsert（工具调用归属随 scope）。
- **顺序保证**：主/子流共用平台 `sessionId` 的 per-session 串行队列，落库序 = 到达序 = 推送序（backend-rules 并发口径）。

### 5.3 实时推送与刷新/回放还原

```mermaid
sequenceDiagram
    participant AG as agent-gear
    participant CA as controller-api
    participant R as Redis
    participant AA as agent-api
    participant W as agent-web
    AG->>CA: acp:message {sessionId, message, scopeSessionId}
    CA->>CA: 元事件 upsert SubagentNode / 消息落库(+subagentId)
    CA->>R: publish session:subagent / session:message
    R->>AA: 订阅转发
    AA->>W: SSE subagent / message
    Note over W: 刷新/重连
    W->>AA: GraphQL sessionSubagents + sessionMessages(subagentId)
    AA-->>W: 全量树快照 + 按子会话消息流（游标分页）
```

- **连接初态**：`subagents`（全量树快照）+ `history`（主会话流最近 25）+ `status`；子会话消息流**按需** GraphQL 分页拉取（钻取时），不随初态全量下发。
- **回放/重放幂等**：`session/resume` 与 v2 replay 重放 `subagent_update` / 子会话消息时，`(sessionId, subagentId)` unique + `messageId` upsert 收敛，不重复不丢失（与 `AcpSessionBridge.resume()` 跳过全量回放口径协同）。
- **历史导入**（`acp:load-session` 链路）维持扁平消息现状，不重建子会话树（范围外）。

### 5.4 v1 兼容与启发式降级

- **降级路由**：会话无任何 `SubagentNode` → 前端沿用 `group-messages` 启发式 `SubAgentCard`（逐字一致）；有节点且锚点命中 → 锚点卡片替换对应工具调用分组渲染；无锚点节点 → 子会话树面板列表入口。
- **锚点关联优先级**：`subagent_update._meta.toolCallId`（约定键，Agent 显式提供）→ 启发式回填（父流内最近未关联的 `kind=other` 且 `rawInput.subagent_type` 非空工具调用，title/description 匹配优先）→ 无锚点（null）。
- **v1 路径零破坏**：v1 适配器保留 `params.sessionId` 作用域并透传三类变体；声明 `subagents: {}` 后，不支持的 Agent 忽略声明、行为不变；支持的 v1 Agent 走同一内部事件管线。工具调用事件在两种情况下都持续透传，启发式展示永不破坏。

### 5.5 嵌套树导航与状态联动

- **导航**：钻取面板提供层级路径面包屑 + 树形层级列表（按 `path` 排序）；子会话流内嵌套锚点卡片与主对话流同构渲染，逐层钻取/返回。
- **状态联动**：任一后代非终态 → 祖先链呈现「执行中」脉络；节点状态经 `subagent` 事件驱动前端按 `path` 祖先链派生刷新，无需服务端冗余聚合。
- **只读约束（restricted session）**：平台不对子会话发起 `session/resume|close|delete|list`（协议对子会话 id 返回 `-32602`，平台不触达）；`cancelSupported` 仅建模不暴露 UI。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 子会话事件通道 | 独立 `acp:subagent` 事件 | 复用 `acp:message` + `scopeSessionId` | **B** | 复用 per-session 串行队列保序（announce 先于其消息），免双通道乱序 |
| D2 | 子会话元数据存储 | 内嵌 Session 子文档 | 独立 `subagentnodes` 集合 | **B** | 高频 patch、独立索引、树/后代查询与级联删除更清晰 |
| D3 | 子会话标识 | 平台自生成 id + 映射表 | 直接采用 ACP 子会话 id | **B** | 协议 id 在节点/消息/事件三层一致，免映射与漂移 |
| D4 | `session_message` 归属 | 双侧各写一条 | 单归属（子会话一侧） | **B** | 幂等键稳定、无重复展示；双侧展示留待后续按需演进 |
| D5 | `subagent_update` 持久化 | 落消息流（type=text） | 元事件 + 节点快照 | **B** | 不污染主对话流（对齐 `session_info_update` 模式与领域口径） |
| D6 | v1 能力声明 | 保守不声明 | 声明 `subagents: {}` | **B** | 解锁 v1 原生路径；不支持 Agent 忽略声明零变化；工具调用透传保底 |
| D7 | 锚点关联 | 仅启发式 | `_meta.toolCallId` 优先 + 启发式回填 | **B** | 协议显式关联可靠，启发式兜底覆盖存量 Agent |
| D8 | 乱序消息（先于 announce） | 丢弃 | 占位节点兜底 | **B** | 不丢数据；announce 补全后一致 |
| D9 | 子会话消息初态加载 | `history` 全量下发 | 按需分页拉取 | **B** | 子会话消息量不可控，避免连接初态载荷膨胀 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `@agentclientprotocol/sdk` `2.12.0` | `SubagentUpdate` / `SessionMessage` / `SessionMessageChunk` / v1 `ClientCapabilities.subagents` 类型与 guard（`SessionUpdate.isSubagentUpdate` 等） |
| 依赖 | Phase 1 双栈适配层（#644） | `AcpProtocolAdapter` / `negotiateProtocol` / `state_update` 幂等口径为前置底座 |
| 依赖 | fake v2 agent fixture 扩展 | `src/acp/__fixtures__/fake-v2-agent.mjs` 需补 `subagent_update` / `session_message*` 字节流模式（下游实施） |
| 约束 | v1 零回归 | 8 款 ACP Server 既有行为逐字不变；启发式卡片保底 |
| 约束 | 日志规范 | 新增可选上下文字段 `subagentId` **先更新 `contracts/observability.md` §2 字段字典**再写实现（契约先行）；高频 chunk 仅 `debug` |
| 约束 | UI/UX 规范 | Tailwind 语义 token、≥12px 字号、简体中文文案（`ui-ux-standards.md`） |
| 约束 | 不可信输入 | `title`/`description`/`cwd` 长度截断；`_meta` 仅约定键可读、不整体透出 |

## 7. 非功能需求

### 7.1 性能

- 子会话节点上限 500/会话（防御性）；`SubagentNode.history` 滚动上限 50 条。
- 子会话消息流按需分页（`before`/`limit` clamp 1–100 不变）；SSE `subagent` 为增量快照 upsert，不做全量重推。
- 消息聚合与推送沿用 per-session 串行队列与批次 span 口径（F11），子会话事件不额外逐条开 span。

### 7.2 安全

- 无新增越权面：子会话数据与消息同会话归属鉴权口径，无租户/工作区字段、无独立入口。
- `session_message` 的 sender/recipient id 仅作归属判定与展示，不作为跨会话访问凭证。
- 工具调用输入/输出、`_meta` 展示沿用现有脱敏（`REDACT_PATHS`）与截断口径；`cwd` 仅展示，不开放文件访问。

### 7.3 可观测性

- 组件日志：`logger.child({ component: 'acp-subagent' })`（announce/终态/上限/乱序兜底 → `info`/`warn`；chunk 级 → `debug`），错误对象进 `err` 字段，禁止 `console`。
- 上下文字段：`subagentId` 作为可选日志字段纳入 `contracts/observability.md` §2 字段字典（与 `sessionId` 同组），随 `runWithLogContext` 传播。
- 通道观测：`session:subagent` 发布按批次 span + `messaging.batch.message_count` 属性（沿用 `session:message` 口径）。

## 8. 项目结构（模块落位）

```text
packages/agent-controller/src/
├── acp/
│   ├── adapters/            # v1/v2 适配器：subagent_update / session_message* 解析、scope 保留
│   ├── bridge.ts            # 归一化事件 + acp:message(+scopeSessionId) 上报
│   └── capabilities.ts      # 能力矩阵 21 → 22（subagents.native）+ v1 subagents 客户端能力声明
servers/controller-api/src/
├── models/                  # subagent-node（新增）/ acp-message（+subagentId/subagentPath）
└── services/                # acp-session-manager：树快照聚合、消息归属、session:subagent 发布
servers/agent-api/src/
├── models/                  # subagent-node（共享集合镜像）/ acp-message（增量字段）
├── graphql/schemas|resolvers/ # session：SubagentNode / sessionSubagents / sessionMessages(subagentId)
└── services/                # session-sse：subagents 初态突发 + subagent 增量；session 级联删除
apps/agent-web/src/
└── components/session/      # 子会话树视图：锚点卡片 / 钻取流 / 树导航 / 状态联动 / 启发式降级
contracts/                   # agent-session-websocket.md / agent-session.graphql /
                             # observability.md（下游按 §3 更新）
docs/knowledges/domain/      # 领域模型同步（本节点已改）
```

> 文件级改动清单与任务拆解由下游「实现方案」节点负责，此处仅模块落位。

## 9. 测试策略（设计维度）

采用 TDD 红-绿-重构（common-rules）；**详细测试矩阵与用例清单由下游「实现方案」（QA 角色）负责**，本节点冻结覆盖维度：

| 维度 | 覆盖要点 |
|---|---|
| 协议解析 | `subagent_update` patch 语义（缺省/null/替换）、announce 前置约束、`session_message*` upsert、通知级 scope 保留（v1/v2 等价） |
| 树构建 | 幂等 upsert、占位兜底、嵌套 `path` 计算、终态收敛与复活、500 上限 |
| 消息归属 | scope/recipient/sender 优先级、归属不迁移、`messageId` upsert 去重、回放/重放不重复 |
| 查询与推送 | `sessionSubagents` / `sessionMessages(subagentId)` 归属校验与游标、SSE `subagents` 初态 / `subagent` 增量、级联删除 |
| 前端 | 锚点卡片三态（原生锚点 / 原生无锚点 / 启发式降级）、嵌套导航与状态联动、刷新/重连还原 |
| 能力上报 | `subagents.native` 双栈归一化（22 项）、v1 客户端能力声明、能力面板呈现 |
| 零回归 | ACP v1 会话与启发式 `SubAgentCard` 行为逐字一致；Phase 2 其余变体维持静默容忍 |

方法组合沿用「真实握手 + fake v2 agent 协议字节流 + 全链路 stub」三层覆盖（Test Pitfalls），fake v2 agent 扩展 `subagent_update` / `session_message*` 字节流（含嵌套子会话与乱序模式）。

## 10. 验收标准

- [ ] 在支持原生子会话的 ACP v2 Agent（含 fake v2 agent）触发嵌套 Subagent 时，`subagent_update` 与 `session_message*` 经 `agent-controller` → `controller-api` → `agent-api` → `agent-web` 实时流式呈现，树结构与状态正确。
- [ ] 页面刷新或会话重连后，从持久化数据完整还原子会话树结构、各节点最终状态及内部消息记录（无重复、无丢失）。
- [ ] 现有 ACP v1 会话与启发式 `SubAgentCard` 行为零回归；无原生数据时自动降级。
- [ ] 协议解析、嵌套子会话持久化与查询、SSE 推送、前端子会话树渲染/交互具备 TDD 单元与集成测试（矩阵由下游细化）。
- [ ] `contracts/` 与 `docs/knowledges/domain/` 同步更新（契约文件由下游按 §3 冻结口径落地，领域模型已在本节点同步）。
- [ ] 技术方案评审通过。

## 11. 相关文档

- 关联 PRD：`docs/product/draft/20261206-native-subagent-tree.md`
- 关联 Issue：[#681](https://github.com/Deliay/z-agent-gear/issues/681)（上游调研 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、前置 [#644](https://github.com/Deliay/z-agent-gear/issues/644)）
- 关联 Contract（下游更新输入口径）：`contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/observability.md`
- 开发规范：`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/proposals/20261201-feat-acp-dual-stack/`（双栈 Phase 1）、`20261021-feat-acp-protocol-enhancement.md`（能力快照/门控）
