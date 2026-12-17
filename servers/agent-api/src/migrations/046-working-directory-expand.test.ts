import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { BATCH_SIZE, name as migrationName, run as runMigration } from './046-working-directory-expand.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-046-test'));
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

describe('migration 046-working-directory-expand', () => {
  it('exports expected name and batch size', () => {
    expect(migrationName).toBe('046-working-directory-expand');
    expect(BATCH_SIZE).toBeGreaterThan(0);
  });

  it('copies controllerworkspaces preserving _id, backfills fields, is idempotent and creates indexes', async () => {
    const oid = new mongoose.Types.ObjectId();
    const legacyId = new mongoose.Types.ObjectId();
    await db().collection('controllerworkspaces').insertOne({
      _id: oid,
      userId: legacyId,
      controllerId: new mongoose.Types.ObjectId(),
      name: 'project',
      path: '/home/project',
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db().collection('sessions').insertOne({
      controllerWorkspaceId: oid,
      controllerId: new mongoose.Types.ObjectId(),
    });
    await db().collection('workflowinstances').insertOne({
      workspaceId: oid,
      continuationHistory: [{ fromWorkspaceId: oid, toWorkspaceId: oid }],
    });
    await db().collection('cloudhosts').insertOne({ workspaceId: oid });
    await db().collection('workgroups').insertOne({ controllerWorkspaceId: oid });

    await runMigration();

    const copied = await db().collection('workingdirectories').findOne({ _id: oid });
    expect(copied).toMatchObject({ name: 'project', tenantId: legacyId });
    expect(await db().collection('controllerworkspaces').countDocuments({ _id: oid })).toBe(1);
    const session = await db().collection('sessions').findOne({});
    expect(session?.workingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(session?.workingDirectoryId)).toBe(String(oid));
    const cloudHost = await db().collection('cloudhosts').findOne({});
    expect(cloudHost?.workingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    const group = await db().collection('workgroups').findOne({});
    expect(group?.workingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    const wf = await db().collection('workflowinstances').findOne({});
    expect(wf?.workingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    const entry = (wf?.continuationHistory as Array<Record<string, unknown>>)[0];
    expect(entry.fromWorkingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(entry.toWorkingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(entry.fromWorkingDirectoryId)).toBe(String(oid));
    expect(String(entry.toWorkingDirectoryId)).toBe(String(oid));

    const indexes = await db().collection('workingdirectories').indexes();
    expect(indexes.some((i) => i.name === 'userId_1_controllerId_1')).toBe(true);

    // idempotent: second run doesn't duplicate or change documents
    const before = await db().collection('workflowinstances').findOne({});
    await runMigration();
    expect(await db().collection('workingdirectories').countDocuments({ _id: oid })).toBe(1);
    expect(await db().collection('workflowinstances').findOne({})).toEqual(before);
  });

  it('mixed scenario: top-level already new + continuation entries only old are backfilled with ObjectId values', async () => {
    const newId = new mongoose.Types.ObjectId();
    const fromId = new mongoose.Types.ObjectId();
    const toId = new mongoose.Types.ObjectId();
    await db().collection('workflowinstances').insertOne({
      workspaceId: new mongoose.Types.ObjectId(),
      workingDirectoryId: newId,
      continuationHistory: [
        { fromWorkspaceId: fromId, toWorkspaceId: toId, at: new Date() },
      ],
    });

    await runMigration();

    const wf = await db().collection('workflowinstances').findOne({});
    expect(String(wf?.workingDirectoryId)).toBe(String(newId));
    const entry = (wf?.continuationHistory as Array<Record<string, unknown>>)[0];
    expect(entry.fromWorkingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(entry.toWorkingDirectoryId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(entry.fromWorkingDirectoryId)).toBe(String(fromId));
    expect(String(entry.toWorkingDirectoryId)).toBe(String(toId));
    expect(entry.fromWorkingDirectoryId).not.toBe('$continuationHistory.$[entry].fromWorkspaceId');

    const snapshot = await db().collection('workflowinstances').findOne({});
    await runMigration();
    expect(await db().collection('workflowinstances').findOne({})).toEqual(snapshot);
  });

  it('does not overwrite existing new field value', async () => {
    const oldId = new mongoose.Types.ObjectId();
    const newId = new mongoose.Types.ObjectId();
    await db().collection('sessions').insertOne({
      controllerWorkspaceId: oldId,
      workingDirectoryId: newId,
    });
    await runMigration();
    expect(await db().collection('sessions').findOne({})).toMatchObject({ workingDirectoryId: newId });
  });

  it('handles batches exceeding BATCH_SIZE idempotently', async () => {
    const docs = Array.from({ length: BATCH_SIZE + 3 }, (_, i) => ({
      _id: new mongoose.Types.ObjectId(),
      userId: new mongoose.Types.ObjectId(),
      controllerId: new mongoose.Types.ObjectId(),
      name: `p-${i}`,
      path: `/p/${i}`,
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    await db().collection('controllerworkspaces').insertMany(docs);
    await runMigration();
    expect(await db().collection('workingdirectories').countDocuments({})).toBe(docs.length);
  });
});
