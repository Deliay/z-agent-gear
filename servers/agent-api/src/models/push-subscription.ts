import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const { Schema } = mongoose;

/**
 * 浏览器 Web Push 订阅（PushSubscription）。
 *
 * - `endpoint` 全局唯一（`uniq_push_subscription_endpoint`）：浏览器订阅属设备级资源；
 * - **按 `endpoint` upsert 归属迁移**：同一浏览器切换登录账号后注册（账号 B）不撞 E11000，
 *   而是覆盖 `userId/tenantId/keys` 至当前显式开启推送的用户并记 warn（PR #738 评审项 5）；
 *   原用户再调注销因 `{endpoint, userId}` 不匹配天然 no-op；
 * - 收到 `404/410 Gone` 时静默删除该订阅（不计失败、不重试）。
 */
const pushSubscriptionSchema = new Schema(
  {
    endpoint: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    expirationTime: { type: Date, default: null },
    userAgent: { type: String, default: null },
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'pushsubscriptions' },
);

pushSubscriptionSchema.index({ endpoint: 1 }, { unique: true, name: 'uniq_push_subscription_endpoint' });

applyTenantScope(pushSubscriptionSchema);

export const PushSubscription = mongoose.model('PushSubscription', pushSubscriptionSchema);
export type IPushSubscription = mongoose.InferSchemaType<typeof pushSubscriptionSchema>;
