import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const { Schema } = mongoose;

/**
 * 渠道投递子记录（`deliveries[]`，`_id:false`）。
 *
 * 状态机（实现计划 D14，五态复用提案字段表，原因常量写入 `lastError`）：
 * - `PENDING`（待投递 / 退避顺延中）
 * - `DELIVERED`（成功终态）
 * - `FAILED`（可重试中间态；未达上限时按退避排下一次）
 * - `SKIPPED`（合法不投终态：偏好关闭 / 免打扰放弃 / 在线抑制 / 订阅或端点失效 / 已消解）
 * - `DEAD_LETTER`（重试超限终态）
 */
const deliverySchema = new Schema(
  {
    channel: {
      type: String,
      enum: ['WEB_PUSH', 'WEBHOOK', 'SLACK', 'FEISHU', 'QQ', 'WECHAT', 'WECOM'],
      required: true,
    },
    /** `PushSubscription._id` / `WebhookEndpoint._id` / IM 渠道 `ImUserBinding._id` */
    targetId: { type: Schema.Types.ObjectId, required: true },
    status: {
      type: String,
      enum: ['PENDING', 'DELIVERED', 'FAILED', 'SKIPPED', 'DEAD_LETTER'],
      default: 'PENDING',
    },
    attempts: { type: Number, default: 0 },
    nextRetryAt: { type: Date },
    /** 末次失败原因 / SKIPPED 原因常量（脱敏短文本） */
    lastError: { type: String },
    deliveredAt: { type: Date },
  },
  { _id: false },
);

/**
 * 通知出站事件单（NotificationOutbox）——统一通知底座唯一事实源。
 *
 * - `eventId` 唯一索引承载幂等：确定性命名（`todo:<id>` / `review:<id>` /
 *   `session:<sessionId>:<status>:<statusSeq>`），多副本重复入站撞唯一索引即忽略；
 * - `deliveries[]` 每个「渠道 × 目标」一条，独立重试 / 死信互不干扰；
 * - `claimedAt/claimedBy` 认领租约：多副本 Worker 安全（对标 cloud-controller `billingoutbox`）；
 * - `payload` 入站即脱敏：仅摘要 + 深链 + 引用 id，**无代码正文 / 密钥 / 完整对话**；
 * - 无面向用户的查询面（隐私面最小化），投递结果仅经 Webhook 面板 `lastDelivery*` 暴露。
 *
 * 唯一写方：agent-api（EventPublisher / Worker）。渠道适配器不直写。
 */
const notificationOutboxSchema = new Schema(
  {
    eventId: { type: String, required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    eventType: { type: String, required: true },
    category: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    /** 聚合投递状态：PENDING / DELIVERED / DEAD_LETTER */
    status: { type: String, enum: ['PENDING', 'DELIVERED', 'DEAD_LETTER'], default: 'PENDING' },
    attempts: { type: Number, default: 0 },
    /** 调度游标：未终态 delivery 的 nextRetryAt 最小值 */
    nextRetryAt: { type: Date, required: true },
    deliveries: { type: [deliverySchema], default: [] },
    claimedAt: { type: Date, default: null },
    claimedBy: { type: String, default: null },
  },
  { timestamps: true, collection: 'notificationoutbox' },
);

notificationOutboxSchema.index({ eventId: 1 }, { unique: true, name: 'uniq_notification_outbox_event_id' });
notificationOutboxSchema.index({ userId: 1, createdAt: -1 });
notificationOutboxSchema.index({ status: 1, nextRetryAt: 1 });
// 30 天保留后自动清理（死信窗口内可排查）
notificationOutboxSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: 2_592_000, name: 'ttl_notification_outbox_created_at' },
);

applyTenantScope(notificationOutboxSchema);

export const NotificationOutbox = mongoose.model('NotificationOutbox', notificationOutboxSchema);
export type INotificationOutbox = mongoose.InferSchemaType<typeof notificationOutboxSchema>;
