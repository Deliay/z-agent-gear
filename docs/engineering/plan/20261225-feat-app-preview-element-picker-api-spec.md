---
description: 会话内实时应用预览与可视化元素拾取（Design Mode Lite，Issue #891）后端 API 集成测试 Spec——范围、Aspire 环境、夹具准备、API-APV1~18 用例清单与断言、失败判定与回归范围；覆盖 GraphQL createGatewayPreviewToken 与 Gateway 工作区读写/只读拦截、HTTP 代理 401/403/404 与串行正交授权（X-Workspace-Id + 预览令牌）、个人存量 workspaceId==null 兜底、普通访问零侵入、预览模式按需 HTML 注入与安全头改写、无尾斜杠 302 归一、query 与 JSON POST body 透传、compression 豁免 /stream、静态脚本 zag-inspector.js 200/401、新版 agent-gear 并发 HTTP（二进制/多值头/20 MiB 保护）、旧版 agent-gear 按需补建隧道与 FIFO 串行排队、WS/HMR 双向帧透传（单向 Redis 频道防回环、旧版 501 WS_PROXY_UNSUPPORTED、5s 超时 502、单控制器并发上限）以及平台 MCP agent-gateway-tools 控制器级上限与暴露指引
type: Permanent
tags: [应用预览, 元素拾取, Gateway, WebSocket, API 测试, Spec]
---

# 会话内实时应用预览与可视化元素拾取 - API 集成测试 Spec（spec-gateway-app-preview-api）

