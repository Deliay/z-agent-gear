import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  AUTOMATION_INDEXES,
  AUTOMATION_RUN_TRIGGER_PAGE_INDEX,
  AUTOMATION_RUN_TTL_INDEX,
  AUTOMATION_TRIGGER_CRON_DUE_INDEX,
  AUTOMATION_TRIGGER_WORKSPACE_LIST_INDEX,
  name as migrationName,
  run as runMigration,
} from './052-automation-indexes.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-052-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

describe('migration 052-automation-indexes', () => {
  it('exports fixed name and 4 index definitions', () => {
    expect(migrationName).toBe('052-automation-indexes');
    expect(AUTOMATION_INDEXES).toHaveLength(4);
    expect(AUTOMATION_TRIGGER_WORKSPACE_LIST_INDEX.options.name).toBe(
      'idx_automation_triggers_workspace_list',
    );
    expect(AUTOMATION_TRIGGER_CRON_DUE_INDEX.options.partialFilterExpression).toEqual({
      kind: 'CRON',
      enabled: true,
      deletedAt: null,
    });
    expect(AUTOMATION_RUN_TRIGGER_PAGE_INDEX.options.name).toBe('idx_automation_runs_trigger_page');
    expect(AUTOMATION_RUN_TTL_INDEX.options.expireAfterSeconds).toBe(2_592_000);
  });

  it('幂等创建 4 个索引且不改写既有文档', async () => {
    const existingId = new mongoose.Types.ObjectId();
    await db().collection('automationtriggers').insertOne({ _id: existingId, seed: true });
    await runMigration();
    const snapshot = async () => ({
      triggers: (await db().collection('automationtriggers').indexes())
        .map((index) => ({
          name: index.name,
          key: index.key,
          partial: index.partialFilterExpression,
        }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
      runs: (await db().collection('automationruns').indexes())
        .map((index) => ({ name: index.name, key: index.key, expireAfterSeconds: index.expireAfterSeconds }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
    });
    const first = await snapshot();
    expect(first.triggers.map((index) => index.name)).toEqual(
      expect.arrayContaining([
        'idx_automation_triggers_workspace_list',
        'idx_automation_triggers_cron_due',
      ]),
    );
    expect(first.runs.map((index) => index.name)).toEqual(
      expect.arrayContaining(['idx_automation_runs_trigger_page', 'idx_automation_runs_ttl']),
    );
    expect(first.runs.find((index) => index.name === 'idx_automation_runs_ttl')?.expireAfterSeconds).toBe(
      2_592_000,
    );
    expect(first.triggers.find((index) => index.name === 'idx_automation_triggers_cron_due')?.partial).toEqual({
      kind: 'CRON',
      enabled: true,
      deletedAt: null,
    });

    await runMigration();
    expect(await snapshot()).toEqual(first);
    expect(await db().collection('automationtriggers').findOne({ _id: existingId })).toMatchObject({
      seed: true,
    });
  });
});
