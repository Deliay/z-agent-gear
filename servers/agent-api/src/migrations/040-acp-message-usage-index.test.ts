import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './040-acp-message-usage-index.js';
import { AcpMessage } from '../models/acp-message.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-040-test'));
  // 先完成模型 autoIndex，避免异步建索引插入到幂等断言之间
  await AcpMessage.init();
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

function indexMap(indexes: Array<Record<string, unknown>>) {
  return new Map(indexes.map((index) => [index.name as string, index]));
}

describe('migration 040-acp-message-usage-index（T-WCLP-IDX1）', () => {
  it('导出名与实现计划一致', () => {
    expect(migration.name).toBe('040-acp-message-usage-index');
  });

  it('创建固定名部分索引 acp_usage_session_id_desc，键序 {sessionId:1,_id:-1}', async () => {
    await migration.run();
    const indexes = indexMap((await db().collection('acpmessages').indexes()) as never);
    expect(indexes.get('acp_usage_session_id_desc')).toMatchObject({
      key: { sessionId: 1, _id: -1 },
      partialFilterExpression: { 'content.sessionUpdate': 'usage_update' },
    });
  });

  it('重复执行幂等（索引集合不变）', async () => {
    await migration.run();
    const first = (await db().collection('acpmessages').indexes())
      .map((index) => index.name)
      .sort();
    await migration.run();
    const second = (await db().collection('acpmessages').indexes())
      .map((index) => index.name)
      .sort();
    expect(second).toEqual(first);
  });

  it('模型声明固定索引名，迁移后 autoIndex 重启幂等无 IndexOptionsConflict', async () => {
    const declared = AcpMessage.schema.indexes().find(
      ([keys]) => JSON.stringify(keys) === JSON.stringify({ sessionId: 1, _id: -1 }),
    );
    expect(declared?.[1]).toMatchObject({
      name: 'acp_usage_session_id_desc',
      partialFilterExpression: { 'content.sessionUpdate': 'usage_update' },
    });
    // 模拟服务重启：Mongoose autoIndex 按模型声明再次 createIndex（若名冲突会在此 reject）
    await AcpMessage.createIndexes();
    const indexes = indexMap((await db().collection('acpmessages').indexes()) as never);
    const sameKey = [...indexes.values()].filter(
      (index) => JSON.stringify(index.key) === JSON.stringify({ sessionId: 1, _id: -1 }),
    );
    expect(sameKey).toHaveLength(1);
    expect(sameKey[0].name).toBe('acp_usage_session_id_desc');
  });

  it('已有默认名同键索引时替换为固定名且不冲突', async () => {
    const collection = db().collection('acpmessages');
    // 清掉前序用例的固定名索引，模拟 Mongoose autoIndex 先用默认名建出同键索引
    await collection.dropIndexes();
    await collection.createIndex(
      { sessionId: 1, _id: -1 },
      { name: 'sessionId_1__id_-1' },
    );
    await migration.run();
    const indexes = indexMap((await collection.indexes()) as never);
    expect(indexes.has('acp_usage_session_id_desc')).toBe(true);
    expect(indexes.has('sessionId_1__id_-1')).toBe(false);
    const sameKey = [...indexes.values()].filter(
      (index) =>
        JSON.stringify(index.key) === JSON.stringify({ sessionId: 1, _id: -1 }),
    );
    expect(sameKey).toHaveLength(1);
  });
});
