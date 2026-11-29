---
description: Harness 登入作为可选项技术提案——可行性调研（登录态持久、每会话强制登录为实现选择）、登入/登出发起点收敛到设置主动发起、去强制化与登录态长期保持、主动登入/登出/状态命令接线、与 ACP 会话认证（#628）正交零回归
type: Permanent
---

# Harness 登入作为可选项 - 技术提案

**功能名称**: Harness 登入作为可选项（设置中主动发起）
**关联 PRD**: `docs/product/draft/20261129-harness-login-optional.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-29
**作者**: ZeroAsh Agent
**feat-branch**: `feat/harness-login-optional`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（`02-上下文地图.md` 无上下文边界/依赖变化，不改）

## 1. 概述

### 1.1 背景

需求来源 Issue #633「Harness登入作为可选项」：把 Harness（Agent 工具）登入 / 登出的**发起权**从「每个会话自动发起」改为「设置中主动发起」。当前平台把登录绑定在每一次会话上，用户每新建 / 恢复 / 继续会话都被系统自动发起一次 Harness 登入、并随会话暴露登出入口，重复打扰且强制感强。而登录态在登录完成后通常长期保持，并不需要每个会话重登。

当前代码中「每会话发起登入 / 登出」由**两条正交链路**共同造成（口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`「ACP 认证状态」：工具级登录门控 `AcpAuthGate`/`harness:login` 与 ACP 协议认证 `acp:auth:required` 正交、互不替代）：

- **机制 A｜Harness 工具登录门控**（`packages/agent-controller`，仅 `kimi_code`）：会话 `acp:start` / `acp:resume` / `acp:probe-options` 前无条件 `await authGate.ensure(...)` 拉起 `kimi login` 设备码登录（`packages/agent-controller/src/socketio-client.ts:785/:828/:1010`）。
- **机制 B｜ACP 会话认证**（Issue #628 刚落地）：`initialize` 后 `authMethods` 非空即发 `acp:auth:required`（`packages/agent-controller/src/acp/bridge.ts:890`），每会话展示认证卡片 + 登出入口。

### 1.2 目标

1. **发起点收敛设置**：新增设置「Harness 登录管理」作为主动登入 / 登出 / 登录状态的唯一入口；会话侧不再自动发起登入 / 登出。
2. **去强制化**：会话 `acp:start` / `acp:resume` / `acp:probe-options` 不再强制拉起 `kimi login`；未登录时给温和提示引导去设置登录，不阻断。
3. **登录态长期保持**：登录一次后长期有效，去掉「5 分钟进程内 TTL 强制重登」；登录态以 harness 凭据存在性为准。
4. **主动登出**：设置中主动登出，映射为「清除 / 失效 Harness 登录态」。
5. **状态可见**：设置中实时展示当前登录状态（轻量探测，不触发登录流程）。
6. **零回归**：无需登录的 Agent 工具、以及 #628 ACP 会话认证语义零变化。

### 1.3 范围

**做**：可行性调研结论落地、设置「Harness 登录管理」区块、主动登入 / 登出 / 状态的 GraphQL + WS 命令接线（agent-api / controller-api / agent-gear 三层）、`AcpAuthGate` 去强制化与登录态保持改造、设置页交互、领域模型同步、TDD 测试。
**不做**：ACP 会话认证（机制 B）的每会话卡片 / 登出语义改造（保持 #628，列为可选后续项，见 D6）；deepseek / opencode 等「平台 Key、无交互登录」的 harness 登录面（不展示登录入口）；登录凭据本身的存储与刷新实现（属 Harness 自身）；新增数据集合与迁移。

### 1.4 可行性调研结论（Issue #633「调研一下是否能支持」）

> **结论：支持。** 「把 Harness 登入 / 登出改为设置中主动发起、登录态长期保持」在当前架构下可行；「每会话都发起登入」是**平台自身的实现选择**，并非 Harness 或协议的硬约束。登出为**部分支持**（需实现期确认 kimi 的登出能力，否则以「清除登录态」近似）。

