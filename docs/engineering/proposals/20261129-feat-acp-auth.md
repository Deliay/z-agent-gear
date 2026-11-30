---
description: 打通 ACP Auth 认证交互全链路技术提案——controller-api 上行/中继接线、agent-api GraphQL 与 SSE 接线、agent-web 认证引导卡片与登出入口、agent-gear requestId/input 对齐契约、前向兼容 ACP v2 auth/login 抽象
type: Permanent
---

# 打通 ACP Auth 认证交互全链路 - 技术提案

**功能名称**: ACP Auth 认证交互全链路（authenticate / logout / acp:auth:required）
**关联 PRD**: `docs/product/draft/20261129-acp-auth.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-29
**作者**: ZeroAsh Agent
**feat-branch**: `feat/acp-auth`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（`02-上下文地图.md` 无上下文边界/依赖变化，不改）

## 1. 概述

### 1.1 背景

需求来源 Issue #628（拆分自 Phase 0 #626，上游调研报告 #623）：打通 ACP Auth（`authenticate` / `logout` / `acp:auth:required`）全链路。当前 `packages/agent-controller` 已实现协议侧能力（解析 `authMethods`、发出 `acp:auth:required`、监听 `acp:authenticate` / `acp:logout` 并调用 SDK `connection.authenticate` / `connection.logout`），`contracts/` 已声明认证相关契约（`contracts/agent-session.graphql:619-620`、`contracts/agent-session-websocket.md` §2.25-2.29），但 `servers/controller-api`、`servers/agent-api`、`apps/agent-web` 三层**均未接线**——`acp:auth:required` 发出后被 controller-api 静默丢弃，GraphQL `authenticateAcpSession` / `logoutAcpSession` 仅有契约无实现，前端无任何认证交互。

### 1.2 目标

1. **controller-api 接线**：监听 `acp:auth:required`（及 start/resume result 中的 `authMethods`）通过 Redis 发布会话认证状态事件；接收 agent-api 认证/登出指令，向 agent-controller 转发 `acp:authenticate` / `acp:logout` 并回传结果。
2. **agent-api 接线**：对齐 `contracts/agent-session.graphql:619-620` 补齐 GraphQL schema / resolver / service（认证提交、登出、`authMethods` 查询），SSE 推送 `auth:required` / 认证结果状态变更。
3. **agent-web 交互**：`auth:required` 认证引导卡片（按 `authMethods` 类型展示指引/触发动作）、登出操作入口与状态反馈。
4. **前向兼容**：平台内部抽象与具体协议方法名解耦，Phase 1 升级 ACP v2（`auth/login` / `auth/logout`）时仅改协议适配层。
5. **零回归**：非 ACP 登录门控（`kimi_code` 的 `AcpAuthGate`、`harness:login` 链路）不受影响。

### 1.3 范围

**做**：controller-api 上行事件与下行中继接线、agent-api GraphQL/SSE/service、agent-web 认证卡片与登出入口、agent-gear `requestId`/`input` 对齐契约、SSE 契约增补、领域模型同步、TDD 测试。
**不做**：ACP v2 `auth/login` / `auth/logout` 新协议对接（Phase 1）；`AcpAuthGate` / `harness:login`（kimi_code 工具登录门控）改造；认证凭据存储（契约红线：凭据仅内存透传）；新增数据集合与迁移。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph 执行侧["执行侧 agent-controller（agent-gear 2.25.0）"]
        BR[acp/bridge.ts<br/>toAuthMethods / authenticate / logout]
        SC[socketio-client.ts<br/>acp:auth:required 上行<br/>acp:authenticate / acp:logout 监听]
        BR --- SC
    end
    subgraph 中继["servers/controller-api"]
        SIO[socketio.ts onEvent 白名单<br/>+ acp:auth:required / *:result]
        CMD[session-command.ts<br/>dispatchCommand 白名单]
        AAS[acp-auth-service.ts 新增<br/>下行转发 + 结果键回写 + 状态落库]
        SIO --- AAS
        CMD --- AAS
    end
    subgraph 业务["servers/agent-api"]
        SAS[session-auth-service.ts 新增<br/>归属校验 + 命令发布 + 结果轮询]
        GQL[GraphQL<br/>authenticateAcpSession / logoutAcpSession]
        SUB[session-auth-subscriber.ts 新增]
        SSE[session-sse.ts<br/>auth:required / auth:changed]
        GQL --- SAS
        SUB --- SSE
    end
    subgraph 前端["apps/agent-web"]
        CARD[SessionAuthCard 认证引导卡片]
        MENU[SessionHeader 登出入口]
    end

    SC -- "acp:auth:required / acp:authenticate:result / acp:logout:result" --> SIO
    AAS -- "acp:authenticate / acp:logout（requestId）" --> SC
    AAS -- "publish session:auth<br/>（auth:required / auth:changed）" --> REDIS[(Redis)]
    CMD -- "subscribe session:command" --> REDIS
    SAS -- "publish session:command" --> REDIS
    REDIS -- "session:auth" --> SUB
    SSE -- "SSE auth:required / auth:changed" --> CARD
    GQL -- "mutation / Session.authRequired+authMethods" --> CARD
    GQL -- "logoutAcpSession" --> MENU
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React + Apollo Client（gql 字符串，无 codegen） | 沿 `apps/agent-web` 现状 |
| 实时通道 | SSE（`GET /api/session/:id/stream`） | 复用 `session-sse.ts` 推送 |
| 后端 | Node.js + Express + GraphQL + Mongoose | agent-api / controller-api 沿现状 |
| 跨服务通信 | Redis Pub/Sub（`session:command` / 新增 `session:auth`）+ Redis 结果键 | `publishJson` 注入 `_meta.traceparent` |
| 执行侧 | agent-gear（Socket.IO 客户端 + ACP SDK 1.9.0） | `connection.authenticate` / `connection.logout` |
| 数据库 | MongoDB（零新增集合、零迁移） | 复用 `sessions.authRequired` / `authMethods` |

### 2.3 模块划分

```mermaid
graph LR
    A[agent-controller<br/>协议适配层] --> B[controller-api<br/>中继适配层]
    B --> C[agent-api<br/>会话认证域服务]
    C --> D[agent-web<br/>认证交互层]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| agent-controller 协议适配 | `authMethods` 归一化、`acp:auth:required` 上行、`acp:authenticate`/`acp:logout` 执行与回执 | `requestId`/`input` 对齐契约 §2.26-2.29；凭据仅内存透传 |
