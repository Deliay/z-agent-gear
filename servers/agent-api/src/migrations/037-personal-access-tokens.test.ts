import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './037-personal-access-tokens.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-037-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

function indexMap(indexes: Array<Record<string, unknown>>) {
  return new Map(indexes.map((index) => [index.name as string, index]));
}

describe('migration 037-personal-access-tokens（T-MIG037）', () => {
  it('导出名与实现计划一致', () => {
    expect(migration.name).toBe('037-personal-access-tokens');
  });

  it('创建三索引且固定名', async () => {
    await migration.run();
    const indexes = indexMap((await db().collection('personalaccesstokens').indexes()) as never);
    expect(indexes.get('pat_token_hash_unique')).toMatchObject({
      key: { tokenHash: 1 },
      unique: true,
    });
    expect(indexes.get('pat_user_created')).toMatchObject({
      key: { userId: 1, createdAt: -1 },
    });
    expect(indexes.get('pat_tenant')).toMatchObject({ key: { tenantId: 1 } });
  });

  it('重复执行幂等（索引集合不变）', async () => {
    await migration.run();
    const first = (await db().collection('personalaccesstokens').indexes())
      .map((index) => index.name)
      .sort();
    await migration.run();
    const second = (await db().collection('personalaccesstokens').indexes())
      .map((index) => index.name)
      .sort();
    expect(second).toEqual(first);
  });

  it('tokenHash 唯一约束生效（重复插入 E11000）', async () => {
    const collection = db().collection('personalaccesstokens');
    await collection.insertOne({ tokenHash: 'h'.repeat(64) });
    await expect(collection.insertOne({ tokenHash: 'h'.repeat(64) })).rejects.toMatchObject({
      code: 11000,
    });
  });
});
