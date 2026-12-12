import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { latestUsageBySessionIds } from './token-usage.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-token-usage-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await mongoose.connection.collection('acpmessages').deleteMany({});
});

const messages = () => mongoose.connection.collection('acpmessages');

async function insertUsage(
  sessionId: mongoose.Types.ObjectId,
  used: number,
  overrides: Record<string, unknown> = {},
) {
  await messages().insertOne({
    sessionId,
    direction: 'output',
    type: 'text',
    content: { sessionUpdate: 'usage_update', used, size: 200000 },
    subagentId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
}

describe('latestUsageBySessionIds（T-WCLP-TOKEN1~5）', () => {
  it('同会话多条用量取 _id 最大（最新）一条', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    await insertUsage(sessionId, 100);
    await insertUsage(sessionId, 300);
    await insertUsage(sessionId, 200);

    const result = await latestUsageBySessionIds([sessionId.toString()]);
    expect(result.get(sessionId.toString())).toBe(200);
  });

  it('主会话（显式 null 与字段缺失）均命中，子会话用量忽略', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    // 存量文档：无 subagentId 字段
    await messages().insertOne({
      sessionId,
      direction: 'output',
      type: 'text',
      content: { sessionUpdate: 'usage_update', used: 111 },
    });
    // 子会话用量：不得混入
    await insertUsage(sessionId, 999, { subagentId: 'sub-1' });

    const result = await latestUsageBySessionIds([sessionId.toString()]);
    expect(result.get(sessionId.toString())).toBe(111);
  });

  it('无用量会话不进入 Map（不返回 0 伪造）', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    await messages().insertOne({
      sessionId,
      direction: 'output',
      type: 'text',
      content: { sessionUpdate: 'agent_message_chunk', text: 'hello' },
      subagentId: null,
    });

    const result = await latestUsageBySessionIds([sessionId.toString()]);
    expect(result.has(sessionId.toString())).toBe(false);
  });

  it('非法 sessionId 忽略且不抛错', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    await insertUsage(sessionId, 42);

    const result = await latestUsageBySessionIds(['not-an-object-id', '', sessionId.toString()]);
    expect(result.size).toBe(1);
    expect(result.get(sessionId.toString())).toBe(42);
  });

  it('空集合不执行聚合，直接返回空 Map', async () => {
    const result = await latestUsageBySessionIds([]);
    expect(result.size).toBe(0);
  });

  it('多会话一次聚合各自返回最新值', async () => {
    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await insertUsage(a, 10);
    await insertUsage(a, 20);
    await insertUsage(b, 30);

    const result = await latestUsageBySessionIds([a.toString(), b.toString()]);
    expect(result.get(a.toString())).toBe(20);
    expect(result.get(b.toString())).toBe(30);
  });
});