| controller-api 中继适配 | 上行事件落库 + Redis 发布、下行命令白名单转发 + 结果键回写 | `onEvent` 白名单、`dispatchCommand` 分支、`fs-read-file-service` 同型服务 |
| agent-api 会话认证域 | 归属校验、命令发布、结果轮询、GraphQL 双写、SSE 订阅推送 | `session-auth-service` 唯一读写口（发起侧）、`session-auth-subscriber` |
| agent-web 认证交互 | 认证引导卡片、认证表单/指引/授权链接、登出入口、状态展示 | 复用 `HarnessLoginDialog` 单例范式，会话维度嵌入 `SessionView` |

## 3. API 设计

### 3.1 API 契约

**GraphQL（`contracts/agent-session.graphql`，已声明、零结构变更，本次补实现并双写手写 schema）**：

```graphql
# contracts/agent-session.graphql:619-620（现状原文）
authenticateAcpSession(sessionId: ID!, methodId: String!, input: JSON): AuthenticateSessionPayload!
logoutAcpSession(sessionId: ID!): Boolean!

# contracts/agent-session.graphql:535-539
type AuthenticateSessionPayload {
  success: Boolean!
  authRequired: Boolean
  error: String
}
```

- `Session.authRequired: Boolean!` / `Session.authMethods: [AuthMethodInfo!]`（`contracts/agent-session.graphql:423-425`）已透出（`mapSession`），前端初态直接读取。
- `AuthMethodInfo { id, kind: AuthMethodKind, name, description, url }`、`AuthMethodKind { env_var | terminal | agent }`（149-162 行，`kind` 可空=平台无法理解的类型）。

**语义口径**：

| 操作 | 成功 | 失败 |
|------|------|------|
| `authenticateAcpSession` | `{success:true, authRequired:false}` | `{success:false, authRequired:true, error}`（含超时 `authentication timed out`） |
| `logoutAcpSession` | `true` | 抛 `GraphQLError(error)`（`Boolean!` 恒 true 语义，失败原因走 GraphQL error） |

**SSE（`GET /api/session/:id/stream`，`contracts/agent-session.openapi.yaml` 增补）**：

| 事件 | data | 时机 |
|------|------|------|
| `auth:required` | `{sessionId, authMethods: AuthMethodInfo[]}` | Agent 声明需要认证（initialize 后 / 登出成功后） |
| `auth:changed` | `{sessionId, authRequired: Boolean, error?: String}` | 认证结果状态变更（成功/失败） |

