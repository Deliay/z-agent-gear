import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import { IM_PLATFORMS } from './im-app-connection.js';

const { Schema } = mongoose;

export const IM_CHANNEL_ROUTE_TYPES = ['DM', 'GROUP', 'CHANNEL'] as const;
export type ImChannelRouteType = (typeof IM_CHANNEL_ROUTE_TYPES)[number];

const botImChannelBindingSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    botId: { type: Schema.Types.ObjectId, ref: 'Bot', required: true, immutable: true },
    appConnectionId: { type: Schema.Types.ObjectId, ref: 'ImAppConnection', required: true },
    platform: { type: String, enum: IM_PLATFORMS, required: true },
    routeType: { type: String, enum: IM_CHANNEL_ROUTE_TYPES, required: true },
    channelId: { type: String, required: true, trim: true, maxlength: 256 },
    channelName: { type: String, default: null, maxlength: 256 },
    enabled: { type: Boolean, default: true },
    redactSensitiveContent: { type: Boolean, default: true },
    lastMessageAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'botimchannelbindings' },
);

botImChannelBindingSchema.index({ tenantId: 1 }, { name: 'bot_im_channel_binding_tenant_id' });
botImChannelBindingSchema.index(
  { tenantId: 1, appConnectionId: 1, platform: 1, routeType: 1, channelId: 1 },
  { name: 'uniq_bot_im_channel_binding_route', unique: true },
);
botImChannelBindingSchema.index(
  { workspaceId: 1, botId: 1 },
  { name: 'bot_im_channel_binding_workspace_bot' },
);
botImChannelBindingSchema.index(
  { appConnectionId: 1, enabled: 1 },
  { name: 'bot_im_channel_binding_connection_enabled' },
);

applyTenantScope(botImChannelBindingSchema);
applyWorkspaceScope(botImChannelBindingSchema);

export const BotImChannelBinding = mongoose.model('BotImChannelBinding', botImChannelBindingSchema);
export type IBotImChannelBinding = mongoose.InferSchemaType<typeof botImChannelBindingSchema>;
