import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  HAS_MONGO,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  STORAGE_ENABLED,
  CLOUD_CONTROLLER_URL,
  gql,
  waitFor,
  getDb,
  oid,
  readIndexes,
  createFrontUser,
  personalGlobalWorkspaceId,
  seedCloudStorage,
  postCloudController,
  deleteCloudControllerContainer,
  uniqueSuffix,
  seedInspectionContainer,
  readContainer,
  readStorage,
  cleanupInspectionFixtures,
} from './cloud-controller-scan-and-callback-stability-support.js';

const ARCHIVE_INDEXES = {
  cloud_container_host_created: {
    key: { hostId: 1, createdAt: -1 },
  },
  cloud_container_status_updated: {
    key: { status: 1, updatedAt: 1 },
  },
  cloud_container_archive_inflight: {
    key: { storageArchiveStatus: 1, updatedAt: 1 },
    partialFilterExpression: {
      storageId: { $type: 'string' },
      storageArchiveStatus: { $in: ['pending', 'running'] },
    },
  },
  cloud_container_archive_start: {
    key: { status: 1, storageArchiveStatus: 1, connectedAt: 1 },
    partialFilterExpression: {
      storageId: { $type: 'string' },
      connectedAt: { $type: 'date' },
      storagePvcName: { $type: 'string' },
    },
  },
  cloud_container_archive_callback: {
    key: { status: 1, storageArchiveStatus: 1, storageArchiveCallbackDeliveredAt: 1 },
    partialFilterExpression: {
      storageId: { $type: 'string' },
      storageArchiveStatus: { $in: ['succeeded', 'failed'] },
    },
  },
} as const;

function keySignature(keys: Record<string, unknown>): string {
  return Object.keys(keys)
    .sort()
    .map((field) => `${field}:${String(keys[field])}`)
    .join(',');
}

async function jsonBody(res: Response): Promise<any> {
  return (await res.json()) as any;
}