| # | 调研点 | 证据（代码 / 契约事实） | 可行性 |
|---|--------|------------------------|--------|
| F1 | 登录态持久、跨会话保持 | `KimiLoginFlow` 在 `hadToken` 时走 `ensureFresh()`、不触发设备码（`docs/engineering/plan/20261025-feat-kimi-code-harness.md` A2）；凭据落容器 `~/.kimi-code/credentials/*.json`，跨会话 / 跨进程保持 | ✅ 登录一次长期有效，无需每会话重登 |
| F2 | 「每会话登入」是实现选择 | 三处无条件 `await authGate.ensure(...)`（`socketio-client.ts:785/:828/:1010`）；非硬约束，可改为「设置主动发起」 | ✅ 可去强制化 |
| F3 | 5 分钟 TTL 导致频繁重登 | 进程内缓存 `KIMI_AUTH_CACHE_TTL_MS` 默认 300000ms（`kimi-login.ts:8`）；过期即重跑 `kimi login`，已登录也 `ensureFresh()` 网络刷新（A14） | ✅ 去掉 TTL 强制重登、改登录态判定即可 |
| F4 | probe 放大触发面 | 仅打开新建会话弹窗选 `kimi_code` 即 `GET_ACP_SERVER_OPTIONS` → `acp:probe-options` → 闸门（`NewSessionDialog.tsx:225` 等） | ✅ 去掉 probe 侧强制闸门即消除 |
| F5 | 登出能力 | `KimiLoginFlow` 仅用 `args ?? ['login']`（`kimi-login.ts:168`），无 logout 子命令；机制 B 有 ACP `connection.logout`（`bridge.ts:762`） | ⚠️ 部分支持：kimi CLI 是否有 `logout` 待实现期确认；否则以「清除凭据 / 失效登录态」近似登出 |
| F6 | 多 harness 边界 | 仅 `kimi_code` 有交互式设备码登录；deepseek_harness / opencode 用平台模型 Key（`ZAG_MODEL_API_KEY`），无交互登录 | ✅ 「主动登入」仅对需交互登录的 harness 展示，其余不展示入口 |
| F7 | 运行环境重建 | 云电脑容器重建后凭据随容器丢失（在容器 home 内） | ✅ 按未登录处理，引导去设置重新登录（属预期边界） |

## 2. 技术架构

### 2.1 系统架构图（目标态）

```mermaid
graph TD
    subgraph Frontend[apps/agent-web]
        SettingsSection[设置 · Harness 登录管理]
        HarnessDialog[HarnessLoginDialog 设备码弹窗（复用）]
        SessionNudge[会话 · 未登录温和提示]
    end
    subgraph AgentApi[servers/agent-api]
        GQL[GraphQL: startHarnessLogin / logoutHarness / harnessLoginStatus]
        Svc[harness-login-service]
        Sse[SSE harness_login_required/resolved]
    end
    subgraph ControllerApi[servers/controller-api]
        Hlm[harness-login-manager 扩展]
    end
    subgraph AgentGear[packages/agent-controller]
        Gate[AcpAuthGate 去强制化 + 登录态保持]
        KimiLogin[KimiLoginFlow 复用]
    end

    SettingsSection --> GQL
    GQL --> Svc
    Svc -->|harness:login:start / harness:logout / harness:login:status 下行| Hlm
    Hlm -->|定向 emit| Gate
    Gate --> KimiLogin
    KimiLogin -->|harness:login:required / succeeded / failed 上行| Hlm
    Hlm -->|Redis harness:login:*| Svc
    Svc --> Sse
    Sse --> HarnessDialog
    Gate -. 登录态保持 .-> SessionNudge
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React + TS + Vite（apps/agent-web） | 设置区块组件 + 复用 HarnessLoginDialog |
| 后端 | Node.js + Express + GraphQL + Mongoose（servers/agent-api） | 设置聚合 / mutation / service / SSE |
| 中继 | Node.js + Socket.IO + Redis（servers/controller-api） | harness-login-manager 命令接线 |
| 执行侧 | packages/agent-controller（agent-gear） | AcpAuthGate 改造、KimiLoginFlow 复用 |
| 缓存 | Redis | 命令结果键 + 登录状态轻量缓存（可选） |

### 2.3 模块划分

```mermaid
graph LR
    A[设置 Harness 登录区块] --> B[agent-api harness-login-service]
    B --> C[controller-api harness-login-manager]
    C --> D[agent-gear AcpAuthGate / KimiLoginFlow]
    D --> E[(Harness 凭据 容器内)]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 设置 · Harness 登录管理 | 主动登入 / 登出 / 状态展示 | `useSettingsOverview()` 聚合、动作按钮 + 确认 + toast、复用 HarnessLoginDialog |