`auth:required` 样例已见 `contracts/agent-session.openapi.yaml:69`；`auth:changed` 为本次增补（同文件 SSE 事件样例区追加 + 口径注记）。

### 3.2 内部接口

**WebSocket（`contracts/agent-session-websocket.md` §2.25-2.29，已定义零变更，实现对齐）**：

| 事件 | 方向 | Payload（契约为准） | 现状缺口 |
|------|------|------|------|
| `acp:auth:required` | C→S | `{sessionId, authMethods}` | agent-gear 已发（bridge.ts:842-847）；controller-api 未监听 |
| `acp:authenticate` | S→C | `{requestId, sessionId, methodId, input?}` | agent-gear payload 缺 `requestId`/`input`（socketio-client.ts:249-252） |
| `acp:authenticate:result` | C→S | `{requestId, success, sessionId, error?}` | agent-gear 回执缺 `requestId` |
| `acp:logout` | S→C | `{requestId, sessionId}` | agent-gear payload 缺 `requestId` |
| `acp:logout:result` | C→S | `{requestId, success, sessionId, error?}` | agent-gear 回执缺 `requestId` |

**Redis（新增通道与结果键）**：

| 名称 | 方向 | Payload / 语义 |
|------|------|------|
| `session:command` type=`acp:authenticate` | agent-api → controller-api | `{type, requestId, sessionId, controllerId, methodId, input?}` |
| `session:command` type=`acp:logout` | agent-api → controller-api | `{type, requestId, sessionId, controllerId}` |
| `session:auth`（**新增通道**） | controller-api → agent-api | `{sessionId, event: 'auth:required' \| 'auth:changed', authRequired, authMethods?, error?}` |
| `acp:authenticate:{requestId}`（结果键，EX 120） | controller-api → agent-api | `{success, error?}`；agent-api 轮询 500ms × 120（60s 上限） |
| `acp:logout:{requestId}`（结果键，EX 120） | controller-api → agent-api | 同上 |
| `session:{sessionId}:authMethods` / `:authRequired`（EX 86400） | controller-api 既有缓存 | 复用不动（acp-session-manager.ts:855-859） |

## 4. 数据模型

### 4.1 数据库设计

**零新增集合、零迁移**。复用既有字段（两镜像模型同步声明）：

#### 集合: sessions（字段复用，无变更）

| 字段 | 类型 | 说明 |
|------|------|------|
| authRequired | Boolean，默认 false | 是否需要认证（写方 controller-api） |
| authMethods | [{id, kind, name, description, url}]，默认 [] | Agent 声明的可用认证方式（写方 controller-api） |

- agent-api：`servers/agent-api/src/models/session.ts:38-39`，读路径 `services/session.ts:1523-1524`（`mapSession`）+ `mapAuthMethods`（1550-1561，kind 白名单 `env_var/terminal/agent`，非法置 null）。
- controller-api：`servers/controller-api/src/models/session.ts:34-35`，写路径 `acp-session-manager.ts:192-209`（start）/ `657-665`（resume）。

**状态写口径（本次统一）**：controller-api 保持 Session 认证状态**单一写方**——

| 时机 | authRequired | 发布 `session:auth` |
|------|------|------|
| `acp:auth:required` 上行 / start、resume result 带非空 `authMethods` | true | `auth:required` |
| `acp:authenticate:result` success | false | `auth:changed {authRequired:false}` |
| `acp:authenticate:result` 失败 | 保持 true | `auth:changed {authRequired:true, error}` |
| `acp:logout:result` success | true（authMethods 保留） | `auth:required`（引导重新认证） |
| `acp:logout:result` 失败 | 不变 | `auth:changed {authRequired, error}` |

### 4.2 缓存设计

| Key | TTL | 说明 |
|------|------|------|
| `acp:authenticate:{requestId}` | 120s | 认证结果键（新） |
| `acp:logout:{requestId}` | 120s | 登出结果键（新） |
| `session:{sessionId}:authMethods` / `:authRequired` | 86400s | 既有能力缓存，不动 |

## 5. 技术实现方案

### 5.1 核心流程

认证流程（`auth:required` 上行 + `authenticate` 下行闭环）：

