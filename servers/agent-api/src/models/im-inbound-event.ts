import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { IM_PLATFORMS } from './im-app-connection.js';

const { Schema } = mongoose;

export const IM_INBOUND_EVENT_KINDS = ['MESSAGE', 'ACTION_CALLBACK', 'CHALLENGE', 'OTHER'] as const;
export type ImInboundEventKind = (typeof IM_INBOUND_EVENT_KINDS)[number];

export const IM_INBOUND_EVENT_STATUSES = [
  'PENDING',
  'PROCESSING',
  'DONE',
  'FAILED',
  'SKIPPED',
  'DEAD_LETTER',
] as const;
export type ImInboundEventStatus = (typeof IM_INBOUND_EVENT_STATUSES)[number];

const imInboundEventSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    appConnectionId: { type: Schema.Types.ObjectId, ref: 'ImAppConnection', required: true },
    imUserBindingId: { type: Schema.Types.ObjectId, ref: 'ImUserBinding', default: null },
    platform: { type: String, enum: IM_PLATFORMS, required: true },
    externalEventId: { type: String, required: true, maxlength: 256 },
    eventKind: { type: String, enum: IM_INBOUND_EVENT_KINDS, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: IM_INBOUND_EVENT_STATUSES, default: 'PENDING' },
    attempts: { type: Number, default: 0 },
    nextRetryAt: { type: Date, required: true, default: () => new Date() },
    claimedAt: { type: Date, default: null },
    claimedBy: { type: String, default: null },
    lastErrorCode: { type: String, default: null },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'iminboundevents' },
);

imInboundEventSchema.index({ tenantId: 1 }, { name: 'im_inbound_event_tenant_id' });
imInboundEventSchema.index(
  { tenantId: 1, appConnectionId: 1, platform: 1, externalEventId: 1 },
  { name: 'uniq_im_inbound_event_external', unique: true },
);
imInboundEventSchema.index(
  { status: 1, nextRetryAt: 1 },
  { name: 'im_inbound_event_status_next_retry' },
);
imInboundEventSchema.index(
  { createdAt: 1 },
  { name: 'ttl_im_inbound_event_created_at', expireAfterSeconds: 604_800 },
);

applyTenantScope(imInboundEventSchema);

export const ImInboundEvent = mongoose.model('ImInboundEvent', imInboundEventSchema);
export type IImInboundEvent = mongoose.InferSchemaType<typeof imInboundEventSchema>;
