import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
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
});