```mermaid
sequenceDiagram
    participant AG as agent-controller (agent-gear)
    participant CA as controller-api
    participant R as Redis
    participant AA as agent-api
    participant W as agent-web

    AG->>AG: initialize 返回 authMethods（toAuthMethods 归一化）
    AG->>CA: acp:auth:required {sessionId, authMethods}
    CA->>CA: 落库 Session.authRequired=true / authMethods
    CA->>R: publish session:auth {event:auth:required}
    R->>AA: session-auth-subscriber 订阅
    AA->>W: SSE auth:required {authMethods}
    W->>W: SessionAuthCard 按 kind 渲染指引/表单/授权链接

    W->>AA: mutation authenticateAcpSession(sessionId, methodId, input)
    AA->>CA: publish session:command {type:acp:authenticate, requestId, methodId, input}
    CA->>AG: socket.emit acp:authenticate {requestId, sessionId, methodId, input}
    AG->>AG: connection.authenticate({methodId, input})（凭据仅内存）
    AG->>CA: acp:authenticate:result {requestId, success, error?}
    CA->>CA: 落库 authRequired=false / 保持 true
    CA->>R: SET acp:authenticate:{requestId}（EX 120）
    CA->>R: publish session:auth {event:auth:changed}
    R->>AA: 轮询读取结果键 + 订阅 auth:changed
    AA-->>W: AuthenticateSessionPayload {success, authRequired, error}
    AA->>W: SSE auth:changed {authRequired}
    W->>W: 成功收起卡片 / 失败展示原因可重试
```

登出流程：

```mermaid
sequenceDiagram
    participant W as agent-web
    participant AA as agent-api
    participant CA as controller-api
    participant AG as agent-controller

    W->>W: SessionHeader 菜单「登出」→ 二次确认
    W->>AA: mutation logoutAcpSession(sessionId)
    AA->>CA: publish session:command {type:acp:logout, requestId, sessionId, controllerId}
    CA->>AG: socket.emit acp:logout {requestId, sessionId}
    AG->>AG: connection.logout({})
    AG->>CA: acp:logout:result {requestId, success, error?}
    CA->>CA: 成功：authRequired=true（authMethods 保留）
    CA-->>AA: SET acp:logout:{requestId} + publish session:auth auth:required
    AA-->>W: true / GraphQLError(error)
    W->>W: 成功 toast + 重新展示认证引导卡片
```

### 5.2 关键实现点

#### 实现点 1: agent-gear 对齐契约 `requestId` / `input`（packages/agent-controller）

- `bridge.ts`：`authenticate(methodId, input?)` → `connection.authenticate({ methodId, input })`（700-705 行现状缺 `input`）；`AcpAuthMethodData` / `toAuthMethods`（68-73、214-232 行）不动。
- `socketio-client.ts`：`AcpAuthenticatePayload` / `AcpLogoutPayload`（249-256 行）补 `requestId`（必填）与 `input`（可选）；监听器（1455-1493 行）回执 `acp:authenticate:result` / `acp:logout:result` 回带 `requestId`。
- 凭据红线：`input` 仅内存透传，**不落库、不进日志**（`log.info` 只记 `sessionId/methodId`）。
- 版本：`packages/agent-controller/package.json` `2.24.0 → 2.25.0`（`AGENTS.md` 版本文案 2.23.0 漂移同修）。
- 风险点：旧版 agent-gear（≤2.24.x）回执无 `requestId`——controller-api 按 sessionId 兜底匹配（见实现点 2）。

#### 实现点 2: controller-api 上行接线 + 中继服务（servers/controller-api）

- `socketio.ts` `onEvent` 白名单新增三个监听（模式同 `acp:protocol-version-mismatch` 531-548 行）：
  - `acp:auth:required` → `acpAuthService.handleAuthRequired`（落库 + 发布 `session:auth` `auth:required`）；
  - `acp:authenticate:result` / `acp:logout:result` → `acpAuthService.handleAuthenticateResult / handleLogoutResult`（落库状态 + 写结果键 + 发布 `auth:changed` / `auth:required`）。
- 新增 `services/acp-auth-service.ts`（形态同 `fs-read-file-service.ts:23-52`）：
  - `handleAuthenticate(command)` / `handleLogout(command)`：`Controller.findById(keyId)` → `sessionService.getSocketId` → `socket.emit('acp:authenticate' | 'acp:logout', withTraceMeta({requestId, sessionId, methodId, input}))`；控制器离线/查不到时写结果键 `{success:false, error:'controller offline'}`（比照 fs:read-file 的容错，但**必须写结果键**让发起方明确失败，不留悬挂）。
  - 结果键写入 `acp:authenticate:{requestId}` / `acp:logout:{requestId}`（`EX 120`）。
  - **旧版兜底**：内存 pending 表（sessionId → requestId，单 in-flight）；`*:result` 缺 `requestId` 时按 sessionId 匹配最近 pending 写键（D5）。
  - 认证状态落库复用 `acp-session-manager.ts` 的 `authMethods`/`authRequired` 写口径（抽公共 `applySessionAuthState`，start/resume 192-209、657-665 行同源）。
