---
description: 会话内实时应用预览与可视化元素拾取（Design Mode Lite，Issue #891）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 可执行任务：Gateway GraphQL/OpenAPI 增量契约、agent-api 预览令牌与工作区读写改造、串行正交授权与按需 HTML 桥接脚本注入、WS/HMR 透传与 Express 中间件序修正、controller-api 与 agent-gear 连接级能力协商（新版并发 HTTP + 单向分频 WS、旧版按需补建隧道 + FIFO 串行 + 501 降级）、admin-api/cloud-controller/admin-web 零改动审计、agent-web PreviewAppTab 与 AppPreview 视口仿真/元素拾取/局部截图降级、TDD/DDD 落点、L1-L4 测试矩阵、数据模型与上线单、代码事实核对与计划期裁决
type: Permanent
tags: [应用预览, 元素拾取, Design Mode Lite, Gateway, WebSocket, 实现方案]
---

# 会话内实时应用预览与可视化元素拾取（Design Mode Lite）- 实现方案

**功能名称**：会话内实时应用预览与可视化元素拾取（Design Mode Lite，Issue #891）
**关联提案**：[[../proposals/20261225-feat-app-preview-element-picker.md]]
**关联 PRD**：[[../../product/draft/20261225-app-preview-element-picker.md]]
**关联 Issue**：[Deliay/z-agent-gear#891](https://github.com/Deliay/z-agent-gear/issues/891)
**计划版本**：v1.0
**创建日期**：2026-12-25
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261225-app-preview-element-picker`
**主 PR**：[Deliay/z-agent-gear#902](https://github.com/Deliay/z-agent-gear/pull/902)（base: `main`；本实现方案、独立 API 集成测试 Spec 与两处领域模型摘要对齐随本 PR 追加提交）
**领域模型影响**：上游方案已同步 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`70-模型网关/00-上下文概览.md`、`70-模型网关/01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`00-领域模型库-索引.md`。本计划**不新增领域概念或聚合**；按上游方案审核「待确认事项 #3/#4」顺手对齐两处残留措辞（`70-模型网关/00-上下文概览.md` 与 `01-聚合与实体.md` 中 MCP 创建上限统一按控制器级计数及暴露指引摘要行刷新），已随本提交同步落盘。

> 本计划是将已评审 [[../proposals/20261225-feat-app-preview-element-picker.md]]（技术提案 v1.0）与 [[../../product/draft/20261225-app-preview-element-picker.md]]（PRD v1.0）拆解为可执行任务的交付物，**不重复撰写技术方案本身**（系统架构、GraphQL/OpenAPI/Redis/Socket.IO/postMessage 契约细节、安全不变量以技术提案 §2–§6 为准并引用其路径）。
>
> 独立后端 API 集成测试 Spec 见 [[20261225-feat-app-preview-element-picker-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/gateway-app-preview.test.ts` 与 `gateway-app-preview-support.ts`）。

---

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0（F1–F6）与技术提案 v1.0（G1–G7）拆解为七组可并行推进、可独立验证的工程任务：

1. **契约与双写守卫（contract）**：增量更新 `contracts/gateway.graphql`、`contracts/gateway-proxy.openapi.yaml`、`contracts/port-forward-websocket.md`、`contracts/agent-controller-websocket.md` 及 `servers/agent-api/src/graphql/schemas/gateway.ts`，并新增契约一致性守卫测试，保证先改契约、再生成代码、后写实现。
2. **端口网关权限、预览令牌与 CRUD 边界（backend · `agent-api`）**：补齐 `gateways` / `createGateway` / `deleteGateway` 的工作区读写权限、控制器级上限计数与 `assertWorkspaceWritable` 只读拦截；新增无状态 HMAC-SHA256 `GatewayPreviewTokenService` 与 `createGatewayPreviewToken` GraphQL Mutation；同步更新平台 MCP `agent-gateway-tools` 暴露指引与防漂移守卫。
3. **网关 HTTP/WS 代理、按需注入与静态桥接脚本（backend · `agent-api`）**：将 `gatewayProxyRouter` 前置至 `express.json()` 之前并在 `compressionMiddleware` 豁免 `/api/gateway/`；实现 HTTP + WS Upgrade 串行正交授权（`401`/`403`/`404`）、无尾斜杠 `GET`/`HEAD` 302 归一、查询参数与原始请求体透传；实现仅鉴权预览 `text/html` 的按需注入与定向头放宽（普通访问零侵入）；实现登录态受控的 `GET /api/gateway-assets/zag-inspector.js`（原生轻量 IIFE + Shadow DOM 浮层 + `replaceState` 清洗 + SPA 路由监听）；新增基于 `ws` 的 `UPGRADE /api/gateway/:controllerId/:name/*` 双向中继（单向 Redis 频道 `port-forward:ws:c2s` / `s2c`）。
4. **连接级能力协商、并发 HTTP 与 WS/HMR 透传（backend · `controller-api` & `agent-controller`）**：在 `register` 增加可选 `gatewayCapabilities: { concurrentHttp, wsProxy }`；新版 `agent-gear` 走独立并发 `port-forward:http:request|response`（原生 `http.request`）与 `port-forward:ws:open|opened|data|close`（`ws` 客户端）；旧版 `agent-gear` 由 `controller-api` 自动按需补建隧道 + per-tunnel FIFO 串行排队向后兼容 HTTP 预览，WS 即时回 `501 WS_PROXY_UNSUPPORTED`；修复历史 `tunnel:close` 缺少 `(controllerId, port)` 匹配缺陷并移除冗余 `subscribeResponses`；强制多副本非持有连接副本静默忽略。
5. **会话内「应用预览」与 Design Mode Lite 闭环（frontend · `agent-web`）**：扩展 `PreviewTab`（`kind: 'app'`）与 `PreviewPane`（常驻保活挂载）；`SessionHeader` 新增「应用预览」入口与活跃网关角标；扩展 `html-protocol.ts`、`types.ts`、`annotation-label.ts`、`annotations-to-part.ts` 与 `preview-events.ts`；新增 `AppPreview`（网关下拉/快捷复用 `GatewayDialog` 新建、路由栏、刷新、桌面/平板 `768px`/手机 `390px` 视口切换、零重载拾取模式、复用 `AnnotationPopup`/`AnnotationList`、懒加载 `html-to-image` 局部截图 ≤1MB 及跨域降级）；扩展 `SessionView.handleAnnotation` 注入结构化文本 + 可选图片片段（遵守 `10MB` 总上限与 `prompt.image` 能力门控）。
6. **开发代理与零改动边界（infra）**：`apps/agent-web/vite.config.ts` 的 `/api` 代理补齐 `ws: true` 且 `manualChunks` 独立拆分 `html-to-image`；明确 `admin-api`、`cloud-controller`、`admin-web`、`AgentGear.AppHost` 零代码改动审计结论与生产反向代理要求。
7. **四层质量防线验证与上线收口（qa）**：覆盖 L1 GraphQL Codegen、L2 `unit` + `browser`（真实 Chromium 视口/溢出/交互/降级）、L3 `tests/api` 独立套件（`API-APV1~18`）与既有 `gateway.test.ts` 回归、L4 精简全栈 E2E 黄金路径（1 条 `isolated`），并交付上线单与回滚手册。

### 1.2 在范围

- **contract**：`contracts/gateway.graphql`、`contracts/gateway-proxy.openapi.yaml`、`contracts/port-forward-websocket.md`、`contracts/agent-controller-websocket.md`；`servers/agent-api/src/graphql/schemas/gateway.ts` 及契约守卫测试。
- **backend**：`servers/agent-api`、`servers/controller-api`、`packages/agent-controller`（含全部配套单测）；`servers/admin-api` 与 `servers/cloud-controller` 纳入零改动审计。
- **frontend**：`apps/agent-web`（含 L1 codegen、L2 `unit` + `browser` 测试）；`apps/admin-web` 纳入零改动审计。
- **infra**：`apps/agent-web/vite.config.ts`（`/api` 启用 `ws: true` + `html-to-image` 独立分包）、新增依赖清单（`ws`、`@types/ws`、`html-to-image`）、新增环境变量配置与生产反向代理校验点。
- **qa / docs**：本实现方案、独立 API 集成测试 Spec、两处领域模型残留措辞同步、`tests/api` 新增套件与回归、`tests/e2e` 精简黄金路径。

### 1.3 不在范围

- 持久化数据库集合变更或数据库迁移脚本（本需求零集合新增、零字段增删、零数据迁移，详见 §6）。
- `servers/admin-api`、`servers/cloud-controller`、`apps/admin-web` 业务代码修改（详见 §3.2.4 / §3.3.2 审计）。
- 可视化拖拽改布局 / 双向写回源码属性面板 / 持久化跨会话元素批注存储（对齐提案 §1.3）。
- 第三方跨域站点通用反向代理或免登录公网预览。
- 改写已评审 PRD v1.0 与技术提案 v1.0 正文（审核待确认 4 项均在 §8 计划期裁决固化，领域模型 2 处措辞同步已落盘）。

---

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 · 契约与双写守卫<br/>contracts/*.graphql|yaml|md<br/>agent-api schemas/gateway.ts + 守卫先红"]
    P1["Phase 1 · agent-api 权限与预览令牌<br/>config / GatewayPreviewTokenService<br/>GatewayAuthGuard / GatewayService 工作区改造<br/>createGatewayPreviewToken + MCP 指引同步"]
    P2["Phase 2 · 跨服务中继与本地代理<br/>agent-controller: gatewayCapabilities + 并发 HTTP + WS<br/>controller-api: 能力路由 + 旧版补建/FIFO + 单向 WS<br/>双侧共享 fixture 协议测试"]
    P3["Phase 3 · agent-api HTTP/WS 代理与注入<br/>HtmlPreviewInjector + zag-inspector.js 静态路由<br/>gateway-proxy HTTP + gateway-ws-proxy Upgrade<br/>index.ts 路由前置 + compression 豁免"]
    P4["Phase 4 · agent-web L1/基础协议与 Store<br/>graphql:codegen + vite ws:true + html-to-image 分包<br/>preview store(app) + html-protocol 扩展<br/>types/annotations-to-part/element-screenshot"]
    P5["Phase 5 · agent-web UI 闭环与 L2 测试<br/>AppPreview + SessionHeader 角标 + PreviewPane 保活<br/>SessionView 文本+图片回传 + GatewayDialog 复用<br/>unit + browser 真实 Chromium 验证"]
    P6["Phase 6 · QA 集成验证与上线收口<br/>落地 tests/api gateway-app-preview.test.ts(API-APV1~18)<br/>既有 gateway 回归 + L4 1条 E2E 黄金路径<br/>上线单与验收 checklist 核对"]

    P0 --> P1
    P0 --> P2
    P0 --> P4
    P1 --> P3
    P2 --> P3
    P4 --> P5
    P3 --> P6
    P5 --> P6
```

### 阶段依赖与并行策略

- **Phase 0（契约先行，阻塞下游）**：先更新 4 份 `contracts/*` 文件与 `servers/agent-api/src/graphql/schemas/gateway.ts` 及 `gateway.test.ts` 双写守卫；完成后即可解锁三条并行研发线：**Line A（`agent-api` P1→P3）**、**Line B（`controller-api` + `agent-controller` P2）**、**Line C（`agent-web` P4→P5）**。
- **Phase 1 → Phase 3（`agent-api` 串行）**：P3 的代理授权、预览令牌验签与 WS Upgrade 依赖 P1 的 `GatewayAuthGuard`、`GatewayPreviewTokenService` 与 `config`；P3 的 WS Upgrade 帧字段与 P2 的单向 Redis 频道需使用同一份共享 payload 约定。
- **Phase 2（`agent-controller` 与 `controller-api` 双向联测）**：先定义 `gatewayCapabilities` 与 `port-forward:http:*` / `port-forward:ws:*` 共享 fixture，再分别实现 `agent-gear` 与 `controller-api`，杜绝单边 mock 假绿（遵循 `controller-api/AGENTS.md` 约束）。
- **Phase 4 → Phase 5（`agent-web` 独立 L1/L2 推进）**：P0 完成后立刻执行 `pnpm --dir apps/agent-web run graphql:codegen`，借助对齐 L1 类型的 Apollo Mock 与同源测试 iframe 完成全部 L2 `unit` + `browser` 测试，无需等待后端联调。
- **Phase 6（串行集成收口）**：后端 + 前端全部单测与构建绿灯后，通过 Aspire 拉起全栈，先串行跑 `tests/api`（新增 `API-APV1~18` + 既有回归），再跑 `tests/e2e`（**禁止 `tests/api` 与 `tests/e2e` 并行同一套服务**）。

---

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 改动标记：`新增` = 新建文件；`修改` = 修改存量文件；`零改动` = 经代码核查确认无需改动并记录理由。单元测试文件与源码同目录命名 `*.test.ts(x)`。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/gateway.graphql` | 修改 | 追加 `type GatewayPreviewToken { token: String!, previewNonce: String!, basePath: String!, endpoint: String!, expiresAt: String! }`；`Mutation` 追加 `createGatewayPreviewToken(sessionId: ID, controllerId: ID!, gatewayName: String!): GatewayPreviewToken!`；补充 `gateways` / `createGateway` / `deleteGateway` 的工作区权限、控制器级上限计数与只读工作区 `global workspace is read-only` 注释。 | 提案 §3.1 |
| `contracts/gateway-proxy.openapi.yaml` | 修改 | ① 新增 `ALL /gateway/{controllerId}/{name}`（`GET`/`HEAD` 鉴权通过后 302 尾斜杠归一）与补充 `ALL /gateway/{controllerId}/{name}/{path}` 的 `__zag_preview` / `__zag_pt` / `X-Zag-Preview` / `X-Zag-Preview-Token` / `X-Workspace-Id` 参数、`403`（`Forbidden` / `Invalid preview token`）响应与按需 HTML 注入/头改写/普通零侵入语义；② 新增 `GET /gateway-assets/zag-inspector.js`（`200` / `401`）；③ 补充 `UPGRADE /gateway/{controllerId}/{name}/{path}` WebSocket / HMR 透传文档与 `401`/`403`/`404`/`501`（`WS_PROXY_UNSUPPORTED`）/`502` 错误码（按计划裁决 C1 明确区分 `501` 与 `502`）。 | 提案 §3.2、§3.5；裁决 C1 |
| `contracts/port-forward-websocket.md` | 修改 | 增补 v1.1 扩展章节：① `port-forward:http:request` / `port-forward:http:response` 并发 HTTP 事件格式与 20 MiB 响应上限；② `port-forward:ws:open` / `port-forward:ws:opened` / `port-forward:ws:data` / `port-forward:ws:close` 事件与单向 Redis 频道 `port-forward:ws:c2s` / `port-forward:ws:s2c`、多副本非持有者静默忽略与旧版 `501` 降级规则；③ 旧版 `port-forward:create|data|close` 按需补建与 per-tunnel FIFO 串行兼容说明。 | 提案 §3.3 |
| `contracts/agent-controller-websocket.md` | 修改 | 在 `register` 上行载荷表追加可选字段 `gatewayCapabilities?: { concurrentHttp?: boolean; wsProxy?: boolean }`，声明仅内存保存不落库、缺省视为 `{ concurrentHttp: false, wsProxy: false }`。 | 提案 §3.3 #1 |
| `servers/agent-api/src/graphql/schemas/gateway.ts` | 修改 | 与 `contracts/gateway.graphql` 逐字段镜像 `GatewayPreviewToken` 与 `createGatewayPreviewToken` mutation。 | 提案 §3.1；`backend-rules.md` |
| `servers/agent-api/src/graphql/schemas/gateway.test.ts` | 新增 | 契约双写守卫：对比 `contracts/gateway.graphql` 与 `gatewayTypeDefs`，断言 `Gateway` / `GatewayList` / `GatewayPreviewToken` 字段与 `Query.gateways` / `Mutation.createGateway|deleteGateway|createGatewayPreviewToken` 签名逐字一致。 | 提案 §3.1 |

**契约兼容性声明**：全部为向后兼容的追加式变更（新增 GraphQL 类型与 Mutation、新增可选 Socket.IO 能力字段与事件、新增 REST 静态脚本端点与代理参数）；既有 `Gateway` 字段、`Gateway.endpoint` 派生口径与旧版 `port-forward:create|data|close` 事件保持兼容。

---

### 3.2 backend

#### 3.2.1 `servers/agent-api`

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/package.json` | 修改 | 新增运行依赖 `ws` 与开发依赖 `@types/ws`（用于 `WebSocketServer({ noServer: true })` 处理 `/api/gateway/:controllerId/:name/*` Upgrade）。 | 提案 §3.2 #3；裁决 C6 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增环境变量配置：① `gatewayPreviewSecret: process.env.GATEWAY_PREVIEW_SECRET || ''`（为空时在令牌服务中由 `config.jwtSecret` 经 SHA-256 域分离派生）；② `gatewayPreviewTokenTtlSeconds`（默认 `7200`，`toPositiveIntStrict`）；③ `gatewayWsHandshakeTimeoutMs`（默认 `5000`，`toPositiveIntStrict`）；④ `gatewayWsIdleTimeoutMs`（默认 `600_000`，`toPositiveIntStrict`）；⑤ `gatewayWsMaxPerController`（默认 `16`，`toPositiveIntStrict`）；⑥ `gatewayMaxResponseBytes`（默认 `20 * 1024 * 1024`，`toPositiveIntStrict`）。 | 提案 §4.2、§6.1；§7.4 |
| `servers/agent-api/src/services/gateway-preview-token.ts` | 新增 | 无状态预览令牌服务：① 密钥派生 `derivePreviewSigningKey(jwtSecret, explicitSecret)`（若 `explicitSecret` 非空直接用，否则 `HMAC/SHA256('zag:gateway-preview:v1', jwtSecret)`，绝不复签普通登录 JWT 密钥）；② `signGatewayPreviewToken(claims)` 生成随机 32-hex `previewNonce`、签发 `typ: 'gateway-preview'` JWT 并返回 `{ token, previewNonce, basePath, endpoint, expiresAt }`（复用 `buildGatewayBasePath`/`buildGatewayEndpoint`）；③ `verifyGatewayPreviewToken(token, expected)` 强校验签名、未过期、`typ === 'gateway-preview'`、`sub`、`tenantId`、`controllerId`、`gatewayName`、`workspaceId`（含 `null` 精确比对）。 | 提案 §3.1、§4.2、TD7 |
| `servers/agent-api/src/services/gateway-preview-token.test.ts` | 新增 | 覆盖签发/验签成功、过期拒绝、普通登录 JWT 被拒绝（密钥隔离 + `typ` 校验）、跨用户/跨租户/跨工作区/跨控制器/跨网关名篡改拒绝、`workspaceId: null` 精确匹配、`basePath`/`endpoint` 同源校验。 | TDD |
| `servers/agent-api/src/services/gateway-auth.ts` | 新增 | 统一端口网关访问控制守卫（HTTP 与 WS Upgrade 共用）：① `parseCookieHeader(cookieHeader)` 解析裸 `http.IncomingMessage` 的 `token` Cookie（WS Upgrade 绕过 `cookieParser`）；② `authenticateGatewayRequest(req)` 按 Bearer 优先 → Cookie 其次验签并返回 `{ id, username, tenantId }`；③ `authorizeControllerGatewayAccess({ user, controllerId, workspaceHeader, previewFlag, previewToken, gatewayName })` 严格按提案 §3.6 流程执行 A2–A9 **串行正交校验**：先查 `Controller`（缺失 `404`）→ 租户归属 + `workspaceId` 成员/个人兜底（无权 `403 Forbidden`，早于网关名查询）→ 若携带 `X-Workspace-Id` 调用 `resolveWorkspaceContext` 校验匹配（含 `controller.workspaceId == null` 仅匹配个人 `global` 工作区）→ 若携带预览标记（`__zag_preview=1` 或 `X-Zag-Preview: 1`）强制验签 `previewToken`（失败 `403 Invalid preview token`）→ 查 `Gateway { controllerId, name, status: 'active' }`（缺失 `404`）。记录结构化 `warn` 审计日志（绝不记录 token/Cookie）。 | 提案 §3.6、§6.3；裁决 C8 |
| `servers/agent-api/src/services/gateway-auth.test.ts` | 新增 | 覆盖提案 §3.6 全部 A1–A9 分支：401 匿名、404 控制器不存在、403 跨租户、403 跨工作区（验证不查网关名防探测）、团队工作区普通成员/admin 放行、`controller.workspaceId == null` 本人放行/他人拒绝、`X-Workspace-Id` 与预览令牌同时携带时的串行正交校验（任一失败均 403）、同工作区他人复用 `__zag_pt` 403。 | TDD |
| `servers/agent-api/src/services/gateway.ts` | 修改 | ① `findAllByController(controllerId, userId)`：存在 `WorkspaceContext` 时先经 `Controller.findOne({ _id: controllerId, ...actorFilter(userId) })` 校验可见性（不可见抛 `Controller not found`），再按 `{ controllerId, tenantId: ws.tenantId }` 查询返回并填充 `limit: config.gatewayMaxPerController`；无 `WorkspaceContext` 时保留 `{ controllerId, userId }` 个人过滤。② `create(...)`：入口显式调用 `assertWorkspaceWritable(getWorkspaceContext())`；每控制器上限改为 `Gateway.countDocuments({ controllerId })`（控制器级计数，与唯一索引对齐，同时覆盖 GraphQL 与 MCP）。③ `delete(...)`：入口显式调用 `assertWorkspaceWritable(getWorkspaceContext())`；有 `WorkspaceContext` 时先校验 `Controller` 可见性，再按 `{ controllerId, name, tenantId: ws.tenantId }` 删除；无 `WorkspaceContext` 保留 `{ controllerId, userId, name }`。④ 新增 `createPreviewToken({ userId, sessionId, controllerId, gatewayName })`：按提案 §3.1 校验可选 `sessionId`（传入时 `Session.findOne({ _id: sessionId, ...actorFilter(userId) })` 缺失抛 `Session not found`、`String(session.controllerId) !== controllerId` 抛 `Session controller mismatch`）、`Controller` 可见与在线、`Gateway` active、个人存量 `controller.workspaceId == null` 兜底（仅本人且无上下文或个人 global 工作区，令牌 `workspaceId: null`），调用 `signGatewayPreviewToken` 返回并打 `info` 审计日志。 | 提案 §3.1、§6.3；裁决 C3 |
| `servers/agent-api/src/services/gateway.test.ts` | 修改 | 更新 `countDocuments` 与 `limit` 断言；补齐团队工作区可见性列表/删除、全局工作区 `developer` 只读拦截（`global workspace is read-only`）、控制器级上限计数、`createPreviewToken` 全部校验分支（带 `sessionId` 正常/不存在/控制器不匹配、省 `sessionId`、离线控制器、无活跃网关、只读会话放行、`controller.workspaceId == null` 兜底）。 | TDD |
| `servers/agent-api/src/graphql/resolvers/gateway.ts` | 修改 | 新增 `Mutation.createGatewayPreviewToken`（校验 `currentUser`，透传错误码 `NOT_FOUND` / `BAD_USER_INPUT` / `FORBIDDEN`）；同步规范 `gateways` / `createGateway` / `deleteGateway` 的 `FORBIDDEN`（只读工作区）与 `NOT_FOUND` 错误码映射。 | 提案 §3.1、§3.5 |
| `servers/agent-api/src/graphql/resolvers/gateway.test.ts` | 修改 | 覆盖 `createGatewayPreviewToken` 认证、入参透传、错误码映射，以及 `createGateway`/`deleteGateway` 在只读工作区下抛出 `FORBIDDEN`（`global workspace is read-only`）。 | TDD |
| `servers/agent-api/src/services/gateway-html-injector.ts` | 新增 | 纯函数 HTML 预览注入器与响应头重写器：① `isInjectableHtmlResponse(statusCode, headers, bodyBytes)`：仅当非 `204`/`304`、`Content-Type` 匹配 `text/html`（不区分大小写）且原始字节长度 ≤ `10 MiB` 时返回 true；② `decodeHtmlBodyIfCompressed(headers, bodyBuffer)`：若上游忽略 `accept-encoding: identity` 仍返回 `gzip`/`br`/`deflate`，先解压再注入并移除 `content-encoding`（解压失败则安全回退原样透传）；③ `injectInspectorScript(html, { token, basePath, version })`：白名单校验 `token`（仅 `[A-Za-z0-9_-]`）并 HTML 属性转义，在最后一个 `</body>`（大小写不敏感）前插入 `<script src="/api/gateway-assets/zag-inspector.js?v=1" data-zag-inspector="1" data-zag-token="..." data-zag-base-path="..."></script>`，无 `</body>` 则插在最后一个 `</html>` 前，否则文末追加；④ `rewritePreviewHeaders(headers, bodyByteLength)`：删除 `x-frame-options`、`etag`、`content-length`、`content-encoding`（若已解包），改写 `content-security-policy`（仅追加/替换 `frame-ancestors 'self'` 并确保 `script-src` 含 `'self'`，不动其他指令），强制设置 `Referrer-Policy: same-origin`、`Cache-Control: private, no-store` 与新 `Content-Length`。 | 提案 §3.2 #1、TD3、§6.1、§6.2 |
| `servers/agent-api/src/services/gateway-html-injector.test.ts` | 新增 | 覆盖标准 `</body>` 注入、无 `</body>` 降级 `</html>`/文末、大小写混合标签、非 HTML/204/304/>10MiB 跳过、gzip 响应解包注入、CSP 有/无 `frame-ancestors` 与 `script-src` 改写、`X-Frame-Options` 移除、`Referrer-Policy` / `Cache-Control` / `ETag` 改写、属性值 XSS 转义防注入。 | TDD |
| `servers/agent-api/src/assets/zag-inspector.ts` | 新增 | 导出构建好的轻量原生 IIFE 脚本字符串 `ZAG_INSPECTOR_SCRIPT`（未压缩 ≤ `25 KB`，零外部依赖）与版本号常量 `ZAG_INSPECTOR_VERSION = '1'`：① 从 `document.currentScript` 读取 `data-zag-token`（`previewNonce`）与 `data-zag-base-path`；② 初始化后立即 `history.replaceState` 清洗 `location.search` 中的 `__zag_preview` 与 `__zag_pt`（保留其余 query 与 hash）；③ 校验同源 `event.origin === window.location.origin`、`event.source === window.parent`、`v === 1`、`token === previewNonce`；④ 实现 `zag:setInspectMode` 零重载开关、封闭 Shadow DOM 悬停蓝框与浮动元素胶囊（`tag.class · W×H`，`requestAnimationFrame` 节流）、点击拦截与选中/取消选中；⑤ 复用 `html-selector` 同口径唯一 CSS Selector（round-trip 校验、≤2048 码点）、DOM 克隆剥离 `data-zag-*` 与浮层宿主（`outerHtmlSnippet`/`innerHtml` ≤4000 码点，`textSnippet` ≤300 字符）、4 组白名单 `computedStyles` 采样与相对 `routeUrl` 计算；⑥ Hook `history.pushState` / `replaceState` + `popstate` / `hashchange` 上报 `zag:route-change`；⑦ 兼容 `zag:syncHighlights`、`zag:locate` / `zag:locate-result`、`zag:clearSelection`、`zag:clearLocate`、`zag:ping`、`zag:scroll`、`zag:selector-invalid`。 | 提案 §3.2 #2、§3.4、TD1、TD3、§6.1 |
| `servers/agent-api/src/assets/zag-inspector.test.ts` | 新增 | 体积门禁（`Buffer.byteLength <= 25 * 1024`）、语法可解析校验；在 DOM/vm 环境下测试 `replaceState` 清洗 `__zag_preview`/`__zag_pt` 且保留业务 query、非法 origin/token 静默忽略、`zag:setInspectMode` 拦截点击并上报完整 `zag:element-picked` 字段、DOM 净化无 `data-zag-*` 残留、`pushState` 触发 `zag:route-change`、`zag:locate` 成功与 `not-found`。 | TDD |
| `servers/agent-api/src/routes/gateway-proxy.ts` | 修改 | ① 新增 `GET /gateway-assets/zag-inspector.js`（走 `authenticateGatewayRequest` 仅登录态鉴权，`200 application/javascript; charset=utf-8` + `X-Content-Type-Options: nosniff` + `Cache-Control: private, max-age=300` 或 `401`）；② 新增 `ALL /gateway/:controllerId/:name` 无尾斜杠路由：`GET`/`HEAD` 在通过 `authorizeControllerGatewayAccess`（401/403/404）后返回 `302 Found` 指向 `/api/gateway/{c}/{n}/`（保留原 query），非 `GET`/`HEAD` 直接按 `/` 代理；③ 升级 `ALL /gateway/:controllerId/:name/{*path}`：接入 `authorizeControllerGatewayAccess`；完整保留原始查询字符串并剥离 `__zag_preview` / `__zag_pt` / `X-Zag-Preview` / `X-Zag-Preview-Token` / `host`；预览请求头注入 `accept-encoding: identity`；仅预览认证通过且满足 HTML 注入条件时调用 `gateway-html-injector`，普通访问完全旁路零改写；支持多值响应头（`string | string[]`）与 `20 MiB` 响应上限拦截（超限 `502`）；同步更新 `authenticateExpressUser` 导出返回 `{ id, username, tenantId }`（向后兼容既有测试导入）。 | 提案 §3.2、§3.6；裁决 C8 |
| `servers/agent-api/src/routes/gateway-proxy.test.ts` | 修改 | 覆盖 `zag-inspector.js` 200/401、无尾斜杠 `GET`/`HEAD` 302 归一与 `POST` 直转、query 透传与 `__zag_*` 剥离、普通访问零注入/零头改写、预览访问 HTML 注入与非 HTML 透传、伪造令牌 403、跨租户/跨工作区 403、多值响应头与 20 MiB 截断 502、JSON 请求体完整透传。 | TDD |
| `servers/agent-api/src/routes/gateway-ws-proxy.ts` | 新增 | HTTP Upgrade 处理器 `handleGatewayWsUpgrade(req, socket, head)`：① 匹配 `/api/gateway/:controllerId/:name` 或 `/api/gateway/:controllerId/:name/*`（不匹配返回 `false`）；② 复用 `authenticateGatewayRequest` 与 `authorizeControllerGatewayAccess`（401/403/404 直接写 HTTP 状态行并销毁 socket）；③ 强制单控制器并发上限（`config.gatewayWsMaxPerController`，超限回 `429`/`503` 关闭）；④ 独立 Redis 订阅 `port-forward:ws:s2c`（唯一订阅方），向 `port-forward:ws:c2s` 发布 `type: 'open'`（携带 `_meta.traceparent`、已剥离 `__zag_*` 的 `path`、规范化 headers 与 `Sec-WebSocket-Protocol`）；⑤ 5s 握手超时回 `HTTP/1.1 502 Bad Gateway`；收到 `opened { accepted: false, statusCode: 501, error: 'WS_PROXY_UNSUPPORTED' }` 立即回 `HTTP/1.1 501 Not Implemented` 关闭；收到 `accepted: true` 后由 `WebSocketServer({ noServer: true })` 完成 upgrade 并双向转发 `data`（base64 + `isBinary`）与 `close`，挂载 10min 空闲超时回收定时器；仅连接建立/关闭/失败记 `info`/`warn` 日志，数据帧零 info 日志、零 span。 | 提案 §3.2 #3、§3.3 #3、§6.1、§6.3；裁决 C1、C6 |
| `servers/agent-api/src/routes/gateway-ws-proxy.test.ts` | 新增 | 覆盖 WS Upgrade 401/403/404、旧版 `501 WS_PROXY_UNSUPPORTED` 即时拒绝、5s 握手超时 502、正常 101 升级与文本/二进制双向帧转发、双侧关闭清理、空闲超时回收、单控制器并发上限拒绝、非目标路径放行。 | TDD |
| `servers/agent-api/src/middleware/compression.ts` | 修改 | 在 `isSSE` 判定前显式跳过 `req.path.startsWith('/api/gateway/')`，避免代理应用含 `/stream` 子路径时被误包 gzip/br 破坏响应流。 | 裁决 C5 |
| `servers/agent-api/src/middleware/compression.test.ts` | 新增或修改 | 补充断言：请求路径 `/api/gateway/c1/app/api/stream` 携带 `Accept-Encoding: gzip` 时不被 `compressionMiddleware` 注入 `Content-Encoding`。 | TDD |
| `servers/agent-api/src/index.ts` | 修改 | ① 将 `app.use('/api', gatewayProxyRouter)` 上移至 `cookieParser()` 之后、`app.use(express.json({ limit: '20mb' }))` 之前（与 `eventCallbackRouter`/`githubWebhookRouter` 同区），确保代理 JSON 请求体不被预消费；② 捕获 `const server = app.listen(config.port, ...)` 并注册 `server.on('upgrade', (req, socket, head) => { void handleGatewayWsUpgrade(req, socket, head); })`。 | 提案 §5.2；代码核查 |
| `servers/agent-api/src/services/gateway-prompts.ts` | 修改 | 同步更新 `GATEWAY_EXPOSURE_GUIDANCE_PROMPT` 与资源 `description`：① 补充多租户/工作区访问控制（`401` 未登录、`403` 跨工作区/租户拒绝）；② 将「不支持 WebSocket upgrade」更新为「支持 WebSocket / HMR 透传（旧版控制器不支持时仍可配置 `server.hmr: false` 回退手动刷新）」；③ 保留 `base` / `allowedHosts` / 禁止自行拼接地址 / 30s 超时 / 控制器上限与命名规则。 | 提案 §5.2 |
| `servers/agent-api/src/services/gateway-prompts.test.ts` | 修改 | 更新防漂移守卫（`T-GP2`/`T-GP3`）：断言包含多租户/工作区 `403`、WS/HMR 透传支持及旧版 `hmr: false` 回退说明。 | 提案 §5.2 |
| `servers/agent-api/src/services/gateway-tools.ts` | 修改 | 在 `GATEWAY_ERRORS` 白名单补充 `WORKSPACE_READ_ONLY_MESSAGE`（防御式兼容）；确认 `gateway_create_endpoint` 随 `gatewayService.create` 自动生效控制器级上限计数（无 ALS 时 `gateway_list`/`gateway_delete_endpoint` 保持个人过滤）。 | 裁决 C3 |

#### 3.2.2 `servers/controller-api`

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/gateway-capabilities.ts` | 新增 | 白名单归一化 `normalizeGatewayCapabilities(raw: unknown): GatewayCapabilities`（返回 `{ concurrentHttp: boolean, wsProxy: boolean }`，缺失/非法默认双 `false`）。 | 提案 §3.3 #1 |
| `servers/controller-api/src/services/gateway-capabilities.test.ts` | 新增 | 覆盖缺失/null/非对象/部分字段/合法布尔值的归一化行为。 | TDD |
| `servers/controller-api/src/services/gateway-relay.ts` | 修改 | 核心重构（兼容新旧双路径 + 单向 WS + 多副本隔离）：<br/>① 维护内存表 `controllerSockets: Map<controllerId, { socket, capabilities }>`，提供 `registerControllerSocket(controllerId, socket, capabilities)` 与 `unregisterControllerSocket(controllerId, socket)`（按 `socket.id` 比对防误删重连新连接，断连时对称清理该 socket 的挂起 HTTP、旧隧道与活跃 WS 流并通知 `port-forward:ws:s2c` close）；<br/>② 移除无意义的 `subscribeResponses()`；新增单向订阅 `port-forward:ws:c2s`（仅消费不回发）并仅向 `port-forward:ws:s2c` 发布；<br/>③ **多副本非持有者静默忽略**：收到 `proxy:request` 或 `ws:c2s(open)` 时，若本副本 `controllerSockets` 未持有目标 `controllerId`（或已断开），**直接 return 静默忽略**，绝不发布 `502` 或 `opened(accepted:false)`；`ws:c2s(data/close)` 对未知 `streamId` 同样静默忽略；<br/>④ **新版 HTTP 并发快路径（`concurrentHttp === true`）**：直接 `socket.emit('port-forward:http:request', withTraceMeta({ requestId, port, method, path, headers, body }))`，无需预建隧道；收到 `handleHttpResponse` 后校验 20 MiB 上限并发布至 `port-forward:response`（保留多值头）；<br/>⑤ **旧版 HTTP 回退路径（`concurrentHttp === false`）**：对 `(controllerId, port)` 实施 **per-tunnel FIFO 串行排队**；内存缺失隧道时自动按需补发 `port-forward:create` 等待 `port-forward:created`（5s 超时）后再顺序发送 `port-forward:data`；<br/>⑥ **WS 透传路径**：若 `wsProxy === false`，持有副本立即向 `port-forward:ws:s2c` 发布 `{ type: 'opened', streamId, accepted: false, statusCode: 501, error: 'WS_PROXY_UNSUPPORTED' }`；若 `wsProxy === true`，检查单控制器活跃 WS 上限（默认 16）后 `socket.emit('port-forward:ws:open', ...)`，并双向中继 `port-forward:ws:opened|data|close`（`data` 不开 span、不打 info 日志）；<br/>⑦ 修复 `tunnel:close` 命令处理：同时支持按 `tunnelId` 与按 `{ controllerId, port }` 关闭匹配旧隧道与活跃 WS 流。 | 提案 §3.3、§6.1、§6.3；裁决 C1、C7 |
| `servers/controller-api/src/services/gateway-relay.test.ts` | 修改 | 覆盖：① 多副本非持有者静默忽略 `proxy:request` 与 `ws:c2s`（断言 `publish` 零调用）；② 新版并发 5 路 HTTP 乱序返回不串包（含 query 与多值头）；③ 旧版按需补建隧道 + 并发请求 FIFO 串行排队；④ 旧版 `wsProxy=false` 即时发 `501 WS_PROXY_UNSUPPORTED`；⑤ 新版 WS 握手、双向 data 与对称 close、socket 断连级联清理；⑥ `tunnel:close` 按 `(controllerId, port)` 清理旧隧道；⑦ 使用与 `agent-controller` 共享的真实事件 fixture。 | TDD；`controller-api/AGENTS.md` |
| `servers/controller-api/src/services/socketio.ts` | 修改 | ① `RegisterPayload` 新增 `gatewayCapabilities?: unknown`；② `register` 成功后调用 `gatewayRelayService.registerControllerSocket(controller._id.toString(), socket, normalizeGatewayCapabilities(payload.gatewayCapabilities))`；③ 注册新 Socket.IO 事件：`port-forward:http:response`、`port-forward:ws:opened`、`port-forward:ws:data`（高频通道直挂 `socket.on`，不开 span，与 `port-forward:data` / `pty:data` 同口径）、`port-forward:ws:close`；④ `disconnect` / `unregister` / `SESSION_REPLACED` 调用 `gatewayRelayService.unregisterControllerSocket(controllerId, socket)`。 | 提案 §3.3 |
| `servers/controller-api/src/services/socketio.test.ts` | 修改 | 补充 `register` 上报 `gatewayCapabilities`（新旧版本）、新 `port-forward:http:response` / `port-forward:ws:*` 事件转发与 `disconnect` 清理单测。 | TDD |

#### 3.2.3 `packages/agent-controller`（`agent-gear`）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/package.json` | 修改 | 新增运行依赖 `ws` 与开发依赖 `@types/ws`（本地 Dev Server WS 客户端连接）；如需发布新版本按发布流程递增 `version`。 | 提案 §3.3；裁决 C6 |
| `packages/agent-controller/src/gateway.ts` | 修改 | 保留旧版 `createTunnel` / `handleTunnelData` / `closeTunnel` 方法向后兼容，并新增：<br/>① `handleHttpRequest(payload, serverSocket)`：按 `requestId` 发起独立 `http.request({ host: '127.0.0.1', port, method, path, headers })`，支持任意二进制 body、完整 query、自动分块解码与多值响应头（`res.headers`），响应体流式累加并强制 `20 MiB` 上限保护（超限中止并返回 `502`），30s 单请求超时，完成后 `serverSocket.emit('port-forward:http:response', ...)`；<br/>② `handleWsOpen(payload, serverSocket)` / `handleWsData` / `handleWsClose`：按单实例并发上限（默认 16）与 5s 握手超时创建 `new WebSocket('ws://127.0.0.1:${port}${path}', protocols, { headers })`，握手成功发 `port-forward:ws:opened { streamId, accepted: true, headers }`，失败发 `accepted: false, statusCode: 502`；双向中继帧（base64 + `isBinary`）与关闭码；<br/>③ `closeAll()` 扩展同步销毁进行中 HTTP 请求与全部活跃本地 WS 连接，防重连泄漏。 | 提案 §3.3、§6.1；裁决 C6 |
| `packages/agent-controller/src/gateway.test.ts` | 修改 | 启动本机真实 `http.createServer` + `WebSocketServer`（`127.0.0.1:0`）：覆盖并发多路 HTTP（含 query、POST JSON、二进制 PNG、多值 `set-cookie`、chunked 编码、20 MiB 超限拒收、端口未监听 ECONNREFUSED 502）、真实 WS 握手（含子协议协商）、文本/二进制双向帧、关闭与 `closeAll()` 清理，并与 `controller-api` 共用事件结构 fixture。 | TDD；`agent-controller/AGENTS.md` |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① `registerPayload` 新增 `gatewayCapabilities: { concurrentHttp: true, wsProxy: true }`（仅标准 `controller-api` 连接，云容器 `/worker` 连接按既有惯例无需端口转发或保持兼容）；② 监听 `port-forward:http:request`、`port-forward:ws:open`、`port-forward:ws:data`、`port-forward:ws:close` 分发至 `gatewayManager`；③ `disconnect` 时调用 `gatewayManager.closeAll()` 清理本地残留连接。 | 提案 §3.3 |
| `packages/agent-controller/src/socketio-client.test.ts` | 修改 | 覆盖 `register` 携带 `gatewayCapabilities`、新事件路由至 `gatewayManager`、`disconnect` 触发 `gatewayManager.closeAll()`。 | TDD |

#### 3.2.4 其它后端服务零改动审计

| 服务 | 状态 | 审计依据 |
|---|---|---|
| `servers/admin-api` | **零改动** | 仅负责管理后台（管理员认证、全局模型/Harness/计费/云规格/租户管理），不接触 `gateways` 集合、`port-forward:*` 频道或会话预览路由。 |
| `servers/cloud-controller` | **零改动** | 云容器内 `agent-gear` 已通过独立标准连接直连 `controller-api`；端口转发完全走 `agent-api ↔ Redis ↔ controller-api ↔ agent-gear`，无需修改云容器 K8s Job 编排或 `/worker` 通道；未升级镜像的存量云容器由 `controller-api` 自动走旧版兼容路径。 |

---

### 3.3 frontend

#### 3.3.1 `apps/agent-web`

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/package.json` | 修改 | 新增依赖 `html-to-image`（仅由 `element-screenshot.ts` 动态 `import()` 懒加载，严禁进入首屏主 bundle）。 | 提案 TD4、§5.2；裁决 C9 |
| `apps/agent-web/vite.config.ts` | 修改 | ① `server.proxy['/api']` 追加 `ws: true`，支持开发态同源 WebSocket / HMR Upgrade 转发至 `agent-api`；② `build.rollupOptions.output.manualChunks` 追加 `if (id.includes('node_modules') && id.includes('html-to-image')) return 'html-to-image';` 独立分包。 | 提案 §5.2；裁决 C9 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | ① 新增 `CREATE_GATEWAY_PREVIEW_TOKEN` mutation（返回 `token previewNonce basePath endpoint expiresAt`）；② `CREATE_GATEWAY` 补齐选择 `endpoint` 字段（与 `GET_GATEWAYS` 一致）。 | 提案 §3.1；裁决 C11 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | 新增 `GatewayPreviewTokenData` 与 `CreateGatewayPreviewTokenMutation` 类型导出（对齐 L1 codegen）。 | 提案 §3.1 |
| `apps/agent-web/src/graphql/generated/schema.ts` & `operations.ts` | 自动生成 | 执行 `pnpm --dir apps/agent-web run graphql:codegen` 生成，禁止手改。 | `frontend-testing-architecture.md` §3 |
| `apps/agent-web/src/stores/preview.ts` | 修改 | ① 新增 `PreviewAppTab { id: 'tab-app'; kind: 'app'; controllerId: string; gatewayName: string | null; path: string }` 并加入 `PreviewTab` 联合类型；② `PreviewAction` 与 `reduceTabs` 新增 `openAppPreview({ controllerId, gatewayName?, path? })`（单例固定 `id: 'tab-app'` 幂等打开并激活；若切换了 `controllerId` 或显式指定新 `gatewayName`/`path` 则更新）与 `updateAppPreview({ gatewayName?, path? })`（工具栏切网关/同步路由不重建页签）。 | 提案 §4.3 #1 |
| `apps/agent-web/src/stores/preview.test.ts` | 修改 | 覆盖 `openAppPreview` 幂等激活、首次默认路径 `/`、`updateAppPreview` 更新网关/路由不改 id、`closeTab('tab-app')` 清理与邻近页签回退。 | TDD |
| `apps/agent-web/src/lib/preview/types.ts` | 修改 | ① 定义 `AppScreenshotStatus = 'attached' | 'disabled' | 'tainted' | 'too-large' | 'unsupported'` 与 `AppElementScreenshot { data: string; mimeType: 'image/png' | 'image/jpeg'; byteLength: number }`；② `ReviewAnchor` 新增 `{ kind: 'app'; selector: string; tagName: string; id?: string; classes: string[]; textSnippet: string; outerHtmlSnippet: string; computedStyles: Record<string, string>; boundingRect: ZagRect | null; routeUrl: string; screenshot?: AppElementScreenshot | null; screenshotStatus?: AppScreenshotStatus }`；③ `AnnotationBatch.target` 扩展 `source: 'code' | 'html' | 'markdown' | 'review' | 'app'` 与可选 `gatewayName?: string`、`routeUrl?: string`。 | 提案 §4.3 #2；裁决 C10 |
| `apps/agent-web/src/lib/preview/html-protocol.ts` | 修改 | ① `ZagPreviewCommandType` 新增 `'zag:setInspectMode'`；`ZagPreviewEventType` 新增 `'zag:element-picked' | 'zag:route-change'`；② `ZagCapabilities` 新增可选 `inspect?: boolean`；`ZagReadyPayload` 新增可选 `routeUrl?: string`；③ 定义 `ZagSetInspectModePayload`、`ZagElementPickedPayload`、`ZagRouteChangePayload` 与严格运行时校验函数 `validateElementPickedPayload`（校验 `selector` ≤2048、`outerHtmlSnippet` ≤4000、`textSnippet` ≤300、白名单 `computedStyles`、`routeUrl` 字符串）与 `validateRouteChangePayload`。保持对现有 `HtmlPreview` 100% 兼容。 | 提案 §3.4 |
| `apps/agent-web/src/lib/preview/html-protocol.test.ts` | 修改 | 覆盖新命令/事件类型判定、payload 校验合法/超长/缺字段/非法类型分支，以及既有 `HtmlPreview` 用例零回归。 | TDD |
| `apps/agent-web/src/lib/preview/annotation-label.ts` | 修改 | `annotationAnchorTitle` 支持 `anchor.kind === 'app'`（优先展示 `tagName` + `#id`/首类名或 `selector`，保留完整 `selector` 作 `title`）。 | 提案 §4.3 |
| `apps/agent-web/src/lib/preview/annotations-to-part.ts` | 修改 | 扩展 `annotationsToPartText` 与 `annotationTitle` 支持 `source === 'app'` 与 `anchor.kind === 'app'`：输出清晰 Markdown 结构，逐条包含修改说明、页面路由（`routeUrl`）、唯一 CSS 选择器、元素标签/文本概要、关键计算样式（分组或精简键值表）与净化后的 `outerHtmlSnippet` 代码块，附总体修改说明。 | PRD F5；提案 §4.3 |
| `apps/agent-web/src/lib/preview/annotations-to-part.test.ts` | 修改 | 覆盖单条/多条 `app` 元素批注序列化、含/无总体说明、含/无 `gatewayName`、`computedStyles` 输出格式及既有 `code`/`html`/`markdown` 零回归。 | TDD |
| `apps/agent-web/src/lib/preview/preview-events.ts` | 修改 | 追加客户端轻量调试事件常量：`appMessageDropped`、`appNotReady`、`appScreenshotDegraded`、`appTokenRefreshed`（严格白名单字段，绝不记录 token、previewNonce、截图 base64 或页面正文）。 | 提案 §6.2、§6.3 |
| `apps/agent-web/src/lib/preview/element-screenshot.ts` | 新增 | 父窗口按需懒加载局部元素截图服务（`captureElementScreenshot(doc, selector, options?)`）：① 动态 `import('html-to-image')`（支持测试注入 renderer seam）；② 定位 `doc.querySelector(selector)`；③ 先 `toPng`（`pixelRatio: 1`），计算解码字节长 ≤ `1 MiB` 直接返回；④ 超限时自动切换 `toJpeg`（质量 0.8 → 0.65，必要时降 `pixelRatio: 0.75`）；⑤ 仍超 `1 MiB` 返回 `{ screenshot: null, status: 'too-large' }`；⑥ 捕获 `SecurityError` / tainted canvas / 跨域资源加载异常返回 `{ screenshot: null, status: 'tainted' }`，绝不抛错阻断拾取。 | PRD F4；提案 TD4、§6.1；裁决 C2、C9 |
| `apps/agent-web/src/lib/preview/element-screenshot.test.ts` | 新增 | 覆盖 PNG 成功（≤1MB）、PNG 超 1MB 自动转 JPEG 成功、多轮降级仍超 1MB 返回 `too-large`、跨域 `SecurityError` 返回 `tainted`、元素不存在安全返回、不抛出未捕获异常。 | TDD |
| `apps/agent-web/src/components/GatewayDialog.tsx` | 修改 | 新增可选 `onCreated?: (gateway: GatewayData) => void` 回调（`onCompleted` 透传新建网关数据）与可选 `refetchControllerId` 刷新 `GET_GATEWAYS`，供 `AppPreview` 就地新建端口映射后自动选中。 | PRD F2；裁决 C11 |
| `apps/agent-web/src/components/session/preview/AppPreview.tsx` | 新增 | 核心「应用预览」页签组件（严格遵循 `ui-ux-standards.md`：全简体中文、最小字号 `12px`、零硬编码色值、零原生 Emoji、`tabular-nums`、`min-w-0` 防溢出）：<br/>① **工具栏**：活跃网关下拉（含名称+端口；底部「新建端口映射」复用 `GatewayDialog`，只读/离线时禁用并提示原因；「管理端口映射」跳转控制器网关设置页）、路由地址输入框（实时同步 `zag:route-change`，回车导航）、刷新按钮（基于 `{basePath}{route}` 重拼有效预览 URL，不调用裸 `location.reload()`）、三档视口切换（桌面自适应 / 平板 `768px` / 手机 `390px` 居中画布 + 顶部尺寸标尺 + 窄容器局部横向滚动防撑破）、「拾取元素」开关（零重载发 `zag:setInspectMode`）、「新窗口打开」（消费服务端 `endpoint` + 当前相对路由，不带 `__zag_*`）；<br/>② **状态与凭证**：选中活跃网关时调 `createGatewayPreviewToken` 签发令牌（到期前自动静默续签；403/重连自动重签）；提供无活跃网关空态引导、控制器离线/代理不可达错误态（含重试）、桥接未就绪提示条（非 HTML 或页面跳转脱离时支持「重新连接预览」）；<br/>③ **拾取与批注**：同源 `postMessage` 严格校验 `event.origin === window.location.origin`、`event.source === iframe.contentWindow`、`v === 1`、`token === previewNonce`；支持单选/多选；点击「添加修改说明（已选 N）」打开复用的 `AnnotationPopup`，确认保存时按裁决 C2 若开启「附带元素截图」且 `!imageBlocked` 则对最终选区逐个执行 `captureElementScreenshot` 并写入批注条目；底部渲染 `AnnotationList`（支持定位闪烁/位置已变化、编辑、删除、截图/跨域降级徽标及单条取消附图）、可选「总体修改说明」输入框与「插入对话框（共 M 条）」主按钮（会话只读/列表为空时禁用）；切换网关存在未插入批注时弹出 `ConfirmDialog` 确认。 | PRD F1–F6；提案 §2.3、§3.4、§4.3、§5.1；裁决 C2、C10、C11 |
| `apps/agent-web/src/components/session/preview/PreviewTabBar.tsx` | 修改 | `tabLabel` 新增 `tab.kind === 'app'` 返回 `tab.gatewayName ? \`应用预览 · ${tab.gatewayName}\` : '应用预览'`，配 `lucide-react` `AppWindow`（或 `Globe`）图标。 | PRD F1 |
| `apps/agent-web/src/components/session/preview/PreviewPane.tsx` | 修改 | ① 新增 `appPreview` 相关 props（`controllerId`、`controllerOnline`、`activeGateways`、`onGatewaysChanged`、`imageBlocked`、`insertDisabled`、`insertDisabledReason` 等）；② 参照 `terminal` 页签模式，对 `tab.kind === 'app'` 采用**常驻挂载 + 非激活时 `hidden`**（切去代码/Git/终端页签再切回不重载 iframe、不丢选区与批注列表），动态懒加载 `AppPreviewLazy`。 | PRD F1；提案 TD6 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | 新增 props `activeGatewayCount?: number`、`onOpenAppPreview?: () => void`：① 桌面端工具栏（与「终端」「Git 变更」「评审记录」并列）新增「应用预览」按钮（`AppWindow` 图标），`activeGatewayCount > 0` 时展示最小 `12px` 主色角标（`tabular-nums`），为 0 时不展示 `0` 角标；② 窄屏溢出菜单同步收纳「应用预览」菜单项。 | PRD F1、§5.1 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① 优先复用 `useHomeOverview()` 中当前会话所属控制器的 `gateways` 列表（零额外高频轮询），配合 `GET_GATEWAYS` 在新建/切换网关后按需刷新，计算 `activeGateways` 与 `activeGatewayCount`；② 新增 `handleOpenAppPreview`：调用 `getPreviewStore(id).openAppPreview({ controllerId, gatewayName: activeGateways[0]?.name ?? null, path: '/' })`，若当前处于 `'chat'` 单栏则自动按 `wideEnoughForHorizontal` 展开临时分屏；③ 升级 `handleAnnotation(batch)`：对 `source === 'app'` 追加结构化 `text` `ComposerPart` 后，当 `!imageBlocked` 按 `checkPartSizes`（`10MB` 总上限）依次追加有效局部截图 `image` `ComposerPart`，超限给出温和提示并完整保留文本上下文；④ 向 `SessionHeader` 与 `PreviewPane` 透传上述回调与能力门控状态（含 `capabilities.isBlocked('prompt.image')`）。 | PRD F1、F4、F5；裁决 C10 |
| `apps/agent-web/src/components/session/preview/__tests__/AppPreview.test.tsx` | 新增 | L2 `unit` 测试：网关切换、未插入批注切换确认、路由导航、刷新重拼预览 URL、桥接消息 strict origin/source/token 校验、零重载 `zag:setInspectMode`、单选/多选批注与确认时截图采集/跨域 `tainted` 降级/单条取消附图、`imageBlocked` 置灰、只读会话禁用新建与插入。 | TDD；L2 unit |
| `apps/agent-web/src/components/session/preview/__tests__/AppPreview.browser.test.tsx` | 新增 | L2 `browser` 测试（真实 Chromium + Tailwind v4）：① 桌面 / 平板（`768px`）/ 手机（`390px`）视口切换布局尺寸与 `expectNoHorizontalOverflow`（含窄分屏下 768px/390px 画布不撑破整页）；② 真实同源 iframe 内 `zag-inspector` 悬停高亮、点击拾取、Shadow DOM 隔离与 DOM 净化、批注弹窗快捷键/IME 与列表滚动；③ 空态、控制器离线错误态、桥接未就绪态渲染与暗/亮主题合规；④ 移动端 `<768px` `PreviewPane` 引导态无横向溢出。 | `frontend-testing-architecture.md` §4 |
| `apps/agent-web/src/components/session/SessionHeader.app-preview.browser.test.tsx` | 新增 | L2 `browser` 测试：验证桌面端「应用预览」按钮、活跃网关数量角标（`>0` 展示 / `=0` 隐藏）、窄屏收纳进溢出菜单及无横向溢出。 | L2 browser |

#### 3.3.2 `apps/admin-web` 零改动审计

| 应用 | 状态 | 审计依据 |
|---|---|---|
| `apps/admin-web` | **零改动** | 管理后台前端不消费 `contracts/gateway.graphql`（仅消费 `contracts/admin-*.graphql`），无会话工作台或应用预览界面，且与 `agent-web` 严格独立演进禁止跨项目 import。 |

---

### 3.4 infra

| 项目 / 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/vite.config.ts` | 修改 | `/api` 开发代理追加 `ws: true`；`manualChunks` 独立拆分 `html-to-image` chunk。 | 提案 §5.2 |
| `aspire/AgentGear.AppHost/AppHost.cs` | **零改动**（可选参数留口） | `agent-api` 已注入 `JWT_SECRET`、`MONGODB_URI`、`REDIS_URI`、`PUBLIC_BASE_URL`；新增环境变量均有安全默认值（`GATEWAY_PREVIEW_SECRET` 默认由 `JWT_SECRET` 域分离派生）。如需在测试/生产覆盖超时或上限，直接通过常规环境注入即可，无需修改 AppHost 代码。 | §7.4 |
| 生产反向代理 / Ingress / Caddy 配置检查项（非仓库静态改动，纳入上线单） | 核验 | 确认生产反向代理对 `/api/gateway/*` 启用 HTTP/1.1 `Upgrade` + `Connection: upgrade` 透传、保留 `Cookie`/`Authorization`/`X-Workspace-Id` 请求头、不强行缓存 `Cache-Control: private, no-store` 响应，且 `agent-web` 与 `/api/gateway/*` 保持同源（同一 Origin）。 | 提案 §5.2 |
| 依赖安装与 lockfile 同步 | 修改 | 分别在 `servers/agent-api`、`packages/agent-controller`、`tests/api` 添加 `ws` + `@types/ws`，在 `apps/agent-web` 添加 `html-to-image`，并同步更新对应 `pnpm-lock.yaml`。 | 裁决 C6、C9 |

---

### 3.5 qa

| 文件 / 套件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `docs/engineering/plan/20261225-feat-app-preview-element-picker-api-spec.md` | 新增（本次交付） | 独立后端 API 集成测试 Spec，定义 `API-APV1~18` 用例清单、环境要求、夹具、断言与失败判定。 | 工作流节点要求 |
| `tests/api/package.json` | 修改 | 新增 `ws` 与 `@types/ws`（用于真实 WS Upgrade 集成测试与本地 mock WS/HMR server）。 | API Spec §2.2 |
| `tests/api/src/agent-api/gateway-app-preview-support.ts` | 新增（实现期） | 复用 `tests/api/src/support/{front-users,control-plane}.ts`，提供新/旧版 fake controller（可切换 `gatewayCapabilities`）、本地 mock HTTP/HTML/WS Dev Server（动态端口 `127.0.0.1:0`）、WS Upgrade 客户端封装与团队工作区夹具辅助。 | API Spec §2.3 |
| `tests/api/src/agent-api/gateway-app-preview.test.ts` | 新增（实现期） | 落地 `API-APV1~18` 全部后端 API 集成用例（详见独立 Spec）。 | API Spec §4 |
| `tests/api/src/agent-api/gateway.test.ts` | 回归验证（必要时最小对齐） | 保持既有 Gateway CRUD + 旧版隧道端到端用例全绿（验证旧版 `register` 未带 `gatewayCapabilities` 时仍兼容通过；检查 `limit` 断言不回归）。 | 提案 §3.3 |
| `tests/e2e/src/session-app-preview.spec.ts` | 新增（实现期，1 条黄金路径） | 遵循 `frontend-testing-architecture.md` L4 红线（单需求 ≤ 1~2 条黄金路径，归入 `isolated` 并行，不扩大 `@smoke`）：创建独立前台用户 + fake controller（带本地真实 HTTP HTML Dev Server）+ 活跃 Gateway + Session → 会话顶栏点击「应用预览」（验证角标与自动展开分屏）→ iframe 同源加载页面并开启「拾取元素」点击目标按钮 → 输入修改说明并点击「插入对话框」→ 断言 `InputBox` 出现结构化文本片段（含路由/Selector/样式/DOM 片段）且独立新标签页直接打开同一 Gateway URL 时页面无 `zag-inspector` 注入脚本。 | `frontend-testing-architecture.md` §6 |

---

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构切入点

严格遵循 `docs/engineering/common-rules.md` 与 `tdd` skill，每个深模块先写失败测试（RED）再写最小实现（GREEN），绿灯后重构：

| 模块 | 优先深模块接口（小接口、深实现） | 首轮 RED 示踪子弹测试 |
|---|---|---|
| 契约双写 | `contracts/gateway.graphql` ↔ `schemas/gateway.ts` | `schemas/gateway.test.ts` 校验 `GatewayPreviewToken` 与 `createGatewayPreviewToken` 逐字段对齐 |
| 预览令牌 | `signGatewayPreviewToken` / `verifyGatewayPreviewToken` | 普通用户登录 JWT 传入验签必须失败；跨用户/跨工作区/跨网关名必须失败 |
| 代理授权 | `authorizeControllerGatewayAccess` | 跨工作区用户访问不存在与存在的网关名均在查 `Gateway` 前直接返回 `403`；`X-Workspace-Id` 与预览令牌并存时任一错误即 `403` |
| HTML 注入 | `injectInspectorScript` / `rewritePreviewHeaders` | 普通请求完全不调用注入器；预览 `text/html` 在 `</body>` 前插入转义后的外部 `<script>` 并移除 `X-Frame-Options`、放宽 `CSP frame-ancestors 'self'`、设 `Cache-Control: private, no-store` 与 `Referrer-Policy: same-origin` |
| 跨服务中继 | `GatewayRelayService` + `GatewayManager` | 用同一份共享事件 fixture 验证：① 非持有副本静默忽略；② 新版 5 路并发 HTTP 乱序返回不串包；③ 旧版缺隧道自动补建 + FIFO 串行；④ 旧版 WS 即时回 `501`、新版双向帧透传 |
| 桥接脚本 | `ZAG_INSPECTOR_SCRIPT` | 初始化立即 `replaceState` 清洗 `__zag_*` 参数；错误 `origin`/`previewNonce` 丢弃；`zag:setInspectMode` 零重载开启并上报净化后的 `zag:element-picked` |
| 局部截图 | `captureElementScreenshot` | PNG > 1MB 自动转 JPEG 压缩至 ≤ 1MB；`SecurityError` tainted 自动返回 `{ screenshot: null, status: 'tainted' }` 不抛错 |
| 应用预览 UI | `AppPreview` + `reduceTabs` + `annotationsToPartText` | L2 unit 锁定协议校验/状态机/序列化；L2 browser 在真实 Chromium 断言三档视口与窄分屏 `expectNoHorizontalOverflow` |

### 4.2 DDD 限界上下文与领域模型落点

| 限界上下文 | 领域职责落点 | 不变量守卫 |
|---|---|---|
| **70-模型网关（上游提供方）** | 持有 `Gateway` 聚合、`GatewayPreviewToken` 无状态值对象、代理访问控制守卫与跨服务端口转发通道 | ① `Gateway.endpoint` / `basePath` 唯一派生口径在 `services/gateway-endpoint.ts`；② 代理访问权限以目标 `Controller` 的 `tenantId` / `workspaceId`（及存量 `null` 的 `userId`）为唯一事实源；③ 写操作（`createGateway`/`deleteGateway`）经 `assertWorkspaceWritable` 拦截全局只读工作区；④ 普通访问绝对零注入、预览注入严格强绑无状态签名令牌 |
| **50-会话与交互（下游消费方）** | 持有会话分屏 `PreviewAppTab` 运行态、Design Mode Lite 拾取协调、`AppElementAnchor` 批注序列化与 `PromptComposer` 多模态回传 | ① 不新增持久化集合、不修改 `SessionReview` / `AcpMessage`；② 遵循 `Session.promptCapabilities.image` 与 `10MB` 总附件上限；③ 前端绝不自行拼接代理 URL，所有路径来自 `createGatewayPreviewToken` 返回的 `basePath`/`endpoint` |
| **30-控制器（支撑能力方）** | `agent-gear` 连接级 `gatewayCapabilities` 内存声明与本地端口 HTTP/WS 执行 | 仅进程内存态，不写库不改 `Controller` Schema；断连即清理，旧版平滑回退 |

**领域模型同步核对**：本次同步微调 `docs/knowledges/domain/70-模型网关/00-上下文概览.md`（第 135 行）与 `docs/knowledges/domain/70-模型网关/01-聚合与实体.md`（第 128、136 行），其余 6 份领域模型文件已于上游方案提交对齐。实现期若发现任何代码事实偏差，以「代码 > 契约 > 领域模型文档」为原则回写修正。

---

## 5. 测试矩阵

严格遵循 `docs/engineering/frontend-testing-architecture.md` 四层质量防线分流，禁止将纯 UI 或后端分支塞入全栈 E2E：

| 层级 | 范围与核心验证点 | 落点位置 | 执行命令 |
|---|---|---|---|
| **L1 静态契约** | `contracts/gateway.graphql` ↔ `servers/agent-api/src/graphql/schemas/gateway.ts` 双写一致；前端 `CREATE_GATEWAY_PREVIEW_TOKEN` / `CREATE_GATEWAY` 类型与 schema 100% 对齐；全仓 `tsc` strict 零错误 | `servers/agent-api/src/graphql/schemas/gateway.test.ts`<br/>`apps/agent-web/src/graphql/generated/` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build`<br/>`pnpm --dir servers/agent-api run build`<br/>`pnpm --dir servers/controller-api run build`<br/>`pnpm --dir packages/agent-controller run build` |
| **L2 后端与 CLI 单测** | 预览令牌签发/验签与密钥隔离；串行正交授权全分支；HTML 注入/压缩解包/CSP 改写/XSS 转义；`zag-inspector.js` 体积 ≤25KB 与 DOM 交互；HTTP 代理/WS 代理全状态码；`compression` 豁免 `/api/gateway/`；`gateway-prompts` 防漂移；`controller-api` 能力路由/多副本静默忽略/旧版补建+FIFO/单向 WS；`agent-controller` 并发 HTTP/真实 WS/20 MiB 保护；`no-console` 观测守卫 | `servers/agent-api/src/**/{gateway*,compression}.test.ts`<br/>`servers/agent-api/src/assets/zag-inspector.test.ts`<br/>`servers/controller-api/src/services/{gateway-*,socketio}.test.ts`<br/>`packages/agent-controller/src/{gateway,socketio-client}.test.ts` | `pnpm --dir servers/agent-api test`<br/>`pnpm --dir servers/controller-api test`<br/>`pnpm --dir packages/agent-controller test` |
| **L2 前端 `unit`（jsdom）** | `PreviewAppTab` 状态机；`html-protocol` 新事件/命令严格校验；`annotations-to-part` `source='app'` Markdown 序列化；`element-screenshot` PNG→JPEG 压缩与 `tainted`/`too-large` 降级；`AppPreview` 交互逻辑与安全校验；`ui-ux-standards` 静态守卫（≥12px/无硬编码色/无 Emoji） | `apps/agent-web/src/stores/preview.test.ts`<br/>`apps/agent-web/src/lib/preview/*.test.ts`<br/>`apps/agent-web/src/components/session/preview/__tests__/AppPreview.test.tsx`<br/>`apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | `pnpm --dir apps/agent-web run test:unit` |
| **L2 前端 `browser`（真实 Chromium）** | `AppPreview` 桌面/平板(`768px`)/手机(`390px`) 视口仿真与窄分屏 `expectNoHorizontalOverflow`；同源 iframe 真实 `zag-inspector` 悬停/拾取/Shadow DOM 隔离/确认批注/定位闪烁；空态/离线错误态/桥接未就绪态；`SessionHeader` 入口与活跃网关角标及窄屏溢出菜单；移动端 `<768px` 引导态 | `apps/agent-web/src/components/session/preview/__tests__/AppPreview.browser.test.tsx`<br/>`apps/agent-web/src/components/session/SessionHeader.app-preview.browser.test.tsx` | `pnpm --dir apps/agent-web run test:browser` |
| **L3 API 集成测试** | `API-APV1~18` 完整跨服务真实验证（`agent-api` + `controller-api` + MongoDB + Redis + 新/旧 fake controller + 本地 HTTP/WS Dev Server），覆盖鉴权/租户/工作区、正交校验、零侵入、HTML 注入、302 归一、query/JSON POST、并发 HTTP、旧版补建+FIFO、WS/HMR 与 501 降级、GraphQL 权限与 MCP 指引；叠加既有 `gateway.test.ts` 回归 | `tests/api/src/agent-api/gateway-app-preview.test.ts`<br/>`tests/api/src/agent-api/gateway.test.ts` | `pnpm --dir tests/api test -- run src/agent-api/gateway-app-preview.test.ts src/agent-api/gateway.test.ts`（详见独立 API Spec） |
| **L4 精简全栈 E2E** | 1 条核心跨服务黄金路径（`isolated` 并行，不加入 `@smoke`）：会话顶栏开「应用预览」→ 同源加载本地服务 → 零重载拾取元素并附修改说明 → 一键插入 `InputBox` 验证结构化文本 → 独立新标签页访问同一 Gateway 验证零注入；叠加 `session-preview.spec.ts` / `gateway.spec.ts` 回归 | `tests/e2e/src/session-app-preview.spec.ts`（+ 回归 `session-preview.spec.ts`、`gateway.spec.ts`） | `pnpm --dir tests/e2e run typecheck && npx --prefix tests/e2e playwright test --list && pnpm --dir tests/e2e run test:isolated -- src/session-app-preview.spec.ts src/session-preview.spec.ts src/gateway.spec.ts` |

> **执行纪律**：`tests/api` 与 `tests/e2e` 共用同一套 Aspire 服务与数据库，验收阶段必须**串行执行**，严禁并发运行（`docs/engineering/common-rules.md` Test Pitfalls）。

---

## 6. 数据模型与迁移执行顺序

### 6.1 持久化数据模型核查

- **零新集合、零 Schema 改动、零迁移脚本**（对齐提案 §4.1）：
  - `gateways`（`Gateway`）：不新增字段、不改索引；既有索引 `{ controllerId: 1, name: 1 }`（unique）、`{ userId: 1 }`、`{ controllerId: 1, status: 1 }`、`{ resourceScopeId: 1 }` 完全满足控制器级计数 `countDocuments({ controllerId })`、按 `{ controllerId, tenantId }` 列举与 `{ controllerId, name, status: 'active' }` 代理查询。
  - `controllers`（`Controller`）：复用既有 `tenantId`、`workspaceId`、`userId`、`status` 字段作为代理多租户/工作区授权裁决事实源。
  - `sessions` / `acpmessages` / `sessionreviews`：零变更；回传的结构化文本与可选局部截图复用既有消息多模态 `parts` 持久化链路。

### 6.2 无状态令牌与内存态生命周期

| 载体 | 存储形态 | 生命周期 / 清理触发 |
|---|---|---|
| `GatewayPreviewToken`（`__zag_pt`） | 无状态 HMAC-SHA256 JWT（独立派生密钥，`typ: 'gateway-preview'`） | 默认 TTL `7200s`（2h）；不写 Mongo/Redis，多副本天然无状态验签；前端到期前无感续签 |
| `controllerSockets` / `gatewayCapabilities` | `controller-api` 进程内存 Map | `register` 写入，`disconnect` / `unregister` / `SESSION_REPLACED` 按 `socket.id` 比对清理 |
| 活跃 WS 代理流映射 | `agent-api`、`controller-api`、`agent-gear` 进程内存 Map（按 `streamId`） | 正常关闭、10min 空闲超时、控制面 `tunnel:close` 或控制器断连时三端对称清理 |
| `PreviewAppTab` 与元素批注列表 | `agent-web` 会话级内存 store（`usePreviewStore` + 组件状态） | 页签切换保活，关闭 `tab-app` 或离开 `SessionView` 时随 `destroyPreviewStore` 自动销毁 |

### 6.3 迁移执行顺序说明

本需求无需新增 `servers/agent-api/src/migrations/052-*.ts` 迁移文件，部署前无需执行数据回填或停机迁移窗口。上线前仅需常规确认既有 `gateways` 与 `controllers` 集合索引完好（`{ controllerId: 1, name: 1 }` unique 与 `{ controllerId: 1, status: 1 }`）。

---

## 7. 上线单

### 7.1 发布步骤（滚动发布顺序，零停机兼容）

由于跨服务协议保持向后兼容，按「**服务端中继 → 业务网关 → 前端工作台 → 控制器 CLI**」顺序发布，任意中间窗口均无破坏性回归：

1. **前置检查**：
   - 核对生产反向代理 / Ingress 对 `/api/gateway/*` 已启用 HTTP/1.1 WebSocket Upgrade 透传（`Upgrade` / `Connection`）、透传 `Cookie` / `Authorization` / `X-Workspace-Id`，且不覆盖 `Cache-Control: private, no-store`。
   - 确认可选环境变量已按需配置（见 §7.4；缺省均使用安全默认值）。
2. **Step 1 · 发布 `controller-api`**：
   - 向下兼容存量旧版 `agent-gear`（自动识别 `gatewayCapabilities` 缺省为 `false`，按需补建旧隧道 + FIFO 串行）；向上就绪新版并发 HTTP 与单向 WS 频道 `port-forward:ws:c2s` / `s2c`。
   - 验证 `/health` 200 与存量在线控制器重连正常。
3. **Step 2 · 发布 `agent-api`**：
   - 启用强化后的 `/api/gateway/*` 多租户/工作区授权、`/api/gateway-assets/zag-inspector.js`、`createGatewayPreviewToken`、按需 HTML 注入与 WS Upgrade 代理。
   - 验证 `/health` 200、未登录访问 `/api/gateway-assets/zag-inspector.js` 返回 `401`、已有普通网关访问仍正常无注入。
4. **Step 3 · 发布 `agent-web`**：
   - 发布会话顶栏「应用预览」入口与 `AppPreview` 分屏页签；前端静态 chunk 确认 `html-to-image` 已独立分包未进入首屏。
   - 冒烟验证：登录前台 → 打开会话 → 点击「应用预览」→ 加载活跃网关 → 拾取元素并插入对话框 → 点击「新窗口打开」确认零注入。
5. **Step 4 · 发布 `packages/agent-controller`（`agent-gear` 新版）与更新云容器镜像（按常规节奏）**：
   - 本地与云容器控制器升级至支持 `gatewayCapabilities: { concurrentHttp: true, wsProxy: true }` 的新版本后，自动切入并发 HTTP 快路径与 WS/HMR 实时透传；未升级控制器继续经旧版路径稳定提供 HTTP 预览与元素拾取。

### 7.2 回滚方案

| 触发场景 | 回滚动作 | 影响评估 |
|---|---|---|
| **前端 UI 或截图异常** | 仅回滚 `agent-web` 至上一稳定版本 | 后端代理多租户/工作区安全加固与 WS 透传保持兼容生效，对旧版前端零影响 |
| **`agent-api` 代理或注入异常** | 回滚 `agent-api` 与 `agent-web` 至上一稳定版本 | 零数据库变更，无需回滚 DB；注意回滚 `agent-api` 会回退代理租户/工作区拦截，仅作紧急止损 |
| **`controller-api` 并发/WS 中继异常** | 回滚 `controller-api` 至上一稳定版本 | `agent-gear` 保留旧版 `port-forward:create|data|close` 处理器，可平滑回退至旧版隧道模式（WS 走超时降级，不影响其余会话功能） |
| **个别主机 `agent-gear` 异常** | 回滚单机 `agent-gear` 版本 | `controller-api` 自动按 `gatewayCapabilities=false` 回退旧版 HTTP 兼容与 WS 501 降级 |

### 7.3 监控告警

严格遵守 `contracts/observability.md`，以 pino JSON 结构化日志与 OTel span 为观测源（严禁打印 token/Cookie/截图/正文）：

| 观测信号 | 来源组件 | 日志/事件判据 | 建议告警阈值与排障方向 |
|---|---|---|---|
| 网关越权 / 非法预览令牌激增 | `agent-api` (`component: 'gateway-proxy'`) | `level=warn`, `reason in ['tenant_mismatch','workspace_denied','invalid_preview_token']` | 5 分钟内单用户或总量突增（如 `> 20` 次）：排查跨工作区切换竞态、前端令牌未及时续签或恶意探测 |
| 网关代理 502 / 超时率升高 | `agent-api` (`gateway-proxy`) / `controller-api` (`gateway-relay`) | HTTP `statusCode=502` 或 `Proxy timeout` | 5 分钟失败率 `> 5%`（样本 ≥ 20）：核查目标 Dev Server 存活、Redis Pub/Sub 延迟或 `agent-gear` 20 MiB 截断 |
| WS Upgrade 失败 / 并发触顶 | `agent-api` (`gateway-ws-proxy`) / `controller-api` (`gateway-relay`) | `level=warn`, `closeReason` 含 `handshake_timeout` / `concurrency_limit`（排除正常旧版 `501 WS_PROXY_UNSUPPORTED`） | 单控制器连续触顶 `16` 并发或握手超时激增：核查页面死循环重连 WS 或反向代理未透传 `Upgrade` 头 |
| 预览 HTML 注入跳过 | `agent-api` (`gateway-preview`) | `level=debug`, `injected=false`, `skipReason`（`too_large` / `decompress_failed`） | 排障按需调 `LOG_LEVEL=debug` 定位大 HTML（>10 MiB）或异常压缩编码 |
| 客户端桥接异常与截图降级 | `agent-web` (`lib/preview/preview-events.ts`) | `preview.app.not-ready` / `preview.app.screenshot-degraded` | 仅客户端轻量结构化调试事件，不含敏感载荷 |

### 7.4 环境变量清单

| 变量名 | 所属服务 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| `GATEWAY_PREVIEW_SECRET` | `agent-api` | 缺省从 `JWT_SECRET` 经 SHA-256 域分离派生 | 否 | 预览令牌独立 HMAC-SHA256 签名密钥（多副本部署须一致；缺省随 `JWT_SECRET` 一致） |
| `GATEWAY_PREVIEW_TOKEN_TTL_SECONDS` | `agent-api` | `7200` | 否 | 预览令牌 TTL（秒，严格正整数，非法 fail-fast） |
| `GATEWAY_WS_HANDSHAKE_TIMEOUT_MS` | `agent-api` | `5000` | 否 | WS/HMR 握手超时（ms，严格正整数） |
| `GATEWAY_WS_IDLE_TIMEOUT_MS` | `agent-api` | `600000` | 否 | WS/HMR 空闲自动回收时间（ms，默认 10 分钟，严格正整数） |
| `GATEWAY_WS_MAX_PER_CONTROLLER` | `agent-api` / `controller-api` | `16` | 否 | 单控制器最大并发 WS 代理连接数（严格正整数） |
| `GATEWAY_MAX_RESPONSE_BYTES` | `agent-api` / `controller-api` / `agent-controller` | `20971520`（20 MiB） | 否 | 单次 HTTP 代理响应体上限（字节，超限返回 502） |
| `GATEWAY_MAX_PER_CONTROLLER`（既有） | `agent-api` | `5` | 否 | 每控制器最大活跃网关数（本期统一按控制器级计数） |
| `PUBLIC_BASE_URL`（既有） | `agent-api` | `http://localhost:10001` | 生产推荐 | `Gateway.endpoint` 唯一派生源 |

---

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对清单

| # | 核查对象 | 代码现状（已逐行核验） | 对本实现的影响 |
|---|---|---|---|
| F1 | `servers/agent-api/src/index.ts` L136 / L223 / L446 | `gatewayProxyRouter` 挂在 `express.json({ limit: '20mb' })` 之后；`app.listen()` 返回值未保存，无 `server.on('upgrade')` | 必须前置 `gatewayProxyRouter` 到 `express.json()` 之前；捕获 `http.Server` 挂载 `handleGatewayWsUpgrade` |
| F2 | `servers/agent-api/src/middleware/compression.ts` L24 | `req.path.includes('/stream')` 会命中任意包含 `/stream` 的被代理应用路径并劫持 `res.write`/`res.end` | 必须在 `compressionMiddleware` 显式豁免 `req.path.startsWith('/api/gateway/')` |
| F3 | `servers/agent-api/src/routes/gateway-proxy.ts` L27-49 | `authenticateExpressUser` 仅 `select('username')` 缺 `tenantId`；且 `upgrade` 事件绕过 `cookieParser` 无 `req.cookies` | 补齐 `select('username tenantId')` 与个人租户回退；WS Upgrade 复用独立 `parseCookieHeader` |
| F4 | `servers/agent-api/src/services/gateway.ts` L12-127 | `findAllByController` 按 `{ controllerId, userId }` 过滤且返回 `limit: 0`；`create`/`delete` 未调 `assertWorkspaceWritable`；`countDocuments({ controllerId, userId })` 为个人口径 | 统一收敛为提案 §3.1 工作区口径与控制器级计数，且 `limit` 正确返回 `config.gatewayMaxPerController` |
| F5 | `servers/controller-api/src/services/gateway-relay.ts` L71-146 | `tunnel:close` 错读 `command.tunnelId`（实际发 `{ controllerId, port }`）；缺隧道立即发 `502` 破坏多副本；`subscribeResponses()` 空订阅冗余 | 修复 `tunnel:close` 双形态匹配；非持有副本静默忽略；按 `gatewayCapabilities` 分流新旧路径；移除空订阅 |
| F6 | `servers/controller-api/src/services/socketio.ts` L300-302 / L1189 | 已有 `ptyRelayService.registerControllerSocket` 与 `resourceScopeRelayService.registerControllerSocket/unregisterControllerSocket` 标准模式 | `gatewayRelayService` 沿用完全一致的注册/反注册生命周期挂点 |
| F7 | `servers/agent-api/package.json` & `packages/agent-controller/package.json` & `tests/api/package.json` | 均未安装 `ws`（Node 内置全局 `WebSocket` 不支持自定义 `Cookie`/`Authorization` 头，且无服务端 `WebSocketServer`） | 统一引入成熟轻量的 `ws` + `@types/ws` |
| F8 | `apps/agent-web/vite.config.ts` L24-27 & `package.json` | `/api` 代理缺少 `ws: true`；尚未安装 `html-to-image` | `/api` 代理补 `ws: true`；安装 `html-to-image` 并经动态 `import()` + `manualChunks` 独立分包 |
| F9 | `apps/agent-web/src/graphql/home.ts` L72 & `resolvers/home.ts` L162 | `HOME_OVERVIEW` 已内含 `controllers[].gateways`（15s 唯一聚合轮询） | `SessionView` 直接复用 `HOME_OVERVIEW` 获取活跃网关数与列表，零新增高频轮询；仅在新建/切换网关时按需 refetch |
| F10 | `apps/agent-web/src/components/session/SessionView.tsx` L401 & `GatewayDialog.tsx` | `handleAnnotation` 当前只追加 1 个 `text` part；`GatewayDialog` 缺 `onCreated` 回调且 `CREATE_GATEWAY` 未选 `endpoint` | 扩展 `handleAnnotation` 支持 `source='app'` 的 `text + image` 混合片段（带 10MB 总上限与 `prompt.image` 门控）；扩展 `GatewayDialog` 复用 |

### 8.2 计划期裁决（含上游审核 4 项待确认事项收口）

| 编号 | 裁决主题 | 最终裁决口径 | 对应来源 |
|---|---|---|---|
| **C1** | 旧版 `agent-gear` WS 状态码统一 | 严格以提案 §3.3 #3 / §3.5 / §5.2 与领域模型为准：旧版 `agent-gear`（`wsProxy=false`）由持有连接的 `controller-api` 副本即时回 `HTTP/1.1 501 Not Implemented`（`WS_PROXY_UNSUPPORTED`）；控制器离线、本地拒连或 5s 握手超时回 `HTTP/1.1 502 Bad Gateway`。`contracts/gateway-proxy.openapi.yaml` 按此精确定义。 | 审核待确认 #1 |
| **C2** | PRD F4 局部截图采集触发时机 | 固化为「**在点击『添加修改说明』确认保存批注时，针对最终选区元素执行一次局部截图采集**」（非每次点选触发）。减少多选/误点反复光栅化开销，同时确保跨域 `tainted` / 超限降级即时可见且不阻断保存。 | 审核待确认 #2 |
| **C3** | 平台 MCP `agent-gateway-tools` 上限计数口径 | `gatewayService.create` 统一按控制器级 `countDocuments({ controllerId })` 校验上限（对 GraphQL 与平台 MCP `gateway_create_endpoint` 一并生效，防止团队共享控制器绕过单控制器上限）；无 `WorkspaceContext` 时仅 `gateway_list` / `gateway_delete_endpoint` 保留 `{ controllerId, userId }` 个人过滤。已同步刷新 `70-模型网关/00-上下文概览.md` 与 `01-聚合与实体.md`。 | 审核待确认 #3 |
| **C4** | 领域模型 `70-模型网关/01-聚合与实体.md` 暴露指引摘要同步 | 已随本提交一并刷新第 136 行摘要，补充租户/工作区访问控制、WS/HMR 透传与旧版 `server.hmr: false` 回退口径。 | 审核待确认 #4 |
| **C5** | `compressionMiddleware` 豁免代理路径 | `servers/agent-api/src/middleware/compression.ts` 显式跳过 `req.path.startsWith('/api/gateway/')`，根治被代理应用路径含 `/stream` 时的响应损坏风险。 | 代码核查 F2 |
| **C6** | WebSocket 代理依赖选型 | `servers/agent-api`、`packages/agent-controller`、`tests/api` 统一引入 `ws` + `@types/ws`，避免手写 RFC 6455 帧解析边角缺陷，支持自定义头/子协议/二进制帧完整保真。 | 代码核查 F7 |
| **C7** | 历史 `tunnel:close` 缺陷一并修复 | `controller-api` `handleTunnelClose` 同时支持 `tunnelId` 与 `{ controllerId, port }` 清理旧隧道与活跃 WS 流，并移除冗余的 `subscribeResponses()`。 | 代码核查 F5 |
| **C8** | `authenticateExpressUser` 与 WS Upgrade Cookie 鉴权对齐 | `authenticateExpressUser` 补齐 `tenantId` 字段返回；WS Upgrade 复用独立 `parseCookieHeader` 解析 `req.headers.cookie`（绕过 Express `cookieParser`）。 | 代码核查 F3 |
| **C9** | 局部截图库按需懒加载与独立分包 | `apps/agent-web` 引入 `html-to-image`，仅经 `element-screenshot.ts` 动态 `import()` 懒加载并在 `vite.config.ts` `manualChunks` 单列 chunk，绝不进入首屏。 | 代码核查 F8 |
| **C10** | `SessionView` 混合片段回传与 10MB 限额降级 | `handleAnnotation` 对 `source='app'` 先无条件注入结构化文本 `ComposerPart`，再按 `prompt.image` 能力与 `checkPartSizes`（10MB 合计上限）逐张追加局部截图，超限温和提示且保留文本。 | 代码核查 F10 |
| **C11** | 复用既有 `GatewayDialog` 就地新建端口映射 | 为 `GatewayDialog` 增加可选 `onCreated` 回调并补齐 `CREATE_GATEWAY` 的 `endpoint` 字段，`AppPreview` 直接复用不重复造弹窗。 | 代码核查 F10 |

---

## 9. 验收 Checklist

### 9.1 契约与静态门禁

- [ ] `contracts/gateway.graphql`、`contracts/gateway-proxy.openapi.yaml`、`contracts/port-forward-websocket.md`、`contracts/agent-controller-websocket.md` 已按计划更新且与运行时 schema/实现逐项对齐。
- [ ] `servers/agent-api/src/graphql/schemas/gateway.test.ts` 双写守卫绿灯；`pnpm --dir apps/agent-web run graphql:check` 与四个子项目 `build`（`tsc` strict）全部零错误。
- [ ] 全仓 `no-console` 观测守卫与 `apps/agent-web/src/__tests__/ui-ux-standards.test.ts` 全部通过；日志与客户端事件无 token/Cookie/`previewNonce`/截图原文泄露。

### 9.2 后端与跨服务能力验证

- [ ] 代理路由 `401`（匿名）、`403`（跨租户/跨工作区早于网关存在性判定；`X-Workspace-Id` 与预览令牌串行正交校验；伪造/他人预览令牌拒绝）、`404`（不存在/非活跃）全通过；`/api/gateway-assets/zag-inspector.js` 仅认登录态（`200`/`401`）。
- [ ] 普通访问零脚本注入、零安全头改写；认证预览 `text/html` 注入外部脚本、定向放宽同源 iframe 头并设 `Referrer-Policy: same-origin` 与 `Cache-Control: private, no-store`，初始化后 `replaceState` 清洗 `__zag_*` 参数。
- [ ] 无尾斜杠 `GET`/`HEAD` 302 归一保留查询参数；`POST/PUT/PATCH` JSON 请求体与子路径 query 完整透传；`/api/gateway/*/stream` 不被 `compressionMiddleware` 破坏。
- [ ] 新版 `agent-gear` 并发 HTTP（多值头/二进制/20 MiB 上限）与 WS/HMR 双向帧透传（单向 Redis 频道防回环、多副本静默忽略）全通过；旧版 `agent-gear` 按需补建隧道 + FIFO 串行兼容 HTTP 且 WS 即时回 `501 WS_PROXY_UNSUPPORTED`。
- [ ] `gateways` / `createGateway` / `deleteGateway` 工作区权限、控制器级上限计数与全局只读工作区 `assertWorkspaceWritable` 拦截生效；平台 MCP `gateway-exposure-guidance` 与防漂移测试已同步。

### 9.3 前端与端到端闭环验证

- [ ] L2 `unit` + `browser` 全绿：会话顶栏「应用预览」入口与角标、自动展开分屏、页签切走保活、网关切换/复用 `GatewayDialog` 新建、路由栏双向同步、刷新、桌面/平板(`768px`)/手机(`390px`) 视口切换且无横向溢出、移动端 `<768px` 引导态。
- [ ] 零重载开关「拾取元素」、Shadow DOM 悬停高亮、单选/多选采集唯一 Selector / 净化 DOM / 4 组计算样式 / 相对路由、确认保存时局部截图 ≤1MB 及跨域 `tainted` / 超限优雅降级、点击一键结构化插入 `InputBox`（文本 + 可选图片片段，受 `prompt.image` 与 10MB 总上限约束）。
- [ ] L3 `tests/api` `API-APV1~18` 与既有 `gateway.test.ts` 串行全绿；L4 `tests/e2e` 新增 1 条黄金路径（`isolated`）与既有 `session-preview.spec.ts` / `gateway.spec.ts` 串行全绿。
- [ ] `apps/agent-web` 生产构建确认 `html-to-image` 独立拆包，未进入首屏主 bundle。

---

## 10. 相关文档

- [[../proposals/20261225-feat-app-preview-element-picker.md]] — 技术提案 v1.0（架构、契约、数据模型与安全边界权威来源）
- [[../../product/draft/20261225-app-preview-element-picker.md]] — 产品需求文档 PRD v1.0
- [[20261225-feat-app-preview-element-picker-api-spec.md]] — 独立后端 API 集成测试 Spec（`API-APV1~18`）
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话与交互领域模型
- [[../../knowledges/domain/70-模型网关/00-上下文概览.md]] — 模型网关与端口网关领域模型
- [[../../knowledges/domain/70-模型网关/01-聚合与实体.md]] — 端口网关聚合、值对象与路由明细
- [[../frontend-testing-architecture.md]] — 前端四层质量防线与测试落点矩阵
- [[../common-rules.md]] — 通用开发规范（TDD、Domain Model Sync、日志可观测性、Test Pitfalls）
- [[../ui-ux-standards.md]] — 平台 UI/UX 设计规范