describe('cloud-controller scan & callback stability API suite (API-SCS1~9)', () => {
  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-SCS1: cloudcontainers new field default, five indexes and migration 005 ledger (需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const createdContainerIds: string[] = [];
      const storageIds: string[] = [];
      try {
        const indexes = await readIndexes(db, 'cloudcontainers');
        for (const [name, expected] of Object.entries(ARCHIVE_INDEXES)) {
          const index = indexes.find((entry) => entry.name === name);
          expect(index, `missing index ${name}`).toBeDefined();
          expect(index!.key).toEqual(expected.key);
          if ('partialFilterExpression' in expected) {
            expect(index!.partialFilterExpression).toEqual(expected.partialFilterExpression);
          }
        }
        // 既有 name 唯一索引与单列索引保留
        expect(
          indexes.some(
            (index) =>
              keySignature(index.key) === keySignature({ name: 1 }) && index.unique === true,
          ),
        ).toBe(true);
        for (const field of ['status', 'tenantId', 'workspaceId', 'hostId', 'storageId']) {
          expect(
            indexes.some((index) => keySignature(index.key) === keySignature({ [field]: 1 })),
            `missing single-field index on ${field}`,
          ).toBe(true);
        }
        // 无重复同名索引
        const fixedNames = Object.keys(ARCHIVE_INDEXES);
        for (const name of fixedNames) {
          expect(indexes.filter((index) => index.name === name)).toHaveLength(1);
        }

        const ledger = await db
          .collection('cloud_controller_migrations')
          .findOne({ name: '005-cloudcontainers-inspection-indexes' });
        expect(ledger).toBeTruthy();
        expect(ledger?.executedAt).toBeInstanceOf(Date);
        expect((ledger?.executedAt as Date).getTime()).toBeGreaterThan(Date.now() - 24 * 3600_000);

        const createdRes = await postCloudController('/internal/containers', {
          method: 'POST',
          body: JSON.stringify({ purpose: 'idle' }),
        });
        expect(createdRes.status).toBe(201);
        const created = await jsonBody(createdRes);
        createdContainerIds.push(created.id);
        const doc = await readContainer(db, created.id);
        expect(doc).toBeTruthy();
        expect(doc?.storageArchiveCallbackDeliveredAt).toBeNull();
      } finally {
        for (const id of createdContainerIds) {
          await deleteCloudControllerContainer(id).catch(() => undefined);
        }
        await cleanupInspectionFixtures(db, {
          containerIds: createdContainerIds,
          storageIds,
        }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-SCS2: periodic inspection scope — stuck destroying, stale connecting, historical terminal untouched, creating grace (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const hostId = `scs2-host-${suffix}`;
      const now = Date.now();
      const old = new Date(now - 10 * 60_000);
      const containerIds: string[] = [];
      try {
        const cDestroy = await seedInspectionContainer(db, {
          hostId,
          status: 'destroying',
          updatedAt: new Date(now),
        });
        const cConn = await seedInspectionContainer(db, {
          hostId,
          status: 'connecting',
          updatedAt: old,
        });
        const cFailedHist = await seedInspectionContainer(db, {
          hostId,
          status: 'failed',
          exitReason: 'hist-fail',
          updatedAt: old,
        });
        const cExitedHist = await seedInspectionContainer(db, {
          hostId,
          status: 'exited',
          exitReason: 'hist-exit',
          updatedAt: old,
        });
        const cCreatingFresh = await seedInspectionContainer(db, {
          hostId,
          status: 'creating',
          updatedAt: new Date(now),
        });
        containerIds.push(cDestroy, cConn, cFailedHist, cExitedHist, cCreatingFresh);

        await waitFor(
          async () => {
            const destroyDoc = await readContainer(db, cDestroy);
            const connDoc = await readContainer(db, cConn);
            return destroyDoc?.status === 'exited' && connDoc?.status === 'failed';
          },
          { label: 'API-SCS2 inspection transitions', timeoutMs: 60_000, intervalMs: 500 },
        );

        const destroyDoc = (await readContainer(db, cDestroy))!;
        expect(destroyDoc.status).toBe('exited');
        expect(destroyDoc.exitedAt).toBeInstanceOf(Date);
        expect(destroyDoc.exitReason).toBe('强制销毁（Job 已不存在）');
        expect(destroyDoc.tokenHash ?? null).toBeNull();

        const connDoc = (await readContainer(db, cConn))!;
        expect(connDoc.status).toBe('failed');
        expect(connDoc.exitReason).toBe('回连超时');

        for (const [id, expected] of [
          [cFailedHist, { status: 'failed', exitReason: 'hist-fail' }],
          [cExitedHist, { status: 'exited', exitReason: 'hist-exit' }],
        ] as const) {
          const doc = (await readContainer(db, id))!;
          expect(doc.status).toBe(expected.status);
          expect(doc.exitReason).toBe(expected.exitReason);
          expect((doc.updatedAt as Date).getTime()).toBe(old.getTime());
        }

        const creatingDoc = (await readContainer(db, cCreatingFresh))!;
        expect(creatingDoc.status).toBe('creating');
        expect(creatingDoc.exitReason ?? null).toBeNull();

        const docs = await db.collection('cloudcontainers').find({ hostId }).toArray();
        expect(docs).toHaveLength(5);
      } finally {
        await cleanupInspectionFixtures(db, { containerIds }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-SCS3: archive start candidates filter unconnected/skipped rows without starvation and persist failure callback delivery (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const now = Date.now();
      const old = new Date(now - 20 * 60_000);
      const interferenceStorageId = new mongoose.Types.ObjectId().toString();
      const containerIds: string[] = [];
      try {
        for (let i = 0; i < 55; i += 1) {
          const id = await seedInspectionContainer(db, {
            name: `scs3-unconn-${suffix}-${i}`,
            status: 'failed',
            storageId: interferenceStorageId,
            storagePvcName: `zag-storage-${interferenceStorageId}`,
            connectedAt: null,
            storageArchiveStatus: null,
            storageArchiveId: null,
            storageArchiveCallbackDeliveredAt: null,
            updatedAt: old,
          });
          containerIds.push(id);
        }
        const skippedId = await seedInspectionContainer(db, {
          name: `scs3-skipped-${suffix}`,
          status: 'exited',
          storageId: interferenceStorageId,
          storagePvcName: `zag-storage-${interferenceStorageId}`,
          connectedAt: new Date(now - 60_000),
          storageArchiveStatus: null,
          storageArchiveSkipped: true,
          storageArchiveCallbackDeliveredAt: null,
          updatedAt: old,
        });
        containerIds.push(skippedId);

        const candidateStorageId = new mongoose.Types.ObjectId().toString();
        const candidateId = await seedInspectionContainer(db, {
          name: `scs3-ok-${suffix}`,
          status: 'exited',
          storageId: candidateStorageId,
          storagePvcName: `zag-storage-${candidateStorageId}`,
          connectedAt: new Date(now - 60_000),
          storageWorkspaceId: null,
          storageArchiveStatus: null,
          storageArchiveSkipped: null,
          storageArchiveCallbackDeliveredAt: null,
          updatedAt: new Date(now),
        });
        containerIds.push(candidateId);
        const startedAt = Date.now();

        await waitFor(
          async () => {
            const doc = await readContainer(db, candidateId);
            return (
              doc?.storageArchiveStatus === 'failed' &&
              doc?.storageArchiveCallbackDeliveredAt instanceof Date
            );
          },
          { label: 'API-SCS3 candidate failure callback delivered', timeoutMs: 60_000, intervalMs: 500 },
        );

        const candidate = (await readContainer(db, candidateId))!;
        expect(candidate.storageArchiveStatus).toBe('failed');
        expect(candidate.storageArchiveFailure).toBe('归档参数缺失');
        expect(candidate.storageArchiveId).toBeTruthy();
        expect(candidate.storageArchiveFinishedAt).toBeInstanceOf(Date);
        expect(candidate.storageArchiveCallbackDeliveredAt).toBeInstanceOf(Date);
        expect((candidate.storageArchiveCallbackDeliveredAt as Date).getTime()).toBeGreaterThanOrEqual(
          startedAt,
        );

        const interferenceDocs = await db
          .collection('cloudcontainers')
          .find({ _id: { $in: containerIds.slice(0, 55).map((id) => oid(id)) } })
          .toArray();
        expect(interferenceDocs).toHaveLength(55);
        for (const doc of interferenceDocs) {
          expect(doc.storageArchiveStatus ?? null).toBeNull();
          expect(doc.storageArchiveId ?? null).toBeNull();
          expect(doc.storageArchiveCallbackDeliveredAt ?? null).toBeNull();
        }
        const skipped = (await readContainer(db, skippedId))!;
        expect(skipped.storageArchiveStatus ?? null).toBeNull();
        expect(skipped.storageArchiveSkipped).toBe(true);
        expect(skipped.storageArchiveCallbackDeliveredAt ?? null).toBeNull();
      } finally {
        await cleanupInspectionFixtures(db, { containerIds }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN || !STORAGE_ENABLED)(
    'API-SCS4: undelivered succeeded archive callback is reposted, delivered marker persists, delivered history is not reposted (需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN + CLOUD_STORAGE_ENABLED!==false)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const user = await createFrontUser();
      const workspaceId = (await personalGlobalWorkspaceId(db, user.userId)).toString();
      const containerIds: string[] = [];
      const storageIds: string[] = [];
      try {
        const storageA = await seedCloudStorage(db, {
          userId: user.userId,
          tenantId: user.tenantId,
          name: `scs4-a-${suffix}`,
          status: 'ATTACHED',
          currentArchive: null,
          billingRate: 'FULL',
          attachedCloudHostId: new mongoose.Types.ObjectId().toString(),
        });
        const storageB = await seedCloudStorage(db, {
          userId: user.userId,
          tenantId: user.tenantId,
          name: `scs4-b-${suffix}`,
          status: 'ATTACHED',
          currentArchive: null,
          billingRate: 'FULL',
          attachedCloudHostId: new mongoose.Types.ObjectId().toString(),
        });
        storageIds.push(storageA, storageB);
        const now = Date.now();
        const archiveA = `arch-ok-${suffix}`;
        const archiveB = `arch-old-${suffix}`;
        const containerA = await seedInspectionContainer(db, {
          name: `scs4-ca-${suffix}`,
          status: 'exited',
          storageId: storageA,
          storagePvcName: `zag-storage-${storageA}`,
          storageWorkspaceId: workspaceId,
          storageSizeGi: 10,
          connectedAt: new Date(now - 3600_000),
          storageArchiveStatus: 'succeeded',
          storageArchiveId: archiveA,
          storageArchiveFileName: `${suffix}.tar.gz2`,
          storageArchiveUsageBytes: 123,
          storageArchiveStartedAt: new Date(now - 600_000),
          storageArchiveFinishedAt: new Date(now - 300_000),
          storageArchiveFailure: null,
          storageArchiveCallbackDeliveredAt: null,
          updatedAt: new Date(now),
        });
        const deliveredBAt = new Date(now - 10 * 600_000);
        const containerB = await seedInspectionContainer(db, {
          name: `scs4-cb-${suffix}`,
          status: 'exited',
          storageId: storageB,
          storagePvcName: `zag-storage-${storageB}`,
          storageWorkspaceId: workspaceId,
          storageSizeGi: 10,
          connectedAt: new Date(now - 3600_000),
          storageArchiveStatus: 'succeeded',
          storageArchiveId: archiveB,
          storageArchiveFileName: `old-${suffix}.tar.gz2`,
          storageArchiveUsageBytes: 321,
          storageArchiveStartedAt: new Date(now - 600_000),
          storageArchiveFinishedAt: new Date(now - 300_000),
          storageArchiveFailure: null,
          storageArchiveCallbackDeliveredAt: deliveredBAt,
          updatedAt: new Date(now - 5 * 600_000),
        });
        containerIds.push(containerA, containerB);
        const startedAt = Date.now();

        await waitFor(
          async () => {
            const ca = await readContainer(db, containerA);
            const sa = await readStorage(db, storageA);
            return (
              ca?.storageArchiveCallbackDeliveredAt instanceof Date &&
              sa?.status === 'ARCHIVED' &&
              sa?.billingRate === 'HALF' &&
              sa?.currentArchive?.status === 'SUCCEEDED' &&
              sa?.currentArchive?.archiveId === archiveA
            );
          },
          { label: 'API-SCS4 delivered callback advances storage', timeoutMs: 90_000, intervalMs: 500 },
        );

        const containerAAfter = (await readContainer(db, containerA))!;
        expect(containerAAfter.storageArchiveCallbackDeliveredAt).toBeInstanceOf(Date);
        expect((containerAAfter.storageArchiveCallbackDeliveredAt as Date).getTime()).toBeGreaterThanOrEqual(
          startedAt,
        );
        expect(containerAAfter.storageArchiveStatus).toBe('succeeded');
        expect(containerAAfter.storageArchiveId).toBe(archiveA);

        const storageADoc = (await readStorage(db, storageA))!;
        expect(storageADoc.status).toBe('ARCHIVED');
        expect(storageADoc.billingRate).toBe('HALF');
        expect(storageADoc.currentArchive).toMatchObject({
          status: 'SUCCEEDED',
          archiveId: archiveA,
          usageBytes: 123,
          containerId: containerA,
        });
        const deliveredAtA = (containerAAfter.storageArchiveCallbackDeliveredAt as Date).getTime();
        const storageASnapshot = JSON.stringify({
          status: storageADoc.status,
          billingRate: storageADoc.billingRate,
          currentArchive: storageADoc.currentArchive,
        });

        // 信号容器证明又执行了一轮巡检
        const signalId = await seedInspectionContainer(db, {
          name: `scs4-signal-${suffix}`,
          status: 'destroying',
          updatedAt: new Date(),
        });
        containerIds.push(signalId);
        await waitFor(
          async () => {
            const sig = await readContainer(db, signalId);
            return sig?.status === 'exited';
          },
          { label: 'API-SCS4 signal container swept', timeoutMs: 60_000, intervalMs: 500 },
        );

        const containerAAfterTick = (await readContainer(db, containerA))!;
        expect((containerAAfterTick.storageArchiveCallbackDeliveredAt as Date).getTime()).toBe(
          deliveredAtA,
        );
        const storageAAfterTick = (await readStorage(db, storageA))!;
        expect(
          JSON.stringify({
            status: storageAAfterTick.status,
            billingRate: storageAAfterTick.billingRate,
            currentArchive: storageAAfterTick.currentArchive,
          }),
        ).toBe(storageASnapshot);

        const containerBAfter = (await readContainer(db, containerB))!;
        expect((containerBAfter.storageArchiveCallbackDeliveredAt as Date).getTime()).toBe(
          deliveredBAt.getTime(),
        );
        expect(containerBAfter.storageArchiveStatus).toBe('succeeded');
        const storageBDoc = (await readStorage(db, storageB))!;
        expect(storageBDoc.status).toBe('ATTACHED');
        expect(storageBDoc.currentArchive ?? null).toBeNull();
      } finally {
        await cleanupInspectionFixtures(db, { containerIds, storageIds }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-SCS5: new archive attempt resets delivered marker and delivers the new result (需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const storageId = new mongoose.Types.ObjectId().toString();
      const oldAt = new Date(Date.now() - 24 * 3600_000);
      const containerIds: string[] = [];
      try {
        const containerId = await seedInspectionContainer(db, {
          name: `scs5-c-${suffix}`,
          status: 'exited',
          storageId,
          storagePvcName: `zag-storage-${storageId}`,
          connectedAt: new Date(Date.now() - 3600_000),
          storageWorkspaceId: null,
          storageArchiveStatus: 'succeeded',
          storageArchiveId: `arch-old-${suffix}`,
          storageArchiveFileName: `old-${suffix}.tar.gz2`,
          storageArchiveStartedAt: new Date(Date.now() - 600_000),
          storageArchiveFinishedAt: new Date(Date.now() - 300_000),
          storageArchiveFailure: null,
          storageArchiveCallbackDeliveredAt: oldAt,
          updatedAt: new Date(),
        });
        containerIds.push(containerId);
        const startedAt = Date.now();
        const newArchiveId = `arch-new-${suffix}`;
        const newFileName = `new-${suffix}.tar.gz2`;

        const res = await postCloudController(`/internal/containers/${containerId}/archive`, {
          method: 'POST',
          body: JSON.stringify({ archiveId: newArchiveId, fileName: newFileName }),
        });
        expect(res.status).toBe(200);
        expect(await jsonBody(res)).toEqual({ accepted: true, archiveId: newArchiveId });

        await waitFor(
          async () => {
            const doc = await readContainer(db, containerId);
            return (
              doc?.storageArchiveStatus === 'failed' &&
              doc?.storageArchiveId === newArchiveId &&
              doc?.storageArchiveCallbackDeliveredAt instanceof Date &&
              (doc.storageArchiveCallbackDeliveredAt as Date).getTime() > startedAt
            );
          },
          { label: 'API-SCS5 new attempt delivered marker', timeoutMs: 60_000, intervalMs: 500 },
        );

        const doc = (await readContainer(db, containerId))!;
        expect(doc.storageArchiveStatus).toBe('failed');
        expect(doc.storageArchiveFailure).toBe('归档参数缺失');
        expect(doc.storageArchiveId).toBe(newArchiveId);
        expect(doc.storageArchiveFileName).toBe(newFileName);
        expect((doc.storageArchiveCallbackDeliveredAt as Date).getTime()).toBeGreaterThan(startedAt);
        expect((doc.storageArchiveCallbackDeliveredAt as Date).getTime()).not.toBe(oldAt.getTime());
      } finally {
        await cleanupInspectionFixtures(db, { containerIds }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-SCS6: ContainerService.list writes back state, keeps creating grace and exposes no new fields (需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const hostId = `scs6-host-${suffix}`;
      const now = new Date();
      const containerIds: string[] = [];
      try {
        const creating = await seedInspectionContainer(db, {
          name: `scs6-creating-${suffix}`,
          purpose: 'harness',
          hostId,
          status: 'creating',
          updatedAt: now,
        });
        const connecting = await seedInspectionContainer(db, {
          name: `scs6-connecting-${suffix}`,
          purpose: 'harness',
          hostId,
          status: 'connecting',
          updatedAt: now,
        });
        const online = await seedInspectionContainer(db, {
          name: `scs6-online-${suffix}`,
          purpose: 'harness',
          hostId,
          status: 'online',
          updatedAt: now,
        });
        const exited = await seedInspectionContainer(db, {
          name: `scs6-exited-${suffix}`,
          purpose: 'harness',
          hostId,
          status: 'exited',
          exitReason: 'done',
          updatedAt: now,
        });
        containerIds.push(creating, connecting, online, exited);

        const res = await postCloudController(
          `/internal/containers?hostId=${encodeURIComponent(hostId)}`,
          { method: 'GET' },
        );
        expect(res.status).toBe(200);
        const body = (await jsonBody(res)) as any[];
        expect(Array.isArray(body)).toBe(true);
        expect(body).toHaveLength(4);
        const byId = new Map(body.map((item) => [item.id, item]));

        expect(byId.get(creating)).toMatchObject({ status: 'creating', exitReason: null });
        expect(byId.get(connecting)).toMatchObject({
          status: 'failed',
          exitReason: 'Job 已回收',
        });
        expect(byId.get(online)).toMatchObject({ status: 'failed', exitReason: 'Job 已回收' });
        expect(byId.get(exited)).toMatchObject({ status: 'exited', exitReason: 'done' });

        for (const item of body) {
          expect(item).toHaveProperty('id');
          expect(item).toHaveProperty('name');
          expect(item).toHaveProperty('namespace');
          expect(item).toHaveProperty('status');
          expect(item).toHaveProperty('purpose');
          expect(item).toHaveProperty('image');
          expect(item).toHaveProperty('storageId');
          expect(item).toHaveProperty('storageArchiveStatus');
          expect(item).toHaveProperty('storageArchiveId');
          expect(Object.keys(item)).not.toContain('storageArchiveCallbackDeliveredAt');
        }

        expect((await readContainer(db, connecting))?.status).toBe('failed');
        expect((await readContainer(db, online))?.status).toBe('failed');
        expect((await readContainer(db, creating))?.status).toBe('creating');
        expect((await readContainer(db, exited))?.status).toBe('exited');
      } finally {
        await cleanupInspectionFixtures(db, { containerIds }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-SCS7: delete is idempotent and destroying a storage-mounted container triggers auto archive (需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const containerIds: string[] = [];
      try {
        const create1 = await postCloudController('/internal/containers', {
          method: 'POST',
          body: JSON.stringify({ purpose: 'idle' }),
        });
        expect(create1.status).toBe(201);
        const id1 = (await jsonBody(create1)).id as string;
        containerIds.push(id1);

        const del1 = await deleteCloudControllerContainer(id1);
        expect(del1.status).toBe(200);
        expect(await jsonBody(del1)).toMatchObject({ success: true, deletedJob: true });
        expect((await readContainer(db, id1))?.status).toBe('exited');

        const del1Again = await deleteCloudControllerContainer(id1);
        expect(del1Again.status).toBe(200);
        expect(await jsonBody(del1Again)).toMatchObject({ success: true, deletedJob: false });
        expect((await readContainer(db, id1))?.status).toBe('exited');

        const create2 = await postCloudController('/internal/containers', {
          method: 'POST',
          body: JSON.stringify({ purpose: 'idle' }),
        });
        expect(create2.status).toBe(201);
        const id2 = (await jsonBody(create2)).id as string;
        containerIds.push(id2);
        const storageId = new mongoose.Types.ObjectId().toString();
        await db.collection('cloudcontainers').updateOne(
          { _id: oid(id2) },
          {
            $set: {
              purpose: 'harness',
              hostId: `scs7-host-${suffix}`,
              status: 'online',
              connectedAt: new Date(),
              storageId,
              storagePvcName: `zag-storage-${storageId}`,
              storageWorkspaceId: null,
              storageArchiveStatus: null,
              storageArchiveCallbackDeliveredAt: null,
            },
          },
        );
        const startedAt = Date.now();
        const del2 = await deleteCloudControllerContainer(id2);
        expect(del2.status).toBe(200);
        expect(await jsonBody(del2)).toMatchObject({ success: true, deletedJob: true });

        await waitFor(
          async () => {
            const doc = await readContainer(db, id2);
            return (
              doc?.status === 'exited' &&
              doc?.storageArchiveStatus !== null &&
              doc?.storageArchiveStatus !== undefined
            );
          },
          { label: 'API-SCS7 auto archive started', timeoutMs: 60_000, intervalMs: 500 },
        );
        const destroyed = (await readContainer(db, id2))!;
        expect(destroyed.status).toBe('exited');
        expect(destroyed.storageArchiveSkipped).not.toBe(true);
        expect(destroyed.storageArchiveStatus).not.toBeNull();

        await waitFor(
          async () => {
            const doc = await readContainer(db, id2);
            return (
              doc?.storageArchiveStatus === 'failed' &&
              doc?.storageArchiveFailure === '归档参数缺失' &&
              doc?.storageArchiveCallbackDeliveredAt instanceof Date
            );
          },
          { label: 'API-SCS7 auto archive failed path delivered', timeoutMs: 60_000, intervalMs: 500 },
        );
        const finalDoc = (await readContainer(db, id2))!;
        expect(finalDoc.storageArchiveStatus).toBe('failed');
        expect(finalDoc.storageArchiveFailure).toBe('归档参数缺失');
        expect(finalDoc.storageArchiveCallbackDeliveredAt).toBeInstanceOf(Date);
        expect((finalDoc.storageArchiveCallbackDeliveredAt as Date).getTime()).toBeGreaterThanOrEqual(
          startedAt,
        );
      } finally {
        for (const id of containerIds) {
          await deleteCloudControllerContainer(id).catch(() => undefined);
        }
        await cleanupInspectionFixtures(db, { containerIds }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-SCS8: internal REST auth/error codes/response fields unchanged (需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const containerIds: string[] = [];
      try {
        const noToken = await fetch(`${CLOUD_CONTROLLER_URL}/internal/containers`);
        expect(noToken.status).toBe(401);
        expect((await jsonBody(noToken)).error).toBe('UNAUTHORIZED');

        const wrongToken = await fetch(`${CLOUD_CONTROLLER_URL}/internal/containers`, {
          headers: { Authorization: 'Bearer wrong-token' },
        });
        expect(wrongToken.status).toBe(401);
        expect((await jsonBody(wrongToken)).error).toBe('UNAUTHORIZED');

        const unsupported = await postCloudController('/internal/containers', {
          method: 'POST',
          body: JSON.stringify({ purpose: 'workflow' }),
        });
        expect(unsupported.status).toBe(400);
        const unsupportedBody = await jsonBody(unsupported);
        expect(unsupportedBody.message).toBe('该任务类型暂未开放');

        const deleteMissing = await deleteCloudControllerContainer('nope');
        expect(deleteMissing.status).toBe(404);
        expect((await jsonBody(deleteMissing)).error).toBe('NOT_FOUND');

        const validOid = new mongoose.Types.ObjectId().toString();
        for (const body of [
          { archiveId: 'bad id', fileName: 'x' },
          { archiveId: 'ok', fileName: '../evil' },
        ]) {
          const invalidArchive = await postCloudController(
            `/internal/containers/${validOid}/archive`,
            { method: 'POST', body: JSON.stringify(body) },
          );
          expect(invalidArchive.status).toBe(400);
          expect((await jsonBody(invalidArchive)).error).toBe('INVALID_BODY');
        }

        const invalidDestroyBody = await postCloudController(`/internal/containers/${validOid}`, {
          method: 'DELETE',
          body: JSON.stringify({ storageArchive: 'no' }),
        });
        expect(invalidDestroyBody.status).toBe(400);
        expect((await jsonBody(invalidDestroyBody)).error).toBe('INVALID_BODY');

        const missingArchive = await postCloudController(
          `/internal/containers/${validOid}/archive`,
          { method: 'GET' },
        );
        expect(missingArchive.status).toBe(404);
        expect((await jsonBody(missingArchive)).error).toBe('NOT_FOUND');
        expect(await readContainer(db, validOid)).toBeNull();

        const createdRes = await postCloudController('/internal/containers', {
          method: 'POST',
          body: JSON.stringify({ purpose: 'idle' }),
        });
        expect(createdRes.status).toBe(201);
        const created = await jsonBody(createdRes);
        const createdId = created.id as string;
        containerIds.push(createdId);

        const listRes = await postCloudController('/internal/containers', { method: 'GET' });
        expect(listRes.status).toBe(200);
        const list = (await jsonBody(listRes)) as any[];
        const item = list.find((entry) => entry.id === createdId);
        expect(item).toBeTruthy();
        expect(Object.keys(item)).not.toContain('storageArchiveCallbackDeliveredAt');
        for (const key of [
          'id',
          'name',
          'namespace',
          'status',
          'purpose',
          'image',
          'storageId',
          'storageArchiveStatus',
          'storageArchiveId',
          'storageArchiveSkipped',
        ]) {
          expect(item).toHaveProperty(key);
        }

        const archiveRes = await postCloudController(`/internal/containers/${createdId}/archive`, {
          method: 'GET',
        });
        expect(archiveRes.status).toBe(200);
        const archive = await jsonBody(archiveRes);
        expect(Object.keys(archive).sort()).toEqual(
          [
            'archiveId',
            'failureReason',
            'fileName',
            'finishedAt',
            'startedAt',
            'status',
            'usageBytes',
          ].sort(),
        );
        expect(archive).not.toHaveProperty('deliveredAt');
        expect(archive).not.toHaveProperty('storageArchiveCallbackDeliveredAt');
      } finally {
        for (const id of containerIds) {
          await deleteCloudControllerContainer(id).catch(() => undefined);
        }
        await cleanupInspectionFixtures(db, { containerIds }).catch(() => undefined);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN)(
    'API-SCS8 GraphQL regression: existing cloud host/storage queries keep working (需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN)',
    async () => {
      const user = await createFrontUser();
      const data = await gql<{
        myCloudHosts: Array<{ id: string; name: string; status: string }>;
        cloudStorages: Array<{ id: string; name: string; status: string }>;
      }>(
        `query { myCloudHosts { id name status } cloudStorages { id name status } }`,
        undefined,
        user.token,
      );
      expect(Array.isArray(data.myCloudHosts)).toBe(true);
      expect(Array.isArray(data.cloudStorages)).toBe(true);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN || !STORAGE_ENABLED)(
    'API-SCS9: undelivered failed archive callback is reposted and delivered failure history is not reposted (需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN + CLOUD_STORAGE_ENABLED!==false)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const user = await createFrontUser();
      const workspaceId = (await personalGlobalWorkspaceId(db, user.userId)).toString();
      const containerIds: string[] = [];
      const storageIds: string[] = [];
      try {
        const storageC = await seedCloudStorage(db, {
          userId: user.userId,
          tenantId: user.tenantId,
          name: `scs9-c-${suffix}`,
          status: 'ATTACHED',
          currentArchive: null,
          billingRate: 'FULL',
          attachedCloudHostId: new mongoose.Types.ObjectId().toString(),
        });
        const storageD = await seedCloudStorage(db, {
          userId: user.userId,
          tenantId: user.tenantId,
          name: `scs9-d-${suffix}`,
          status: 'ATTACHED',
          currentArchive: null,
          billingRate: 'FULL',
          attachedCloudHostId: new mongoose.Types.ObjectId().toString(),
        });
        storageIds.push(storageC, storageD);
        const now = Date.now();
        const archiveF1 = `arch-fail-${suffix}`;
        const archiveF2 = `arch-fail-old-${suffix}`;
        const containerF1 = await seedInspectionContainer(db, {
          name: `scs9-f1-${suffix}`,
          status: 'exited',
          storageId: storageC,
          storagePvcName: `zag-storage-${storageC}`,
          storageWorkspaceId: workspaceId,
          storageSizeGi: 10,
          connectedAt: new Date(now - 3600_000),
          storageArchiveStatus: 'failed',
          storageArchiveId: archiveF1,
          storageArchiveFileName: `${suffix}.tar.gz2`,
          storageArchiveFailure: 'inflate failed',
          storageArchiveStartedAt: new Date(now - 600_000),
          storageArchiveFinishedAt: new Date(now - 300_000),
          storageArchiveCallbackDeliveredAt: null,
          updatedAt: new Date(now),
        });
        const past = new Date(now - 10 * 600_000);
        const containerF2 = await seedInspectionContainer(db, {
          name: `scs9-f2-${suffix}`,
          status: 'exited',
          storageId: storageD,
          storagePvcName: `zag-storage-${storageD}`,
          storageWorkspaceId: workspaceId,
          storageSizeGi: 10,
          connectedAt: new Date(now - 3600_000),
          storageArchiveStatus: 'failed',
          storageArchiveId: archiveF2,
          storageArchiveFileName: `old-${suffix}.tar.gz2`,
          storageArchiveFailure: 'older failure',
          storageArchiveStartedAt: new Date(now - 600_000),
          storageArchiveFinishedAt: new Date(now - 300_000),
          storageArchiveCallbackDeliveredAt: past,
          updatedAt: new Date(now - 5 * 600_000),
        });
        containerIds.push(containerF1, containerF2);
        const startedAt = Date.now();

        await waitFor(
          async () => {
            const f1 = await readContainer(db, containerF1);
            const sc = await readStorage(db, storageC);
            return (
              f1?.storageArchiveCallbackDeliveredAt instanceof Date &&
              sc?.status === 'ARCHIVING' &&
              sc?.currentArchive?.status === 'FAILED' &&
              sc?.currentArchive?.archiveId === archiveF1 &&
              sc?.currentArchive?.failureReason === 'inflate failed'
            );
          },
          { label: 'API-SCS9 failure callback advances storage', timeoutMs: 90_000, intervalMs: 500 },
        );

        const f1After = (await readContainer(db, containerF1))!;
        expect(f1After.storageArchiveCallbackDeliveredAt).toBeInstanceOf(Date);
        expect((f1After.storageArchiveCallbackDeliveredAt as Date).getTime()).toBeGreaterThanOrEqual(
          startedAt,
        );
        expect(f1After.storageArchiveId).toBe(archiveF1);
        const storageCAfter = (await readStorage(db, storageC))!;
        expect(storageCAfter.status).toBe('ARCHIVING');
        expect(storageCAfter.currentArchive).toMatchObject({
          status: 'FAILED',
          archiveId: archiveF1,
          failureReason: 'inflate failed',
        });
        const storageCSnapshot = JSON.stringify({
          status: storageCAfter.status,
          currentArchive: storageCAfter.currentArchive,
        });

        const signalId = await seedInspectionContainer(db, {
          name: `scs9-signal-${suffix}`,
          status: 'destroying',
          updatedAt: new Date(),
        });
        containerIds.push(signalId);
        await waitFor(
          async () => {
            const sig = await readContainer(db, signalId);
            return sig?.status === 'exited';
          },
          { label: 'API-SCS9 signal container swept', timeoutMs: 60_000, intervalMs: 500 },
        );

        const f2After = (await readContainer(db, containerF2))!;
        expect((f2After.storageArchiveCallbackDeliveredAt as Date).getTime()).toBe(past.getTime());
        expect(f2After.storageArchiveStatus).toBe('failed');
        const storageDAfter = (await readStorage(db, storageD))!;
        expect(storageDAfter.status).toBe('ATTACHED');
        expect(storageDAfter.currentArchive ?? null).toBeNull();

        const storageCAfterTick = (await readStorage(db, storageC))!;
        expect(
          JSON.stringify({
            status: storageCAfterTick.status,
            currentArchive: storageCAfterTick.currentArchive,
          }),
        ).toBe(storageCSnapshot);
      } finally {
        await cleanupInspectionFixtures(db, { containerIds, storageIds }).catch(() => undefined);
      }
    },
    120_000,
  );
});