| agent-api harness-login-service | 主动登入 / 登出 / 状态编排 | publish 命令 → 轮询 Redis 结果键（对齐 `session-auth-service` 500ms×120） |
| controller-api harness-login-manager | 下行命令 → 定向 emit、上行事件收敛 | 仿 `harness:login:cancel` 定向 emit（`harness-login-manager.ts:281`） |
| agent-gear AcpAuthGate | 去强制化、登录态保持 | 去掉 probe/start/resume 强制闸门与 5 分钟 TTL；登录态判定改「凭据存在 + 轻量探测」 |
| agent-gear KimiLoginFlow | 复用设备码登录流程 | 仅设置主动登入时拉起；复用 `HarnessLoginDialog` 设备码 UI |

## 3. API 设计

### 3.1 API 契约（GraphQL）

契约落点：`contracts/settings.graphql`（登录状态并入设置聚合只读分支 + degrade）、`contracts/agent-session.graphql`（主动登入 / 登出 mutation）。

#### Query：设置聚合只读分支 `harnessLoginStatus`

```graphql
# contracts/settings.graphql — SettingsOverview 增补分支（+ resolvers/settings.ts degrade 分支）
extend type SettingsOverview {
  "按控制器 + harness 类型的登录状态（轻量探测派生，不落库）"
  harnessLoginStatus: [HarnessLoginStatus!]!
}

type HarnessLoginStatus {
  controllerId: ID!
  serverType: String!      # 目前仅 kimi_code 需交互登录
  requiresLogin: Boolean!  # 该 harness 是否需要交互登录（deepseek/opencode=false → 不展示入口）
  loggedIn: Boolean!
  account: String          # 仅日志/事件透出（providerName，如 managed:kimi-code），非用户身份，可空
}
```

#### Mutation：主动发起登入 / 登出

```graphql
# contracts/agent-session.graphql — 主动发起（设置侧入口）
type HarnessLoginRequest {
  requestId: ID!
  controllerId: ID!
  serverType: String!
  url: String        # 设备码授权链接（需交互登录时）
  userCode: String   # 设备码验证码
  expiresAt: DateTime
}

extend type Mutation {
  "设置中主动发起 Harness 登入（拉起设备码登录，返回授权链接/验证码供前端展示）"
  startHarnessLogin(controllerId: ID!, serverType: String!): HarnessLoginRequest!
  "设置中主动登出 Harness（映射为清除/失效登录态）"
  logoutHarness(controllerId: ID!, serverType: String!): Boolean!
}
```

复用既有 `respondHarnessLogin(requestId, action:cancel)`（`agent-session.graphql:641-643`）取消进行中登录。

### 3.2 内部接口（WebSocket / Redis）

契约落点：`contracts/agent-session-websocket.md`（新增 Server→Controller 下行命令，仿 §`harness:login:cancel` 的定向 emit 形态）。

| 方向 | 事件 | 载荷 | 语义 |
|------|------|------|------|
| Server→Controller | `harness:login:start` | `{requestId, controllerId, serverType}` | 设置主动发起登入，controller-api 定向 emit 到目标 socket，agent-gear 拉起 `KimiLoginFlow` |
| Server→Controller | `harness:logout` | `{requestId, controllerId, serverType}` | 主动登出，agent-gear 清除 / 失效登录态 |
| Server→Controller | `harness:login:status` | `{requestId, controllerId, serverType}` | 轻量探测登录态（不触发登录流程） |
| Controller→Server | `harness:login:required` | 复用既有 | 设备码登录进行中，携带 `url`/`userCode`（供 HarnessLoginDialog） |
| Controller→Server | `harness:login:succeeded` / `failed` | 复用既有 | 登入 / 登出 / 探测结果回执（带 `requestId`） |
| Server→Controller | `harness:login:cancel` | 复用既有 | 取消进行中登录（`harness-login-manager.ts:281`） |

