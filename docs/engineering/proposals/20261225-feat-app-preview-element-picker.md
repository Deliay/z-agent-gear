---
description: 会话内实时应用预览与可视化元素拾取（Design Mode Lite）技术提案（Issue #891）：端口网关代理多租户/工作区访问控制、按需同源桥接脚本注入（普通访问零侵入）、Dev Server 并发 HTTP 与 WebSocket/HMR 透传、同源 postMessage 拾取协议、会话分屏 AppPreview 视口切换与元素局部截图优雅降级、结构化 Prompt Composer 注入
type: Permanent
---

# 会话内实时应用预览与可视化元素拾取（Design Mode Lite）- 技术提案

**功能名称**: 会话内实时应用预览与可视化元素拾取（Design Mode Lite）
**关联 PRD**: [[../../product/draft/20261225-app-preview-element-picker.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-25
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261225-app-preview-element-picker`
**领域模型影响**: 更新 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/70-模型网关/00-上下文概览.md`、`docs/knowledges/domain/70-模型网关/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本方案同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

---

## 1. 概述

### 1.1 背景

平台已具备两项成熟基线能力，但在动态 Web 应用实时预览与视觉修改闭环上仍存在关键缺口：

1. **端口网关代理（`routes/gateway-proxy.ts` + `gateway-relay.ts` + `agent-controller/gateway.ts`）**：
   - 已支持通过 `/api/gateway/:controllerId/:name/*` 将外部 HTTP 请求经 Redis Pub/Sub → `controller-api` → Socket.IO → `agent-controller` 代理至目标主机 `127.0.0.1:{port}`。
   - **现状缺口**：
     - 代理路由仅校验用户登录态（JWT / Cookie），**缺失租户与工作区归属校验**（未校验用户对目标 `Controller` 所属租户/工作区的访问权限）；
     - 代理路径转发丢弃了查询字符串（如 Vite 模块请求的 `?t=...`、`?import`），且执行侧单 TCP 连接复用 + 100ms 启发式分包在浏览器高并发加载 Dev Server 静态资源时会发生响应串包或断连；`controller-api` 内存隧道表重启后不自动按需路由；
     - 尚不支持按需同源桥接脚本注入与受控的同源 iframe 嵌入响应头处理，也未支持 WebSocket / HMR Upgrade 透传。
2. **会话分屏预览与批注体系（`PreviewPane`、`HtmlPreview`、`html-protocol.ts`、`prompt-composer.ts`）**：
   - 已统一托管 `file` / `review` / `git` / `terminal` 四类页签，具备 `zag:` `postMessage` 协议、`AnnotationPopup` / `AnnotationList` 批注组件，以及支持文本 + 图片混合片段的 `PromptComposer` 与 `InputBox`。
   - **现状缺口**：缺少承载运行中动态 Web 应用的 `app` 页签类型、同源严格鉴权的元素拾取与样式采集协议、多视口仿真画布以及可选元素局部截图的优雅降级链路。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 端口网关代理多租户与工作区隔离 | `/api/gateway/:controllerId/:name/*`（HTTP + WebSocket Upgrade）执行登录态鉴权（`401`）+ 目标 `Controller` 租户/工作区权限裁决（`403`），跨工作区/跨租户请求在暴露网关存在性前即被拒绝；`/api/gateway-assets/zag-inspector.js` 执行平台登录态鉴权（`401`）；`gateways` / `createGateway` / `deleteGateway` 补齐工作区读写边界与只读工作区拦截 |
| G2 | 按需同源预览脚本注入与普通访问零侵入 | 仅在携带合法签发且匹配当前用户/工作区/网关的预览凭证时，对 `text/html` 响应在 `</body>` 前注入 `/api/gateway-assets/zag-inspector.js`、定向放宽 `X-Frame-Options` / `CSP frame-ancestors 'self'`、设置 `Referrer-Policy: same-origin` 与 `Cache-Control: private, no-store`，脚本初始化后 `replaceState` 清洗内部 query；普通新标签页访问零注入、零改写 |
| G3 | Dev Server 静态资源并发代理、WebSocket / HMR 透传与旧版兼容 | 保留完整路径与查询字符串、无尾斜杠根路径按需 302 归一、规避 `express.json()` 消费被代理 JSON 请求体；新版 `agent-gear` 按 `requestId` 并发独立代理本地 HTTP 请求并支持 `port-forward:ws:*` 透传（单向 Redis 频道防回环、多副本静默忽略非持有连接）；旧版 `agent-gear` 经按需补建隧道 + 串行队列向后兼容 HTTP 预览并即时降级 WS |
| G4 | 同源 `zag:` 元素拾取桥接协议 | 严格校验 `event.origin === window.location.origin`、`event.source` 与会话级随机 `previewNonce`；支持 `zag:setInspectMode` 零重载切换、Shadow DOM 悬停高亮浮层、SPA 路由同步与完整元素元数据采集 |
| G5 | 会话内 `AppPreview` 分屏页签与视口仿真 | `PreviewTab` 扩展 `kind: 'app'`；`SessionHeader` 新增「应用预览」入口与活跃网关角标；`AppPreview` 提供网关切换/新建、路由导航、刷新、桌面/平板(`768px`)/手机(`390px`) 视口切换、新窗口打开与多页签常驻保活 |
| G6 | 可选元素局部截图与结构化 Prompt Composer 注入 | 复用于父窗口按需懒加载的同源 DOM 局部快照（≤ 1MB），跨域 tainted 自动优雅降级为纯文本；复用 `AnnotationPopup`/`AnnotationList` 与 `prompt-composer.ts` 一键注入结构化文本 + 可选图片片段至 `InputBox` |
| G7 | 契约与领域模型同步 | 增量更新 `contracts/gateway.graphql`、`contracts/gateway-proxy.openapi.yaml` 及 `docs/knowledges/domain/**`，保持与现有 `HtmlPreview`、`SessionReview`、`Gateway.endpoint` 单一来源口径零回归 |

### 1.3 范围

**在范围**

- `agent-api` 网关代理、CRUD 权限与预览服务：
  - 新增 `createGatewayPreviewToken` GraphQL Mutation，按当前 `WorkspaceContext` 校验可选 `sessionId`、控制器与网关归属（含个人租户 `controller.workspaceId == null` 存量兜底）并签发短时预览令牌（HMAC-SHA256）；
  - 补齐 `gateways` / `createGateway` / `deleteGateway` 的工作区读写权限与只读拦截改造（显式接入 `assertWorkspaceWritable` 拦截全局工作区 `developer` 写操作，对齐团队工作区共享控制器下的列表、上限计数与删除权限口径）；
  - 强化 `/api/gateway/:controllerId/:name/*`（HTTP + WS Upgrade）的登录态鉴权（`401`）与多租户/工作区访问控制（`403`），保证 `X-Workspace-Id` 与预览令牌校验串行正交、无互斥漏检；
  - 新增鉴权受控的静态桥接脚本端点 `GET /api/gateway-assets/zag-inspector.js`（登录态 `401` 门控）；
  - 在认证预览模式下对 `text/html` 响应执行按需脚本注入、压缩解包/禁压协商、安全响应头定向放宽、`Referrer-Policy: same-origin` 与禁缓存防串流；
  - 补齐代理路由无尾斜杠根路径 302 归一、查询字符串透传及 `gatewayProxyRouter` 避开全局 `express.json()` 流消费约束；
  - 同步更新平台 MCP `agent-gateway-tools` 暴露指引（`gateway-exposure-guidance`），反映多租户/工作区访问控制与 WS/HMR 透传及旧版 `agent-gear` 降级口径。
- `controller-api` 与 `agent-controller` 端口转发增强：
  - 基于控制器 `register` 连接级能力声明区分新旧 `agent-gear`：新版采用独立并发 HTTP Socket.IO 事件（`port-forward:http:request` / `response`）按 `requestId` 并发直达在线控制器；旧版通过按需自动补建隧道 + 每隧道串行队列向后兼容既有 `port-forward:create` / `data` / `close`；
  - 新增 WebSocket / HMR 透传通道（Redis 侧严格拆分单向频道 `port-forward:ws:c2s` 与 `port-forward:ws:s2c` 防自我回环，多副本 `controller-api` 对非持有连接静默忽略），对不支持 WS 的旧版 `agent-gear` 即时返回 `501` 优雅降级。
- `agent-web` 会话预览区与交互闭环：
  - 扩展 `PreviewTab` 状态机支持 `kind: 'app'`、`openAppPreview` 与页签常驻挂载；
  - 扩展 `html-protocol.ts`（或独立同源协议模块）以兼容既有 v1 信封并新增 `zag:setInspectMode`、`zag:element-picked`、`zag:route-change`；
  - 新增 `AppPreview` 组件（工具栏、多视口画布、元素拾取与批注集成、局部截图与降级）；
  - `SessionHeader` 新增「应用预览」快捷按钮与活跃网关角标；
  - `annotations-to-part.ts` / `types.ts` 扩展 `source: 'app'` 与结构化元素上下文序列化。
- 契约与领域模型同步更新。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与具体文件级改动清单（由下游「实现方案」节点负责）。
- 可视化属性面板双向编辑代码（所见即所得直接改源码 / AST 写回）。
- 跨会话或跨设备的持久化批注存储（元素拾取与待回传列表为会话内存运行态，不新增数据库集合，不修改 `SessionReview` 或 `AcpMessage` 模型）。
- 为第三方跨域网站（非本控制器 Gateway 代理的外部域名）提供元素拾取或通用反向代理。
- 面向匿名公网用户的免登录 Gateway 预览访问。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Browser["agent-web（浏览器 · 同源 Origin）"]
        SH["SessionHeader<br/>应用预览按钮 + 活跃网关角标"]
        PS["PreviewStore<br/>PreviewAppTab(kind='app')"]
        AP["AppPreview<br/>工具栏 / 视口仿真 / 拾取协调 / 懒加载截图"]
        ANN["AnnotationPopup + AnnotationList<br/>复用批注交互与列表"]
        PC["PromptComposer + InputBox<br/>文本片段 + 可选图片片段(≤1MB)"]
        IFR["同源 iframe<br/>/api/gateway/:c/:n/:path?__zag_preview=1&__zag_pt=..."]
        INS["zag-inspector.js（按需注入）<br/>Shadow DOM 高亮 / Selector / 样式 / 路由监听"]

        SH --> PS
        PS --> AP
        AP --> ANN
        ANN --> PC
        AP <-->|"postMessage<br/>strict origin + previewNonce"| INS
        AP -.->|"同源 DOM 快照(≤1MB)<br/>跨域 tainted 降级"| IFR
        IFR --- INS
    end

    subgraph AgentAPI["agent-api（Express + GraphQL-Yoga）"]
        GQL["Gateway Resolver<br/>gateways / createGatewayPreviewToken"]
        AUTH["GatewayAuthGuard<br/>JWT/Cookie 鉴权 + Tenant/Workspace 校验"]
        GWP["GatewayProxyRouter<br/>HTTP 代理 + WS Upgrade 代理"]
        INJ["HtmlPreviewInjector<br/>仅鉴权预览 HTML 注入 + 头改写"]
        ASSET["GatewayAssetRouter<br/>GET /api/gateway-assets/zag-inspector.js"]
        TOK["PreviewTokenService<br/>HMAC-SHA256 签发与验签"]

        GQL --> TOK
        GWP --> AUTH
        GWP --> TOK
        GWP --> INJ
        ASSET --> AUTH
    end

    subgraph Infra["基础设施"]
        MONGO[("MongoDB<br/>gateways / controllers / workspaces / members")]
        REDIS[("Redis Pub/Sub<br/>port-forward:command · response<br/>port-forward:ws:c2s · ws:s2c")]
    end

    subgraph ControllerAPI["controller-api"]
        RELAY["GatewayRelayService<br/>HTTP 并发中继 + WS 流中继"]
    end

    subgraph AgentGear["agent-gear（本地控制器 / 云容器）"]
        GWM["GatewayManager<br/>per-request HTTP 客户端 + 本地 WS 桥接"]
        DEV["目标 Dev Server<br/>localhost:{port}（Vite / Next.js 等）"]
        GWM <--> DEV
    end

    AP -->|"GraphQL: gateways / createGatewayPreviewToken"| GQL
    IFR -->|"HTTP GET/POST + Cookie JWT"| GWP
    IFR -.->|"WS Upgrade（HMR）+ Cookie JWT"| GWP
    INS -->|"script src + Cookie JWT"| ASSET
    AUTH --> MONGO
    GQL --> MONGO
    GWP <--> REDIS
    REDIS <--> RELAY
    RELAY <-->|"Socket.IO<br/>port-forward:*"| GWM
```

#### 核心交互时序：预览签发、按需注入与元素拾取回传

```mermaid
sequenceDiagram
    participant U as 用户
    participant AP as AppPreview (agent-web)
    participant API as agent-api
    participant REL as controller-api / agent-gear
    participant DEV as Dev Server (localhost:port)
    participant INS as zag-inspector.js (iframe)

    U->>AP: 点击「应用预览」并选择活跃 Gateway
    AP->>API: GraphQL createGatewayPreviewToken(sessionId, controllerId, gatewayName)
    API->>API: 校验登录态 + WorkspaceContext + Controller/Gateway 归属
    API-->>AP: { token, previewNonce, basePath, endpoint, expiresAt }

    AP->>API: iframe GET {basePath}{path}?__zag_preview=1&__zag_pt={token} (带 Cookie)
    API->>API: 校验 Cookie JWT + Tenant/Workspace + PreviewToken 一致性
    API->>REL: proxy:request (剥离 __zag_* 参数、协商无压缩 HTML)
    REL->>DEV: HTTP 请求 localhost:{port}/{path}?{origQuery}
    DEV-->>REL: 200 text/html
    REL-->>API: proxy:response (status, headers, body)
    API->>API: 仅 text/html：</body> 前注入 zag-inspector.js + 放宽同源 iframe 头 + Cache-Control: no-store
    API-->>AP: 200 text/html (同源渲染)

    INS->>API: GET /api/gateway-assets/zag-inspector.js (带 Cookie)
    API-->>INS: 200 application/javascript
    INS->>AP: postMessage(zag:ready, origin=self, token=previewNonce, routeUrl)

    U->>AP: 开启「拾取元素」
    AP->>INS: postMessage(zag:setInspectMode { enabled: true }, origin=self)
    U->>INS: 悬停高亮并点击页面元素
    INS->>AP: postMessage(zag:element-picked { selector, outerHtmlSnippet, computedStyles, routeUrl, ... })
    AP->>AP: 若启用截图：同源 iframe DOM 生成局部快照(≤1MB)；跨域 tainted 则降级纯文本
    U->>AP: 在 AnnotationPopup 输入修改意见 → 点击「插入对话框」
    AP->>AP: 经 PromptComposer 注入结构化 text part + 可选 image part 到 InputBox
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（`contracts/gateway.graphql`）+ OpenAPI 3.1（`contracts/gateway-proxy.openapi.yaml`） | 保持契约先行；预览令牌签发走 GraphQL，代理与脚本静态资源走 OpenAPI |
| 后端（`agent-api`） | Node.js 24+ / TypeScript / Express v5 / GraphQL-Yoga / Mongoose / `jsonwebtoken` 或 Node `crypto` HMAC | 复用既有 `authenticateExpressUser`、`WorkspaceContext`、Redis Pub/Sub 与 pino/OTel 观测模块 |
| 中继与执行侧（`controller-api` / `agent-gear`） | Socket.IO + Redis Pub/Sub + Node 原生 `http.request` / `net.connect` | 零新增三方网络框架，兼容二进制与分块传输，旧版控制器优雅降级 |
| 桥接脚本（`zag-inspector.js`） | 零依赖轻量原生 ES5/ES2020 IIFE + Shadow DOM 浮层 | 不依赖目标应用框架、不污染目标页面全局样式与 DOM |
| 前端（`agent-web`） | React 19 + TypeScript + Apollo Client v4 + Tailwind CSS v4 + `useSyncExternalStore` | 复用 `stores/preview.ts`、`stores/prompt-composer.ts`、`AnnotationPopup`、`AnnotationList`、`GatewayDialog`；局部截图采用动态懒加载轻量渲染器（如 `html-to-image` 或等价 SVG `foreignObject` Canvas 方案） |

### 2.3 模块划分

| 模块 | 所属服务/应用 | 核心职责 |
|---|---|---|
| **Gateway 预览令牌服务** | `agent-api` | 校验 `WorkspaceContext`、会话与控制器归属，签发/验签绑定 `{userId, tenantId, workspaceId, controllerId, gatewayName, sessionId, previewNonce}` 的短时预览令牌；提供同源 `basePath` 与 `endpoint` |
| **Gateway 访问控制守卫** | `agent-api` | 为 HTTP 代理、WS Upgrade 与 `zag-inspector.js` 静态端点提供统一的登录态 + 多租户/工作区控制器访问授权裁决 |
| **HTML 预览注入器** | `agent-api` | 识别已验签预览请求与 `text/html` 响应；执行响应解包、安全注入外部 `<script>`、定向放宽 `X-Frame-Options` / `CSP` 与禁用缓存；保证普通请求完全旁路 |
| **桥接脚本分发器** | `agent-api` | 鉴权提供 `/api/gateway-assets/zag-inspector.js`，内置 Shadow DOM 高亮层、唯一 Selector 计算、计算样式采样、DOM 净化与 SPA 路由监听 |
| **端口转发中继与本地代理** | `controller-api` / `agent-gear` | 按 `requestId` 并发独立 HTTP 转发（保留 query、二进制与多值头）、按需路由在线控制器、WebSocket Upgrade 双向帧中继与并发/空闲限流 |
| **预览页签状态机与工具栏** | `agent-web` | `PreviewAppTab` 状态管理、`SessionHeader` 快捷入口与角标、`AppPreview` 工具栏（网关切换/新建、路由栏、刷新、三档视口切换、新窗口打开） |
| **Design Mode 协调与截图降级** | `agent-web` | 严格同源 `postMessage` 通信、选区与批注列表协调、父窗口按需局部元素截图（≤ 1MB）与跨域/超限降级、结构化 `AnnotationBatch` → `ComposerPart` 转换 |

---

## 3. API 契约设计

### 3.1 GraphQL Schema 增量（`contracts/gateway.graphql`）

在既有 `contracts/gateway.graphql` 上采用纯追加式扩展，不破坏既有 `Gateway`、`gateways`、`createGateway`、`deleteGateway` 字段：

```graphql
type GatewayPreviewToken {
  # 服务端签发的短时预览令牌（HMAC-SHA256 JWT），用于 ?__zag_pt=<token> 或 X-Zag-Preview-Token
  token: String!
  # 本次预览会话的随机 postMessage 校验令牌（嵌入注入脚本属性，父子双向强校验）
  previewNonce: String!
  # 服务端派生的同源相对基础路径（恒以 / 开头与结尾）：/api/gateway/{controllerId}/{name}/
  basePath: String!
  # 服务端派生的完整对外地址（与 Gateway.endpoint 单一来源同口径，供「新窗口打开」使用）
  endpoint: String!
  # 预览令牌过期时间（ISO 8601）
  expiresAt: String!
}

extend type Mutation {
  # 为会话内「应用预览」签发绑定当前用户、租户、工作区与目标网关的短时预览令牌
  createGatewayPreviewToken(
    sessionId: ID
    controllerId: ID!
    gatewayName: String!
  ): GatewayPreviewToken!
}
```

**`createGatewayPreviewToken` 入参校验与边界口径**：
- `sessionId`（可选）：
  - **传入 `sessionId` 时**（会话内 `AppPreview` 标准路径）：按 `Session.findOne({ _id: sessionId, ...actorFilter(userId) })` 校验会话在当前租户与工作区上下文内存在且可见，缺失/无权抛出 `Session not found`（`NOT_FOUND`）；进一步校验 `String(session.controllerId) === controllerId`，不一致抛出 `Session controller mismatch`（`BAD_USER_INPUT`）；校验通过后将 `sessionId` 写入令牌用于审计。只读会话（如已结束会话、全局工作区 `developer`）允许签发只读预览令牌以浏览活跃网关。
  - **省略 `sessionId` 时**（控制器级直接预览或集成 API 场景）：跳过会话查询，令牌中 `sessionId: null`，仍强制执行目标 `Controller` 可见性、在线态与活跃 `Gateway` 校验。
- `controllerId` 与 `gatewayName`：
  - 通过 `Controller.findOne({ _id: controllerId, ...actorFilter(userId) })` 校验可见性（不存在/无权 → `Controller not found`）；校验 `controller.status === 'online'`（离线 → `Controller is not online`）；校验存在 `{ controllerId, name: gatewayName, status: 'active' }`（不存在 → `Gateway not found or not active`）。
  - **个人租户存量 `controller.workspaceId == null` 兜底**：仅当 `String(controller.userId) === currentUser.id` 且当前 `WorkspaceContext` 缺失或为该用户个人租户的 `global` 工作区时放行，签发令牌内 `workspaceId` 固定置为 `null`。

**既有 Gateway CRUD 权限与只读工作区改造口径（纳入本期范围）**：
- 现状核查：`Gateway` 模型仅挂 `applyTenantScope` 未挂 `applyWorkspaceScope`，当前 `gatewayService.create` / `delete` 未调用 `assertWorkspaceWritable`，且列表/上限计数/删除仍按个人 `userId` 过滤。本期统一收敛如下：
  - **`Query.gateways(controllerId)`**：在 `WorkspaceContext` 下先经 `Controller.findOne({ _id: controllerId, ...actorFilter(userId) })` 校验控制器可见性（不可见抛 `Controller not found`），再返回 `{ controllerId, tenantId }` 下的网关列表，使团队工作区成员可查看并预览同工作区共享控制器上的活跃网关；无 `WorkspaceContext`（如 MCP 内部调用无 ALS 时）保留 `{ controllerId, userId }` 个人兜底。
  - **`Mutation.createGateway`**：入口显式调用 `assertWorkspaceWritable(getWorkspaceContext())`（全局工作区 `developer` 统一拒绝 `global workspace is read-only`）；校验控制器可见且在线；每控制器网关数量上限改为控制器级计数 `countDocuments({ controllerId })`（与 `{ controllerId, name }` 控制器内唯一约束对齐，避免团队成员重复超额创建）。
  - **`Mutation.deleteGateway`**：入口显式调用 `assertWorkspaceWritable(getWorkspaceContext())`（全局工作区 `developer` 拒绝 `global workspace is read-only`）；在 `WorkspaceContext` 下先校验 `Controller` 可见性后按 `{ controllerId, name, tenantId }` 删除（允许团队工作区有写权限成员协同清理同工作区控制器上的网关）；无 `WorkspaceContext` 时保留 `{ controllerId, userId, name }` 个人归属过滤。

### 3.2 OpenAPI 代理与脚本端点契约（`contracts/gateway-proxy.openapi.yaml`）

在既有 `contracts/gateway-proxy.openapi.yaml` 基础上做如下增量定义：

#### 1. `ALL /api/gateway/{controllerId}/{name}` 与 `ALL /api/gateway/{controllerId}/{name}/{*path}`

| 参数 / 头 | 位置 | 必填 | 说明 |
|---|---|---|---|
| `controllerId` | path | 是 | 目标控制器 ObjectId |
| `name` | path | 是 | 活跃网关名称 |
| `path` | path | 否 | 代理子路径（含空根路径 `/`）；上游请求完整保留非内部查询参数 |
| `__zag_preview` | query | 否 | 显式预览模式标记，仅取 `'1'` 时进入预览模式校验；**转发上游前必须剥离** |
| `__zag_pt` | query | 否 | `createGatewayPreviewToken` 签发的预览令牌；当 `__zag_preview=1` 时必填；**转发上游前必须剥离** |
| `X-Zag-Preview` / `X-Zag-Preview-Token` | header | 否 | 与上述 query 等价的请求头形态（供程序化/集成测试使用）；**转发上游前必须剥离** |
| `X-Workspace-Id` | header | 否 | 可选显式工作区上下文；存在时与目标控制器工作区强一致校验 |

**响应行为契约**：
- **无尾斜杠根路径归一**：对于 `GET` / `HEAD /api/gateway/{controllerId}/{name}`（不含尾斜杠），在通过登录鉴权（`401`）、租户/工作区授权（`403`）与活跃网关检查（`404`）后，返回 `302 Found` 跳转至 `/api/gateway/{controllerId}/{name}/`（完整保留原查询参数，含 `__zag_*`），避免浏览器将相对静态资源解析到 `/api/gateway/{controllerId}/` 导致 404；非 `GET`/`HEAD` 方法（如 `POST`）直接按 `/` 转发上游不重定向。
- **普通访问**（无 `__zag_preview` 且无 `X-Zag-Preview`）：
  - 执行鉴权（`401`）与租户/工作区授权（`403`）及活跃网关查询（`404`）；
  - 透传上游状态码、响应头与响应体，**零脚本注入、零安全头改写**。
- **鉴权预览模式**（携带 `__zag_preview=1` + `__zag_pt` 或对应头）：
  - 除上述基础鉴权外，强校验 `__zag_pt` 签名、有效期、`typ === 'gateway-preview'`、`sub === currentUser.id`、`tenantId`、`controllerId`、`gatewayName`、`workspaceId`；任一失败返回 `403`（`Invalid preview token`）；
  - 当上游响应为 `Content-Type: text/html*` 且状态码为非 `204`/`304` 的有体 HTML 文档时：
    - 在最后一个 `</body>` 前（若无则 `</html>` 前，否则文末）注入：
      `<script src="/api/gateway-assets/zag-inspector.js?v=1" data-zag-inspector="1" data-zag-token="{previewNonce}" data-zag-base-path="{basePath}"></script>`；
    - 仅在响应头中移除 `X-Frame-Options`，若存在 `Content-Security-Policy` 则定向放宽 `frame-ancestors 'self'` 且确保 `script-src` 允许 `'self'`，其余安全头原样透传；
    - 设置 `Referrer-Policy: same-origin` 与 `Cache-Control: private, no-store`、移除 `ETag` 与过期的 `Content-Length`（重新按注入后字节长输出），防止预览令牌经外部 `Referer` 外泄或预览 HTML 串入缓存污染普通访问；
    - `zag-inspector.js` 初始化后立即调用 `history.replaceState` 从 `iframe.contentWindow.location.search` 中剥离 `__zag_preview` 与 `__zag_pt`，避免干扰目标应用自身 query 解析或随子请求 `Referer` 传递；工具栏「刷新」与「重新连接预览」均基于 `{basePath}{currentRoutePath}` 重新拼接有效预览参数加载（不调用裸 `location.reload()`）；
  - 对非 HTML 资源（JS/CSS/JSON/图片/字体等），直接透传不改写。

#### 2. `GET /api/gateway-assets/zag-inspector.js`

- **用途**：提供平台受控的轻量元素拾取桥接脚本。
- **鉴权**：必填（`Cookie: token=<JWT>` 或 `Authorization: Bearer <JWT>`），未认证返回 `401`。
- **响应**：
  - `200 OK`：`Content-Type: application/javascript; charset=utf-8`、`X-Content-Type-Options: nosniff`、`Cache-Control: private, max-age=300`（带 `?v=` 版本查询参数支持更新失效）。
  - `401 Unauthorized`：`{ "error": "Not authenticated" }`。

#### 3. `UPGRADE /api/gateway/{controllerId}/{name}/{*path}`（WebSocket / HMR 透传）

- 触发条件：HTTP `Upgrade: websocket` 请求命中 `/api/gateway/:controllerId/:name/*`。
- 鉴权与授权：复用与 HTTP 完全一致的 `Cookie`/`Bearer` 鉴权（失败回 `HTTP/1.1 401 Unauthorized` 并关闭连接）+ 租户/工作区授权（失败回 `HTTP/1.1 403 Forbidden`）+ 活跃网关检查（失败回 `HTTP/1.1 404 Not Found`）。
- 转发语义：剥离 `__zag_*` 内部参数后透传路径、query、`Sec-WebSocket-Protocol` 与握手帧至目标控制器 `127.0.0.1:{port}`；若目标控制器 `agent-gear` 版本未支持 WS 中继或握手超时（默认 `5s`），回 `HTTP/1.1 502 Bad Gateway` 并关闭连接（不影响 HTTP 应用预览）。

### 3.3 跨服务事件契约（Redis Pub/Sub 与 Socket.IO）

#### 1. 控制器连接级能力协商（向后兼容旧版 `agent-gear` 基线）

- `agent-gear` 在向 `controller-api` 发送 `register` 时，新版可选附带 `gatewayCapabilities: { concurrentHttp: boolean; wsProxy: boolean }`；`controller-api` 仅按当前活跃 Socket.IO 连接保存在进程内存映射中（不落库，断连即清理）。
- 旧版 `agent-gear` 未携带该字段时，默认视为 `{ concurrentHttp: false, wsProxy: false }`。

#### 2. HTTP 代理通道（Redis 侧与 Socket.IO 侧）

- **Redis 侧（兼容既有 `port-forward:command` / `port-forward:response`）**：
  - `port-forward:command`（仅 `agent-api` 发布、`controller-api` 订阅；`type: 'proxy:request'`）：
    - `path` 完整包含上游路径与原始查询字符串（如 `/src/main.tsx?t=1700000`），已剥离 `__zag_*`；
    - `headers` 为规范化对象（剥离 `host` 与内部预览头，预览 HTML 请求设置 `accept-encoding: identity` 避免压缩开销）；
    - `body` 为 base64 编码原始字节（二进制安全）。
    - **多副本静默忽略不变量**：`controller-api` 收到 `proxy:request` 时，仅持有目标 `controllerId` 活跃 Socket.IO 连接的副本负责处理；未持有该连接的副本必须**静默忽略**（不得发布错误回包提前终结请求）。
  - `port-forward:response`（仅 `controller-api` 发布、`agent-api` 订阅）：
    - `{ requestId, statusCode, headers: Record<string, string | string[]>, body: string (base64), _meta }`，支持 `set-cookie` 等多值响应头与二进制响应体（单响应上限 `20 MiB`，超限返回 `502`）。
- **Socket.IO 侧（`controller-api ↔ agent-gear` 双路径兼容）**：
  - **并发快路径（`concurrentHttp === true`，新版 `agent-gear`）**：
    - `controller-api → agent-gear`：`port-forward:http:request` `{ requestId, port, method, path, headers, body?, _meta }`（无须预先建隧道，直接路由至在线控制器 socket，`agent-gear` 按 `requestId` 发起独立 `http.request` 至 `127.0.0.1:{port}`，自动处理分块传输解码、二进制与多值头）；
    - `agent-gear → controller-api`：`port-forward:http:response` `{ requestId, statusCode, headers: Record<string, string | string[]>, body: base64, error?, _meta }`，`controller-api` 直接发布至 `port-forward:response`。
  - **旧版回退路径（`concurrentHttp === false`，存量 `agent-gear`）**：
    - 复用既有 `port-forward:create` / `port-forward:created` / `port-forward:data` / `port-forward:close` 事件；
    - 当 `controller-api` 内存中缺失 `(controllerId, port)` 隧道记录（如服务重启或控制器重连后）时，自动按需补发 `port-forward:create` 等待 `port-forward:created`（5s 超时）后再发送既有 `port-forward:data`；
    - `controller-api` 对同一旧版 `(controllerId, port)` 隧道实施 **per-tunnel FIFO 串行排队**，避免浏览器并行请求覆盖旧版 `agent-gear` 单一 `pendingRequestId` 导致响应串包，从而保障旧版 `agent-gear` 下 HTTP 应用预览与元素拾取保持完整可用。

#### 3. WebSocket / HMR 中继通道（严格单向 Redis 频道 + 多副本规则）

为彻底避免 Redis Pub/Sub 同一频道同时发布与订阅引发的自我回环风暴，Redis 侧强制拆分为两个单向频道：

| 层级 | 通道 / 事件 | 唯一发布方 → 唯一订阅方 | 载荷摘要 | 说明 |
|---|---|---|---|---|
| Redis | `port-forward:ws:c2s` | `agent-api` → `controller-api` | `type='open'`: `{ type, streamId, controllerId, port, path, headers, protocols?, _meta }`<br/>`type='data'`: `{ type, streamId, controllerId, data: base64, isBinary? }`<br/>`type='close'`: `{ type, streamId, controllerId, code?, reason? }` | 仅由 `agent-api` 发布；`controller-api` 仅订阅不向本频道发布 |
| Redis | `port-forward:ws:s2c` | `controller-api` → `agent-api` | `type='opened'`: `{ type, streamId, accepted, statusCode?, headers?, error?, _meta? }`<br/>`type='data'`: `{ type, streamId, data: base64, isBinary? }`<br/>`type='close'`: `{ type, streamId, code?, reason? }` | 仅由 `controller-api` 发布；`agent-api` 仅订阅不向本频道发布 |
| Socket.IO | `port-forward:ws:open` / `data` / `close` | `controller-api` → `agent-gear` | `{ streamId, port, path, headers, protocols? }` / `{ streamId, data, isBinary? }` / `{ streamId, code?, reason? }` | 点对点定向发送至目标控制器 socket |
| Socket.IO | `port-forward:ws:opened` / `data` / `close` | `agent-gear` → `controller-api` | `{ streamId, accepted, statusCode?, headers?, error? }` / `{ streamId, data, isBinary? }` / `{ streamId, code?, reason? }` | 本地 WS 握手回执与帧回传 |

**多副本与旧版降级不变量**：
1. **非持有副本静默忽略**：多副本 `controller-api` 收到 `port-forward:ws:c2s` 的 `open` 时，先检查本副本是否持有目标 `controllerId` 的活跃 Socket.IO 连接；**未持有时必须静默忽略，严禁发布 `opened { accepted: false }`**，防止误杀另一副本上的合法握手。`data`/`close` 对未知 `streamId` 同理静默忽略。
2. **旧版 `agent-gear` 即时降级**：持有目标连接的副本若判定该连接 `wsProxy === false`，立即向 `port-forward:ws:s2c` 发布 `opened { streamId, accepted: false, statusCode: 501, error: 'WS_PROXY_UNSUPPORTED' }`，`agent-api` 即时关闭 WS Upgrade，不空等 5s 超时且不阻塞 HTTP 预览。
3. **无在线副本兜底**：若控制器全网离线，无任何 `controller-api` 副本响应，`agent-api` 在 5s 握手超时后回 `502 Bad Gateway` 关闭连接。
4. **高频通道观测豁免**：`port-forward:ws:data` 高频帧流不逐条开 span、不打 info 日志（与 `acp:message` / `pty:data` 同口径）。

### 3.4 同源前端 `postMessage` 桥接协议（扩展 `html-protocol.ts` v1）

沿用现有 `ZagPreviewEnvelope`（`{ zagPreview: true, v: 1, token, type, requestId?, payload? }`）保证与 `HtmlPreview` 共用基础校验框架，并针对同源 `AppPreview` 施加**双侧严格源校验**（`event.origin === window.location.origin`，发信 `targetOrigin = window.location.origin`）：

| 方向 | `type` | Payload 结构 | 语义说明 |
|---|---|---|---|
| 子 → 父 | `zag:ready` | `{ capabilities: { annotate, locate, highlight, inspect: true }, routeUrl: string }` | 桥接脚本挂载完成并上报当前应用内相对路由 |
| 父 → 子 | `zag:setInspectMode` | `{ enabled: boolean }` | 零重载运行时开关「拾取元素」模式（开启时拦截点击并启用 Shadow DOM 悬停高亮） |
| 子 → 父 | `zag:element-picked` | `{ selector, tagName, id, classes, textSnippet, outerHtmlSnippet, innerHtml, truncated, computedStyles, boundingRect, routeUrl, selected }` | 点击拾取/取消选中元素时上报完整结构化上下文 |
| 子 → 父 | `zag:route-change` | `{ routeUrl: string }` | Hook `history.pushState` / `replaceState` / `popstate` / `hashchange` 实时同步 SPA 路由 |
| 父 → 子 | `zag:syncHighlights` | `{ selected: string[], annotated: string[] }` | 复用既有命令：父级权威同步选中态与已批注态高亮 |
| 父 → 子 | `zag:locate` / 子 → 父 `zag:locate-result` | 复用既有协议 | 点击批注列表条目滚动并闪烁定位目标元素 |
| 父 → 子 | `zag:clearSelection` / `zag:clearLocate` / `zag:ping` | 复用既有协议 | 清理选中、清理定位、握手探测 |
| 子 → 父 | `zag:scroll` / `zag:selector-invalid` | 复用既有协议 | 滚动失效锚点矩形、选择器非法/超长告警 |

**字段约束口径**：
- `selector`：按既有 `html-selector` 算法生成，必须通过 `document.querySelectorAll(selector)` round-trip 唯一命中校验，码点长度 ≤ `2048`；
- `textSnippet`：归一化空白后 ≤ `300` 字符；
- `outerHtmlSnippet` / `innerHtml`：克隆剥离全部 `data-zag-*` 属性与 Shadow DOM 浮层宿主节点，码点长度 ≤ `4000`（超限置 `truncated: true`）；
- `computedStyles`：白名单固定采样 4 组关键样式——盒模型（`display`, `position`, `width`, `height`, `margin`, `padding`, `border`, `borderRadius`, `boxSizing`）、排版（`fontFamily`, `fontSize`, `fontWeight`, `lineHeight`, `textAlign`）、颜色（`color`, `backgroundColor`, `opacity`）、弹性/网格（仅当 `display` 含 `flex`/`grid` 时采样 `flexDirection`, `justifyContent`, `alignItems`, `gap`, `gridTemplateColumns`, `gridTemplateRows`）；
- `routeUrl`：自动剥离 `/api/gateway/{controllerId}/{name}` 基础前缀及 `__zag_preview` / `__zag_pt` 内部参数后的应用相对路径（如 `/orders?tab=pending#top`）。

### 3.5 错误码与状态码清单

| 场景 | 通道 | HTTP / GraphQL 错误码 | 统一错误文案 / 含义 |
|---|---|---|---|
| 未提供有效登录态（Cookie / Bearer JWT） | HTTP 代理 / WS Upgrade / `zag-inspector.js` | HTTP `401` | `{ error: 'Not authenticated' }` |
| 跨租户或无目标工作区权限访问控制器网关 | HTTP 代理 / WS Upgrade | HTTP `403` | `{ error: 'Forbidden' }`（在查网关名之前拦截，不泄露网关存在性） |
| 预览令牌缺失、签名非法、过期或与用户/工作区/网关不匹配 | HTTP 代理（带预览标记） | HTTP `403` | `{ error: 'Invalid preview token' }` |
| 网关不存在、已删除或控制器不存在 | HTTP 代理 / WS Upgrade | HTTP `404` | `{ error: 'Gateway not found or not active' }` |
| 上游本地端口未监听、连接拒绝、控制器离线或 30s 超时 | HTTP 代理 | HTTP `502` | `{ error: 'Proxy timeout' }` 或 `{ error: 'Bad gateway' }` |
| 签发预览令牌时会话不存在或无权限 | GraphQL `createGatewayPreviewToken` | `NOT_FOUND` | `Session not found` |
| 签发预览令牌时会话所属控制器与入参不一致 | GraphQL `createGatewayPreviewToken` | `BAD_USER_INPUT` | `Session controller mismatch` |
| 签发预览令牌时控制器不可见或无权限 | GraphQL `createGatewayPreviewToken` | `NOT_FOUND` | `Controller not found` / `Gateway not found or not active` |
| 签发预览令牌时控制器离线 | GraphQL `createGatewayPreviewToken` | `BAD_USER_INPUT` | `Controller is not online` |
| 全局工作区 `developer` 尝试创建/删除网关 | GraphQL `createGateway` / `deleteGateway` | `FORBIDDEN` | `global workspace is read-only` |
| 旧版 `agent-gear` 不支持 WS/HMR 透传 | WS Upgrade | HTTP `501` | `WS_PROXY_UNSUPPORTED`（前端平滑降级，不阻塞 HTTP 预览） |
| 前端同源局部截图触发跨域 canvas tainted | 前端运行态（非阻断） | 内部降级态 `tainted` | 降级为纯文本上下文并温和提示 |
| 局部截图压缩后仍超过 `1 MB` 上限 | 前端运行态（非阻断） | 内部降级态 `too-large` | 降级为纯文本上下文并温和提示 |

### 3.6 鉴权与多租户 / 工作区隔离边界

```mermaid
flowchart TD
    REQ[请求进入 /api/gateway/:controllerId/:name/*] --> A1{Bearer JWT 或 Cookie token 有效？}
    A1 -->|否| E401[401 Not authenticated]
    A1 -->|是| A2{controllerId 合法且 Controller 存在？}
    A2 -->|否| E404[404 Gateway not found or not active]
    A2 -->|是| A3{用户属于 controller.tenantId？<br/>含个人租户存量兜底}
    A3 -->|否| E403[403 Forbidden]
    A3 -->|是| A4{controller.workspaceId 校验：<br/>非空=admin或工作区成员/global；<br/>为空=仅 controller.userId 本人}
    A4 -->|否| E403
    A4 -->|是| A5{正交校验 A：是否携带 X-Workspace-Id？}
    A5 -->|否| A7
    A5 -->|是| A6{解析工作区有效且与 controller 归属匹配？<br/>workspaceId==null 仅匹配个人 global 工作区}
    A6 -->|否| E403
    A6 -->|是| A7{正交校验 B：是否携带预览标记？<br/>__zag_preview=1 或 X-Zag-Preview: 1}
    A7 -->|否（普通访问）| A9[查询 Gateway active]
    A7 -->|是（预览模式）| A8{__zag_pt / X-Zag-Preview-Token 验签有效<br/>且 sub/tenantId/controllerId/name/workspaceId 全匹配？}
    A8 -->|否| E403P[403 Invalid preview token]
    A8 -->|是| A9
    A9 -->|未找到| E404
    A9 -->|命中| FWD[转发至目标控制器代理<br/>仅 A8 通过且 text/html 注入脚本]
```

**边界不变量**：
1. **串行正交校验（无互斥漏检）**：`X-Workspace-Id` 校验（A5/A6）与预览模式令牌校验（A7/A8）严格串行执行，互不短路；同时携带 `X-Workspace-Id` 与预览标记/令牌时必须两者全部通过，任一不匹配一律 `403`。
2. **禁止存在性探测**：跨租户、跨工作区用户在 `Controller` 归属判定阶段（A3/A4）即返回 `403`，不因网关名是否存在而出现 `403`/`404` 差异。
3. **存量 `controller.workspaceId == null` 兜底**：个人租户历史未回填 `workspaceId` 的控制器，A4 仅允许 `String(controller.userId) === currentUser.id`；A6 仅允许匹配该用户个人租户的 `global` 工作区；A8 要求令牌内 `claims.workspaceId === null && String(controller.userId) === currentUser.id`。
4. **预览令牌绑定四元组**：令牌内嵌 `{ typ: 'gateway-preview', sub: userId, tenantId, workspaceId, controllerId, gatewayName, sessionId?, previewNonce }`；即使同工作区另一名用户拿到他人的 `__zag_pt` URL，也因 `sub !== currentUser.id` 立即 `403` 拒绝。
5. **静态脚本端点鉴权口径**：`/api/gateway-assets/zag-inspector.js` 不含 `controllerId` 参数且为通用无敏感数据的只读脚本资产，仅执行平台登录态鉴权（`200` / `401`），拒绝匿名拉取。
6. **只读工作区语义**：全局工作区 `developer`（`readOnly=true`）允许只读预览可见控制器的活跃网关（含 `createGatewayPreviewToken`），但 `createGateway` / `deleteGateway` 通过显式接入 `assertWorkspaceWritable` 一律以 `global workspace is read-only` 拒绝。

---

## 4. 数据模型

### 4.1 持久化数据模型（MongoDB）

本需求**不新增 MongoDB 集合，不修改现有集合 Schema，无需数据库迁移**：
- `gateways`（`Gateway`）：沿用现有 `{ controllerId, userId, tenantId, name, port, status, resourceScopeId }` 结构与索引。
- `controllers`（`Controller`）：复用既有 `tenantId`、`workspaceId`、`userId`、`status` 字段作为网关代理多租户/工作区授权裁决的唯一事实源。
- `sessions` / `sessionreviews` / `acpmessages`：零字段变更；元素拾取结构化文本与可选图片沿用既有消息多模态 `parts` 通道落库。

### 4.2 缓存与临时令牌模型

| 载体 | 形态 | TTL / 生命周期 | 说明 |
|---|---|---|---|
| 预览模式令牌（`__zag_pt`） | 无状态 HMAC-SHA256 签名 JWT（服务端派生独立签名密钥，带 `typ: 'gateway-preview'` 声明，避免与用户登录 JWT 混用） | 默认 `2 小时`（前端定时或在 403/刷新时按需静默续签） | 零 Redis 存储依赖、多副本天然无状态验签；令牌仅用于标识预览模式与绑定工作区/nonce，不替代用户登录态 Cookie/Bearer |
| HTTP 响应缓存策略 | 预览注入 HTML 响应强制 `Cache-Control: private, no-store` | 禁止缓存 | 杜绝含注入脚本与 `previewNonce` 的 HTML 响应被浏览器或中间代理缓存并泄露给普通访问 |
| 控制器活跃 WS 隧道映射 | `controller-api` 与 `agent-gear` 进程内存 Map（按 `streamId` 索引） | 随 WS 连接生命周期销毁；受单控制器并发上限与空闲超时约束 | 连接关闭或控制器断连时对称清理，不落库 |

### 4.3 前端运行态状态模型（`agent-web`）

1. **`PreviewAppTab`（扩展 `stores/preview.ts`）**：
   - 新增联合分支：`{ id: string; kind: 'app'; controllerId: string; gatewayName: string | null; path: string }`；
   - 新增 actions：`openAppPreview({ controllerId, gatewayName?, path? })`（单例幂等打开并激活）与 `updateAppPreview({ gatewayName?, path? })`（工具栏切换网关或同步路由，不重建页签）。
2. **`AppElementAnchor`（扩展 `lib/preview/types.ts`）**：
   - 扩展 `ReviewAnchor` 或定义应用预览元素批注模型：承载 `selector`、`tagName`、`id`、`classes`、`textSnippet`、`outerHtmlSnippet`、`computedStyles`、`boundingRect`、`routeUrl` 以及可选内存截图载荷 `{ data: string (base64), mimeType: 'image/png' | 'image/jpeg', byteLength: number } | null` 与降级状态 `screenshotStatus: 'attached' | 'disabled' | 'tainted' | 'too-large' | 'unsupported'`；
   - `AnnotationBatch.target.source` 扩展 `'app'`（并附可选 `gatewayName`、`routeUrl` 元信息），统一经 `annotations-to-part.ts` 与 `prompt-composer.ts` 转换为 1 个结构化 `text` `ComposerPart` + N 个（0..K）`image` `ComposerPart`。

---

## 5. 技术决策与依赖约束

### 5.1 关键技术决策

| 编号 | 决策主题 | 选定方案 | 放弃方案及取舍理由 |
|---|---|---|---|
| TD1 | 预览模式触发、参数清洗与零侵入保障 | **显式按请求携带 `__zag_preview=1&__zag_pt=<signedToken>`（或等价头）**，上游转发前剥离；代理对预览 HTML 设 `Referrer-Policy: same-origin` 与 `Cache-Control: private, no-store`；`zag-inspector.js` 初始化后 `history.replaceState` 清洗浏览器 URL 内部参数；工具栏刷新/重连显式重拼带令牌 URL；不写任何预览 Cookie | **放弃「在网关路径下种 Preview Cookie」与「保留浏览器 query 不清洗」**：前者同浏览器新标签页会共享 Cookie 导致误注入；后者可能干扰目标前端应用 query 解析并增加 `Referer` 泄露风险 |
| TD2 | 同源 iframe URL 构造与 `Gateway.endpoint` 单一来源兼容 | 服务端 `createGatewayPreviewToken` 同时返回同源相对 `basePath`（复用 `buildGatewayBasePath`）与完整 `endpoint`（复用 `buildGatewayEndpoint`）；`<iframe src>` 消费服务端下发的 `basePath`，「新窗口打开」消费 `endpoint` | **放弃「前端硬拼 `/api/gateway/...`」与「iframe 直接加载 `PUBLIC_BASE_URL` 绝对地址」**：前者违反禁止前端拼接网关路径约束；后者在本地开发/多域名反代场景下易触发跨源导致 `postMessage` 源校验、Cookie 与同源截图全部失效 |
| TD3 | 桥接脚本注入形态与上游 CSP / 压缩兼容 | 注入外部同源 `<script src="/api/gateway-assets/zag-inspector.js?v=1" data-zag-*>`；仅预览模式对上游请求去压缩协商（`identity`）并对 HTML 响应定向放宽 `X-Frame-Options` 与 `CSP frame-ancestors 'self'` / `script-src 'self'`；悬停浮层使用 Shadow DOM 隔离样式 | **放弃「内联 `<script>` 注入」与「全量剥离上游 CSP」**：内联脚本会被严格 `script-src 'self'` 拦截；全量剥离 CSP 会削弱安全防护；使用外部同源脚本 + 最小化 CSP 调整兼顾兼容性与安全性 |
| TD4 | 元素局部截图执行位置与降级策略 | **在同源父窗口（`agent-web`）按需动态懒加载轻量渲染器**，直接读取同源 `iframe.contentDocument.querySelector(selector)` 生成快照（PNG 优先，>1MB 转 JPEG/降比例重试，仍超限或触发 `SecurityError` tainted 自动降级纯文本） | **放弃「把截图库打包进 `zag-inspector.js`」与「服务端启动无头浏览器截图」**：前者让每次页面加载多背数十 KB 注入体积且受目标页 CSP 干扰；后者成本高、丢用户当前页面交互态且引入重型基础设施 |
| TD5 | Dev Server 静态资源并发代理、WebSocket / HMR 透传与旧版兼容 | 1）经 `register` 连接级 `gatewayCapabilities` 区分新旧 `agent-gear`：新版走独立并发 `port-forward:http:request`/`response`（`http.request` 按 `requestId` 并发）；旧版走既有 `port-forward:create`/`data`/`close` 并由 `controller-api` 按需补建隧道 + per-tunnel FIFO 串行排队；2）Redis WS 拆分为单向频道 `port-forward:ws:c2s` / `port-forward:ws:s2c` 杜绝回环，多副本非持有者静默忽略，旧版 `agent-gear` 即时返回 `501` 平滑降级 | **放弃「共用双向 Redis 频道」与「破坏性放弃旧版 `agent-gear` 兼容」**：前者在双端订阅时必然触发自我回环风暴；后者会导致存量未升级控制器无法使用应用预览 |
| TD6 | `AppPreview` 页签切换保活策略 | 参照现有 `terminal` 页签模式，在 `PreviewPane` 内对已打开的 `AppPreview` 页签保持挂载（非激活时 `hidden` 隐藏） | **放弃「切走即卸载 iframe」**：开发者频繁在「应用预览」与「代码/Git」页签间对照，切走卸载会导致页面状态、表单输入与未回传批注全部丢失 |
| TD7 | 预览令牌签发密钥隔离 | 从现有 `JWT_SECRET` 经 HKDF/SHA-256 派生专用子密钥（或独立可选环境变量 `GATEWAY_PREVIEW_SECRET`）并强校验 `typ: 'gateway-preview'` | **放弃「直接复签普通用户登录 JWT 载荷」**：防止预览令牌被误当作登录 Bearer Token 使用，实现凭据用途最小权限隔离 |

### 5.2 依赖约束

| 约束类别 | 约束说明 |
|---|---|
| **反向代理 / 开发代理同源性** | 生产 Ingress / 反向代理与开发期 `apps/agent-web/vite.config.ts` 均需将 `/api` 代理至 `agent-api` 且启用 WebSocket Upgrade（`ws: true`），确保 `agent-web` 与 `/api/gateway/*` 同源 |
| **前端依赖体量控制** | 元素局部截图依赖（如选用 `html-to-image`）必须通过动态 `import()` 独立分包懒加载，严禁进入首屏主 bundle |
| **Express 中间件挂载顺序约束** | 现状 `servers/agent-api/src/index.ts` 将全局 `express.json({ limit: '20mb' })` 挂载于 `gatewayProxyRouter` 之前，会提前消费被代理 `POST/PUT/PATCH application/json` 请求体流导致上游收到空体；必须将 `gatewayProxyRouter` 挂载于全局 `express.json()` 之前（与 `eventCallbackRouter`/`githubWebhookRouter` 同口径）或在代理路由绕过 body 预解析，确保应用内表单/API JSON 请求完整透传 |
| **控制器版本兼容** | 旧版 `agent-gear`（未声明 `gatewayCapabilities`）下，由 `controller-api` 自动按需补建隧道 + per-tunnel 串行排队保证 HTTP 预览与元素拾取完整可用；WS/HMR 握手即时返回 `501` 优雅降级并可手动刷新 |
| **平台 MCP 暴露指引同步** | 本期同步更新 `servers/agent-api/src/services/gateway-prompts.ts`（`gateway-exposure-guidance` 资源正文与防漂移测试）：补充租户/工作区访问控制说明，将原「不支持 WebSocket upgrade」更新为「支持 WebSocket / HMR 透传（旧版控制器不支持时仍可配置 `server.hmr: false` 回退手动刷新）」，同时保留 `base` / `allowedHosts` 与禁止自行拼接地址约束 |
| **目标应用前缀适配** | Dev Server 需按既有 `gateway-exposure-guidance` 配置 `base` / `basePath` 以确保静态资源路径命中 `/api/gateway/{controllerId}/{name}/`；非同源外链资源受浏览器 CORS 同源策略限制时自动走截图降级 |
| **工作区与只读约束** | 遵守 `docs/engineering/common-rules.md` 与 `apps/agent-web/AGENTS.md`：前端不得自行拼接网关地址、不得绕过 `HOME_OVERVIEW` 滥建高频轮询（活跃网关列表仅在会话所属控制器场景下按需加载与事件刷新）、严格遵守 `ui-ux-standards.md`（禁止 `<12px` 字号、禁止硬编码色值、禁止原生 Emoji） |

---

## 6. 非功能需求

### 6.1 性能与资源上限

| 维度 | 指标 / 上限 | 设计保障 |
|---|---|---|
| 桥接脚本体积 | `zag-inspector.js` 未压缩 ≤ `25 KB`（gzip ≤ `8 KB`） | 零外部依赖原生实现；支持私有短期缓存（带版本参数） |
| 悬停高亮帧率 | 鼠标移动高亮更新接近 60fps、零 `postMessage` 往返 | 高亮计算与 Shadow DOM 浮层渲染全部在 iframe 本地 `requestAnimationFrame` 节流完成 |
| 预览代理延迟 | 注入解析对 HTML 响应额外耗时 < `5 ms`（单 HTML 上限 `10 MiB` 超限跳过注入并原样透传） | 仅对 `text/html` 且已验签预览请求做简单末尾标签定位插入，不做重型 DOM AST 重写 |
| 局部截图体积 | 单张元素截图 ≤ `1 MB`；多元素总附件遵循 `InputBox` 既有 `10 MB` 合计上限 | PNG → JPEG/缩放渐进压缩；超限优雅降级纯文本 |
| 并发与连接保护 | 单控制器并发 WS 代理连接数上限（默认 `16`）、空闲超时回收（默认 `10 min`）、单 HTTP 响应体上限 `20 MiB` | 防止恶意页面或失控 Dev Server 耗尽 `agent-api` / `controller-api` 内存与文件描述符 |

### 6.2 安全边界与防御清单

1. **认证与越权隔离**：全路径强认证（`401`）；代理路由（HTTP / WS Upgrade）叠加控制器级租户 + 工作区成员与显式工作区/预览令牌串行正交校验，跨租户/跨工作区一律 `403` 且不泄露网关名存在性；静态脚本端点 `/api/gateway-assets/zag-inspector.js` 执行登录态鉴权（`401`）。
2. **预览模式防滥用与防伪造**：预览模式仅认服务端签发、带短 TTL 且绑定 `{userId, tenantId, workspaceId, controllerId, gatewayName, previewNonce}` 的签名令牌；禁止仅靠明文 `?__zag_preview=1` 触发注入。
3. **`postMessage` 防跨源劫持**：父子双向严格校验 `event.origin === window.location.origin`、`event.source` 引用一致、信封版本 `v === 1` 与随机 `previewNonce` 匹配，任何非法消息静默丢弃并记轻量客户端调试事件。
4. **防 XSS / 注入污染**：注入脚本标签属性值（`data-zag-token`、`data-zag-base-path`）严格受限于白名单字符集（十六进制/Base64URL 与已编码路径）并经 HTML 属性转义；注入文本不包含任何用户输入原文；拾取回传的 `outerHtmlSnippet` 仅作为代码文本注入提示词，前端展示区绝不以 `dangerouslySetInnerHTML` 渲染。
5. **缓存隔离、Referer 防护与零侵入**：预览 HTML 响应强制 `Cache-Control: private, no-store`、`Referrer-Policy: same-origin` 且移除 `ETag`，桥接脚本初始化后 `history.replaceState` 清洗浏览器 URL 内部参数；普通访问请求与响应不经过任何注入与头改写路径。

### 6.3 可观测性与结构化日志

严格遵循 `contracts/observability.md` 与 `docs/engineering/common-rules.md`：

- **日志规范**：服务端统一使用 pino 子 logger（`component: 'gateway-proxy'` / `'gateway-preview'` / `'gateway-relay'`），变量一律进结构化字段，错误对象一律进 `err` 字段，严禁 `console.*` 与 variadic 写法。
- **敏感值脱敏红线**：**严禁**在任何日志、span 属性或错误文案中记录 `Authorization`、`Cookie`、`__zag_pt` 预览令牌原文、`previewNonce`、上游请求/响应体原文或用户页面截图 base64。
- **关键审计与指标字段**：
  - 预览令牌签发（`info`）：`{ userId, tenantId, workspaceId, controllerId, gatewayName, sessionId }`；
  - 网关访问拒绝（`warn`）：`{ userId, controllerId, gatewayName, reason: 'unauthenticated' | 'tenant_mismatch' | 'workspace_denied' | 'invalid_preview_token', statusCode }`；
  - 预览 HTML 注入（`debug`）：`{ controllerId, gatewayName, injected: boolean, skipReason?, durationMs }`；
  - WS 代理生命周期（`info`）：仅在连接建立/关闭/失败时记 `{ controllerId, gatewayName, streamId, durationMs, closeReason }`；高频 `port-forward:ws:data` 帧流**不逐条开 span、不打 info 日志**（与 `acp:message` / `pty:data` 同口径）。
- **分布式追踪**：HTTP 代理延续既有 `port-forward:command` / `port-forward:response` 的 `_meta.traceparent` 双向传播；WS 代理仅在 `port-forward:ws:c2s`（`type: 'open'`）握手阶段传播一次链路上下文。

---

## 7. 验收标准

- [ ] **应用预览加载与导航**：在会话分屏「应用预览」页签内可直接加载本地控制器或云容器经 Gateway 暴露的运行中 Web 应用，支持活跃网关切换、快捷新建端口映射、路由导航与同步、刷新、以及桌面 / 平板（`768px`）/ 手机（`390px`）视口切换。
- [ ] **可视化元素拾取**：开启「拾取元素」不重载页面；悬停实时高亮目标 DOM 并展示元素标签与尺寸；点击可准确提取唯一 CSS Selector、净化 DOM 片段、关键计算样式、当前页面路由及可选局部截图（≤ `1 MB`），跨域图片触发 canvas tainted 时优雅降级为纯文本且不阻断拾取。
- [ ] **结构化插入对话框**：附加自然语言修改说明后，可一键将单条或多条元素上下文（含路由、Selector、DOM 片段、关键样式与可选图片附件）结构化插入 `InputBox` 并发送给 Agent。
- [ ] **零侵入与强隔离**：普通新标签页访问 Gateway 零脚本注入、零安全头改写；未鉴权访问返回 `401`，跨租户/跨工作区越权访问或伪造预览令牌一律返回 `403`。
- [ ] **Dev Server 并发与 HMR 验证**：Vite / Next.js 等脚手架子路径静态资源并发加载正常、查询参数不丢失，且支持 WebSocket / HMR 透传（旧版控制器平滑降级不阻塞 HTTP 预览）。

---

## 8. 相关文档

- [[../../product/draft/20261225-app-preview-element-picker.md]] — 产品需求文档（PRD）
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话与交互领域模型
- [[../../knowledges/domain/70-模型网关/00-上下文概览.md]] — 模型网关与端口网关领域模型
- [[../../knowledges/domain/70-模型网关/01-聚合与实体.md]] — 端口网关聚合与路由明细
- [[../../../contracts/gateway.graphql]] — Gateway GraphQL 契约
- [[../../../contracts/gateway-proxy.openapi.yaml]] — Gateway Proxy OpenAPI 契约
- [[../../../contracts/observability.md]] — 统一日志与可观测性契约
- [[../common-rules.md]] — 通用开发规范与领域模型同步规范
- [[../backend-rules.md]] — 后端开发规范
- [[../frontend-rules.md]] — 前端开发规范
- [[../ui-ux-standards.md]] — UI/UX 设计规范
