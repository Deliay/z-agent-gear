import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './035-session-queued-prompts.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-035-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

function indexMap(indexes: Array<Record<string, unknown>>) {
  return new Map(indexes.map((index) => [index.name as string, index]));
}

describe('migration 035-session-queued-prompts（T-PQMIG1）', () => {
  it('导出名与实现计划一致', () => {
    expect(migration.name).toBe('035-session-queued-prompts');
  });

  it('创建 {sessionId, status, createdAt} 派发索引', async () => {
    await migration.run();
    const indexes = indexMap((await db().collection('sessionqueuedprompts').indexes()) as never);
    expect(indexes.get('session_queued_prompt_session_status_created')).toMatchObject({
      key: { sessionId: 1, status: 1, createdAt: 1 },
    });
  });

  it('重复执行幂等（索引集合不变）', async () => {
    await migration.run();
    const first = (await db().collection('sessionqueuedprompts').indexes())
      .map((index) => index.name)
      .sort();
    await migration.run();
    const second = (await db().collection('sessionqueuedprompts').indexes())
      .map((index) => index.name)
      .sort();
    expect(second).toEqual(first);
  });
});