结果回执经 Redis 结果键（对齐 `acp:logout:{requestId}`，`EX 120`）：`harness:login:{requestId}` / `harness:logout:{requestId}` / `harness:login:status:{requestId}`。

## 4. 数据模型

### 4.1 数据库设计

**零新增集合、零迁移**：

- **登录态不落库**：Harness 登录态以容器 / 机器内凭据存在性为准（如 `~/.kimi-code/credentials/*.json`），属 Harness 自身凭据，平台不存储、不复制。
- **设置页登录状态 = 派生读模型**：`harnessLoginStatus` 由轻量实时探测得出（`harness:login:status`），不持久化。
- **命令回执**：Redis 结果键 `harness:login|logout|login:status:{requestId}`（`EX 120`），不入 Mongo。

### 4.2 缓存设计

| Key | 内容 | TTL | 说明 |
|-----|------|-----|------|
| `harness:login:{requestId}` | 登入结果 | EX 120 | agent-api 轮询消费 |
| `harness:logout:{requestId}` | 登出结果 | EX 120 | 同上 |
| `harness:login:status:{requestId}` | 登录态探测结果 | EX 120 | 同上 |
| `harness:login:state:<controllerId>:<serverType>`（可选） | 登录态轻量缓存 | 短 TTL（如 60s） | 仅缓存探测结果，**不再**作为强制重登依据 |

> **去强制化关键点**：移除 agent-gear 进程内 `KIMI_AUTH_CACHE_TTL_MS`（5 分钟）「TTL 过期即重跑 `kimi login`」的语义；登录态判定改为「凭据存在（+ 可选轻量 freshness）」，**不**因 TTL 过期而强制重登。

## 5. 技术实现方案

### 5.1 核心流程

设置主动登入（替代每会话自动登入）：

```mermaid
sequenceDiagram
    participant U as 用户
    participant F as agent-web 设置
    participant A as agent-api
    participant C as controller-api
    participant G as agent-gear
    participant K as Harness(kimi)

    U->>F: 设置点击「主动登入」
    F->>A: startHarnessLogin(controllerId, serverType)
    A->>C: publish harness:login:start
    C->>G: 定向 emit harness:login:start
    G->>K: 拉起 kimi login（KimiLoginFlow）
    K-->>G: 设备码 url/userCode
    G-->>C: harness:login:required
    C-->>A: Redis harness:login:required
    A-->>F: SSE harness_login_required
    F->>U: 复用 HarnessLoginDialog 展示设备码
    U->>K: 完成授权
    K-->>G: login 成功（凭据落盘）
    G-->>C: harness:login:succeeded
    C-->>A: Redis 结果键 harness:login:{requestId}
    A-->>F: 返回成功 + 状态更新
    F->>U: 提示已登录，状态=已登录
```

会话使用（去强制化、登录态保持）：

```mermaid
sequenceDiagram
    participant U as 用户
    participant F as agent-web 会话
    participant G as agent-gear
    participant K as Harness(kimi)

    U->>F: 创建/恢复/继续会话（选 kimi_code）
    Note over G: 不再 authGate.ensure 强制拉起 kimi login
    G->>K: 直接启动会话（凭据存在即用）
    alt 已登录
        K-->>G: 正常工作
        G-->>F: 正常使用（无登录干扰）
    else 未登录
        K-->>G: 需登录
        G-->>F: 温和提示「需登录」并引导去设置
        F->>U: 提示 + 前往设置登录引导（不阻断）
    end
```

主动登出：

```mermaid
sequenceDiagram
    participant U as 用户
    participant F as agent-web 设置
    participant A as agent-api
    participant G as agent-gear
    U->>F: 设置点击「主动登出」→ 二次确认
    F->>A: logoutHarness(controllerId, serverType)
    A->>G: harness:logout（经 controller-api 定向 emit）
    G->>G: 清除/失效登录态（删凭据 / kimi logout / ACP logout）
    G-->>A: harness:logout 结果
    A-->>F: 成功/失败
    F->>U: 状态更新为未登录
```

