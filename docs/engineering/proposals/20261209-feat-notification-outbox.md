---
description: 统一通知底座（NotificationOutbox）+ Browser Web Push / PWA + 通用 Webhook 提案——NotificationOutbox 事件单 + deliveries 渠道投递子记录（eventId 幂等、指数退避重试与死信）、NotificationChannelAdapter 渠道适配器抽象（Web Push / Webhook，预留 Slack & 飞书）、Redis Stream 唤醒 + Mongo 事实源调度、NotificationPreferences（事件开关 / 免打扰时段 / Web 活跃抑制）、web-push VAPID 订阅与 404/410 静默清理、PWA manifest + sw.js 推送直达会话、Webhook HMAC-SHA256 签名与 SSRF 防护脱敏摘要的技术设计（不含实施步骤）
type: Permanent
---

# 统一通知底座（NotificationOutbox）+ Browser Web Push / PWA + 通用 Webhook - 技术提案

**功能名称**: 统一多渠道通知（通知底座 + Browser Web Push / PWA + 通用 Webhook）
**关联 PRD**: `docs/product/draft/20261209-notification-outbox.md`
**关联 Issue**: Deliay/z-agent-gear#723（父方案 #718 Phase 2 / P1-4a，参考调研 #616，关联 #579 Slack 集成方案）
**技术提案版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-notification-outbox`
**领域模型影响**: 新增 `docs/knowledges/domain/D0-渠道集成/00-上下文概览.md` 与 `01-聚合与实体.md`（限界上下文「渠道集成」：NotificationOutbox / NotificationPreferences / PushSubscription / WebhookEndpoint 聚合、投递状态机、集成事件入口、渠道适配器）+ `00-领域模型库-索引.md`（文档清单）+ `02-上下文地图.md`（全景图 / 清单 / 集成方式补通知事件链）+ `01-通用语言-术语表.md`（通知出站 / 渠道适配器 / 投递重试与死信 / 免打扰时段 / Web 活跃抑制 / Webhook 签名）+ `50-会话与交互/00-上下文概览.md`（领域事件出口注记：`todo.created` / `session.status` / `session.review.requested` 集成事件流入渠道集成上下文）。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能），不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/notification.graphql` 与 `contracts/notification-webhook.md` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#723](https://github.com/Deliay/z-agent-gear/issues/723)（Phase 2 / P1-4a，父方案 #718）要求：当前通知出口仅 Web SSE，用户离席后无法感知权限审批、Elicitation 提问、工作流人工介入与长任务结束/失败（交互超时已放宽至「提问 30 分钟 / 权限审批 15 分钟」，离席响应窗口完备）。本期按 #718 评审确认的通道顺序落地**基础底座 + 零外部依赖通道**：

1. **统一通知底座**：`NotificationOutbox` + `NotificationChannelAdapter` 抽象，为后续 #579 Slack 与飞书复用；严禁各业务订阅器直接调外部渠道。
2. **Browser Web Push + PWA**：桌面浏览器后台推送；iOS/Android「添加到主屏幕」+ 推送直达现场。
3. **通用 Webhook**：HMAC-SHA256 签名、SSRF 防护、默认脱敏摘要，满足企业与极客自建集成。

现状缺口（按代码事实）：

| 层级 | 现状 |
|---|---|
| `servers/agent-api` | `TodoService` 四类待办（`permission_request` / `elicitation_request` / `harness_login_request` / `workflow_intervention`）创建后仅推用户 SSE（`permission-subscriber.ts` / `elicitation-subscriber.ts` / `harness-login-subscriber.ts`），`workflow_intervention` 创建时无任何推送（靠 `HOME_OVERVIEW` 15s 轮询兜底）；会话终态由 `session-sse.ts` 的 `ensureGlobalStatusSubscriber()` 扇出 SSE `status`；`SessionReviewService.createForMcp` 推 SSE `session_review_requested`。**无任何出站渠道（Push / Webhook）与通知偏好** |
| 出站可靠投递先例 | `cloud-controller` 的 `billingoutbox`（`eventId` 唯一 + 手动认领租约 + 毒消息隔离 + relay 重试）+ RabbitMQ publisher confirm——**机制可对标，但 RabbitMQ 为计费专用**，通知按 Issue 约束走 Redis Stream |
| Redis | 仅 Pub/Sub + KV（`middleware/redis.ts` / `publish.ts`），**无 Redis Stream 使用先例**；后台 Worker 先例为 `interrupt-retry-scheduler.ts`（`setInterval` 30s Mongo 到期扫描 + `KeyedMutex`，注明「单实例部署约束」） |
| SSE / 在线态 | `session-sse.ts` 有 `userConnections: Map<userId, Set>` 服务端连接表 + 30s 单向心跳；**无 presence / 页面可见性上报机制**（前端仅 `useWorkspaceContextSync.ts` 有 `document.visibilityState` 判断） |
| `apps/agent-web` | `public/` 仅 `404.html` / `favicon.svg` / `icons.svg`，**无 `manifest.webmanifest` / Service Worker / web-push 任何依赖**；设置页 `SettingsPage.tsx` + `SettingsOverviewContext` + `components/settings/*Section` 分区范式现成可复用；Toast 用 `sonner` |
| 加密 | `services/crypto.ts` AES-256-GCM（`CREDENTIAL_ENCRYPTION_KEY`），Webhook secret 加密可直接复用 |

### 1.2 目标

1. **事件统一入站**：`todo.created` / `session.status` / `session.review.requested` 三类集成事件经**唯一入口**写入 `NotificationOutbox`（`eventId` 唯一索引幂等去重），业务侧禁止直连任何外部渠道。
2. **可靠异步投递**：Redis Stream 唤醒 + Mongo 事实源调度的后台 Worker，按 `NotificationChannelAdapter` 抽象向各渠道投递；指数退避重试（1s / 5s / 30s / 2min），超限入死信；**通道异常不影响主会话链路，重复事件不重复发送**（多副本部署安全：认领租约）。
3. **用户级通知偏好**：按事件类型开关、免打扰时段、**Web 活跃抑制**（用户有活跃 SSE 连接且页面可见时延迟/抑制人对渠道外发，防重复打扰）；只作用于人对渠道（Web Push 与后续 IM），Webhook 系统集成通道不受抑制。
4. **Web Push + PWA**：`web-push`（VAPID 环境变量）+ `PushSubscription` 集合与注册/注销/测试 Mutation；`404/410 Gone` 失效订阅静默清理；`manifest.webmanifest` + 图标集 + `sw.js`（`push` / `notificationclick`，点击直达 `/sessions/:id` 并聚焦对应审批卡片）。
5. **通用 Webhook**：用户级/工作区级配置（URL + 加密 Secret 复用 `CREDENTIAL_ENCRYPTION_KEY`），请求头 `X-ZAG-Signature-256`（HMAC-SHA256）/ `X-ZAG-Event` / `X-ZAG-Delivery`；SSRF 防护（禁内网/环回/链路本地/元数据地址、防 DNS rebinding）；默认仅发事件摘要与 Web 跳转链接。

### 1.3 范围

**在范围内**：

