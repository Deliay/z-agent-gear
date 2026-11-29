---
description: ACP v1 基线修复技术提案：SDK 1.9.0 三包统一锁定、Boolean configOptions 全链路类型修复与 set-config-option:result 回执监听、非文本 agent_message_chunk 主对话流渲染与实时 session_info_update 标题更新、attachments/additionalDirectories/session-list cursor 未接线参数补齐、capabilities prompt.image 与 clientInfo.version 技术债清理；ACP v1 零协议破坏
type: Permanent
---

# ACP v1 基线修复：SDK 1.9.0 对齐、配置项/流式渲染修复与契约输入补齐 - 技术提案

**功能名称**: ACP v1 基线修复：SDK 1.9.0 对齐、配置项/流式渲染修复与契约输入补齐
**关联 PRD**: [[../../product/draft/20261129-acp-v1-baseline-fix.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-11-29
**作者**: z-agent-bot
**feat-branch**: `feat/acp-v1-baseline-fix`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（消息模型多模态口径、`Session.title` 实时更新口径、`acp:set-config-option:result` 领域事件）、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（`configOptions` 子文档 `currentValue` 类型语义、`supportsAdditionalDirectories` 接线口径）；`docs/knowledges/domain/30-控制器/00-上下文概览.md`（`session/list` cursor 分页口径）

**修订记录**：

- **v1.0（2026-11-29）**：初版。来源：GitHub Issue [Deliay/z-agent-gear#627](https://github.com/Deliay/z-agent-gear/issues/627)。

## 1. 概述

### 1.1 背景

PRD（Issue [#627](https://github.com/Deliay/z-agent-gear/issues/627)，拆分自 Phase 0 [#626](https://github.com/Deliay/z-agent-gear/issues/626)）要求完成 ACP v1 基线修复：依赖版本统一、配置项链路修复、流式消息与实时元数据补齐、未接线输入参数补齐、技术债清理。全部改动保持 ACP v1 协议与 `@agentclientprotocol/sdk@1.9.0` 零破坏（认证全链路拆至独立 Issue，不在本期范围）。

现状存在 5 组问题（详见 1.4 代码事实核对）：

1. **跨包版本漂移**：`packages/agent-controller` 锁 `1.9.0`，`servers/controller-api` 声明 `^1.3.0`（实装 1.3.0），`apps/agent-web` 声明 `^1.3.0`（实装 1.9.0），三包行为不一致风险。
2. **Boolean `configOptions` 全链路类型断裂**：契约与 agent-api 以 `String!` 传递 `"true"`/`"false"`，而 bridge 判断 `typeof value === 'boolean'` 恒为 false，ACP wire 层永远发不出 `{ type: 'boolean', value: true|false }`；且 `acp:set-config-option:result` 回执在 controller-api 无人监听，失败被静默丢弃。
3. **非文本内容块丢失与标题不实时**：bridge 已透传 `image/audio/resource/resource_link`，但 agent-web 主对话流只提取 `text`；实时 `session_info_update` 被持久化为 `type:'text'` 而不更新 `Session.title`，前端渲染原始 JSON。
4. **契约已定义但未接线的输入参数**：`attachments`（audio/resource/resource_link）、`additionalDirectories`、`session/list` 的 `cursor`。
5. **技术债**：能力矩阵 `prompt.image: 'none'` 陈旧、`clientInfo.version` 两处硬编码（`1.1.5` / `1.0.0`）。

### 1.2 技术目标

- `@agentclientprotocol/sdk` 全仓统一锁定 `1.9.0`，消除跨包版本漂移（升级 `2.x` 留待后续阶段）。
- Boolean `configOptions` 全链路按 `configOption` 定义做显式类型校验与转换，ACP wire 正确发出 `{ type: 'boolean', value: bool }`；`acp:set-config-option:result` 回执全链路监听，失败可提示与状态修正。
- 主对话流复用 `ContentBlockRenderer` 渲染非文本 `agent_message_chunk`；实时 `session_info_update` 更新 `Session.title` 并推送前端，不再渲染原始 JSON。
- `attachments`（audio/resource/resource_link）、`additionalDirectories`、`session/list` `cursor` 全链路透传接线。
- 能力矩阵 `prompt.image` 修正为已支持；`clientInfo.version` 动态读取 `package.json`。
- 全链路 TDD 覆盖（红-绿-重构），ACP v1 零协议破坏。

### 1.3 范围

- **做**：三包 SDK 版本统一与验证；configOption 类型修复 + 回执监听 + 前端错误提示/状态修正；主对话流多模态渲染；实时 `session_info_update` 标题链路；attachments/additionalDirectories/cursor 透传；capabilities 与 clientInfo 技术债；契约注释/口径同步；领域模型同步；测试矩阵。
- **不做**：升级 `@agentclientprotocol/sdk@2.x`；认证全链路（独立 Issue）；`session.fork` 等其他能力矩阵项；ACP 协议结构变更（零协议破坏）。

### 1.4 代码事实核对

| # | 事实 |
|---|------|
| F1 | `packages/agent-controller/package.json:27` `"@agentclientprotocol/sdk": "1.9.0"`；`servers/controller-api/package.json:20` `"^1.3.0"`；`apps/agent-web/package.json:16` `"^1.3.0"`（实装见 lockfile：controller-api 1.3.0、agent-web 1.9.0） |
| F2 | `contracts/agent-session.graphql:617` `setSessionConfigOption(sessionId: ID!, configId: String!, value: String!): Boolean!`——value 为 `String!` |
| F3 | `servers/agent-api/src/services/session.ts:910` `setConfigOption(sessionId, userId, configId, value: string)`，经 `session:command`（`type:'acp:set-config-option'`）下发字符串 |
| F4 | `apps/agent-web` `ConfigOptionsPanel.tsx:69` 对 boolean 配置项传入 `"true"` / `"false"` 字符串 |
| F5 | `packages/agent-controller/src/acp/bridge.ts:680-687` `setConfigOption(configId, value: string \| boolean)`：`...(typeof value === 'boolean' ? { value, type: 'boolean' } : { value })`——上游恒传字符串，`typeof value === 'boolean'` 恒 false，wire 永远只发 `{ value: 'true' }` 形态 |
| F6 | `packages/agent-controller/src/socketio-client.ts:1372/1383/1394` 三处回传 `acp:set-config-option:result`（成功/失败/异常）；`servers/controller-api` 全目录无该事件监听（仅 `session-command.ts:174/438` 处理下发命令与失败日志），结果被静默丢弃 |
| F7 | `packages/agent-controller/src/acp/bridge.ts:945-947` 非 text chunk（image/audio/resource）已 `sendUpdate` 原样透传 |
| F8 | `apps/agent-web/src/components/session/MessageList.tsx:22-55` `mergeMessageChunks` 仅收集 `content.type === 'text'` 片段；`MessageItem.tsx:60` `acpUpdate.content.type === 'text' ? acpUpdate.content.text : ''`——非文本内容块丢失；`ContentBlockRenderer.tsx` 已具备全内容块渲染能力 |
| F9 | `session_info_update` 全仓仅 `packages/agent-controller/src/socketio-client.ts:1217`（历史导入 `loadSession` 提取 `title`）一处处理；实时链路 controller-api 将其持久化为 `type:'text'`、不更新 `Session.title`，前端落入 `unknown` 分支渲染原始 JSON |
| F10 | `servers/agent-api/src/graphql/resolvers/session.ts:409-439` `sendSessionMessage` resolver 参数仅 `content/type/parts`，契约中 `attachments: [MessageAttachmentInput!]` 的 audio/resource/resource_link 未接线（被丢弃） |
| F11 | `packages/agent-controller/src/acp/bridge.ts:30/301/355/389/405` 已支持 `additionalDirectories`（initialize 与 session/new 透传）；`servers/agent-api` 与 `servers/controller-api` 无任何 `additionalDirectories` 透传（grep 零命中），契约 `resumeSession(id, additionalDirectories: [String!])` 已定义未接线 |
| F12 | `packages/agent-controller/src/acp/capabilities.ts:50` `'prompt.image': 'none'`（`'session.additionalDirectories': 'none'` 同样陈旧，`'平台暂未提供入口'` L115） |
| F13 | `packages/agent-controller/src/acp/sync-bridge.ts:73-77` `listSessions(cwd, cursor?)` 已支持 cursor；agent-api / controller-api 未透传暴露该参数 |
| F14 | `packages/agent-controller/src/acp/bridge.ts:798` `clientInfo: { name: 'agent-gear', version: '1.1.5' }` 硬编码；`sync-bridge.ts:58` `version: '1.0.0'` 硬编码；`socketio-client.ts:38` 已有动态读取范式 `createRequire(import.meta.url)('../package.json')` → `CONTROLLER_VERSION` |
| F15 | `servers/controller-api/src/services/session-command.ts:174` 下发 `acp:set-config-option`（`command.value !== undefined` 即放行，无类型校验）；`socketio-client.ts:1365` 接收并调 `bridge.setConfigOption` |
| F16 | 测试触点：`packages/agent-controller/src/acp/bridge.test.ts`、`capabilities.test.ts`、`packages/agent-controller/tests/acp-bridge.test.ts`；`servers/controller-api/src/services/session-command.test.ts:922-957`（`acp:set-config-option` 命令用例）；`apps/agent-web/src/components/session/__tests__/ContentBlockRenderer.test.tsx`；`tests/api`、`tests/e2e` 套件（命令见各包 `package.json` scripts） |

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph LR
    U[agent-web<br/>ConfigOptionsPanel / MessageList / MessageItem] -->|GraphQL setSessionConfigOption<br/>value: String!| AI[agent-api<br/>sessionService.setConfigOption]
    AI -->|Redis session:command| CA[controller-api<br/>session-command → socket emit]
    CA -->|acp:set-config-option| BG[agent-gear socketio-client<br/>→ acp/bridge.setConfigOption]
    BG -->|ACP wire<br/>type:'boolean', value: bool| AS[ACP Server]
    BG -->|acp:set-config-option:result| CA
    CA -->|Redis 回执事件 + SSE| AI --> U
    AS -->|agent_message_chunk<br/>image/audio/resource| BG -->|session:message| CA -->|SSE message| U
    AS -->|session_info_update| BG --> CA -->|更新 Session.title + SSE 元信息| U
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | agent-web（React + TS + GraphQL） | ConfigOptionsPanel 校验/错误提示、MessageList/MessageItem 复用 ContentBlockRenderer、标题实时刷新 |
| 后端 | agent-api / controller-api（Node.js + TS + Mongoose + Redis） | 类型校验转换、回执监听与转发、`Session.title` 更新、attachments/additionalDirectories/cursor 透传 |
| 客户端 | packages/agent-controller（agent-gear） | bridge 类型转换与 wire 发送、clientInfo 动态版本 |
| 契约 | contracts/agent-session.graphql、agent-session-websocket.md、agent-controller-websocket.md | 口径注释与事件表增补，无破坏性结构变更 |
| 依赖 | @agentclientprotocol/sdk 1.9.0 | 三包统一锁定 |

### 2.3 模块划分

```mermaid
graph LR
    M1[agent-web<br/>渲染与交互] --> M2[agent-api<br/>校验/透传/回执分发]
    M2 --> M3[controller-api<br/>命令下发/回执监听/元信息持久化]
    M3 --> M4[agent-gear<br/>类型转换/wire 发送/内容块透传]
    M4 --> M5[ACP Server<br/>SDK 1.9.0]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| agent-web | 多模态渲染、配置项校验与失败提示、标题实时刷新 | `ContentBlockRenderer` 复用；boolean 显式校验 |
| agent-api | GraphQL 入口、参数校验与透传、回执 SSE 分发 | `setConfigOption` 按 `configOption.type` 校验转换；`attachments`/`additionalDirectories`/`cursor` 透传 |
| controller-api | 命令下发、`acp:set-config-option:result` 监听、`session_info_update` 解析 | 回执转 Redis/SSE；`Session.title` 更新 |
| agent-gear | ACP wire 出口 | `setConfigOption` 布尔分支真正生效；`clientInfo.version` 动态读取 |

## 3. API 设计

### 3.1 API 契约（`contracts/agent-session.graphql`）

零破坏变更（仅口径与注释）：

1. `setSessionConfigOption(sessionId: ID!, configId: String!, value: String!): Boolean!`
   - 注释增补：`value` 为字符串承载；服务端按 `configOption.type` 校验——`type='boolean'` 仅接受 `"true"`/`"false"` 并转换为布尔下发（ACP wire `{ type: 'boolean', value: bool }`）；非法值抛 `BAD_USER_INPUT`。
   - **不改签名**（保持 `String!`）：避免破坏存量调用方；类型语义由服务端按 `configOption` 定义执行（决策 D1）。
2. `sendSessionMessage` 的 `attachments: [MessageAttachmentInput!]`：注释明确 audio / resource / resource_link 三类全量接线透传。
3. `resumeSession(id: ID!, additionalDirectories: [String!])`：注释明确 `additionalDirectories` 透传至 ACP `session/new`（`supportsAdditionalDirectories` 为 true 时生效）。
4. 会话历史列表查询（`sessions` / 历史同步入口）：透传暴露 `cursor` 分页参数（对齐 `sync-bridge.listSessions(cwd, cursor)`），返回 `nextCursor`。

### 3.2 内部接口（`contracts/agent-session-websocket.md` 增补）

1. **`acp:set-config-option:result`**（agent-gear → controller-api）：`{ sessionId, configId, success, error? }`。controller-api 注册监听：
   - 成功：更新配置项缓存视图，SSE `session_updated`（configOptions 快照）。
   - 失败：SSE `session_error`（含 `configId` 与错误文案），前端提示并把配置项展示修正为真实值（回读 `currentValue`）。
2. **实时 `session_info_update`**（agent-gear → controller-api）：controller-api 解析 `title` 并更新 `Session.title`，经 SSE `session_updated` 推送元信息变更；同时**不再**将其持久化为普通 `type:'text'` 消息（或持久化为元信息事件不进消息流），前端不再于消息流渲染原始 JSON（决策 D4）。
3. `additionalDirectories`：`session:command`（`acp:start` / `acp:resume`）载荷增补该字段，controller-api → socketio-client → bridge 透传。

## 4. 数据模型

### 4.1 数据库设计

无 Schema/索引变更：

- `sessions.configOptions` 子文档 `{id,name,description,category,type,currentValue,options}` 不变；`currentValue` 语义按 `type` 区分（boolean 存布尔语义值），由领域模型文档固化口径。
- `sessions.title` 由实时 `session_info_update` 更新（既有字段，新增写入路径）。
- `acpmessages` 不变；实时 `session_info_update` 不再落 `type:'text'` 普通消息（决策 D4）。

### 4.2 缓存设计

无新增缓存。回执事件走既有 Redis `session:*` 通道，不落库。

## 5. 技术实现方案

### 5.1 核心流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web
    participant AI as agent-api
    participant CA as controller-api
    participant BG as agent-gear bridge
    participant AS as ACP Server

    U->>FE: 切换 boolean 配置项
    FE->>AI: setSessionConfigOption(value:"true")
    AI->>AI: 按 configOption.type 校验/转换
    AI->>CA: session:command acp:set-config-option
    CA->>BG: socket emit
    BG->>AS: set_config_option {type:'boolean', value:true}
    AS-->>BG: SetSessionConfigOptionResponse
    BG-->>CA: acp:set-config-option:result
    alt 成功
        CA-->>FE: SSE configOptions 快照
    else 失败
        CA-->>FE: SSE 错误（configId + 文案）
        FE->>FE: 错误提示 + 状态修正为真实值
    end
```

```mermaid
sequenceDiagram
    participant AS as ACP Server
    participant BG as agent-gear
    participant CA as controller-api
    participant FE as agent-web

    AS->>BG: agent_message_chunk (image/audio/resource)
    BG->>CA: session:message 透传
    CA->>FE: SSE message
    FE->>FE: MessageItem 复用 ContentBlockRenderer 渲染
    AS->>BG: session_info_update {title}
    BG->>CA: 透传
    CA->>CA: 更新 Session.title
    CA->>FE: SSE session_updated 元信息
    FE->>FE: 列表/顶栏标题实时刷新（消息流不渲染原始 JSON）
```

### 5.2 关键实现点

#### 实现点 1: Boolean `configOptions` 全链路类型修复（P0）

- **描述**：以 `configOption` 定义（`type === 'boolean'`）为唯一判据做显式类型校验与转换。
- **技术细节**：
  - agent-api `sessionService.setConfigOption`：从 `session.configOptions` 查 `configId` 定义；`type='boolean'` 时仅接受 `"true"`/`"false"`（大小写归一），否则抛 `BAD_USER_INPUT`；转换为布尔语义随命令下发（载荷可为 `value: boolean` 或保留字符串 + `valueType`，由 bridge 归一，见 D2）。
  - bridge `setConfigOption`：`typeof value === 'boolean'` 分支真正命中，wire 发出 `{ type: 'boolean', value: bool }`；字符串形态按定义二次归一（防御旧客户端）。
  - 前端 `ConfigOptionsPanel`：提交前显式校验，非法值不发请求。
- **风险点**：存量字符串 `"true"`/`"false"` 调用方必须继续可用（归一化兼容）。

#### 实现点 2: `acp:set-config-option:result` 服务端监听（P0）

- **描述**：controller-api 注册 `acp:set-config-option:result` 监听（对齐 `session-command` 既有 ack 模式），结果/错误经 Redis/SSE 同步 agent-api 与前端。
- **技术细节**：成功 → 推送 `configOptions` 快照；失败 → `session_error` 含 `configId`，前端错误提示 + 状态修正（回读真实值）。超时无回执按失败处理（对齐既有命令 ack 时限口径）。
- **风险点**：旧版 agent-gear 不回传 result 时需超时兜底，不能无限等待。

#### 实现点 3: 非文本 `agent_message_chunk` 主对话流渲染（P1）

- **描述**：`MessageList.mergeMessageChunks` 与 `MessageItem` 放弃「仅提取 text」，对 `image/audio/resource/resource_link` 内容块复用 `ContentBlockRenderer` 渲染。
- **技术细节**：文本合并（debounce/flush）逻辑保持；非文本块按独立内容块渲染；历史导入与实时流同一渲染路径。
- **风险点**：文本合并与非文本块交错时的顺序保持（按消息序稳定渲染）。

#### 实现点 4: 实时 `session_info_update` 处理（P1）

- **描述**：controller-api 解析实时 `session_info_update`，提取 `title` 更新 `Session.title` 并推送元信息变更；不再作为普通 `type:'text'` 消息落库/进消息流。
- **技术细节**：持久化改为元信息事件（或跳过消息落库）；SSE `session_updated` 携带 `title`；agent-web 会话列表与顶栏实时刷新，消息流对 `session_info_update` 不再渲染原始 JSON（unknown 分支优雅降级）。
- **风险点**：历史导入 `loadSession` 的 title 提取路径（`socketio-client.ts:1217`）保持不变、零回归。

#### 实现点 5: `attachments` / `additionalDirectories` / `cursor` 透传（P1/P2）

- **描述**：
  - `attachments`（audio/resource/resource_link）：`sendSessionMessage` resolver 接收并透传至 controller-api / `bridge`（prompt parts 组装扩展非文本片段）。
  - `additionalDirectories`：agent-api（`resumeSession` 等入口）→ `session:command` 载荷 → socketio-client → `bridge.ts:30/355/389`（既有字段真正收到值）。
  - `session/list` `cursor`：agent-api / controller-api 透传暴露（对齐 `sync-bridge.listSessions`）。
- **风险点**：`supportsAdditionalDirectories=false` 时优雅降级（不下发并提示）；附件大小沿用 parts 12MB 上限口径。

#### 实现点 6: 技术债清理（P2）

- **描述**：`capabilities.ts:50` `'prompt.image': 'none'` → `'full'`（`'session.additionalDirectories'` 随实现点 5 同步修正，消除 `AgentCapabilityPanel` 误显）；`bridge.ts:798` 与 `sync-bridge.ts:58` 的 `clientInfo.version` 改为动态读取 `package.json`（复用 `socketio-client.ts:38` 的 `createRequire(import.meta.url)` 范式，抽公共 `version.ts` 供三处同源，见 D7）。
- **风险点**：能力矩阵变更需同步 `capabilities.test.ts` 断言（状态语义演进回填测试，见 common-rules Test Pitfalls）。

#### 实现点 7: SDK 1.9.0 统一（P0）

- **描述**：`servers/controller-api` 与 `apps/agent-web` 的 `@agentclientprotocol/sdk` 改为精确 `"1.9.0"`（与 `packages/agent-controller` 一致），更新 lockfile；验证三包类型检查、单测、构建全通过。
- **风险点**：controller-api 由 1.3.0 → 1.9.0 的类型差异（`set_config_option` 响应携带全量快照等 SDK 1.3.0+ 行为）需类型检查确认零回归。

## 6. 技术决策

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|------|--------|--------|---------|------|
| D1 | Boolean 类型校验落点 | 契约 `value` 改 `JSON`/多态 | 服务端按 `configOption.type` 校验转换，契约保持 `String!` | B | 零契约破坏，语义由服务端权威裁决；契约仅增补注释口径 |
| D2 | 命令载荷 value 形态 | 全链路传字符串 | agent-api 转布尔后下发，bridge 双重归一（兼容旧字符串） | B | wire 正确性由 bridge 兜底；旧版 agent-gear/存量调用方兼容 |
| D3 | 回执转发通道 | 直连 GraphQL subscription | 既有 Redis `session:*` + SSE | B | 与既有 ack/事件模式一致，零新增基础设施 |
| D4 | `session_info_update` 持久化 | 维持 `type:'text'` 落库 | 改为元信息事件/跳过消息落库，仅更新 `Session.title` + 推送 | B | 消除前端「原始 JSON」渲染与消息污染；历史导入路径不动 |
| D5 | 非文本块渲染落点 | MessageList 逐块内联 | 复用 `ContentBlockRenderer` 统一渲染 | B | 单一渲染口径，历史/实时同源，避免双实现漂移 |
| D6 | `attachments` 接线层级 | 仅 resolver 透传 | resolver + `session:command` 载荷 + bridge parts 组装全链路 | B | 契约已定义类型必须全链路可达 |
| D7 | clientInfo.version | 各处读各自 package.json | 抽 `version.ts` 单源，bridge/sync-bridge/socketio-client 同源引用 | B | 消除三处硬编码与再次漂移 |
| D8 | `cursor` 暴露层级 | 仅 controller-api | agent-api GraphQL + controller-api 双层透传 | B | 前端可直接分页消费 |
| D9 | 回执超时口径 | 无限等待 | 对齐既有命令 ack 时限，超时按失败提示 | B | 防悬挂，失败可感知可重试 |
| D10 | SDK 版本策略 | 允许 `^1.9.0` 浮动 | 精确锁定 `1.9.0` | B | 消除跨包版本漂移是本期目标；2.x 留待后续阶段统一推进 |
| D11 | capabilities 修正范围 | 仅 `prompt.image` | `prompt.image` + `session.additionalDirectories`（随接线同步修正） | B | 避免修复一半造成新的陈旧状态 |
| D12 | 测试策略 | 后补测试 | TDD 红-绿-重构，每行为先红后绿 | B | 仓库规范强制；验收标准含测试覆盖 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `@agentclientprotocol/sdk@1.9.0` | 三包统一锁定 |
| 依赖 | 既有 `ContentBlockRenderer`、Redis `session:*` 通道、SSE | 复用不新建 |
| 约束 | ACP v1 零协议破坏 | 8 款 ACP Server 启动/对话/审批/停止全正常 |
| 约束 | 契约变更零破坏 | 仅注释与口径增补，`value: String!` 签名不动 |
| 约束 | 认证全链路不在本期 | 拆至独立 Issue |

## 7. 项目结构

```
contracts/
├── agent-session.graphql            # setSessionConfigOption / sendSessionMessage / resumeSession / cursor 注释口径
└── agent-session-websocket.md       # acp:set-config-option:result、session_info_update、additionalDirectories 事件口径
packages/agent-controller/
├── src/acp/bridge.ts                # setConfigOption 布尔分支、clientInfo.version 动态、非文本块透传（已具备）
├── src/acp/sync-bridge.ts           # clientInfo.version 动态、listSessions cursor（已具备）
├── src/acp/capabilities.ts          # prompt.image / session.additionalDirectories 状态修正
├── src/acp/version.ts               # 新增：package.json 版本单源
└── src/socketio-client.ts           # acp:set-config-option:result 回传（已具备）、additionalDirectories 载荷
servers/agent-api/src/
├── services/session.ts              # setConfigOption 类型校验转换、attachments/additionalDirectories/cursor 透传
└── graphql/resolvers/session.ts     # resolver 参数接线
servers/controller-api/src/
├── services/session-command.ts      # acp:set-config-option:result 监听、session_info_update 解析、Session.title 更新
└── services/...                     # 回执转发（Redis/SSE）
apps/agent-web/src/components/
├── ConfigOptionsPanel.tsx           # boolean 校验、失败提示与状态修正
└── session/MessageList.tsx|MessageItem.tsx  # ContentBlockRenderer 复用、标题实时刷新
```

## 8. 测试策略

### 8.1 测试覆盖要求

- TDD 红-绿-重构：每行为先写失败测试再实现（common-rules TDD Workflow）。
- 覆盖率 ≥ 80%（仓库基线）；受影响包类型检查、lint、单测、构建全绿。

### 8.2 测试矩阵

| 编号 | 行为 | 层级 | 要点 |
|------|------|------|------|
| T-CFG1~4 | Boolean configOptions 校验/转换/wire 形态 | 单测（bridge）+ 单测（agent-api service） | `"true"/"false"` → `{type:'boolean',value:bool}`；非法值拒绝；非 boolean 配置项零回归 |
| T-CFG5~7 | `acp:set-config-option:result` 回执 | 集成（controller-api）+ API | 成功/失败/超时三态；失败 SSE 含 configId 与文案 |
| T-CFG8~9 | 前端失败提示与状态修正 | 组件测试 | 错误提示、展示回读真实值 |
| T-CHUNK1~4 | 非文本 agent_message_chunk 渲染 | 组件测试（MessageList/MessageItem） | image/audio/resource/resource_link 渲染；文本合并零回归；交错顺序稳定 |
| T-TITLE1~3 | 实时 session_info_update | 单测（controller-api）+ 组件测试 | Session.title 更新、SSE 元信息、消息流不渲染原始 JSON；历史导入路径零回归 |
| T-ATT1~3 | attachments 透传 | 单测 + API | audio/resource/resource_link 全链路可达 bridge |
| T-ADIR1~3 | additionalDirectories 透传 | 单测 + API | agent-api → controller-api → bridge；不支持时优雅降级 |
| T-CUR1~2 | session/list cursor | API | 分页不重不漏 |
| T-CAP1~2 | capabilities 矩阵 | 单测（capabilities.test.ts 断言回填） | `prompt.image='full'`；面板不再误显 partial |
| T-VER1~2 | clientInfo.version 动态 | 单测 | bridge/sync-bridge 与 package.json 一致 |
| T-SDK1 | SDK 版本一致性守卫 | 单测/脚本 | 三包 `@agentclientprotocol/sdk` 均为 1.9.0 |
| API/E2E | 全链路回归 | tests/api、tests/e2e | 8 款 ACP Server 启动/对话/审批/停止；既有套件零回归 |

## 9. 部署方案

无独立部署变更。发布顺序：agent-gear（bridge/客户端）→ controller-api → agent-api → agent-web；SDK 版本统一随各包发布生效。回滚：各层独立可回滚，契约零破坏保证新旧版本可混跑（旧 agent-gear 无 result 回执时走超时兜底）。

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] 领域模型已同步更新（`docs/knowledges/domain`）
- [ ] 全仓 `@agentclientprotocol/sdk` 统一 `1.9.0`，无跨包版本漂移，三包类型检查/单测/构建通过
- [ ] Boolean `configOptions` 开关切换生效、失败回执可见，具备单测/集成测试覆盖
- [ ] 非文本 `agent_message_chunk` 渲染与实时 `session_info_update` 标题更新具备单测/组件测试覆盖
- [ ] `attachments`、`additionalDirectories`、`session/list` `cursor` 透传及 `capabilities.ts` / `clientInfo.version` 具备对应单测
- [ ] **零协议破坏**：现有 8 款 ACP Server 在 ACP v1（SDK 1.9.0）下启动、对话、审批与停止正常
- [ ] 契约与领域模型文档同步（`contracts/`、`docs/knowledges/domain/`）

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261129-acp-v1-baseline-fix.md]]
- 需求来源：[Deliay/z-agent-gear#627](https://github.com/Deliay/z-agent-gear/issues/627)；上游调研报告 [#623](https://github.com/Deliay/z-agent-gear/issues/623)；Phase 0 父 Issue [#626](https://github.com/Deliay/z-agent-gear/issues/626)
- 关联 Contract：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/agent-controller-websocket.md`
- 开发规范：[[../common-rules.md]]（TDD、Domain Model Sync）、[[../backend-rules.md]]、[[../frontend-rules.md]]
- 领域模型：`docs/knowledges/domain/50-会话与交互/`、`docs/knowledges/domain/30-控制器/`
