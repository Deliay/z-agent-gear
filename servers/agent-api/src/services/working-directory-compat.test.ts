import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  deleteWorkingDirectoryRows,
  legacyFindWorkingDirectories,
  mirrorLegacyWorkingDirectoryToCanonical,
  normalizeObjectIdQuery,
  pickWorkingDirectoryId,
  workingDirectoryFieldFilter,
  workingDirectoryFieldWriteSet,
} from './working-directory-compat.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-wd-compat-test'));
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

describe('working-directory-compat', () => {
  it('pick/writeSet/filter helpers centralize dual-field semantics', () => {
    expect(pickWorkingDirectoryId({ workingDirectoryId: 'new', controllerWorkspaceId: 'old' }, 'controllerWorkspaceId')).toBe('new');
    expect(pickWorkingDirectoryId({ workingDirectoryId: null, controllerWorkspaceId: 'old' }, 'controllerWorkspaceId')).toBe('old');
    expect(pickWorkingDirectoryId(null, 'workspaceId')).toBeNull();
    expect(workingDirectoryFieldWriteSet('w1', 'workspaceId')).toEqual({ workingDirectoryId: 'w1', workspaceId: 'w1' });
    expect(workingDirectoryFieldFilter('w1', 'workspaceId')).toEqual({
      $or: [
        { workingDirectoryId: 'w1' },
        {
          $and: [
            { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
            { workspaceId: 'w1' },
          ],
        },
      ],
    });
  });

  it('normalizeObjectIdQuery converts id strings but preserves ObjectId and operator values', () => {
    const oid = new mongoose.Types.ObjectId();
    const normalized = normalizeObjectIdQuery({
      _id: oid.toString(),
      controllerId: { $in: [oid.toString()] },
      other: oid,
    });
    expect(normalized._id).toBeInstanceOf(mongoose.Types.ObjectId);
    expect((normalized.controllerId as { $in: unknown[] }).$in[0]).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(normalized.other).toBe(oid);
  });

  it('mirrors legacy docs to canonical and queries legacy collection with ObjectId filters', async () => {
    const oid = new mongoose.Types.ObjectId();
    const controllerId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    await db().collection('controllerworkspaces').insertOne({
      _id: oid,
      userId,
      tenantId: userId,
      controllerId,
      name: 'legacy',
      path: '/legacy',
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const rows = await legacyFindWorkingDirectories({ controllerId: controllerId.toString() });
    expect(rows).toHaveLength(1);
    const row = rows[0] as Record<string, unknown>;
    await mirrorLegacyWorkingDirectoryToCanonical(row);
    expect(await db().collection('workingdirectories').findOne({ _id: oid })).toMatchObject({
      name: 'legacy',
    });
    // mirror is idempotent and does not overwrite existing canonical
    await db().collection('workingdirectories').updateOne({ _id: oid }, { $set: { name: 'canonical' } });
    await mirrorLegacyWorkingDirectoryToCanonical(row);
    expect((await db().collection('workingdirectories').findOne({ _id: oid }))?.name).toBe('canonical');
  });

  it('deleteWorkingDirectoryRows removes both collections by same _id', async () => {
    const oid = new mongoose.Types.ObjectId();
    await db().collection('workingdirectories').insertOne({ _id: oid, name: 'a' });
    await db().collection('controllerworkspaces').insertOne({ _id: oid, name: 'a' });
    await deleteWorkingDirectoryRows(oid);
    expect(await db().collection('workingdirectories').countDocuments({ _id: oid })).toBe(0);
    expect(await db().collection('controllerworkspaces').countDocuments({ _id: oid })).toBe(0);
  });
});
