import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  createFrontUser,
  seedControllerWithLegacyWorkspace,
  seedCloudHost,
  seedCloudContainer,
  seedCloudStorage,
  seedCloudCallbackOutbox,
  readCloudCallbackOutbox,
  deleteCloudCallbackOutbox,
  waitForOutboxDelivered,
  waitForOutboxFailed,
  cleanupHostFixtures,
  cleanupRedisKeys,
  redisSetPx,
  redisPttl,
  redisExists,
  redisGet,
  postAgentInternal,
  postAgentInternalRaw,
  postAdminInternalRaw,
  deleteCloudControllerContainer,
  createHarnessContainerForHost,
  readBillingBalance,
  chargeHost,
  buildEventId,
  getDb,
  closeMongo,
  closeRedis,
  oid,
  gql,
  waitFor,
  sleep,
  readIndexes,
  createMockModelServer,
  createProvider,
  deleteProvider,
  createCustomModel,
  deleteCustomModel,
  toggleModel,
  readContainerSecret,
  ensureHarnessWorkload,
  personalGlobalWorkspaceId,
  uniqueSuffix,
  HAS_MONGO,
  HAS_REDIS,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  HAS_ADMIN,
  INTERNAL_API_TOKEN,
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  STORAGE_ENABLED,
  AGENT_API_BASE,
  ADMIN_GRAPHQL_URL,
  type FrontUser,
} from './cloud-container-lifecycle-reliability-support.js';

const RECONCILE_TIMEOUT_MS = 180_000;

/**
 * 等待 cloud-controller 15s 状态巡检的一个轮次（用无宿主的 destroying 夹具作 canary，
 * 被巡检迁到 exited；无计费/非 harness 不产生回调）。API-CCRL8 在此之后立即植入对账夹具，
 * 避免下一轮巡检在 agent-api 对账前先处理 pending 归档/销毁记录。
 */
