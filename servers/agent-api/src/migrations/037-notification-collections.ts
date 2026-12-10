import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/037-notification-collections' });

export const name = '037-notification-collections';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * D0-渠道集成（#723）四集合索引。
 *
 * 9 个索引（含 3 unique + 1 TTL），无回填（全新集合、无存量文档）：
 * - `notificationoutbox`：`eventId` unique；`{userId,createdAt}`；`{status,nextRetryAt}`；30 天 TTL；
 * - `notificationpreferences`：**复合唯一 `{tenantId,userId}`**（跨租户同用户各一套，D22）；
 * - `pushsubscriptions`：`endpoint` unique；`userId`；
 * - `webhookendpoints`：`{scope,userId}`；`{scope,workspaceId}`。
 *
 * 生产 `autoIndex=false` 时由本迁移显式兜底；`ensureIndex` 幂等并兼容 Mongoose 默认名索引。
 */
export const NOTIFICATION_INDEXES = [
  {
    collection: 'notificationoutbox',
    keys: { eventId: 1 },
    options: { name: 'uniq_notification_outbox_event_id', unique: true },
  },
  {
    collection: 'notificationoutbox',
    keys: { userId: 1, createdAt: -1 },
    options: { name: 'notification_outbox_user_created' },
  },
  {
    collection: 'notificationoutbox',
    keys: { status: 1, nextRetryAt: 1 },
    options: { name: 'notification_outbox_status_next_retry' },
  },
  {
    collection: 'notificationoutbox',
    keys: { createdAt: 1 },
    options: { name: 'ttl_notification_outbox_created_at', expireAfterSeconds: 2_592_000 },
  },
  {
    collection: 'notificationpreferences',
    keys: { tenantId: 1, userId: 1 },
    options: { name: 'uniq_notification_preferences_tenant_user', unique: true },
  },
  {
    collection: 'pushsubscriptions',
    keys: { endpoint: 1 },
    options: { name: 'uniq_push_subscription_endpoint', unique: true },
  },
  {
    collection: 'pushsubscriptions',
    keys: { userId: 1 },
    options: { name: 'push_subscription_user' },
  },
  {
    collection: 'webhookendpoints',
    keys: { scope: 1, userId: 1 },
    options: { name: 'webhook_endpoint_scope_user' },
  },
  {
    collection: 'webhookendpoints',
    keys: { scope: 1, workspaceId: 1 },
    options: { name: 'webhook_endpoint_scope_workspace' },
  },
] as const;

export async function createNotificationIndexes(): Promise<void> {
  const byCollection = new Map<string, typeof NOTIFICATION_INDEXES[number][]>();
  for (const entry of NOTIFICATION_INDEXES) {
    const list = byCollection.get(entry.collection) ?? [];
    list.push(entry);
    byCollection.set(entry.collection, list);
  }
  for (const [collectionName, entries] of byCollection) {
    const collection = mongoose.connection.collection(collectionName) as Collection;
    for (const entry of entries) {
      await ensureIndex(collection, entry.keys, entry.options as never);
    }
  }
}

export async function run(): Promise<void> {
  await createNotificationIndexes();
  for (const collectionName of new Set(NOTIFICATION_INDEXES.map((entry) => entry.collection))) {
    const collection = mongoose.connection.collection(collectionName) as Collection;
    const indexes = await collection.indexes().catch(() => []);
    log.info({ collection: collectionName, indexes: indexes.map((index) => index.name) }, 'collection indexes ensured');
  }
}