- `session-command.ts` `dispatchCommand`（153-213 行白名单）新增两个分支：`acp:authenticate`（`requestId`/`controllerId`/`sessionId`/`methodId` 必填，缺任一忽略不分发）、`acp:logout`（`requestId`/`controllerId`/`sessionId`）。

#### 实现点 3: agent-api 会话认证域服务与 GraphQL 双写（servers/agent-api）

- 新增 `services/session-auth-service.ts`（发起侧唯一读写口）：
  - `authenticate({userId, sessionId, methodId, input})`：会话归属校验（比照 `sessionService` actorFilter，`Session not found`）→ `publish('session:command', {type:'acp:authenticate', requestId: randomUUID(), ...})` → 轮询 `acp:authenticate:{requestId}`（500ms × 120，60s 上限）→ 映射 `AuthenticateSessionPayload`（超时 `{success:false, authRequired:true, error:'authentication timed out'}`）。
  - `logout({userId, sessionId})`：同型，返回 `true` / 抛 `GraphQLError(error)`。
- GraphQL 双写（契约 ↔ 手写 schema，守卫测试先行红）：
  - `graphql/schemas/session.ts` 补 `AuthenticateSessionPayload`（对齐契约 535-539）、`authenticateAcpSession` / `logoutAcpSession`（对齐 619-620）；
  - `graphql/resolvers/session.ts` 补两个 mutation resolver（模式同 `archiveSession` 369-384 行：`Not authenticated` → service → 错误透传）；`resolvers/index.ts` Mutation spread 登记核对；
  - `graphql/schemas/session.test.ts` 双写守卫扩展（`parse/print` 对齐断言）。
- SSE：`services/session-sse.ts` 新增 `pushToSession(sessionId, event)`（向该会话全部连接写 `data:` 行）与事件类型 `auth:required` / `auth:changed`；新增 `services/session-auth-subscriber.ts`（模式同 `harness-login-subscriber.ts`）订阅 `session:auth` → `pushToSession`；`src/index.ts` 启动注册。
- `GET /api/session/:id/stream` 路由（`routes/session-stream.ts:79-96`）零改动，连接初态由 GraphQL `Session.authRequired/authMethods` 兜底。

#### 实现点 4: agent-web 认证交互（apps/agent-web）

- `graphql/mutations.ts` 新增 `AUTHENTICATE_ACP_SESSION` / `LOGOUT_ACP_SESSION`（gql 字符串，含 `AuthenticateSessionPayload` 选择集）；`graphql/types.ts` 补类型。
- 新增 `components/session/SessionAuthCard.tsx` 认证引导卡片（嵌入 `SessionView` 顶部，会话维度）：
  - `Session.authRequired` 或 SSE `auth:required` 驱动出现；按 `authMethods[].kind` 渲染：
    - `env_var`：信息输入表单（敏感值 `type="password"`，提交后不回显）→ `authenticateAcpSession(methodId, input)`；
    - `terminal`：操作指引（description / 命令信息展示 + 复制）→ 「已完成，发起认证」→ `authenticateAcpSession(methodId)`；
    - `agent`：说明 + 授权链接（复制 / 新页打开，`url`）→ 「已完成授权，发起认证」；
    - `kind` 为 null / 未知：通用形态（description + 「发起认证」按钮，D11）。
  - 进行中状态防抖（按钮 disabled）、失败原因展示 + 重试、成功收起卡片；凭据不回显。
  - 状态收敛范式复用 `HarnessLoginDialog` / `stores/harnessLoginDialog` 的单例 + 终态单调思路，但按会话维度落 `SessionView` 内部状态（不做全站单例弹窗，D10）。
- `SessionView.tsx` EventSource `onmessage` switch（386-470 行）新增 `auth:required` / `auth:changed` case。
- `SessionHeader.tsx` 溢出菜单（234-342 行）新增 `DropdownMenuItem`「登出」（`data-testid="overflow-logout"`，仅 `Session.authMethods` 非空时展示）→ `ConfirmDialog` 二次确认 → `logoutAcpSession` → 成功 toast「已登出」+ 卡片重现 / 失败 toast 原因（D8 语义：失败抛 GraphQL error）。
- 无认证能力会话零新增展示（回归口径）。

