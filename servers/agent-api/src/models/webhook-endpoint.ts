import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const { Schema } = mongoose;

export const WEBHOOK_SCOPES = ['USER', 'WORKSPACE'] as const;
export type WebhookScope = (typeof WEBHOOK_SCOPES)[number];

const encryptedSecretSchema = new Schema(
  {
    iv: { type: String, required: true },
    ciphertext: { type: String, required: true },
    tag: { type: String, required: true },
  },
  { _id: false },
);

/**
 * 通用 Webhook 端点（WebhookEndpoint）。
 *
 * 归属与可见性：
 * - `scope=USER`：按 `userId` 归属（tenant-scope），仅本人可见；
 * - `scope=WORKSPACE`：按 `workspaceId` 归属，工作区成员可见、写需工作区写权限；
 * - `userId` 恒写（创建者），租户隔离由 `applyTenantScope` 承担。
 *
 * **仅挂 `applyTenantScope`，不挂 `applyWorkspaceScope`**（D4）：`applyWorkspaceScope` 会对
 * 所有查询注入 `workspaceId ∈ 可见集`，混合 scope 集合会把 USER 级（`workspaceId=null`）行
 * 全部隐藏；工作区可见性/写权限由 `webhook-service` 显式判定（同 `knowledgebases` 先例）。
 *
 * `secretEncrypted` 为 AES-256-GCM 密文，GraphQL 永不回读（仅 `secretSet: Boolean!`）。
 */
const webhookEndpointSchema = new Schema(
  {
    scope: { type: String, enum: WEBHOOK_SCOPES, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', default: null },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true },
    url: { type: String, required: true },
    secretEncrypted: { type: encryptedSecretSchema, required: true },
    eventCategories: { type: [String], default: [] },
    enabled: { type: Boolean, default: true },
    lastDeliveryAt: { type: Date, default: null },
    lastDeliveryStatus: {
      type: String,
      enum: ['PENDING', 'DELIVERED', 'FAILED', 'SKIPPED', 'DEAD_LETTER'],
      default: null,
    },
  },
  { timestamps: true, collection: 'webhookendpoints' },
);

webhookEndpointSchema.index({ scope: 1, userId: 1 });
webhookEndpointSchema.index({ scope: 1, workspaceId: 1 });

applyTenantScope(webhookEndpointSchema);

export const WebhookEndpoint = mongoose.model('WebhookEndpoint', webhookEndpointSchema);
export type IWebhookEndpoint = mongoose.InferSchemaType<typeof webhookEndpointSchema>;
