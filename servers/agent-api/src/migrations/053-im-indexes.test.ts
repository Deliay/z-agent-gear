import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { run, IM_INDEXES, name } from './053-im-indexes.js';

let server: MongoMemoryServer;

const COLLECTIONS = [
  'imappconnections',
  'imuserbindings',
  'botimchannelbindings',
  'imconversationmappings',
  'iminboundevents',
];

const EXPECTED_COUNTS: Record<string, number> = {
  imappconnections: 4,
  imuserbindings: 5,
  botimchannelbindings: 4,
  imconversationmappings: 5,
  iminboundevents: 4,
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-053-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  const db = mongoose.connection.db!;
  for (const col of [...COLLECTIONS, 'notificationoutbox']) {
    await db.collection(col).drop().catch(() => undefined);
  }
});

describe('053-im-indexes', () => {
  it('exports expected migration name and creates all 22 indexes idempotently', async () => {
    expect(name).toBe('053-im-indexes');
    expect(IM_INDEXES).toHaveLength(22);
    const db = mongoose.connection.db!;

    await run();
    await run();

    for (const col of COLLECTIONS) {
      const idxs = await db.collection(col).indexes();
      const expected = IM_INDEXES.filter((idx) => idx.collection === col);
      expect(expected).toHaveLength(EXPECTED_COUNTS[col]);
      for (const idx of expected) {
        const found = idxs.find((item) => item.name === idx.options.name);
        expect(found, `${col}.${idx.options.name}`).toBeTruthy();
        expect(found?.key).toMatchObject(idx.keys);
      }
    }

    const appIdx = await db.collection('imappconnections').indexes();
    const uniq = appIdx.find((i) => i.name === 'uniq_im_app_connection_tenant_platform_name');
    expect(uniq?.unique).toBe(true);
    expect(uniq?.partialFilterExpression).toEqual({ deletedAt: null });

    const inboundIdx = await db.collection('iminboundevents').indexes();
    const ttl = inboundIdx.find((i) => i.name === 'ttl_im_inbound_event_created_at');
    expect(ttl?.expireAfterSeconds).toBe(604_800);
    expect(inboundIdx.find((i) => i.name === 'im_in_bound_none')).toBeUndefined();

    const bindingIdx = await db.collection('imuserbindings').indexes();
    expect(bindingIdx.find((i) => i.name === 'uniq_im_user_binding_external')?.unique).toBe(true);
    const wechatUnique = bindingIdx.find((i) => i.name === 'uniq_im_user_binding_wechat_user_active');
    expect(wechatUnique).toMatchObject({
      key: { tenantId: 1, userId: 1, appConnectionId: 1, platform: 1 },
      unique: true,
      partialFilterExpression: { status: 'ACTIVE', platform: 'WECHAT' },
    });

    const channelIdx = await db.collection('botimchannelbindings').indexes();
    expect(channelIdx.find((i) => i.name === 'uniq_bot_im_channel_binding_route')?.unique).toBe(true);

    const mappingIdx = await db.collection('imconversationmappings').indexes();
    const activeUnique = mappingIdx.find((i) => i.name === 'uniq_im_conversation_mapping_active');
    expect(activeUnique).toMatchObject({
      key: { tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1 },
      unique: true,
      partialFilterExpression: { status: 'ACTIVE' },
    });
  });

  it('does not rewrite existing notificationoutbox documents', async () => {
    const db = mongoose.connection.db!;
    const id = new mongoose.Types.ObjectId();
    await db.collection('notificationoutbox').insertOne({
      _id: id,
      eventId: 'legacy:1',
      payload: { eventType: 'todo.created' },
    });
    await run();
    const after = await db.collection('notificationoutbox').findOne({ _id: id });
    expect(after?.eventId).toBe('legacy:1');
    expect(after?.payload).toEqual({ eventType: 'todo.created' });
  });
});