#### 实现点 5: 契约与文档收口

- `contracts/agent-session.openapi.yaml`：SSE 事件区增补 `auth:changed` 样例与 `auth:required` / `auth:changed` 口径注记（`auth:required` 样例已见 69 行）。
- `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md`：**零结构变更**（619-620、§2.25-2.29 已定义；实现对齐契约，缺口见 3.2 表）。
- 领域模型同步：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（领域事件表补 `session:auth` 通道与 SSE `auth:required`/`auth:changed`、认证状态口径段）、`01-聚合与实体.md`（`Session.authRequired`/`authMethods` 字段级明细）；`02-上下文地图.md` 上下文边界/依赖无变化（认证状态属「会话与交互」既有职责，不新增集成方向）。

## 6. 技术决策

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|------|--------|--------|---------|------|
| D1 | 认证/登出结果回传机制 | Redis 结果键 + 发起方轮询（fs:read-file 模式） | controller-api `registerPendingRequest` 内存等待（acp-session-manager 模式） | A | controller-api 保持无状态中继、多副本安全；超时口径归发起方；与 `fs:read-file`/`workflow-templates:scan` 族一致 |
| D2 | 认证操作超时口径 | 15s（fs:read-file 同款 500ms×30） | 60s（500ms×120，结果键 TTL 120s） | B | 认证可能含人工操作（终端登录/第三方授权），15s 必然误超时；超时返回 error 允许重试 |
| D3 | 上行认证状态事件通道 | 复用 `session:status` 附加字段 | 新增专用通道 `session:auth`（`auth:required`/`auth:changed`） | B | 认证状态是独立领域事件，SSE 契约已有独立 `auth:required` 事件；比照 `harness:login:*` 专用通道族先例；避免混入会话状态机 payload |
| D4 | Session 认证状态写方 | controller-api 单一写方 | agent-api 回写 | A | 与现状一致（acp-session-manager 落库），避免双写竞争；agent-api 只读透出 |
| D5 | WS payload 与契约不一致（缺 `requestId`/`input`） | 改契约迁就实现 | 以契约为准修实现 + 旧版按 sessionId 兜底匹配 | B | 契约 §2.26-2.29 为已评审口径（`requestId` 关联并发请求）；兜底保证旧版 agent-gear 可用 |
| D6 | `connection.authenticate` 入参 | 只传 `methodId`（现状） | 透传 `{methodId, input}` | B | 契约 §2.26 要求 `input`（如环境变量值）；凭据仅内存透传、不落库、不进日志（契约红线） |
| D7 | 登出后状态语义 | 保持 `authRequired` 不变 | `authRequired=true` + 重发 `auth:required` 引导重新认证 | B | 登出=回到未认证状态，与用户预期和 PRD 功能点 3 一致；`authMethods` 保留可直接再认证 |
| D8 | GraphQL 失败表达 | 两操作统一抛错 | `authenticateAcpSession` 走 `{success:false,error}`；`logoutAcpSession` 抛 `GraphQLError` | B | 契约 `AuthenticateSessionPayload` 自带 `error` 字段即为失败表达设计；`logoutAcpSession: Boolean!` 无 error 位，失败走 GraphQL error（同 `respondElicitation` 口径） |
| D9 | 前向兼容（ACP v2 `auth/login`/`auth/logout`） | 全链路使用协议方法名 | 协议方法名收敛于两个适配层（agent-controller wire 适配、controller-api 中继适配），agent-api service/GraphQL/SSE 与 agent-web 全部协议无关命名 | B | Phase 1 升级仅改适配映射与命令 type 常量表；`AuthMethodKind`（env_var/terminal/agent）已是平台抽象枚举；GraphQL 名 `authenticateAcpSession`/`logoutAcpSession` 协议无关 |
| D10 | 认证引导 UI 形态 | 全站单例弹窗（HarnessLoginDialog 同款） | 会话内引导卡片（`SessionAuthCard` 嵌入 SessionView）+ Header 菜单登出 | B | 认证与会话强绑定（多会话可同时各自待认证），单例弹窗会互相抢占；仍复用其防抖/终态收敛范式 |
| D11 | 未知 `kind` 处理 | 隐藏该方式 | 通用形态（description + 「发起认证」） | B | `AuthMethodKind` 契约可空（`mapAuthMethods` 非法置 null）即为前向兼容预留；不阻断用户 |
| D12 | 版本与门禁 | 提升 controller-api 注册门禁 | agent-gear 2.24.0→2.25.0，major 门禁 2 不变、不设能力版本门禁 | B | 旧版已具备事件收发能力，仅缺 `requestId`，兜底匹配（D5）即可用；比照 `MIN_HARNESS_MODELS_WORKER_VERSION` 能力短路先例不做注册门禁 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | `@agentclientprotocol/sdk@1.9.0` `connection.authenticate` / `connection.logout` | agent-gear 已调用，零升级 |
| 依赖 | Redis Pub/Sub + 结果键 | 沿 `session:command` 既有基建 |
| 约束 | 凭据仅内存透传，不落库、不进日志 | 契约红线（`agent-session-websocket.md` §2.26） |
| 约束 | `kimi_code` `AcpAuthGate` / `harness:login` 链路零触碰 | 非 ACP 登录门控零回归（AC3） |
| 约束 | 契约与手写 schema 双写 + 守卫测试 | `graphql/schemas/session.test.ts` 对齐断言 |
| 约束 | 命令/事件均经 `publishJson`（`_meta.traceparent` 传播） | 可观测性契约（`contracts/observability.md`） |

