import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/052-bot-indexes' });

export const name = '052-bot-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const BOT_INDEXES = [
  {
    collection: 'bots',
    keys: { tenantId: 1 },
    options: { name: 'bot_tenant_id' },
  },
  {
    collection: 'bots',
    keys: { workspaceId: 1, slug: 1 },
    options: { name: 'uniq_bot_workspace_slug', unique: true },
  },
  {
    collection: 'bots',
    keys: { workspaceId: 1, scope: 1, updatedAt: -1 },
    options: { name: 'bot_workspace_scope_updated' },
  },
  {
    collection: 'bots',
    keys: { workspaceId: 1, controllerId: 1, workingDirectoryId: 1 },
    options: { name: 'bot_workspace_controller_working_dir' },
  },
  {
    collection: 'workspacebotmemories',
    keys: { tenantId: 1 },
    options: { name: 'workspace_bot_memory_tenant_id' },
  },
  {
    collection: 'workspacebotmemories',
    keys: { botId: 1 },
    options: { name: 'uniq_workspace_bot_memory_bot', unique: true },
  },
  {
    collection: 'workspacebotmemories',
    keys: { workspaceId: 1, updatedAt: -1 },
    options: { name: 'workspace_bot_memory_workspace_updated' },
  },
  {
    collection: 'workspacebotmemoryevents',
    keys: { tenantId: 1 },
    options: { name: 'workspace_bot_memory_event_tenant_id' },
  },
  {
    collection: 'workspacebotmemoryevents',
    keys: { botId: 1, version: 1 },
    options: { name: 'uniq_workspace_bot_memory_event_version', unique: true },
  },
  {
    collection: 'workspacebotmemoryevents',
    keys: { botId: 1, createdAt: -1, _id: -1 },
    options: { name: 'workspace_bot_memory_event_page' },
  },
  {
    collection: 'workspacebotmemoryevents',
    keys: { workspaceId: 1, botId: 1 },
    options: { name: 'workspace_bot_memory_event_workspace_bot' },
  },
  {
    collection: 'sessions',
    keys: { botId: 1, status: 1 },
    options: {
      name: 'session_bot_status',
      partialFilterExpression: { botId: { $type: 'objectId' } },
    },
  },
  {
    collection: 'sessions',
    keys: { userId: 1, workspaceId: 1, botId: 1, createdAt: -1 },
    options: { name: 'session_user_workspace_bot_created' },
  },
] as const;

/** 幂等创建常驻 Bot 相关索引；不做业务字段回填/文档改写。 */
export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip bot indexes');
    return;
  }
  for (const index of BOT_INDEXES) {
    const collection = db.collection(index.collection) as Collection;
    await ensureIndex(collection, index.keys as never, index.options as never);
    log.info({ collection: index.collection, index: index.options.name }, 'bot index ensured');
  }
}
