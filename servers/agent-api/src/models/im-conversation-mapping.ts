import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import { IM_PLATFORMS } from './im-app-connection.js';
import { IM_CHANNEL_ROUTE_TYPES } from './bot-im-channel-binding.js';

const { Schema } = mongoose;

export const IM_CONVERSATION_MAPPING_STATUSES = ['ACTIVE', 'CLOSED'] as const;
export type ImConversationMappingStatus = (typeof IM_CONVERSATION_MAPPING_STATUSES)[number];

const imConversationMappingSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    appConnectionId: { type: Schema.Types.ObjectId, ref: 'ImAppConnection', required: true },
    platform: { type: String, enum: IM_PLATFORMS, required: true },
    channelBindingId: { type: Schema.Types.ObjectId, ref: 'BotImChannelBinding', required: true },
    botId: { type: Schema.Types.ObjectId, ref: 'Bot', required: true },
    routeType: { type: String, enum: IM_CHANNEL_ROUTE_TYPES, required: true },
    channelId: { type: String, required: true },
    threadKey: { type: String, default: null },
    conversationKey: { type: String, required: true },
    botSessionId: { type: Schema.Types.ObjectId, ref: 'Session', required: true },
    status: { type: String, enum: IM_CONVERSATION_MAPPING_STATUSES, default: 'ACTIVE' },
    lastInboundAt: { type: Date, default: null },
    lastOutboundAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'imconversationmappings' },
);

imConversationMappingSchema.index({ tenantId: 1 }, { name: 'im_conversation_mapping_tenant_id' });
imConversationMappingSchema.index(
  { tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1, status: 1 },
  { name: 'idx_im_conversation_active' },
);
// 同一用户/频道/线程最多一个 ACTIVE 会话映射（并发入站由唯一索引 + 条件更新/锁兜底）
imConversationMappingSchema.index(
  { tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1 },
  {
    name: 'uniq_im_conversation_mapping_active',
    unique: true,
    partialFilterExpression: { status: 'ACTIVE' },
  },
);
imConversationMappingSchema.index(
  { botSessionId: 1, status: 1 },
  { name: 'im_conversation_mapping_bot_session_status' },
);
imConversationMappingSchema.index(
  { workspaceId: 1, updatedAt: -1 },
  { name: 'im_conversation_mapping_workspace_updated' },
);

applyTenantScope(imConversationMappingSchema);
applyWorkspaceScope(imConversationMappingSchema);

export const ImConversationMapping = mongoose.model(
  'ImConversationMapping',
  imConversationMappingSchema,
);
export type IImConversationMapping = mongoose.InferSchemaType<typeof imConversationMappingSchema>;