### 5.2 关键实现点

#### 实现点 1: AcpAuthGate 去强制化与登录态保持

- **描述**：移除 `socketio-client.ts:785/:828/:1010` 三处 handler 头部的无条件 `await authGate.ensure(...)`，改为「不强制拉起登录」；会话 `acp:start`/`acp:resume`/`acp:probe-options` 直接放行，凭据存在即用。
- **技术细节**：`AcpAuthGate.ensure` 改为「轻量登录态判定」（凭据存在 / `harness:login:status` 探测），**不**再因 `KIMI_AUTH_CACHE_TTL_MS`（5 分钟）过期而重跑 `kimi login`；移除「已登录也 `ensureFresh()` 网络刷新」的每会话强制刷新（A14）；登录态判定结果可短 TTL 缓存（仅展示用，非强制重登依据）。未登录时上抛「需登录」信号 → 会话侧温和提示（替代原 `AuthRequiredError('Kimi Code 未登录')` 阻断）。
- **风险点**：凭据过期后会话可能失败——需在「需登录」/「登录态失效」时给清晰提示引导去设置，不静默失败。

#### 实现点 2: 主动登入命令接线（设置侧发起）

- **描述**：新增 `harness:login:start` 下行命令，由设置主动发起，复用 `KimiLoginFlow` 与 `HarnessLoginDialog`。
- **技术细节**：agent-api `startHarnessLogin` → publish `harness:login:start` → controller-api `harness-login-manager` 定向 emit（仿 `harness:login:cancel`，`harness-login-manager.ts:281`）→ agent-gear 拉起 `KimiLoginFlow`（`args:['login']`，`kimi-login.ts:168`）→ 设备码 `url`/`userCode` 经既有 `harness:login:required` 上行 → SSE `harness_login_required` → 前端复用 `HarnessLoginDialog`。登录结果经 `harness:login:succeeded/failed` + Redis 结果键回执。
- **风险点**：主动登入与在飞登录的并发互斥（复用 single-flight）；requestId 幂等。

#### 实现点 3: 主动登出命令与登录态清除

- **描述**：新增 `harness:logout` 下行命令，映射为「清除 / 失效 Harness 登录态」。
- **技术细节**：优先尝试 Harness 原生登出（如 `kimi logout` / ACP `connection.logout`，`bridge.ts:762`）；若 kimi 无 logout（`kimi-login.ts` 仅用 `login`），则以「删除 `~/.kimi-code/credentials` 等凭据」近似登出。结果经 `harness:logout:{requestId}` 回执。⚠️ **待实现期确认**：kimi CLI 是否提供 `logout`；据此在 D5 二选一。
- **风险点**：删除凭据的副作用（影响同容器其它会话）——需明确「登出 = 该 harness 登录态全局失效」语义并在 UX 二次确认。

#### 实现点 4: 设置「Harness 登录管理」区块

- **描述**：设置页新增 Harness 登录区块，展示各控制器需登录 harness 的登录状态与主动登入 / 登出入口。
- **技术细节**：新增 `components/settings/HarnessLoginSection.tsx`；数据走 `useSettingsOverview()` 聚合（写操作 `refetchQueries: SETTINGS_OVERVIEW`）；`requiresLogin=false`（deepseek/opencode）不展示登录入口；主动登入走 `startHarnessLogin` + 复用 `HarnessLoginDialog`；主动登出按钮 + `ConfirmDialog` 二次确认 + toast。NAV_ITEMS/NAV_GROUPS（`SettingsPage.tsx:54-78`）增项（或并入 `#account-section`）。
- **风险点**：多控制器 / 多 harness 维度的展示聚合；未登录 / 登录态失效文案清晰。

#### 实现点 5: 未登录温和提示（会话侧）