async function waitForCloudControllerSweep(db: mongoose.mongo.Db): Promise<void> {
  const canaryId = new mongoose.Types.ObjectId();
  await db.collection('cloudcontainers').insertOne({
    _id: canaryId,
    name: `ccrl-sync-canary-${uniqueSuffix()}`,
    namespace: 'zag-cloud',
    image: 'worker:test',
    purpose: 'idle',
    status: 'destroying',
    billingAccountId: null,
    billingStartedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  try {
    await waitFor(
      async () => {
        const doc = await db.collection('cloudcontainers').findOne({ _id: canaryId });
        return doc?.status === 'exited' ? true : null;
      },
      { label: 'cloud-controller status sync sweep', timeoutMs: 30_000, intervalMs: 100 },
    );
  } finally {
    await db.collection('cloudcontainers').deleteOne({ _id: canaryId });
  }
}

async function seedHostFixture(
  db: mongoose.mongo.Db,
  user: FrontUser,
  options: {
    status?: string;
    containerId?: string | null;
    createDefaultSession?: boolean;
    updatedAt?: Date;
    storageId?: string;
    resourceWorkspaceId?: string;
    withWorkspace?: boolean;
  } = {},
) {
  const workspace = await seedControllerWithLegacyWorkspace(db, user);
  const hostId = new mongoose.Types.ObjectId().toString();
  const containerId =
    options.containerId === undefined ? new mongoose.Types.ObjectId().toString() : options.containerId;
  await seedCloudHost(db, user, {
    _id: hostId,
    status: options.status ?? 'STARTING',
    controllerId: workspace.controllerId,
    keyId: workspace.keyId,
    workspaceId: workspace.workspaceId,
    workingDirectoryId: workspace.workspaceId,
    createDefaultSession: options.createDefaultSession ?? true,
    containerId,
    ...(options.updatedAt ? { updatedAt: options.updatedAt } : {}),
    ...(options.storageId ? { storageId: options.storageId } : {}),
    ...(options.resourceWorkspaceId
      ? { resourceWorkspaceId: options.resourceWorkspaceId }
      : {}),
  });
  return { hostId, containerId, ...workspace };
}

function cleanupArgs(
  fixtures: Array<{
    hostId?: string;
    controllerId?: string;
    workspaceId?: string;
    storageIds?: string[];
    containerIds?: string[];
  }>,
  outboxEventIds: string[] = [],
  extra?: { storageIds?: string[]; containerIds?: string[] },
) {
  return {
    hostIds: fixtures.map((item) => item.hostId).filter(Boolean) as string[],
    controllerIds: fixtures.map((item) => item.controllerId).filter(Boolean) as string[],
    controllerWorkspaceIds: fixtures.map((item) => item.workspaceId).filter(Boolean) as string[],
    storageIds: [
      ...fixtures.flatMap((item) => item.storageIds ?? []),
      ...(extra?.storageIds ?? []),
    ],
    containerIds: [
      ...fixtures.flatMap((item) => item.containerIds ?? []),
      ...(extra?.containerIds ?? []),
    ],
    outboxEventIds,
  };
}

async function readSecretModelProviders(db: mongoose.mongo.Db, containerId: string): Promise<any> {
  const doc = await readContainerSecret(db, containerId);
  if (!doc?.modelProviders) return null;
  try {
    return JSON.parse(String(doc.modelProviders));
  } catch {
    return null;
  }
}

function modelProvisionHasModel(provision: any, modelName: string): boolean {
  if (!provision || !Array.isArray(provision.providers)) return false;
  return provision.providers.some((provider: any) =>
    Array.isArray(provider.models) &&
    provider.models.some((model: any) => model.id === modelName),
  );
}

describe('cloud container lifecycle reliability API suite (API-CCRL1~12)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CCRL1: ready outbox delivery converges STARTING→RUNNING with default session and idempotent callback (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedHostFixture(db, user, { status: 'STARTING' });
      const eventId = buildEventId('cloud-host.ready', fixture.hostId, fixture.containerId);
      const lockKey = `agent-api:lock:cloud-host:host:${fixture.hostId}`;
      try {
        await seedCloudCallbackOutbox(db, {
          eventId,
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: fixture.hostId,
          containerId: fixture.containerId,
          payload: {},
          nextAttemptAt: new Date(Date.now() - 1000),
        });
        const outbox = await waitForOutboxDelivered(db, eventId, 90_000);
        expect(outbox.delivered).toBe(true);
        expect(outbox.deliveredAt).toBeInstanceOf(Date);
        expect(Math.abs(Date.now() - new Date(outbox.deliveredAt).getTime())).toBeLessThan(120_000);
        expect(outbox.claimedAt).toBeNull();
        expect(outbox.claimedBy).toBeNull();
        expect(outbox.lastError).toBeNull();
        expect(outbox.attempts).toBe(0);
        expect(outbox.failed).toBe(false);

        const host = await db
          .collection('cloudhosts')
          .findOne({ _id: oid(fixture.hostId) });
        expect(host?.status).toBe('RUNNING');
        expect(host?.readyAt).toBeTruthy();
        expect(host?.defaultSessionId).toBeTruthy();

        const sessions = await db
          .collection('sessions')
          .find({ controllerId: oid(fixture.controllerId), status: { $ne: 'ended' } })
          .toArray();
        expect(sessions).toHaveLength(1);

        const again = await postAgentInternal(`/internal/cloud-hosts/${fixture.hostId}/ready`);
        expect(again.status).toBe(200);
        const sessionsAfter = await db
          .collection('sessions')
          .find({ controllerId: oid(fixture.controllerId) })
          .toArray();
        expect(sessionsAfter).toHaveLength(1);
        const hostAfter = await db
          .collection('cloudhosts')
          .findOne({ _id: oid(fixture.hostId) });
        expect(String(hostAfter?.defaultSessionId)).toBe(String(host?.defaultSessionId));
        if (HAS_REDIS) {
          expect(await redisExists(lockKey)).toBe(false);
        }
      } finally {
        await cleanupHostFixtures(db, cleanupArgs([fixture], [eventId]));
        if (HAS_REDIS) await cleanupRedisKeys([lockKey]);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCRL2: terminal outbox snapshot drives FAILED/reason/storage ARCHIVING and revoke is delivered independently (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedHostFixture(db, user, { status: 'RUNNING' });
      const hostId = fixture.hostId;
      const containerId = fixture.containerId;
      const storageId = new mongoose.Types.ObjectId().toString();
      const readyAt = new Date(Date.now() - 60_000);
      if (STORAGE_ENABLED) {
        await seedCloudStorage(db, {
          _id: storageId,
          userId: user.userId,
          tenantId: user.tenantId,
          status: 'ATTACHED',
          attachedCloudHostId: hostId,
          attachedControllerId: fixture.controllerId,
        });
        await db.collection('cloudhosts').updateOne(
          { _id: oid(hostId) },
          { $set: { storageId: oid(storageId), readyAt } },
        );
      } else {
        await db.collection('cloudhosts').updateOne(
          { _id: oid(hostId) },
          { $set: { readyAt } },
        );
      }
      const terminalEventId = buildEventId('cloud-host.terminal', hostId, containerId);
      const revokeEventId = buildEventId('billing.revoke-by-host', hostId, containerId);
      const eventIds = [terminalEventId, revokeEventId];
      const terminalPayload: Record<string, unknown> = {
        status: 'failed',
        reason: 'e2e terminal failure',
        ...(STORAGE_ENABLED
          ? {
              storage: {
                id: storageId,
                archiveStatus: 'pending',
                archiveId: 'archive-e2e-1',
              },
            }
          : {}),
      };
      try {
        await seedCloudCallbackOutbox(db, {
          eventId: terminalEventId,
          target: 'agent-api',
          eventType: 'cloud-host.terminal',
          hostId,
          containerId,
          payload: terminalPayload,
          nextAttemptAt: new Date(Date.now() - 1000),
        });
        await seedCloudCallbackOutbox(db, {
          eventId: revokeEventId,
          target: 'admin-api',
          eventType: 'billing.revoke-by-host',
          hostId,
          containerId,
          payload: { cloudHostId: hostId },
          nextAttemptAt: new Date(Date.now() - 1000),
        });
        const [terminalOutbox, revokeOutbox] = await Promise.all([
          waitForOutboxDelivered(db, terminalEventId, 90_000),
          waitForOutboxDelivered(db, revokeEventId, 90_000),
        ]);
        for (const outbox of [terminalOutbox, revokeOutbox]) {
          expect(outbox.delivered).toBe(true);
          expect(outbox.claimedAt).toBeNull();
          expect(outbox.lastError).toBeNull();
        }

        const host = await db.collection('cloudhosts').findOne({ _id: oid(hostId) });
        expect(host?.status).toBe('FAILED');
        expect(host?.failureReason).toBe('e2e terminal failure');
        expect(host?.stoppedAt).toBeTruthy();
        expect(host?.containerId).toBeNull();
        if (STORAGE_ENABLED) {
          const storage = await db
            .collection('cloudstorages')
            .findOne({ _id: oid(storageId) });
          expect(storage?.status).toBe('ARCHIVING');
          expect(storage?.currentArchive?.archiveId).toBe('archive-e2e-1');
        }
        const activeSessions = await db.collection('sessions').countDocuments({
          controllerId: oid(fixture.controllerId),
          status: { $ne: 'ended' },
        });
        expect(activeSessions).toBe(0);

        const again = await postAgentInternal(
          `/internal/cloud-hosts/${hostId}/terminal`,
          terminalPayload,
        );
        expect(again.status).toBe(200);
        const hostAfter = await db.collection('cloudhosts').findOne({ _id: oid(hostId) });
        expect(hostAfter?.status).toBe('FAILED');
        if (STORAGE_ENABLED) {
          const storageAfter = await db
            .collection('cloudstorages')
            .findOne({ _id: oid(storageId) });
          expect(storageAfter?.currentArchive?.archiveId).toBe('archive-e2e-1');
          expect(storageAfter?.status).toBe('ARCHIVING');
        }
      } finally {
        await cleanupHostFixtures(db, cleanupArgs([fixture], eventIds, { storageIds: [storageId] }));
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCRL3: non-retryable 4xx dead-letters in isolation without blocking other events or targets (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const good = await seedHostFixture(db, user, {
        status: 'STARTING',
        createDefaultSession: false,
      });
      const missingHostId = new mongoose.Types.ObjectId().toString();
      const missingContainerId = new mongoose.Types.ObjectId().toString();
      const badEventId = buildEventId('cloud-host.terminal', missingHostId, missingContainerId);
      const revokeEventId = buildEventId('billing.revoke-by-host', missingHostId, missingContainerId);
      const goodEventId = buildEventId('cloud-host.ready', good.hostId, good.containerId);
      const past = new Date(Date.now() - 1000);
      try {
        await seedCloudCallbackOutbox(db, {
          eventId: badEventId,
          target: 'agent-api',
          eventType: 'cloud-host.terminal',
          hostId: missingHostId,
          containerId: missingContainerId,
          payload: { status: 'stopped' },
          nextAttemptAt: past,
        });
        await seedCloudCallbackOutbox(db, {
          eventId: revokeEventId,
          target: 'admin-api',
          eventType: 'billing.revoke-by-host',
          hostId: missingHostId,
          containerId: missingContainerId,
          payload: { cloudHostId: missingHostId },
          nextAttemptAt: past,
        });
        await seedCloudCallbackOutbox(db, {
          eventId: goodEventId,
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: good.hostId,
          containerId: good.containerId,
          payload: {},
          nextAttemptAt: past,
        });

        const [failed, revoke, ready] = await Promise.all([
          waitForOutboxFailed(db, badEventId, 90_000),
          waitForOutboxDelivered(db, revokeEventId, 90_000),
          waitForOutboxDelivered(db, goodEventId, 90_000),
        ]);
        expect(failed.failed).toBe(true);
        expect(failed.delivered).toBe(false);
        expect(String(failed.lastError)).toContain('404');
        expect(String(failed.lastError)).not.toContain(INTERNAL_API_TOKEN ?? 'never-match-token');
        expect(failed.claimedAt).toBeNull();
        expect(failed.claimedBy).toBeNull();
        expect(revoke.delivered).toBe(true);
        expect(revoke.deliveredAt).toBeTruthy();
        expect(ready.delivered).toBe(true);

        const host = await db.collection('cloudhosts').findOne({ _id: oid(good.hostId) });
        expect(host?.status).toBe('RUNNING');

        await sleep(2200);
        const failedAgain = await readCloudCallbackOutbox(db, badEventId);
        expect(failedAgain?.failed).toBe(true);
        expect(failedAgain?.attempts).toBe(failed.attempts);
      } finally {
        await cleanupHostFixtures(db, cleanupArgs([good], [badEventId, revokeEventId, goodEventId]));
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCRL4: ordering barrier, same-millisecond ready priority, alignment and admin independence (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedHostFixture(db, user, { status: 'STARTING' });
      const { hostId, containerId } = fixture;
      const t = new Date();
      const terminalEventId = buildEventId('cloud-host.terminal', hostId, containerId);
      const readyEventId = buildEventId('cloud-host.ready', hostId, containerId);
      const revokeEventId = buildEventId('billing.revoke-by-host', hostId, containerId);
      const readyFuture = new Date(t.getTime() + 60_000);
      try {
        // 先插 Tm 再插 R：Tm._id < R._id，同毫秒 ready 优先级必须覆盖 _id 序
        await seedCloudCallbackOutbox(db, {
          eventId: terminalEventId,
          target: 'agent-api',
          eventType: 'cloud-host.terminal',
          hostId,
          containerId,
          payload: { status: 'stopped' },
          createdAt: t,
          nextAttemptAt: new Date(Date.now() - 1000),
        });
        await seedCloudCallbackOutbox(db, {
          eventId: readyEventId,
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId,
          containerId,
          payload: {},
          createdAt: t,
          nextAttemptAt: readyFuture,
        });
        await seedCloudCallbackOutbox(db, {
          eventId: revokeEventId,
          target: 'admin-api',
          eventType: 'billing.revoke-by-host',
          hostId,
          containerId,
          payload: { cloudHostId: hostId },
          createdAt: t,
          nextAttemptAt: new Date(Date.now() - 1000),
        });

        await waitForOutboxDelivered(db, revokeEventId, 60_000);
        const aligned = await waitFor(
          async () => {
            const tm = await readCloudCallbackOutbox(db, terminalEventId);
            if (
              tm &&
              tm.claimedAt === null &&
              tm.claimedBy === null &&
              tm.attempts === 0 &&
              new Date(tm.nextAttemptAt).getTime() >= readyFuture.getTime()
            ) {
              return tm;
            }
            return null;
          },
          { label: 'terminal barrier aligned', timeoutMs: 60_000, intervalMs: 250 },
        );
        expect(aligned.attempts).toBe(0);
        const hostBefore = await db.collection('cloudhosts').findOne({ _id: oid(hostId) });
        expect(hostBefore?.status).toBe('STARTING');

        const past = new Date(Date.now() - 1000);
        await db.collection('cloudcallbackoutbox').updateMany(
          { eventId: { $in: [readyEventId, terminalEventId] } },
          { $set: { nextAttemptAt: past } },
        );
        const [ready, terminal] = await Promise.all([
          waitForOutboxDelivered(db, readyEventId, 60_000),
          waitForOutboxDelivered(db, terminalEventId, 60_000),
        ]);
        expect(new Date(ready.deliveredAt).getTime()).toBeLessThanOrEqual(
          new Date(terminal.deliveredAt).getTime(),
        );
        expect(ready.claimedAt).toBeNull();
        expect(terminal.claimedAt).toBeNull();

        const host = await db.collection('cloudhosts').findOne({ _id: oid(hostId) });
        expect(host?.status).toBe('STOPPED');
        expect(host?.stoppedAt).toBeTruthy();
        expect(host?.containerId).toBeNull();
        expect(host?.readyAt).toBeTruthy();
        const sessions = await db
          .collection('sessions')
          .find({ controllerId: oid(fixture.controllerId) })
          .toArray();
        expect(sessions).toHaveLength(1);
        expect(sessions[0]?.status).toBe('ended');
      } finally {
        await cleanupHostFixtures(db, cleanupArgs([fixture], [terminalEventId, readyEventId, revokeEventId]));
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCRL5: expired lease redelivery, duplicate eventId idempotency and collection indexes (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedHostFixture(db, user, {
        status: 'STARTING',
        createDefaultSession: false,
      });
      const eventId = buildEventId('cloud-host.ready', fixture.hostId, fixture.containerId);
      try {
        await seedCloudCallbackOutbox(db, {
          eventId,
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: fixture.hostId,
          containerId: fixture.containerId,
          payload: {},
          nextAttemptAt: new Date(Date.now() - 1000),
          claimedAt: new Date(Date.now() - 10 * 60_000),
          claimedBy: 'dead-replica',
        });
        const existing = await readCloudCallbackOutbox(db, eventId);
        const duplicate = { ...existing };
        delete duplicate._id;
        let duplicateError: any = null;
        try {
          await db.collection('cloudcallbackoutbox').insertOne(duplicate);
        } catch (err) {
          duplicateError = err;
        }
        expect(duplicateError?.code).toBe(11000);
        expect(await db.collection('cloudcallbackoutbox').countDocuments({ eventId })).toBe(1);

        const outbox = await waitForOutboxDelivered(db, eventId, 90_000);
        expect(outbox.delivered).toBe(true);
        expect(outbox.deliveredAt).toBeTruthy();
        expect(outbox.claimedAt).toBeNull();
        expect(outbox.claimedBy).toBeNull();
        expect(outbox.attempts).toBe(0);

        const host = await db.collection('cloudhosts').findOne({ _id: oid(fixture.hostId) });
        expect(host?.status).toBe('RUNNING');

        const indexes = await readIndexes(db, 'cloudcallbackoutbox');
        const byName = new Map(indexes.map((index) => [index.name, index]));
        expect(byName.get('uniq_cloud_callback_event')).toMatchObject({
          key: { eventId: 1 },
          unique: true,
        });
        expect(byName.get('cloud_callback_claim')?.key).toEqual({
          delivered: 1,
          failed: 1,
          nextAttemptAt: 1,
          createdAt: 1,
        });
        expect(byName.get('cloud_callback_target_host_order')?.key).toEqual({
          target: 1,
          hostId: 1,
          delivered: 1,
          failed: 1,
          createdAt: 1,
        });
        expect(byName.get('cloud_callback_delivered_ttl')).toMatchObject({
          key: { deliveredAt: 1 },
          expireAfterSeconds: 2592000,
        });
      } finally {
        await cleanupHostFixtures(db, cleanupArgs([fixture], [eventId]));
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-CCRL6: onDestroyed hook enqueues terminal + revoke snapshots and delivery converges idempotently (需 MONGODB_URI + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedHostFixture(db, user, {
        status: 'STARTING',
        containerId: null,
        withWorkspace: false,
      });
      const hostId = fixture.hostId;
      const container = await createHarnessContainerForHost(db, {
        hostId,
        userId: user.userId,
        tenantId: user.tenantId,
        workspaceId: await personalGlobalWorkspaceId(db, user.userId),
      });
      const terminalEventId = buildEventId('cloud-host.terminal', hostId, container.id);
      const revokeEventId = buildEventId('billing.revoke-by-host', hostId, container.id);
      try {
        let containerDoc: Record<string, any> | null = null;
        const destroyRes = await deleteCloudControllerContainer(container.id);
        expect(destroyRes.status).toBeGreaterThanOrEqual(200);
        expect(destroyRes.status).toBeLessThan(300);

        const [terminalOutbox, revokeOutbox] = await Promise.all([
          waitFor(
            async () => {
              const doc = await readCloudCallbackOutbox(db, terminalEventId);
              return doc ?? null;
            },
            { label: 'terminal outbox enqueued', timeoutMs: 20_000, intervalMs: 250 },
          ),
          waitFor(
            async () => {
              const doc = await readCloudCallbackOutbox(db, revokeEventId);
              return doc ?? null;
            },
            { label: 'revoke outbox enqueued', timeoutMs: 20_000, intervalMs: 250 },
          ),
        ]);
        containerDoc = await db
          .collection('cloudcontainers')
          .findOne({ _id: oid(container.id) });
        expect(terminalOutbox.target).toBe('agent-api');
        expect(terminalOutbox.eventType).toBe('cloud-host.terminal');
        expect(terminalOutbox.payload.status).toBe('stopped');
        expect(terminalOutbox.payload).not.toHaveProperty('storage');
        if (containerDoc?.exitReason != null) {
          expect(terminalOutbox.payload.reason).toBe(containerDoc.exitReason);
        } else {
          expect(terminalOutbox.payload).not.toHaveProperty('reason');
        }
        expect(revokeOutbox.target).toBe('admin-api');
        expect(revokeOutbox.eventType).toBe('billing.revoke-by-host');
        expect(revokeOutbox.payload).toEqual({ cloudHostId: hostId });

        await Promise.all([
          waitForOutboxDelivered(db, terminalEventId, 90_000),
          waitForOutboxDelivered(db, revokeEventId, 90_000),
        ]);
        const host = await db.collection('cloudhosts').findOne({ _id: oid(hostId) });
        expect(host?.status).toBe('STOPPED');
        expect(host?.stoppedAt).toBeTruthy();

        await deleteCloudControllerContainer(container.id).catch(() => undefined);
        expect(await db.collection('cloudcallbackoutbox').countDocuments({ eventId: terminalEventId })).toBe(1);
        expect(await db.collection('cloudcallbackoutbox').countDocuments({ eventId: revokeEventId })).toBe(1);
      } finally {
        await cleanupHostFixtures(
          db,
          cleanupArgs([fixture], [terminalEventId, revokeEventId], {
            containerIds: [container.id],
          }),
        );
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCRL7: reconciler converges STARTING+online, STARTING+exited, mustFailure and STOPPING+failed (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const staleAt = new Date(Date.now() - 10 * 60_000);
      const hReady = await seedHostFixture(db, user, {
        status: 'STARTING',
        updatedAt: staleAt,
        createDefaultSession: true,
      });
      const hStop = await seedHostFixture(db, user, {
        status: 'STARTING',
        updatedAt: staleAt,
        createDefaultSession: false,
      });
      const hFail = await seedHostFixture(db, user, {
        status: 'STARTING',
        updatedAt: staleAt,
        createDefaultSession: false,
      });
      const hStopFail = await seedHostFixture(db, user, {
        status: 'STOPPING',
        updatedAt: staleAt,
        createDefaultSession: false,
      });
      const mirrors = [
        { host: hReady, status: 'online', mustFailure: false, exitReason: null },
        { host: hStop, status: 'exited', mustFailure: false, exitReason: null },
        { host: hFail, status: 'exited', mustFailure: true, exitReason: 'required workload failed' },
        { host: hStopFail, status: 'failed', mustFailure: false, exitReason: 'boom' },
      ];
      try {
        for (const item of mirrors) {
          await seedCloudContainer(db, {
            _id: item.host.containerId,
            hostId: item.host.hostId,
            userId: user.userId,
            tenantId: user.tenantId,
            status: item.status,
            mustFailure: item.mustFailure,
            exitReason: item.exitReason,
            updatedAt: staleAt,
          });
        }
        await waitFor(
          async () => {
            const hosts = await db
              .collection('cloudhosts')
              .find({
                _id: {
                  $in: [
                    oid(hReady.hostId),
                    oid(hStop.hostId),
                    oid(hFail.hostId),
                    oid(hStopFail.hostId),
                  ],
                },
              })
              .toArray();
            const byId = new Map(hosts.map((host) => [String(host._id), host]));
            return (
              byId.get(hReady.hostId)?.status === 'RUNNING' &&
              byId.get(hStop.hostId)?.status === 'STOPPED' &&
              byId.get(hFail.hostId)?.status === 'FAILED' &&
              byId.get(hStopFail.hostId)?.status === 'FAILED'
            );
          },
          { label: 'reconciler convergence', timeoutMs: RECONCILE_TIMEOUT_MS, intervalMs: 500 },
        );

        const ready = await db.collection('cloudhosts').findOne({ _id: oid(hReady.hostId) });
        expect(ready?.status).toBe('RUNNING');
        expect(ready?.readyAt).toBeTruthy();
        expect(ready?.defaultSessionId).toBeTruthy();
        const readySessions = await db
          .collection('sessions')
          .find({ controllerId: oid(hReady.controllerId) })
          .toArray();
        expect(readySessions).toHaveLength(1);

        const stopped = await db.collection('cloudhosts').findOne({ _id: oid(hStop.hostId) });
        expect(stopped?.status).toBe('STOPPED');
        expect(stopped?.stoppedAt).toBeTruthy();
        expect(stopped?.containerId).toBeNull();

        const failed = await db.collection('cloudhosts').findOne({ _id: oid(hFail.hostId) });
        expect(failed?.status).toBe('FAILED');
        expect(failed?.failureReason).toBe('required workload failed');
        expect(failed?.stoppedAt).toBeTruthy();
        expect(failed?.containerId).toBeNull();

        const stopFailed = await db
          .collection('cloudhosts')
          .findOne({ _id: oid(hStopFail.hostId) });
        expect(stopFailed?.status).toBe('FAILED');
        expect(stopFailed?.failureReason).toBe('boom');
        expect(stopFailed?.stoppedAt).toBeTruthy();
        expect(stopFailed?.containerId).toBeNull();

        for (const item of mirrors) {
          const mirror = await db
            .collection('cloudcontainers')
            .findOne({ _id: oid(item.host.containerId) });
          expect(mirror?.status).toBe(item.status);
        }
      } finally {
        await cleanupHostFixtures(
          db,
          cleanupArgs([hReady, hStop, hFail, hStopFail], [], {
            containerIds: mirrors.map((item) => item.host.containerId),
          }),
        );
      }
    },
    RECONCILE_TIMEOUT_MS + 30_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCRL8: reconciler boundaries — destroying skip, storage snapshot, no-evidence/null/fresh untouched (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const boundaryAt = new Date(Date.now() - 10 * 60_000);
      const signalAt = new Date(Date.now() - 9 * 60_000);
      const now = new Date();
      const hSig = await seedHostFixture(db, user, {
        status: 'STOPPING',
        updatedAt: signalAt,
        createDefaultSession: false,
      });
      const hDestroy = await seedHostFixture(db, user, {
        status: 'STOPPING',
        updatedAt: boundaryAt,
        createDefaultSession: false,
      });
      const hStore = await seedHostFixture(db, user, {
        status: 'STOPPING',
        updatedAt: boundaryAt,
        createDefaultSession: false,
      });
      const hSkipConnecting = await seedHostFixture(db, user, {
        status: 'STARTING',
        updatedAt: boundaryAt,
        createDefaultSession: false,
      });
      const hSkipOnlineStop = await seedHostFixture(db, user, {
        status: 'STOPPING',
        updatedAt: boundaryAt,
        createDefaultSession: false,
      });
      const hSkipMissing = await seedHostFixture(db, user, {
        status: 'STARTING',
        containerId: new mongoose.Types.ObjectId().toString(),
        updatedAt: boundaryAt,
        createDefaultSession: false,
      });
      const hNullContainer = await seedHostFixture(db, user, {
        status: 'STARTING',
        containerId: null,
        updatedAt: boundaryAt,
        createDefaultSession: false,
      });
      const hFresh = await seedHostFixture(db, user, {
        status: 'STARTING',
        updatedAt: now,
        createDefaultSession: false,
      });
      const storageD = new mongoose.Types.ObjectId().toString();
      const storageStore = new mongoose.Types.ObjectId().toString();
      const seededStorages: string[] = [];
      const containerIds = [
        hSig.containerId,
        hDestroy.containerId,
        hStore.containerId,
        hSkipConnecting.containerId,
        hSkipOnlineStop.containerId,
        hFresh.containerId,
      ];
      try {
        await waitForCloudControllerSweep(db);
        if (STORAGE_ENABLED) {
          await seedCloudStorage(db, {
            _id: storageD,
            userId: user.userId,
            tenantId: user.tenantId,
            status: 'ATTACHED',
            attachedCloudHostId: hDestroy.hostId,
            attachedControllerId: hDestroy.controllerId,
          });
          await seedCloudStorage(db, {
            _id: storageStore,
            userId: user.userId,
            tenantId: user.tenantId,
            status: 'ATTACHED',
            attachedCloudHostId: hStore.hostId,
            attachedControllerId: hStore.controllerId,
          });
          seededStorages.push(storageD, storageStore);
          await db.collection('cloudhosts').updateOne(
            { _id: oid(hDestroy.hostId) },
            { $set: { storageId: oid(storageD), readyAt: boundaryAt } },
          );
          await db.collection('cloudhosts').updateOne(
            { _id: oid(hStore.hostId) },
            { $set: { storageId: oid(storageStore), readyAt: boundaryAt } },
          );
        }

        await seedCloudContainer(db, {
          _id: hSig.containerId,
          hostId: hSig.hostId,
          status: 'exited',
          updatedAt: signalAt,
        });
        // cloud-controller 15s 状态巡检会把 Mongo 中任意 destroying 记录迁移 exited 并投递
        // terminal 回调（真实环境合法行为），导致 agent-api 对账用例失去 destroying 窗口。
        // 此处用单元素数组：agent-api 以 String(container.status) 判定仍得到 'destroying'，
        // cloud-controller 严格相等（=== 'destroying'）不会认领该测试夹具；用例断言镜像未变。
        await seedCloudContainer(db, {
          _id: hDestroy.containerId,
          hostId: hDestroy.hostId,
          status: ['destroying'],
          updatedAt: boundaryAt,
        });
        await seedCloudContainer(db, {
          _id: hStore.containerId,
          hostId: hStore.hostId,
          status: 'exited',
          mustFailure: false,
          exitReason: null,
          storageId: STORAGE_ENABLED ? storageStore : null,
          storageArchiveStatus: 'pending',
          storageArchiveId: 'arch-reconcile-1',
          storageArchiveSkipped: false,
          updatedAt: boundaryAt,
        });
        await seedCloudContainer(db, {
          _id: hSkipConnecting.containerId,
          hostId: hSkipConnecting.hostId,
          status: 'connecting',
          // updatedAt 用当前时间：避免 cloud-controller 15s 巡检的 connectTimeout 超时收口；
          // agent-api 对账仅按 host.updatedAt 判陈旧，不依赖镜像 updatedAt。
          updatedAt: new Date(),
        });
        await seedCloudContainer(db, {
          _id: hSkipOnlineStop.containerId,
          hostId: hSkipOnlineStop.hostId,
          status: 'online',
          updatedAt: boundaryAt,
        });
        await seedCloudContainer(db, {
          _id: hFresh.containerId,
          hostId: hFresh.hostId,
          status: 'exited',
          updatedAt: now,
        });

        await waitFor(
          async () => {
            const sig = await db.collection('cloudhosts').findOne({ _id: oid(hSig.hostId) });
            const store = await db.collection('cloudhosts').findOne({ _id: oid(hStore.hostId) });
            return sig?.status === 'STOPPED' && store?.status === 'STOPPED';
          },
          { label: 'signal/store host convergence', timeoutMs: RECONCILE_TIMEOUT_MS, intervalMs: 500 },
        );

        const destroyHost = await db
          .collection('cloudhosts')
          .findOne({ _id: oid(hDestroy.hostId) });
        expect(destroyHost?.status).toBe('STOPPING');
        expect(destroyHost?.stoppedAt ?? null).toBeNull();
        const destroyMirror = await db
          .collection('cloudcontainers')
          .findOne({ _id: oid(hDestroy.containerId) });
        expect(destroyMirror?.status).toEqual(['destroying']);
        if (STORAGE_ENABLED) {
          const storage = await db.collection('cloudstorages').findOne({ _id: oid(storageD) });
          expect(storage?.status).toBe('ATTACHED');
          expect(storage?.currentArchive ?? null).toBeNull();
        }

        const storeHost = await db.collection('cloudhosts').findOne({ _id: oid(hStore.hostId) });
        expect(storeHost?.status).toBe('STOPPED');
        expect(storeHost?.containerId).toBeNull();
        if (STORAGE_ENABLED) {
          const storage = await db
            .collection('cloudstorages')
            .findOne({ _id: oid(storageStore) });
          expect(storage?.status).toBe('ARCHIVING');
          expect(storage?.currentArchive?.archiveId).toBe('arch-reconcile-1');
        }

        const unchanged: Array<{ hostId: string; status: string; containerId: unknown }> = [
          { hostId: hSkipConnecting.hostId, status: 'STARTING', containerId: hSkipConnecting.containerId },
          { hostId: hSkipOnlineStop.hostId, status: 'STOPPING', containerId: hSkipOnlineStop.containerId },
          { hostId: hSkipMissing.hostId, status: 'STARTING', containerId: hSkipMissing.containerId },
          { hostId: hNullContainer.hostId, status: 'STARTING', containerId: null },
          { hostId: hFresh.hostId, status: 'STARTING', containerId: hFresh.containerId },
        ];
        for (const item of unchanged) {
          const host = await db.collection('cloudhosts').findOne({ _id: oid(item.hostId) });
          expect(host?.status, item.hostId).toBe(item.status);
          expect(host?.stoppedAt ?? null, item.hostId).toBeNull();
          expect(host?.failureReason ?? null, item.hostId).toBeNull();
          expect(host?.containerId, item.hostId).toEqual(
            item.containerId === null ? null : item.containerId,
          );
        }
      } finally {
        await cleanupHostFixtures(
          db,
          cleanupArgs(
            [
              hSig,
              hDestroy,
              hStore,
              hSkipConnecting,
              hSkipOnlineStop,
              hSkipMissing,
              hNullContainer,
              hFresh,
            ],
            [],
            { storageIds: seededStorages, containerIds },
          ),
        );
      }
    },
    RECONCILE_TIMEOUT_MS + 30_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCRL9: cross-tenant reconciliation converges without expanding visibility (需 MONGODB_URI)',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const staleAt = new Date(Date.now() - 10 * 60_000);
      const a = await seedHostFixture(db, userA, { status: 'STARTING', updatedAt: staleAt });
      const b = await seedHostFixture(db, userB, { status: 'STARTING', updatedAt: staleAt });
      try {
        await seedCloudContainer(db, {
          _id: a.containerId,
          hostId: a.hostId,
          userId: userA.userId,
          tenantId: userA.tenantId,
          status: 'online',
          updatedAt: staleAt,
        });
        await seedCloudContainer(db, {
          _id: b.containerId,
          hostId: b.hostId,
          userId: userB.userId,
          tenantId: userB.tenantId,
          status: 'online',
          updatedAt: staleAt,
        });
        await waitFor(
          async () => {
            const [hostA, hostB] = await Promise.all([
              db.collection('cloudhosts').findOne({ _id: oid(a.hostId) }),
              db.collection('cloudhosts').findOne({ _id: oid(b.hostId) }),
            ]);
            return hostA?.status === 'RUNNING' && hostB?.status === 'RUNNING';
          },
          { label: 'cross-tenant convergence', timeoutMs: RECONCILE_TIMEOUT_MS, intervalMs: 500 },
        );
        const hostA = await db.collection('cloudhosts').findOne({ _id: oid(a.hostId) });
        const hostB = await db.collection('cloudhosts').findOne({ _id: oid(b.hostId) });
        expect(hostA?.defaultSessionId).toBeTruthy();
        expect(hostB?.defaultSessionId).toBeTruthy();

        const query = `query { myCloudHosts { id status } cloudHost(id: "${b.hostId}") { id status } }`;
        const resultA = await gql<any>(query, undefined, userA.token);
        const idsA = resultA.myCloudHosts.map((host: any) => host.id);
        expect(idsA).toContain(a.hostId);
        expect(idsA).not.toContain(b.hostId);
        expect(resultA.cloudHost).toBeNull();

        const queryB = `query { myCloudHosts { id status } cloudHost(id: "${a.hostId}") { id status } }`;
        const resultB = await gql<any>(queryB, undefined, userB.token);
        const idsB = resultB.myCloudHosts.map((host: any) => host.id);
        expect(idsB).toContain(b.hostId);
        expect(idsB).not.toContain(a.hostId);
        expect(resultB.cloudHost).toBeNull();

        const sessionA = await db
          .collection('sessions')
          .findOne({ _id: hostA?.defaultSessionId });
        const sessionB = await db
          .collection('sessions')
          .findOne({ _id: hostB?.defaultSessionId });
        expect(String(sessionA?.userId)).toBe(userA.userId);
        expect(String(sessionB?.userId)).toBe(userB.userId);
      } finally {
        await cleanupHostFixtures(
          db,
          cleanupArgs([a, b], [], { containerIds: [a.containerId, b.containerId] }),
        );
      }
    },
    RECONCILE_TIMEOUT_MS + 30_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_REDIS || !HAS_CLOUD_CONTROLLER)(
    'API-CCRL10: model push tenant single-flight observable surface, pending PX and refresh contract (需 MONGODB_URI + REDIS_URL + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const suffix = uniqueSuffix();
      const user = await createFrontUser();
      const mock = await createMockModelServer([
        { id: `ccrl-m1-${suffix}`, contextLength: 128000 },
      ]);
      let providerId = '';
      let customModelIds: string[] = [];
      let hostId = '';
      let containerId = '';
      let controllerId = '';
      const tenantId = user.tenantId;
      const tenantLockKey = `agent-api:lock:model-refresh:tenant:${tenantId}`;
      const tenantPendingKey = `agent-api:model-refresh:pending:tenant:${tenantId}`;
      const globalLockKey = `agent-api:lock:model-refresh:global`;
      const globalPendingKey = `agent-api:model-refresh:pending:global`;
      let fixtureCleanup: ReturnType<typeof cleanupArgs> | null = null;
      const redisKeys = [tenantLockKey, tenantPendingKey, globalLockKey, globalPendingKey];
      try {
        const provider = await createProvider(
          user.token,
          mock.port,
          `ccrl-provider-${suffix}`,
        );
        providerId = provider.providerId;
        const modelName = `ccrl-m1-${suffix}`;
        const modelId = provider.models.find((model) => model.name === modelName)?.id;
        expect(modelId).toBeTruthy();

        const workspaceId = String(await personalGlobalWorkspaceId(db, user.userId));
        const workspace = await seedControllerWithLegacyWorkspace(db, user, {
          controllerId: new mongoose.Types.ObjectId().toString(),
          workspaceId: new mongoose.Types.ObjectId().toString(),
        });
        controllerId = workspace.controllerId;
        hostId = new mongoose.Types.ObjectId().toString();
        const workloadId = await ensureHarnessWorkload(db);
        const container = await createHarnessContainerForHost(db, {
          hostId,
          userId: user.userId,
          tenantId,
          workspaceId,
          harnessTypes: ['opencode'],
        });
        containerId = container.id;
        await seedCloudHost(db, user, {
          _id: hostId,
          status: 'RUNNING',
          controllerId,
          keyId: workspace.keyId,
          workspaceId: workspace.workspaceId,
          workingDirectoryId: workspace.workspaceId,
          resourceWorkspaceId: workspaceId,
          containerId,
          createDefaultSession: false,
          updatedAt: new Date(),
        });
        fixtureCleanup = cleanupArgs(
          [{ hostId, controllerId, workspaceId: workspace.workspaceId }],
          [],
          { containerIds: [containerId] },
        );
        void workloadId;

        // ① 第一轮：新增自定义模型触发租户级下发，secret 更新为最新清单，锁/pending 清理
        const m2 = await createCustomModel(
          user.token,
          providerId,
          `ccrl-m2-${suffix}`,
          8192,
        );
        customModelIds.push(m2.id);
        await waitFor(
          async () => {
            const provision = await readSecretModelProviders(db, containerId);
            return modelProvisionHasModel(provision, `ccrl-m2-${suffix}`) ? true : null;
          },
          { label: 'secret contains m2', timeoutMs: 60_000, intervalMs: 500 },
        );
        await waitFor(
          async () =>
            (!(await redisExists(tenantLockKey)) && !(await redisExists(tenantPendingKey)))
              ? true
              : null,
          { label: 'tenant lock/pending cleaned after round 1', timeoutMs: 30_000, intervalMs: 250 },
        );

        // ② 第二轮：再次变更，secret 反映最新清单 P3
        const m3 = await createCustomModel(
          user.token,
          providerId,
          `ccrl-m3-${suffix}`,
          16384,
        );
        customModelIds.push(m3.id);
        await waitFor(
          async () => {
            const provision = await readSecretModelProviders(db, containerId);
            return modelProvisionHasModel(provision, `ccrl-m3-${suffix}`) ? true : null;
          },
          { label: 'secret contains m3', timeoutMs: 60_000, intervalMs: 500 },
        );
        await waitFor(
          async () =>
            (!(await redisExists(tenantLockKey)) && !(await redisExists(tenantPendingKey)))
              ? true
              : null,
          { label: 'tenant lock/pending cleaned after round 2', timeoutMs: 30_000, intervalMs: 250 },
        );

        // ③ 模拟其他副本持有租户锁：mutation 正常返回且写入 pending（PX 毫秒 TTL ≤ 300s）
        await redisSetPx(tenantLockKey, 'other-replica-token', 30_000);
        const m4 = await createCustomModel(
          user.token,
          providerId,
          `ccrl-m4-${suffix}`,
          4096,
        );
        customModelIds.push(m4.id);
        await waitFor(
          async () => (await redisExists(tenantPendingKey)) ? true : null,
          { label: 'pending key written', timeoutMs: 15_000, intervalMs: 250 },
        );
        const pendingValue = await redisGet(tenantPendingKey);
        expect(pendingValue).toBeTruthy();
        const pendingTtl = await redisPttl(tenantPendingKey);
        expect(pendingTtl).toBeGreaterThan(0);
        expect(pendingTtl).toBeLessThanOrEqual(300_000);
        await cleanupRedisKeys([tenantLockKey, tenantPendingKey]);

        // ④ /internal/model-config/refresh 契约
        const noToken = await postAgentInternalRaw('/internal/model-config/refresh', {
          scope: 'global',
        });
        expect(noToken.status).toBe(401);
        const invalidScope = await postAgentInternal('/internal/model-config/refresh', {
          scope: 'other',
        });
        expect(invalidScope.status).toBe(400);
        await expect(invalidScope.json()).resolves.toMatchObject({ error: 'INVALID_SCOPE' });
        const accepted = await postAgentInternal('/internal/model-config/refresh', {
          scope: 'global',
        });
        expect(accepted.status).toBe(202);
        await expect(accepted.json()).resolves.toMatchObject({ accepted: true });
        await waitFor(
          async () => (await redisExists(globalLockKey) ? null : true),
          { label: 'global lock cleaned', timeoutMs: 30_000, intervalMs: 250 },
        );
      } finally {
        if (fixtureCleanup) await cleanupHostFixtures(db, fixtureCleanup);
        for (const modelId of customModelIds) {
          await deleteCustomModel(user.token, modelId);
        }
        await deleteProvider(user.token, providerId);
        await cleanupRedisKeys(redisKeys);
        await mock.close();
      }
    },
    180_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_REDIS || !HAS_ADMIN || !HAS_INTERNAL_TOKEN)(
    'API-CCRL11: concurrent terminal callbacks serialize idempotently, refund once and release host lock (需 MONGODB_URI + REDIS_URL + ADMIN_API_URL + INTERNAL_API_TOKEN)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedHostFixture(db, user, {
        status: 'STARTING',
        createDefaultSession: true,
      });
      const lockKey = `agent-api:lock:cloud-host:host:${fixture.hostId}`;
      try {
        const billing = await chargeHost(db, user.userId, fixture.hostId);
        expect(billing.before).toBeGreaterThanOrEqual(0);

        const terminalPath = `/internal/cloud-hosts/${fixture.hostId}/terminal`;
        const body = { status: 'failed', reason: 'concurrent terminal' };
        const responses = await Promise.all([
          postAgentInternal(terminalPath, body),
          postAgentInternal(terminalPath, body),
        ]);
        expect(responses.map((res) => res.status)).toEqual([200, 200]);

        await waitFor(
          async () => ((await redisExists(lockKey)) ? null : true),
          { label: 'host lock released', timeoutMs: 10_000, intervalMs: 100 },
        );

        const host = await db.collection('cloudhosts').findOne({ _id: oid(fixture.hostId) });
        expect(host?.status).toBe('FAILED');
        expect(host?.failureReason).toBe('concurrent terminal');
        expect(host?.stoppedAt).toBeTruthy();
        expect(host?.containerId).toBeNull();
        expect(host?.defaultSessionId ?? null).toBeNull();

        const activeSessions = await db.collection('sessions').countDocuments({
          controllerId: oid(fixture.controllerId),
          status: { $ne: 'ended' },
        });
        expect(activeSessions).toBe(0);

        const balance = await readBillingBalance(db, user.userId);
        expect(balance).toBe(billing.before);

        const again = await postAgentInternal(terminalPath, body);
        expect(again.status).toBe(200);
        expect(await readBillingBalance(db, user.userId)).toBe(billing.before);
        expect(await redisExists(lockKey)).toBe(false);
        const hostAfter = await db
          .collection('cloudhosts')
          .findOne({ _id: oid(fixture.hostId) });
        expect(hostAfter?.status).toBe('FAILED');
      } finally {
        await cleanupHostFixtures(db, cleanupArgs([fixture]));
        await cleanupRedisKeys([
          lockKey,
          `agent-api:lock:cloud-host:user:${user.userId}`,
        ]);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN)(
    'API-CCRL12: internal endpoints, GraphQL schema fields and error code contracts remain unchanged (需 MONGODB_URI + INTERNAL_API_TOKEN)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedHostFixture(db, user, {
        status: 'RUNNING',
        createDefaultSession: false,
      });
      const deletedFixture = await seedHostFixture(db, user, {
        status: 'RUNNING',
        createDefaultSession: false,
      });
      await db
        .collection('cloudhosts')
        .updateOne({ _id: oid(deletedFixture.hostId) }, { $set: { deletedAt: new Date() } });
      const unknownId = new mongoose.Types.ObjectId().toString();
      try {
        expect(
          (await postAgentInternalRaw(`/internal/cloud-hosts/${fixture.hostId}/ready`)).status,
        ).toBe(401);
        expect(
          (await postAgentInternalRaw(`/internal/cloud-hosts/${fixture.hostId}/ready`, undefined, 'wrong')).status,
        ).toBe(401);
        expect(
          (await postAgentInternal(`/internal/cloud-hosts/${unknownId}/ready`)).status,
        ).toBe(404);
        await expect(
          postAgentInternal(`/internal/cloud-hosts/${unknownId}/ready`).then((res) => res.json()),
        ).resolves.toMatchObject({ error: 'NOT_FOUND' });
        expect(
          (await postAgentInternal(`/internal/cloud-hosts/${deletedFixture.hostId}/ready`)).status,
        ).toBe(404);
        const invalidBody = await postAgentInternal(
          `/internal/cloud-hosts/${fixture.hostId}/terminal`,
          { status: 'running' },
        );
        expect(invalidBody.status).toBe(400);
        await expect(invalidBody.json()).resolves.toMatchObject({ error: 'INVALID_BODY' });

        const query = `
          query {
            myCloudHosts {
              id name controllerId status harnessTypes harnessKeys defaultSessionId
              activeSessionCount containerId createdAt readyAt stoppedAt failureReason deletedAt
              workspaceId workingDirectoryId defaultWorkingDirectory hasDefaultWorkingDirectory
              defaultWorkspace hasDefaultWorkspace storageRestoring
              storage { id name sizeGi status usageBytes }
              agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes }
              spec { id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits }
            }
            cloudHost(id: "${fixture.hostId}") { id name status activeSessionCount containerId }
            cloudStorages { id name status sizeGi usageBytes }
          }
        `;
        const graph = await gql<any>(query, undefined, user.token);
        const host = graph.cloudHost;
        expect(host.id).toBe(fixture.hostId);
        expect(host.status).toBe('RUNNING');
        expect(typeof host.activeSessionCount).toBe('number');
        expect(host.containerId).toBe(fixture.containerId);
        const listed = graph.myCloudHosts.find((item: any) => item.id === fixture.hostId);
        expect(listed).toBeTruthy();
        expect(listed.workspaceId).toBeTruthy();
        expect(typeof listed.activeSessionCount).toBe('number');
        expect(listed.defaultSessionId).toBeNull();
        expect(listed.storageRestoring).toBe(false);
        expect(listed.agentGearVersion).toBeTruthy();
        expect(typeof listed.agentGearVersion.autoUpdateIntervalMinutes).toBe('number');
        expect(Array.isArray(graph.cloudStorages)).toBe(true);

        const noToken = await postAgentInternalRaw('/internal/model-config/refresh', {
          scope: 'global',
        });
        expect(noToken.status).toBe(401);
        const badScope = await postAgentInternal('/internal/model-config/refresh', {
          scope: 'bad',
        });
        expect(badScope.status).toBe(400);
        const accepted = await postAgentInternal('/internal/model-config/refresh', {
          scope: 'global',
        });
        expect(accepted.status).toBe(202);
        await expect(accepted.json()).resolves.toMatchObject({ accepted: true });
      } finally {
        await cleanupHostFixtures(db, cleanupArgs([fixture, deletedFixture]));
      }
    },
    120_000,
  );

  it.skipIf(!HAS_ADMIN)(
    'API-CCRL12b: admin-api revoke-by-host auth/body/idempotency contract unchanged (需 ADMIN_API_URL + INTERNAL_API_TOKEN)',
    async () => {
      const path = '/internal/billing/api-keys/revoke-by-host';
      const noToken = await postAdminInternalRaw(path, { cloudHostId: new mongoose.Types.ObjectId().toString() });
      expect(noToken.status).toBe(401);
      const badBody = await postAdminInternalRaw(path, { cloudHostId: 'bad' }, INTERNAL_API_TOKEN);
      expect(badBody.status).toBe(400);
      await expect(badBody.json()).resolves.toMatchObject({ error: 'INVALID_BODY' });
      const valid = await postAdminInternalRaw(
        path,
        { cloudHostId: new mongoose.Types.ObjectId().toString() },
        INTERNAL_API_TOKEN,
      );
      expect(valid.status).toBe(200);
      await expect(valid.json()).resolves.toEqual({ success: true, revoked: 0 });
    },
  );
});