## 7. 项目结构

```
packages/agent-controller/
├── package.json                          # 版本 2.24.0 → 2.25.0
└── src/
    ├── acp/bridge.ts                     # authenticate(methodId, input?) 透传 input
    └── socketio-client.ts                # payload 补 requestId/input，result 回带 requestId

servers/controller-api/src/
├── services/
│   ├── socketio.ts                       # onEvent 新增 acp:auth:required / acp:authenticate:result / acp:logout:result
│   ├── session-command.ts                # dispatchCommand 新增 acp:authenticate / acp:logout 分支
│   ├── acp-auth-service.ts               # 【新增】下行转发 + 结果键回写 + 状态落库 + 旧版兜底
│   └── acp-session-manager.ts            # authMethods/authRequired 落库口径抽公共 applySessionAuthState

servers/agent-api/src/
├── services/
│   ├── session-auth-service.ts           # 【新增】归属校验 + 命令发布 + 结果轮询
│   ├── session-auth-subscriber.ts        # 【新增】订阅 session:auth → SSE 推送
│   └── session-sse.ts                    # pushToSession + auth:required / auth:changed 事件
├── graphql/schemas/session.ts            # 双写 AuthenticateSessionPayload + 两个 mutation
├── graphql/resolvers/session.ts          # authenticateAcpSession / logoutAcpSession resolver
└── index.ts                              # subscriber 启动注册

apps/agent-web/src/
├── components/session/SessionAuthCard.tsx  # 【新增】认证引导卡片（三 kind 形态 + 未知降级）
├── components/session/SessionHeader.tsx    # 溢出菜单「登出」+ 二次确认
├── components/session/SessionView.tsx      # SSE auth:required / auth:changed case + 卡片挂载
└── graphql/mutations.ts / types.ts         # AUTHENTICATE_ACP_SESSION / LOGOUT_ACP_SESSION

contracts/
└── agent-session.openapi.yaml            # SSE auth:changed 样例与口径注记

docs/knowledges/domain/50-会话与交互/
├── 00-上下文概览.md                       # 领域事件 + 认证状态口径
└── 01-聚合与实体.md                       # Session.authRequired / authMethods 字段级明细
```

## 8. 测试策略

### 8.1 测试覆盖要求

- 单元测试覆盖率 ≥ 80%（新增模块接近 100%）。
- TDD 红-绿-重构：先写行为测试（红），再写最小实现（绿），全绿后重构。
- API 测试覆盖 `authenticateAcpSession` / `logoutAcpSession` 全链（fake controller relay 模式，比照 `tests/api` 既有中继测试）。

### 8.2 测试类型

| 类型 | 工具 | 覆盖范围 |
|------|------|---------|
| 单元测试 | vitest | agent-gear / controller-api / agent-api / agent-web 组件 |
| 双写守卫 | vitest（parse/print 对齐） | 契约 ↔ 手写 schema |
| API 测试 | tests/api | GraphQL 全链（含 fake controller relay） |
| E2E 测试 | tests/e2e（Playwright） | 认证/登出用户闭环 |
| 回归 | 既有全量 | AcpAuthGate / harness:login 零回归 |

### 8.3 测试矩阵（TDD）

