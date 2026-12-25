import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { IM_PLATFORMS, encryptedCredentialsSchema } from './im-app-connection.js';

const { Schema } = mongoose;

export const IM_BINDING_METHODS = ['LINK_CODE', 'OAUTH', 'QR'] as const;
export type ImBindingMethod = (typeof IM_BINDING_METHODS)[number];

export const IM_USER_BINDING_STATUSES = ['ACTIVE', 'REVOKED'] as const;
export type ImUserBindingStatus = (typeof IM_USER_BINDING_STATUSES)[number];

const imUserBindingSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    appConnectionId: { type: Schema.Types.ObjectId, ref: 'ImAppConnection', required: true },
    platform: { type: String, enum: IM_PLATFORMS, required: true },
    externalUserId: { type: String, required: true, trim: true, maxlength: 256 },
    displayName: { type: String, default: null, maxlength: 256 },
    bindMethod: { type: String, enum: IM_BINDING_METHODS, required: true },
    status: { type: String, enum: IM_USER_BINDING_STATUSES, default: 'ACTIVE' },
    boundAt: { type: Date, required: true },
    lastUsedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    wechatCredentialEncrypted: { type: encryptedCredentialsSchema, default: null },
    wechatCredentialUpdatedAt: { type: Date, default: null },
    wechatCursor: { type: String, default: null },
  },
  { timestamps: true, collection: 'imuserbindings' },
);

imUserBindingSchema.index({ tenantId: 1 }, { name: 'im_user_binding_tenant_id' });
imUserBindingSchema.index(
  { tenantId: 1, appConnectionId: 1, platform: 1, externalUserId: 1 },
  { name: 'uniq_im_user_binding_external', unique: true },
);
imUserBindingSchema.index(
  { tenantId: 1, userId: 1, status: 1, platform: 1 },
  { name: 'im_user_binding_user_status_platform' },
);
// 同一用户在同一接入/平台下最多一个 ACTIVE 个人微信绑定；并发扫码/归属转移由唯一索引兜底
imUserBindingSchema.index(
  { tenantId: 1, userId: 1, appConnectionId: 1, platform: 1 },
  {
    name: 'uniq_im_user_binding_wechat_user_active',
    unique: true,
    partialFilterExpression: { status: 'ACTIVE', platform: 'WECHAT' },
  },
);
imUserBindingSchema.index(
  { appConnectionId: 1, status: 1, platform: 1 },
  { name: 'im_user_binding_connection_status_platform' },
);

applyTenantScope(imUserBindingSchema);

export const ImUserBinding = mongoose.model('ImUserBinding', imUserBindingSchema);
export type IImUserBinding = mongoose.InferSchemaType<typeof imUserBindingSchema>;
