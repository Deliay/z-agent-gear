import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './033-workgroup-worktree-backfill.js';

const GROUP_ID = new mongoose.Types.ObjectId();
const USER_ID = new mongoose.Types.ObjectId();
const TENANT_ID = USER_ID;

let server: MongoMemoryServer;

function members() {
  return mongoose.connection.collection('workgroupmembers');
}

function sessions() {
  return mongoose.connection.collection('sessions');
}

async function insertMember(overrides: Record<string, unknown>) {
  await members().insertOne({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workgroupId: GROUP_ID,
    slug: 'dev',
    kind: 'MEMBER',
    subject: 'dev',
    initialPrompt: '',
    state: 'ACTIVE',
    ...overrides,
  });
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-033-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await Promise.all([members().deleteMany({}), sessions().deleteMany({})]);
});

describe('033-workgroup-worktree-backfill（T-MIG33*）', () => {
  it('T-MIG331: 缺失 worktreeCleanupState → 补 NONE（含 null）', async () => {
    await insertMember({ slug: 'missing' });
    await insertMember({ slug: 'null-state', worktreeCleanupState: null });
    await insertMember({ slug: 'kept', worktreeCleanupState: 'REMOVED' });

    await migration.run();

    const rows = await members().find({}).toArray();
    const bySlug = new Map(rows.map((row) => [row.slug, row]));
    expect(bySlug.get('missing')?.worktreeCleanupState).toBe('NONE');
    expect(bySlug.get('null-state')?.worktreeCleanupState).toBe('NONE');
    expect(bySlug.get('kept')?.worktreeCleanupState).toBe('REMOVED');
  });

  it('T-MIG332: sessionId 指向带 worktree 的会话 → 回写路径与分支', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    await sessions().insertOne({
      _id: sessionId,
      userId: USER_ID,
      worktreePath: '/home/fake/.zag/worktrees/ws/dev-abcd',
      worktreeBranch: 'ws/dev-abcd',
      status: 'ended',
    });
    await insertMember({ slug: 'legacy', sessionId, worktreePath: null, worktreeBranch: null });
    await insertMember({ slug: 'no-session', sessionId: null });
    await insertMember({ slug: 'manual', worktreePath: '/custom/path', worktreeBranch: 'custom' });

    await migration.run();

    const rows = await members().find({}).toArray();
    const bySlug = new Map(rows.map((row) => [row.slug, row]));
    expect(bySlug.get('legacy')).toMatchObject({
      worktreePath: '/home/fake/.zag/worktrees/ws/dev-abcd',
      worktreeBranch: 'ws/dev-abcd',
    });
    expect(bySlug.get('no-session')?.worktreePath ?? null).toBeNull();
    // 已有登记不被覆盖
    expect(bySlug.get('manual')?.worktreePath).toBe('/custom/path');
    expect(bySlug.get('manual')?.worktreeBranch).toBe('custom');
  });

  it('会话无 worktree → 保持 null（不误写）', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    await sessions().insertOne({ _id: sessionId, userId: USER_ID, status: 'ended' });
    await insertMember({ slug: 'legacy', sessionId, worktreePath: null });

    await migration.run();

    const row = await members().findOne({ slug: 'legacy' });
    expect(row?.worktreePath ?? null).toBeNull();
  });

  it('T-MIG333: 重复执行幂等（字段零变化、无重复回写）', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    await sessions().insertOne({
      _id: sessionId,
      userId: USER_ID,
      worktreePath: '/home/fake/.zag/worktrees/ws/dev-abcd',
      worktreeBranch: 'ws/dev-abcd',
      status: 'ended',
    });
    await insertMember({ slug: 'legacy', sessionId, worktreePath: null });

    await migration.run();
    const first = await members().find({}).sort({ slug: 1 }).toArray();
    await migration.run();
    const second = await members().find({}).sort({ slug: 1 }).toArray();

    expect(second).toEqual(first);
    expect(second[0]).toMatchObject({
      worktreeCleanupState: 'NONE',
      worktreePath: '/home/fake/.zag/worktrees/ws/dev-abcd',
      worktreeBranch: 'ws/dev-abcd',
    });
  });
});