| 编号 | 层 | 行为断言 |
|------|-----|---------|
| T-AGC1~4 | agent-gear | `acp:authenticate`/`acp:logout` 收 `requestId` 并回带；`connection.authenticate({methodId, input})` 透传 `input`；`input` 不进日志/不落库；bridge 未初始化抛错路径 |
| T-CAU1~4 | controller-api | `acp:auth:required` 上行落库 `authRequired/authMethods` + 发布 `session:auth auth:required`；start/resume result 与上行同口径（公共 `applySessionAuthState`）；`auth:changed` 发布 |
| T-CAD1~5 | controller-api | dispatch 白名单分支必填校验（缺字段忽略不分发）；`socket.emit` payload 含 `requestId`/`input`；结果键写入 TTL 120；旧版无 `requestId` 按 sessionId 兜底；控制器离线写失败结果键不悬挂 |
| T-AGS1~4 | agent-api | 归属校验拒绝非本人；命令发布 payload 形态；结果轮询成功/失败/超时映射 `AuthenticateSessionPayload`；`logout` 失败抛 `GraphQLError` |
| T-AGG1~2 | agent-api | schema 双写守卫（`AuthenticateSessionPayload` + 两 mutation 对齐契约）；resolver 登记核对 |
| T-SSE1~3 | agent-api | `pushToSession` 只推目标会话连接；`auth:required`/`auth:changed` 事件形态；连接初态由 GraphQL 兜底 |
| T-WEB1~5 | agent-web | 卡片按 kind 渲染三形态 + 未知 kind 降级；认证成功收起/失败展示可重试 + 防抖；登出入口仅 `authMethods` 非空展示 + 二次确认；SSE 实时出现/收起；无认证会话零新增展示 |
| T-REG1~2 | 回归 | `AcpAuthGate`（kimi_code）行为断言不触碰；`harness:login` 全链路既有测试全绿 |
| API-ACPAUTH1~3 | tests/api | `authenticateAcpSession` 成功/失败/超时；`logoutAcpSession` 成功/失败；非归属人拒绝 |
| E2E-ACPAUTH1~3 | tests/e2e | 认证引导实时出现并完成认证闭环；登出闭环后重新引导；无需认证会话零回归 |

## 9. 部署方案

### 9.1 发布顺序

1. agent-gear `2.25.0` 发布（npm）→ 云电脑 worker 镜像升级（自动升级链路覆盖）；
2. controller-api（上行/中继接线，含旧版兜底）；
3. agent-api（GraphQL/SSE）；
4. agent-web（交互）。

旧版 agent-gear（≤2.24.x）下全链路可用（`requestId` 走 sessionId 兜底），无强制门禁，可灰度升级。

### 9.2 配置管理

无新增配置项 / 环境变量；结果键 TTL 与轮询上限为模块常量（120s / 500ms×120）。

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] Contract 评审通过（`agent-session.openapi.yaml` 增补 `auth:changed`）
- [ ] 领域模型已同步更新（`docs/knowledges/domain/50-会话与交互`）
- [ ] AC1：ACP Server 在 `initialize` 返回 `authMethods` 或触发认证需求时，前端实时收到提示并可完成 `authenticate` 流程
- [ ] AC2：前端触发 `logout`，请求经 agent-api → controller-api → agent-controller 完整下发至 ACP Server 并返回明确结果
- [ ] AC3：controller-api / agent-api / agent-web 单元/集成测试（TDD）补齐，`kimi_code` `AcpAuthGate` 等非 ACP 登录门控零回归
- [ ] AC4：契约与领域模型有调整处已同步（`contracts/` 与 `docs/knowledges/domain/`）
- [ ] E2E 测试通过

## 11. 相关文档

- 关联 PRD：`docs/product/draft/20261129-acp-auth.md`
- 关联 Contract：`contracts/agent-session.graphql`（535-539、619-620）、`contracts/agent-session-websocket.md`（§2.25-2.29）、`contracts/agent-session.openapi.yaml`（SSE 事件）
- 需求来源：[Issue #628](https://github.com/Deliay/z-agent-gear/issues/628)、[调研报告 #623](https://github.com/Deliay/z-agent-gear/issues/623)、[Phase 0 #626](https://github.com/Deliay/z-agent-gear/issues/626)
- 开发规范：`docs/engineering/common-rules.md`（Domain Model Sync / TDD）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`
- 代码事实核对记录：见各节文件:行号引用（以 5bca49a9 主干为基线核对）
