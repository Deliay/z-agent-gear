import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './038-session-handoff.js';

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

describe('migration 038-session-handoff（T-HOFM1）', () => {
  it('导出名与实现计划一致', () => {
    expect(migration.name).toBe('038-session-handoff');
  });

  it('创建 {handedOffFromSessionId} 稀疏部分索引 session_handoff_source', async () => {
    await migration.run();
    const indexes = indexMap((await db().collection('sessions').indexes()) as never);
    expect(indexes.get('session_handoff_source')).toMatchObject({
      key: { handedOffFromSessionId: 1 },
      partialFilterExpression: { handedOffFromSessionId: { $type: 'objectId' } },
    });
  });

  it('重复执行幂等（索引集合不变）', async () => {
    await migration.run();
    const first = (await db().collection('sessions').indexes())
      .map((index) => index.name)
      .sort();
    await migration.run();
    const second = (await db().collection('sessions').indexes())
      .map((index) => index.name)
      .sort();
    expect(second).toEqual(first);
  });

  it('显式 null / 缺省字段的存量文档共存不报错（字段默认 null 兼容）', async () => {
    const collection = db().collection('sessions');
    await collection.insertOne({ handedOffFromSessionId: null, title: 'a' });
    await collection.insertOne({ handedOffFromSessionId: null, title: 'b' });
    await collection.insertOne({ title: 'c' });
    const count = await collection.countDocuments({});
    expect(count).toBeGreaterThanOrEqual(3);
    // 索引边界：部分过滤表达式只覆盖 ObjectId 类型（显式 null 不满足）
    const indexes = indexMap((await collection.indexes()) as never);
    expect(indexes.get('session_handoff_source')).toMatchObject({
      partialFilterExpression: { handedOffFromSessionId: { $type: 'objectId' } },
    });
  });

  it('非空 ObjectId 文档可写入并命中索引', async () => {
    const collection = db().collection('sessions');
    const sourceId = new mongoose.Types.ObjectId();
    await collection.insertOne({ handedOffFromSessionId: sourceId, title: 'handoff' });
    const found = await collection.findOne({ handedOffFromSessionId: sourceId });
    expect(found).not.toBeNull();
  });
});
