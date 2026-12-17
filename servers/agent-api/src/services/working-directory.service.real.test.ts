import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mocks = vi.hoisted(() => ({
  archiveByWorkingDirectory: vi.fn(),
  controllerFindOne: vi.fn(),
  controllerFindAllByUser: vi.fn(),
  controllerFindByIds: vi.fn(),
}));

vi.mock('../models/controller.js', () => ({
  Controller: { findOne: mocks.controllerFindOne },
}));
vi.mock('./controller.js', () => ({
  controllerService: {
    findAllByUser: mocks.controllerFindAllByUser,
    findByIds: mocks.controllerFindByIds,
  },
}));
vi.mock('./session.js', () => ({
  sessionService: { archiveByWorkingDirectory: mocks.archiveByWorkingDirectory },
}));
vi.mock('../middleware/redis.js', () => ({ getRedisClient: vi.fn() }));
vi.mock('../middleware/publish.js', () => ({ publish: vi.fn() }));

import { WorkingDirectory } from '../models/working-directory.js';
import { workingDirectoryService } from './working-directory.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-wd-service-real-test'));
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
beforeEach(async () => {
  vi.clearAllMocks();
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
  mocks.controllerFindOne.mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: 'c', status: 'online' }) });
  mocks.controllerFindAllByUser.mockResolvedValue([]);
  mocks.controllerFindByIds.mockResolvedValue(new Map());
  mocks.archiveByWorkingDirectory.mockResolvedValue(0);
});
const db = () => mongoose.connection.db!;
const oid = () => new mongoose.Types.ObjectId();

describe('WorkingDirectoryService real compatibility window', () => {
  it('create dual-writes both collections with the same _id', async () => {
    const userId = oid();
    const controllerId = oid();
    const created = await workingDirectoryService.create(String(controllerId), String(userId), '/home/a');
    expect(await db().collection('workingdirectories').findOne({ _id: oid() })).toBeNull();
    const canonical = await db().collection('workingdirectories').findOne({ _id: new mongoose.Types.ObjectId(String(created.id)) });
    const legacy = await db().collection('controllerworkspaces').findOne({ _id: new mongoose.Types.ObjectId(String(created.id)) });
    expect(canonical?.path).toBe('/home/a');
    expect(legacy?.path).toBe('/home/a');
    expect(String(canonical?._id)).toBe(String(legacy?._id));
  });

  it('toggle/delete on legacy-only document mirrors to canonical and updates both', async () => {
    const userId = oid();
    const controllerId = oid();
    const legacyId = oid();
    await db().collection('controllerworkspaces').insertOne({
      _id: legacyId,
      userId,
      tenantId: userId,
      controllerId,
      name: 'legacy-only',
      path: '/legacy-only',
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const toggled = await workingDirectoryService.toggle(String(legacyId), String(userId));
    expect(toggled?.isEnabled).toBe(false);
    expect((await db().collection('workingdirectories').findOne({ _id: legacyId }))?.isEnabled).toBe(false);
    expect((await db().collection('controllerworkspaces').findOne({ _id: legacyId }))?.isEnabled).toBe(false);

    const deleted = await workingDirectoryService.delete(String(legacyId), String(userId));
    expect(deleted).toBe(true);
    expect(await db().collection('workingdirectories').findOne({ _id: legacyId })).toBeNull();
    expect(await db().collection('controllerworkspaces').findOne({ _id: legacyId })).toBeNull();
  });

  it('ensureWorkingDirectory reuses legacy collection row _id and creates same-_id canonical mirror', async () => {
    const userId = oid();
    const controllerId = oid();
    const legacyId = oid();
    await db().collection('controllerworkspaces').insertOne({
      _id: legacyId,
      userId,
      tenantId: userId,
      controllerId,
      name: 'ws',
      path: '/home/worker/workspace',
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const first = await workingDirectoryService.ensureWorkingDirectory(
      String(controllerId),
      String(userId),
      '/home/worker/workspace',
    );
    expect(first.id).toBe(String(legacyId));
    expect(await db().collection('workingdirectories').countDocuments({})).toBe(1);
    expect(await db().collection('workingdirectories').findOne({ _id: legacyId })).toMatchObject({ path: '/home/worker/workspace' });
    const second = await workingDirectoryService.ensureWorkingDirectory(
      String(controllerId),
      String(userId),
      '/home/worker/workspace',
    );
    expect(second.id).toBe(String(legacyId));
    expect(await db().collection('workingdirectories').countDocuments({})).toBe(1);
  });

  it('create counts legacy-only rows towards the 10 directory limit', async () => {
    const userId = oid();
    const controllerId = oid();
    await db().collection('controllerworkspaces').insertMany(
      Array.from({ length: 10 }, (_, i) => ({
        _id: oid(),
        userId,
        tenantId: userId,
        controllerId,
        name: `p-${i}`,
        path: `/p/${i}`,
        isEnabled: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );
    await expect(
      workingDirectoryService.create(String(controllerId), String(userId), '/p/over-limit'),
    ).rejects.toThrow('Maximum working directories reached');
  });
});
