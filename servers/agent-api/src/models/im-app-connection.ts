import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const { Schema } = mongoose;

export const IM_PLATFORMS = ['SLACK', 'FEISHU', 'QQ', 'WECHAT', 'WECOM'] as const;
export type ImPlatform = (typeof IM_PLATFORMS)[number];

export const IM_CONNECTION_MODES = [
  'EVENTS_API',
  'SOCKET_MODE',
  'WEBHOOK',
  'LONG_CONNECTION',
  'WEBSOCKET',
  'WECOM_WS',
  'ILINK_POLLING',
] as const;
export type ImConnectionMode = (typeof IM_CONNECTION_MODES)[number];

export const IM_CONNECTION_STATUSES = [
  'DISABLED',
  'CONNECTING',
  'CONNECTED',
  'DISCONNECTED',
  'ERROR',
] as const;
export type ImConnectionStatus = (typeof IM_CONNECTION_STATUSES)[number];

export const encryptedCredentialsSchema = new Schema(
  {
    iv: { type: String, required: true },
    ciphertext: { type: String, required: true },
    tag: { type: String, required: true },
  },
  { _id: false },
);

const imAppConnectionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    platform: { type: String, enum: IM_PLATFORMS, required: true, immutable: true },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: 64 },
    mode: { type: String, enum: IM_CONNECTION_MODES, required: true },
    enabled: { type: Boolean, default: true },
    publicConfig: { type: Schema.Types.Mixed, default: () => ({}) },
    credentialsEncrypted: { type: encryptedCredentialsSchema, default: null },
    credentialKeys: { type: [String], default: [] },
    credentialsUpdatedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'imappconnections' },
);

imAppConnectionSchema.index({ tenantId: 1 }, { name: 'im_app_connection_tenant_id' });
imAppConnectionSchema.index(
  { tenantId: 1, platform: 1, name: 1 },
  {
    name: 'uniq_im_app_connection_tenant_platform_name',
    unique: true,
    partialFilterExpression: { deletedAt: null },
  },
);
imAppConnectionSchema.index(
  { tenantId: 1, enabled: 1, deletedAt: 1 },
  { name: 'im_app_connection_tenant_enabled_deleted' },
);
imAppConnectionSchema.index({ userId: 1, createdAt: -1 }, { name: 'im_app_connection_user_created' });

applyTenantScope(imAppConnectionSchema);

export const ImAppConnection = mongoose.model('ImAppConnection', imAppConnectionSchema);
export type IImAppConnection = mongoose.InferSchemaType<typeof imAppConnectionSchema>;
