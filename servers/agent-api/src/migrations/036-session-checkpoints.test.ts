import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './036-session-checkpoints.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-036-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

function indexMap(indexes: Array<Record<string, unknown>>) {
  return new Map(indexes.map((index) => [index.name as string, index]));
}

describe('migration 036-session-checkpoints（T-CKMIG1）', () => {
  it('导出名与实现计划一致', () => {
    expect(migration.name).toBe('036-session-checkpoints');
  });

  it('创建 {sessionId, turnSeq} unique 与 {sessionId, turnMessageId} 索引', async () => {
    await migration.run();
    const indexes = indexMap((await db().collection('sessioncheckpoints').indexes()) as never);
    expect(indexes.get('session_checkpoint_session_turn_unique')).toMatchObject({
      key: { sessionId: 1, turnSeq: -1 },
      unique: true,
    });
    expect(indexes.get('session_checkpoint_session_turn_message')).toMatchObject({
      key: { sessionId: 1, turnMessageId: 1 },
    });
  });

  it('重复执行幂等（索引集合不变）', async () => {
    await migration.run();
    const first = (await db().collection('sessioncheckpoints').indexes())
      .map((index) => index.name)
      .sort();
    await migration.run();
    const second = (await db().collection('sessioncheckpoints').indexes())
      .map((index) => index.name)
      .sort();
    expect(second).toEqual(first);
  });

  it('唯一键冲突：同 sessionId+turnSeq 第二条插入失败（多副本幂等落库基础）', async () => {
    const collection = db().collection('sessioncheckpoints');
    const sessionId = new mongoose.Types.ObjectId();
    await collection.insertOne({ sessionId, turnSeq: 1, commitSha: 'c1', treeSha: 't1' });
    await expect(
      collection.insertOne({ sessionId, turnSeq: 1, commitSha: 'c2', treeSha: 't2' }),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