- **描述**：会话使用需登录 harness 且未登录时，给温和提示引导去设置登录，不阻断。
- **技术细节**：复用 / 轻量改造现有提示面（`SessionAuthCard` 或独立提示条）；跳转设置「Harness 登录管理」。不强制弹窗、不阻断其它操作。
- **风险点**：与 #628 ACP 认证卡片的视觉 / 语义区分（见 D6，机制 B 零回归）。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| D1 可行性 | 不支持，需每会话登录 | 支持，登录态保持 | **B 支持** | F1/F2/F3：登录态持久、每会话强制登录是实现选择 |
| D2 发起点 | 保留会话自动发起 | 收敛到设置主动发起 | **B** | Issue #633 诉求；去强制化、掌控感 |
| D3 登录态口径 | 5 分钟 TTL 强制重登 | 凭据存在 + 轻量探测 | **B** | F3：去掉 TTL 过期强制重登，登录一次长期有效 |
| D4 主动登入通道 | 复用 session:command | 新增 `harness:login:start` 定向 emit | **B** | 登录无 sessionId（可在无会话时发起），仿 `harness:login:cancel`（A10） |
| D5 主动登出实现 | `kimi logout` | 清除凭据近似 | **实现期二选一** | F5：`kimi-login.ts` 仅用 `login`，kimi logout 能力待确认；优先原生 logout，否则清凭据 |
| D6 与 #628 关系 | 一并改机制 B 每会话卡片/登出 | 机制 B 零回归，仅改机制 A | **B** | A/B 正交（领域模型口径）；避免与 #628 刚落地认证交互耦合回归；B 收敛到设置列为可选后续项 |
| D7 多 harness 范围 | 全 harness 展示登录入口 | 仅需交互登录的 harness | **B** | F6：deepseek/opencode 用平台 Key、无交互登录，不展示入口 |
| D8 登录状态存储 | 落库 | 轻量探测派生 | **B** | 登录态属 Harness 凭据，平台不落库；零迁移 |
| D9 前向兼容 | 绑定 kimi 具体命令 | 抽象「登入/登出/状态」 | **B** | 与具体 harness 解耦，后续 harness 演进只改适配层 |
| D10 未登录体验 | 阻断 / 强制弹窗 | 温和提示 + 引导设置 | **B** | 去强制化、掌控感；F4 消除 probe 强制触发 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | Harness 登录 / 授权能力与登录态保持 | 平台负责发起与状态管理，不替代工具实现登录 |
| 依赖 | 既有 harness:login 事件链路 | 复用 `required/succeeded/failed/cancel`，仅新增 `start/logout/status` 下行 |
| 约束 | 无需登录工具零变化 | deepseek/opencode 等不展示登录入口、行为不变 |
| 约束 | #628 ACP 会话认证零回归 | 机制 B 语义不变（D6） |
| 约束 | 登录凭据不落库、不进日志 | 契约红线，对齐 #628 凭据口径 |
| 约束 | 领域模型同步 | 随本提案同 PR 更新 `docs/knowledges/domain` |

## 7. 项目结构

```
apps/agent-web/src/
  components/settings/HarnessLoginSection.tsx     # 设置 · Harness 登录管理区块（新增）
  components/harness/HarnessLoginDialog.tsx        # 设备码弹窗（复用）
  pages/SettingsPage.tsx                            # NAV 增项 / 聚合接入
servers/agent-api/src/
  graphql/schemas/{settings,session}.ts             # harnessLoginStatus / startHarnessLogin / logoutHarness
  graphql/resolvers/{settings,session}.ts           # resolver + degrade 分支
  services/harness-login-service.ts                 # 主动登入/登出/状态编排（新增/扩展）
servers/controller-api/src/services/
  harness-login-manager.ts                          # 扩展 start/logout/status 下行 + 上行收敛
packages/agent-controller/src/
  acp/auth-gate.ts                                  # 去强制化 + 登录态保持
  harness/kimi-login.ts                             # 复用（登出能力确认）
  socketio-client.ts                                # 移除强制闸门 + 新增 start/logout/status handler
contracts/
  settings.graphql / agent-session.graphql          # 契约增补
  agent-session-websocket.md                        # 新增下行命令
docs/knowledges/domain/50-会话与交互/                # 领域模型同步
```

## 8. 测试策略

### 8.1 测试覆盖要求

- 单元测试覆盖率 ≥ 80%。
- API 测试覆盖端点：`startHarnessLogin` / `logoutHarness` / `harnessLoginStatus`。
- E2E 覆盖「设置主动登入 → 会话免登录使用 → 设置主动登出」闭环。

