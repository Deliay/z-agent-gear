import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { name as migrationName, run as runMigration } from './046-working-directory-expand.js';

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
  it('exports expected name', () => {
    expect(migrationName).toBe('046-working-directory-expand');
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

    const before = await db().collection('workingdirectories').countDocuments();
    expect(before).toBe(0);
    await runMigration();

    const copied = await db().collection('workingdirectories').findOne({ _id: oid });
    expect(copied).toMatchObject({ name: 'project', tenantId: legacyId });
    expect(await db().collection('controllerworkspaces').countDocuments({ _id: oid })).toBe(1);
    expect(await db().collection('sessions').findOne({})).toMatchObject({ workingDirectoryId: oid });
    expect(await db().collection('workflowinstances').findOne({})).toMatchObject({
      workingDirectoryId: oid,
    });
    expect(await db().collection('cloudhosts').findOne({})).toMatchObject({ workingDirectoryId: oid });
    // indexes
    const indexes = await db().collection('workingdirectories').indexes();
    expect(indexes.some((i) => i.name === 'userId_1_controllerId_1')).toBe(true);

    // idempotent: second run doesn't duplicate or overwrite
    await runMigration();
    expect(await db().collection('workingdirectories').countDocuments({ _id: oid })).toBe(1);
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
});
