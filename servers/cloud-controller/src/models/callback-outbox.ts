import mongoose from 'mongoose';

/**
 * 生命周期回调 Outbox（集合 `cloudcallbackoutbox`，cloud-controller 独占写）。
 *
 * 业务钩子先落库事件快照，再由 `CallbackOutboxDispatcher` 以租约认领 + 顺序屏障 +
 * 指数退避/死信隔离的方式投递到 agent-api / admin-api；`payload` 为事件发生时的
 * 快照，补投不重读易变字段，且不含任何凭据/请求头。
 */
export const CALLBACK_TARGETS = ['agent-api', 'admin-api'] as const;
export type CallbackTarget = (typeof CALLBACK_TARGETS)[number];

export const CALLBACK_EVENT_TYPES = [
  'cloud-host.ready',
  'cloud-host.terminal',
  'billing.revoke-by-host',
] as const;
export type CallbackEventType = (typeof CALLBACK_EVENT_TYPES)[number];

const callbackOutboxSchema = new mongoose.Schema(
  {
    eventId: { type: String, required: true },
    target: { type: String, enum: CALLBACK_TARGETS, required: true },
    eventType: { type: String, enum: CALLBACK_EVENT_TYPES, required: true },
    hostId: { type: String, required: true },
    containerId: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    delivered: { type: Boolean, default: false },
    deliveredAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: { type: Date, default: () => new Date() },
    lastError: { type: String, default: null },
    claimedAt: { type: Date, default: null },
    claimedBy: { type: String, default: null },
    failed: { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now },
  },
  { collection: 'cloudcallbackoutbox', timestamps: false },
);

// 唯一索引只通过 schema.index 声明固定名（避免字段级 unique 额外生成 eventId_1）。
callbackOutboxSchema.index({ eventId: 1 }, { unique: true, name: 'uniq_cloud_callback_event' });
// 认领路径：delivered/failed 等值前缀 + nextAttemptAt/createdAt 范围/排序。
callbackOutboxSchema.index(
  { delivered: 1, failed: 1, nextAttemptAt: 1, createdAt: 1 },
  { name: 'cloud_callback_claim' },
);
// 顺序屏障路径：target/hostId/delivered/failed 等值 + createdAt 排序。
callbackOutboxSchema.index(
  { target: 1, hostId: 1, delivered: 1, failed: 1, createdAt: 1 },
  { name: 'cloud_callback_target_host_order' },
);
// 已投递记录 30 天 TTL 清理（死信/未投递不自动删除）。
callbackOutboxSchema.index(
  { deliveredAt: 1 },
  { name: 'cloud_callback_delivered_ttl', expireAfterSeconds: 2592000 },
);

export const CallbackOutbox = mongoose.model('CallbackOutbox', callbackOutboxSchema);
export type ICallbackOutbox = mongoose.InferSchemaType<typeof callbackOutboxSchema>;
