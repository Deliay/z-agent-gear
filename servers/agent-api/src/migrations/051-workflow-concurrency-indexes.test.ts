import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  WORKFLOW_CONCURRENCY_INDEXES,
  WORKFLOW_CONCURRENCY_STATE_UNIQUE_INDEX,
  WORKFLOW_INSTANCE_CLAIM_EXPIRY_INDEX,
  WORKFLOW_INSTANCE_QUEUE_INDEX,
  WORKFLOW_INSTANCE_SLOT_INDEX,
  name as migrationName,
  run as runMigration,
} from './051-workflow-concurrency-indexes.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-051-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

describe('migration 051-workflow-concurrency-indexes', () => {
  it('exports fixed migration name and index definitions', () => {
    expect(migrationName).toBe('051-workflow-concurrency-indexes');
    expect(WORKFLOW_CONCURRENCY_INDEXES).toHaveLength(4);
    expect(WORKFLOW_INSTANCE_SLOT_INDEX.options.name).toBe('workflow_instance_controller_slot');
    expect(WORKFLOW_INSTANCE_QUEUE_INDEX.options.partialFilterExpression).toEqual({ queueSeq: { $type: 'number' } });
    expect(WORKFLOW_INSTANCE_CLAIM_EXPIRY_INDEX.options.partialFilterExpression).toEqual({
      queueClaimExpiresAt: { $type: 'date' },
    });
    expect(WORKFLOW_CONCURRENCY_STATE_UNIQUE_INDEX.options.unique).toBe(true);
  });

  it('replaces same-key default-name index before creating fixed-name index (autoIndex compat)', async () => {
    const collection = db().collection('workflowinstances');
    await collection.insertOne({ _id: new mongoose.Types.ObjectId(), seed: true });
    const existingIndexes = await collection.indexes().catch(() => []);
    for (const index of existingIndexes) {
      if (index.name && index.name !== '_id_') await collection.dropIndex(index.name);
    }
    await collection.createIndex({ controllerId: 1, concurrencySlotHeld: 1, deletedAt: 1 });
    expect((await collection.indexes()).some((i) => i.name === 'controllerId_1_concurrencySlotHeld_1_deletedAt_1')).toBe(true);
    await runMigration();
    const indexes = await collection.indexes();
    expect(indexes.some((i) => i.name === 'workflow_instance_controller_slot')).toBe(true);
    expect(indexes.some((i) => i.name === 'controllerId_1_concurrencySlotHeld_1_deletedAt_1')).toBe(false);
  });

  it('idempotently creates indexes and leaves existing workflowinstances documents untouched', async () => {
    const existing = {
      _id: new mongoose.Types.ObjectId(),
      name: 'legacy-instance',
      custom: 'keep-me',
    };
    await db().collection('workflowinstances').insertOne(existing);
    await runMigration();
    const snapshot = async () => ({
      workflows: (await db().collection('workflowinstances').indexes())
        .map((i) => ({ name: i.name, key: i.key, unique: i.unique ?? false, partial: i.partialFilterExpression }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
      states: (await db().collection('workflowconcurrencystates').indexes())
        .map((i) => ({ name: i.name, key: i.key, unique: i.unique ?? false }))
        .sort((a, b) => String(a.name).localeCompare(String(b.name))),
    });
    const first = await snapshot();
    const queueIndex = first.workflows.find((i) => i.name === 'workflow_instance_controller_queue');
    expect(queueIndex?.key).toEqual({ queueControllerId: 1, queueSeq: 1 });
    expect(queueIndex?.partial).toEqual({ queueSeq: { $type: 'number' } });
    const stateIndex = first.states.find((i) => i.name === 'workflow_concurrency_state_controller_unique');
    expect(stateIndex?.unique).toBe(true);
    await runMigration();
    expect(await snapshot()).toEqual(first);
    const doc = await db().collection('workflowinstances').findOne({ _id: existing._id });
    expect(doc).toMatchObject({ name: 'legacy-instance', custom: 'keep-me' });
    expect(doc).not.toHaveProperty('concurrencySlotHeld');
  });
});
