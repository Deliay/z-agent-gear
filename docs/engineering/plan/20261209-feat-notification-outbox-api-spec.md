---
description: 统一通知底座（#723）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖三类事件入站与幂等（API-NT1~5）、可靠性（API-NT6~9）、Web Push 订阅与失效清理（API-NT10~13）、Webhook 签名/脱敏/SSRF/410（API-NT14~19）、偏好与免打扰/在线抑制/消解/presence/隔离（API-NT20~27）、零回归（API-NT28）
type: Permanent
---

# 统一通知底座（NotificationOutbox）+ Web Push + Webhook - API 集成测试 Spec（spec-notification-outbox-api）

**功能名称**: 统一多渠道通知（Issue #723）
**关联 PRD**: [[../../product/draft/20261209-notification-outbox.md]]
**关联实现计划**: [[20261209-feat-notification-outbox.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-notification-outbox`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/D0-渠道集成/00-上下文概览.md`、`01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md`）

> 本 spec 是 [[20261209-feat-notification-outbox.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/notification-{outbox,channels,settings}.test.ts` 落地全部用例（测试基建见 §2.3 与实现计划 §3.5）。
> 契约口径以 [[../proposals/20261209-feat-notification-outbox.md]] §3 与 `contracts/notification.graphql` / `contracts/notification-webhook.md` 为准（错误码、枚举取值与文案**逐字**断言；`PushStatus.vapidPublicKey`、`QuietHours.timezone`、`session:status.statusSeq` 为 PR #738 已批准口径）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 事件入站与幂等 | fake controller 触发权限/提问/Harness 登录/工作流介入；`acp:prompt:complete` 触发会话终态；MCP `createReview` 触发评审挂起 → `notificationoutbox` 文档 + Redis Stream | 功能点 1（统一底座） |
| 可靠性 | 渠道失败/超时/重试/死信/聚合状态/认领租约/tick 兜底/索引 | 功能点 1 |
| Web Push | GraphQL 注册/注销/测试 + fake Push 接收方（真实 web-push 加密链路）+ 404/410 清理 + endpoint 归属迁移 | 功能点 2、4 |
| Webhook | GraphQL CRUD/测试 + fake 接收方（HMAC 验签、原始字节、头字段、脱敏载荷）+ SSRF 拦截 + 3xx/410 | 功能点 5、4 |
| 偏好与抑制 | `notificationSettings` / `updateNotificationPreferences` / `touchNotificationActivity` + 事件开关 / 免打扰（时区）/ 在线抑制（双 Redis 键）/ 消解 | 功能点 4 |
| 隔离与鉴权 | 归属/租户隔离、工作区级 Webhook 可见性与只读拒写、未登录 | 功能点 1、4、5 |
| 既有回归面 | SSE 站内提醒（permission/elicitation/harness_login/session_review）与待办链路零回归 | PRD §4.3 |

### 1.2 不在本 spec 范围

- 前端 UI（推送开关授权引导、偏好表单、Webhook 弹窗、PWA 安装提示）——由 `apps/agent-web` unit/browser（T-NTF\*/T-NTFB\*）与 E2E-NT1 覆盖。
- `web-push` 加解密算法与 VAPID JWT 细节——库内行为；本 spec 断言到「fake 接收方收到请求 + 适配器响应分类」。
- `quiet-hours.ts` / `webhook-security.ts` 纯函数边界（跨零点全组合、IP 网段全枚举、DNS rebinding 构造）——单测 T-NTS5/T-NTH4~5 覆盖；本 spec 覆盖端到端可观测分支（含 `WEBHOOK_SSRF_ALLOWLIST` 放行/拒绝的精确 `host:port` 口径，API-NT16）。
- 真实推送服务（FCM/APNs/Mozilla）到达与真机「添加到主屏幕」——上线冒烟（实现计划 §7.1）。
- 通知历史收件箱、Slack/飞书渠道、免打扰补发队列展示（提案 §1.3 范围外）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
CREDENTIAL_ENCRYPTION_KEY=<64-hex> \
pnpm --dir tests/api test -- run src/agent-api/notification-outbox.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`notificationSettings` 与 9 个 Mutation） |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与 `acp:*` 事件驱动（触发待办/会话状态） |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户（缺省整套显式报错，`front-users.ts:69-74`） |
| `MONGODB_URI` | **核心用例必需** | `notificationoutbox` / `notificationpreferences` / `pushsubscriptions` / `webhookendpoints` 直写与断言；`sessions.statusSeq` 回读；缺省时 DB 依赖用例显式 skip 并标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | **核心用例必需** | `notification:dispatch` Stream（`readStreamEntries` 基于 `XREVRANGE`/`XRANGE`，见 §2.3）、`notification:presence:*`/`notification:sse:*` 键、`watchRedis`（仅 Pub/Sub 的 `session:status`） |
| `CREDENTIAL_ENCRYPTION_KEY` | **Webhook 用例必需** | Webhook secret 加解密；缺省服务端创建 Webhook 失败 |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | **Push 用例必需** | 由 Aspire 参数注入 agent-api（实现计划 §7.4）；未注入时 API-NT10 只断言 `vapidPublicKey=null` 分支，API-NT11~13 显式 skip 并标注「(需 VAPID)」 |
| `WEBHOOK_SSRF_ALLOWLIST`（agent-api 启动侧） | **Webhook 用例必需** | 必须含 `127.0.0.1:18080,127.0.0.1:18081`（fake 接收方固定端口，实现计划 D23）；仅非生产生效；未配置时所有「正常路径」Webhook 用例会被 SSRF 拦截而失败（API-NT16 例外） |
| — | — | 无 GitHub/K8s/HARNESS_ENABLED/计费依赖；除上述 VAPID 与 SSRF 白名单外无其它新增运行期开关（实现计划 D16） |

### 2.3 fake 接收方与 helpers（`tests/api/src/agent-api/notification-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `startWebhookReceiver(options)` | `node:http` 监听 `127.0.0.1` 的**固定端口 18080**（跳转目标用 18081，端口占用时显式失败而非随机回退）；与 `WEBHOOK_SSRF_ALLOWLIST` 精确匹配；记录每次请求的 `rawBody: Buffer` + headers；可配 `status`（200/302/410/500）、`delayMs`、`redirectTo`；暴露 `requests[]`、`url`、`close()` | API-NT14~19 |
| `verifySignature(secret, rawBody, header)` | 常量时间比较 `sha256=<hex>` | 签名正确性与原始字节口径 |
| `startPushReceiver(options)` | HTTP 端点（`http://127.0.0.1:{port}/push/{id}`，Push endpoint **不经过 SSRF 校验**，端口可随机），可配 `status`（201/410/500）；记录请求头（`Authorization`/`TTL`/`Urgency`/`Content-Encoding`）与 body 长度 | API-NT12/13；真实 `web-push` 加密链路（D6） |
| `makePushSubscription(receiverUrl)` | `webpush.generateRequestDetails` 或测试内固定 `p256dh/auth`（由 `web-push` 生成合法密钥对）构造 `RegisterPushSubscriptionInput` | 订阅注册/迁移 |
| `seedTodo / seedOutbox / seedWebhook / seedSubscription / seedPreferences` | Mongo 直写（含 `tenantId` 显式、`personalGlobalWorkspaceId` 先例） | 权限关闭/免打扰/抑制/消解/恶意 URL 构造 |
| `setDue({outboxId, deliveryTargetId?, msAgo})` | 直改 `nextRetryAt`/`deliveries.$.nextRetryAt` 为过去时刻 | 免等待 1s/5s/30s/2min 真实退避（D6） |
| `readStreamEntries(streamKey, { fromId })` | **Stream 专用**：动作前用 `XREVRANGE <key> + - COUNT 1` 记录末条 id，动作后 `XRANGE <key> <fromId> +` 读取并按 id 过滤掉 `<= fromId` 的旧条目；不得用 Pub/Sub `SUBSCRIBE`（对 Stream 键收不到消息） | API-NT1（`notification:dispatch` 唤醒） |
| `watchRedis(channel)` | 复用 `session-experience-support.ts:402-445`；**仅 Pub/Sub**（`session:status`） | API-NT3/4（`session:status` 信封） |
| `waitFor(fn, timeoutMs)` | 轮询断言（worker tick 30s，用例上限放宽） | 异步投递收敛 |

> 通用约定：GraphQL 经 `API_URL` 断言 `errors[0].extensions.code`/`message` **逐字**；出站投递以 fake 接收方实际收到为准，Mongo 文档为状态事实源；`notification:dispatch` 只断言「有唤醒消息」（`readStreamEntries`），不以 Stream 作为投递事实。fake Webhook 接收方固定端口必须与 Aspire 注入的 `WEBHOOK_SSRF_ALLOWLIST` 一致（D23），否则正常路径用例会被 SSRF 拦截。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + fake controller | `createFrontUser` → 注册 fake controller（`session.test.ts:196-212` 样板） | 全部用例（每用例独立用户，防互污） |
| F2 | 会话（idle 可触发终态） | `createSession` + fake auto-ack `acp:start`；`acp:prompt:start`/`acp:prompt:complete` 驱动 `running → idling(promptCompleted)`；变体：`ended` 带 `error`、`disconnected`、用户主动 `stopSession`（`ended` 无 error） | API-NT3/4/24/28 |
| F3 | 四类待办 | 经 fake controller 事件驱动既有订阅器（`permission.test.ts`/`elicitation.test.ts`/`harness-login.test.ts` 样板）+ `seedTodo` 直写变体 | API-NT1/2/20~26 |
| F4 | 评审挂起 | MCP 工具 `createReview` 调用（`session-review.test.ts` 样板）或 `seedReview` 直写 | API-NT5 |
| F5 | Webhook 端点 | GraphQL `createWebhookEndpoint` 正常路径（指向 fake 接收方 `http://127.0.0.1:18080`，已在 `WEBHOOK_SSRF_ALLOWLIST` 放行，D23）；恶意 URL 变体用 `seedWebhook` 直写（跳过写入期校验，测发送期拦截） | API-NT14~19/24 |
| F6 | Push 订阅 | `startPushReceiver` + `registerPushSubscription`；失效变体用 receiver `status=410` | API-NT10~13/24 |
| F7 | 偏好变体 | `seedPreferences`（关闭某类 / 免打扰开 / 抑制模式三态 / 时区 `Asia/Shanghai` vs `UTC`） | API-NT20~25 |
| F8 | 他人/跨租户 | 用户 B（独立 `tenantId`）自建偏好/订阅/Webhook/会话 | API-NT26 |
| F9 | 工作区上下文 | `personalGlobalWorkspaceId` + GraphQL `X-Workspace-Id` 头；只读全局工作区（developer）变体 | API-NT19/26 |

> 通用约定：需要「已存在待投递事件」的用例用 `seedOutbox` 直接落库 + `setDue` 触发 tick，避免依赖上游事件时序；入站类用例必须走真实事件源（HTTP → SSE/Redis → 服务 → Outbox），不以直写替代。

## 4. 用例清单与断言

> 断言口径：错误码/枚举取值/文案**逐字**比对；不变量（任一命中即失败）：**同一 `eventId` 永不双投**、**缺 `statusSeq` 的 `session.status` 不入站**、**Webhook 载荷无代码正文/密钥/完整对话**、**免打扰与在线抑制不影响 Webhook**、**通道异常不影响主链路**、**Push `404/410` 不计失败**。

### 4.1 事件入站与幂等（API-NT1~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NT1 | `todo.created` 黄金路径（四类待办） | F1+F2+F3：分别触发权限审批 / Elicitation / Harness 登录 / 工作流介入 | 每类恰一条 `notificationoutbox` 文档：`eventId=todo:<todoId>`、`eventType='todo.created'`、`category` 对应 4 值、`tenantId`/`userId` 正确、`workspaceId` 来自会话（无会话为 null）、`deliveries` 初始为空（未配置任何渠道时事件单会被 Worker 立即收敛为 `DELIVERED`，见实现计划 D24；断言接受 `PENDING`/`DELIVERED`）；`payload` 键集 = `{eventId,eventType,category,occurredAt,tenantId,workspaceId,userId,title,summary,deepLink,data}` 且 `deepLink` 以 `FRONTEND_URL` 开头（D8）；`readStreamEntries('notification:dispatch')` 读到一条含 `outboxId`/`eventId` 字段的条目（**Stream 用 `XRANGE` 读，不用 `watchRedis`/`SUBSCRIBE`**） |
| API-NT2 | `todo.created` 幂等 | 同一待办重复触发（Harness 登录幂等 upsert 回读 + 重复 `seedTodo` 入站变体） | `notificationoutbox` 该 `eventId` **恰一条**；不新增 `deliveries`；fake 接收方 Webhook/Push **各至多一次**投递 |
| API-NT3 | `session.status` 幂等键（statusSeq） | F2 驱动 `idling(promptCompleted:true)`；读 `sessions.statusSeq`；重复投递同一 `session:status` 信封（`publish` 直发同 `statusSeq`）；变体：移除 `statusSeq` 后投递 | 首次：`eventId=session:<sid>:idling:<seq>`、`category='SESSION_COMPLETED'`、恰一文档；重复：**零新增文档**（唯一索引撞键忽略）；缺 `statusSeq` 变体：**零文档**、服务端 `logger.warn`（日志字段 `eventId` 不出现） |
| API-NT4 | `session.status` 分类矩阵 | F2 四变体：`ended` 带 `error` / `disconnected` / 用户主动 `stopSession`（`ended` 无 error）/ `removed`（删除会话） | ① `SESSION_FAILED`；② `SESSION_DISCONNECTED`；③ **零文档**（主动停止不打扰）；④ **零文档**；全部变体 `sessions.statusSeq` 单调递增（`removed` 取删前值），不出现重复 `eventId` |
| API-NT5 | `session.review.requested` 入站 | F4 挂起评审 | `eventId=review:<reviewId>`、`category='SESSION_REVIEW_REQUESTED'`；`payload.deepLink` 含 `?review=<reviewId>`；`data.reviewId` 逐字；SSE `session_review_requested` 载荷与既有断言一致（零回归） |

### 4.2 可靠性（API-NT6~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NT6 | 通道异常不影响主链路 | F5 配 500 Webhook + F6 配 500 Push → 触发权限审批 | `createTodo`/SSE `permission_request` 正常到达且响应时序无异常；Outbox 文档存在；`deliveries` 进入 `FAILED`（可重试）；主流程 API **零错误**；`session:status` 与队列链路零影响 |
| API-NT7 | 退避重试与死信 | F5 恒 500；触发事件 → 每轮 `setDue` 后等待 tick → 观察 `deliveries[0].attempts`/`nextRetryAt` | attempts 依次 1→2→3→4；`nextRetryAt - now` 约等于 1s/5s/30s/120s（±20% 容差）；第 4 次失败后 `deliveries[0].status='DEAD_LETTER'`、`lastError` 非空、`outbox.status='DEAD_LETTER'`；接收方请求总数 = 4 |
| API-NT8 | 聚合状态与认领租约 | ① 一 Webhook 成功 + 一 Webhook 恒 500（`setDue` 至死信）；② 手工置 `claimedAt=now` 后触发 tick | ① 有死信 → 聚合 `DEAD_LETTER`；对照组全成功 → `DELIVERED` 且 `nextRetryAt` 清空/释放租约；② 租约期内 tick **不处理**该单（`attempts`/接收方请求数不变），租约过期后恢复处理；并发两次 `processDue` 同单只投递一次（接收方请求数 +1） |
| API-NT9 | 集合与索引落地 | 直连 Mongo `listIndexes` 四集合 | `notificationoutbox`：`uniq_notification_outbox_event_id` unique、`{userId,createdAt}`、`{status,nextRetryAt}`、`createdAt` TTL `expireAfterSeconds=2592000`；`notificationpreferences`：**`uniq_notification_preferences_tenant_user` unique 且键序 `{tenantId:1,userId:1}`（不存在单独 `{userId}` 唯一索引）**；`pushsubscriptions`：`uniq_push_subscription_endpoint` unique + `userId`；`webhookendpoints`：`{scope,userId}`、`{scope,workspaceId}` |

### 4.3 Web Push（API-NT10~13）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NT10 | 推送状态与订阅注册幂等 | `notificationSettings.push`；F6 注册两次同一 endpoint | `push.vapidPublicKey` = Aspire 注入值（未注入时为 `null`，前端降级由 T-NTF1 覆盖）；`push.enabled=false → true`；`pushsubscriptions` 该 endpoint **恰一条**，`userId` 为当前用户，`keys.p256dh/auth` 逐字；第二次注册 `createdAt` 不变（upsert 覆盖） |
| API-NT11 | 跨账号 endpoint 归属迁移 | 用户 A 注册 endpoint → 用户 B 同 endpoint 注册 → A 调 `unregisterPushSubscription(endpoint)` | B 注册成功（**无 E11000**）；文档 `userId` 变为 B；A 注销返回 `true` 但文档仍在（`{endpoint,userId}` 不匹配 no-op）；`pushsubscriptions` 仍恰一条 |
| API-NT12 | 推送投递成功（真实加密链路） | F6（receiver 201）+ 触发事件 + tick | 接收方收到请求：`Authorization`/`Content-Encoding`/`TTL`/`Urgency` 头存在；body > 0 且 ≤4096；`deliveries[0].status='DELIVERED'`、`deliveredAt` 非空、`pushsubscriptions.lastUsedAt` 更新；`outbox.status='DELIVERED'`；交互类 `Urgency=high`、状态类 `normal`（分组断言） |
| API-NT13 | 失效订阅静默清理 | F6 receiver 返回 410（变体 404）→ 触发事件 + tick | 订阅**被删除**（`pushsubscriptions` 零文档）；`deliveries[0].status='SKIPPED'`、`attempts` 不增长（不计失败不重试）；接收方请求数 = 1；`logger` 为 debug（不产生 error 级）；后续事件不再向该订阅投递 |

### 4.4 Webhook（API-NT14~19）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NT14 | 签名、头与脱敏载荷 | F5（receiver 200）+ 触发权限审批 + tick | 接收方恰一次请求：`X-ZAG-Signature-256` 以 `sha256=` 开头且 `verifySignature(secret, rawBody)` 通过；`X-ZAG-Event='todo.created'`；`X-ZAG-Delivery=eventId`；`Content-Type: application/json`；`User-Agent: zag-notification/1`；body 键集 = §3.2 白名单（`data` 仅 4 个引用 id）；**断言不含** `code`/`diff`/`content`/`secret`/`messages` 等键，`summary` 长度 ≤ 200 且不含工具入参原文；`deliveries[0].status='DELIVERED'`、`webhookendpoints.lastDeliveryAt/lastDeliveryStatus` 更新 |
| API-NT15 | 410 自动停用 | F5 receiver 410 → tick | 端点 `enabled=false`（自动停用）；`deliveries[0].status='SKIPPED'`（不计失败不重试）；`lastDeliveryStatus='SKIPPED'`；接收方请求数 = 1；后续事件不再投递（`seedOutbox` 新事件 tick 后零请求） |
| API-NT16 | SSRF 拦截（写入期 + 发送期） | ① GraphQL `createWebhookEndpoint` 依次提交 `http://127.0.0.1/p`（默认 80，**未被 allowlist 放行**）、`http://127.0.0.1:18099/p`（同主机非白名单端口）、`http://localhost/p`、`http://10.0.0.1/p`、`http://169.254.169.254/latest`、`http://[::1]/p`、`http://user:pass@example.com/p`、`ftp://example.com/p`；② 对照组提交 `http://127.0.0.1:18080/p`（命中 `WEBHOOK_SSRF_ALLOWLIST`）→ 创建成功；③ `seedWebhook` 直写 `http://10.0.0.1/p`（绕过写入校验）→ `testWebhookEndpoint` | ① 全部 `WEBHOOK_URL_FORBIDDEN` 逐字，库中零新增文档；② 白名单精确 `host:port` 放行成功（仅跳过 IP 段校验，仍走协议/凭据规则）；③ `success=false`、`error` 非空、`durationMs>=0`、`lastDeliveryStatus='FAILED'`；发送期不发起实际连接（接收方计数为 0 佐证）；**断言白名单不影响其它端口与 `localhost`** |
| API-NT17 | 3xx 不跟随 | F5 receiver 302 → `Location` 指向另一接收方（记录请求数）→ tick | 第一接收方 1 次请求；跳转目标接收方 **0 次**；`deliveries[0].status='FAILED'`（可重试）；`lastError` 非空 |
| API-NT18 | 测试事件结果 | ① 200 接收方 → `testWebhookEndpoint`；② 500；③ 挂起不应答（`delayMs` > 10s 超时） | ① `{success:true,statusCode:200,durationMs>=0}`；② `{success:false,statusCode:500}` 且 `error` 非空；③ `success=false`、`error` 含超时口径、`durationMs` ≈10000（±2s）；三次均更新 `lastDelivery*`；测试请求同样带三头且可验签 |
| API-NT19 | 工作区级 Webhook 可见性与写权限 | 用户 A 在个人工作区创建 `scope=WORKSPACE`；用户 B（同工作区成员）`notificationSettings`；全局工作区 developer 上下文创建；他人工作区端点 `update`/`delete` | B 可见该端点（`webhooks` 含之）且 USER 级他人端点不可见；只读全局工作区创建 → `WEBHOOK_WRITE_FORBIDDEN` 逐字；他人工作区 `updateWebhookEndpoint` → `WEBHOOK_ENDPOINT_NOT_FOUND` 逐字（不泄露存在性） |

### 4.5 偏好、免打扰、在线抑制与 presence（API-NT20~27）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NT20 | 默认值与归一化 | 新用户 `notificationSettings`（无任何文档） | `preferences.categories` 恰 8 项全 `enabled=true`（顺序稳定）；`quietHours={enabled:false,startTime:'22:00',endTime:'08:00',timezone:'Asia/Shanghai'}`；`webActiveSuppression={mode:'DELAY',delaySeconds:60}`；**库中零文档**（读不落库）；`push.enabled=false`；`webhooks=[]` |
| API-NT21 | 偏好校验矩阵 | `updateNotificationPreferences` 依次提交：`startTime='25:00'` / `endTime='08:60'` / `timezone='Mars/Base'` / `delaySeconds=9` / `delaySeconds=601` / 缺 1 类（少 1 项）/ 重复 1 类 | 全部 7 项 `BAD_USER_INPUT` 逐字（错误信息含非法字段或「分类必须覆盖全部 8 类且不重复」）；合法提交后回读逐字一致，`tenantId` 正确，`categories` 顺序稳定 |
| API-NT22 | 事件开关 | 关闭 `PERMISSION_REQUEST` → 触发权限审批（Push + Webhook 均已配置） | **两渠道 delivery 均** `SKIPPED`（`lastError='preference-off'`，事件开关作用面为全渠道，提案 §5.4）；接收方零请求；站内待办与 SSE `permission_request` 正常 |
| API-NT23 | 免打扰（含时区） | 偏好：`quietHours={enabled:true,startTime:'00:00',endTime:'23:59',timezone:'UTC'}` 与 `Asia/Shanghai` 两变体；`delaySeconds` 默认；触发事件 + tick；另构造「出时段已过期」：事件 `occurredAt` 回拨 20min（审批窗口 15min）后 `setDue` | 命中时段：Push delivery 保持 `PENDING` 且 `nextRetryAt≈nextQuietHoursEnd`（按时区计算，两时区结果不同）；Webhook **立即投递**（不受免打扰）；出时段过期：Push `SKIPPED('quiet-hours-expired')`，接收方零请求；Webhook 不受影响 |
| API-NT24 | 在线抑制三态 | 双键写入（`notification:presence:{uid}` + `notification:sse:{uid}`）+ 三组偏好 `OFF`/`DELAY(60)`/`SUPPRESS` → 触发事件 + tick；变体：仅写 presence（无 sse 键）/ 仅写 sse 键 | `OFF`：立即投递；`DELAY`：delivery `PENDING` 且 `nextRetryAt≈now+60s`，`setDue` 后投递；`SUPPRESS`：`SKIPPED('web-active')`；两个「仅单键」变体均视为离席 → 立即投递；Webhook 三态均立即投递 |
| API-NT25 | 消解判定 | ① 待办已 `markTodoAsResponded`（`resolution` 非空）；② `SessionInteraction` 非 PENDING；③ `SessionReview` 非 PENDING；④ 引用文档删除 | 四变体对应 delivery 均 `SKIPPED`（原因 `resolved`/`not-pending`/`reference-gone`，以实现常量逐字为准）；消解发生在顺延期间时，`setDue` 后复查并跳过（不投递） |
| API-NT26 | 归属与租户隔离 | ① 用户 A 在个人租户与团队租户（`X-Workspace-Id`）分别更新为不同偏好；② 用户 B 读取/修改 A 的偏好、注销 A 的订阅、读取/改/删 A 的 Webhook；③ 构造 `tenantId` 不同、`userId` 相同的两条偏好文档（直写）后分别以两租户上下文回读；④ 未登录调用 | ① 两次更新均成功、**无 E11000**，`notificationpreferences` 存在两条 `{tenantId,userId}` 文档，各自回读与提交值逐字一致；② B 看不到 A 的配置（返回自身默认值），A 值不变；A 的 endpoint 注销 no-op；A 的 Webhook 不可见且 `update/delete` → `WEBHOOK_ENDPOINT_NOT_FOUND`；③ 各租户上下文只读到本租户文档（互不串线）；④ `Not authenticated` |
| API-NT27 | presence 上报与 SSE 键 | `touchNotificationActivity(visible:true)` → 读 Redis；`visible:false` → 再读；建立 `/api/user/stream`（`openUserStream`）→ 读 `notification:sse:{uid}`；关闭连接（无其它连接）→ 再读 | true：`notification:presence:{uid}` 存在且 `TTL ∈ (0,60]`；false：键**立即删除**；SSE 建连：`notification:sse:{uid}` 存在且心跳续约（等待 >30s 或直接读 TTL）；关闭后键删除；两键互不替代（只 `touch` 不建 SSE 时 `notification:sse` 不存在） |

### 4.6 零回归（API-NT28 + 既有套件全量）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-NT28 | 站内链路聚焦回归 | 三组变体：① 通知底座正常投递（Webhook 200 + Push 201）时，权限审批/提问/Harness 登录/评审挂起各触发一次；② 外部渠道全部失败（Webhook 500 + Push 500）时重复触发；③ 关闭全部 8 类事件开关后重复触发 | ① 站内 SSE 载荷（`permission_request`/`elicitation_request`/`harness_login_required`/`session_review_requested`）与既有 `permission.test.ts`/`elicitation.test.ts`/`harness-login.test.ts`/`session-review.test.ts` 断言**逐字一致**；② 待办创建、审批响应、会话继续对话、评审提交全部成功且时序不变（外部失败不反映到主流程）；③ 站内待办与 SSE **完全不受影响**（仅外部渠道 `SKIPPED`） |

`tests/api` 既有全量（重点：`permission.test.ts`、`elicitation.test.ts`、`harness-login.test.ts`、`session-review.test.ts`、`session.test.ts` 的 SSE/队列、`settings-overview.test.ts`）+ `servers/{agent-api,controller-api}` 单测 + `apps/agent-web` unit/browser 全绿——全绿为零回归证明。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案/枚举取值/时区口径/退避节奏逐字或数值不匹配；`PushStatus.vapidPublicKey` 与 `QuietHours.timezone` 字段缺失；`notificationSettings` 默认值偏离契约。
2. **不变量红线即失败**：同一 `eventId` 产生多条 `notificationoutbox` 文档或被投递两次；缺 `statusSeq` 的 `session.status` 入站（产生文档）；用户主动停止/`removed` 产生通知；Webhook 载荷出现代码正文/密钥/完整对话/工具入参原文；免打扰或在线抑制拦掉了 Webhook；Push `404/410` 计入失败或触发重试；通道故障导致待办/会话/评审 API 返回错误或 SSE 丢失。
3. **安全红线即失败**：SSRF 目标（环回/私有/链路本地/元数据/localhost/内嵌凭据/非 http(s)）被成功保存或实际发起连接；3xx 被跟随；`X-ZAG-Signature-256` 未覆盖原始字节（改一字节仍验签通过）；secret 明文出现在任何响应、日志或 Outbox payload；VAPID 私钥/签名头出现在日志；**`WEBHOOK_SSRF_ALLOWLIST` 放行范围超出精确 `host:port`（同主机其它端口/`localhost` 被放行），或该 env 在 `NODE_ENV==='production'` 下仍生效**。
4. **租户/权限红线即失败**：跨用户或跨租户读到/改到/删到他人偏好、订阅、Webhook（含跨租户同 `userId` 串读）；工作区级 Webhook 对非成员可见；只读工作区写成功；偏好复合唯一键被实现成单 `{userId}` 唯一（跨租户保存抛 E11000）。
5. **超时即失败**：fake 接收方/事件/worker 收敛超过用例上限未达 → 失败并输出 fake 请求序列、Outbox 文档快照（status/deliveries/attempts/nextRetryAt）、Redis 键值与 Stream 长度；tick/退避类断言留 ±20% 容差，`testWebhookEndpoint` 10s 超时留 ±2s 容差。
6. **禁止静默跳过**：核心用例（API-NT1/3/4/6/7/14/16/22/24/27）不允许 skip；DB/Redis/VAPID 依赖用例缺相应环境变量时显式 `skipIf` 且标题标注「(需 MONGODB_URI)/(需 REDIS_URL)/(需 VAPID)」，套件汇总输出跳过清单。
7. **假失败甄别**：`delayMs` / 不应答 / 迟到变体复跑时序类用例（API-NT7/8/12/17/18/24）确认非竞态假绿/假红（Test Pitfalls）；E2E 与 API **禁止并行**（共用 Mongo/Redis/服务进程）。
8. **幂等类用例**（API-NT2/3/11/13/15/27）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
9. **失败留证**：输出 fake 接收方请求序列（headers/rawBody 摘要）、`notificationoutbox` 文档快照（eventId/status/deliveries/attempts/nextRetryAt/claimedAt）、四集合相关文档、`notification:presence`/`notification:sse` 键值、`notification:dispatch` Stream 长度与 `session:status` 信封序列。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（`event-publisher`/`status-notifier`/`TodoService`/`SessionReviewService` 挂点）、D2/D3/D8；提案 §3.3/§5.1、§4.1 数据模型 |
| §4.2 | 实现计划 §3.2（`outbox-service`/`worker`）、D12/D18；提案 §5.2、§3.4 |
| §4.3 | 实现计划 §3.2（`push-service`/`web-push-adapter`）、D5/D6；评审项 1/5；提案 §5.3/§4.1 |
| §4.4 | 实现计划 §3.2（`webhook-service`/`webhook-adapter`/`webhook-security`）、D4/D9/D19；提案 §3.2/§5.5/§3.7 |
| §4.5 | 实现计划 §3.2（`preferences-service`/`quiet-hours`/`presence-service`）、D10/D11/D14；评审项 2/4；提案 §5.4 |
| §4.6 | 提案 §9 既有基线；PRD §4.3 零回归 |
| §5 | common-rules「Test Pitfalls」；实现计划 §10 风险 R1~R14 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261209-feat-notification-outbox.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261209-feat-notification-outbox.md]]（契约 §3 冻结口径、数据模型 §4、核心机制 §5、错误码 §3.6、鉴权 §3.7）
- 关联 PRD：[[../../product/draft/20261209-notification-outbox.md]]（功能点 1~5、异常与边界 §3.5、非功能 §4）
- 关联 Contract：`contracts/notification.graphql`、`contracts/notification-webhook.md`、`contracts/mcp-forward-redis.md`、`contracts/observability.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/agent-api/permission.test.ts`、`elicitation.test.ts`、`harness-login.test.ts`、`session-review.test.ts`、`session.test.ts`（fake controller 与 SSE reader）、`session-experience-support.ts`（`watchRedis`，**仅 Pub/Sub**；Stream 读取用本 spec §2.3 `readStreamEntries`）、`support/front-users.ts`、`support/user-stream.ts`、`support/workspace-fixtures.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
