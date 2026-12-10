---
description: 统一通知底座（NotificationOutbox）+ Browser Web Push / PWA + 通用 Webhook 实现计划——契约落文件（notification.graphql / notification-webhook.md）、agent-api 四聚合与 Redis Stream 唤醒 Worker（eventId 幂等 + 认领租约 + 退避重试/死信）、controller-api 会话内单调 statusSeq 源头下发、渠道适配器（web-push VAPID / HMAC-SHA256 Webhook + SSRF DNS 绑定防护）、偏好与免打扰/Web 活跃抑制（双 Redis 键）、agent-web PWA（manifest/sw.js）+ 通知设置面板 + presence 上报；含 F1~F22 代码事实核对、D1~D23 计划期裁决（含 PR #738 两轮评审：5 项已批准口径 + 返工 3 项阻塞修复）、T-NT*/API-NT*/E2E-NT1 测试矩阵与上线单
type: Permanent
---

# 统一通知底座（NotificationOutbox）+ Browser Web Push / PWA + 通用 Webhook 实现计划

**功能名称**: 统一多渠道通知（通知底座 + Browser Web Push / PWA + 通用 Webhook）
**关联提案**: [[../proposals/20261209-feat-notification-outbox.md]]
**关联 PRD**: [[../../product/draft/20261209-notification-outbox.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-09
**feat-branch**: `feature/20261209-notification-outbox`
**主 PR**: [Deliay/z-agent-gear#738](https://github.com/Deliay/z-agent-gear/pull/738)（已批准，本计划与其追加提交同 PR）
**领域模型影响**: `docs/knowledges/domain/D0-渠道集成/00-上下文概览.md` + `01-聚合与实体.md`（NotificationOutbox / NotificationPreferences / PushSubscription / WebhookEndpoint 字段级明细、投递状态机、集成事件入站、渠道适配器）+ `50-会话与交互/00-上下文概览.md`（`session:status` 信封新增 `statusSeq`、三处事件源挂点）+ `01-通用语言-术语表.md`（通知出站 / 渠道适配器 / 投递重试与死信 / 免打扰时段 / Web 活跃抑制 / Webhook 签名）+ `02-上下文地图.md`（通知事件链与集成方式）。提案节点已按「方案预对齐」同步，本计划 §4.2 列实现期以代码为准的回写清单。

> 本计划是 [[../proposals/20261209-feat-notification-outbox.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**
>
> **评审状态**：PR #738 复审 **Approved**（2026-12-09），5 项评审意见（`vapidPublicKey` 下发、`QuietHours.timezone`、`session.status` 幂等键源头化 `statusSeq`、Web 活跃抑制双 Redis 键、`endpoint` 归属迁移）已在上游方案闭环；本计划按修订后口径拆解，逐项落点见 §8.3。

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地统一通知底座与两个零外部依赖通道（浏览器推送 + 通用 Webhook）四层全栈：

1. **契约增量**：`contracts/notification.graphql`（8 类 `NotificationCategory`、偏好/推送/Webhook/测试 Query+Mutation）与 `contracts/notification-webhook.md`（出站 HTTP 头/载荷/签名/重试）按提案 §3 冻结口径落文件；`contracts/mcp-forward-redis.md` 注册 `notification:dispatch` Stream 与 presence/SSE 键；agent-api 手写 schema 双写守卫先红；前端 `graphql:codegen` 自动收录。
2. **可靠出站底座（agent-api）**：四聚合模型（`NotificationOutbox` / `NotificationPreferences` / `PushSubscription` / `WebhookEndpoint`）+ 唯一入站入口 `NotificationEventPublisher.enqueue()`（三处事件源挂点）+ Outbox 认领租约/退避重试/死信/聚合状态收敛 + Redis Stream 唤醒与 Mongo 事实源扫描 Worker（多副本安全）。
3. **幂等键源头化（controller-api）**：`session:status` 信封新增会话内单调 `statusSeq`（由唯一写方兼发布方 controller-api 分配），agent-api 各副本按 `session:<id>:<status>:<statusSeq>` 拼装 `eventId`，缺字段跳过入站（宁漏勿重）。
4. **渠道适配器**：`NotificationChannelAdapter` 抽象 + `WebPushChannelAdapter`（VAPID、404/410 静默清理、跨账号 endpoint 归属迁移）+ `WebhookChannelAdapter`（HMAC-SHA256 原始字节签名、SSRF 双重校验 + DNS 绑定防 rebinding、3xx 不跟随、410 自动停用）。
5. **偏好与抑制**：8 类事件开关、免打扰时段（`HH:mm` 跨零点 + IANA `timezone`）、Web 活跃抑制（`notification:presence` + `notification:sse` 双 Redis 键，跨副本一致；仅人对渠道，Webhook 恒投递）。
6. **前端（agent-web）**：PWA（`manifest.webmanifest` + 图标集 + `sw.js` 的 `push` / `notificationclick` 直达会话）+ 设置页「通知设置」分类（推送开关/测试通知/8 类偏好/免打扰/Webhook 管理）+ presence 上报。
7. **收口**：API 集成测试 spec 独立交付（API-NT\*）、TDD 全链路覆盖、迁移 039、领域模型按代码事实回写、上线单。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- Slack / 飞书渠道实现（#579 后续实现同一 `NotificationChannelAdapter` 接口；本期仅保留扩展位）。
- 通知历史收件箱 / 已读回执中心；站内待办 `TodoItem` 仍是唯一站内事实源。
- 邮件 / 短信渠道、跨用户代收、管理员代发、通知模板自定义与多语言文案体系。
- Webhook 双向交互（仅单向外发）；`contracts/event-callback.openapi.yaml` 入站回调零变更。
- 既有 SSE 站内推送链路改造（`session-sse.ts` 仅新增 presence 键写入，事件载荷零变更）。
- 免打扰「补发队列」的持久化展示（补发为底座内部行为）。
- `admin-web` 改动（通知设置仅在 agent-web；管理后台无用户级通知面）与 `docs/engineering/design` 设计稿新增（复用既有设置分区范式）。
- 真实推送服务（FCM/APNs/Mozilla）的端到端验证：本地/CI 仅覆盖到「加密外发 + 接收方响应」层，真实到达列上线冒烟（§7.1）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>notification.graphql / notification-webhook.md<br/>mcp-forward-redis 注册 + 双写守卫 T-NTSEQ1 先红]
    P1[Phase 1 controller-api<br/>Session.statusSeq + 两处 publishStatus<br/>T-NTC* 先红]
    P2[Phase 2 agent-api 模型与底座<br/>四聚合 + 迁移 039 + EventPublisher/Outbox/Worker<br/>偏好/免打扰/presence + 适配器<br/>T-NTM*/T-NTS*/T-NTW*/T-NTP*/T-NTH* 先红]
    P3[Phase 3 agent-api GraphQL 与挂点<br/>schemas/resolvers + notificationSettings<br/>Todo/Review/Lifecycle/SSE 挂点<br/>T-NTG*/T-NTE* 先红]
    P4[Phase 4 agent-web<br/>PWA（manifest/sw/icons）+ 通知设置面板<br/>+ presence + codegen<br/>T-NTF*/T-NTFB* 先红]
    P5[Phase 5 QA 与文档收口<br/>tests/api API-NT* + tests/e2e E2E-NT1<br/>+ 领域模型回写 + 全量回归]

    P0 --> P1
    P0 --> P2
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P4 --> P5
```

- **契约先行（Phase 0）**：全量前置。`contracts/notification.graphql` 是 backend 手写 schema、双写守卫与前端 codegen 的唯一输入。
- **Phase 1 与 Phase 2 可并行**：`statusSeq` 只依赖 `Session` 模型（controller-api 自有 schema），与 agent-api 底座无代码耦合；agent-api 消费侧可在 Phase 2 先按契约 fixture 测试（缺 `statusSeq` → 跳过入站）。
- **跨子项目依赖**：contracts（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：controller-api → agent-api（含迁移 039）→ agent-web。三端均向后兼容，任意单版本回退安全（§7.2），无灰度开关依赖。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/notification.graphql` | 新增 | 提案 §3.1 逐字落文件：`enum NotificationCategory`（8 值）/`NotificationChannelKind`/`WebhookScope`/`WebhookDeliveryStatus`/`SuppressionMode`；`NotificationCategorySetting`、`QuietHours`（含 `timezone: String!`，注释含 IANA 校验口径）、`WebActiveSuppression`、`NotificationPreferences`（8 类恒返回）、`PushSubscriptionInfo`、`PushStatus`（**含 `vapidPublicKey: String`**，注释含「未配置为 null → 前端禁用开关并降级提示」）、`WebhookEndpoint`（`secretSet: Boolean!`，secret 永不回读）、`WebhookTestResult`、`NotificationSettings`；`extend type Query` 增 `notificationSettings`；`input PushSubscriptionKeysInput`/`RegisterPushSubscriptionInput`/`NotificationCategorySettingInput`/`QuietHoursInput`（含 `timezone`）/`WebActiveSuppressionInput`/`NotificationPreferencesInput`/`CreateWebhookEndpointInput`/`UpdateWebhookEndpointInput`；`extend type Mutation` 增 `registerPushSubscription`/`unregisterPushSubscription`/`testPushNotification`/`updateNotificationPreferences`/`touchNotificationActivity`/`createWebhookEndpoint`/`updateWebhookEndpoint`/`deleteWebhookEndpoint`/`testWebhookEndpoint`（语义注释逐字对齐提案 §3.1，含 endpoint 归属迁移口径） | 提案 §3.1；PR #738 评审项 1/2 |
| `contracts/notification-webhook.md` | 新增 | 提案 §3.2 逐字落文件：请求（`POST`、`Content-Type`、`User-Agent: zag-notification/1`）、三请求头（`X-ZAG-Signature-256`/`X-ZAG-Event`/`X-ZAG-Delivery`）、脱敏载荷示例（`eventId/eventType/category/occurredAt/tenantId/workspaceId/title/summary/deepLink/data{sessionId,todoId,interactionId,reviewId}`）、响应与重试（2xx 成功 / 10s 超时 / 3xx 不跟随 / 退避 1s·5s·30s·2min / 410 自动停用 / 接收方按 `X-ZAG-Delivery` 幂等 / 验签覆盖原始字节） | 提案 §3.2 |
| `contracts/mcp-forward-redis.md` | 修改 | §8「关联平台频道」表增 `notification:dispatch`（Redis Stream，发布者 agent-api 入站入口，消费者 `notification-workers` consumer group，载荷 `{outboxId,eventId}` + `_meta.traceparent`，**注明 Stream 仅唤醒、事实源为 Mongo**，与既有 Pub/Sub 表语义差异显式标注）；§5 键注册表增 `notification:presence:{userId}` / `notification:sse:{userId}`（TTL 60s，写入/删除时机）；§7 `_meta` 受影响清单补 `notification:dispatch` | 提案 §3.4、§4.2 |
| `servers/agent-api/src/graphql/schemas/notification.test.ts` | 新增 | 契约↔手写 schema 双写守卫（**先红**，仿 `cloud-host.test.ts:14-51` 的 `definitionPrint` 逐字比对 + `auth.contract.test.ts` 的 AST 比对）：5 枚举取值、10 类型字段集、8 input 字段集、`Query.notificationSettings` 与 9 个 Mutation 签名、`PushStatus.vapidPublicKey` 与 `QuietHours.timezone` 同现；Mongoose `NotificationCategory` 枚举三方比对（契约 / schema / 模型常量） | F9；提案 §3.1 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | Phase 0 契约落地后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改；`graphql:check` + `tsc -b` 门禁） | frontend-rules L1；F11 |

### 3.2 backend

#### controller-api（`statusSeq` 源头分配，多副本幂等前提）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/models/session.ts` | 修改 | schema（:20 状态枚举同处）增 `statusSeq: { type: Number, default: 0 }`（会话内单调状态迁移序号；**仅 controller-api 分配**，其他服务只读） | 提案 §3.3/D11 |
| `servers/controller-api/src/services/session-status-seq.ts` | 新增 | `export async function nextStatusSeq(sessionId: string): Promise<number \| null>`：`Session.findOneAndUpdate({ _id }, { $inc: { statusSeq: 1 } }, { new: true, projection: { statusSeq: 1 } })`；文档不存在（已删）返回 `null`。**原子自增**，多副本/并发发布不重号 | F3；提案 §3.3 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | `publishStatus`（:2764）在组装 payload 前 `const seq = await nextStatusSeq(sessionId)`，`seq !== null` 时写入 `payload.statusSeq`；`cleanupFailedSession`（:549 删除文档 → :550 发布 `removed`）先取 seq 再删（`removed` 无 seq 也可，agent-api 不入站）。**状态枚举、CAS 过滤与既有 extra 白名单零变更** | 提案 §3.3；F3/F4 |
| `servers/controller-api/src/services/session-command.ts` | 修改 | `publishStatus`（:506-510）同口径补 `statusSeq`（`handleAcpResume` 的三处 `ended` + `CONTROLLER_OFFLINE` 属「失败」语义，须可通知） | F4 |
| 测试（先红后绿） | 新增/修改 | `src/services/session-status-seq.test.ts`（新增，T-NTC1：并发 `Promise.all` 10 次自增得 1..10 无重号、文档缺失返回 null）、`src/services/acp-session-manager.test.ts`（修改：`publishStatus` 载荷含 `statusSeq`、`removed` 路径、既有断言零回归）、`src/services/session-command.test.ts`（修改：`ended` 载荷含 `statusSeq`） | TDD §4.1 |

#### agent-api（模型 / 底座 / Worker / 渠道适配器 / 偏好 / GraphQL / 挂点）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/notification-outbox.ts` | 新增 | `NotificationOutbox`（提案 §4.1 全字段）：`eventId` 必填 **unique**（`uniq_notification_outbox_event_id`）、`tenantId`/`userId` 必填、`workspaceId` 可空、`eventType`/`category` 必填、`payload` Mixed、`status` 默认 `PENDING`、`attempts` 默认 0、`nextRetryAt` 必填、`deliveries[]`（`channel`/`targetId`/`status`/`attempts`/`nextRetryAt`/`lastError`/`deliveredAt`，`_id: false` 子文档）、`claimedAt`/`claimedBy`；索引 `{userId:1,createdAt:-1}`、`{status:1,nextRetryAt:1}`、TTL `createdAt` 30 天；`applyTenantScope` + 文件头注明「唯一写方 agent-api、无用户查询面、payload 入站即脱敏」 | 提案 §4.1 |
| `servers/agent-api/src/models/notification-preferences.ts` | 新增 | **复合唯一索引 `{tenantId:1, userId:1}`**（`uniq_notification_preferences_tenant_user`）：偏好按租户隔离，同一用户在个人租户与团队租户各一套；`userId`/`tenantId` 必填（不设单独 `userId` 唯一）；`categories` 默认 8 类全开；`quietHours {enabled:false,startTime:'22:00',endTime:'08:00',timezone:'Asia/Shanghai'}`；`webActiveSuppression {mode:'DELAY',delaySeconds:60}`；`applyTenantScope`；导出 `NOTIFICATION_CATEGORIES` 常量（唯一枚举源，供 schema/resolver/双写守卫复用） | 提案 §4.1；PR #738 评审项 2；返工阻塞 1；D22 |
| `servers/agent-api/src/models/push-subscription.ts` | 新增 | `endpoint` **unique**（`uniq_push_subscription_endpoint`）+ `userId` index + `tenantId` + `keys {p256dh,auth}` + `expirationTime` + `userAgent` + `lastUsedAt`；`applyTenantScope`；注释含「按 endpoint upsert 归属迁移」口径 | 提案 §4.1；PR #738 评审项 5 |
| `servers/agent-api/src/models/webhook-endpoint.ts` | 新增 | `scope`/`userId`（创建者，tenant-scope 归属）/`workspaceId`（可空，工作区可见性）/`tenantId`/`name`/`url`/`secretEncrypted {iv,ciphertext,tag}`/`eventCategories`/`enabled`/`lastDeliveryAt`/`lastDeliveryStatus`；索引 `{scope:1,userId:1}`、`{scope:1,workspaceId:1}`；**仅挂 `applyTenantScope`**（混合 scope 不挂 workspace-scope，理由见 D4）；导出 `WebhookScope` 枚举 | 提案 §4.1；D4 |
| `servers/agent-api/src/models/session.ts` | 修改 | 增 `statusSeq: { type: Number, default: 0 }`（只读镜像，保证 agent-api 读文档不丢字段；不新增索引） | 提案 §3.3；F3 |
| `servers/agent-api/src/migrations/039-notification-collections.ts` | 新增 | `ensureIndex` 幂等创建 **9 个索引**：`notificationoutbox` `{eventId:1}` unique + `{userId:1,createdAt:-1}` + `{status:1,nextRetryAt:1}` + TTL `{createdAt:1}` `expireAfterSeconds:2592000`；`notificationpreferences` **`{tenantId:1,userId:1}` unique**（`uniq_notification_preferences_tenant_user`）；`pushsubscriptions` `{endpoint:1}` unique + `{userId:1}`；`webhookendpoints` `{scope:1,userId:1}` + `{scope:1,workspaceId:1}`；`logger.child({component:'migration/039-notification-collections'})`；无回填（全新集合、无存量文档） | 提案 §4.1；F6；D22 |
| `servers/agent-api/src/migrations/013-tenant-id-backfill.ts` | 修改 | `TENANT_ID_COLLECTIONS` 追加 4 项（`notificationoutbox`/`notificationpreferences`/`pushsubscriptions`/`webhookendpoints`，均 `model` 同名）。**存量环境不重跑该迁移**（runner 按 name 去重），新集合文档创建即写 `tenantId`，无需回填；追加仅用于新环境与租户隔离断言一致性 | F6/F7 |
| `servers/agent-api/src/models/tenant-isolation.test.ts` | 修改 | `CASES` 追加 4 行、集合清单与 `toHaveLength(26)` 断言改 **30**（:80-122 三处），保持「模型 ↔ `TENANT_ID_COLLECTIONS` 一一对应」 | F7 |
| `servers/agent-api/src/services/notification/types.ts` | 新增 | `NotificationEventInput`/`NotificationEventEnvelope`/`NotificationCategory` 联合类型、`DeliveryOutcome`（`DELIVERED` / `FAILED`(retryable) / `SKIPPED`(reason)）、`DeliveryReason` 常量（`preference-off`/`quiet-hours-expired`/`web-active`/`subscription-gone`/`endpoint-gone`/`web-push-not-configured`）、退避表与时效窗口常量（`RETRY_DELAYS_MS = [1_000,5_000,30_000,120_000]`、`INTERACTION_WINDOWS` 审批 15min / 提问 30min / 状态 5min）、`LEASE_MS=60_000` | 提案 §5.2/§5.4 |
| `servers/agent-api/src/services/notification/event-publisher.ts` | 新增 | `NotificationEventPublisher.enqueue(input)`：① 确定性 `eventId` 已由调用方给出；② 装配信封（`title/summary/deepLink/data`，**入站即脱敏**，`deepLink` 用 `config.frontendUrl`，见 D7/D8）；③ `NotificationOutbox.create`（撞 E11000 回读忽略，同 `SessionInteraction` 幂等先例）；④ `XADD notification:dispatch`（失败仅 `logger.warn`，靠 30s tick 兜底）；⑤ **全链路 try/catch 吞异常 + `logger.error({err,eventId})`，绝不影响主流程**。附 `enqueueTodoCreated(todo, scope)` / `enqueueReviewRequested(review, scope)` 便捷方法（**TODO/Review** 主键拼 `todo:<id>` / `review:<id>`） | 提案 §5.1/§3.3 |
| `servers/agent-api/src/services/notification/status-notifier.ts` | 新增 | `handleSessionStatus({sessionId,status,statusSeq,promptCompleted,error})`：**缺 `statusSeq` → `logger.warn` 后跳过**（D2）；`idling && promptCompleted===true` → `SESSION_COMPLETED`；`disconnected` → `SESSION_DISCONNECTED`；`ended && error` → `SESSION_FAILED`；`ended` 无 error（用户主动停止）/`removed`/`connecting`/`running`/bare `idling` 不入站；`eventId = session:<id>:<status>:<statusSeq>`；`tenantId`/`userId`/`workspaceId` 由 `Session` 读取（`select('userId tenantId workspaceId title')`，标题作 summary 素材，**不含对话内容**） | 提案 §3.3/§5.1；D2 |
| `servers/agent-api/src/services/notification/outbox-service.ts` | 新增 | `NotificationOutboxService`：① `claimDue(now, limit)`——`findOneAndUpdate({status:'PENDING', nextRetryAt:{$lte:now}, $or:[{claimedAt:null},{claimedAt:{$lt:now-LEASE}}]}, {$set:{claimedAt,claimedBy}}, {new:true})` 逐条认领（多副本安全，F5 对标 `billingoutbox`）；② `planDeliveries(outbox, {subscriptions, webhooks, preferences, activeChannels})`——首次扇出（`deliveries` 为空时）生成每「渠道×目标」一条，并做事件开关/免打扰/活跃抑制/消解的**派发时刻**过滤与初始 `SKIPPED` 判定；③ `settleDelivery(outboxId, targetId, outcome)`——`DELIVERED` / `FAILED`（`attempts+1`，未超限按 `RETRY_DELAYS_MS` 排 `nextRetryAt`，超限 `DEAD_LETTER`）/ `SKIPPED`；④ `converge(outbox)`——全部终态后聚合 `DELIVERED`（无死信）/`DEAD_LETTER`（存在死信）+ 释放租约/清 `nextRetryAt`；⑤ `nextDueAt(deliveries)` 计算聚合游标 | 提案 §5.2；F5 |
| `servers/agent-api/src/services/notification/quiet-hours.ts` | 新增 | 纯函数：`isValidTimeZone(tz)`（`new Intl.DateTimeFormat('en-US',{timeZone:tz})` try/catch）、`isValidHhMm`、`isQuietHoursActive(quietHours, at)`（用 `Intl.DateTimeFormat(...,{hour12:false,hour,minute})` 取用户时区分量，支持 `start>end` 跨零点；文档口径：「命中」= `start<=local<end` 或跨零点 `local>=start 或 local<end`）、`nextQuietHoursEnd(quietHours, at)`（返回顺延目标时刻） | 提案 §5.4；PR #738 评审项 2；F8 |
| `servers/agent-api/src/services/notification/preferences-service.ts` | 新增 | `get(userId, tenantId?)`：`tenantId` 显式优先，其次 `getWorkspaceContext()?.tenantId`，无上下文回退 `userId`（personal 租户口径）；`findOne({userId,tenantId})`，无文档返回**默认值对象**（不落库）；`getOrDefaults` 对空嵌套对象做归一化（backend-rules「嵌套子文档空对象物化」陷阱）；`update(userId, tenantId, input)`：校验（HH:mm、IANA、`delaySeconds` 10~600、**8 类分类必须齐全且不重复**）→ `findOneAndUpdate({tenantId,userId}, {$set:{...}}, {upsert:true,new:true})`，**E11000 时回读重试一次**（并发 upsert 收敛）；`isCategoryEnabled(prefs, category)`；`isSuppressedByPresence(prefs, userId)`（见 presence-service）。**Worker 侧必须显式传 `outbox.tenantId`**（无 ALS 上下文，不能依赖 `resolveTenantId(userId)` 回退） | 提案 §5.4；F8；D5/D21/D22 |
| `servers/agent-api/src/services/notification/presence-service.ts` | 新增 | `markSseActive(userId)` / `renewSse(userId)`（`SET notification:sse:{userId} 'v' EX 60`）/ `clearSse(userId)`（最后一个用户级 SSE 连接断开时 `DEL`）；`touchActivity(userId, visible)`（visible → `SET notification:presence:{userId} 'v' EX 60`；false → `DEL`）；`isWebActive(userId)` = 两键 `EXISTS` 同时为 1（**只读 Redis，绝不读本进程 `userConnections`**） | 提案 §4.2/§5.4；PR #738 评审项 4 |
| `servers/agent-api/src/services/notification/channel-adapter.ts` | 新增 | `interface NotificationChannelAdapter { channel: NotificationChannelKind; send(event, recipientConfig): Promise<DeliveryOutcome> }`；`recipientConfig` 判别联合（`WEB_PUSH` → subscription 文档；`WEBHOOK` → endpoint 文档） | 提案 §5.3 |
| `servers/agent-api/src/services/notification/web-push-adapter.ts` | 新增 | `WebPushChannelAdapter`：构造注入 `generateRequestDetails`（默认 `webpush.generateRequestDetails`）与 `request`（默认 `fetch`，**测试 seam 见 D6**）；`configureVapid()` 惰性 `webpush.setVapidDetails(subject, publicKey, privateKey)`；未配置 → `SKIPPED('web-push-not-configured')`；载荷 `{eventId, category, title, body, url, todoId?, reviewId?}`（≤4KB）；`urgency` 交互类 `high` / 状态类 `normal`；`TTL` 交互类取事件窗口剩余（审批 900s / 提问 1800s）、状态类 300s；`404/410` → 删除订阅 + `SKIPPED('subscription-gone')`；成功 `DELIVERED` | 提案 §5.3；F12；D6 |
| `servers/agent-api/src/services/notification/webhook-security.ts` | 新增 | `assertSafeWebhookUrl(rawUrl)`：① 仅 http/https、禁 URL 内嵌凭据、主机名拒绝 `localhost`/`*.localhost`/`*.internal`；② **精确白名单放行（仅非生产）**：`WEBHOOK_SSRF_ALLOWLIST` 为逗号分隔的 `host:port` 精确匹配（如 `127.0.0.1:18080`），仅当 `NODE_ENV !== 'production'` 时生效，命中则跳过 IP 段校验（**仍校验协议/凭据/主机名规则**，且仅该精确 `host:port` 可放行，`127.0.0.1`（80）、`127.0.0.1:其它端口`、`localhost`、私网段仍拒绝）；③ `dns.promises.lookup(host,{all:true})` 后逐 IP 校验环回/私有/链路本地/元数据/组播/保留段；④ 返回 `{ url, addresses }` 供 `undici` 自定义 `lookup` 钩子绑定（解析-校验-连接原子化，防 DNS rebinding）。抛出带 `.code='WEBHOOK_URL_FORBIDDEN'` 的错误 | 提案 §5.5；D9/D23；返工阻塞 2 |
| `servers/agent-api/src/services/notification/webhook-adapter.ts` | 新增 | `WebhookChannelAdapter.send`：发送前**再校验** URL（D9）→ `decrypt(secretEncrypted)` → `JSON.stringify(payload)` 生成**同一份原始字节** → HMAC-SHA256 计算 `X-ZAG-Signature-256: sha256=<hex>`，附 `X-ZAG-Event`/`X-ZAG-Delivery` → `undici.fetch(url,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10_000),dispatcher: new Agent({connect:{lookup}})})`；2xx `DELIVERED`；3xx / 网络错误 / 超时 / 5xx / 429 `FAILED`；`410` → 停用端点 + `SKIPPED('endpoint-gone')`；4xx（非 410）/ 3xx 按契约记失败并可重试（不确定按可重试）；更新 `lastDeliveryAt/lastDeliveryStatus` | 提案 §3.2/§5.3/§5.5；D9 |
| `servers/agent-api/src/services/notification/worker.ts` | 新增 | `NotificationWorker`：① `start()`——`XGROUP CREATE notification:dispatch notification-workers $ MKSTREAM`（忽略 `BUSYGROUP`）→ `XREADGROUP ... COUNT 50 BLOCK 5000` 循环；② `processDue()`（**可被 tick 与测试复用**，非 test-only）——`claimDue` → 逐条 `planDeliveries`（读偏好时**显式传 `outbox.tenantId`**、读订阅/Webhook）→ 逐 delivery 调适配器 → `settleDelivery` → `converge`；③ 30s `setInterval` 兜底扫描 `{status:'PENDING',nextRetryAt<=now}`（对齐 `interrupt-retry-scheduler` 先例，但以认领租约替代单实例约束）；④ `XAUTOCLAIM` 回收 >60s idle 的 pending 消息（多副本崩溃恢复）；⑤ 每批 1 个 span + `messaging.batch.message_count`，高频细节 `debug`；⑥ `stop()` 清定时器/断开 consumer | 提案 §3.4/§5.2；F5/F13；D22 |
| `servers/agent-api/src/services/notification/push-service.ts` | 新增 | `register(userId, input)`：校验 `endpoint`/`keys` 格式（非 http(s) endpoint 拒绝 `PUSH_SUBSCRIPTION_INVALID`）→ 按 `endpoint` **upsert**（`$set: {userId,tenantId,keys,expirationTime,userAgent}`；归属变更记 `logger.warn`，不撞 E11000）；`unregister(userId, endpoint)`：`deleteOne({endpoint, ...userOwnedFilter(userId)})`；`list(userId)`；`status(userId)` 返回 `{enabled, subscriptions, vapidPublicKey}`（`config.vapidPublicKey ?? null`）；`sendTest(userId)` 逐订阅调适配器（失败不影响返回，汇总布尔） | 提案 §3.1/§4.1；PR #738 评审项 1/5 |
| `servers/agent-api/src/services/notification/webhook-service.ts` | 新增 | `list(userId)`（USER：`userOwnedFilter`；WORKSPACE：按 `getWorkspaceContext()` 可见集 `{scope:'WORKSPACE', workspaceId, tenantId}`，无上下文视为不可见）；`create/update/delete`（写前 `assertSafeWebhookUrl` + `assertWorkspaceWritable`；`WORKSPACE` 需当前工作区；secret 长度 6~128 → `encrypt()`；`update` 传 secret 即轮换）；`test(id, userId)` → 复用 adapter 单次发送并返回 `WebhookTestResult {success,statusCode,error,durationMs}`，同步更新 `lastDelivery*`；可见性/归属不命中统一 `WEBHOOK_ENDPOINT_NOT_FOUND` | 提案 §3.1/§3.7；D4 |
| `servers/agent-api/src/services/notification/settings-service.ts` | 新增 | `getNotificationSettings(userId, tenantId)` 聚合 `preferences` + `push` + `webhooks`（三分支独立降级：任一分支异常返回默认值，不拖垮整页，对齐 `settingsOverview` 范式）；`tenantId` 来自 `getWorkspaceContext()?.tenantId`（无上下文回退 `userId`，D22）；`preferences` 归一化（8 类恒返回、空嵌套对象补默认） | 提案 §2.3/§5.7；F9；D22 |
| `servers/agent-api/src/services/todo-service.ts` | 修改 | 四创建点（`createPermissionTodo` :88 / `createWorkflowInterventionTodo` :138 / `createElicitationTodo` :160 / `createHarnessLoginTodo` :191）落库成功后调 `notificationEventPublisher.enqueueTodoCreated(todo, scope)`；`scope` 由新增 `resolveSessionScope(sessionId)` 取得（`Session.findOne().select('tenantId workspaceId')`，与既有 `resolveSessionTenantId` :76 合并复用）；`createHarnessLoginTodo` 幂等 upsert 后**照常入站**（`eventId` 相同自动去重，避免首投失败后永远无法再入站）；**enqueue 在 service 内、subscriber 之外**（唯一入口，subscriber 不直连渠道） | 提案 §3.3/§5.1；F1/F2 |
| `servers/agent-api/src/services/session-review-service.ts` | 修改 | `createForMcp`（:77-98）落库后调 `enqueueReviewRequested(review, scope)`（`review:<id>`，`category: SESSION_REVIEW_REQUESTED`，`deepLink` 带 `?review=<id>`）；`notify` SSE 链路零变更 | 提案 §3.3；F1 |
| `servers/agent-api/src/services/session-lifecycle-subscriber.ts` | 修改 | `on('message')`（:35）解析增 `statusSeq?: number`；转发 `sessionService.notifySessionStatus` 时透传（`SessionStatusEvent` 加性字段）；新增 `notificationStatusNotifier.handleSessionStatus(parsed)` 调用（缺 `statusSeq` 由 notifier 跳过）；**既有 billing/idleEdge/queue 逻辑零变更** | 提案 §3.3；F3 |
| `servers/agent-api/src/services/session.ts` | 修改 | `SessionStatusEvent`（:107-115）增可选 `statusSeq?: number`；`notifySessionStatus`（:254）透传；其余零变更 | F3 |
| `servers/agent-api/src/services/session-sse.ts` | 修改 | `addUserConnection`（:319-350）建连 `presenceService.markSseActive(userId)`、30s 心跳（:332-334）续约、`close` 时若该用户已无其它连接则 `clearSse(userId)`；事件分发与载荷**零变更** | 提案 §4.2；PR #738 评审项 4 |
| `servers/agent-api/src/graphql/schemas/notification.ts` | 新增 | 手写 schema 严格对齐 `contracts/notification.graphql`（文件头注明「见 `schemas/notification.test.ts` 逐字段比对」） | 提案 §3.1；F9 |
| `servers/agent-api/src/graphql/schemas/index.ts` | 修改 | import + `typeDefs` 数组追加 `notificationTypeDefs`（:1-30） | F9 |
| `servers/agent-api/src/graphql/resolvers/notification.ts` | 新增 | 薄 resolver：`notificationSettings` Query + 9 个 Mutation，唯一委托 `settings-service`/`push-service`/`preferences-service`/`webhook-service`/`presence-service`；未登录 `GraphQLError('Not authenticated')`；服务错误按 `{ code }` 映射 `GraphQLError(extensions.code)`（`BAD_USER_INPUT`/`WEBHOOK_URL_FORBIDDEN`/`WEBHOOK_ENDPOINT_NOT_FOUND`/`WEBHOOK_WRITE_FORBIDDEN`/`PUSH_SUBSCRIPTION_INVALID`） | 提案 §3.6；F10 |
| `servers/agent-api/src/graphql/resolvers/index.ts` | 修改 | import + `Query`/`Mutation` spread 追加；**不新增类型级 resolver**（`PushStatus` 等由 service 直出，规避 :85-87 登记陷阱） | F10 |
| `servers/agent-api/src/config/index.ts` | 修改 | 增 `vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? ''`、`vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? ''`、`vapidSubject`（`VAPID_SUBJECT` 缺省回退 `mailto:notifications@localhost`）（缺省钥匙串 → 推送降级，不阻塞启动） | 提案 §4.2；F14 |
| `servers/agent-api/src/index.ts` | 修改 | ① import `./migrations/039-notification-collections`（:27-66 区）+ `runMigrations([...])`（:212-253）追加；② Redis gate 内 `notificationWorker.start()`（:299-357 区，置于 `sessionLifecycleSubscriber.start()` 之后）；③ `notificationEventPublisher` 无启动动作（按需调用） | F13 |
| `servers/agent-api/package.json` + `pnpm-lock.yaml` | 修改 | 依赖新增 `web-push`（^3.6.x）+ devDep `@types/web-push`；lock 同步（`pnpm install`） | 提案 §6.2；F12 |
| 测试（先红后绿，§4.1） | 新增/修改 | `services/notification/*.test.ts`（新增：publisher/status-notifier/outbox-service/quiet-hours/preferences/presence/web-push-adapter/webhook-security/webhook-adapter/worker/push-service/webhook-service/settings-service）、`services/todo-service.test.ts`（修改：四创建点入站、异常不影响返回）、`services/session-review-service.test.ts`（修改）、`services/session-lifecycle-subscriber.test.ts`（修改：statusSeq 透传/缺失跳过）、`services/session-sse.test.ts`（修改：presence 键写入/续约/清理）、`services/session.test.ts`（修改：statusSeq 事件字段）、`migrations/039-notification-collections.test.ts`（新增）、`graphql/resolvers/notification.test.ts`（新增）、`graphql/schemas/notification.test.ts`（Phase 0 已建） | TDD §4.1 |

#### agent-controller（零改动）

无改动。理由：`session:status` 由 controller-api 发布（controller-api 是会话状态唯一写方与发布源），agent-controller 不接触该频道；通知出站全部在 agent-api 完成（提案 §2.1 架构图无 agent-controller 参与）。

#### admin-api（零改动）

无改动。理由：通知配置为用户级/工作区级运行时数据，无管理面诉求，不触达 admin-api 独占写集合与计费链路（提案 §1.3）。

#### cloud-controller（零改动）

无改动。理由：通知底座与云电脑工作负载/升级通道无关；Web Push/Webhook 均为 agent-api 出站（提案 §2.1）。

### 3.3 frontend

#### agent-web（PWA 壳 + 通知设置面板 + presence 上报）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/public/manifest.webmanifest` | 新增 | `name`/`short_name`（「ZeroAsh Agent Gear」/「ZAG」）、`start_url:"/"`、`scope:"/"`、`display:"standalone"`、`background_color`/`theme_color` 取 UI/UX Token 导出值、`icons`：192/512/maskable 三张 + `purpose` 声明 | 提案 §5.6；ui-ux-standards §3 |
| `apps/agent-web/public/pwa/icon-192.png`、`icon-512.png`、`icon-maskable-512.png`、`apple-touch-icon-180.png` | 新增 | PWA 图标集（二进制资源，由既有 `favicon.svg` 设计基线导出；maskable 需安全区内缩）。**验收断言三尺寸存在且可 200 访问**（D17） | PRD 功能点 3 |
| `apps/agent-web/public/sw.js` | 新增 | 原生 Service Worker：`install` → `skipWaiting()`；`activate` → `clients.claim()`；`push` → `event.data.json()` 解析 `{title,body,url,eventId,category}` → `showNotification(title,{body,data:{url},tag:eventId,icon,badge})`（同 `tag` 去重）；`notificationclick` → `clients.matchAll` 优先 `focus` 同源窗口并 `navigate(url)`，否则 `openWindow(url)`；`notificationclose` 不做事；**不做 fetch 缓存劫持**（零离线缓存语义，避免与 Vite 产物指纹冲突） | 提案 §5.6；D17 |
| `apps/agent-web/index.html` | 修改 | `<head>` 增 `<link rel="manifest" href="/manifest.webmanifest">`、`<meta name="theme-color" content="...">`、`<link rel="apple-touch-icon" href="/pwa/apple-touch-icon-180.png">`、`<meta name="apple-mobile-web-app-capable" content="yes">` | 提案 §5.6 |
| `apps/agent-web/src/lib/pwa.ts` | 新增 | `isPushSupported()`（`serviceWorker` + `PushManager` + `Notification`）、`registerServiceWorker()`（`navigator.serviceWorker.register('/sw.js')`，失败 `console`-free 静默 + 返回 null）、`urlBase64ToUint8Array()`、`getExistingSubscription()`、`subscribePush(vapidPublicKey)`（`pushManager.subscribe({userVisibleOnly:true, applicationServerKey})`）、`unsubscribePush()`、`permissionState()`；产出 `PushSubscriptionJSON`（endpoint/keys/expirationTime） | 提案 §5.6；F15 |
| `apps/agent-web/src/main.tsx` | 修改 | `window.addEventListener('load', () => void registerServiceWorker())`（幂等、失败静默；注册不阻塞首屏） | 提案 §5.6 |
| `apps/agent-web/src/graphql/queries.ts` | 修改 | 新增 `NOTIFICATION_SETTINGS`（preferences 8 类 + quietHours{enabled,startTime,endTime,timezone} + webActiveSuppression + push{enabled,vapidPublicKey,subscriptions} + webhooks 全字段），独立分支查询（不并入 `SETTINGS_OVERVIEW`，避免拖慢设置页首屏） | 提案 §3.1；D15 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | 新增 `REGISTER_PUSH_SUBSCRIPTION`/`UNREGISTER_PUSH_SUBSCRIPTION`/`TEST_PUSH_NOTIFICATION`/`UPDATE_NOTIFICATION_PREFERENCES`/`TOUCH_NOTIFICATION_ACTIVITY`/`CREATE_WEBHOOK_ENDPOINT`/`UPDATE_WEBHOOK_ENDPOINT`/`DELETE_WEBHOOK_ENDPOINT`/`TEST_WEBHOOK_ENDPOINT` | 提案 §3.1 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | 手写结果类型（对齐 generated，遵循仓内惯例）：`NotificationSettingsQuery` 及各 Mutation 载荷（含 `PushStatus.vapidPublicKey: string \| null`） | frontend-rules L1 |
| `apps/agent-web/src/lib/settings-categories.ts` | 修改 | `SettingsCategoryKey` 增 `'notifications'`；`SETTINGS_CATEGORIES` 增 `{key:'notifications', label:'通知', description:'浏览器推送、事件偏好、免打扰与 Webhook', icon: Bell, heavyOnMobile: true}`；`SECTION_TO_CATEGORY` 映射 `notifications`/`notification`/`notification-section` | F16；D15 |
| `apps/agent-web/src/pages/SettingsPage.tsx` | 修改 | import `NotificationSection`（:35-49 区）+ `renderCategory()` 增 `case 'notifications'`：`<section id="notification-section"><NotificationSection /></section>`（:203-320 区） | F16；D15 |
| `apps/agent-web/src/components/settings/NotificationSection.tsx` | 新增 | 容器：`useQuery(NOTIFICATION_SETTINGS)`（`loading && !data` 才整页骨架，规避 Apollo v4 卸载陷阱）→ 渲染三张卡片（推送 / 偏好 / Webhook）；`refetch` 就地刷新；错误分支局部降级提示 | 提案 §5.7；F16 |
| `apps/agent-web/src/components/settings/NotificationPushCard.tsx` | 新增 | 推送开关（能力检测 / `Notification.permission` 引导 / `vapidPublicKey===null` → 开关禁用 + 「服务端未配置 Web Push」降级提示）、订阅设备列表、「发送测试通知」（`testPushNotification` + sonner 反馈）、授权被拒引导文案；开关切换即 `registerPushSubscription`/`unregisterPushSubscription`（幂等；成功后 refetch） | PRD 功能点 2/4；提案 §5.6；PR #738 评审项 1 |
| `apps/agent-web/src/components/settings/NotificationPreferencesCard.tsx` | 新增 | 8 类事件开关列表（受控本地态，保存时全量提交）、免打扰时段（`enabled` + 双 `type="time"` 输入 + **时区展示与选择**，默认 `Intl.DateTimeFormat().resolvedOptions().timeZone`）、在线抑制模式（OFF/DELAY/SUPPRESS + `delaySeconds` 10~600 数字输入，越界禁用保存并提示）、保存 Toast；**本地态初始化只在首次数据到达时写入**（避免轮询/重拉覆盖输入，frontend-rules 陷阱） | PRD 功能点 4；提案 §5.7 |
| `apps/agent-web/src/components/settings/NotificationWebhookCard.tsx` + `WebhookEndpointDialog.tsx` | 新增 | 列表（名称/地址/作用域/订阅类别/启用态/最近投递结果）、新建/编辑弹窗（URL、密钥（仅写入，不回显）、类别多选、作用域 USER/WORKSPACE）、启停、删除（`ConfirmDialog` 二次确认）、重置密钥（编辑时留空不改）、「发送测试事件」（`WebhookTestResult` 成功/失败文案 + 状态码/耗时）；URL 校验与 SSRF 后端错误码逐字展示；长 URL `min-w-0 truncate wrap-anywhere` 防溢出 | PRD 功能点 5；提案 §5.7；ui-ux §5.3；D4 |
| `apps/agent-web/src/hooks/useUserEventStream.ts` | 修改 | options 增 `onConnectionChange?(state:'open'\|'closed')`（:18-29 区），在 `onopen`/`onerror`/`close` 回调（:65-122 区）通知；**事件分发零变更** | F17；D10 |
| `apps/agent-web/src/hooks/useNotificationPresence.ts` | 新增 | 入参 `{connected:boolean, enabled:boolean}`：`connected && document.visibilityState==='visible'` 时立即 `touchNotificationActivity(visible:true)` + 30s 周期续约；`visibilitychange` 转 hidden → `visible:false`；`pagehide` → `visible:false`；断连 → 停止心跳（键 60s 自然过期）；**失败静默（通知不可用不影响页面）** | 提案 §4.2/§5.4；F17；PR #738 评审项 4 |
| `apps/agent-web/src/components/MainLayout.tsx` | 修改 | 全局 `useUserEventStream`（:114-137）增 `onConnectionChange` 写入本地连接态；挂载 `useNotificationPresence({connected, enabled:Boolean(user)})`（单实例，避免 `SessionView`/`WorkflowInstancePage` 的重复连接重复上报） | F17；D10 |
| `apps/agent-web/src/stores/AuthProvider.tsx` | 修改 | 登出/账号切换时先 `unsubscribePush()` 本地止血，再以**登出前 token** 显式调用 `unregisterPushSubscription`（不依赖已被清除的 localStorage）；3s 超时、失败静默、不阻塞登出，避免跨账号推送泄露 | 前端 Review Blocking 3；PRD §4.2 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | **零改动深链消费**（复用既有 `#interaction-<requestId>`（:337-350）与 `?review=<reviewId>`（:437-461））；仅当实现期发现推送落点缺锚点时补 `?focus=` 消费（D7 兜底，非默认任务） | 提案 §3.5；D7 |
| 测试（先红后绿，§4.1） | 新增/修改 | `src/lib/__tests__/pwa.test.ts`（新增）、`components/settings/__tests__/NotificationPushCard.test.tsx`（新增）、`NotificationPreferencesCard.test.tsx`（新增：8 类全量提交/时区/越界禁用/输入不丢）、`NotificationWebhookCard.test.tsx`（新增：列表/启停/删除确认/测试事件反馈/错误码文案）、`NotificationSection.test.tsx`（新增：三分支降级）、`hooks/__tests__/useNotificationPresence.test.ts`（新增：可见/隐藏/pagehide/断连）、`components/settings/__tests__/NotificationPreferencesCard.browser.test.tsx`（新增：真实交互 + 重拉不丢输入 + 窄视口 `expectNoHorizontalOverflow`）、`NotificationWebhookCard.browser.test.tsx`（新增：长 URL 窄视口溢出） | TDD §4.1 |

#### admin-web（零改动）

无改动。理由：通知偏好与订阅是用户级/工作区级运行时配置，管理后台无对应页面与权限面（PRD §3.4 页面清单仅 agent-web）。

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 迁移 | **唯一迁移** `039-notification-collections.ts`：`ensureIndex` 幂等创建 4 集合 **9 个索引**（含 3 个 unique + 1 个 TTL），无回填（新集合）。`notificationpreferences` 唯一键为复合 `{tenantId,userId}`（D22）。§6 给执行顺序 |
| 依赖安装 | `servers/agent-api` 增 `web-push` + `@types/web-push`（`pnpm install` 更新 `pnpm-lock.yaml`）；无新服务/端口 |
| Aspire | `aspire/AgentGear.AppHost/AppHost.cs`：新增 4 个参数 `vapid-public-key` / `vapid-private-key` / `vapid-subject` / `webhook-ssrf-allowlist`（公钥/私钥缺省空串 → 推送降级；allowlist 缺省空 → 全量 SSRF 拦截），在 agent-api `.WithEnvironment(...)`（:150-166 区）注入；本地/CI 需将 `127.0.0.1:18080,127.0.0.1:18081` 写入 `WEBHOOK_SSRF_ALLOWLIST` 以便 fake 接收方联调；`aspire publish -o aspire/manifest` 重新生成 `docker-compose.yaml` 的 env 段（如该产物入库） |
| 日志 | `component` 取 `notification-outbox` / `notification-worker` / `notification-push` / `notification-webhook`；投递生命周期 `info`（一次投递至多一条，含 `eventId`/`channel`/`attempts`/`durationMs`）；高频细节 `debug`；失败 `logger.error({err,eventId,channel})`；**签名头 / secret / VAPID 私钥 / Authorization 零日志**（`contracts/observability.md` §6.1 `REDACT_PATHS`）；**allowlist 生效时记 `logger.warn({host,port})` 一次启动告警**（生产恒不生效，`NODE_ENV==='production'` 直接忽略该 env） |
| 链路 | `enqueue` 开 span 并把 `traceparent` 写入 Stream 消息（`publishJson` 口径）；Worker 每批 1 span + `messaging.batch.message_count`；Webhook 外发由 undici 自动埋点承接 |
| 指标 | 入站事件数（按 eventType/category）、投递成功/失败/跳过/死信计数、投递延迟（`occurredAt → deliveredAt`）、重试次数分布、Stream 消费 lag、Webhook 端点最近结果（面板已暴露 `lastDelivery*`） |
| 环境变量 | 新增 4 个（3 VAPID + 1 SSRF allowlist，详见 §7.4）；其余阈值全取代码常量（D16） |
| 部署 | 无新增容器/K8s 资源；`deploy/k8s` 零变更（仅 cloud-controller）；发布顺序见 §7.1 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/notification-support.ts` | 新增 | 测试基建：fake Webhook 接收方（`node:http` 监听 127.0.0.1 **固定端口 18080/18081**，与 `WEBHOOK_SSRF_ALLOWLIST` 精确匹配；记录原始 body/headers，可配置响应码/延迟/302 跳转/410）、fake Push 接收方（HTTP endpoint，可配置 201/410/500）、HMAC 验签 helper、`seedTodo`/`seedOutbox`/`seedWebhook`/`seedSubscription`/`seedPreferences` Mongo 直写 helper、`setDue(outboxId)` 时间控制 helper、**`readStreamEntries('notification:dispatch', { fromId })`（`XREVRANGE` 取末条 id 后 `XRANGE` 读取并按 id 去重，Stream 专用）**、`watchRedis` 仅用于 Pub/Sub（`session:status`，复用 `session-experience-support.ts:402-445`） | api-spec §2.3；返工阻塞 3 |
| `tests/api/src/agent-api/notification-outbox.test.ts` | 新增 | API-NT1~9（入站三事件、幂等、statusSeq 缺失跳过、失败分类、退避/死信、租约、索引落地），细则见独立 spec | 提案 §9 |
| `tests/api/src/agent-api/notification-channels.test.ts` | 新增 | API-NT10~19（Push 注册/迁移/发送/410 清理；Webhook 签名脱敏/410 停用/SSRF/3xx/测试事件/工作区可见性） | 提案 §9 |
| `tests/api/src/agent-api/notification-settings.test.ts` | 新增 | API-NT20~28（默认值/校验矩阵/事件开关/免打扰/在线抑制/消解/隔离/presence/零回归） | 提案 §9 |
| `tests/e2e/src/notification-push.spec.ts` | 新增 | E2E-NT1（`isolated`）：设置页「通知」分类 → 推送降级态（本地无 VAPID → 禁用 + 提示）→ 新建 Webhook（fake 接收方固定端口已在 `WEBHOOK_SSRF_ALLOWLIST` 放行）→ 发送测试事件验签成功 → 删除；外加 `manifest.webmanifest` / `sw.js` / 三尺寸图标 200 与 `navigator.serviceWorker` 注册成功断言。共 ≤1 条（`@smoke` 不扩充） | frontend-testing-architecture §6；提案 §9；D23 |
| 既有套件 | 回归 | `tests/api` 全量 + `servers/{agent-api,controller-api}` 单测 + `apps/agent-web` unit/browser 全绿（重点：`permission.test.ts`/`elicitation.test.ts`/`harness-login.test.ts`/`session-review.test.ts`/`session.test.ts` SSE 与待办链路零回归） | PRD §4.3 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261209-feat-notification-outbox-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`schemas/notification.test.ts` T-NTSEQ1）→ Phase 0 先红（gen schema 未建即红）。
  - controller-api（T-NTC1）→ Phase 1 先红：并发 `$inc` 无重号、文档缺失返回 null、`removed` 先取 seq 再删、两处 `publishStatus` 载荷含 `statusSeq`。
  - 模型与迁移（T-NTM1~4）→ Phase 2 先红：四模型字段/索引/默认值；`notificationpreferences` **复合唯一 `{tenantId,userId}`**；`tenant-isolation.test.ts` 31 集合一一对应；迁移 039 `listIndexes` 断言（3 unique/TTL）。
  - 底座服务（T-NTS1~8）→ Phase 2 先红：`eventId` 确定性拼装、撞唯一索引回读忽略、缺 `statusSeq` 跳过、状态分类（完成/失败/断连/主动停止不入站）、退避表与死信、聚合状态收敛、租约并发、`enqueue` 异常吞掉（主流程零影响）。
  - Worker/Stream（T-NTW1~3）→ Phase 2 先红：`XGROUP` 幂等（BUSYGROUP）、批次处理后 `XACK`、tick 兜底扫描、`XAUTOCLAIM` 回收。
  - 渠道适配器（T-NTP1~3 / T-NTH1~5）→ Phase 2 先红：Push 载荷/TTL/urgency、VAPID 未配置 `SKIPPED`、`404/410` 清理、endpoint 归属迁移；Webhook 签名逐字节、头字段、3xx 不跟随、410 停用、SSRF 六类地址与 DNS 绑定、secret 轮换。
  - 偏好与抑制（T-NTS4~6 / T-NTE1~2）→ Phase 2/3 先红：8 类全量覆盖、HH:mm/IANA/delay 校验、跨零点与 `timezone` 判定、顺延与过期放弃、双键抑制 DELAY/SUPPRESS/OFF、Webhook 不受影响、消解判定。
  - GraphQL（T-NTG1~4）→ Phase 3 先红：归属/工作区可见性、错误码逐字、9 Mutation 薄委托、嵌套空对象归一化。
  - 挂点（T-NTS1a / T-NTE1）→ Phase 3 先红：四创建点入站、review 入站、`session:status` 事件 notifier、SSE 连接写/续约/清 presence 键。
  - 前端（T-NTF\* / T-NTFB\*）→ Phase 4 先红：PWA 工具函数、推送降级态、偏好表单全量提交与输入不丢、Webhook 弹窗与删除确认、presence 可见性时序、长 URL 溢出。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如先落单渠道适配器，另一个后置）。
- **重构**：全绿后收敛单一来源——错误码常量表（`notification/errors.ts` 或 service 内常量）、退避/窗口常量单源（`types.ts`）、`NotificationCategory` 枚举单源（模型常量 → schema/守卫/resolver 复用）、SSRF IP 网段判定单函数、前端通知文案集中常量。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：`Session` 增 `statusSeq` 后全局检索 `session:status` 载荷断言（controller-api/agent-api 两侧）回填；`useUserEventStream` 增回调不得改变既有事件分发断言；`session-sse` presence 键写入不得改变既有 SSE 帧序列。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐」同步领域模型（黑板产物「领域模型变更」所列 6 处），实现期**以代码为准回写**：

- **D0-渠道集成 / 00-上下文概览.md + 01-聚合与实体.md**：四聚合字段级明细、投递状态机（聚合态 + delivery 子态）、`eventId` 三类确定性命名、认领租约/退避/死信、适配器失效语义（Push 404/410、Webhook 410）、偏好三维度与作用面、双 Redis 键在线判定、`endpoint` 归属迁移、`vapidPublicKey` 下发 —— 按实现逐字核对回写（含 `deliveries.reason` 若实现引入）。
- **50-会话与交互 / 00-上下文概览.md**：`session:status` 信封增 `statusSeq`（源头 controller-api）、三处事件出口（`todo.created`/`session.status`/`session.review.requested`）与「主动停止不入站」口径。
- **01-通用语言-术语表.md / 02-上下文地图.md**：通知出站 / 渠道适配器 / 投递重试与死信 / 免打扰时段 / Web 活跃抑制 / Webhook 签名术语与集成事件链 → 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **NT**（notification）：`T-NT{SEQ,C,M,S,W,P,H,G,E,F,FB}*` 单测 / `API-NT*` API 集成 / `E2E-NT1` E2E；全仓检索无 `T-NT*`/`API-NT*`/`E2E-NT*` 冲突（F18）。方法组合沿用「真实 Mongo/Redis + fake Webhook/Push 接收方 + 真实 Socket.IO fake controller」分层覆盖（Test Pitfalls：fake 需带延迟/不应答/异常码变体暴露竞态）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-NTSEQ1 | schema 双写守卫 | 契约↔`schemas/notification.ts` 双向同现（5 枚举、10 类型、8 input、Query+9 Mutation、`vapidPublicKey`/`timezone`）；Mongoose 枚举三方比对；**先红** |
| 单测（controller-api） | T-NTC1 | statusSeq 源头 | 并发 10 次 `nextStatusSeq` 得 1..10 无重号；文档缺失返回 null；`publishStatus` 载荷含 `statusSeq`；`removed` 先取后删；`ended`（CONTROLLER_OFFLINE）含 seq |
| 单测（模型/迁移） | T-NTM1~4 | 四聚合与索引 | 字段/默认值/枚举逐字；`eventId`/`{tenantId,userId}`(prefs)/`endpoint` 唯一索引；TTL 30 天；`tenant-isolation.test.ts` 31 集合且 filter 注入 `tenantId`；跨租户同用户偏好双文档不撞 E11000 |
| 单测（底座） | T-NTS1 | 入站装配与脱敏 | `eventId` = `todo:<id>`/`review:<id>`/`session:<id>:<status>:<seq>`；payload 仅摘要+深链+引用 id（无 code/密钥/对话）；deepLink 基址 = `config.frontendUrl` |
| 单测 | T-NTS2 | 幂等与旁路 | 同 `eventId` 重复入站单文档；`create` 异常/E11000 回读；`XADD` 失败仅 warn；`enqueue` 任意异常不抛（主流程零影响） |
| 单测 | T-NTS3 | 状态分类与缺失跳过 | `idling+promptCompleted` → COMPLETED；`disconnected` → DISCONNECTED；`ended+error` → FAILED；`ended` 无 error / `removed` / `running` 不入站；缺 `statusSeq` 跳过 + warn |
| 单测 | T-NTS4 | 投递策略 | 退避 1s/5s/30s/2min；第 4 次失败 `DEAD_LETTER`；`DELIVERED`/`DEAD_LETTER` 聚合收敛；`nextRetryAt` 取未终态最小值 |
| 单测 | T-NTS5 | 免打扰 | 跨零点命中；`timezone` 判定（`Asia/Shanghai` vs `UTC` 同时刻不同结果）；顺延至时段结束；出时段已消解/过窗口 → `SKIPPED('quiet-hours-expired')`；Webhook 不受影响 |
| 单测 | T-NTS6 | 事件开关与消解 | 关闭类别 → `SKIPPED('preference-off')`；Todo 已响应 / Interaction 非 PENDING / Review 非 PENDING → `SKIPPED`；站内待办与 SSE 不受影响 |
| 单测 | T-NTS7 | 在线抑制 | 双键均存在 + `DELAY` → 顺延 `delaySeconds`；`SUPPRESS` → `SKIPPED('web-active')`；`OFF` → 直接投；任一键缺失视为离席；Webhook 恒投 |
| 单测 | T-NTS8 | 租约与设置默认值 | 租约期内同单不可二次认领；过期可重认领；`getNotificationSettings` 无文档返回 8 类全开 + 默认免打扰/抑制且**不落库**；空嵌套对象归一化 |
| 单测（Worker） | T-NTW1~3 | Stream 消费与兜底 | `XGROUP CREATE MKSTREAM` 幂等（BUSYGROUP 忽略）；`processDue` 批处理后 `XACK`；tick 扫描 `{PENDING,nextRetryAt<=now}` 补投；`XAUTOCLAIM` 回收 idle >60s |
| 单测（Push） | T-NTP1~3 | 推送适配器 | 载荷 ≤4KB 且 `urgency`/`TTL` 按类别；VAPID 未配置 → `SKIPPED('web-push-not-configured')`；404/410 → 删订阅 + `SKIPPED`（不计失败不重试）；endpoint 归属迁移（A→B 覆盖、A 注销 no-op） |
| 单测（Webhook） | T-NTH1~5 | 签名与安全 | HMAC 覆盖原始字节（改一字节即验签失败）；三头逐字；3xx 不跟随记失败；410 停用端点；SSRF 六类地址 + `localhost`/内嵌凭据 + DNS 绑定（rebinding 场景连接已校验 IP）；**`WEBHOOK_SSRF_ALLOWLIST` 精确 `host:port` 命中放行、同主机其它端口/默认端口仍拒绝、`NODE_ENV==='production'` 恒忽略**；secret 6~128 校验与轮换 |
| 单测（GraphQL） | T-NTG1~4 | resolver 薄层 | 未登录 `Not authenticated`；错误码 `BAD_USER_INPUT`/`WEBHOOK_URL_FORBIDDEN`/`WEBHOOK_ENDPOINT_NOT_FOUND`/`WEBHOOK_WRITE_FORBIDDEN`/`PUSH_SUBSCRIPTION_INVALID` 逐字；`resolvers/index.ts` 无新增类型级 resolver；三分支降级 |
| 单测（挂点） | T-NTE1~2 | 事件源与 presence | 四创建点均入站（harness 幂等 upsert 亦入站且去重）；`createForMcp` 入站；`session:status` notifier 接入且既有 billing/idleEdge 零变更；SSE 建连 SET/心跳续约/最后断开 DEL，事件帧序列不变 |
| 前端（unit） | T-NTF1~5 | PWA 与设置 | `registerServiceWorker` 失败静默；`urlBase64ToUint8Array`；推送降级（`vapidPublicKey=null` 禁用 + 文案）；8 类全量提交 + HH:mm/IANA/delay 校验；输入不被重拉覆盖；Webhook 删除二次确认与测试结果反馈 |
| 前端（browser） | T-NTFB1~2 | 真实布局 | 通知面板真实交互闭环；长 URL/长描述窄视口 `expectNoHorizontalOverflow`（`grid-cols-1`+`min-w-0`+`wrap-anywhere`） |
| API 集成 | API-NT\* | 见独立 spec | [[20261209-feat-notification-outbox-api-spec.md]] §4（API-NT1~28） |
| E2E | E2E-NT1 | PWA/设置/Webhook 黄金路径 | `manifest`+`sw.js`+图标可访问、SW 注册成功；设置页通知分类可用；推送降级态正确；Webhook 创建 → 测试事件 → fake 接收方验签 → 删除（`isolated`） |
| 回归 | 既有全量 | 零回归 | SSE 站内提醒（permission/elicitation/harness_login/session_review）载荷与行为逐字不变；`tests/api` 全量 + 两服务单测 + 前端 unit/browser 全绿；`session:status` 加性 `statusSeq` 不破坏既有消费方 |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与迁移执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `notificationoutbox`（全新） | agent-api 唯一写方（controller-api / agent-gear 不读不写） | 不存在 | 提案 §4.1 全字段 + `deliveries[]` 子记录；索引 `eventId` unique、`{userId,createdAt}`、`{status,nextRetryAt}`；TTL 30 天；无用户查询面 | **迁移 039** `ensureIndex` 幂等创建（无回填） |
| `notificationpreferences`（全新） | agent-api 唯一写方 | 不存在 | **复合唯一 `{tenantId:1,userId:1}`**（`uniq_notification_preferences_tenant_user`，偏好按租户隔离；不设单独 `userId` 唯一）；8 类开关默认全开；`quietHours{enabled,startTime,endTime,timezone}`；`webActiveSuppression{mode,delaySeconds}` | 迁移 039；D22 |
| `pushsubscriptions`（全新） | agent-api 唯一写方 | 不存在 | `endpoint` unique + `userId` index + `tenantId` + `keys{p256dh,auth}` + `expirationTime`/`userAgent`/`lastUsedAt` | 迁移 039 |
| `webhookendpoints`（全新） | agent-api 唯一写方 | 不存在 | `scope`/`userId`/`workspaceId`(可空)/`tenantId`/`name`/`url`/`secretEncrypted`/`eventCategories`/`enabled`/`lastDelivery*`；索引 `{scope,userId}`、`{scope,workspaceId}` | 迁移 039 |
| `sessions.statusSeq` | controller-api 分配（唯一写方）；agent-api 只读镜像 | 不存在 | `Number` 默认 0，会话内单调；仅 `session:status` 信封携带 | 无（schema 增量，Mongo 无迁移） |
| `todoitems` / `sessionreviews` / `sessioninteractions` | 不变 | 不变 | 零 schema 变更（仅服务层增加入站调用） | 无 |

**迁移执行顺序**：

1. `Session.statusSeq`（controller-api + agent-api 镜像）与 `contracts/` 落文件（Phase 0/1）。
2. 四聚合模型落地（agent-api 单服务）→ **迁移 039**（`ensureIndex` 幂等；`notificationpreferences` 建复合唯一 `{tenantId,userId}`；新集合 `autoIndex` 开/关均安全；无回滚脚本——新集合留库无害；索引无需 drop）。
3. `TENANT_ID_COLLECTIONS` 追加 4 项 + `tenant-isolation.test.ts` 计数改 30（存量环境不重跑 013，新集合创建即带 `tenantId`）。
4. 底座服务/Worker/适配器（Phase 2）→ GraphQL 与挂点（Phase 3）→ 前端（Phase 4）。
5. 迁移编号注意：`origin/main` 现最大为 **036**（`036-session-checkpoints.ts`），本迁移定 **037**；若合入顺序变化导致 037 被占用，落地时按迁移目录最大编号 +1 重排并同步 `component` 命名与 `index.ts` 导入/数组登记（F6）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（`contracts/notification.graphql` / `notification-webhook.md` / `mcp-forward-redis.md` 与手写 schema 双写全等，T-NTSEQ1 先红后绿）；`pnpm -r test` + `pnpm -r run build` + `pnpm --dir apps/agent-web run lint` + `graphql:check` 全绿；`web-push` 依赖已入 lock。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **controller-api**（`Session.statusSeq` + 两处 `publishStatus` 携带 seq；旧 agent-api 忽略加性字段，零行为变化）；
   2. **agent-api**（迁移 039 + 四聚合 + Worker + GraphQL + 挂点 + presence 键；对旧 controller-api 缺 `statusSeq` 时**跳过 session.status 入站**（宁漏勿重，D2），Web Push 未配 VAPID 时静默降级）；
   3. **agent-web**（PWA 壳 + 通知设置 + presence；对旧 agent-api 会因查询新字段报错，**必须最后发**；旧前端无 SW/无设置入口则零行为）。
3. **无灰度开关**：通知为显式开启（用户订阅/配置 Webhook）才生效；底座异常仅记日志。推送能力由 VAPID 是否配置决定（未配置 → 前端禁用开关 + 降级提示）。
4. **验证冒烟**（真实环境）：
   1. 设置页「通知」分类可打开，未配 VAPID 时推送开关禁用且文案正确；
   2. 配置 VAPID 后开启推送（桌面 Chrome）→ 切走标签页 → 触发权限审批 → 3 秒内收到系统推送 → 点击直达会话并聚焦审批卡片（iOS 需先「添加到主屏幕」）；
   3. 新建 Webhook（指向外部测试接收器）→ 「发送测试事件」验签通过 → 触发真实审批事件收到签名回调且载荷无代码正文；
   4. 关闭某事件类别 / 设置免打扰 / 切到页面可见状态 → 对应外部推送被抑制，站内待办与 SSE 零影响；
   5. 让 Webhook 指向 500 接收方 → 面板显示失败并在退避后重试 → 超限后停止（死信）；
   6. 让 Webhook 指向内网地址 → 保存被拒并提示；
   7. 会话正常完成/主动停止/失败/断连四种情形，分别确认推送到达与「主动停止不打扰」。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api → controller-api（与发布相反；**前端必须先退**——旧 agent-api 无通知字段，新前端查询会报错）。
- **交叉兼容**：旧 agent-web 无 SW/设置入口/ presence（不订阅、不写键，`notification:presence` 缺失 → 视为离席，仅影响抑制判定，推送更积极但正确）；旧 agent-api 忽略 `statusSeq`（零影响）；旧 controller-api 不发 `statusSeq` → 新 agent-api 跳过 `session.status` 通知（`todo.created`/`review` 通知不受影响）。
- **数据兼容**：四新集合回退后无人读写，留库无害（TTL 30 天自动清理 outbox）；`Session.statusSeq` 为加性字段，旧消费方忽略；迁移 039 仅建索引，无需回滚脚本。
- **运行期止损**：① 清空 `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` 并重启 agent-api → 推送降级（新订阅无法建立、存量投递 `SKIPPED`），Webhook 不受影响；② 如需全量停外发，回退 agent-web（切断设置入口）并可由运维批量 `enabled:false` 停用 Webhook 端点；③ Worker 异常不影响主链路（旁路），必要时回退 agent-api 版本。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component` 取 `notification-outbox`/`notification-worker`/`notification-push`/`notification-webhook`；入站/投递/重试/死信/订阅清理/端点停用各 `info`/`error` 至多一条（`eventId`/`channel`/`attempts`/`durationMs`）；高频细节 `debug`；**签名头、secret、VAPID 私钥、Authorization 零日志**。
- **指标口径**：入站量（按 eventType/category）、投递成功率（按渠道）、`SKIPPED` 原因分布（preference-off / quiet-hours-expired / web-active / subscription-gone / endpoint-gone）、死信率、投递延迟 P50/P95、Stream 消费 lag、Webhook 端点失败率。
- **告警口径**：① 死信率突增（接收方长期不可达 / 签名/SSRF 逻辑异常）；② 投递延迟 P95 > 3s（离席送达 SLA 破线）；③ Worker lag 持续增长（Stream 消费阻塞 / 认领租约泄漏）；④ `webhook` `WEBHOOK_URL_FORBIDDEN` 写入拒绝突增（配置误用或攻击尝试）；⑤ Push `404/410` 清理量突增（浏览器订阅批量失效，提示 VAPID 轮换或推送服务异常）；⑥ `enqueue` 异常率（底座写库/XADD 故障，虽旁路但需可知）。
- **不变量看护**：`enqueue` 异常不影响主会话/审批/评审链路；同一 `eventId` 永不双投；`session.status` 缺 `statusSeq` 宁漏勿重；Webhook 载荷无代码正文/密钥/完整对话；免打扰与在线抑制不影响 Webhook；Push `404/410` 不计失败。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| `VAPID_PUBLIC_KEY` | agent-api | **新增** | 空串 | Web Push VAPID 公钥（base64url）；空 → `PushStatus.vapidPublicKey=null`，前端禁用推送并降级提示 |
| `VAPID_PRIVATE_KEY` | agent-api | **新增** | 空串 | VAPID 私钥（仅服务端；禁止入日志/镜像层） |
| `VAPID_SUBJECT` | agent-api | **新增** | `mailto:notifications@localhost` | VAPID `sub`（`mailto:` 或 https URL），须与推送服务登记一致 |
| `WEBHOOK_SSRF_ALLOWLIST` | agent-api | **新增** | 空串 | 逗号分隔精确 `host:port`（如 `127.0.0.1:18080`），**仅 `NODE_ENV !== 'production'` 生效**；仅用于本地/CI fake 接收方联调，命中仍受协议/凭据/主机名规则约束；生产环境恒忽略并记一次 warn（D23） |
| `PUBLIC_BASE_URL` / `FRONTEND_URL` | agent-api | 复用 | 见 config | 深链基址取 `FRONTEND_URL`（`config.frontendUrl`）；`PUBLIC_BASE_URL` 仍为 API 基址 |
| `CREDENTIAL_ENCRYPTION_KEY` | agent-api | 复用 | 全零占位（dev） | Webhook secret AES-256-GCM 加密；生产必须显式配置 |
| `MONGODB_URI` / `REDIS_URI` | agent-api | 复用 | 本地默认 | 四集合持久化 / `notification:dispatch` Stream / `notification:presence:*` / `notification:sse:*` |
| `OTEL_*` / `LOG_LEVEL` | 全部 | 复用 | — | 可观测性导出与日志级别（未设 OTLP endpoint 零外发） |
| — | — | 其余无新增 | — | 退避 1s/5s/30s/2min、租约 60s、tick 30s、批次 ≤50、TTL 30 天、抑制 10~600s、窗口 15/30/5min 均为代码常量（D16） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | 事件源现状：`TodoService`（`services/todo-service.ts:69`，单例 :398）四创建点 `createPermissionTodo`(:88)/`createWorkflowInterventionTodo`(:138)/`createElicitationTodo`(:160)/`createHarnessLoginTodo`(:191，`findOneAndUpdate` 幂等 upsert，`created` 判定 :229)；**service 自身不 publish**，SSE 由 `permission-subscriber.ts:128/140`、`elicitation-subscriber.ts:133/148`、`harness-login-subscriber.ts:143/191` 调 `pushToUser`；`SessionReviewService.createForMcp`(:77-98) 落库后 `notify`(:68-74) 仅 SSE |
| F2 | `TodoItem` 模型（`models/todo-item.ts`）：`userId`(:7)/`tenantId`(:8)/`type`(:9 四值)/`priority`/`data.sessionId`/`elicitationData.sessionId`/`harnessLoginData.sessionId`/`resolution`(:54 五值，null=PENDING)/`expiresAt`(:52 TTL)；**无 `workspaceId`**；`applyTenantScope`(:66)。`SessionReview`（`models/session-review.ts`）`status` 五值(:32-36)，**无 `workspaceId`**，`applyTenantScope`(:46) |
| F3 | `session:status` 现状：controller-api `AcpSessionManager.publishStatus`(:2764，payload 白名单 :2765-2780，`publish` 于 :2781)、`SessionCommandService.publishStatus`(:506-510，三处 `ended`+`CONTROLLER_OFFLINE`)；另有 `socketio.ts:723-729` 协议不匹配非状态消息；**无 `statusSeq`**（全仓 0 匹配）；`Session.status` 六态（controller-api `models/session.ts:20`；agent-api `models/session.ts:23`）；`removed` 仅事件值（:550 删文档后发布）。agent-api 三个独立订阅者（`session-sse.ts:353-417`、`session-lifecycle-subscriber.ts:24-119`、`mcp-endpoint-subscriber.ts:22-67`）+ 进程内 `SessionService.onSessionStatus`(:246)/`notifySessionStatus`(:254) 与 `SessionStatusEvent`(:107-115) |
| F4 | controller-api CAS 均以 `status` 过滤 `findOneAndUpdate`（如 :1501-1507/:1511-1522/:1612-1625/:1649-1655），发布仅在匹配成功后；`cleanupFailedSession` :549 删除 → :550 发布 `removed`；`startSession` 失败 :419-420 无条件写 `ended` → :420 发布。→ `statusSeq` 必须独立原子自增，不能依赖 CAS 返回值 |
| F5 | 可靠投递先例：`cloud-controller` `billingoutbox`（`eventId` 唯一 + `claimedAt/claimedBy` 认领租约 + 毒消息隔离 + relay 重试）——机制可对标；agent-api 后台 Worker 先例 `interrupt-retry-scheduler.ts`（`INTERRUPT_RETRY_POLL_INTERVAL_MS=30_000` :12、`scan()` :69-135、`scanning` 防重入、`KeyedMutex`、`index.ts:297` 注册、注明单实例约束）→ 新 Worker 以认领租约替代单实例约束 |
| F6 | 迁移：`src/migrations/` 最大编号 **036**（`036-session-checkpoints.ts`）；runner 无 glob 自动发现——`index.ts` :27-66 import + :212-253 `runMigrations([...])` 手工登记（按 name 去重执行）；`ensureIndex(collection, keys, options)`（`index-utils.ts:63-67`，`name` 必填，幂等并清理同名自动索引）；`TENANT_ID_COLLECTIONS` 定义于 `013-tenant-id-backfill.ts:29`（现 26 项） |
| F7 | `tenant-isolation.test.ts`：`CASES` :44-71（26 项）、`TENANT_ID_COLLECTIONS` 长度与集合名逐项断言 :80-122、逐集合 `tenantId` 注入断言 :124-142 → 新增带 `userId` 集合必须双注册并把 26 改 30，否则红 |
| F8 | `applyTenantScope`（`tenant-scope.ts:144-178`）：**仅当 filter 含标量 `userId`** 才注入 `tenantId`（`injectFilterObject` :76-87），无 `userId` 的查询不注入；`userOwnedFilter(userId)`（`workspace-context.ts:98-101`）= 有工作区上下文 `{userId,tenantId}`、无上下文 `{userId}`；`actorFilter` 有上下文返回 `{}`（依赖 workspace-scope 插件）。`applyWorkspaceScope`（`workspace-scope.ts:143-193`）对**所有**查询注入 `workspaceId ∈ 可见集`，`readOnly` 上下文写操作抛 `global workspace is read-only`；混合 scope 集合不能直接挂（会隐藏 USER 行，同 `knowledgebases` 不挂插件的先例） |
| F9 | GraphQL：`contracts/*.graphql` **运行时不加载**，agent-api 用 `src/graphql/schemas/*.ts` 手写模板 + `schemas/index.ts` 数组（:1-30）；resolver 在 `resolvers/index.ts` 手工 spread（:25-126，类型级 resolver 未登记不生效 :85-87）；契约↔手写双写测试先例 `schemas/cloud-host.test.ts:14-51`（`definitionPrint` 逐字）与 `schemas/auth.contract.test.ts:9-60`（AST `printType`）；`GraphQLError(msg,{extensions:{code}})` 惯例；错误白名单先例 `resolvers/session.ts:33` |
| F10 | 前端 codegen 自动收录全部非 `admin-*` 的 `contracts/*.graphql`（`apps/agent-web/codegen.ts:9-12`，注释「共 21 份」需同步 22）；生成物 `src/graphql/generated/{schema,operations}.ts`；`graphql:codegen`/`graphql:check` 脚本（`package.json:17-18`） |
| F11 | 设置页：`SettingsPage.tsx` 单聚合 `SETTINGS_OVERVIEW`(:99-104) + `renderCategory()` switch(:203-320) + 分类由 `settings-categories.ts` 的 `SETTINGS_CATEGORIES`(:30-38) 与 `SectionToCategory`(:41-74) 决定；`SettingsOverviewContext`（`stores/settingsOverview.ts:8-24`）`{data,loading,error,refetch}`；已有 7 分类 |
| F12 | `web-push` **未安装**（`servers/agent-api/package.json` 无依赖、lock 无条目、全仓无 `vapid`/`webpush` 代码）；`undici ^7.30.2` 已在依赖（:46）；`services/crypto.ts` `encrypt/decrypt`（`EncryptedData{iv,ciphertext,tag}`，AES-256-GCM，:16-38）可复用；`config.credentialEncryptionKey`(:32) |
| F13 | `src/index.ts`：OTel 首行 import；subscriber 注册于 Redis gate（:299-357）；`interruptRetryScheduler.start()` :297；迁移 import :27-66、`runMigrations` :212-253；`app.listen` :359 后启动定时任务 |
| F14 | `config/index.ts` 手写 env（非 zod）：`publicBaseUrl`(:45 `PUBLIC_BASE_URL`)、`frontendUrl`(:42 `FRONTEND_URL`，缺省 `http://localhost:5173`)、`credentialEncryptionKey`(:32)；**无 VAPID/PUSH 配置** |
| F15 | agent-web PWA 现状：`public/` 仅 `404.html`/`favicon.svg`/`icons.svg`；`index.html:1-13` 无 manifest/theme/apple meta；`vite.config.ts` 无 PWA 插件（base 默认 `/`、outDir 默认 `dist`）；全仓无 `serviceWorker`/`manifest`/`web-push` 引用；`main.tsx:23-40` `bootstrap()` 为注册落点 |
| F16 | 深链现状：`App.tsx:46-47` `sessions/:id` 由 `SessionPageRoute` **按 pathname** key 重挂载（query 变化不重挂载）；`SessionView.tsx:337-350` 已消费 `#interaction-<requestId>`（`PermissionDialog.tsx:31-33` 生成），`:437-461` 已消费 `?review=<reviewId>` 并 `history.replaceState` 清理；工作流 `/workflows/:id`（`App.tsx:49`）且 `WorkflowInstancePage.tsx:106-120` 消费 `?continue=1` → **深链可全部复用，无需新增 `?focus=`**（D7） |
| F17 | SSE/可见性：`useUserEventStream.ts`（`/api/user/stream`，backoff :31-32/:113-122，事件 switch :81-110）；在 `MainLayout.tsx:114-137`、`SessionView.tsx:396-408`、`WorkflowInstancePage.tsx:95-100` **三处各建一条连接**；无全局连接注册表；`document.visibilityState` 仅 `useWorkspaceContextSync.ts:36-48` 使用；`session-sse.ts` `userConnections`(:21) 为**进程内存**（多副本不可用，D2 提案已否） |
| F18 | `session-sse.ts`：用户连接 `addUserConnection`(:319-350)（:332-334 30s 心跳，:344-350 close 清理）；会话连接每连接独立 Redis 订阅清单 :148-156（含 `session:checkpoint` :156）；`pushToUser`(:548-562) 同时写会话连接与 userConnections |
| F19 | 测试基建：`tests/api` vitest 串行（`fileParallelism:false`）；`createFrontUser`（`support/front-users.ts:117-150`）；`openUserStream`（`support/user-stream.ts:20-101`）；会话 SSE 读取样板 `session.test.ts:1021-1048`；fake controller 注册 `session.test.ts:196-212`、变体 `session-queue.test.ts:180-270`；`watchRedis`（`session-experience-support.ts:402-445`）；`personalGlobalWorkspaceId`（`support/workspace-fixtures.ts:10-20`）；既有事件源用例 `permission.test.ts`/`elicitation.test.ts`/`harness-login.test.ts`/`session-review.test.ts` |
| F20 | 前端测试：vitest `unit`(jsdom)/`browser`(Chromium) 两 project（`vite.config.ts:41-70`）；`renderWithProviders` + `MockedProvider`（`src/test/browser/render.tsx:14-32`）；`expectNoHorizontalOverflow`（`src/test/browser/layout.ts:37-48`）；**无 MSW** |
| F21 | 既有 `SettingsOverview` 聚合不轮询（Contract `settings.graphql` 头注释），设置页 `loading && !data` 才骨架（frontend-rules Apollo v4 陷阱）；sonner 全局 `Toaster`（`App.tsx:37`），`toast.*` 惯例 |
| F22 | `tests/e2e` Playwright：`isolated`/`serial` 两 project；`serial` 仅全局状态用例（`playwright.config.ts:15-36`）；E2E 与 API **禁止并行**（`tests/*/AGENTS.md`）；`@smoke` 现 25 条不扩充 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 契约落点 **3 文件**（`notification.graphql` / `notification-webhook.md` / `mcp-forward-redis.md`）+ agent-api 手写 schema 双写守卫；**不新建 `contracts/AGENTS.md`**；`apps/agent-web/codegen.ts` 注释「共 21 份」同步改 22 | F9/F10；提案 §3 为唯一输入口径；契约运行时不被加载，双写守卫是唯一漂移防线 |
| D2 | `statusSeq` **持久化在 `Session` 文档**（controller-api schema `$inc` 原子自增，agent-api 只读镜像），**不用 Redis INCR**；`removed` 先取后删；缺 `statusSeq` 跳过入站；`ended` 无 error（用户主动停止/归档）**不入站** | F3/F4；Redis 重启/清库会让序号回绕并击穿 `eventId` 唯一索引（历史事件 30 天内仍可撞）；Mongo `$inc` 持久单调；「用户自己的操作不需要推送」是 PRD 体验口径 |
| D3 | 事件挂点唯一位置：`TodoService` 四创建点（service 内、subscriber 之外）+ `SessionReviewService.createForMcp` + `session-lifecycle-subscriber` 的 status notifier；subscriber 保持只推 SSE | F1；提案 §5.1「严禁业务订阅器直连外部渠道」；service 内挂载天然覆盖所有调用方（含 workflow orchestrator 直调 `createWorkflowInterventionTodo`） |
| D4 | **WebhookEndpoint 只挂 `applyTenantScope`**（`userId` = 创建者，恒写），不挂 `applyWorkspaceScope`；工作区级可见性/写权限由 `webhook-service` 显式按 `getWorkspaceContext()` 可见集 + `assertWorkspaceWritable` 判定 | F8：`applyWorkspaceScope` 对所有查询注入 `workspaceId∈可见集`，混合 scope 集合会把 USER 级（`workspaceId=null`）行全部隐藏；`knowledgebases` 已有「不挂插件、服务层显式判定」先例；跨租户仍由 workspaceId 全局唯一 + 可见集约束兜底 |
| D5 | 用户级三集合（outbox / preferences / push）一律用 `userOwnedFilter(userId)` 或**显式 `{userId, tenantId}`** 过滤，**禁止 `actorFilter`**（有工作区上下文时返回 `{}`，未挂 workspace 插件的集合会退化为无过滤）；`preferences-service` 的 `tenantId` 由调用方显式传入（GraphQL 取 `getWorkspaceContext()?.tenantId`，Worker 取 `outbox.tenantId`），无上下文时回退 `userId`（personal 租户口径） | F8；`session-review.ts` 同款先例与注释（「禁止仅按 tenantId 过滤」）；D22 |
| D6 | Web Push 传输 seam：`WebPushChannelAdapter` 构造注入 `generateRequestDetails`（默认 `webpush.generateRequestDetails`）与 `request`（默认 `fetch`），**加密/VAPID 仍由 web-push 库生成**，只把最终 HTTP 传输改为可注入 fetch；API 测试以 127.0.0.1 fake HTTP 接收方验证**真实 web-push 加密链路与响应分类**（不 mock 加密；仅经 `WEBHOOK_SSRF_ALLOWLIST` 放行 Webhook 接收方，Push endpoint 不走 SSRF 校验） | F12；避免「mock 掉加密后假绿」；404/410/500 分类必须由真实 HTTP 响应驱动。**实现期发现**：`webpush.sendNotification` 硬编码 https 客户端，无法向本地/CI 的 http fake 接收方发送；改用 `generateRequestDetails` 产出加密请求后经 `fetch` 发送，保留库内 RFC 8291 加密与 VAPID JWT，同时满足 D6 的真实链路目标（API-NT12/13 已实测通过） |
| D7 | 深链**复用既有前端语义**，不新增 `?focus=`：交互类（权限/提问/Harness 登录）`/sessions/:id#interaction-<requestId>`；评审 `/sessions/:id?review=<reviewId>`；工作流人工介入 `/workflows/<instanceId>`；会话状态 `/sessions/:id` | F16：`SessionPageRoute` 按 pathname 重挂载，新增 query 参数需额外消费逻辑；既有 hash/`?review=` 已被 `SessionView` 正确处理，零前端改动、零回归风险 |
| D8 | `deepLink` 基址取 `config.frontendUrl`（**不是** `publicBaseUrl`，后者是 agent-api API 地址）；通知标题/摘要为定长中文短语 + 会话标题（截断 80 字符），**不含对话内容/工具入参原文**（权限类只写工具名） | F14；API 基址拼前端路由会 404；隐私面最小化（提案 §7.2） |
| D9 | SSRF 采用 `undici.Agent` 自定义 `lookup` 钩子绑定已校验 IP（解析-校验-连接原子化）+ `redirect:'manual'`；写入期与每次发送前**双重校验**；**测试/开发放行仅经 `WEBHOOK_SSRF_ALLOWLIST` 精确 `host:port` 白名单（默认空、`NODE_ENV==='production'` 恒忽略）**，命中仅跳过 IP 段校验、协议/凭据/主机名规则仍生效（`127.0.0.1` 默认端口与其它端口仍拒绝）；发送期拦截按 `FAILED`（可重试），持续命中由退避收敛至死信（不立即终态，允许用户修好地址后恢复） | 提案 §5.5；返工阻塞 2；不确定按可重试（失败分类不对称原则）；防止「配置修好后永远不恢复」 |
| D10 | presence 双键写入职责：`notification:sse:{userId}` 由 `session-sse.addUserConnection` SET/心跳续约/最后断开 DEL；`notification:presence:{userId}` 仅由前端 `touchNotificationActivity` 写入；抑制判定只 `EXISTS` 两键 | F17/F18；PR #738 评审项 4；Worker 可能在任意 Pod，读本进程 `userConnections` 会误判 |
| D11 | 免打扰时效窗口：优先用 `TodoItem.expiresAt`（存在时，审批/提问已带）；无 `expiresAt`（状态类/工作流介入）用 `occurredAt + 5min`；命中免打扰则 `nextRetryAt = nextQuietHoursEnd()`，出时段投递前复查「消解 + 窗口」 | 提案 §5.4；与既有 15/30 分钟交互超时对齐，避免「免打扰补发已过期事件」 |
| D12 | Worker 消费：`XGROUP CREATE ... MKSTREAM` 幂等（忽略 `BUSYGROUP`）、`XREADGROUP COUNT 50 BLOCK 5000`、处理完 `XACK`、`XAUTOCLAIM` 回收 idle >60s；**Stream 仅唤醒**，30s tick 以 Mongo `nextRetryAt` 为事实源兜底 | F5；提案 §3.4；Redis Stream 为全仓首次使用，需显式建档与僵尸消息回收 |
| D13 | 迁移定 **037**（`origin/main` 已含 036）；**9 索引**一次建齐（含 3 unique + 1 TTL）；无回填；`TENANT_ID_COLLECTIONS` 追加 4 项但**存量环境不重跑 013**（新集合创建即写 `tenantId`），追加只为新环境与断言一致 | F6/F7 |
| D14 | 投递状态与原因：`deliveries[].status` 五态（`PENDING/DELIVERED/FAILED/SKIPPED/DEAD_LETTER`），`SKIPPED` 复用 `lastError` 存原因常量（不新增 `reason` 字段，避免与提案 schema 漂移；原因常量集中在 `types.ts`） | 提案 §4.1 字段表无 `reason`；面板不展示原因，日志/测试需要可读原因 |
| D15 | 设置入口为**独立第 8 分类 `notifications`**（不复用 `account` 锚点），`NOTIFICATION_SETTINGS` 独立查询**不并入 `SETTINGS_OVERVIEW`** | F11；通知面板有 Webhook 弹窗/写操作，并入聚合会让设置页首屏被写路径与体积拖慢；独立分支天然可按需 refetch |
| D16 | 业务阈值全部取代码常量（退避 1/5/30/120s、租约 60s、tick 30s、批次 50、TTL 30 天、抑制 10~600s、窗口 15/30/5min、推送 TTL/urgency）；**运行期开关仅 4 个 env**（3 VAPID + `WEBHOOK_SSRF_ALLOWLIST`，后者仅非生产生效且精确 `host:port`） | 同仓先例（#721 D15）；allowlist 为联调/集成测试必需的最小放行面，生产恒不生效 |
| D17 | PWA 图标提交 **PNG 192/512/maskable-512 + apple-touch-icon 180**（设计导出，二进制入库）；SW 不做 fetch 缓存劫持、`skipWaiting`+`clients.claim`；注册在 `load` 后且失败静默 | 提案 §5.6；iOS Safari 不支持 SVG `apple-touch-icon`；缓存劫持会与 Vite 指纹产物冲突；通知能力不得影响页面可用性 |
| D18 | `enqueue` 顺序：先 `create` Outbox（撞 E11000 回读忽略），再 `XADD`；`XADD` 失败只 `warn`（不抛、不回滚 Outbox）；整函数 try/catch 兜底 | 提案 §5.1；Mongo 为事实源，Stream 丢失由 tick 兜底；业务侧绝不感知 |
| D19 | Webhook 签名与发送使用**同一份 `Buffer`**（`JSON.stringify` 一次 → 签名 → body 原样发送），不二次序列化 | 提案 §3.2「签名覆盖原始请求体字节」；二次序列化会因键序/空格导致验签失败 |
| D20 | 计划期不修改提案与 PRD 设计；**代码事实与提案冲突项仅两处**：① 提案 §6.2「依赖既有 `session-sse.ts` 用户连接表」与 D10/提案 §4.2 双键口径不一致 → 以提案 §4.2 与评审结论为准（不读内存表）；② 提案 §3.5/§5.6 的 `?focus=` 推送路由 → 以 D7 复用既有 hash/query 为准（产品语义不变：点击直达并聚焦卡片）。两处属实现口径细化，不回退方案，随本计划记录 | 避免方案与实现单源漂移；两处均不改变对外契约与用户可见行为 |
| D21 | `NotificationPreferencesInput.categories` 按**全量覆盖**语义强校验：必须恰好覆盖 8 类且无重复，缺项/重复/未知类别一律 `BAD_USER_INPUT`；读侧无文档返回默认值（不落库），缺失嵌套对象归一化 | 契约注释「全量覆盖」+ PRD「逐项开关」；避免半量提交导致「未提交类别静默关闭/保留」两种歧义；读不落库避免 GET 产生写放大 |
| D22 | `notificationpreferences` 唯一键改 **复合 `{tenantId:1,userId:1}`**（`uniq_notification_preferences_tenant_user`），不设单独 `{userId}` 唯一；读写均带 `tenantId`（Worker 显式取 `outbox.tenantId`），upsert 撞 E11000 时回读重试一次 | 返工阻塞 1：同用户跨个人/团队租户保存偏好时，`{userId}` 唯一会因 upsert 过滤不到另一租户文档而插入并抛 E11000（`commit-settings-service.real.test.ts:150` 同款教训）；偏好按租户隔离也与 `API-NT26` 断言一致 |
| D23 | SSRF 放行机制：新增 `WEBHOOK_SSRF_ALLOWLIST`（逗号分隔精确 `host:port`，默认空，`NODE_ENV==='production'` 恒忽略）；测试 fake Webhook 接收方绑定**固定端口 18080/18081**，由 Aspire 参数注入白名单；`API-NT16` 明确「`127.0.0.1:18080` 允许 vs `127.0.0.1`（80）/其它端口仍 `WEBHOOK_URL_FORBIDDEN`」 | 返工阻塞 2：无放行机制则所有 Webhook 集成用例与 E2E 均被 SSRF 拦截；固定端口解决「服务先启动、测试后随机选端口」无法注入 env 的时序问题 |
| D24 | **无任何渠道目标的事件单立即收敛为 `DELIVERED`**（`deliveries=[]` 时首次处理即终态，`nextRetryAt=null`）；`API-NT1` 断言放宽为「`PENDING` 或已收敛 `DELIVERED`，且 `deliveries` 为空」 | 实现期发现：入站后 Stream 唤醒近实时，若强制保持 `PENDING` 会因无目标永不收敛（30s tick 反复扫描）。用户未开启任何渠道时事件无投递义务，直接收敛是唯一不自旋语义；不影响「重复事件不重复发送」不变量 |
| D25 | 返工轮裁决（后端 Review）：① 消解判定对**全渠道**生效（Webhook 已响应/非 PENDING/引用删除 → `SKIPPED`），免打扰与在线抑制仍只作用于人类渠道；② 免打扰时效窗口优先取 `TodoItem.expiresAt`（D11 落地），无 expiresAt 回退分类窗口；③ `NotificationOutbox.attempts` 取各 delivery `attempts` 最大值（聚合轮次语义）；④ `PushStatus.vapidPublicKey` 仅公私钥**同时齐备**时下发；订阅 `userAgent` 取请求 `User-Agent`；⑤ `readStreamEntries` 使用服务端排他区间 `XRANGE (fromId +`；⑥ SSRF IPv4-mapped/compatible/NAT64/6to4/Teredo IPv6 先还原 IPv4 再复用网段判定并补单测 | 后端 Review REQUEST CHANGES 的 Minor 1~6；消解属「事件已无意义」而非「打扰抑制」，与系统集成通道恒投递（免打扰/抑制）不冲突 |

### 8.3 PR #738 评审意见落实（两轮）

**第一轮（2026-12-09，Approved）**：下列 5 项为此前轮次已闭环的评审项，本计划按其修订后口径拆解，逐项落点如下（用于下游实现与验收核对）：

| 评审项（已闭环） | 方案修订口径 | 本计划落点 |
|---|---|---|
| 1. `PushStatus` 缺 `vapidPublicKey` | 契约 `PushStatus.vapidPublicKey: String`（未配置为 null → 前端禁用并降级提示） | §3.1 契约；§3.2 `push-service.status`；§3.3 `NotificationPushCard`；API-NT10；T-NTG |
| 2. `QuietHours` 缺 `timezone` | 类型/输入/模型补 IANA `timezone`，服务端校验合法性 | §3.1 契约；§3.2 `quiet-hours.ts`/`preferences-service`；API-NT21/23；T-NTS5 |
| 3. `session.status` 幂等键跨副本不稳定 | 改由发布源头 controller-api 下发会话内单调 `statusSeq`，缺字段跳过入站（宁漏勿重） | §3.2 controller-api（`session-status-seq.ts` + 两处 publishStatus）+ `status-notifier`；D2；API-NT3；T-NTC1/T-NTS3 |
| 4. Web 活跃抑制依赖本进程连接表 | 收敛为双 Redis 键（`notification:presence` + `notification:sse`），跨副本无状态一致 | §3.2 `presence-service` + `session-sse` 键写入；§3.3 `useNotificationPresence`；D10；API-NT24/27；T-NTE |
| 5. `endpoint` 跨账号归属迁移未明确 | 按 `endpoint` upsert 覆盖归属当前用户并 `logger.warn`，不撞 E11000 | §3.2 `push-service.register`；D5；API-NT11；T-NTP3 |

**返工轮（2026-12-10，Request Changes）**：3 项阻塞 + 2 项 minor 的逐条落实：

| 意见 | 修订落点 |
|---|---|
| 阻塞 1：`notificationpreferences` `{userId}` 唯一与 `{userId,tenantId}` upsert 冲突（跨租户 E11000） | 唯一键改复合 `{tenantId:1,userId:1}`（`uniq_notification_preferences_tenant_user`）并同步模型 / 迁移 039 / §6 / API-NT9；`preferences-service` 显式 `tenantId`（GraphQL 取工作区上下文，Worker 取 `outbox.tenantId`）+ E11000 回读重试；API-NT26 改断言「两租户各一套、互不可见」；D22；领域模型 D0 `01-聚合与实体.md` 同步 |
| 阻塞 2：fake Webhook 接收方 `127.0.0.1` 与 SSRF 双重拦截死锁 | 新增 `WEBHOOK_SSRF_ALLOWLIST`（默认空、非生产生效、精确 `host:port`、其余规则仍生效）；fake 接收方固定端口 18080/18081 并由 Aspire 参数注入；`API-NT16` 明确「允许端口 vs 同主机其它端口仍拒绝」；§3.4 / §7.4 / D9 / D16 / D23 / api-spec §2.2~2.3 同步 |
| 阻塞 3：`watchRedis`（Pub/Sub）误用于 Redis Stream | 测试基建拆分为 `readStreamEntries`（`XREVRANGE` 取末条 id + `XRANGE` 按 id 去重，Stream 专用）与 `watchRedis`（仅 `session:status` 等 Pub/Sub）；API-NT1 断言改用 `readStreamEntries`；§3.5 / api-spec §2.2~2.3 同步 |
| Minor 1：`TODO/Rreview` 拼写 | §3.2 `event-publisher.ts` 行修正为 `TODO/Review` |
| Minor 2：`API-NT28` 残留草稿自问句 | api-spec API-NT28 步骤改写为正式描述（三组变体：正常投递 / 外部渠道全失败 / 8 类全关） |

## 9. 命令参考

```bash
# 单测（先红后绿）
pnpm --dir servers/controller-api test -- --run src/services/session-status-seq.test.ts
pnpm --dir servers/agent-api test -- --run src/services/notification/outbox-service.test.ts
pnpm --dir servers/agent-api test -- --run src/services/notification/worker.test.ts
pnpm --dir servers/agent-api test -- --run src/graphql/schemas/notification.test.ts
pnpm --dir servers/agent-api test -- --run src/models/tenant-isolation.test.ts

# 全量单测 / 构建（servers 包无 lint 脚本，以 tsc 为准）
pnpm -r test && pnpm -r run build

# 前端契约与测试（apps/agent-web）
pnpm --dir apps/agent-web run graphql:codegen   # 契约变更后重新生成
pnpm --dir apps/agent-web run graphql:check     # 契约一致性门禁
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web test                  # unit + browser
pnpm --dir apps/agent-web run test:browser      # 仅 L2 真实浏览器

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<uri> REDIS_URL=<uri> \
CREDENTIAL_ENCRYPTION_KEY=<hex> \
pnpm --dir tests/api test -- run src/agent-api/notification-outbox.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:isolated
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 通知入站拖慢或破坏审批/会话/评审主链路 | `enqueue` 全链路 try/catch + 异步旁路（D18）；T-NTS2/API-NT6 断言「渠道故障与写库异常均不影响主链路响应与 SSE」 |
| R2 | 多副本重复推送（`session:status` 广播 + 多 Worker） | `statusSeq` 源头化（D2）+ `eventId` 唯一索引 + 认领租约；T-NTC1/T-NTS2/API-NT3 断言单文档单投递 |
| R3 | 在线抑制跨副本失效（Worker 与 SSE 不同 Pod） | 双 Redis 键 + 不读进程内存（D10）；API-NT24/27 构造「Worker 侧无内存连接」场景断言抑制仍生效 |
| R4 | Webhook SSRF 绕过（3xx 跳转 / DNS rebinding） | `redirect:'manual'` + 解析-校验-连接绑定（D9）；T-NTH4/T-NTH5 与 API-NT16/17 断言 |
| R5 | 签名验签失败（二次序列化/字符集） | 同一 Buffer 签名与发送（D19）；API-NT14 fake 接收方按原始字节验签 |
| R6 | 免打扰按错误时区判定（跨时区用户） | 服务端按 `timezone` 用 `Intl` 判定 + 校验合法 IANA（D11）；T-NTS5 双时区同刻对照；API-NT23 |
| R7 | 推送失效订阅堆积 / E11000 撞键 | 404/410 静默删除；`endpoint` upsert 归属迁移（D5）；T-NTP2/3 与 API-NT11/13 |
| R8 | `web-push` 加密链路被 mock 掩盖缺陷 | fake HTTP 接收方走真实库加密（D6）；如 web-push 无法向 http（非 https）端点发送，则在 fake 接收方前置本地 TLS 或改为断言库抛出的错误分类（实现期验证并记录） |
| R9 | Worker/Stream 首次使用引入僵尸消息或积压 | `XGROUP MKSTREAM` 幂等 + `XAUTOCLAIM` + tick 兜底（D12）；T-NTW1~3 与监控 lag 告警 |
| R10 | 前端新增设置面板导致输入丢失/横向溢出 | 本地态首载初始化 + `loading && !data`；`grid-cols-1`+`min-w-0`+`wrap-anywhere`；T-NTF4/T-NTFB2 |
| R11 | 旧 agent-api + 新 agent-web（发版顺序错误）导致设置页报错 | §7.1 强制 agent-web 最后发布；§7.2 回退时前端先退；E2E-NT1 在联调环境验证 |
| R12 | `statusSeq` 在 `removed` 后无法自增 | 删除前取 seq；`removed` 本就不入站（D2）；T-NTC1/API-NT4 |
| R13 | 隐私泄露（摘要含代码/密钥/完整对话） | 入站即脱敏（D8）+ Webhook 载荷白名单 + 日志 `REDACT_PATHS`；API-NT14 断言载荷键集与内容 |
| R14 | 设置页通知查询拖慢整页加载 | 独立分支查询 + 三分支降级（D15）；T-NTF/T-NTG |

回滚：版本回退与交叉兼容见 §7.2；数据回滚零负担（§6 新集合 + 加性字段）。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 三文件落地：`notification.graphql` 5 枚举 + 10 类型 + 8 input + 1 Query + 9 Mutation、`notification-webhook.md` 头/载荷/签名/重试、`mcp-forward-redis.md` Stream 与 presence 键；双写守卫 T-NTSEQ1 先红后绿；PR #738 Approved 的 5 项口径全部落地）。
- [ ] 功能点 1（统一底座）验收逐条过：三类事件（`todo.created` 四类待办 / `session.status` 完成·失败·断连 / `session.review.requested`）全部入站；同事件不重复发送；退避重试与死信；通道异常主链路零影响；用户级隔离。
- [ ] 功能点 2（浏览器推送）验收逐条过：一键开启（授权引导/被拒引导/不支持降级）；离席 3 秒内推送（真实环境冒烟）；点击直达会话并聚焦卡片；订阅关闭即撤销；同浏览器重复开启不重复订阅；失效订阅静默清理；摘要无代码/密钥/对话。
- [ ] 功能点 3（PWA）验收逐条过：`manifest.webmanifest` 合法（三尺寸图标 + maskable）；iOS/Android「添加到主屏幕」可用（真机冒烟）；从主屏幕启动可用；SW 注册成功且不缓存劫持产物；未授权时页面零影响。
- [ ] 功能点 4（通知设置）验收逐条过：8 类独立开关即时生效且站内不受影响；免打扰可设可改（含时区，命中不外部推送，出时段过期放弃）；在线抑制（页面可见 + SSE 活跃 → 延迟/抑制，Webhook 不受影响）；「发送测试通知」即时可达；偏好按用户隔离。
- [ ] 功能点 5（Webhook）验收逐条过：用户级/工作区级 CRUD 与启停；签名/事件/投递标识齐全可按文档验签；默认载荷仅摘要 + 深链；内网/环回/元数据地址被拦截并提示；3xx 不跟随；410 自动停用；测试事件与最近投递结果面板可见；失败自动重试并收敛死信。
- [ ] TDD 全链路覆盖（§5 矩阵：契约/controller-api/模型迁移/底座/Worker/适配器/偏好/GraphQL/挂点/前端均有红-绿记录）；API 集成测试通过（API-NT1~28，细则见 api-spec）；E2E-NT1 通过；既有套件全绿为零回归证明。
- [ ] 领域模型同步完成（§4.2 按代码事实核对回写 D0 两文件 + 50-会话概览 + 术语表 + 上下文地图）；`contracts/` 与 `docs/knowledges/domain/` 同 PR 更新。
- [ ] 上线单就绪（§7 发布顺序/回滚交叉兼容/监控告警/VAPID 环境变量核对）；日志脱敏红线核对（签名头/secret/VAPID 私钥零日志）；`pnpm -r test` + `pnpm -r build` + `graphql:check` + 前端 lint 全绿。
- [ ] 迁移 039 已在目标环境执行且 `listIndexes` 与 §6 一致（`notificationpreferences` 为 `{tenantId,userId}` 复合唯一）；`tenant-isolation.test.ts` 31 集合全绿。
- [ ] `WEBHOOK_SSRF_ALLOWLIST` 生产不生效已核对（`NODE_ENV==='production'` 忽略 + 启动 warn）；集成测试基建已区分 `readStreamEntries`（Stream）与 `watchRedis`（Pub/Sub）。

## 12. 相关文档

- 关联提案：[[../proposals/20261209-feat-notification-outbox.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 §6、非功能 §7、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261209-notification-outbox.md]]（功能点 1~5、异常与边界 §3.5、验收标准）
- 独立测试 spec：[[20261209-feat-notification-outbox-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#723](https://github.com/Deliay/z-agent-gear/issues/723)（父方案 [#718](https://github.com/Deliay/z-agent-gear/issues/718)、参考 [#616](https://github.com/Deliay/z-agent-gear/issues/616)、关联 [#579](https://github.com/Deliay/z-agent-gear/issues/579)）；主 PR：[Deliay/z-agent-gear#738](https://github.com/Deliay/z-agent-gear/pull/738)（`feature/20261209-notification-outbox` → `main`）
- 关联 Contract：`contracts/notification.graphql`（新增）、`contracts/notification-webhook.md`（新增）、`contracts/mcp-forward-redis.md`（修改）、`contracts/observability.md`（脱敏口径）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`、`frontend-testing-architecture.md`、`plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/D0-渠道集成/`、`50-会话与交互/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261208-feat-git-checkpoint-revert.md`（契约双写守卫 / 迁移编号 / 测试矩阵 / 上线单范式）、`docs/engineering/plan/20261207-feat-prompt-queue-steering.md`、`servers/agent-api/src/services/workflow/interrupt-retry-scheduler.ts`（后台 Worker 先例）、`apps/agent-web/src/components/settings/HarnessLoginSection.tsx`（设置分区范式）、`tests/api/src/agent-api/session-queue.test.ts`（fake controller 变体）
