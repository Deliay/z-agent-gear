import mongoose from 'mongoose';
import { BILLING_OWNER_TYPES } from './billing-account.js';

/**
 * API Key：完整明文仅生成时返回一次，库内仅存前缀 + bcrypt 哈希。
 *
 * scope：
 * - `account`：用户设置页生成的通用 Key（行为与历史一致，无有效期）。
 * - `cloud_host`：云电脑运行专用 Key，绑定 `cloudHostId`（CloudHost._id），**随容器回收**：
 *   不写固定有效期；网关鉴权实时校验宿主状态，停止/失败/删除时撤销（见 billing-key-auth）。
 * - `session`：ACP 会话级网关代理 Token，绑定 `sessionId`（Session._id），TTL 24h；
 *   网关鉴权实时校验会话存在且非终态，会话结束/删除时 `revokeBySession` 吊销。
 */
const billingApiKeySchema = new mongoose.Schema(
  {
    accountId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    // 枚举统一收口 `BILLING_OWNER_TYPES`（F5：此前内联枚举未复用常量）
    ownerType: { type: String, enum: BILLING_OWNER_TYPES, required: true },
    ownerId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    keyPrefix: { type: String, required: true, index: true },
    keyHash: { type: String, required: true },
    status: { type: String, enum: ['active', 'revoked'], default: 'active', index: true },
    scope: { type: String, enum: ['account', 'cloud_host', 'session'], default: 'account', index: true },
    // 云电脑 ID（CloudHost._id）；仅 scope=cloud_host 时非空
    cloudHostId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    // 会话 ID（Session._id）；仅 scope=session 时非空
    sessionId: { type: mongoose.Schema.Types.ObjectId, default: null, index: true },
    // 有效期：session scope 必填（TTL 24h，verify() 时点校验）；历史数据/其它 scope 恒为 null
    expiresAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: null },
  },
  { collection: 'billingapikeys', timestamps: true },
);

billingApiKeySchema.index({ scope: 1, cloudHostId: 1, status: 1 });

export const BillingApiKey = mongoose.model('BillingApiKey', billingApiKeySchema);
export type IBillingApiKey = mongoose.InferSchemaType<typeof billingApiKeySchema>;
