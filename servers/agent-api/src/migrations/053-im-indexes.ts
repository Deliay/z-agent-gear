import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/053-im-indexes' });

export const name = '053-im-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const IM_INDEXES = [
  // imappconnections
  {
    collection: 'imappconnections',
    keys: { tenantId: 1 },
    options: { name: 'im_app_connection_tenant_id' },
  },
  {
    collection: 'imappconnections',
    keys: { tenantId: 1, platform: 1, name: 1 },
    options: {
      name: 'uniq_im_app_connection_tenant_platform_name',
      unique: true,
      partialFilterExpression: { deletedAt: null },
    },
  },
  {
    collection: 'imappconnections',
    keys: { tenantId: 1, enabled: 1, deletedAt: 1 },
    options: { name: 'im_app_connection_tenant_enabled_deleted' },
  },
  {
    collection: 'imappconnections',
    keys: { userId: 1, createdAt: -1 },
    options: { name: 'im_app_connection_user_created' },
  },
  // imuserbindings
  {
    collection: 'imuserbindings',
    keys: { tenantId: 1 },
    options: { name: 'im_user_binding_tenant_id' },
  },
  {
    collection: 'imuserbindings',
    keys: { tenantId: 1, appConnectionId: 1, platform: 1, externalUserId: 1 },
    options: { name: 'uniq_im_user_binding_external', unique: true },
  },
  {
    collection: 'imuserbindings',
    keys: { tenantId: 1, userId: 1, status: 1, platform: 1 },
    options: { name: 'im_user_binding_user_status_platform' },
  },
  {
    collection: 'imuserbindings',
    keys: { tenantId: 1, userId: 1, appConnectionId: 1, platform: 1 },
    options: {
      name: 'uniq_im_user_binding_wechat_user_active',
      unique: true,
      partialFilterExpression: { status: 'ACTIVE', platform: 'WECHAT' },
    },
  },
  {
    collection: 'imuserbindings',
    keys: { appConnectionId: 1, status: 1, platform: 1 },
    options: { name: 'im_user_binding_connection_status_platform' },
  },
  // botimchannelbindings
  {
    collection: 'botimchannelbindings',
    keys: { tenantId: 1 },
    options: { name: 'bot_im_channel_binding_tenant_id' },
  },
  {
    collection: 'botimchannelbindings',
    keys: { tenantId: 1, appConnectionId: 1, platform: 1, routeType: 1, channelId: 1 },
    options: { name: 'uniq_bot_im_channel_binding_route', unique: true },
  },
  {
    collection: 'botimchannelbindings',
    keys: { workspaceId: 1, botId: 1 },
    options: { name: 'bot_im_channel_binding_workspace_bot' },
  },
  {
    collection: 'botimchannelbindings',
    keys: { appConnectionId: 1, enabled: 1 },
    options: { name: 'bot_im_channel_binding_connection_enabled' },
  },
  // imconversationmappings
  {
    collection: 'imconversationmappings',
    keys: { tenantId: 1 },
    options: { name: 'im_conversation_mapping_tenant_id' },
  },
  {
    collection: 'imconversationmappings',
    keys: { tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1, status: 1 },
    options: { name: 'idx_im_conversation_active' },
  },
  {
    collection: 'imconversationmappings',
    keys: { tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1 },
    options: {
      name: 'uniq_im_conversation_mapping_active',
      unique: true,
      partialFilterExpression: { status: 'ACTIVE' },
    },
  },
  {
    collection: 'imconversationmappings',
    keys: { botSessionId: 1, status: 1 },
    options: { name: 'im_conversation_mapping_bot_session_status' },
  },
  {
    collection: 'imconversationmappings',
    keys: { workspaceId: 1, updatedAt: -1 },
    options: { name: 'im_conversation_mapping_workspace_updated' },
  },
  // iminboundevents
  {
    collection: 'iminboundevents',
    keys: { tenantId: 1 },
    options: { name: 'im_inbound_event_tenant_id' },
  },
  {
    collection: 'iminboundevents',
    keys: { tenantId: 1, appConnectionId: 1, platform: 1, externalEventId: 1 },
    options: { name: 'uniq_im_inbound_event_external', unique: true },
  },
  {
    collection: 'iminboundevents',
    keys: { status: 1, nextRetryAt: 1 },
    options: { name: 'im_inbound_event_status_next_retry' },
  },
  {
    collection: 'iminboundevents',
    keys: { createdAt: 1 },
    options: { name: 'ttl_im_inbound_event_created_at', expireAfterSeconds: 604_800 },
  },
] as const;

/** 幂等创建 IM 5 新集合索引；不做字段回填/文档改写。 */
export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip im indexes');
    return;
  }
  for (const index of IM_INDEXES) {
    const collection = db.collection(index.collection) as Collection;
    await ensureIndex(collection, index.keys as never, index.options as never);
    log.info({ collection: index.collection, index: index.options.name }, 'im index ensured');
  }
}
