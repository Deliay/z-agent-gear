import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './040-cloud-host-harness-keys-backfill.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-040-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;
const hosts = () => db().collection('cloudhosts');

beforeEach(async () => {
  await db().dropDatabase();
});

async function seedHost(overrides: Record<string, unknown> = {}) {
  const _id = new mongoose.Types.ObjectId();
  await hosts().insertOne({
    _id,
    userId: new mongoose.Types.ObjectId(),
    tenantId: new mongoose.Types.ObjectId(),
    harnessTypes: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  return String(_id);
}

describe('migration 040-cloud-host-harness-keys-backfill', () => {
  it('exposes the migration name', () => {
    expect(migration.name).toBe('040-cloud-host-harness-keys-backfill');
  });

  it('由 uppercase harnessTypes 反推小写 harnessKeys（单/多/未知/空）', async () => {
    const one = await seedHost({ harnessTypes: ['OPENCODE'] });
    const multi = await seedHost({ harnessTypes: ['OPENCODE', 'KIMI_CODE', 'OPENCODE'] });
    const unknown = await seedHost({ harnessTypes: ['UNKNOWN'] });
    const empty = await seedHost({ harnessTypes: [] });
    const existing = await seedHost({ harnessTypes: ['OPENCODE'], harnessKeys: ['custom'] });

    await migration.run();

    expect((await hosts().findOne({ _id: new mongoose.Types.ObjectId(one) }))?.harnessKeys).toEqual([
      'opencode',
    ]);
    expect((await hosts().findOne({ _id: new mongoose.Types.ObjectId(multi) }))?.harnessKeys).toEqual([
      'opencode',
      'kimi_code',
    ]);
    expect((await hosts().findOne({ _id: new mongoose.Types.ObjectId(unknown) }))?.harnessKeys).toBeUndefined();
    expect((await hosts().findOne({ _id: new mongoose.Types.ObjectId(empty) }))?.harnessKeys).toBeUndefined();
    expect((await hosts().findOne({ _id: new mongoose.Types.ObjectId(existing) }))?.harnessKeys).toEqual([
      'custom',
    ]);
  });

  it('deletedAt 行同样回填；不改 harnessTypes；重复执行稳定', async () => {
    const deleted = await seedHost({ harnessTypes: ['DEEPSEEK_HARNESS'], deletedAt: new Date() });
    await migration.run();
    const first = await hosts().findOne({ _id: new mongoose.Types.ObjectId(deleted) });
    expect(first?.harnessKeys).toEqual(['deepseek_harness']);
    expect(first?.harnessTypes).toEqual(['DEEPSEEK_HARNESS']);

    await migration.run();
    const second = await hosts().findOne({ _id: new mongoose.Types.ObjectId(deleted) });
    expect(second?.harnessKeys).toEqual(['deepseek_harness']);
  });
});
