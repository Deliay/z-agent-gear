import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const logSpies = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock('../observability/logger.js', () => ({
  logger: { child: () => ({ info: logSpies.info, warn: logSpies.warn }) },
}));

import { name as migrationName, run as runMigration } from './047-working-directory-migrate.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-047-test'));
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
beforeEach(async () => {
  logSpies.info.mockReset();
  logSpies.warn.mockReset();
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
});
const db = () => mongoose.connection.db!;

describe('migration 047-working-directory-migrate', () => {
  it('exports expected name', () => {
    expect(migrationName).toBe('047-working-directory-migrate');
  });

  it('backfills WORKSPACE -> WORKING_DIRECTORY idempotently and skips HUMAN', async () => {
    await db().collection('workgroupmembers').insertMany([
      { kind: 'MEMBER', slug: 'a', worktreeMode: 'WORKSPACE' },
      { kind: 'ORCHESTRATOR', slug: 'b', worktreeMode: 'WORKSPACE' },
      { kind: 'HUMAN', slug: 'human', worktreeMode: 'WORKSPACE' },
      { kind: 'MEMBER', slug: 'c', worktreeMode: 'INHERIT' },
    ]);
    await runMigration();
    const rows = await db().collection('workgroupmembers').find({}).toArray();
    expect(rows.find((r) => r.slug === 'a')?.worktreeMode).toBe('WORKING_DIRECTORY');
    expect(rows.find((r) => r.slug === 'b')?.worktreeMode).toBe('WORKING_DIRECTORY');
    expect(rows.find((r) => r.slug === 'human')?.worktreeMode).toBe('WORKSPACE');
    expect(rows.find((r) => r.slug === 'c')?.worktreeMode).toBe('INHERIT');
    await runMigration();
    expect(
      await db().collection('workgroupmembers').countDocuments({ worktreeMode: 'WORKING_DIRECTORY' }),
    ).toBe(2);
  });

  it('warns when remaining legacy items exist and logs info when none remain', async () => {
    await db().collection('workgroupmembers').insertMany([
      { kind: 'MEMBER', slug: 'a', worktreeMode: 'WORKSPACE' },
    ]);
    await db().collection('sessions').insertOne({
      controllerWorkspaceId: new mongoose.Types.ObjectId(),
    });
    await runMigration();
    expect(logSpies.warn).toHaveBeenCalled();
    const warnPayload = JSON.stringify(logSpies.warn.mock.calls[0][0]);
    expect(warnPayload).toContain('remainingWorktreeModes');
    expect(warnPayload).not.toMatch(/secret|token|password/i);

    await db().collection('sessions').deleteMany({});
    logSpies.warn.mockReset();
    logSpies.info.mockReset();
    await runMigration();
    expect(logSpies.warn).not.toHaveBeenCalled();
    expect(logSpies.info).toHaveBeenCalled();
  });
});