**功能名称**：会话内实时应用预览与可视化元素拾取（Design Mode Lite，Issue #891）
**关联 PRD**：[[../../product/draft/20261225-app-preview-element-picker.md]]
**关联实现计划**：[[20261225-feat-app-preview-element-picker.md]]
**关联技术提案**：[[../proposals/20261225-feat-app-preview-element-picker.md]]
**关联 Issue**：[Deliay/z-agent-gear#891](https://github.com/Deliay/z-agent-gear/issues/891)
**Spec 版本**：v1.0
**创建日期**：2026-12-25
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261225-app-preview-element-picker`
**主 PR**：[Deliay/z-agent-gear#902](https://github.com/Deliay/z-agent-gear/pull/902)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/70-模型网关/00-上下文概览.md`、`70-模型网关/01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md` 与 `contracts/gateway.graphql`、`contracts/gateway-proxy.openapi.yaml`、`contracts/port-forward-websocket.md`。

> 本 Spec 是 [[20261225-feat-app-preview-element-picker.md]] §3.5 / §5 引用的**可独立执行测试交付物**：实现完成后落地于 `tests/api/src/agent-api/gateway-app-preview.test.ts`，夹具与协议 helper 收敛在 `tests/api/src/agent-api/gateway-app-preview-support.ts`。
> 契约口径以 `contracts/gateway.graphql`、`contracts/gateway-proxy.openapi.yaml`、`contracts/port-forward-websocket.md`、技术提案 §3–§6 及实现方案 §8.2 计划期裁决（C1–C11）为准；**本 Spec 不引入契约变更**。
> **不重复造基础夹具**：复用 `tests/api/src/support/front-users.ts`（`createFrontUser`）、`tests/api/src/support/control-plane.ts`（`gql`、`waitFor`、`createTeamWorkspace`、`setTenantMemberRole`、`mongoDb`、`redis`、`AGENT_API_BASE`、`CONTROLLER_API_URL`）与既有 MCP 测试工具形态；仅新增新/旧版网关代理 fake controller 与本机真实 HTTP/WS mock Dev Server 薄夹具。

---

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 / 通道 | 覆盖用例 |
|---|---|---|
| `createGatewayPreviewToken` 鉴权、入参校验（可选 `sessionId` / 省略 / 不匹配）、离线与无活跃网关拦截、返回值同源性 | `agent-api` GraphQL `Mutation.createGatewayPreviewToken` | API-APV1、2 |
| 既有 `gateways` / `createGateway` / `deleteGateway` 团队工作区共享可见性、控制器级上限计数与全局工作区 `developer` 只读拦截 | `agent-api` GraphQL `gateways` / `createGateway` / `deleteGateway`（带 `x-workspace-id`） | API-APV3、4 |
| HTTP 代理访问控制（401 未登录、403 跨租户/跨工作区防存在性探测、个人存量 `controller.workspaceId == null` 兜底） | `GET /api/gateway/:controllerId/:name/*`（Bearer JWT + Cookie）+ Mongo 存量夹具 | API-APV5、6 |
| `X-Workspace-Id` 与预览令牌串行正交校验、令牌防跨用户/跨网关复用、防登录 JWT 冒充预览令牌 | `GET /api/gateway/:controllerId/:name/*`（query `__zag_preview`/`__zag_pt` 与等价 `X-Zag-Preview*` 头） | API-APV7 |
| 普通访问零侵入 vs 预览模式按需 HTML 注入、安全头定向放宽、压缩解包与非 HTML 资源透传 | `GET /api/gateway/:controllerId/:name/*`（对比普通请求与预览请求） | API-APV8、9 |
| 静态桥接脚本端点 `zag-inspector.js` 登录态门控、内容头与体积校验 | `GET /api/gateway-assets/zag-inspector.js`（Bearer / Cookie / 匿名） | API-APV10 |
| 无尾斜杠根路径 `GET`/`HEAD` 302 归一（保留 query）、`POST` JSON 请求体透传、查询参数保留与 `__zag_*` 剥离、`/stream` 路径防压缩损坏 | `GET`/`HEAD`/`POST /api/gateway/:controllerId/:name` 与 `/api/gateway/:controllerId/:name/*` | API-APV11、12 |
| 新版 `agent-gear` 并发 HTTP 快路径（高并发不串包、二进制响应、多值 `Set-Cookie`、上游连接拒绝 502、20 MiB 截断 502） | `agent-api ↔ Redis ↔ controller-api ↔ fake controller(concurrentHttp=true)` | API-APV13 |
| 旧版 `agent-gear` 向后兼容（未上报 `gatewayCapabilities`：内存缺隧道按需补建 + 并发请求 per-tunnel FIFO 串行不串包） | `agent-api ↔ Redis ↔ controller-api ↔ fake controller(legacy)` | API-APV14 |
| WebSocket / HMR 透传：401/403/404 鉴权授权、新版双向 text/binary 帧与子协议透传、双侧关闭清理、单向 Redis 频道防回环 | `UPGRADE /api/gateway/:controllerId/:name/*` + `ws` 客户端 + Redis 频道监听 | API-APV15、16 |
| WS 边界降级：旧版 `agent-gear` 即时返回 `501 WS_PROXY_UNSUPPORTED`（不空等 5s）、离线控制器 5s 超时 `502`、单控制器并发上限拦截 | `UPGRADE /api/gateway/:controllerId/:name/*`（旧版/离线/并发打满） | API-APV17 |
| 平台 MCP `agent-gateway-tools` 控制器级上限与 `gateway-exposure-guidance` 资源正文同步 | 会话 MCP `tools/call`（`gateway_create_endpoint`）与 `resources/read` | API-APV18 |

### 1.2 不在本 Spec 范围

- **前端浏览与拾取交互 UI**：`AppPreview` 工具栏、视口切换、Shadow DOM 悬停高亮、`AnnotationPopup`/`AnnotationList`、`html-to-image` 局部截图与 `tainted` 降级、`InputBox` 渲染与窄屏横向溢出，均由 `apps/agent-web` L2 `unit` / `browser` 与 L4 1 条 E2E 覆盖（见实现方案 §5）。
- **多副本 `controller-api` 真实双进程部署**：Aspire 本地单副本 `controller-api` 无法同时起两副本；非持有副本静默忽略不变量由 `servers/controller-api/src/services/gateway-relay.test.ts` 单测直接构造「未持有目标 `controllerId` 的实例收到 `proxy:request` / `ws:c2s` 后 `publish` 调用次数为 0」做确定性验证；本 Spec 通过离线控制器验证「无副本持有连接时不会过早误返 501，而在 5s 握手超时后回 502」。
- **长周期真实时钟等待**：不在 API 测试中实等 `7200s` 预览令牌自然过期或 `600s` WS 空闲超时；令牌过期验签与空闲定时器回收由 `servers/agent-api/src/services/gateway-preview-token.test.ts` 与 `gateway-ws-proxy.test.ts` 单测使用伪造时钟/短配置覆盖。
- **`admin-api` / `cloud-controller` / K8s**：本需求不涉及管理后台与云容器 K8s 编排。

---

## 2. 环境

### 2.1 编排与执行命令

> 严格遵守 `tests/api/AGENTS.md`：仅允许使用 Aspire 编排服务，禁止直接执行 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**。

```bash
# 1. 在项目根目录启动 Aspire 并等待核心服务就绪
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 2. 获取实际动态端口
aspire describe agent-api
aspire describe controller-api

# 3. 执行本需求新增套件与既有网关回归套件
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run \
  src/agent-api/gateway-app-preview.test.ts \
  src/agent-api/gateway.test.ts
```

### 2.2 环境变量清单

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | `agent-api` GraphQL 地址（默认 `http://localhost:10001/graphql`）；REST/WS 基地址自动由其去 `/graphql` 派生 |
| `CONTROLLER_API_URL` | 必需 | `controller-api` 基础地址（不带 `/graphql` 或尾斜杠） |
| `INTERNAL_API_TOKEN` | 必需 | 前台用户开户（`createFrontUser`）与团队租户/工作区/成员夹具（`createTeamWorkspace`）必填 |
| `MONGODB_URI` | 必需（存量 `workspaceId == null` 夹具与控制器状态核查） | Aspire 自签 TLS 需带 `tlsAllowInvalidCertificates=true`；缺失时仅依赖 DB 直写的子用例显式 `it.skipIf(!HAS_MONGO)` 并输出标注 |
| `REDIS_URL` | 推荐（单向频道 `port-forward:ws:c2s`/`s2c` 防回环与观测断言） | Aspire `rediss://` 需配合 `NODE_TLS_REJECT_UNAUTHORIZED=0` 或 CA；缺失时仅 Redis 频道断言子项跳过并标注 |
| `ADMIN_API_URL` / `CLOUD_CONTROLLER_URL` / `HARNESS_ENABLED` | 不需要 | 本 Spec 不触及管理后台与云容器 |

### 2.3 夹具与 Helper 设计（`tests/api/src/agent-api/gateway-app-preview-support.ts`）

| Helper | 职责 | 复用来源 / 说明 |
|---|---|---|
| `gql` / `createFrontUser` / `createTeamWorkspace` / `setTenantMemberRole` / `waitFor` / `mongoDb` / `redis` | 基础 GraphQL、用户、团队租户/工作区、Mongo/Redis 连接 | 直接复用 `tests/api/src/support/{front-users,control-plane}.ts` |
| `registerGatewayFakeController(opts)` | 通过真实 `createControllerKey` + Socket.IO 连接 `CONTROLLER_API_URL` 注册控制器，支持两种模式：`mode: 'modern'`（上报 `gatewayCapabilities: { concurrentHttp: true, wsProxy: true }`，接入真实本机 HTTP/WS 代理或自定义 stub）与 `mode: 'legacy'`（不上报 `gatewayCapabilities`，按旧版 `port-forward:create|data|close` 协议响应且带可控延迟 `responseDelayMs` 暴露并发串包风险） | 遵循 `common-rules.md` Test Pitfalls（引入延迟变体避免秒回掩盖竞态） |
| `startMockDevServer()` | 在 `127.0.0.1:0`（动态端口防冲突）拉起真实 Node `http.Server` + `WebSocketServer`，提供：<br/>· `GET /` / `GET /app/page`：返回带 `X-Frame-Options: DENY`、`Content-Security-Policy: default-src 'self'; frame-ancestors 'none'`、`ETag: "v1"`、`Cache-Control: public, max-age=3600` 的 `text/html`（记录收到的原始 `req.url` 与请求头供断言 query 保留与 `__zag_*` 剥离）<br/>· `GET /gzip-html`：强制返回 `Content-Encoding: gzip` 的 `text/html`<br/>· `GET /api/data`：返回 `application/json`<br/>· `GET /api/stream`：返回带固定 `Content-Length` 的纯文本/二进制，验证 `compressionMiddleware` 不误压<br/>· `GET /binary`：返回固定 PNG 字节流 + 多值 `Set-Cookie: a=1`, `Set-Cookie: b=2`<br/>· `POST /echo`：原样回显原始 `req.url`、`content-type` 与 JSON 请求体<br/>· `GET /slow?ms=200&id=X`：延迟 `ms` 返回 `X`，验证并发乱序返回不串包<br/>· `GET /huge`：返回 `21 MiB` 数据验证 `20 MiB` 截断保护<br/>· `WS /hmr`（支持 `vite-hmr` 子协议）：回显 text/binary 帧并记录收到的 `req.url` | 进程内真实协议 server，用例 `afterAll`/`finally` 强制 `close()` |
| `openRawWsUpgrade(url, headers, protocols?)` | 使用 `ws` 客户端连接目标 WS URL，返回握手结果（`{ upgraded: true, ws, responseHeaders, protocol }` 或 `{ upgraded: false, statusCode, body }`），用于精确断言 `401`/`403`/`404`/`501`/`502` 状态码与 `101` 双向帧 | 依赖 `tests/api/package.json` 新增 `ws` |
| `createSessionForController(token, controllerId, workspaceHeaders?)` | 创建真实工作目录 + Session（fake controller 自动回执 `acp:start:result`），返回 `{ sessionId, mcpToken }` | 用于 `createGatewayPreviewToken(sessionId)` 与 MCP `agent-gateway-tools` 测试 |
| `unsetControllerWorkspaceId(controllerId)` | **直写白名单（仅存量模拟）**：对本用例专属个人控制器 `$set: { workspaceId: null }`，模拟历史未回填 `workspaceId` 的存量数据 | 注释标明模拟语义；绝不改写非本用例文档 |
| `cleanupResources()` | `finally` 断开所有 fake controller、关闭 mock Dev Server、清理本用例创建的网关/会话/Redis 订阅者 | 严禁 `dropDatabase()` 或误删其它用例数据 |

---

## 3. 数据准备（Fixtures）

| 编号 | 夹具名称 | 构造方式 | 隔离策略 |
|---|---|---|---|
| FX1 | 个人用户 A（`userA`） | `createFrontUser()` + 个人租户默认工作区 | 独立随机用户名/租户 |
| FX2 | 个人用户 B（`userB`） | `createFrontUser()`（跨租户陌生用户） | 独立随机用户名/租户 |
| FX3 | 团队租户 T（`adminUser`、`devMember`、`devNonMember`、`normalWs`、`globalWs`） | `createTeamWorkspace` 创建团队租户与普通工作区 `normalWs`；`adminUser` 为租户 `admin`；`devMember` 为 `normalWs` 内 `developer`（在 `globalWs` 只读，在 `normalWs` 可读写）；`devNonMember` 为同租户 `developer` 但未加入 `normalWs` | 独立团队租户，不污染共享数据 |
| FX4 | 新版控制器 `ctrlModern` + 本机 `mockDevServer` | `registerGatewayFakeController({ mode: 'modern', targetPort: mockDevServer.port })`，创建活跃网关 `app-main` | 每套件/用例唯一 key 后缀 |
| FX5 | 旧版控制器 `ctrlLegacy` | `registerGatewayFakeController({ mode: 'legacy', responseDelayMs: 80 })`，创建活跃网关 `legacy-app` | 验证向后兼容与并发串行化 |
| FX6 | 存量个人控制器 `ctrlLegacyNullWs` | 为 `userA` 注册控制器后经白名单 helper 置 `controllers.workspaceId = null` | 验证存量个人控制器仅限 `userA` 本人访问 |

---

## 4. 用例清单与断言（`API-APV1~18`）

> 通用断言规则：GraphQL 正常路径先断言 `res.errors === undefined` 再读 `data`；预期错误断言 HTTP 状态码或 `errors[0].message` 与 `extensions.code`（若契约声明）且验证**零副作用**；任何错误响应与日志断言不得泄漏 JWT / `__zag_pt` / `previewNonce` 原文。

### 组 A：GraphQL 预览令牌签发与 Gateway 工作区权限（`API-APV1~4`）

| 用例 ID | 场景 | 步骤与输入 | 预期断言 |
|---|---|---|---|
| **API-APV1** | `createGatewayPreviewToken` 正常签发（带 `sessionId` 与省略 `sessionId`）与同源字段校验 | 1. 未登录调用 `createGatewayPreviewToken`；<br/>2. `userA` 创建绑定 `ctrlModern` 的会话 `S1` 与活跃网关 `app-main`，传 `{ sessionId: S1, controllerId: ctrlModern, gatewayName: 'app-main' }`；<br/>3. 省略 `sessionId` 传 `{ controllerId: ctrlModern, gatewayName: 'app-main' }`。 | 1. 匿名返回 `Not authenticated`；<br/>2. 带 `sessionId` 成功返回非空 `token`、`previewNonce`、`expiresAt`（合法 ISO 且在未来）；`basePath === /api/gateway/${ctrlModern}/app-main/`；`endpoint` 与 `gateways` 查询返回的 `Gateway.endpoint` **逐字一致**；<br/>3. 省略 `sessionId` 同样签发成功且 `previewNonce` 与上次不同（单次随机）。 |
| **API-APV2** | `createGatewayPreviewToken` 入参边界与错误码 | 1. 传不存在的 `sessionId`（随机 ObjectId）；<br/>2. 传 `userB` 的 `sessionId`；<br/>3. `userA` 注册第二个控制器 `ctrl2`，传 `S1`（属 `ctrlModern`）+ `controllerId: ctrl2`；<br/>4. 传不存在的 `gatewayName`；<br/>5. 断开 `ctrl2` 等待 `status === 'offline'` 后尝试签发。 | 1/2. 抛出 `Session not found`（`extensions.code === 'NOT_FOUND'`）；<br/>3. 抛出 `Session controller mismatch`（`extensions.code === 'BAD_USER_INPUT'`）；<br/>4. 抛出 `Gateway not found or not active`（`extensions.code === 'NOT_FOUND'`）；<br/>5. 抛出 `Controller is not online`（`extensions.code === 'BAD_USER_INPUT'`）。 |
| **API-APV3** | 团队工作区 `gateways` / `createGateway` / `deleteGateway` 共享协作与控制器级上限 | 1. `adminUser` 在 `normalWs` 下注册在线控制器 `ctrlTeam` 并创建网关 `gw-admin`；<br/>2. `devMember` 携 `X-Workspace-Id: normalWs` 调用 `gateways(ctrlTeam)`、`createGatewayPreviewToken`、`createGateway(gw-dev)`；<br/>3. 连续由 `adminUser` 与 `devMember` 合计创建至 `limit`（默认 5）个网关后，再由 `devMember` 尝试创建第 6 个；<br/>4. `devMember` 删除 `adminUser` 创建的 `gw-admin`；<br/>5. `devNonMember`（未加入 `normalWs`）尝试 `gateways(ctrlTeam)` 与 `createGatewayPreviewToken`。 | 1-2. `devMember` 可列出 `gw-admin`、`total`/`limit`（`limit > 0`）正确，可签发预览令牌并创建 `gw-dev`；<br/>3. 合计满 5 个后第 6 个被拒：`Maximum 5 gateways per controller`（验证控制器级计数跨成员生效）；<br/>4. `deleteGateway` 返回 `true`，随后 `gateways` 不再包含 `gw-admin`；<br/>5. `devNonMember` 均被拒 `Controller not found`（不泄露控制器/网关）。 |
| **API-APV4** | 全局工作区 `developer` 只读拦截与只读预览放行 | 1. `adminUser` 在 `globalWs` 下注册在线控制器 `ctrlGlobal` 并创建活跃网关 `gw-global`；<br/>2. `devMember` 携 `X-Workspace-Id: globalWs`（`readOnly = true`）调用 `createGateway` 与 `deleteGateway`；<br/>3. `devMember` 携 `X-Workspace-Id: globalWs` 调用 `gateways(ctrlGlobal)` 与 `createGatewayPreviewToken`。 | 2. `createGateway` 与 `deleteGateway` 均返回错误 `global workspace is read-only`（`extensions.code === 'FORBIDDEN'`），且 DB `gateways` 无新增/无删除（零副作用）；<br/>3. `gateways` 与 `createGatewayPreviewToken` 均放行成功（只读工作区允许预览）。 |

### 组 B：代理鉴权、多租户/工作区隔离与正交校验（`API-APV5~7`）

| 用例 ID | 场景 | 步骤与输入 | 预期断言 |
|---|---|---|---|
| **API-APV5** | HTTP 代理 `401` / `403` 跨租户与跨工作区隔离（防网关名存在性探测） | 1. 匿名请求 `GET /api/gateway/{ctrlTeam}/gw-team/`；<br/>2. 伪造无效 Bearer JWT / 无效 Cookie `token=bad`；<br/>3. 跨租户 `userB` 访问存在的 `gw-team` 与不存在的 `nonexistent-gw`；<br/>4. 同租户但不在 `normalWs` 的 `devNonMember` 访问存在的 `gw-team` 与不存在的 `nonexistent-gw`；<br/>5. `devMember` 用 `Cookie: token=<jwt>` 访问 `gw-team`（同时验证已存在的 `gw-team` 返回 200、不存在的 `no-such` 返回 404）。 | 1/2. 一律 `401` `{ error: 'Not authenticated' }`；<br/>3/4. 无论网关名是否存在，一律返回 `403` `{ error: 'Forbidden' }`（绝不因网关不存在变 `404`，杜绝存在性探测）；<br/>5. `devMember` 访问存在网关返回 `200`，不存在返回 `404` `{ error: 'Gateway not found or not active' }`。 |
| **API-APV6** | 个人租户存量 `controller.workspaceId == null` 兜底口径 | 使用夹具 FX6（`userA` 的 `ctrlLegacyNullWs` 置 `workspaceId: null` 并创建活跃网关 `null-ws-gw`）：<br/>1. `userA` 不带 `X-Workspace-Id` 访问；<br/>2. `userA` 带个人 `global` 工作区 `X-Workspace-Id` 访问；<br/>3. `userA` 带非个人 `global` 工作区（如 `normalWs`）`X-Workspace-Id` 访问；<br/>4. `userA` 调用 `createGatewayPreviewToken` 并带令牌预览；<br/>5. `userB` 尝试访问或签发。 | 1/2/4. `userA` 访问与预览均返回 `200`；<br/>3. 带不匹配工作区头返回 `403` `{ error: 'Forbidden' }`；<br/>5. `userB` 代理返回 `403`，签发返回 `Controller not found`。 |
| **API-APV7** | `X-Workspace-Id` 与预览令牌串行正交校验 & 令牌防伪造/防跨用户复用 | `devMember` 在 `normalWs` 下为 `ctrlTeam/gw-team` 签发合法预览令牌 `ptDev`：<br/>1. 仅传 `?__zag_preview=1`（无 `__zag_pt`）；<br/>2. 传 `?__zag_preview=1&__zag_pt=<userA的普通登录JWT>`（登录态冒充预览令牌）；<br/>3. `adminUser`（同工作区另一成员！）携带自身登录态 + `devMember` 签发的 `ptDev` 访问；<br/>4. `devMember` 携带 `ptDev` 访问同控制器的另一个网关 `gw-other`；<br/>5. `devMember` **同时携带**合法 `ptDev` + 错误的 `X-Workspace-Id: globalWs`（测试串行正交防短路）；<br/>6. `devMember` **同时携带**合法 `X-Workspace-Id: normalWs` + 篡改签名后的 `ptDev`；<br/>7. `devMember` 通过请求头 `X-Zag-Preview: 1` + `X-Zag-Preview-Token: <ptDev>` 访问。 | 1/2/3/4/6. 一律 `403` `{ error: 'Invalid preview token' }`；<br/>5. 返回 `403`（不因 `ptDev` 有效而跳过 `X-Workspace-Id` 校验）；<br/>7. 请求头形态等价生效，返回 `200` 且注入 `zag-inspector.js`。 |

### 组 C：普通零侵入、按需 HTML 注入、静态脚本与路径/请求体保真（`API-APV8~12`）

| 用例 ID | 场景 | 步骤与输入 | 预期断言 |
|---|---|---|---|
| **API-APV8** | 普通访问零侵入 vs 预览模式按需 HTML 注入与头改写 | 针对 `mockDevServer` 的 `GET /`（上游返回 `X-Frame-Options: DENY`、`CSP: default-src 'self'; frame-ancestors 'none'`、`ETag: "v1"`、`Cache-Control: public, max-age=3600`）：<br/>1. **普通访问**（无 `__zag_preview`）；<br/>2. **认证预览访问**（`?__zag_preview=1&__zag_pt=<token>`）。 | 1. **普通访问**：响应体与上游原文**逐字节一致**（不含 `zag-inspector.js` / `data-zag-inspector`）；`x-frame-options === 'DENY'`、`content-security-policy` 含 `frame-ancestors 'none'`、`etag === '"v1"'`、`cache-control` 保持上游原值；<br/>2. **预览访问**：响应体在 `</body>` 前插入 `<script src="/api/gateway-assets/zag-inspector.js?v=1" data-zag-inspector="1" data-zag-token="<previewNonce>" data-zag-base-path="/api/gateway/<ctrl>/<name>/"></script>`；`x-frame-options` 已被移除；`content-security-policy` 含 `frame-ancestors 'self'` 且 `script-src` 允许 `'self'`；`referrer-policy === 'same-origin'`；`cache-control === 'private, no-store'`；`etag` 已移除；`content-length` 与注入后字节长度精确一致。 |
| **API-APV9** | 预览模式下非 HTML 资源原样透传 + 上游 gzip HTML 自动解包注入 | 携带合法预览参数请求：<br/>1. `GET /api/data`（`application/json`）；<br/>2. `GET /binary`（`image/png`）；<br/>3. `GET /gzip-html`（上游强制返回 `Content-Encoding: gzip` 的 `text/html`）。 | 1/2. 返回 `200`，字节与上游完全一致，**无任何脚本注入**；<br/>3. 返回 `200`，响应为可读明文 HTML 且包含注入脚本（已正确解包并移除旧 `content-encoding`）。 |
| **API-APV10** | 静态桥接脚本端点 `GET /api/gateway-assets/zag-inspector.js` 鉴权与响应头 | 1. 匿名请求 `GET /api/gateway-assets/zag-inspector.js`；<br/>2. 合法 `Bearer JWT` 请求；<br/>3. 合法 `Cookie: token=<JWT>` 请求（带 `?v=1`）。 | 1. `401` `{ error: 'Not authenticated' }`；<br/>2/3. `200`，`content-type` 含 `application/javascript`，`x-content-type-options === 'nosniff'`，`cache-control` 含 `private`，脚本文本非空且未压缩体积 ≤ `25 KB`（含 `zag:setInspectMode` 与 `history.replaceState` 关键逻辑）。 |
| **API-APV11** | 无尾斜杠根路径 302 归一与查询参数保留 / `__zag_*` 剥离 | 1. 匿名请求无尾斜杠 `GET /api/gateway/{ctrl}/{name}`；<br/>2. 跨租户 `userB` 请求 `GET /api/gateway/{ctrl}/{name}`；<br/>3. `userA` 请求 `GET /api/gateway/{ctrl}/{name}?foo=1&__zag_preview=1&__zag_pt=<tok>`（`redirect: 'manual'`）；<br/>4. `userA` 请求 `HEAD /api/gateway/{ctrl}/{name}?a=2`（`redirect: 'manual'`）；<br/>5. `userA` 请求 `GET /api/gateway/{ctrl}/{name}/app/page?t=123&import=1&__zag_preview=1&__zag_pt=<tok>`。 | 1. `401`（先鉴权后归一）；<br/>2. `403`（先授权后归一）；<br/>3. `302`，`Location` 为 `/api/gateway/{ctrl}/{name}/?foo=1&__zag_preview=1&__zag_pt=<tok>`；<br/>4. `302`，`Location` 为 `/api/gateway/{ctrl}/{name}/?a=2`；<br/>5. 上游 `mockDevServer` 实际收到的 `req.url` 精确为 `/app/page?t=123&import=1`（业务 query 完整保留，`__zag_preview`/`__zag_pt` 已彻底剥离），且未收到 `x-zag-preview*` 请求头。 |
| **API-APV12** | `POST` JSON 请求体透传（验证 `express.json()` 前置顺序）与 `/stream` 路径防误压缩 | 1. `POST /api/gateway/{ctrl}/{name}/echo?k=v`，`Content-Type: application/json`，Body `{"hello":"world","n":42}`；<br/>2. `POST /api/gateway/{ctrl}/{name}`（无尾斜杠 POST）；<br/>3. `GET /api/gateway/{ctrl}/{name}/api/stream` 携带 `Accept-Encoding: gzip, br`。 | 1. 返回 `200`，上游回显的原始 body 精确等于 `{"hello":"world","n":42}` 且 `url === '/echo?k=v'`；<br/>2. 非 `GET`/`HEAD` 不 302 重定向，直接按 `/` 代理至上游返回上游状态码；<br/>3. 返回 `200`，响应头无 `agent-api` 额外注入的 `content-encoding: gzip/br`，响应体字节与上游一致。 |

### 组 D：并发 HTTP 快路径、旧版向后兼容、WS/HMR 透传与 MCP（`API-APV13~18`）

| 用例 ID | 场景 | 步骤与输入 | 预期断言 |
|---|---|---|---|
| **API-APV13** | 新版 `agent-gear` 并发 HTTP、多值头、二进制与上限/故障保护 | 使用 `ctrlModern`（`concurrentHttp: true`）：<br/>1. 并发 `Promise.all` 发送 6 个请求至 `/slow?ms=250&id=1`、`/slow?ms=50&id=2` … `/slow?ms=20&id=6`；<br/>2. 请求 `/binary`；<br/>3. 请求 `/huge`（上游 21 MiB）；<br/>4. 在另一未监听端口创建网关 `dead-port` 发起请求。 | 1. 6 个请求全部 `200`，每个响应体精确匹配各自的 `id`（零串包），且总耗时显著小于串行总和；<br/>2. PNG 字节流逐字节一致，且响应头同时保留两条 `set-cookie`（`a=1` 与 `b=2`）；<br/>3. 超 20 MiB 返回 `502`；<br/>4. 端口未监听返回 `502`。 |
| **API-APV14** | 旧版 `agent-gear` 向后兼容（按需补建隧道 + per-tunnel FIFO 串行） | 使用 `ctrlLegacy`（不报 `gatewayCapabilities`，响应延迟 `80ms`）：<br/>1. 注册 `ctrlLegacy` 前先在库/重连后令 `controller-api` 内存无该隧道（或先建网关再让 `ctrlLegacy` 断开重连一次清内存隧道）；<br/>2. 并发 `Promise.all` 发送 3 个请求（`/echo-id/A`、`/echo-id/B`、`/echo-id/C`）并记录 `ctrlLegacy` 收到的 `port-forward:create` 与 `port-forward:data` 时序。 | 1. `controller-api` 自动按需补发 1 次 `port-forward:create`；<br/>2. 3 个并发请求全部返回 `200` 且响应体分别精确匹配 `A`/`B`/`C`（零串包、零丢包）；<br/>3. `ctrlLegacy` 侧观测到 `port-forward:data` 严格串行到达（前一个响应回传后才发下一个）。 |
| **API-APV15** | WS / HMR Upgrade 鉴权与租户/工作区授权 | 针对 `ctrlModern/app-main` 的 `WS /api/gateway/{ctrlModern}/app-main/hmr`：<br/>1. 匿名发起 Upgrade；<br/>2. 跨租户 `userB` 发起 Upgrade；<br/>3. 同租户无工作区权限 `devNonMember` 发起团队网关 Upgrade；<br/>4. `userA` 对不存在网关名发起 Upgrade。 | 1. 握手拒绝 `401`；<br/>2/3. 握手拒绝 `403`（不泄露网关存在性）；<br/>4. 握手拒绝 `404`。 |
| **API-APV16** | 新版 `agent-gear` WS / HMR 双向帧透传、子协议协商与单向 Redis 频道防回环 | 订阅 Redis `port-forward:ws:c2s` 与 `port-forward:ws:s2c`（`HAS_REDIS` 时）；`userA` 用 `Cookie: token=<jwt>` + 子协议 `['vite-hmr']` 连接 `WS /api/gateway/{ctrlModern}/app-main/hmr?token=abc&__zag_preview=1`：<br/>1. 发送 JSON text 帧 `{"type":"ping"}`；<br/>2. 发送二进制 `Buffer.from([0,1,2,255])`；<br/>3. 主动关闭连接（code `1000`）。 | 1. 升级成功 `101`，协商子协议为 `vite-hmr`，上游 `mockDevServer` 收到 `req.url === '/hmr?token=abc'`（`__zag_preview` 已剥离）；<br/>2. 收到上游原样回显的 text 帧与逐字节一致的 binary 帧；<br/>3. 主动关闭后上游连接对称收到 close 事件；<br/>4. Redis 观测确认 `c2s` 仅含 `open`/`data`/`close`、`s2c` 仅含 `opened`/`data`/`close`，无回环消息风暴。 |
| **API-APV17** | WS 降级与限流：旧版 `501`、离线 `502` 与单控制器并发上限 | 1. 向旧版 `ctrlLegacy/legacy-app` 发起 WS Upgrade（记录耗时）；<br/>2. 断开 `ctrlModern` 后发起 WS Upgrade；<br/>3. `ctrlModern` 在线时连续打开 `16` 个活跃 WS 连接后再尝试打开第 `17` 个，最后关闭全部连接确认配额释放。 | 1. 旧版在 `< 1500ms` 内即时返回 `501`（响应/原因含 `WS_PROXY_UNSUPPORTED`，不空等 5s 超时），且随后同一网关 HTTP 请求仍返回 `200`；<br/>2. 控制器离线在握手超时后返回 `502`；<br/>3. 前 16 个升级成功，第 17 个被拒（非 101）；释放 1 个后新连接可再次成功建立。 |
| **API-APV18** | 平台 MCP `agent-gateway-tools` 暴露指引更新与控制器级上限一致性 | 通过 `createSessionForController` 拿到团队工作区 `ctrlTeam` 会话的 `mcpToken`：<br/>1. 调用 MCP `resources/read` 读取 `zag://agent-gateway-tools/prompt/gateway-exposure-guidance`；<br/>2. 在 `adminUser` 已通过 GraphQL 在 `ctrlTeam` 上创建 4 个网关的前提下，由 `devMember` 会话经 MCP `gateway_create_endpoint` 连续创建第 5 个与第 6 个端点。 | 1. 资源正文包含租户/工作区访问控制（`403`）、WS/HMR 透传支持及旧版 `server.hmr: false` 回退说明，且保留 `base` / `allowedHosts` 与禁止自行拼接地址；<br/>2. 第 5 个创建成功并返回同源 `endpoint`/`basePath`，第 6 个返回 `isError: true` 且 `message === 'Maximum 5 gateways per controller'`（证实 MCP 与 GraphQL 统一控制器级计数）。 |

---

## 5. 失败判定与回归范围

### 5.1 失败判定标准

出现以下任一情形即判定本次 API 集成测试**不通过（FAIL）**：

1. **核心功能/契约失败**：`API-APV1~18` 中任一非 skip 用例断言失败或未收敛超时。
2. **安全越权回归**：任意未登录请求未返回 `401`、任意跨租户/跨工作区或非法预览令牌请求未返回 `403`、存在 `403`/`404` 差异泄露对方网关名、或普通访问（无 `__zag_preview`）响应体/头被注入或改写。
3. **协议保真失败**：查询参数丢失、内部 `__zag_*` 参数泄露至上游、JSON POST 请求体为空、高并发 HTTP 串包、旧版 `agent-gear` HTTP 不可用或 WS 未即时降级 `501`。
4. **环境/隔离违规**：测试遗留未断开的 fake controller / mock server 导致进程挂起，或影响既有套件通过率。
5. **观测脱敏违约**：失败输出或接口错误体泄露完整 JWT / `__zag_pt` / `previewNonce`。

### 5.2 必跑回归套件

在 `API-APV1~18` 全绿后，必须在同一套 Aspire 服务上**串行**补跑以下既有套件确认零回归：

1. `tests/api/src/agent-api/gateway.test.ts`（既有 Gateway CRUD 与旧版隧道端到端）
2. `tests/api/src/agent-api/session-content-preview.test.ts`（既有会话静态内容预览零回归）

---

## 6. 相关文档

- [[20261225-feat-app-preview-element-picker.md]] — 实现方案（本 Spec 的上游任务拆解）
- [[../proposals/20261225-feat-app-preview-element-picker.md]] — 技术提案 v1.0
- [[../../product/draft/20261225-app-preview-element-picker.md]] — 产品需求文档 PRD v1.0
- [[../../../contracts/gateway.graphql]] — Gateway GraphQL 契约
- [[../../../contracts/gateway-proxy.openapi.yaml]] — Gateway Proxy OpenAPI 契约
- [[../../../contracts/port-forward-websocket.md]] — Port Forward WebSocket 协议契约
- [[../../../tests/api/AGENTS.md]] — API 集成测试运行规范
