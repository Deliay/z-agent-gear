---
description: ACP 能力演进 Phase 2 提案——Agent 自托管只读终端流：terminal_update / terminal_output_chunk 归一化上报与背压合并、SessionTerminal 索引聚合与 acpmessages 输出留档截断保护、terminal/cancel 取消链路与回执、SSE 终端事件与前端 xterm 增量流式渲染的技术设计（不含实施步骤）
type: Permanent
---

# ACP 能力演进 Phase 2：Agent 自托管只读终端流 - 技术提案

**功能名称**: Agent 自托管只读终端流（实时终端视图与交互式中止）
**关联 PRD**: `docs/product/draft/20261206-acp-terminal-stream.md`
**关联 Issue**: Deliay/z-agent-gear#682
**技术提案版本**: v1.1
**创建日期**: 2026-12-06
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261206-acp-terminal-stream`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（新增 SessionTerminal 聚合、只读终端流状态口径、领域事件、Phase 2 预对齐表落地与 Subagent 存储口径修正）+ `01-聚合与实体.md`（SessionTerminal 字段级明细、AcpMessage 终端输出留档行增量）、`30-控制器/00-上下文概览.md`（能力快照 21→22 项 `terminal.stream`、v2 适配器终端封装）、`01-通用语言-术语表.md`（只读终端流术语、Subagent 存储口径）、`02-上下文地图.md`（`session:terminal` 集成事件与取消链路）；`00-领域模型库-索引.md` 无文档增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能）。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

> **返工修订（v1.1，落实 2026-12-06 方案审核意见）**：审核意见确立平台存储不变式「**nodes 类派生实体只做索引/状态，全量会话历史依然保留在 `acpmessages` 中，侧流标识使用特殊前缀**」（该口径同样适用于 Subagent 子会话树：`subagentnodes` 只做主会话→子会话索引，子会话消息全量留 `acpmessages`，子会话 id 特殊前缀）。据此修订本方案存储口径：`sessionterminals`（**SessionTerminal**）收敛为**终端索引 + 状态摘要**，不再自存输出快照；**终端输出的全量历史留档写入 `acpmessages`**（`messageId` 特殊前缀 `terminal:{terminalId}`，尾部截断保护），主消息流按前缀过滤不渲染、终端视图经派生读模型消费——「全量历史在 acpmessages」与「不污染主对话流」同时成立。实时流通道（`acp:terminal:*` / `session:terminal` / SSE `terminal:*`）与前端增量渲染设计不变。

## 1. 概述

### 1.1 背景

Issue [#682](https://github.com/Deliay/z-agent-gear/issues/682)（Phase 2，总调研 #623，前置 #644 双栈适配层已合并）要求落地 ACP v2 **Agent 自托管只读终端流**：Agent 通过 `terminal_update`（终端创建/命令元信息/运行状态/退出码的 upsert）与 `terminal_output_chunk`（增量 ANSI 输出字节流）向客户端推送实时终端视图，客户端唯一可执行的终端控制是 `terminal/cancel`（中止指定终端进程，按终端由 Agent 以 `capabilities.cancel` 选择性开放）。

现状四层缺口（详见 Issue 现状梳理）：

| 层级 | 现状 |
|---|---|
| `packages/agent-controller` | `terminal_update` / `terminal_output_chunk` 在 v2 适配器 `IGNORED_PHASE2_UPDATES` 中被静默丢弃；无 `terminal/cancel` 下行通道 |
| `servers/controller-api` | 无终端流状态管理、增量缓冲与取消路由；工具调用输出只做透传/追加落库 |
| `servers/agent-api` | GraphQL 与 SSE 无终端实体查询/取消 Mutation/终端事件 |
| `apps/agent-web` | `terminal-buffer.ts` + `TerminalOutput.tsx` 仅支持**全量重放式**静态渲染（每次全量重解析字符串），无增量流式写入与取消交互 |

### 1.2 目标

1. **协议归一化上报**：在 ACP v2 适配层解析 `terminal_update` / `terminal_output_chunk`，按平台 canonical 形态归一化上报 `controller-api`，对高频 chunk 做背压/合并（不阻塞事件循环、不阻塞同会话消息流）。
2. **终端实体与输出留档**：定义 `SessionTerminal` 聚合（terminalId、关联 toolCallId、命令/工作目录、状态、退出码、取消态）作为**终端索引与状态摘要**；终端输出的**全量历史留档写入 `acpmessages`**（特殊前缀标识、尾部截断保护），符合「全量会话历史保留在 acpmessages、派生实体只做索引」的平台存储不变式，防止大日志撑爆数据库。
3. **取消链路闭环**：`cancelSessionTerminal` GraphQL Mutation（含租户与会话权限校验）→ Redis 命令 → `acp:terminal:cancel` → ACP `terminal/cancel`，执行回执逐级回传给用户，终态由 `terminal_update.exitStatus` 幂等收敛。
4. **前端实时终端流**：扩展终端缓冲支持 `@xterm/headless` 增量追加写入、自动滚动（手动上滚暂停跟随）、ANSI/退格覆盖实时渲染；终端卡片展示状态与「停止」按钮；刷新/历史回看快照还原；ACP v1 工具调用终端渲染零回归。
5. **冻结对外契约口径**（WS 事件 / Redis 事件 / GraphQL / SSE / 错误码 / 鉴权边界），作为下游契约更新与实现的唯一输入。

### 1.3 范围

**在范围内**：
- ACP v2 `terminal_update` / `terminal_output_chunk` / `terminal/cancel` 与工具调用内容 `{type:'terminal'}` 引用的 canonical 映射契约。
- `packages/agent-controller`：v2 适配器终端事件解析、chunk 合并/背压/序号分配、`terminal/cancel` 请求与回执、能力快照 +1 项。
- `servers/controller-api`：终端事件处理、`SessionTerminal` 索引/状态 upsert 与终端输出历史留档（写 `acpmessages`、尾部截断）、`session:terminal` Redis 推送、`acp:terminal:cancel` 路由与回传。
- `servers/agent-api`：`sessionTerminals` 查询、`cancelSessionTerminal` Mutation（权限校验 + 回执等待）、SSE `terminal:update` / `terminal:output` 事件。
- `apps/agent-web`：终端缓冲增量流式化、终端卡片（状态/退出信息/停止按钮/滚动跟随）、历史与刷新快照渲染、无回归兼容。
- 领域模型同步与契约设计（`contracts/` 文件实际更新由下游实施）。

**不在范围内（本期不做）**：
- **终端交互式输入**（键盘/resize 写回、伪终端交互）——只读边界，平台不托管终端进程。
- v1 客户端宿主 `terminal/*` 执行表面（`terminal/create` 等）——ACP v2 已移除且与云端架构决策一致，平台不声明 `terminal` client capability。
- 终端会话录制/回放导出、输出全文检索、跨会话终端面板。
- 「停止生成」（`session/cancel`）与关闭会话语义变更——本能力只中止单个终端进程。
- Subagent 树、多 Plan、Compaction 等其余 Phase 2 变体。
- 任务拆解、测试矩阵、上线单、文件级改动清单（下游「实现方案」）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart LR
    subgraph AG["agent-gear（packages/agent-controller）"]
        V2[AcpV2Adapter<br/>terminal_update / terminal_output_chunk 解析<br/>terminal/cancel 请求封装]
        BUF[终端输出合并缓冲<br/>50ms / 16KiB / 有界 512KiB<br/>per-terminal 单调 seq]
        SK[socketio-client<br/>acp:terminal:* 事件]
        V2 --> BUF --> SK
    end
    subgraph CA["servers/controller-api"]
        SM[ACPSessionManager<br/>终端事件处理 / 取消路由]
        SP[AcpPersistenceService<br/>SessionTerminal 索引/状态 upsert<br/>输出留档 acpmessages（截断 256KiB）]
        SC[SessionCommandService<br/>session:command acp:terminal:cancel]
        SM --> SP
        SC --> SM
    end
    subgraph AA["servers/agent-api"]
        GQL[GraphQL<br/>sessionTerminals / cancelSessionTerminal]
        SSE[SessionSSEService<br/>terminal:update / terminal:output]
    end
    subgraph WEB["apps/agent-web"]
        TB[terminal-buffer<br/>xterm/headless 增量写入<br/>滚动跟随 / 降级渲染]
        TC[终端卡片<br/>状态徽标 / 停止按钮]
        TB --- TC
    end
    AGENT["Agent（ACP v2）<br/>自托管终端进程"]
    AGENT -->|"session/update: terminal_update / terminal_output_chunk"| V2
    SK -->|"acp:terminal:update / acp:terminal:output"| SM
    SP -->|"Redis session:terminal（update/output/cancel-result）"| AA
    SC -->|"Socket.IO acp:terminal:cancel + requestId"| SK
    SK -->|"acp:terminal:cancel:result"| SM
    SM -->|"Redis 结果键 session:terminal:cancel:result:*"| AA
    GQL -->|"session:command acp:terminal:cancel"| SC
    SSE -->|"SSE terminal:*"| TB
    GQL -->|"sessionTerminals 快照（刷新/历史）"| TB
    TC -->|"cancelSessionTerminal"| GQL
```

### 2.2 技术栈

| 层 | 技术 |
|---|---|
| 协议 | `@agentclientprotocol/sdk` `2.12.0`（`experimental/v2`：`TerminalUpdate` / `TerminalOutputChunk` / `terminal/cancel`） |
| 控制器 | Node.js 24 + TypeScript strict、Socket.IO（`acp:terminal:*`） |
| 服务端 | Express v5 + GraphQL-Yoga + Mongoose（`sessionterminals`）+ Redis Pub/Sub（`session:terminal`） |
| 前端 | React 19 + Apollo Client v4（codegen 契约一致）+ `@xterm/headless`（增量字节写入）+ Vitest（unit/browser） |
| 观测 | pino 结构化日志 + OTel（批次 span，不逐 chunk 开 span） |

### 2.3 模块划分

| 模块 | 职责 |
|---|---|
| `packages/agent-controller` · ACP 适配层（`acp/adapters/v2-adapter.ts`） | 解析 `terminal_update` / `terminal_output_chunk` 为 canonical 形态；封装 `terminal/cancel` 请求并映射 `-32602`；从 `IGNORED_PHASE2_UPDATES` 移出该二变体 |
| `packages/agent-controller` · 能力快照（`acp/capabilities.ts`） | `FEATURE_IDS` 新增 `terminal.stream`（21→22 项）；单终端 `capabilities.cancel` 不进快照（运行期状态） |
| `packages/agent-controller` · 会话桥（`acp/bridge.ts`） | 终端输出合并缓冲（时间窗/字节窗双阈值）、有界丢弃、per-terminal 单调 `seq` 分配、`acp:terminal:cancel` 处理与回执 |
| `packages/agent-controller` · WS 客户端（`socketio-client.ts`） | `acp:terminal:update` / `acp:terminal:output` 上行、`acp:terminal:cancel` 下行与 `*:result` 回执 |
| `servers/controller-api` · `ACPSessionManager` | 终端事件入口（patch upsert 语义裁决）、`acp:terminal:cancel` 路由（sessionId ↔ controllerSocket 归属校验）与回传 |
| `servers/controller-api` · `AcpPersistenceService` | `SessionTerminal` 索引/状态 upsert + 终端输出历史留档（`acpmessages` upsert 行、尾部截断、刷写粒度控制）、`session:terminal` 发布 |
| `servers/controller-api` · `SessionCommandService` | `session:command` 新增 `acp:terminal:cancel` 分支（白名单字段 + 回执结果键） |
| `servers/agent-api` · GraphQL session 模块 | `sessionTerminals` 查询与 `cancelSessionTerminal` Mutation（归属 + 写权限校验、回执等待器） |
| `servers/agent-api` · `SessionSSEService` | `terminal:update` / `terminal:output` 事件分发（沿用每连接 Redis 订阅 + 过滤） |
| `apps/agent-web` · `terminal-buffer` | 新增增量流式缓冲（`appendBytes` / `replaceSnapshot` / 滚动锁 / 节流渲染 / 降级）；既有 `renderTerminalOutput` 保持不动 |
| `apps/agent-web` · 会话组件 | 终端卡片（状态徽标/退出信息/停止按钮/截断提示）与工具调用卡片内嵌、SSE 事件消费与终端状态归并 |

## 3. API 契约设计

### 3.1 ACP 终端协议载荷契约（canonical 映射）

**事实源 = ACP v2 schema**（`terminal_update` / `terminal_output_chunk` / `terminal/cancel`），平台 canonical 形态如下（下游更新 `contracts/agent-session-websocket.md` 时以此为准）。

#### 3.1.1 `terminal_update`（Agent → Client，`session/update` 变体，按 `terminalId` upsert）

```json
{
  "sessionUpdate": "terminal_update",
  "terminalId": "term_001",
  "command": "cargo test",
  "cwd": "/workspace/project",
  "size": { "cols": 120, "rows": 40 },
  "output": { "data": "<base64 全量替换快照>" },
  "exitStatus": { "exitCode": 0, "signal": null },
  "capabilities": { "cancel": {} }
}
```

| 字段 | 类型 | 必填 | 语义 |
|---|---|---|---|
| `terminalId` | string | 是 | 会话内终端唯一标识；首见即创建 |
| `command` | string \| null | 否 | 人类可读命令（描述性，不请求客户端执行） |
| `cwd` | string \| null | 否 | 绝对工作目录 |
| `size` | `{cols, rows}` \| null | 否 | 终端尺寸 |
| `output` | `{data: base64}` \| null | 否 | **权威全量替换快照**（不是追加） |
| `exitStatus` | `{exitCode?, signal?}` \| null | 否 | 具体值 = 已退出；`null` 清除既有退出态 |
| `capabilities` | `{cancel?: {}}` \| null | 否 | 每终端可取消能力（patch 语义同上；Agent 应在退出后停止宣告） |
| `_meta` | object \| null | 否 | 终端级元数据（按顶层键 patch） |

**Patch 语义（全链路必须保留）**：省略字段 = 保持不变；`null` = 清除；具体值 = 替换。首见 `terminalId` 时省略字段取 unknown/empty。`exitStatus` 独立于关联工具调用的状态（二者各自更新）。

#### 3.1.2 `terminal_output_chunk`（Agent → Client）

```json
{ "sessionUpdate": "terminal_output_chunk", "terminalId": "term_001", "data": "<base64 字节块>" }
```

- `terminalId` + `data` 必填；`data` 为**独立 RFC 4648 base64 编码的字节块**，消费方必须逐块解码并按到达顺序追加，**禁止**拼接 base64 字符串整体解码。
- 块边界无文本/终端语义，可能切断 UTF-8 码点与 ANSI 转义序列——终端模拟器与解码方必须在块间保留 parser 状态。
- 协议本身无序号/偏移（spec 明示），纠错与重放由 `output` 全量替换快照承担。

#### 3.1.3 工具调用内容 `{type:'terminal'}` 引用

```json
{ "type": "terminal", "terminalId": "term_001" }
```

工具调用内容中的**只读显示引用**（不含可变状态）；状态与输出由 `terminal_update` / `terminal_output_chunk` 单独投递。平台据此回填 `SessionTerminal.toolCallId`（后到先补）。

#### 3.1.4 `terminal/cancel`（Client → Agent，request）

| 项 | 口径 |
|---|---|
| params | `{ sessionId, terminalId }` |
| 前置约束 | 客户端仅在终端当前宣告 `capabilities.cancel` 时才可发送 |
| 成功响应 | Agent **接受**取消（不等于进程已停止） |
| 失败响应 | `-32602`：终端未知 / 已退出 / 不可取消 |
| 终态确认 | 后续 `terminal_update` 携带 `exitStatus`（如 `{signal: "SIGTERM"}`） |
| 边界 | 取消**不释放**终端、**不改变**关联工具调用状态 |

#### 3.1.5 wire → canonical 归一化映射

| ACP wire | 平台 canonical | 说明 |
|---|---|---|
| `terminal_update`（patch 三分支） | `SessionTerminalPatch` | 省略/null/值语义原样保留到持久层 |
| `capabilities.cancel` 有无 | `cancelable: boolean` | 运行期 patch 状态，驱动停止按钮可用性 |
| `output.data` | 终端输出留档（`acpmessages` upsert 行，base64 全量替换） | 触发留档重建 |
| `terminal_output_chunk.data` | `SessionTerminalOutputBatch.chunks[]`（base64 块数组） | 合并批次投递（实时流 + 留档追加） |
| `exitStatus` 有无 | `status: running \| exited` + `exitCode` / `signal` | 唯一事实源 |
| `tool_call_update` 内容 `{type:'terminal'}` | `toolCallId` 关联 | 后到先补，可空 |

### 3.2 会话 WebSocket 事件契约（`contracts/agent-session-websocket.md` 增量口径）

命名沿用 `acp:<动作>[:<回执>]`。终端事件**不走 `acp:message`**（决策 D-1）。

#### 3.2.1 `acp:terminal:update`（Controller → Server）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | 是 | Session ID |
| `terminal` | `SessionTerminalPatch` | 是 | 终端状态 upsert（patch 语义见 §3.1.5） |

**`SessionTerminalPatch`**：`terminalId`（必填）+ `command` / `cwd` / `size` / `exitStatus` / `capabilities`→`cancelable` / `output`（全量替换快照 `{data, truncated?}`）/ `toolCallId`（平台侧关联补充）——全部遵循省略/null/值三态。

**服务端行为**：patch upsert `SessionTerminal`（索引/状态；`output` 补丁按 §4.2 留档进 `acpmessages`）→ 发布 `session:terminal`（`type:'update'`，携带归一化后状态快照）→ agent-api SSE `terminal:update`。低频事件，允许逐条处理。

#### 3.2.2 `acp:terminal:output`（Controller → Server）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | 是 | Session ID |
| `terminalId` | string | 是 | 终端 ID |
| `seq` | number | 是 | per-terminal 单调递增批次序号（agent-gear 分配，缺口检测用） |
| `chunks` | string[] | 是 | 独立 base64 字节块数组（按序追加；每批合并上限 64KiB 原始字节） |
| `droppedBytes` | number | 否 | 缓冲有界丢弃的原始字节数（>0 时消费方提示输出可能缺失） |

**服务端行为**：追加输出留档缓冲（按 §5.2 粒度 upsert 写入 `acpmessages`）→ 发布 `session:terminal`（`type:'output'`）→ agent-api SSE `terminal:output`。高频事件，不逐条开 span。

#### 3.2.3 `acp:terminal:cancel`（Server → Controller）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | string | 是 | Session ID |
| `terminalId` | string | 是 | 目标终端 |
| `requestId` | string | 是 | 回执关联 ID（`terminalcancel_*` 前缀） |

**客户端行为**：校验本地终端存在且 `cancelable` → 调用 ACP `terminal/cancel` → 回复 `acp:terminal:cancel:result`。协议 `-32602`（未知/已退出/不可取消）映射为失败回执错误码（§3.6）。

#### 3.2.4 `acp:terminal:cancel:result`（Controller → Server）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `requestId` | string | 是 | 对应请求 |
| `sessionId` / `terminalId` | string | 是 | 定位 |
| `success` | boolean | 是 | Agent 是否接受取消 |
| `error` | `{code, message}` | 否 | 失败时错误码与脱敏摘要（≤200） |

**服务端行为**：`SessionTerminal.cancelState` 置 `accepted` / `failed`（CAS 自 `pending`）→ 发布 `session:terminal`（`type:'update'` + `type:'cancel-result'`）→ 写结果键 `session:terminal:cancel:result:{requestId}`（Redis，EX 30）。

### 3.3 Redis 事件契约（controller-api ↔ agent-api）

沿用 `middleware/publish.ts`（注入 `_meta.traceparent`）：

| 通道 | 方向 | 载荷 |
|---|---|---|
| `session:command`（新增 type） | agent-api → controller-api | `{type:'acp:terminal:cancel', sessionId, terminalId, requestId}`（白名单字段；同 `acp:cancel` 既有分支模式） |
| `session:terminal`（新增通道） | controller-api → agent-api | `{sessionId, type:'update'\|'output'\|'cancel-result', ...}`：`update` 携带归一化全量快照；`output` 携带 `{terminalId, seq, chunks, droppedBytes?}`；`cancel-result` 携带 `{terminalId, requestId, success, errorCode?, message?}` |
| `session:terminal:cancel:result:{requestId}`（结果键） | controller-api → agent-api | 结果 JSON（EX 30），供 Mutation 等待器读取（沿用 `harness:login:*:{requestId}` 结果键先例） |

高频通道不逐条开 span（`session:terminal` 的 `output` 与 `session:message` 同口径）。

### 3.4 GraphQL 契约（`contracts/agent-session.graphql` 增量口径）

```graphql
enum SessionTerminalStatus {
  RUNNING
  EXITED
}

enum SessionTerminalCancelState {
  NONE
  PENDING
  ACCEPTED
  FAILED
}

enum SessionTerminalCancelErrorCode {
  TERMINAL_NOT_FOUND
  TERMINAL_ALREADY_EXITED
  TERMINAL_NOT_CANCELLABLE
  TERMINAL_CANCEL_REJECTED
  CANCEL_TIMEOUT
  CONTROLLER_UNAVAILABLE
}

# 只读终端（Agent 自托管；output / outputTruncated 为派生字段——自 acpmessages 终端输出
# 留档行读取的 base64 快照，保真承载可能被切断的 UTF-8/ANSI；sessionterminals 不存输出内容）
type SessionTerminal {
  id: ID!
  sessionId: ID!
  terminalId: String!
  toolCallId: String
  command: String
  cwd: String
  cols: Int
  rows: Int
  status: SessionTerminalStatus!
  exitCode: Int
  signal: String
  cancelState: SessionTerminalCancelState!
  cancelable: Boolean!
  output: String!
  outputTruncated: Boolean!
  outputBytes: Int!
  seq: Int!
  createdAt: String!
  updatedAt: String!
}

type CancelSessionTerminalPayload {
  success: Boolean!
  errorCode: SessionTerminalCancelErrorCode
  message: String
  terminal: SessionTerminal
}

type Query {
  # 增量并入既有 Query 块：会话只读终端快照（按 createdAt 升序）；归属校验同 sessionMessages（只读留档会话允许）
  sessionTerminals(sessionId: ID!): [SessionTerminal!]!
}

type Mutation {
  # 增量并入既有 Mutation 块：中止指定终端进程（触发 ACP terminal/cancel）；写路径权限校验同 cancelGeneration
  cancelSessionTerminal(sessionId: ID!, terminalId: String!): CancelSessionTerminalPayload!
}
```

**口径**：
- `output` / `outputTruncated` 为**派生字段**（自 `acpmessages` 终端输出留档行读取，尾部截断 ≤256KiB 原始字节）；`sessionterminals` 本身**不存输出内容**（索引 + 状态摘要）。`outputBytes` 为累计原始字节；`seq` 为已留档输出序号水位（SSE 续流衔接用）。
- **主消息流过滤**：终端输出留档行以 `messageId` 特殊前缀 `terminal:{terminalId}` 标识，`sessionMessages` 主流查询**按前缀过滤排除**（不污染对话流渲染）；终端视图经 `SessionTerminal.output` 派生读取，全量历史仍可在 `acpmessages` 检索。
- 「已取消」是 UI 派生态（`cancelState: ACCEPTED` 且 `status: EXITED`），不入库第三状态（决策 D-8）。
- `AcpMessageType` **不扩展**枚举：终端输出留档行复用既有 `tool_result` 类型（归属键 `metadata.terminalId`，与 Subagent 归属字段同思路）；终端留档行不进主消息流渲染（沿用 `session_info_update` 元信息不落消息流的过滤思路）。

### 3.5 SSE 事件契约（`contracts/agent-session-websocket.md` §4 增量口径）

沿用「JSON data 内 `type` 字段」形态，新增两类（`useSessionStream` 消费）：

| type | data | 说明 |
|---|---|---|
| `terminal:update` | `{sessionId, terminal: SessionTerminal 归一化全量快照}` | 终端状态 upsert（含 `cancelState` / `cancelable` 变化），首连不推（历史走 `sessionTerminals` 查询） |
| `terminal:output` | `{sessionId, terminalId, seq, chunks: string[], droppedBytes?}` | base64 字节块批次（agent-api 侧 100ms 合并窗口后下发） |

断线重连/刷新：以 `sessionTerminals` 快照为基线，SSE 续流按 `seq` 水位衔接；缺口（`seq` 跳变或 `droppedBytes > 0`）时以最近一次快照重建并提示输出可能缺失。

### 3.6 错误码

| 场景 | 错误码 | 来源/映射 |
|---|---|---|
| 终端不存在（含跨会话伪造 terminalId） | `TERMINAL_NOT_FOUND` | agent-api 持久层 / ACP `-32602` |
| 终端已退出 | `TERMINAL_ALREADY_EXITED` | agent-api 预检 + ACP `-32602` |
| 终端未宣告可取消 | `TERMINAL_NOT_CANCELLABLE` | agent-api 预检（`cancelable=false`）+ ACP `-32602` |
| Agent 拒绝取消（其他 `-32602`/异常） | `TERMINAL_CANCEL_REJECTED` | `acp:terminal:cancel:result.error.code` |
| 回执超时（10s 无结果） | `CANCEL_TIMEOUT` | agent-api 等待器超时（状态仍由后续 `terminal_update` 幂等收敛） |
| 控制器离线/会话不可写 | `CONTROLLER_UNAVAILABLE` / 既有 `session is ended` 文案 | 复用 `assertControllerWritable` 口径 |

GraphQL 错误面：权限/归属/只读拒绝沿用既有逐字文案（`session is ended` 等）；业务失败一律走 `CancelSessionTerminalPayload`（`success:false` + `errorCode`），不抛 GraphQL error（保证前端可恢复渲染）。

### 3.7 鉴权与多租户边界

| 路径 | 校验 |
|---|---|
| `sessionTerminals`（读） | `sessionService.findById(sessionId, userId)` 归属校验（含 workspaceId ∈ [当前, 租户全局] 口径）；只读留档会话**允许**（同 `sessionMessages`）；`sessionterminals` 无 userId/tenantId，完全继承会话归属（同 `acpmessages`） |
| `cancelSessionTerminal`（写） | 归属校验 + `sessionService.assertControllerWritable()`（只读六场景统一拒绝，`WORKGROUP_MEMBER_FAILED` 例外口径不变）；仅会话归属用户可操作，租户/工作区隔离与会话一致 |
| `acp:terminal:update/output`（WS 上行） | controller-api 校验 `sessionId` 归属当前 Controller socket（同 `mcp:request` 先例，不属于则拒绝并计数） |
| `acp:terminal:cancel`（WS 下行） | 仅定向 emit 到该会话所属 `controllerSocket`；`terminalId` 不跨会话生效 |
| 数据出口 | 终端输出/命令文本**不进任何日志**（脱敏红线）；`message`/`error` 摘要截断 ≤200 |

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### sessionterminals（SessionTerminal）— 新增聚合（索引 + 状态摘要）

> 存储不变式（方案审核意见）：**nodes 类派生实体只做索引/状态，全量会话历史保留在 `acpmessages`**。故 `sessionterminals` **不存输出内容**，仅维护终端关系与状态；输出历史见下节 `acpmessages` 终端输出留档行。

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| sessionId | ObjectId → Session | 必填，index | 所属会话 |
| terminalId | String | 必填 | 会话内唯一（复合唯一索引） |
| toolCallId | String | 可空 | 关联工具调用（`{type:'terminal'}` 引用回填，后到先补） |
| command | String | 可空，≤2000 | 命令文本（描述性） |
| cwd | String | 可空，≤2048 | 工作目录 |
| size | 子文档 `{cols, rows}` | 可空 | 终端尺寸（嵌套子文档需字段 resolver 归一化空对象为 null，见 backend-rules 陷阱） |
| status | String | 默认 running | running / exited（以 `exitStatus` 有无为唯一事实源） |
| exitCode | Number | 可空 | 退出码 |
| signal | String | 可空，≤64 | 终止信号（平台信号名，如 SIGTERM） |
| cancelState | String | 默认 none | none / pending / accepted / failed（取消链路正交状态） |
| cancelable | Boolean | 默认 false | `capabilities.cancel` 运行期 patch 状态 |
| outputBytes | Number | 默认 0 | 累计原始输出字节（不受留档截断影响） |
| seq | Number | 默认 0 | 已留档输出批次序号水位 |
| createdAt / updatedAt | Date | 自动 | 时间戳 |

- **索引**：`{sessionId, createdAt}`；`{sessionId, terminalId}` unique。
- **插件/归属**：无 userId/tenantId，不挂租户插件，访问控制完全依赖会话归属校验（与 `acpmessages` 同口径）；**唯一写方 controller-api**（`AcpPersistenceService`），agent-api 只读。
- **写入语义**：patch 三分支 upsert（省略不变 / null 清除 / 值替换），与协议语义逐字对应；输出内容不在此存储（见下节）。

#### acpmessages（AcpMessage）— 终端输出留档行（增量口径，全量历史所在）

| 维度 | 口径 |
|---|---|
| 行定位 | **每终端一行 upsert 留档**（沿用 v2 `messageId` upsert 合并先例），承载该终端输出的全量历史（尾部截断保护） |
| `messageId` | `terminal:{terminalId}`——**特殊前缀**（保留前缀 `terminal:`），与普通消息 upsert 键区分，主消息流按前缀过滤 |
| `direction` / `type` | `output` / `tool_result`（复用既有枚举，**不扩展** `AcpMessageType`） |
| `content` | base64 输出留档（原始字节尾部窗口 ≤256KiB；`terminal_update.output` 全量替换 / chunk 批次增量追加收敛） |
| `metadata` | `{ terminalId, toolCallId?, seq, truncated, bytes, exitCode?, signal? }`（截断与归属信息） |
| 写入粒度 | ≥64KiB / ≥2s / 状态事件（`exitStatus`、取消结果）即刷写；崩溃窗口最多丢一个刷写粒度 |
| 消费口径 | `sessionMessages` 主流查询按 `messageId` 前缀**过滤排除**；终端视图经 `SessionTerminal.output` 派生读取；会话删除级联（`AcpMessage.deleteMany`）天然覆盖，无需新增清理路径 |

### 4.2 缓存与内存状态（Redis / 进程内）

| 位置 | 结构 | 约束 |
|---|---|---|
| agent-controller（bridge） | per-terminal 输出合并缓冲 | 时间窗 50ms / 字节窗 16KiB 先到先发；硬上限 512KiB，超限丢弃**最早**字节并累计 `droppedBytes`；per-terminal 单调 `seq`（进程内） |
| controller-api | per-terminal 输出留档刷写缓冲 | 累计 ≥64KiB 或距上次刷写 ≥2s 或收到 `terminal_update`/`exitStatus`/取消结果即 upsert `acpmessages` 留档行；崩溃窗口最多丢一个刷写粒度 |
| controller-api → agent-api | Redis Pub/Sub `session:terminal` | 无持久化语义（事件丢失由查询快照兜底） |
| agent-api | 取消回执等待器 | Redis 结果键 `session:terminal:cancel:result:{requestId}`（EX 30）+ 进程内 waiter（10s 超时） |
| agent-web | per-terminal 增量缓冲 + 渲染窗口 | 输入上限沿用 2M 字符、渲染 2000 行、60ms 解析节流；`seq` 水位记录用于续流衔接 |

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 上报链路与背压/合并

```mermaid
sequenceDiagram
    participant AG as Agent(v2)
    participant G as agent-gear(v2-adapter/bridge)
    participant C as controller-api
    participant A as agent-api
    participant W as agent-web
    AG->>G: terminal_update（创建/patch/快照/退出）
    G->>C: acp:terminal:update（低频逐条）
    C->>C: SessionTerminal upsert + 输出留档 acpmessages
    C->>A: session:terminal update
    A->>W: SSE terminal:update
    AG->>G: terminal_output_chunk（高频）
    G->>G: 合并缓冲（50ms / 16KiB / 512KiB 有界）
    G->>C: acp:terminal:output（批次 + seq）
    C->>C: 留档缓冲（≥64KiB / 2s upsert acpmessages）
    C->>A: session:terminal output
    A->>W: SSE terminal:output（100ms 合并）
    W->>W: xterm 增量写入 + 节流渲染
```

- **合并策略**：chunk 在 agent-gear 出口按「50ms 时间窗或 16KiB 字节窗」合并为批次；单批原始字节 ≤64KiB，超限拆批（保持顺序）。
- **背压**：合并缓冲有界 512KiB（丢最早 + `droppedBytes` 计数），绝不阻塞事件循环与同会话消息流；下游（Socket.IO / Redis / SSE）不做无界排队，SSE 侧 100ms 合并窗口二次降频。
- **顺序保证**：同终端按到达序追加（`seq` 单调）；`acp:terminal:output` 与 `session:terminal` 均为单通道顺序发布，同一 `sessionId` 的刷写按 per-key 串行（backend-rules「落库后推送」口径）。

### 5.2 输出留档与截断保护（持久化粒度）

- **双写入语义**：`terminal_update.output` 是权威全量替换（重建留档、清空其后的增量认知）；`terminal_output_chunk` 是增量追加。留档层（`acpmessages` 每终端 upsert 行）收敛为「快照基线 + 其后批次」的尾部窗口。
- **截断保护**：留档行 `content` 保留**尾部** ≤256KiB 原始字节（base64 存储），超出丢弃头部并在 `metadata.truncated` 标记；`sessionterminals.outputBytes` 全量累计不受截断影响。
- **刷写粒度**：≥64KiB / ≥2s / 状态事件三者先到先刷（upsert `acpmessages` 留档行）；退出（`exitStatus`）与取消结果**立即刷写**保证终态可见。
- **崩溃一致性**：最多丢失一个刷写粒度的增量；下次 `terminal_update.output` 快照自动自愈。

### 5.3 取消链路时序

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant A as agent-api
    participant C as controller-api
    participant G as agent-gear
    participant AG as Agent(v2)
    U->>W: 点击「停止」（运行中且 cancelable）
    W->>A: cancelSessionTerminal(sessionId, terminalId)
    A->>A: 归属校验 + assertControllerWritable + cancelable/状态预检
    A->>C: session:command acp:terminal:cancel（requestId）
    C->>C: cancelState=pending（upsert + 推送）
    C->>G: Socket.IO acp:terminal:cancel（定向）
    G->>AG: terminal/cancel {sessionId, terminalId}
    alt 接受取消
        AG-->>G: 响应（接受）
        G-->>C: acp:terminal:cancel:result success
        C->>C: cancelState=accepted + 结果键
        C->>A: session:terminal update + cancel-result
        A-->>W: CancelSessionTerminalPayload success
        AG->>G: terminal_update {exitStatus}（终态确认）
        C->>A: session:terminal update（status=exited）
        A->>W: SSE terminal:update（已取消/退出）
    else -32602（未知/已退出/不可取消）
        AG-->>G: 错误
        G-->>C: result error.code 映射
        C->>C: cancelState=failed + 结果键
        A-->>W: success:false + errorCode（可重试）
    end
    Note over A,C: 10s 无回执 → CANCEL_TIMEOUT（状态仍由 terminal_update 幂等收敛）
```

- **幂等**：重复取消 / 取消后 `exitStatus` 迟到均以 `terminal_update` 为唯一终态收敛；`cancelState` 用 CAS（`pending → accepted/failed`）防回退。
- **只读会话**：`assertControllerWritable` 拒绝（沿用「cancel 亦属于写路径」口径）。

### 5.4 历史加载 / 刷新 / 回放口径

- **首连/刷新**：前端以 `sessionTerminals` 查询为基线（状态 + 派生输出，输出自 `acpmessages` 留档行读取），SSE 续流按 `seq` 水位衔接；不重推历史 chunk。
- **断线重连**：同上；`droppedBytes > 0` 或 `seq` 缺口时以最近留档重建并提示输出可能缺失（不重传、不猜测补齐）。
- **历史导入（`acp:load-session` 回放）**：回放流中的 `terminal_update` 按同口径落 `SessionTerminal` 索引/状态；回放中的 `terminal_output_chunk` 不逐块落库，直接合并进 `acpmessages` 留档行（回放以 `output` 快照语义优先）。
- **会话删除/结束**：`sessionterminals` 随会话留存回看；输出留档随 `acpmessages` 既有 `AcpMessage.deleteMany` 级联删除（无新增清理路径），会话删除时两者一并清理。

### 5.5 前端增量渲染模型

- **写入模型**：每终端持有 `@xterm/headless` 实例，`appendBytes(Uint8Array)`（逐块 base64 解码按序写入，保留 parser 状态，正确处理切断的 UTF-8/ANSI）；`replaceSnapshot(bytes)` 全量替换（reset + write）。既有 `renderTerminalOutput(raw)`（v1 工具调用静态输出）**保持不动**（零回归红线）。
- **渲染节流**：60ms 解析/渲染去抖沿用；增量写入期间不全量重解析。
- **滚动跟随**：默认贴底跟随；用户上滚即暂停跟随并展示「回到底部」，点击恢复（PRD 功能点 1）。
- **降级**：任何异常（初始化失败/非法序列）降级 `stripTerminalSequences` 纯文本追加渲染，不 reject、不崩溃。
- **状态归并**：SSE `terminal:update` 全量替换卡片状态（状态徽标/退出码/信号/`cancelable`/`cancelState`）；`terminal:output` 仅追加；查询快照与 SSE 以 `seq` 水位去重。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 理由与替代方案 |
|---|---|---|
| D-1 | 终端事件走独立 `acp:terminal:*` 事件，不复用 `acp:message` | `acp:message` 经 per-session 串行消息队列，高频 chunk 会队头阻塞对话消息；终端非对话消息（`session_info_update` 不落消息流先例）。替代方案（复用 `acp:message` + `type:'terminal'`）被否：消息流污染 + 队列阻塞 |
| D-2 | `sessionterminals` 仅承载终端**索引 + 状态摘要**；终端输出**全量历史留档进 `acpmessages`**（`messageId` 特殊前缀 `terminal:{terminalId}`，`tool_result` + `metadata.terminalId`） | 落实平台存储不变式「nodes 类派生实体只做索引，全量会话历史保留在 `acpmessages`」（与 Subagent `subagentnodes` 口径一致，v1.1 返工修订）：历史检索/级联删除/审计单点事实源；主消息流按前缀过滤不污染对话流。替代方案（输出快照独立存 `sessionterminals`）被否：历史副本外流出 `acpmessages` |
| D-3 | 输出链路全程 base64 字节保真，不转码文本 | chunk 可切断 UTF-8/ANSI；转码文本必乱码。前端逐块解码喂入终端模拟器保留 parser 状态 |
| D-4 | 平台补 per-terminal 单调 `seq`（协议无序号） | spec 明示无偏移/序号；`seq` 仅用于消费方缺口检测与续流水位，纠错一律以 `output` 快照重建，不设计重传 |
| D-5 | 取消回执同步等待（Redis 结果键 + 10s 超时） | 用户需要「取消失败可重试」的即时反馈（PRD 功能点 3）；沿用 `harness:login:*:{requestId}` 结果键先例。超时返回 `CANCEL_TIMEOUT` 但终态仍由 `terminal_update` 幂等收敛 |
| D-6 | 截断与合并阈值：留档 256KiB/终端尾部窗口（`acpmessages` 行）、批次 64KiB、合并窗 50ms、刷写 ≥64KiB/2s | 防大日志撑爆数据库与 UI 冻结；与前端既有 2M 字符/2000 行口径分层保护（展示宽、留档窄） |
| D-7 | 能力快照 +1 项 `terminal.stream`（21→22）；单终端 `capabilities.cancel` 不进快照 | 快照表达 Agent 级能力（v2 supported / v1 unsupported，声明 ⇔ `protocolVersion === 2`）；取消是**每终端运行期 patch 状态**（`SessionTerminal.cancelable`），进快照会误导 |
| D-8 | 终端状态极简双维：`status`（running/exited）+ `cancelState`（none/pending/accepted/failed），「已取消」为 UI 派生 | 协议只有 `exitStatus` 事实源；入库第三状态会与迟到的 `exitStatus` 竞争。派生口径：`cancelState=accepted && status=exited` → 展示「已取消」 |
| D-9 | 只读边界：不声明 v1 `terminal` client capability、不实现任何终端输入/resize 接口 | 与 ACP v2 移除客户端宿主 `terminal/*` 的方向一致；平台不托管终端进程（领域定位不变） |

### 6.2 依赖与约束

- **依赖**：`@agentclientprotocol/sdk` `2.12.0` v2 终端类型（`TerminalUpdate` / `TerminalOutputChunk` / `CancelTerminalRequest`）；`@xterm/headless`（既有依赖）；Phase 1 双栈适配层（#644，已合并）；`session:command` / `session:message` 既有 Redis 骨架。
- **SDK 实验面漂移**：v2 终端类型若随 SDK 升级漂移，收敛在 `AcpV2Adapter` 归一化层（同 `providers/*` 先例），canonical 形态不变。
- **约束**：ACP v1 会话与不支持终端流的 Agent 行为逐字不变（无空卡片、无错误提示）；「停止生成」（`session/cancel`）语义不变；只读/归档会话拒绝一切终端写操作；终端输出不得进日志。

## 7. 非功能需求

### 7.1 性能

| 指标 | 口径 |
|---|---|
| 端到端呈现延迟 | 正常负载 ≤ 1s（合并窗 50ms + SSE 合并 100ms + 渲染节流 60ms） |
| 高频输出 | 单终端持续 >1MB/s 输出时 UI 不冻结（有界缓冲 + 丢最早降级 + `droppedBytes` 提示） |
| 内存上限 | agent-gear ≤512KiB/终端；持久化 ≤256KiB/终端；前端 ≤2M 字符/终端（沿用既有常量） |
| 持久化写放大 | 每终端 ≤0.5 次写/秒（≥2s 刷写粒度）+ 状态事件即刷 |
| 多终端并发 | 单会话 ≥5 个并行终端互不阻塞（per-terminal 缓冲独立） |

### 7.2 安全

- 归属/写权限校验见 §3.7；`terminalId` 严格会话内生效，跨会话伪造返回 `TERMINAL_NOT_FOUND`（不泄露存在性）。
- 终端输出、命令文本、`_meta` 一律不进日志；`acp:terminal:cancel:result.error.message` 脱敏截断 ≤200 后才入库/出参。
- ingress 钳制：单 chunk base64 ≤256KiB（超限丢弃该块并计数告警）；单批 ≤64KiB 原始字节；`command`/`cwd`/`signal` 字段长度截断（2000/2048/64）后再落库（controller-api「白名单校验 + 截断后入库」约束）。
- 无新增对外端口/公网入口；全部经既有 WS/Redis/SSE 鉴权链路。

### 7.3 可观测性

- **日志**（pino 契约口径）：`component: 'terminal-stream'`；chunk/批次细节 `debug`（含 `chunkCount`/`droppedBytes`）；终端生命周期（首见/退出/取消发起/取消结果）`info` 各至多一次；错误对象进 `err` 字段；禁止输出内容本体。
- **链路**：终端事件入口与取消链路入口各开一个 span，批次以 `messaging.batch.message_count` 记条数；**不逐 chunk 开 span**（common-rules 高频通道禁令）。
- **指标口径**（埋点位置设计）：合并批次数、丢弃字节数、持久化刷写次数/字节、取消成功率与超时数、SSE 下发速率。

## 8. 项目结构（模块落位）

> 仅模块落位（设计口径）；文件级改动清单与任务拆解由下游「实现方案」负责。

| 位置 | 落位内容 |
|---|---|
| `packages/agent-controller/src/acp/adapters/` | v2 终端事件解析归一化、`terminal/cancel` 封装与错误映射 |
| `packages/agent-controller/src/acp/` | bridge 终端缓冲/合并/seq、capabilities `terminal.stream` |
| `packages/agent-controller/src/` | socketio-client `acp:terminal:*` 收发 |
| `servers/controller-api/src/services/` | 终端事件处理、取消路由、持久化刷写、`session:command` 分支 |
| `servers/controller-api/src/models/` | `SessionTerminal` Mongoose 模型 |
| `servers/agent-api/src/graphql/` | `sessionTerminals` / `cancelSessionTerminal`（schema + resolver + service） |
| `servers/agent-api/src/services/` | SSE `terminal:*` 事件、取消回执等待器 |
| `apps/agent-web/src/lib/` | terminal-buffer 增量流式能力 |
| `apps/agent-web/src/components/session/` | 终端卡片与工具调用卡片内嵌、会话流状态归并 |
| `contracts/` | `agent-session.graphql`（§3.4）、`agent-session-websocket.md`（§3.1/3.2/3.5） |
| `docs/knowledges/domain/` | 领域模型同步（见头部「领域模型影响」） |

## 9. 测试策略（设计维度）

> 仅测试设计维度（覆盖面策略），逐用例矩阵由下游「实现方案」按 TDD 展开。

- **协议适配层**：`terminal_update` patch 三分支（省略/null/值）、`terminal_output_chunk` 字节保真（切断 UTF-8/ANSI 不丢字节不乱码）、`terminal/cancel` 与 `-32602` 错误映射、v1 与未知变体零回归。锚点：`fake-v2-agent.mjs` 已发 `terminal_update` 场景、`adapters.test.ts` 现有「静默忽略」断言翻转为「解析上报」。
- **合并与背压**：合并窗口/字节窗触发、有界缓冲丢弃策略与 `droppedBytes`、`seq` 单调与缺口检测、同会话消息流不被 chunk 队头阻塞。
- **取消链路**：鉴权（归属/只读拒绝）、预检（不存在/已退出/不可取消）、回执映射与超时、幂等（重复取消、迟到 `exitStatus`）。
- **持久化**：`SessionTerminal` patch upsert 语义（索引/状态）、`acpmessages` 留档行全量替换 vs 增量追加、尾部截断与 `outputBytes`、刷写粒度、主消息流前缀过滤（`terminal:` 行不进 `sessionMessages` 主流）。
- **前端**：增量追加/快照替换/滚动锁/降级渲染、状态徽标与按钮态、刷新还原与 `seq` 去重、横向溢出防御（长命令/cwd）。
- **分层落位**：L1 codegen 契约一致（`graphql:check` + `tsc -b`）；L2 unit（缓冲纯逻辑）+ browser（终端卡片交互与布局断言）；L3 `tests/api`（fake controller 高频连发 + 真实 Mongo/Redis + SSE 接收，暴露时序竞态）；L4 黄金路径 E2E ≤2 条（流式渲染 + 取消闭环）。

## 10. 验收标准

1. **实时流式渲染**：Agent 持续输出带 ANSI 样式与进度条的日志时，终端视图平滑实时刷新，无明显卡顿或乱码；自动滚动/暂停跟随符合 PRD 功能点 1。
2. **中止命令可用**：点击「停止」后 `terminal/cancel` 经 agent-api → controller-api → agent-gear 准确送达 Agent，终端状态更新为已取消/退出并展示退出信息；失败场景有明确反馈与重试（PRD 功能点 3）。
3. **大输出与刷新健壮**：高频/大体积输出具备合并与截断保护，界面不冻结；刷新后还原已持久化的终端状态与输出快照（PRD 功能点 4）。
4. **测试覆盖**：协议适配、高频分片合并、取消鉴权与转发、terminal-buffer / 终端卡片流式追加与降级均有测试覆盖（TDD，详见下游测试矩阵）。
5. **契约与领域模型同步**：`contracts/` 与 `docs/knowledges/domain/` 同步更新；ACP v1 与既有工具调用终端输出渲染零回归。

## 11. 相关文档

- PRD：`docs/product/draft/20261206-acp-terminal-stream.md`
- Issue：[#682 本需求](https://github.com/Deliay/z-agent-gear/issues/682) / [#623 总调研](https://github.com/Deliay/z-agent-gear/issues/623) / [#644 Phase 1 双栈适配层](https://github.com/Deliay/z-agent-gear/issues/644)
- ACP v2 协议：[Terminal Output RFD](https://agentclientprotocol.com/rfds/v2/terminal-output) / [v2 Schema](https://agentclientprotocol.com/protocol/v2/schema) / [Tool Calls · Cancelling Terminals](https://agentclientprotocol.com/protocol/v2/tool-calls)
- 契约：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`02-上下文地图.md`
- 规范：`docs/engineering/backend-rules.md`、`frontend-rules.md`、`frontend-testing-architecture.md`、`ui-ux-standards.md`、`common-rules.md`
- 同期方案：`docs/engineering/proposals/20261204-feat-acp-providers-gateway.md`（Phase 2 · providers/*）
