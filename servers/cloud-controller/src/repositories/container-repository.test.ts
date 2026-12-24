import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  InMemoryContainerRepository,
  MongoContainerRepository,
  type CreateContainerInput,
  type ContainerRepository,
} from './container-repository.js';
import { CloudContainer } from '../models/cloud-container.js';

let server: MongoMemoryServer;

function leaseName(): string {
  return `repo-test-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedRaw(
  kind: 'mongo' | 'inmemory',
  repo: ContainerRepository,
  overrides: Partial<CreateContainerInput> & Record<string, unknown> = {},
): Promise<{ id: string; name: string }> {
  const name = String(overrides.name ?? leaseName());
  const now = new Date();
  const base = {
    name,
    namespace: 'zag-cloud',
    purpose: 'harness' as const,
    image: 'worker:test',
    ...overrides,
  };
  if (kind === 'mongo') {
    const normalized = { ...base };
    if (!normalized.createdAt) normalized.createdAt = now;
    if (!normalized.updatedAt) normalized.updatedAt = now;
    const inserted = await mongoose.connection
      .collection('cloudcontainers')
      .insertOne(normalized as Record<string, unknown>);
    return { id: String(inserted.insertedId), name };
  }
  const created = await repo.create({
    ...base,
    createdAt: overrides.createdAt instanceof Date ? overrides.createdAt : now,
    updatedAt: overrides.updatedAt instanceof Date ? overrides.updatedAt : now,
  });
  return { id: created.id, name };
}

function both(): Array<{
  kind: 'mongo' | 'inmemory';
  repo: ContainerRepository;
}> {
  return [
    { kind: 'mongo', repo: new MongoContainerRepository() },
    { kind: 'inmemory', repo: new InMemoryContainerRepository() },
  ];
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-gear-cloud-controller-repo-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await mongoose.connection.collection('cloudcontainers').deleteMany({});
});

describe('ContainerRepository contract (Mongo + InMemory)', () => {
  it('T-CSS-REPO1: create defaults storageArchiveCallbackDeliveredAt to null and update resets it', async () => {
    for (const { repo } of both()) {
      const created = await repo.create({
        name: leaseName(),
        namespace: 'zag-cloud',
        purpose: 'harness',
        image: 'worker:test',
        status: 'exited',
        storageId: 'a'.repeat(24),
        storagePvcName: `zag-storage-${'a'.repeat(24)}`,
        connectedAt: new Date(),
        storageArchiveStatus: 'succeeded',
      });
      expect(created.storageArchiveCallbackDeliveredAt).toBeNull();

      const at = new Date('2026-12-22T10:00:00Z');
      expect(await repo.markArchiveCallbackDelivered(created.id, null, at)).toBe(false);
      await repo.update(created.id, { storageArchiveId: 'arch-1' });
      expect(await repo.markArchiveCallbackDelivered(created.id, 'arch-1', at)).toBe(true);
      expect((await repo.findById(created.id))?.storageArchiveCallbackDeliveredAt).toEqual(at);

      const reset = await repo.update(created.id, {
        storageArchiveStatus: 'pending',
        storageArchiveCallbackDeliveredAt: null,
      });
      expect(reset?.storageArchiveCallbackDeliveredAt).toBeNull();
    }
  });

  it('T-CSS-REPO2: findByStatuses filters statuses, returns [] for empty input and sorts by updatedAt/_id', async () => {
    for (const { kind, repo } of both()) {
      await seedRaw(kind, repo, {
        status: 'online',
        updatedAt: new Date('2026-01-03T00:00:00Z'),
      });
      const b = await seedRaw(kind, repo, {
        status: 'connecting',
        updatedAt: new Date('2026-01-02T00:00:00Z'),
      });
      const a = await seedRaw(kind, repo, {
        status: 'creating',
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        updatedAt: new Date('2026-01-04T00:00:00Z'),
      });

      expect(await repo.findByStatuses([])).toEqual([]);
      const rows = await repo.findByStatuses(['connecting', 'creating']);
      expect(rows.map((row) => row.id)).toEqual([a.id, b.id]);
      expect(rows.every((row) => ['connecting', 'creating'].includes(row.status))).toBe(true);
    }
  });

  it('T-CSS-REPO3: findExistingJobReferences short-circuits when both sides are empty', async () => {
    for (const { repo } of both()) {
      expect(await repo.findExistingJobReferences([], [])).toEqual([]);
      expect(await repo.findExistingJobReferences([''], [''])).toEqual([]);
    }
  });

  it('T-CSS-REPO4: findExistingJobReferences matches by id, by name, or both (OR), deduplicating inputs', async () => {
    for (const { kind, repo } of both()) {
      const byId = await seedRaw(kind, repo, { status: 'online' });
      const byName = await seedRaw(kind, repo, { status: 'exited' });
      await seedRaw(kind, repo, { status: 'failed' });

      const onlyIds = await repo.findExistingJobReferences([byId.id, byId.id], []);
      expect(onlyIds.map((row) => row.id)).toEqual([byId.id]);

      const onlyNames = await repo.findExistingJobReferences([], [byName.name, byName.name]);
      expect(onlyNames.map((row) => row.id)).toEqual([byName.id]);

      const bothSides = await repo.findExistingJobReferences(
        [byId.id],
        [byName.name, byName.name],
      );
      expect(new Set(bothSides.map((row) => row.id))).toEqual(new Set([byId.id, byName.id]));

      expect(await repo.findExistingJobReferences([], ['missing-name'])).toEqual([]);
    }
  });

  it('T-CSS-REPO5: Mongo findExistingJobReferences filters invalid ObjectIds without CastError', async () => {
    const repo = new MongoContainerRepository();
    const valid = await seedRaw('mongo', repo, { status: 'online' });
    const named = await seedRaw('mongo', repo, { status: 'exited' });

    expect(await repo.findExistingJobReferences(['not-an-object-id'], [])).toEqual([]);
    const onlyValid = await repo.findExistingJobReferences(
      ['not-an-object-id', valid.id],
      [],
    );
    expect(onlyValid.map((row) => row.id)).toEqual([valid.id]);
    const withName = await repo.findExistingJobReferences(
      ['not-an-object-id'],
      [named.name],
    );
    expect(withName.map((row) => row.id)).toEqual([named.id]);
  });

  it('T-CSS-REPO6: findActiveByStorageId excludes exited/failed but includes destroying and active states', async () => {
    for (const { kind, repo } of both()) {
      const storageId = '1'.repeat(24);
      const otherStorage = '2'.repeat(24);
      const online = await seedRaw(kind, repo, { status: 'online', storageId });
      const destroying = await seedRaw(kind, repo, { status: 'destroying', storageId });
      await seedRaw(kind, repo, { status: 'exited', storageId });
      await seedRaw(kind, repo, { status: 'failed', storageId });
      await seedRaw(kind, repo, { status: 'online', storageId: otherStorage });

      const rows = await repo.findActiveByStorageId(storageId);
      expect(new Set(rows.map((row) => row.id))).toEqual(new Set([online.id, destroying.id]));
    }
  });

  it('T-CSS-REPO7: findInflightArchiveByStorageId only matches pending/running for that storage', async () => {
    for (const { kind, repo } of both()) {
      const storageId = '3'.repeat(24);
      const pending = await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveStatus: 'pending',
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveStatus: 'succeeded',
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId: '4'.repeat(24),
        storageArchiveStatus: 'running',
      });

      expect((await repo.findInflightArchiveByStorageId(storageId))?.id).toBe(pending.id);
      expect(await repo.findInflightArchiveByStorageId('5'.repeat(24))).toBeNull();
    }
  });

  it('T-CSS-REPO8: findInflightArchives filters non-empty storageId + pending/running, sorts and limits', async () => {
    for (const { kind, repo } of both()) {
      const storageId = '6'.repeat(24);
      const second = await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveStatus: 'running',
        updatedAt: new Date('2026-01-02T00:00:00Z'),
      });
      const first = await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveStatus: 'pending',
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveStatus: 'succeeded',
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId: '',
        storageArchiveStatus: 'pending',
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId: null,
        storageArchiveStatus: 'pending',
      });

      const all = await repo.findInflightArchives(50);
      expect(all.map((row) => row.id)).toEqual([first.id, second.id]);
      const limited = await repo.findInflightArchives(1);
      expect(limited.map((row) => row.id)).toEqual([first.id]);
    }
  });

  it('T-CSS-REPO9: findArchiveStartCandidates enforces the full aligned predicate, sort and limit', async () => {
    for (const { kind, repo } of both()) {
      const storageId = '7'.repeat(24);
      const validOld = await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storagePvcName: `zag-storage-${storageId}`,
        connectedAt: new Date('2026-01-01T00:00:00Z'),
        storageArchiveStatus: null,
        storageArchiveSkipped: null,
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      const validNew = await seedRaw(kind, repo, {
        status: 'failed',
        storageId,
        storagePvcName: `zag-storage-${storageId}`,
        connectedAt: new Date('2026-01-02T00:00:00Z'),
        storageArchiveStatus: null,
        storageArchiveSkipped: false,
        updatedAt: new Date('2026-01-02T00:00:00Z'),
      });
      await seedRaw(kind, repo, { status: 'online', storageId, storagePvcName: 'p', connectedAt: new Date() });
      await seedRaw(kind, repo, { status: 'exited', storageId: '', storagePvcName: 'p', connectedAt: new Date() });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storagePvcName: '',
        connectedAt: new Date(),
        storageArchiveStatus: null,
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storagePvcName: 'p',
        connectedAt: null,
        storageArchiveStatus: null,
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storagePvcName: 'p',
        connectedAt: new Date(),
        storageArchiveStatus: 'failed',
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storagePvcName: 'p',
        connectedAt: new Date(),
        storageArchiveStatus: null,
        storageArchiveSkipped: true,
      });

      const all = await repo.findArchiveStartCandidates(50);
      expect(all.map((row) => row.id)).toEqual([validOld.id, validNew.id]);
      const limited = await repo.findArchiveStartCandidates(1);
      expect(limited.map((row) => row.id)).toEqual([validOld.id]);
    }
  });

  it('T-CSS-REPO10: findUndeliveredArchiveCallbacks filters terminal undelivered rows, sort and limit', async () => {
    for (const { kind, repo } of both()) {
      const storageId = '8'.repeat(24);
      const first = await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveId: 'arch-1',
        storageArchiveStatus: 'succeeded',
        storageArchiveCallbackDeliveredAt: null,
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      const second = await seedRaw(kind, repo, {
        status: 'failed',
        storageId,
        storageArchiveId: 'arch-2',
        storageArchiveStatus: 'failed',
        // field omitted on raw Mongo doc -> treated as null
        storageArchiveCallbackDeliveredAt: undefined,
        updatedAt: new Date('2026-01-02T00:00:00Z'),
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveId: 'arch-3',
        storageArchiveStatus: 'succeeded',
        storageArchiveCallbackDeliveredAt: new Date(),
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveId: '',
        storageArchiveStatus: 'succeeded',
        storageArchiveCallbackDeliveredAt: null,
      });
      await seedRaw(kind, repo, {
        status: 'online',
        storageId,
        storageArchiveId: 'arch-4',
        storageArchiveStatus: 'succeeded',
        storageArchiveCallbackDeliveredAt: null,
      });
      await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveId: 'arch-5',
        storageArchiveStatus: 'running',
        storageArchiveCallbackDeliveredAt: null,
      });

      const all = await repo.findUndeliveredArchiveCallbacks(50);
      expect(all.map((row) => row.id)).toEqual([first.id, second.id]);
      const limited = await repo.findUndeliveredArchiveCallbacks(1);
      expect(limited.map((row) => row.id)).toEqual([first.id]);
    }
  });

  it('T-CSS-REPO11: markArchiveCallbackDelivered writes once with CAS conditions', async () => {
    for (const { kind, repo } of both()) {
      const storageId = '9'.repeat(24);
      const container = await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveId: 'arch-current',
        storageArchiveStatus: 'succeeded',
        storageArchiveCallbackDeliveredAt: null,
      });
      const at = new Date('2026-12-22T12:00:00Z');

      expect(await repo.markArchiveCallbackDelivered(container.id, null, at)).toBe(false);
      expect(await repo.markArchiveCallbackDelivered(container.id, '', at)).toBe(false);
      expect(await repo.markArchiveCallbackDelivered(container.id, '   ', at)).toBe(false);
      expect(await repo.markArchiveCallbackDelivered(container.id, 'arch-old', at)).toBe(false);
      expect(await repo.markArchiveCallbackDelivered(container.id, 'arch-current', at)).toBe(true);

      const stored = await repo.findById(container.id);
      expect(stored?.storageArchiveCallbackDeliveredAt).toEqual(at);

      const later = new Date('2026-12-22T13:00:00Z');
      expect(await repo.markArchiveCallbackDelivered(container.id, 'arch-current', later)).toBe(
        false,
      );
      expect((await repo.findById(container.id))?.storageArchiveCallbackDeliveredAt).toEqual(at);
    }
  });

  it('T-CSS-REPO12: markArchiveCallbackDelivered rejects non-terminal container or archive state', async () => {
    for (const { kind, repo } of both()) {
      const storageId = 'a'.repeat(24);
      const activeContainer = await seedRaw(kind, repo, {
        status: 'online',
        storageId,
        storageArchiveId: 'arch-a',
        storageArchiveStatus: 'succeeded',
        storageArchiveCallbackDeliveredAt: null,
      });
      const pendingArchive = await seedRaw(kind, repo, {
        status: 'exited',
        storageId,
        storageArchiveId: 'arch-b',
        storageArchiveStatus: 'pending',
        storageArchiveCallbackDeliveredAt: null,
      });
      const at = new Date();

      expect(await repo.markArchiveCallbackDelivered(activeContainer.id, 'arch-a', at)).toBe(false);
      expect(await repo.markArchiveCallbackDelivered(pendingArchive.id, 'arch-b', at)).toBe(false);
      expect((await repo.findById(activeContainer.id))?.storageArchiveCallbackDeliveredAt).toBeNull();
      expect((await repo.findById(pendingArchive.id))?.storageArchiveCallbackDeliveredAt).toBeNull();
    }
  });

  it('T-CSS-REPO13: markArchiveCallbackDelivered does not query DB for blank archiveId', async () => {
    const repo = new MongoContainerRepository();
    const findOneAndUpdateSpy = vi.spyOn(CloudContainer, 'findOneAndUpdate');
    const updateOneSpy = vi.spyOn(CloudContainer, 'updateOne');

    expect(await repo.markArchiveCallbackDelivered('not-an-object-id', 'arch-1', new Date())).toBe(
      false,
    );
    expect(await repo.markArchiveCallbackDelivered('not-an-object-id', '   ', new Date())).toBe(
      false,
    );
    expect(findOneAndUpdateSpy).not.toHaveBeenCalled();
    expect(updateOneSpy).not.toHaveBeenCalled();
    findOneAndUpdateSpy.mockRestore();
    updateOneSpy.mockRestore();
  });
});
