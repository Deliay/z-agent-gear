import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  SESSION_INTERACTION_INBOX_INDEX,
  name as migrationName,
  run as runMigration,
} from './053-session-interaction-inbox-index.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-053-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const db = () => mongoose.connection.db!;

describe('migration 053-session-interaction-inbox-index', () => {
  it('导出固定迁移名称与索引定义（与模型/领域文档同名同键）', () => {
    expect(migrationName).toBe('053-session-interaction-inbox-index');
    expect(SESSION_INTERACTION_INBOX_INDEX).toEqual({
      collection: 'sessioninteractions',
      keys: { tenantId: 1, userId: 1, status: 1, expiresAt: 1 },
      options: { name: 'session_interaction_user_status_expires' },
    });
  });

  it('缺少 DB 连接时告警并跳过（不抛错）', async () => {
    vi.spyOn(mongoose.connection, 'db', 'get').mockReturnValueOnce(undefined as never);
    await expect(runMigration()).resolves.toBeUndefined();
  });

  it('幂等创建索引、保留既有索引且不改写文档', async () => {
    const collection = db().collection('sessioninteractions');
    await collection.insertOne({
      _id: new mongoose.Types.ObjectId(),
      interactionId: 'keep-me',
      status: 'PENDING',
    });
    await collection.createIndex(
      { interactionId: 1 },
      { unique: true, name: 'uniq_session_interaction_id' },
    );
    await runMigration();
    const snapshot = async () =>
      (await collection.indexes())
        .map((index) => ({
          name: index.name,
          key: index.key,
          unique: index.unique ?? false,
          expireAfterSeconds: index.expireAfterSeconds ?? null,
          partialFilterExpression: index.partialFilterExpression ?? null,
        }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));

    const first = await snapshot();
    const created = first.find(
      (index) => index.name === 'session_interaction_user_status_expires',
    );
    expect(created?.key).toEqual({ tenantId: 1, userId: 1, status: 1, expiresAt: 1 });
    expect(created?.unique).toBe(false);
    expect(created?.expireAfterSeconds).toBeNull();
    expect(created?.partialFilterExpression).toBeNull();
    expect(first.some((index) => index.name === 'uniq_session_interaction_id')).toBe(true);

    await runMigration();
    expect(await snapshot()).toEqual(first);
    expect(await collection.findOne({ interactionId: 'keep-me' })).toMatchObject({
      interactionId: 'keep-me',
      status: 'PENDING',
    });
  });

  it('真实索引异常上抛，由迁移 runner 统一兜底（不吞异常）', async () => {
    const fakeCollection = {
      indexes: vi.fn().mockRejectedValue(new Error('index backend failure')),
      createIndex: vi.fn(),
      dropIndex: vi.fn(),
    };
    vi.spyOn(db(), 'collection').mockReturnValueOnce(fakeCollection as never);
    await expect(runMigration()).rejects.toThrow('index backend failure');
  });
});
