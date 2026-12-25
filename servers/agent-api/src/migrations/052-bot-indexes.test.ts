import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { run, BOT_INDEXES, name } from './052-bot-indexes.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-052-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  const db = mongoose.connection.db!;
  for (const col of ['bots', 'workspacebotmemories', 'workspacebotmemoryevents', 'sessions']) {
    await db.collection(col).drop().catch(() => undefined);
  }
});

describe('052-bot-indexes', () => {
  it('exports expected migration name and creates all indexes idempotently without rewriting docs', async () => {
    expect(name).toBe('052-bot-indexes');
    const db = mongoose.connection.db!;
    const legacyId = new mongoose.Types.ObjectId();
    await db.collection('sessions').insertOne({
      _id: legacyId,
      userId: new mongoose.Types.ObjectId(),
      tenantId: new mongoose.Types.ObjectId(),
      controllerId: new mongoose.Types.ObjectId(),
      controllerName: 'legacy',
      acpServerType: 'opencode',
      status: 'idling',
    });

    await run();
    await run();

    const byCollection = new Map<string, Set<string>>();
    for (const col of ['bots', 'workspacebotmemories', 'workspacebotmemoryevents', 'sessions']) {
      const idxs = await db.collection(col).indexes();
      byCollection.set(col, new Set(idxs.map((i) => i.name).filter((n): n is string => Boolean(n))));
    }

    for (const idx of BOT_INDEXES) {
      expect(byCollection.get(idx.collection)?.has(idx.options.name)).toBe(true);
    }

    const legacyAfter = await db.collection('sessions').findOne({ _id: legacyId });
    expect(legacyAfter?.runtimeKind).toBeUndefined();
    expect(legacyAfter?.botId).toBeUndefined();

    const sessionIdxs = await db.collection('sessions').indexes();
    const botStatusIdx = sessionIdxs.find((i) => i.name === 'session_bot_status');
    expect(botStatusIdx?.partialFilterExpression).toEqual({ botId: { $type: 'objectId' } });

    const botIdxs = await db.collection('bots').indexes();
    expect(botIdxs.find((i) => i.name === 'uniq_bot_workspace_slug')?.unique).toBe(true);
    expect(botIdxs.find((i) => i.key.tenantId === 1)).toBeTruthy();
  });
});