- `servers/agent-api`：`NotificationOutbox` / `NotificationPreferences` / `PushSubscription` / `WebhookEndpoint` 聚合；事件接入唯一入口（`TodoService` 待办创建、会话生命周期终态、`SessionReviewService` 挂起三处挂点）；Redis Stream 后台 Worker（调度 / 重试 / 死信 / 认领租约）；`NotificationChannelAdapter` 抽象与 `WebPushChannelAdapter` / `WebhookChannelAdapter` 实现；Web Push 发送与失效订阅清理；Webhook 投递（签名、SSRF 防护、脱敏载荷）；GraphQL Query/Mutation 与用户级 presence 上报入口。
- `apps/agent-web`：`public/manifest.webmanifest` + PWA 图标集 + `sw.js`（`push` / `notificationclick`）与注册逻辑；设置页「通知设置」面板（浏览器推送开关、事件订阅偏好、免打扰时段、测试通知、Webhook 管理与测试）；在线活跃（页面可见 + SSE 连接）上报。
- `contracts/notification.graphql` 与 `contracts/notification-webhook.md` 的契约增量（本提案 §3 为唯一输入口径，下游落文件）。
- `docs/knowledges/domain` 领域模型同步（见头部「领域模型影响」）。

**不在范围**：

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点）。
- Slack / 飞书等外部 IM 渠道（#579 后续复用本底座的 `NotificationChannelAdapter`，本期不实现任何 Adapter）。
- 通知历史收件箱 / 已读回执中心（站内待办 `TodoItem` 仍是站内事实源，本期内不新增通知历史页面）。
- 邮件 / 短信渠道；跨用户代收、管理员代发通知；通知模板自定义与多语言文案体系。
- Webhook 出站的双向交互（仅单向外发事件，不做接收回调确认协议）；对既有入站 `contracts/event-callback.openapi.yaml` 的任何变更。
- SSE 站内推送链路改造（`session-sse.ts` 既有事件零变更，仅新增 presence 上报入口）。
- 免打扰时段内「补发队列」的持久化展示（补发为底座内部行为）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TD
    subgraph SRC[事件接入点 servers/agent-api]
        TS[TodoService<br/>todo.created]
        SL[会话生命周期<br/>session.status]
        SR[SessionReviewService<br/>session.review.requested]
    end

    subgraph OB[统一通知底座 servers/agent-api]
        NE[NotificationEventPublisher<br/>唯一入站入口]
        OM[NotificationOutbox<br/>eventId 幂等 + deliveries]
        ST[(Redis Stream<br/>notification:dispatch)]
        NW[NotificationWorker<br/>认领租约 + 退避重试 + 死信]
        NP[NotificationPreferences<br/>事件开关 / 免打扰 / 在线抑制]
        AD[NotificationChannelAdapter<br/>send event, recipientConfig]
    end

    subgraph CH[渠道适配器]
        WP[WebPushChannelAdapter<br/>web-push VAPID]
        WH[WebhookChannelAdapter<br/>HMAC-SHA256 + SSRF 防护]
        SLK[Slack / 飞书<br/>后续 #579 复用]
    end

    subgraph FE[apps/agent-web]
        SP[通知设置面板]
        SW[sw.js<br/>push / notificationclick]
        PR[Presence 上报<br/>页面可见 + SSE]
    end

    subgraph EXT[外部]
        BR[浏览器/系统推送<br/>Push Service]
        UE[用户 Webhook 接收方]
    end

    TS --> NE
    SL --> NE
    SR --> NE
    NE -->|唯一索引去重| OM
    OM -->|XADD 唤醒| ST
    ST -->|XREADGROUP| NW
    NW --> NP
    NW --> AD
    AD --> WP --> BR
    AD --> WH --> UE
    AD -.-> SLK
    BR -->|push 事件| SW
    SW -->|notificationclick| SESS[/sessions/:id 聚焦卡片/]
    PR -->|presence TTL| RED[(Redis<br/>notification:presence)]
    NW -.->|抑制判定| RED
    SP -->|GraphQL| OM
    SP --> WP
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 后端 | Node.js 24+ / TypeScript strict / Express v5 / GraphQL-Yoga / Mongoose 9 | agent-api 为通知底座唯一宿主与写方 |
| 消息调度 | Redis Stream（`XADD` / `XREADGROUP` / `XACK`，ioredis 5） | Issue 约束的消费调度通道；Mongo 为事实源（对标 `billingoutbox` 的 outbox 模式，不引入 RabbitMQ） |
| Web Push | `web-push`（RFC 8030 / 8291 / 8292 VAPID） | Node 生态成熟实现；VAPID 公私钥经环境变量下发 |
| Webhook 出站 | `undici` fetch（`redirect: 'manual'` + 自定义 `lookup` 校验解析 IP） | agent-api 既有 HTTP 客户端；SSRF 防护可控 |
| 加密 | 既有 `services/crypto.ts` AES-256-GCM（`CREDENTIAL_ENCRYPTION_KEY`） | Webhook secret 加密复用，不新增密钥体系 |
| 前端 | React 19 + TypeScript strict、Tailwind v4、Apollo Client、sonner | 复用 `SettingsPage` 分区范式与 `ConfirmDialog` |
| PWA | 手写 `manifest.webmanifest` + `sw.js`（原生 Service Worker） | 不引入 vite-plugin-pwa / workbox（见 §6.1 决策 5） |
| 可观测 | pino 结构化日志 + OpenTelemetry（既有 `packages/observability` 同步机制） | 遵守 `contracts/observability.md` 字段字典与脱敏名单 |

### 2.3 模块划分

```mermaid
flowchart LR
    EH[事件源挂点<br/>Todo / 会话生命周期 / Review] --> NP2[NotificationEventPublisher.enqueue]
    NP2 -->|确定性 eventId 幂等| OB2[NotificationOutboxService]
    OB2 -->|XADD| Q[Redis Stream 唤醒]
    Q --> W[NotificationWorker]
    W --> FIL[偏好过滤<br/>事件开关 / 免打扰 / 在线抑制]
    FIL --> FAN[渠道扇出<br/>按 recipientConfig]
    FAN --> A1[WebPushChannelAdapter]
    FAN --> A2[WebhookChannelAdapter]
    A1 -->|404/410| GC[订阅静默清理]
    A2 -->|SSRF 校验 + 签名| OUT[外发 HTTP]
    W -->|重试排期 / 死信| OB2
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `NotificationEventPublisher`（agent-api，新增） | 三类集成事件的**唯一入站入口**；确定性 `eventId` 生成、脱敏摘要装配（title/summary/deepLink/refIds）、写 Outbox + XADD 唤醒 | 业务侧只调 `enqueue()`；`enqueue` 失败仅记日志不抛出（旁路不阻塞主流程）；payload 装配即脱敏（源头不放代码正文/密钥/完整对话） |
| `NotificationOutboxService` + `NotificationOutbox` 模型（agent-api，新增） | 事件单持久化（`eventId` 唯一索引幂等）、`deliveries[]` 渠道投递子记录、认领租约、重试排期与死信收敛、聚合状态派生 | 撞 E11000 回读忽略（同 `SessionInteraction` 幂等先例）；`findOneAndUpdate` 认领租约（对标 `billingoutbox.claimedAt/claimedBy`）多副本安全 |
| `NotificationWorker`（agent-api，新增） | `XREADGROUP` 消费 `notification:dispatch`（consumer group `notification-workers`）、逐 delivery 调渠道适配器、失败按退避重排、超限死信、`XACK` | Stream 仅唤醒通道：Mongo `{status: PENDING, nextRetryAt ≤ now}` 30s tick 兜底扫描补投（对齐 `interrupt-retry-scheduler` 先例，但以认领租约替代单实例约束）；批次开一个 span（`messaging.batch.message_count`） |
| `NotificationChannelAdapter`（agent-api，新增接口） | 渠道抽象 `send(event, recipientConfig) → DeliveryOutcome`；实现 `WebPushChannelAdapter` / `WebhookChannelAdapter`；Slack / 飞书（#579）后续同接口接入 | outcome 三分类 `DELIVERED / FAILED(retryable) / SKIPPED(terminal)`；失败分类决定重试或终态（如 Push `404/410` → 清订阅 + SKIPPED） |
| `NotificationPreferencesService`（agent-api，新增） | 用户级偏好读写；投递前过滤（事件开关）、免打扰时段判定、Web 活跃抑制判定（双 Redis 键，跨副本无状态） | 偏好快照在派发时读取（不做事件时刻快照，用户改偏好即时生效口径） |
| GraphQL 层（agent-api，新增 schema/resolver） | `notificationSettings` 聚合查询 + 推送订阅 / 偏好 / Webhook / presence / 测试类 Mutation | resolver 纯薄层委托 Service；错误统一 `GraphQLError(extensions.code)` |
| 前端通知设置面板（agent-web，新增 `components/settings/NotificationSection` 等） | 推送开启/关闭、事件偏好、免打扰时段、测试通知、Webhook 管理与测试 | 复用 `SettingsOverviewContext` 分区范式 + `sonner` Toast；`graphql:codegen` 契约防线 |
| PWA 壳（agent-web，`public/manifest.webmanifest` + `sw.js` + 注册逻辑） | `push` 事件展示通知、`notificationclick` 直达 `/sessions/:id` 并聚焦对应卡片、订阅注册/注销 | 点击路由带 `?focus=<todoId|reviewId>` 锚点语义；SW 更新与注册幂等 |
| Presence 上报（agent-web + agent-api） | 页面可见 + SSE 连接时按周期上报在线活跃（Redis `notification:presence:{userId}` TTL 60s）；`session-sse.ts` 建连/心跳续约/断连写 `notification:sse:{userId}`（SSE 活跃态跨副本收敛） | `visibilitychange` 触发 + 30s 周期；Mutation `touchNotificationActivity`；抑制判定只读 Redis 双键、不读本进程连接表 |

## 3. API 契约设计

### 3.1 GraphQL 契约（`contracts/notification.graphql` 新增，本节为落文件唯一输入口径）

```graphql
# ===== 枚举 =====

# 通知类别（偏好开关粒度；对外投递事件仍为三类事件类型，见 §3.3）
enum NotificationCategory {
  PERMISSION_REQUEST        # 权限审批
  ELICITATION_REQUEST       # Elicitation 提问
  HARNESS_LOGIN_REQUEST     # Harness 登录
  WORKFLOW_INTERVENTION     # 工作流人工介入
  SESSION_COMPLETED         # 会话完成
  SESSION_FAILED            # 会话失败
  SESSION_DISCONNECTED      # 会话断连
  SESSION_REVIEW_REQUESTED  # 评审挂起
}

enum NotificationChannelKind { WEB_PUSH, WEBHOOK }
enum WebhookScope { USER, WORKSPACE }
enum WebhookDeliveryStatus { PENDING, DELIVERED, FAILED, SKIPPED, DEAD_LETTER }
enum SuppressionMode { OFF, DELAY, SUPPRESS }

# ===== 类型 =====

type NotificationCategorySetting {
  category: NotificationCategory!
  enabled: Boolean!
}

type QuietHours {
  enabled: Boolean!
  startTime: String!   # "HH:mm"
  endTime: String!     # "HH:mm"，支持跨零点
  timezone: String!    # IANA 时区（如 "Asia/Shanghai"）；前端默认 Intl.DateTimeFormat().resolvedOptions().timeZone，服务端校验合法 IANA 名称
}

type WebActiveSuppression {
  mode: SuppressionMode!   # 默认 DELAY
  delaySeconds: Int!       # 默认 60，范围 10~600
}

type NotificationPreferences {
  categories: [NotificationCategorySetting!]!   # 全部 8 类恒返回
  quietHours: QuietHours!
  webActiveSuppression: WebActiveSuppression!
}

type PushSubscriptionInfo {
  id: ID!
  userAgent: String
  createdAt: String!
  lastUsedAt: String
}

type PushStatus {
  enabled: Boolean!                    # 用户是否已开启（存在有效订阅）
  vapidPublicKey: String               # 服务端 VAPID 公钥（base64url）；服务端未配置 VAPID 环境变量时为 null，前端据此禁用推送开关并展示「服务端未配置 Web Push」降级提示
  subscriptions: [PushSubscriptionInfo!]!
}

type WebhookEndpoint {
  id: ID!
  scope: WebhookScope!
  name: String!
  url: String!                         # 明文地址可见
  eventCategories: [NotificationCategory!]!
  enabled: Boolean!
  createdAt: String!
  lastDeliveryAt: String
  lastDeliveryStatus: WebhookDeliveryStatus
  secretSet: Boolean!                  # 密钥仅配置时由调用方写入，永不回读
}

type WebhookTestResult {
  success: Boolean!
  statusCode: Int
  error: String
  durationMs: Int!
}

type NotificationSettings {
  preferences: NotificationPreferences!
  push: PushStatus!
  webhooks: [WebhookEndpoint!]!        # 本人用户级 + 当前工作区可见的工作区级
}

# ===== 查询 =====

extend type Query {
  "通知设置聚合（偏好 + 推送状态 + Webhook 列表；分支独立、按需查询）"
  notificationSettings: NotificationSettings!
}

# ===== 输入 =====

input PushSubscriptionKeysInput { p256dh: String!, auth: String! }

input RegisterPushSubscriptionInput {
  endpoint: String!
  keys: PushSubscriptionKeysInput!
  expirationTime: String               # 可空
}

input NotificationCategorySettingInput { category: NotificationCategory!, enabled: Boolean! }
input QuietHoursInput { enabled: Boolean!, startTime: String!, endTime: String!, timezone: String! }
input WebActiveSuppressionInput { mode: SuppressionMode!, delaySeconds: Int! }

input NotificationPreferencesInput {
  categories: [NotificationCategorySettingInput!]!   # 全量覆盖
  quietHours: QuietHoursInput!
  webActiveSuppression: WebActiveSuppressionInput!
}

input CreateWebhookEndpointInput {
  scope: WebhookScope!
  name: String!
  url: String!
  secret: String!                      # 6~128 字符，服务端加密保存
  eventCategories: [NotificationCategory!]!
}

input UpdateWebhookEndpointInput {
  name: String
  url: String
  secret: String                       # 传入即轮换（旧密钥即刻失效）
  eventCategories: [NotificationCategory!]
  enabled: Boolean
}

# ===== 变更 =====

extend type Mutation {
  "注册/更新浏览器推送订阅（endpoint 唯一；重复注册幂等覆盖；endpoint 已归属他人时**归属迁移**——同一浏览器端点仅属于当前登录并显式开启推送的用户）"
  registerPushSubscription(input: RegisterPushSubscriptionInput!): PushSubscriptionInfo!
  "注销推送订阅（按 endpoint 归属校验）"
  unregisterPushSubscription(endpoint: String!): Boolean!
  "向本人全部有效订阅发送测试推送"
  testPushNotification: Boolean!
  "全量更新通知偏好（事件开关 / 免打扰时段 / 在线抑制）"
  updateNotificationPreferences(input: NotificationPreferencesInput!): NotificationPreferences!
  "在线活跃心跳（页面可见 + SSE 连接时上报；visible=false 立即失效）"
  touchNotificationActivity(visible: Boolean!): Boolean!
  "创建 Webhook（用户级或工作区级；工作区级需当前工作区写权限）"
  createWebhookEndpoint(input: CreateWebhookEndpointInput!): WebhookEndpoint!
  updateWebhookEndpoint(id: ID!, input: UpdateWebhookEndpointInput!): WebhookEndpoint!
  deleteWebhookEndpoint(id: ID!): Boolean!
  "发送测试事件（即时验证连通性与验签载荷）"
  testWebhookEndpoint(id: ID!): WebhookTestResult!
}
```

### 3.2 Webhook 出站 HTTP 契约（`contracts/notification-webhook.md` 新增，本节为落文件唯一输入口径）

**请求**：`POST <用户配置 URL>`，`Content-Type: application/json`，`User-Agent: zag-notification/1`。

| 请求头 | 说明 |
|---|---|
| `X-ZAG-Signature-256` | `sha256=<hex>`，HMAC-SHA256(共享密钥, **原始请求体字节**)；接收方常量时间比较 |
| `X-ZAG-Event` | 事件类型：`todo.created` / `session.status` / `session.review.requested` |
| `X-ZAG-Delivery` | 投递标识 = `eventId`，接收方按此幂等去重 |

**请求体**（默认脱敏摘要 + Web 跳转链接；**不含代码正文、密钥、完整对话内容**）：

```json
{
  "eventId": "todo:665f…c21",
  "eventType": "todo.created",
  "category": "PERMISSION_REQUEST",
  "occurredAt": "2026-12-09T10:00:00.000Z",
  "tenantId": "…",
  "workspaceId": "…",
  "title": "权限审批待处理",
  "summary": "会话「修复登录缺陷」请求调用 Bash 工具的执行权限",
  "deepLink": "https://<host>/sessions/<sessionId>?focus=<todoId>",
  "data": {
    "sessionId": "…",
    "todoId": "…",
    "interactionId": null,
    "reviewId": null
  }
}
```

**响应与重试**：

- `2xx` = 投递成功；`10s` 超时；`3xx` **不跟随重定向**（记为失败，防 SSRF 经跳转绕过）。
- 失败按指数退避重试（1s / 5s / 30s / 2min，共 4 次尝试），超限该 delivery 入死信并停止。
- `410 Gone` = 接收方声明失效：自动**停用该 Webhook 配置**并记录原因（对齐 Push 订阅失效清理语义）。
- 接收方应按 `X-ZAG-Delivery` 幂等；签名覆盖原始字节，验签后方可信任载荷。

### 3.3 集成事件契约（内部入站事件）

入站三类事件（对外点分命名，对齐 `billing-events` 先例），由事件源服务调用 `NotificationEventPublisher.enqueue()`，**严禁各业务订阅器直接调外部渠道**：

| eventType | 事件源挂点（代码事实） | category 映射 | 确定性 eventId（幂等键） |
|---|---|---|---|
| `todo.created` | `TodoService` 统一发出（覆盖 `createPermissionTodo` / `createElicitationTodo` / `createHarnessLoginTodo` / `createWorkflowInterventionTodo` 四个创建点） | 按 `TodoItem.type` 映射 4 类待办类别 | `todo:<todoId>` |
| `session.status` | 会话终态/断连边沿（`session:status` 消费侧收敛点：完成 `idleEdge(promptCompleted)` / 失败 `error` / 断连 `disconnected`） | `SESSION_COMPLETED` / `SESSION_FAILED` / `SESSION_DISCONNECTED` | `session:<sessionId>:<status>:<statusSeq>`（`statusSeq` 由**发布源头**下发，见下） |
| `session.review.requested` | `SessionReviewService.createForMcp`（Review 挂起） | `SESSION_REVIEW_REQUESTED` | `review:<reviewId>` |

**事件信封**（Outbox `payload` 持久化形态）：`{ eventId, eventType, category, occurredAt, tenantId, workspaceId?, userId, title, summary, deepLink, data: { sessionId?, todoId?, interactionId?, reviewId? } }`。`summary` 在入站装配时即为脱敏摘要（隐私面最小化，源头不落敏感内容）。

**`session.status` 幂等键来源（多副本安全）**：`session:status` 是 Redis Pub/Sub 广播频道，多副本 `agent-api` 会同时收到同一条消息——**`statusSeq` 严禁由消费侧生成**。`controller-api` 是会话状态的唯一写方兼发布方，其在状态迁移写库时分配**会话内单调递增序号 `statusSeq`** 并随 `session:status` 信封下发（载荷扩展字段，容忍缺失，见 §3.4 消费口径）；所有副本直接按 `session:<sessionId>:<status>:<statusSeq>` 拼装 `eventId`，多副本撞同一唯一索引、仅首插者生效。**兜底**：滚动升级窗口内旧信封缺 `statusSeq` 时**跳过通知入站并记 `logger.warn`**（不生成不稳定键，宁漏勿重；窗口收敛后不存在该路径）。`todo.created`（`todo:<todoId>`）与 `session.review.requested`（`review:<reviewId>`）的幂等键直接来自落库主键（`TodoService` / `SessionReviewService` 先写库后发事件），天然跨副本稳定。

### 3.4 Redis Stream 契约（进程内唤醒）

- Stream：`notification:dispatch`；consumer group：`notification-workers`。
- 消息体：`{ outboxId, eventId }` + `_meta.traceparent`（沿用 `publishJson` 注入口径，消费者容忍 `_meta` 缺失）。
- 语义：**仅唤醒**（at-least-once），处理幂等以 Outbox `eventId` 唯一索引 + 认领租约为准；处理完成 `XACK`。

### 3.5 SSE / 前端事件（无新增）

既有用户级 SSE（`session_interaction` / `session_review_requested` 等）零变更；通知设置面板经 GraphQL 按需查询，不新增 SSE 事件。推送点击直达路由约定：`/sessions/:sessionId?focus=<todoId|reviewId>`（`focus` 锚点为前端路由语义，非新契约）。

### 3.6 错误码

| extensions.code | 场景 |
|---|---|
| `BAD_USER_INPUT` | 偏好 `HH:mm` 格式非法、`timezone` 非合法 IANA 名称、`delaySeconds` 超范围、Webhook `secret` 长度不合规、`endpoint` 非法 |
| `WEBHOOK_URL_FORBIDDEN` | SSRF 拦截：非 http(s)、环回/私有/链路本地/云元数据地址、URL 内嵌凭据、解析 IP 越界 |
| `WEBHOOK_ENDPOINT_NOT_FOUND` | Webhook 不存在或非本人/当前工作区可见 |
| `WEBHOOK_WRITE_FORBIDDEN` | 工作区级 Webhook 在只读工作区（全局工作区 `readOnly`）写入被拒 |
| `PUSH_SUBSCRIPTION_INVALID` | 订阅 `endpoint` / `keys` 缺失或格式非法 |
| `UNAUTHENTICATED` | 未登录（既有口径） |

### 3.7 鉴权与多租户边界

| 维度 | 口径 |
|---|---|
| 归属过滤 | 全部查询/变更经 `actorFilter(userId)`；`notificationoutbox` / `notificationpreferences` / `pushsubscriptions` 挂 `applyTenantScope`（`userId` + `tenantId`），新集合双注册 `models/tenant-isolation.test.ts` 与 `migrations` 的 `TENANT_ID_COLLECTIONS` |
| 推送订阅 | `endpoint` 全局唯一、归属注册用户；他人订阅不可见/不可注销；`unregisterPushSubscription` 仅按 `endpoint + userId` 删除；跨账号切换按 `endpoint` upsert **归属迁移**（端点归当前显式开启推送的用户，不撞 E11000） |
| 偏好 | 用户级唯一（`userId` 唯一索引），仅本人可读写；不挂 workspace-scope（同 `user-commit-setting` 用户级配置口径，租户隔离由 tenant-scope 承担） |
| Webhook | `scope=USER` 按 `userId` 归属（tenant-scope）；`scope=WORKSPACE` 按 `workspaceId` 归属，读对工作区成员可见、写需工作区写权限（复用 `applyWorkspaceScope` 的 `readOnly` 拒写规则）；**secret 密文仅服务端读写，GraphQL 永不回读**（`secretSet: Boolean!`） |
| Outbox 读 | 不提供面向用户的 Outbox 查询（隐私面最小化）；投递结果仅经 Webhook 面板的 `lastDelivery*` 摘要字段暴露 |
| 载荷脱敏 | 事件载荷在入站装配即脱敏（无代码正文/密钥/完整对话）；日志脱敏遵循 `contracts/observability.md` `REDACT_PATHS`（签名头、secret、VAPID 私钥、Authorization 一律脱敏） |
| 隔离测试 | 新集合纳入既有 `tenant-isolation.test.ts` 断言（`tenantId` 注入/写入补齐） |

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### notificationoutbox（NotificationOutbox）— 新增聚合

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| eventId | String | 必填，**unique**（`uniq_notification_outbox_event_id`） | 事件幂等键（§3.3 确定性命名）；重复入站撞 E11000 回读忽略 |
| tenantId | ObjectId | 必填，index | 租户（tenant-scope 注入） |
| workspaceId | ObjectId | 可空 | 事件归属工作区（Webhook 工作区级匹配用） |
| userId | ObjectId | 必填，index | 接收用户 |
| eventType | String | 必填 | `todo.created` / `session.status` / `session.review.requested` |
| category | String | 必填 | `NotificationCategory` 8 值（偏好过滤粒度） |
| payload | Object | 必填 | 事件信封（§3.3，入站即脱敏） |
| status | String | 默认 `PENDING` | **聚合投递状态**：`PENDING`（存在未终态 delivery）/ `DELIVERED`（全部 delivery 终态且无死信）/ `DEAD_LETTER`（存在死信 delivery） |
| attempts | Number | 默认 0 | 已执行投递轮次（聚合） |
| nextRetryAt | Date | 必填，index | 最近待重试时间（= 未终态 delivery 的 `nextRetryAt` 最小值，调度游标） |
| deliveries | [Subdoc] | 默认 [] | 渠道投递子记录（见下） |
| claimedAt / claimedBy | Date / String | 可空 | 处理认领租约（对标 `billingoutbox`；租约超时可被其他 Worker 重认领，多副本安全） |
| createdAt / updatedAt | Date | timestamps | — |

**`deliveries[]` 子记录**：

| 字段 | 类型 | 说明 |
|---|---|---|
| channel | String | `WEB_PUSH` / `WEBHOOK`（预留 `SLACK` / `FEISHU`） |
| targetId | ObjectId | 目标（`PushSubscription._id` 或 `WebhookEndpoint._id`） |
| status | String | `PENDING` / `DELIVERED` / `FAILED`（可重试中间态）/ `SKIPPED`（终态：偏好关闭、免打扰放弃、在线抑制消解、订阅失效清理）/ `DEAD_LETTER`（终态：重试超限） |
| attempts | Number | 该渠道尝试次数 |
| nextRetryAt | Date | 该渠道下次投递时间（退避 1s / 5s / 30s / 2min） |
| lastError | String | 末次失败原因（脱敏后短文本） |
| deliveredAt | Date | 成功时间 |

- **索引**：`eventId` unique；`{ userId: 1, createdAt: -1 }`；`{ status: 1, nextRetryAt: 1 }`（调度扫描）。
- **写方唯一**：agent-api（`NotificationEventPublisher` / `NotificationWorker`）；渠道适配器不直写。
- **TTL**：`createdAt` TTL `expireAfterSeconds: 2_592_000`（30 天保留后自动清理，死信在此窗口内可排查）。
- **不含敏感内容**：`payload` 仅为脱敏摘要 + 深链 + 引用 id（隐私面最小化，同 `SessionCheckpoint` 不落代码口径）。

#### notificationpreferences（NotificationPreferences）— 新增聚合

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| userId | ObjectId | 必填，**unique**（`uniq_notification_preferences_user`） | 本人唯一 |
| tenantId | ObjectId | 必填 | tenant-scope |
| categories | [{category, enabled}] | 默认 8 类全开 | 事件类型开关（全量覆盖式更新） |
| quietHours | {enabled: false, startTime: "22:00", endTime: "08:00", timezone: "Asia/Shanghai"} | 嵌套 | 免打扰时段（`HH:mm`，支持跨零点）；`timezone` 为 IANA 时区（服务端校验合法 IANA 名称，非法 `BAD_USER_INPUT`），服务端按此判定时段 |
| webActiveSuppression | {mode: "DELAY", delaySeconds: 60} | 嵌套 | Web 活跃抑制（`OFF`/`DELAY`/`SUPPRESS`） |
| createdAt / updatedAt | Date | timestamps | — |

- 无文档时按默认值行为（8 类全开、免打扰关、抑制 DELAY）；缺失嵌套对象按 Mongoose 空对象物化口径补字段 resolver 归一化（backend-rules 陷阱条目）。

#### pushsubscriptions（PushSubscription）— 新增聚合

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| endpoint | String | 必填，**unique**（`uniq_push_subscription_endpoint`） | 浏览器推送订阅端点；按 endpoint upsert（幂等覆盖 + 跨账号归属迁移，见下） |
| userId | ObjectId | 必填，index | 归属用户 |
| tenantId | ObjectId | 必填 | tenant-scope |
| keys | {p256dh, auth} | 必填 | Web Push 加密密钥对 |
| expirationTime | Date | 可空 | 订阅过期时间（浏览器提供） |
| userAgent | String | 可空 | 设备标识（展示用） |
| lastUsedAt | Date | 可空 | 最近投递时间（失效清理与展示） |
| createdAt / updatedAt | Date | timestamps | — |

- 收到 `404/410 Gone` 时**静默删除**该订阅（不计失败、不重试，记 debug 日志）。
- **归属迁移（跨账号切换）**：按 `endpoint` upsert——同一浏览器切换登录账号后注册（如账号 B）**不撞 E11000**，而是覆盖归属 `userId`/`tenantId`/`keys` 至当前用户并记 `logger.warn`（端点属设备级资源，归当前显式开启推送的用户；原用户不再收到推送，其 `unregisterPushSubscription` 因 `{endpoint, userId}` 不匹配天然 no-op）。

#### webhookendpoints（WebhookEndpoint）— 新增聚合

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| scope | String | 必填 | `USER` / `WORKSPACE` |
| userId | ObjectId | 条件必填 | `scope=USER` 时必填（tenant-scope 归属键） |
| workspaceId | ObjectId | 条件必填 | `scope=WORKSPACE` 时必填（工作区可见性键） |
| tenantId | ObjectId | 必填 | tenant-scope |
| name | String | 必填 | 展示名 |
| url | String | 必填 | 回调地址（SSRF 校验在写入与每次发送前执行） |
| secretEncrypted | {iv, ciphertext, tag} | 必填 | AES-256-GCM 密文（`crypto.ts`，`CREDENTIAL_ENCRYPTION_KEY`）；**永不回读明文** |
| eventCategories | [String] | 必填 | 订阅的通知类别（空数组语义：拒绝创建） |
| enabled | Boolean | 默认 true | 停用即不再投递（`410 Gone` 自动停用） |
| lastDeliveryAt / lastDeliveryStatus | Date / String | 可空 | 最近投递结果（面板展示） |
| createdAt / updatedAt | Date | timestamps | — |

- **索引**：`{ scope: 1, userId: 1 }`、`{ scope: 1, workspaceId: 1 }`（列表与匹配）；不设唯一 URL（允许重复地址不同密钥）。
- **归属插件**：挂 `applyTenantScope`（租户隔离）；工作区级写权限校验在 Service 层按 `applyWorkspaceScope` 的 `readOnly` 拒写规则执行。

### 4.2 缓存与消息（Redis / Stream）

| 项 | 口径 |
|---|---|
| Redis Stream `notification:dispatch` | 投递唤醒队列（consumer group `notification-workers`）；消息 `{outboxId, eventId}` + `_meta.traceparent`；at-least-once，处理幂等靠 Outbox 唯一索引 + 认领租约；消费后 `XACK` |
| Redis `notification:presence:{userId}` | 页面可见活跃标记（String 'v'，TTL 60s）；前端**仅在 SSE 已连且页面可见时** `touchNotificationActivity(visible: true)` 周期刷新、`visible=false` / SSE 断开 / `pagehide` 立即 DEL |
| Redis `notification:sse:{userId}` | **SSE 活跃标记（跨副本收敛）**：`session-sse.ts` 用户级连接建立时 SET（TTL 60s），既有 30s 服务端心跳顺带续约，最后一个连接断开时 DEL；**替代本进程 `userConnections` 内存表**作为抑制判定输入（多副本下 Worker 在任意 Pod 判定结果一致） |
| 无其它缓存 | 偏好/订阅/Webhook 配置一律读库（量小、强一致、修改即时生效） |

- **Web 活跃抑制判定 = `notification:presence:{userId}` 存在 且 `notification:sse:{userId}` 存在**（双 Redis 键，无状态跨副本一致；任一键缺失/过期即视为离席）。

## 5. 核心机制设计（仅设计，不含实施步骤）

### 5.1 事件接入与幂等

- 三个事件源挂点（`TodoService` 创建待办后 / 会话状态边沿终态 / `SessionReviewService.createForMcp`）只调 `NotificationEventPublisher.enqueue(event)`；`enqueue` 为 fire-and-forget 旁路：**任何异常仅记 `logger.error({ err, eventId }, …)` 并吞掉，绝不影响主流程**（审批、会话、评审链路零回归）。
- `eventId` 确定性生成（§3.3）：`todo.created` / `session.review.requested` 取落库主键、`session.status` 取发布源头 `controller-api` 下发的 `statusSeq`，**任何副本/任何重复消费拼出同一 `eventId`**；重复产生（同态重复快照、待办幂等 upsert 回读、多副本广播）撞 `eventId` 唯一索引即忽略，天然满足「重复事件不重复发送」。
- 事件信封在入站装配即完成脱敏与深链生成（`deepLink` 指向 `/sessions/:id?focus=…`），下游渠道零业务语义、只搬运信封。

### 5.2 投递调度、重试与死信

- **扇出**：Worker 认领事件单后按用户偏好与渠道配置生成 `deliveries[]`（每个「渠道 × 目标」一条：本人全部有效 Push 订阅、命中类别的 Webhook）。
- **认领租约**：处理前 `findOneAndUpdate` 置 `claimedAt/claimedBy`（租约 TTL ~60s，超时可重认领）——多副本部署安全，替代 `interrupt-retry-scheduler` 的单实例约束。
- **唤醒 + 兜底**：`enqueue` 后 `XADD` 唤醒；Worker `XREADGROUP` 消费（批次处理 + 批次 span）；另有 30s tick 扫描 `{status: PENDING, nextRetryAt ≤ now}` 补投（Redis Stream 丢失/积压时 Mongo 事实源兜底，**Stream 只是唤醒通道**）。
- **重试**：delivery 失败按 1s / 5s / 30s / 2min 退避重排 `nextRetryAt`；第 4 次仍失败 → `DEAD_LETTER`（终态，记 `lastError`）；`SKIPPED` 为「合法不投」终态（偏好关闭 / 免打扰放弃 / 抑制消解 / 订阅失效）。
- **聚合状态收敛**：全部 delivery 终态后收敛事件单——无死信 → `DELIVERED`；存在死信 → `DEAD_LETTER`（`attempts` 记聚合轮次）。
- **失败分类**（Adapter 返回 `DeliveryOutcome`）：`DELIVERED` / `FAILED`（可重试：网络错误、超时、5xx、429）/ `SKIPPED`（终态：Push `404/410`、偏好关闭、消解）；分类错误代价不对称——**不确定按可重试**，死信兜底。

### 5.3 渠道适配器（NotificationChannelAdapter）

```mermaid
classDiagram
    class NotificationChannelAdapter {
        <<interface>>
        +channel: NotificationChannelKind
        +send(event, recipientConfig) DeliveryOutcome
    }
    class WebPushChannelAdapter {
        +send() — web-push VAPID 加密推送
        404/410 → 清订阅 + SKIPPED
    }
    class WebhookChannelAdapter {
        +send() — HMAC 签名 + SSRF 校验外发
        410 → 停用配置 + SKIPPED
    }
    NotificationChannelAdapter <|.. WebPushChannelAdapter
    NotificationChannelAdapter <|.. WebhookChannelAdapter
```

- **Web Push**：`web-push` 以 VAPID 公私钥（环境变量）加密发送；载荷 `{eventId, category, title, body, url, …}`（≤ 4KB）；`urgency` 按类别（交互类 high、状态类 normal）；`TTL` 按类别时效（交互类 ≤ 对应超时窗口，状态类 300s）。
- **Webhook**：发送前复检 URL 安全（§5.5）→ 解密 secret → 计算 HMAC-SHA256 → `undici` fetch（10s 超时、`redirect: 'manual'`）；载荷即 §3.2 脱敏信封。
- **扩展位**：Slack / 飞书（#579）实现同一接口即可挂入扇出，底座零改动。

### 5.4 偏好、免打扰与 Web 活跃抑制

- **事件开关**：`category` 关闭 → 对应 delivery 直接 `SKIPPED`（原因 `preference-off`）；站内待办与 SSE 不受影响。
- **免打扰时段**：命中时段的**人对渠道**（`WEB_PUSH` 及后续 IM）delivery 排期顺延至时段结束再投；出时段投递前若事件已「消解」（§下）或已过时效窗口（审批 15min / 提问 30min / 状态类 5min）→ `SKIPPED`（原因 `quiet-hours-expired`）。Webhook **不受免打扰影响**（系统集成通道）。
- **Web 活跃抑制**：派发时判定「`notification:presence:{userId}`（页面可见）**且** `notification:sse:{userId}`（SSE 活跃）双 Redis 键存在」——**判定完全无状态、跨副本一致**（SSE 活跃态由 `session-sse.ts` 建连/心跳续约/断连收敛到 Redis，Worker 不读任何本进程内存连接表，多副本 Pod 判定结果一致）；`mode=DELAY`（默认）把人对渠道 delivery 顺延 `delaySeconds` 后重投，投递前复查「消解」；`mode=SUPPRESS` 直接 `SKIPPED`（原因 `web-active`）；`mode=OFF` 不抑制。**消解判定**：对应 `TodoItem.resolution != null`（已响应/已读）、`SessionInteraction` 非 PENDING、`SessionReview` 非 PENDING、或事件单对应引用已删除。Webhook 不受抑制（同上）。
- 偏好读取时机为**派发时刻**（不做事件时刻快照）：用户改偏好即时生效（PRD 口径）。

### 5.5 Webhook SSRF 防护

写入（create/update）与**每次发送前**双重校验：

1. 仅 `http:` / `https:`；URL 内嵌凭据（`user:pass@`）拒绝；端口不限但仅默认端口推荐（面板提示）。
2. 主机名拒绝 `localhost` / `*.localhost` / `*.internal` / 纯数字 IP 段非法格式。
3. **DNS 解析后逐 IP 校验**：环回（`127.0.0.0/8`、`::1`）、私有（RFC1918、`fc00::/7`）、链路本地（`169.254.0.0/16`、`fe80::/10`）、云元数据（`169.254.169.254`）、组播/保留段一律拒绝；连接目标 IP 与校验结果绑定（自定义 `lookup` 钩子，**防 DNS rebinding**：解析-校验-连接原子化）。
4. `redirect: 'manual'`：3xx 一律记失败，不跟随跳转（防经跳转绕过校验）。
5. 命中拦截 → 写入期 `WEBHOOK_URL_FORBIDDEN` 拒绝；发送期记 `lastError` 并 `FAILED`（持续命中不重试收敛为 `DEAD_LETTER` 前先按退避，防止配置修复后无法恢复——设计上发送期 SSRF 拦截按 `FAILED` 可重试处理，管理员/用户修复地址后恢复）。

### 5.6 PWA 与 Service Worker 交互模型（设计口径）

- `manifest.webmanifest`：`name` / `short_name` / `start_url: "/"` / `display: "standalone"` / 主题色与背景色对齐 UI/UX 设计规范（OKLCH 语义 Token 的导出值）/ 图标集（192、512、maskable）。
- `sw.js`：`push` 事件解析载荷 → `showNotification`（含深链 data）；`notificationclick` → `clients.openWindow`/`focus` 已有窗口并导航 `/sessions/:id?focus=<ref>`，聚焦对应审批/待办卡片（`focus` 锚点由会话页滚动+高亮处理）；`notificationclose` 不做事。
- 注册：应用启动时注册（幂等），订阅注册/注销与「通知设置」开关联动（`registerPushSubscription` / `unregisterPushSubscription`）；订阅前经 `notificationSettings.push.vapidPublicKey` 获取 `applicationServerKey`，为 `null`（服务端未配置 VAPID）时禁用推送开关并展示「服务端未配置 Web Push」降级提示；SW 更新采用标准 skipWaiting/clients.claim 策略，避免旧 SW 卡住推送。
- iOS 约束（PRD 异常口径）：推送依赖「添加到主屏幕」；未安装时开启入口展示引导说明。

### 5.7 前端交互模型（设计口径）

- 设置页新增「通知设置」分区（`components/settings/NotificationSection`），遵循 `ui-ux-standards.md`：分区卡片（`--card` 表面层级）、语义状态色（`--success` 开启 / `--muted` 关闭）、字号底线（≥12px）、破坏性操作（删除 Webhook、重置密钥）二次确认。
- 分区内容：推送开关（含能力检测与授权引导）、「发送测试通知」、8 类事件开关列表、免打扰时段（HH:mm 双输入）与在线抑制模式选择、Webhook 列表（名称/地址/订阅类别/启用态/最近投递结果）与新建/编辑弹窗（URL、密钥、类别多选、作用域）、「发送测试事件」。
- 数据面：`notificationSettings` 聚合一次拉取（分支独立降级，对齐 `settingsOverview` 范式）；表单保存后就地生效并 Toast 反馈；防「轮询卸载丢输入」（本期无轮询，静态拉取）。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| 1 | Outbox 形态 | 事件单 + `deliveries[]` 子记录 | 每「渠道×目标」独立行 | **A** | `eventId` 唯一索引一处承载幂等语义（Issue 字段口径），渠道级独立重试/死信互不干扰；聚合展示简单 |
| 2 | 调度通道 | Redis Stream（Issue 约束）+ Mongo 事实源兜底扫描 | 纯 Pub/Sub | **A** | Issue 明确 Redis Stream + 后台 Worker；Stream 仅作唤醒、Mongo `nextRetryAt` 扫描兜底，丢消息不丢投递；对标 `billingoutbox` 可靠投递先例（不引入 RabbitMQ——计费专用） |
| 3 | 多副本安全 | 认领租约（`claimedAt/claimedBy`） | 单实例约束 | **A** | 规避 `interrupt-retry-scheduler` 已知的「多副本重复执行」陷阱；`billingoutbox` 租约机制现成可对标 |
| 4 | Web Push 实现 | `web-push` 库 | 自实现 VAPID/JWE | **A** | RFC 8030/8291/8292 加密链路复杂，成熟库唯一合理选择 |
| 5 | PWA 构建 | 手写 `manifest.webmanifest` + `sw.js` | vite-plugin-pwa / workbox | **A** | 需求仅 `push`/`notificationclick` 两处理器，手写可控、零新构建链依赖；`public/` 现状无 PWA 基建，避免引入构建插件耦合 |
| 6 | Webhook secret 加密 | 复用 `crypto.ts` + `CREDENTIAL_ENCRYPTION_KEY` | 新增密钥体系 | **A** | Issue 指定复用；AES-256-GCM 现成、admin-api 同构先例 |
| 7 | 事件命名 | 对外点分（`todo.created`） | SSE 下划线 / 频道冒号 | **A** | 对齐 `billing-events` 对外事件先例；三套命名体系各归其位（内部频道冒号、SSE 下划线、对外点分） |
| 8 | 偏好粒度 | 8 类 `NotificationCategory` | 仅 3 类 `eventType` | **A** | PRD 要求按「权限审批/提问/…」逐项开关；投递事件仍为 3 类 `eventType`，类别作 payload 维度 |
| 9 | 抑制与免打扰作用面 | 仅人对渠道（Push/后续 IM） | 全渠道含 Webhook | **A** | Webhook 是系统集成通道，抑制会造成集成方丢事件；PRD 已固化该口径 |
| 10 | 在线判定 | 双 Redis 键（`notification:presence` + `notification:sse`，跨副本无状态一致） | 本进程 SSE 连接表 | **A** | SSE 连接不代表页面可见（后台标签页），且连接表在 Pod A 内存、Worker 可能在 Pod B 认领执行——双 Redis 键对齐 PRD「有活跃实时连接且页面可见」语义且多副本判定一致 |
| 11 | `session.status` 幂等键来源 | 发布源头 `controller-api` 下发会话内单调 `statusSeq` | 消费侧（agent-api 副本）本地生成单调序 | **A** | `session:status` 为广播频道，多副本各自生成序号会产生不同 `eventId` 击穿唯一索引（评审阻塞项）；`controller-api` 是会话状态唯一写方兼发布方，源头序号跨副本稳定，缺字段跳过入站宁漏勿重 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `web-push` npm 包（agent-api 新增） | Web Push 发送；VAPID 密钥经环境变量 |
| 依赖 | 既有 `services/crypto.ts` / `CREDENTIAL_ENCRYPTION_KEY` | Webhook secret 加密；缺失时 Webhook 创建 fail-fast 报错（同 valut 口径） |
| 依赖 | 既有 `session-sse.ts` 用户连接表 | 在线抑制判定输入（只读，不改 SSE 链路） |
| 依赖 | Redis（ioredis）Stream 能力 | `XADD`/`XREADGROUP`/`XACK`；Redis 版本 ≥ 5（Stream 基线） |
| 约束 | 严禁业务订阅器直连外部渠道 | 唯一入口 `NotificationEventPublisher.enqueue` |
| 约束 | 通道异常不影响主会话链路 | `enqueue` 与投递全程旁路、异常吞掉记日志 |
| 约束 | 同一事件不重复发送 | `eventId` 唯一索引 + 认领租约 + delivery 终态收敛 |
| 约束 | VAPID / secret / 签名头禁止入日志 | `contracts/observability.md` REDACT 口径 |
| 约束 | Slack / 飞书（#579）本期零实现 | 仅保留 Adapter 接口扩展位 |

## 7. 非功能需求

### 7.1 性能

- 事件入站 `enqueue` 为 O(1) 旁路写（Mongo insert + XADD），不拖慢消息发送、审批响应与会话状态流转。
- 离席送达端到端 ≤ 3 秒（PRD）：Stream 唤醒近实时；兜底扫描 30s tick 仅兜底路径。
- Worker 批量消费有界（每批 ≤ 50 条），单渠道发送超时 10s 熔断，避免慢渠道拖垮批次。
- `notificationSettings` 聚合查询为一次性按需拉取（无轮询）。

### 7.2 安全

- **SSRF**：§5.5 双重校验（写入 + 每次发送）、DNS 解析绑定、禁跳转。
- **数据最小化**：payload 仅脱敏摘要 + 深链 + 引用 id；Outbox 无用户查询面；secret 密文永不出服务端。
- **完整性/认证**：HMAC-SHA256 签名覆盖原始字节 + `X-ZAG-Delivery` 幂等键；Push 载荷经 VAPID/ECDH 加密链路。
- **隔离**：tenant-scope + actorFilter 全覆盖，跨用户/跨租户不可见不可操作；工作区级 Webhook 只读工作区拒写。
- **密钥轮换**：Webhook `update secret` 即轮换（旧密钥即刻失效）；VAPID 私钥仅环境变量下发。

### 7.3 可观测性

- **日志**（pino 单行 JSON，`contracts/observability.md` 字段字典）：`component` 取 `notification-outbox` / `notification-worker` / `notification-push` / `notification-webhook`；投递生命周期 `info`（一次投递至多一条）、高频细节 `debug`、失败 `logger.error({ err, eventId, channel }, …)`；字段含 `eventId` / `userId` / `tenantId` / `channel` / `attempts` / `durationMs`。
- **追踪**：入站 `enqueue` 开 span 并把 `traceparent` 注入 Stream 消息（`publishJson` 口径）；Worker 按批次开一个 span + `messaging.batch.message_count` 属性（高频通道不逐条开 span）；Webhook 外发开出站 span（HTTP client 自动埋点承接）。
- **指标口径**（导出随既有 OTel 体系）：投递成功/失败/跳过/死信计数、投递延迟（`occurredAt → deliveredAt`）、重试次数分布、Webhook 端点最近结果（面板已暴露 `lastDelivery*`）。
- **脱敏**：签名头、secret、VAPID 私钥、`Authorization` 一律走 `REDACT_PATHS`；请求体/headers 不入日志。

## 8. 项目结构（模块落位）

```
servers/agent-api/src/
├── models/            notification-outbox.ts / notification-preferences.ts /
│                      push-subscription.ts / webhook-endpoint.ts
├── services/          notification/（event-publisher / outbox-service / worker /
│                      preferences-service / channel-adapter / web-push-adapter /
│                      webhook-adapter / webhook-security / presence）
├── graphql/schemas/   notification.ts（+ 契约双写一致性测试）
apps/agent-web/
├── public/            manifest.webmanifest / sw.js / icons（PWA 图标集）
├── src/components/settings/NotificationSection/（推送开关、偏好、免打扰、Webhook 面板）
contracts/             notification.graphql / notification-webhook.md（下游按 §3 落文件）
docs/knowledges/domain/D0-渠道集成/（00-上下文概览 / 01-聚合与实体）
```

## 9. 测试策略（设计维度，不含测试矩阵——下游「实现方案」节点拆解）

按 TDD 红-绿-重构覆盖以下行为维度（Issue 验收点对齐）：

- **Outbox 幂等去重**：同 `eventId` 重复入站仅一单、仅投递一次（含 `session:status` 多副本广播同 `statusSeq`、同态重复快照、待办幂等 upsert 回读场景；缺 `statusSeq` 旧信封跳过入站）。
- **重试与死信**：退避节奏（1s/5s/30s/2min）、第 4 次失败入死信、聚合状态收敛（`DELIVERED`/`DEAD_LETTER`）、认领租约并发安全（多 Worker 不双发）。
- **SSRF 拦截**：环回/私有/链路本地/元数据地址、`localhost` 域名、URL 内嵌凭据、DNS rebinding（解析绑定）、3xx 跳转不跟随。
- **Web Push 失效清理**：`404/410` 静默删除订阅、不计失败不重试；订阅注册幂等覆盖与跨账号归属迁移（同 endpoint 切换账号不撞 E11000、归属收敛当前用户）。
- **偏好与抑制**：事件开关跳过、免打扰顺延与过期放弃（含 `timezone` 判定）、Web 活跃抑制 DELAY/SUPPRESS 与消解判定（双 Redis 键跨副本一致）、Webhook 不受抑制/免打扰影响。
- **前端**：通知偏好与 Webhook 面板交互（L2 Vitest Browser Mode：表单校验、授权引导态、防输入丢失）、SW 注册与 `notificationclick` 路由聚焦（L2）、`graphql:check` 契约防线（L1）。
- **集成/E2E**（分层归属 L3/L4，串行口径见 `frontend-testing-architecture.md`）：权限审批离席 → 3 秒推送 → 点击直达会话黄金路径；Webhook 验签端到端（测试事件 → fake 接收方验签断言）。

## 10. 验收标准

- [ ] `NotificationOutbox` 与 `NotificationChannelAdapter` 稳定运行：通道异常不影响主会话链路，重复事件不重复发送，重试与死信行为符合设计。
- [ ] 浏览器切走/关闭标签页后，权限审批/提问/长任务完成 3 秒内收到 Browser Web Push，点击直达对应会话并聚焦卡片。
- [ ] `agent-web` 具备完整 PWA `manifest.webmanifest` 与 Service Worker，支持移动端添加到主屏幕。
- [ ] 通用 Webhook HMAC-SHA256 验签、SSRF 防护、默认脱敏摘要全部生效（含测试事件与投递结果面板）。
- [ ] 偏好（事件开关/免打扰/在线抑制）即时生效且按用户隔离；Webhook 不受抑制与免打扰影响。
- [ ] 技术方案评审通过；`contracts/notification.graphql` 与 `contracts/notification-webhook.md` 按 §3 落文件并通过契约双写一致性测试；领域模型已同步（`docs/knowledges/domain`）。
- [ ] 单测覆盖达标（≥80%）、API 集成测试与 E2E 黄金路径通过（下游「实现方案」节点拆解执行）。

## 11. 相关文档

- 关联 PRD：`docs/product/draft/20261209-notification-outbox.md`
- 需求 Issue：[#723](https://github.com/Deliay/z-agent-gear/issues/723) / [#718 父方案](https://github.com/Deliay/z-agent-gear/issues/718) / [#616](https://github.com/Deliay/z-agent-gear/issues/616) / [#579 Slack 集成方案](https://github.com/Deliay/z-agent-gear/issues/579)
- 开发规范：`docs/engineering/common-rules.md` / `backend-rules.md` / `frontend-rules.md` / `ui-ux-standards.md` / `frontend-testing-architecture.md`
- 领域模型：`docs/knowledges/domain/D0-渠道集成/`、`50-会话与交互/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 契约参考：`contracts/observability.md`（日志脱敏口径）、`contracts/billing-events.asyncapi.yaml`（outbox 可靠投递先例）、`contracts/event-callback.openapi.yaml`（验签头约定先例）
