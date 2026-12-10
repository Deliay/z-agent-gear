import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createNotificationIndexes, NOTIFICATION_INDEXES } from './037-notification-collections.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-037-test'));
  await createNotificationIndexes();
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

describe('migration 037 notification collections（API-NT9）', () => {
  it('创建 9 个索引（3 unique + 1 TTL）', async () => {
    expect(NOTIFICATION_INDEXES).toHaveLength(9);
    const db = mongoose.connection.db!;
    const all = await Promise.all(
      ['notificationoutbox', 'notificationpreferences', 'pushsubscriptions', 'webhookendpoints'].map(
        async (collection) => ({
          collection,
          indexes: await db.collection(collection).indexes(),
        }),
      ),
    );
    const names = all.flatMap((entry) => entry.indexes.map((index) => index.name));
    expect(names).toEqual(
      expect.arrayContaining([
        'uniq_notification_outbox_event_id',
        'notification_outbox_user_created',
        'notification_outbox_status_next_retry',
        'ttl_notification_outbox_created_at',
        'uniq_notification_preferences_tenant_user',
        'uniq_push_subscription_endpoint',
        'push_subscription_user',
        'webhook_endpoint_scope_user',
        'webhook_endpoint_scope_workspace',
      ]),
    );

    const preferences = all.find((entry) => entry.collection === 'notificationpreferences')!;
    const unique = preferences.indexes.find(
      (index) => index.name === 'uniq_notification_preferences_tenant_user',
    )!;
    expect(unique.unique).toBe(true);
    expect(unique.key).toEqual({ tenantId: 1, userId: 1 });
    // 不存在单独 {userId} 唯一索引（PR #738 返工阻塞 1）
    expect(
      preferences.indexes.some(
        (index) => index.unique === true && JSON.stringify(index.key) === JSON.stringify({ userId: 1 }),
      ),
    ).toBe(false);

    const outbox = all.find((entry) => entry.collection === 'notificationoutbox')!;
    const ttl = outbox.indexes.find((index) => index.name === 'ttl_notification_outbox_created_at')!;
    expect(ttl.expireAfterSeconds).toBe(2_592_000);
  });

  it('幂等：重复执行不报错', async () => {
    await expect(createNotificationIndexes()).resolves.toBeUndefined();
  });
});