### 8.2 测试类型

| 类型 | 工具 | 覆盖范围 |
|------|------|---------|
| 单元 | vitest | AcpAuthGate 去强制化 / 登录态判定、KimiLoginFlow 登出、harness-login-manager 命令 |
| 集成 API | z-test | GraphQL mutation / 设置聚合 / SSE 事件 |
| E2E | z-test / Playwright | 设置主动登入/登出、会话去强制化、未登录提示 |

### 8.3 测试矩阵（TDD）

| ID | 层 | 行为 |
|----|----|------|
| T-HGG | agent-gate | 会话 start/resume/probe **不再**强制拉起 `kimi login`（去强制化） |
| T-HGL | agent-gate | 登录态保持：凭据存在即放行，不因 5 分钟 TTL 强制重登 |
| T-HGU | agent-gate | 未登录时上抛「需登录」信号（非阻断），供会话温和提示 |
| T-HGS | agent-gate | 轻量登录态探测（不触发设备码、不强制刷新） |
| T-HGO | agent-gate | 主动登出：清除/失效登录态（含 kimi logout 或清凭据分支） |
| T-HLM | controller-api | `harness:login:start/logout/status` 下行定向 emit + 上行结果收敛 |
| T-HLS | agent-api | `startHarnessLogin`/`logoutHarness` mutation + Redis 结果键轮询 |
| T-HLST | agent-api | `harnessLoginStatus` 设置聚合分支 + degrade |
| T-HSET | agent-web | 设置 Harness 登录区块：状态、登入、登出二次确认、refetch |
| T-HNUDGE | agent-web | 未登录温和提示 + 引导设置（不阻断） |
| API-HARNESSLOGIN | API | 三端点契约 + 幂等 + 超时 |
| E2E-HARNESSLOGIN | E2E | 设置主动登入→会话免登录→设置主动登出闭环；无需登录工具零变化 |

## 9. 部署方案

### 9.1 发布顺序

1. contracts 增补（settings/agent-session.graphql + agent-session-websocket.md）。
2. agent-gear（去强制化 + 登出能力，向后兼容：旧 worker 仍可被新服务调用，命令无响应按超时降级）。
3. controller-api（命令接线）→ agent-api（GraphQL/SSE）→ agent-web（设置区块）。
4. 领域模型随本 PR 同步。

### 9.2 配置管理

- `KIMI_AUTH_CACHE_TTL_MS`：语义变更（不再作为强制重登依据），保留仅作轻量探测缓存 TTL 或下线（实现期定）。
- 登出实现开关（kimi logout vs 清凭据）：按 D5 实现期确认结果固化。

## 10. 验收标准

- [ ] 技术方案评审通过（含可行性结论 D1）。
- [ ] Contract 评审通过（settings/agent-session.graphql + agent-session-websocket.md）。
- [ ] 领域模型已同步更新（`docs/knowledges/domain`）。
- [ ] 设置中可主动发起 Harness 登入 / 登出，并实时反馈与状态更新。
- [ ] 会话创建 / 恢复 / 继续不再自动发起登入 / 登出；登录态长期保持，登录一次多会话免登录。
- [ ] 未登录使用需登录工具给温和提示并引导设置登录，不阻断。
- [ ] 无需登录工具行为零变化；#628 ACP 会话认证零回归。
- [ ] 单元测试覆盖达标、API 测试通过、E2E 测试通过。

## 11. 相关文档

- [关联 PRD] `docs/product/draft/20261129-harness-login-optional.md`
- [需求来源] [Issue #633 Harness登入作为可选项](https://github.com/Deliay/z-agent-gear/issues/633)
- [关联能力] ACP Auth 认证交互全链路（Issue #628）：`docs/engineering/proposals/20261129-feat-acp-auth.md`
- [设计参考] `docs/engineering/plan/20261025-feat-kimi-code-harness.md`（A1/A2/A10/A14）、`docs/engineering/proposals/20261025-feat-kimi-code-harness.md`
- [开发规范] `docs/engineering/common-rules.md`、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`
- [领域模型] `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`
