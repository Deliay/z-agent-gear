import { afterAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import {
  CLOUD_CONTROLLER_URL,
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  HAS_MONGO,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  INTERNAL_API_TOKEN,
  HAS_HARNESS,
  createFrontUser,
  gqlRaw,
  waitFor,
  getDb,
  closeMongo,
  oid,
  readIndexes,
  readMigrationLedger,
  postAgentInternal,
  createInternalContainer,
  deleteInternalContainer,
  listInternalContainers,
  seedHostFixture,
  seedCloudSetupOperation,
  seedCloudStorageFixture,
  seedCloudContainerFixture,
  seedGithubAccountFixture,
  cleanupFixtures,
  createTeamWorkspaceFixture,
} from './cloud-host-destroy-timeout-and-setup-race-support.js';

const STOP_CLOUD_HOST = `
  mutation Stop($id: ID!, $force: Boolean) {
    stopCloudHost(id: $id, force: $force) {
      id
      status
      containerId
      stoppedAt
    }
  }
`;

const RETRY_OPERATION = `
  mutation Retry($id: ID!) {
    retryCloudHostSetupOperation(id: $id) {
      id
      kind
      status
      steps { key status detail }
      sessionId
      error
      createdAt
      updatedAt
    }
  }
`;

const CLOUD_HOST_SETUP_OPERATION = `
  query Operation($id: ID!) {
    cloudHostSetupOperation(id: $id) {
      id
      kind
      status
      steps { key status detail }
      sessionId
      error
      createdAt
      updatedAt
    }
  }
`;

const SETUP_GITHUB_PROJECT = `
  mutation Setup($input: SetupCloudHostGithubProjectInput!) {
    setupCloudHostGithubProject(input: $input) {
      id
      kind
      status
      steps { key status detail }
      sessionId
      error
      createdAt
      updatedAt
    }
  }
`;

function randomOid(): string {
  return new mongoose.Types.ObjectId().toString();
}

async function terminalCallback(
  hostId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return postAgentInternal(`/internal/cloud-hosts/${hostId}/terminal`, body);
}

describe.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER || !HAS_INTERNAL_TOKEN)(
  'Issue #845 云容器销毁长等待、终态存储联动与云存储/容器内部接口（API-CHDS1~4、11）',
  () => {
    afterAll(async () => {
      await closeMongo();
    });

    it('API-CHDS1: stopCloudHost succeeds, clears containerId and ends sessions', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const host = await seedHostFixture(db, user, { status: 'RUNNING', containerId: null });
      let containerId: string | null = null;
      try {
        const container = await createInternalContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, {
          purpose: 'idle',
        });
        containerId = container.id;
        await db
          .collection('cloudhosts')
          .updateOne({ _id: oid(host.hostId) }, { $set: { containerId } });
        const now = new Date();
        await db.collection('sessions').insertOne({
          _id: new mongoose.Types.ObjectId(),
          userId: oid(user.userId),
          tenantId: oid(user.tenantId),
          workspaceId: oid(host.resourceWorkspaceId),
          controllerId: oid(host.controllerId),
          controllerName: 'cloud',
          acpServerType: 'opencode',
          status: 'idling',
          title: 'chds1-session',
          createdAt: now,
          updatedAt: now,
        });

        const res = await gqlRaw<{
          stopCloudHost: { id: string; status: string; containerId: string | null; stoppedAt: string | null };
        }>(STOP_CLOUD_HOST, { id: host.hostId, force: true }, user.token);
        expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
        expect(res.data?.stopCloudHost).toMatchObject({
          id: host.hostId,
          status: 'STOPPED',
          containerId: null,
        });
        expect(res.data?.stopCloudHost.stoppedAt).toBeTruthy();

        const saved = await db.collection('cloudhosts').findOne({ _id: oid(host.hostId) });
        expect(saved).toMatchObject({ status: 'STOPPED', containerId: null });
        expect(saved?.stoppedAt).toBeTruthy();
        const activeSessions = await db.collection('sessions').countDocuments({
          controllerId: oid(host.controllerId),
          status: { $ne: 'ended' },
        });
        expect(activeSessions).toBe(0);

        // cloud-controller side: destroyed container is terminal/idempotently deletable.
        const repeatedDelete = await deleteInternalContainer(
          CLOUD_CONTROLLER_URL,
          CLOUD_CONTROLLER_INTERNAL_TOKEN,
          containerId,
        );
        expect([200, 404]).toContain(repeatedDelete.status);
        const containerDoc = await db
          .collection('cloudcontainers')
          .findOne({ _id: oid(containerId) });
        if (containerDoc) {
          expect(['exited', 'failed', 'destroying']).toContain(String(containerDoc.status));
        }
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          containerIds: containerId ? [containerId] : [],
        });
      }
    });

    it('API-CHDS2: destroy 404 keeps existing error and STOPPING without clearing containerId', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fakeContainerId = randomOid();
      const host = await seedHostFixture(db, user, {
        status: 'RUNNING',
        containerId: fakeContainerId,
      });
      try {
        const res = await gqlRaw(STOP_CLOUD_HOST, { id: host.hostId, force: true }, user.token);
        expect(res.errors?.[0]?.message).toBe('control plane unavailable');
        const saved = await db.collection('cloudhosts').findOne({ _id: oid(host.hostId) });
        expect(saved).toMatchObject({
          status: 'STOPPING',
          containerId: fakeContainerId,
        });
        expect(saved?.stoppedAt ?? null).toBeNull();
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
        });
      }
    });

    it('API-CHDS3: terminal callback reconciles storage with pre-CAS containerId', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const containerId = randomOid();
      const storage = await seedCloudStorageFixture(db, user, {
        status: 'ATTACHED',
        lastContainerId: null,
        currentArchive: {
          archiveId: 'arch-chds3',
          containerId: containerId,
          status: 'PENDING',
          fileName: 'archive-chds3.tar.gz2',
          path: `/archive/chds3/${containerId}/archive-chds3.tar.gz2`,
          usageBytes: 1234,
        },
      });
      const container = await seedCloudContainerFixture(db, {
        _id: containerId,
        status: 'online',
        storageArchiveStatus: 'succeeded',
        storageArchiveId: 'arch-chds3',
        storageArchiveFileName: 'archive-chds3.tar.gz2',
        storageArchiveUsageBytes: 1234,
        storageArchiveStartedAt: new Date('2026-12-22T10:00:00.000Z'),
        storageArchiveFinishedAt: new Date('2026-12-22T10:01:00.000Z'),
      });
      const host = await seedHostFixture(db, user, {
        status: 'RUNNING',
        readyAt: new Date('2026-12-22T09:00:00.000Z'),
        containerId,
        storageId: storage.storageId,
      });
      try {
        await db.collection('cloudstorages').updateOne(
          { _id: oid(storage.storageId) },
          { $set: { attachedCloudHostId: oid(host.hostId) } },
        );
        const res = await terminalCallback(host.hostId, {
          status: 'stopped',
          storage: { id: storage.storageId },
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as { status: string; containerId: string | null };
        expect(body).toMatchObject({ status: 'STOPPED', containerId: null });

        const hostDoc = await db.collection('cloudhosts').findOne({ _id: oid(host.hostId) });
        expect(hostDoc).toMatchObject({ status: 'STOPPED', containerId: null });

        const finalStorage = await waitFor(
          async () => {
            const doc = await db
              .collection('cloudstorages')
              .findOne({ _id: oid(storage.storageId) });
            return doc?.status === 'ARCHIVED' ? doc : null;
          },
          { label: 'API-CHDS3 storage archived', timeoutMs: 15_000, intervalMs: 150 },
        );
        expect(finalStorage).toMatchObject({
          status: 'ARCHIVED',
          billingRate: 'HALF',
          attachedCloudHostId: null,
          currentArchive: expect.objectContaining({
            archiveId: 'arch-chds3',
            status: 'SUCCEEDED',
          }),
        });
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          storageIds: [storage.storageId],
          containerIds: [container.containerId],
        });
      }
    });

    it('API-CHDS4: repeated terminal idempotency, no-storage host regression and lastContainerId fallback', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const host1 = await seedHostFixture(db, user, {
        status: 'RUNNING',
        containerId: randomOid(),
      });
      const container2 = randomOid();
      const storage2 = await seedCloudStorageFixture(db, user, {
        status: 'ATTACHED',
        lastContainerId: container2,
        currentArchive: {
          archiveId: 'arch-chds4',
          containerId: container2,
          status: 'PENDING',
          fileName: 'archive-chds4.tar.gz2',
          path: `/archive/chds4/${container2}/archive-chds4.tar.gz2`,
          usageBytes: 2048,
        },
      });
      const containerFixture2 = await seedCloudContainerFixture(db, {
        _id: container2,
        status: 'online',
        storageArchiveStatus: 'succeeded',
        storageArchiveId: 'arch-chds4',
        storageArchiveFileName: 'archive-chds4.tar.gz2',
        storageArchiveUsageBytes: 2048,
      });
      const host2 = await seedHostFixture(db, user, {
        status: 'STOPPED',
        containerId: null,
        readyAt: new Date('2026-12-22T09:00:00.000Z'),
        storageId: storage2.storageId,
      });
      try {
        await db.collection('cloudstorages').updateOne(
          { _id: oid(storage2.storageId) },
          { $set: { attachedCloudHostId: oid(host2.hostId) } },
        );
        const first1 = await terminalCallback(host1.hostId, { status: 'stopped' });
        expect(first1.status).toBe(200);
        const second1 = await terminalCallback(host1.hostId, { status: 'stopped' });
        expect(second1.status).toBe(200);
        expect(await db.collection('cloudhosts').findOne({ _id: oid(host1.hostId) })).toMatchObject({
          status: 'STOPPED',
          containerId: null,
        });

        const first2 = await terminalCallback(host2.hostId, {
          status: 'stopped',
          storage: { id: storage2.storageId },
        });
        expect(first2.status).toBe(200);
        const archived = await waitFor(
          async () => {
            const doc = await db
              .collection('cloudstorages')
              .findOne({ _id: oid(storage2.storageId) });
            return doc?.status === 'ARCHIVED' ? doc : null;
          },
          { label: 'API-CHDS4 storage archived via lastContainerId', timeoutMs: 15_000, intervalMs: 150 },
        );
        expect(archived).toMatchObject({
          status: 'ARCHIVED',
          billingRate: 'HALF',
          attachedCloudHostId: null,
          currentArchive: expect.objectContaining({
            archiveId: 'arch-chds4',
            status: 'SUCCEEDED',
          }),
        });

        const repeat = await terminalCallback(host2.hostId, {
          status: 'stopped',
          storage: { id: storage2.storageId },
        });
        expect(repeat.status).toBe(200);
        const afterRepeat = await db
          .collection('cloudstorages')
          .findOne({ _id: oid(storage2.storageId) });
        expect(afterRepeat).toMatchObject({
          status: 'ARCHIVED',
          currentArchive: expect.objectContaining({
            archiveId: 'arch-chds4',
            status: 'SUCCEEDED',
          }),
        });
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host1.hostId, host2.hostId],
          controllerIds: [host1.controllerId, host2.controllerId],
          workspaceIds: [host1.workspaceId, host2.workspaceId],
          storageIds: [storage2.storageId],
          containerIds: [container2, containerFixture2.containerId],
        });
      }
    });

    it('API-CHDS11: internal container REST hostId filtering, DELETE 404 and idempotent delete', async () => {
      const db = await getDb();
      const hostId1 = randomOid();
      const hostId2 = randomOid();
      const c1 = await seedCloudContainerFixture(db, { hostId: hostId1, status: 'online' });
      const c2 = await seedCloudContainerFixture(db, { hostId: hostId2, status: 'online' });
      let createdId: string | null = null;
      try {
        const list1 = await listInternalContainers(
          CLOUD_CONTROLLER_URL,
          CLOUD_CONTROLLER_INTERNAL_TOKEN,
          { hostId: hostId1 },
        );
        expect(list1.status).toBe(200);
        const list1Body = (await list1.json()) as Array<{ id?: string; hostId?: string }>;
        expect(list1Body.length).toBeGreaterThan(0);
        expect(list1Body.every((item) => item.hostId === hostId1)).toBe(true);
        expect(list1Body.some((item) => item.id === c1.containerId)).toBe(true);
        expect(list1Body.some((item) => item.id === c2.containerId)).toBe(false);

        const unknownDelete = await deleteInternalContainer(
          CLOUD_CONTROLLER_URL,
          CLOUD_CONTROLLER_INTERNAL_TOKEN,
          randomOid(),
        );
        expect(unknownDelete.status).toBe(404);
        await expect(unknownDelete.json()).resolves.toMatchObject({ error: 'NOT_FOUND' });

        const created = await createInternalContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, {
          purpose: 'idle',
        });
        createdId = created.id;
        const del1 = await deleteInternalContainer(
          CLOUD_CONTROLLER_URL,
          CLOUD_CONTROLLER_INTERNAL_TOKEN,
          createdId,
        );
        expect(del1.status).toBe(200);
        await expect(del1.json()).resolves.toMatchObject({ success: true });
        const del2 = await deleteInternalContainer(
          CLOUD_CONTROLLER_URL,
          CLOUD_CONTROLLER_INTERNAL_TOKEN,
          createdId,
        );
        expect(del2.status).toBe(200);
      } finally {
        await cleanupFixtures(db, {
          containerIds: [c1.containerId, c2.containerId, ...(createdId ? [createdId] : [])],
        });
      }
    });
  },
);

describe.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN || !HAS_HARNESS)(
  'Issue #845 设置操作并发重试、唯一约束与越界（API-CHDS5~8、10、12）',
  () => {
    afterAll(async () => {
      await closeMongo();
    });

    it('API-CHDS5: concurrent retry of failed install operation has exactly one CAS winner', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const host = await seedHostFixture(db, user, {
        status: 'RUNNING',
        containerId: randomOid(),
      });
      const op = await seedCloudSetupOperation(db, user, {
        controllerId: host.controllerId,
        hostId: host.hostId,
        kind: 'installWorkload',
        status: 'FAILED',
        containerId: randomOid(),
        workloadId: randomOid(),
        steps: [{ key: 'workload', status: 'FAILED', detail: 'failed' }],
        error: 'old error',
      });
      try {
        const [r1, r2] = await Promise.all([
          gqlRaw(RETRY_OPERATION, { id: op.opId }, user.token),
          gqlRaw(RETRY_OPERATION, { id: op.opId }, user.token),
        ]);
        const successes = [r1, r2].filter((res) => !res.errors?.length);
        const failures = [r1, r2].filter((res) => res.errors?.length);
        expect(successes).toHaveLength(1);
        expect(failures).toHaveLength(1);
        expect(failures[0].errors?.[0]?.message).toBe('仅失败的操作可以重试');
        const winner = successes[0].data?.retryCloudHostSetupOperation;
        expect(winner).toMatchObject({
          id: op.opId,
          status: 'RUNNING',
          steps: [{ key: 'workload', status: 'PENDING', detail: null }],
        });

        const count = await db
          .collection('cloud_host_setup_operations')
          .countDocuments({ _id: oid(op.opId) });
        expect(count).toBe(1);
        const converged = await waitFor(
          async () => {
            const doc = await db
              .collection('cloud_host_setup_operations')
              .findOne({ _id: oid(op.opId) });
            return doc && doc.status !== 'RUNNING' ? doc : null;
          },
          { label: 'API-CHDS5 runner converged', timeoutMs: 15_000, intervalMs: 150 },
        );
        expect(['FAILED', 'SUCCEEDED']).toContain(String(converged.status));
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          operationIds: [op.opId],
        });
      }
    });

    it('API-CHDS6: concurrent github setup retry preserves SUCCEEDED/SKIPPED steps and resets others', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const host = await seedHostFixture(db, user, {
        status: 'RUNNING',
        containerId: randomOid(),
      });
      const op = await seedCloudSetupOperation(db, user, {
        controllerId: host.controllerId,
        hostId: host.hostId,
        kind: 'githubSetup',
        status: 'FAILED',
        containerId: randomOid(),
        accountId: randomOid(),
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace/owner/repo',
        steps: [
          { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
          { key: 'gitSetup', status: 'FAILED', detail: 'old failure' },
          { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
        ],
        error: 'old error',
      });
      try {
        const [r1, r2] = await Promise.all([
          gqlRaw(RETRY_OPERATION, { id: op.opId }, user.token),
          gqlRaw(RETRY_OPERATION, { id: op.opId }, user.token),
        ]);
        const successes = [r1, r2].filter((res) => !res.errors?.length);
        const failures = [r1, r2].filter((res) => res.errors?.length);
        expect(successes).toHaveLength(1);
        expect(failures).toHaveLength(1);
        expect(failures[0].errors?.[0]?.message).toBe('仅失败的操作可以重试');
        const winner = successes[0].data?.retryCloudHostSetupOperation;
        expect(winner).toMatchObject({
          id: op.opId,
          status: 'RUNNING',
          steps: [
            { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
            { key: 'gitSetup', status: 'PENDING', detail: null },
            { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
          ],
        });
        const otherRunning = await db.collection('cloud_host_setup_operations').countDocuments({
          controllerId: oid(host.controllerId),
          kind: 'githubSetup',
          status: 'RUNNING',
        });
        expect(otherRunning).toBeLessThanOrEqual(1);

        const converged = await waitFor(
          async () => {
            const doc = await db
              .collection('cloud_host_setup_operations')
              .findOne({ _id: oid(op.opId) });
            return doc && doc.status !== 'RUNNING' ? doc : null;
          },
          { label: 'API-CHDS6 runner converged', timeoutMs: 15_000, intervalMs: 150 },
        );
        expect(converged).toMatchObject({
          status: 'FAILED',
          steps: [
            { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
            { key: 'gitSetup', status: 'FAILED' },
            { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
          ],
        });
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          operationIds: [op.opId],
        });
      }
    });

    it('API-CHDS7: concurrent GitHub project setup allows at most one operation per controller', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const host = await seedHostFixture(db, user, {
        status: 'RUNNING',
        containerId: randomOid(),
        githubAccountId: null,
      });
      const account = await seedGithubAccountFixture(db, user, [
        { fullName: 'owner/repo' },
        { fullName: 'owner/repo2' },
      ]);
      const inputBase = {
        controllerId: host.controllerId,
        accountId: account.accountId,
        targetPath: '/home/worker/workspace',
        createSession: false,
      };
      try {
        const [r1, r2] = await Promise.all([
          gqlRaw(
            SETUP_GITHUB_PROJECT,
            { input: { ...inputBase, repoFullName: 'owner/repo' } },
            user.token,
          ),
          gqlRaw(
            SETUP_GITHUB_PROJECT,
            { input: { ...inputBase, repoFullName: 'owner/repo2' } },
            user.token,
          ),
        ]);
        const successes = [r1, r2].filter((res) => !res.errors?.length);
        const failures = [r1, r2].filter((res) => res.errors?.length);
        expect(successes).toHaveLength(1);
        expect(failures).toHaveLength(1);
        expect(failures[0].errors?.[0]?.message).toBe('该云容器正在执行 Github 项目设置');
        expect(JSON.stringify(failures[0].errors)).not.toMatch(/E11000|duplicate key|internal error/i);
        expect(successes[0].data?.setupCloudHostGithubProject).toMatchObject({
          status: 'RUNNING',
          kind: 'GITHUB_SETUP',
        });

        const ops = await db
          .collection('cloud_host_setup_operations')
          .find({ controllerId: oid(host.controllerId), kind: 'githubSetup' })
          .toArray();
        expect(ops).toHaveLength(1);
        expect(ops.filter((doc) => doc.status === 'RUNNING').length).toBeLessThanOrEqual(1);
        const savedHost = await db.collection('cloudhosts').findOne({ _id: oid(host.hostId) });
        expect(String(savedHost?.githubAccountId)).toBe(account.accountId);

        // 等待后台 runner 收敛，避免清理夹具后仍有在飞更新。
        await waitFor(
          async () => {
            const doc = await db
              .collection('cloud_host_setup_operations')
              .findOne({ _id: ops[0]._id });
            return doc && doc.status !== 'RUNNING' ? doc : null;
          },
          { label: 'API-CHDS7 runner converged', timeoutMs: 15_000, intervalMs: 150 },
        );
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          accountIds: [account.accountId],
          installationIds: [account.installationId],
        });
      }
    });

    it('API-CHDS8: GitHub retry conflict mapping and cross-user/workspace invisibility', async () => {
      const db = await getDb();
      const admin = await createFrontUser();
      const member = await createFrontUser();
      const outsiderB = await createFrontUser();
      const outsiderC = await createFrontUser();
      const team = await createTeamWorkspaceFixture(admin, member);
      const host = await seedHostFixture(
        db,
        { userId: admin.userId, tenantId: team.tenantId },
        {
          status: 'RUNNING',
          containerId: randomOid(),
          resourceWorkspaceId: team.workspaceId,
        },
      );
      const op = await seedCloudSetupOperation(
        db,
        { userId: admin.userId, tenantId: team.tenantId },
        {
          controllerId: host.controllerId,
          hostId: host.hostId,
          kind: 'githubSetup',
          status: 'FAILED',
          containerId: randomOid(),
          accountId: randomOid(),
          repoFullName: 'owner/repo',
          targetPath: '/home/worker/workspace/owner/repo',
          steps: [
            { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
            { key: 'gitSetup', status: 'FAILED', detail: 'old failure' },
            { key: 'session', status: 'PENDING', detail: null },
          ],
          error: 'old error',
        },
      );
      const runningOp = await seedCloudSetupOperation(
        db,
        { userId: admin.userId, tenantId: team.tenantId },
        {
          controllerId: host.controllerId,
          hostId: host.hostId,
          kind: 'githubSetup',
          status: 'RUNNING',
          containerId: randomOid(),
          accountId: randomOid(),
          repoFullName: 'owner/other',
          targetPath: '/home/worker/workspace/owner/other',
          steps: [{ key: 'workload', status: 'RUNNING', detail: 'Github' }],
        },
      );
      try {
        const conflict = await gqlRaw(
          RETRY_OPERATION,
          { id: op.opId },
          admin.token,
          { 'x-workspace-id': team.workspaceId },
        );
        expect(conflict.errors?.[0]?.message).toBe('该云容器正在执行 Github 项目设置');
        expect(conflict.errors?.[0]?.message).not.toContain('E11000');
        const opAfterConflict = await db
          .collection('cloud_host_setup_operations')
          .findOne({ _id: oid(op.opId) });
        expect(opAfterConflict).toMatchObject({
          status: 'FAILED',
          error: 'old error',
          steps: [
            { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
            { key: 'gitSetup', status: 'FAILED', detail: 'old failure' },
            { key: 'session', status: 'PENDING', detail: null },
          ],
        });
        expect(
          await db.collection('cloud_host_setup_operations').countDocuments({
            controllerId: oid(host.controllerId),
            kind: 'githubSetup',
            status: 'RUNNING',
          }),
        ).toBe(1);

        const foreignB = await gqlRaw(RETRY_OPERATION, { id: op.opId }, outsiderB.token);
        expect(foreignB.errors?.[0]?.message).toBe('Operation not found');
        const globalMember = await gqlRaw(
          RETRY_OPERATION,
          { id: op.opId },
          member.token,
          { 'x-workspace-id': team.globalWorkspaceId },
        );
        expect(globalMember.errors?.[0]?.message).toBe('Operation not found');
        const foreignC = await gqlRaw(RETRY_OPERATION, { id: op.opId }, outsiderC.token);
        expect(foreignC.errors?.[0]?.message).toBe('Operation not found');

        expect(
          await db.collection('cloud_host_setup_operations').findOne({ _id: oid(op.opId) }),
        ).toEqual(opAfterConflict);
        expect(
          await db.collection('cloud_host_setup_operations').findOne({ _id: oid(runningOp.opId) }),
        ).toMatchObject({ status: 'RUNNING' });
        expect(
          await db.collection('cloud_host_setup_operations').countDocuments({
            controllerId: oid(host.controllerId),
            kind: 'githubSetup',
            status: 'RUNNING',
          }),
        ).toBe(1);
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          operationIds: [op.opId, runningOp.opId],
        });
      }
    });

    it('API-CHDS10: failure terminal update keeps SUCCEEDED/SKIPPED steps and fails fast on non-transient 404', async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const host = await seedHostFixture(db, user, {
        status: 'RUNNING',
        containerId: randomOid(),
      });
      const op = await seedCloudSetupOperation(db, user, {
        controllerId: host.controllerId,
        hostId: host.hostId,
        kind: 'githubSetup',
        status: 'FAILED',
        containerId: randomOid(),
        accountId: randomOid(),
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace/owner/repo',
        steps: [
          { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
          { key: 'gitSetup', status: 'FAILED', detail: 'old' },
          { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
        ],
        error: 'old',
      });
      try {
        const startedAt = Date.now();
        const retry = await gqlRaw(RETRY_OPERATION, { id: op.opId }, user.token);
        expect(retry.errors, JSON.stringify(retry.errors)).toBeUndefined();
        expect(retry.data?.retryCloudHostSetupOperation).toMatchObject({
          id: op.opId,
          status: 'RUNNING',
        });

        const converged = await waitFor(
          async () => {
            const res = await gqlRaw<{
              cloudHostSetupOperation: {
                status: string;
                error: string | null;
                steps: Array<{ key: string; status: string; detail: string | null }>;
              };
            }>(CLOUD_HOST_SETUP_OPERATION, { id: op.opId }, user.token);
            const current = res.data?.cloudHostSetupOperation;
            return current && current.status === 'FAILED' ? current : null;
          },
          { label: 'API-CHDS10 operation failed fast', timeoutMs: 10_000, intervalMs: 200 },
        );
        expect(Date.now() - startedAt).toBeLessThan(10_000);
        expect(converged.status).toBe('FAILED');
        expect(converged.error).toBeTruthy();
        expect(converged.error!.length).toBeLessThanOrEqual(512);
        expect(converged.error).not.toMatch(/Authorization|Bearer |token=|stack/i);
        expect(
          converged.steps.find((step) => step.key === 'workload'),
        ).toMatchObject({ status: 'SUCCEEDED', detail: 'Github' });
        expect(
          converged.steps.find((step) => step.key === 'session'),
        ).toMatchObject({ status: 'SKIPPED', detail: '多 Harness 不自动创建会话' });
        expect(
          converged.steps.find((step) => step.key === 'gitSetup'),
        ).toMatchObject({ status: 'FAILED', detail: expect.any(String) });
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          operationIds: [op.opId],
        });
      }
    });

    it('API-CHDS12: existing GraphQL fields, error texts and permission boundaries stay compatible', async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const host = await seedHostFixture(db, userA, {
        status: 'RUNNING',
        containerId: randomOid(),
      });
      const failedOp = await seedCloudSetupOperation(db, userA, {
        controllerId: host.controllerId,
        hostId: host.hostId,
        kind: 'githubSetup',
        status: 'FAILED',
        containerId: randomOid(),
        accountId: randomOid(),
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace/owner/repo',
        steps: [
          { key: 'workload', status: 'PENDING', detail: null },
          { key: 'gitSetup', status: 'FAILED', detail: 'old failure' },
          { key: 'session', status: 'PENDING', detail: null },
        ],
        error: 'old failure',
      });
      const runningOp = await seedCloudSetupOperation(db, userA, {
        controllerId: host.controllerId,
        hostId: host.hostId,
        kind: 'installWorkload',
        status: 'RUNNING',
        containerId: randomOid(),
        workloadId: randomOid(),
        steps: [{ key: 'workload', status: 'RUNNING', detail: 'Github' }],
      });
      try {
        for (const [query, variables] of [
          [CLOUD_HOST_SETUP_OPERATION, { id: failedOp.opId }],
          [RETRY_OPERATION, { id: failedOp.opId }],
        ] as const) {
          const res = await gqlRaw(query, variables);
          expect(res.errors?.[0]?.message).toBe('Not authenticated');
        }

        const unknown = await gqlRaw(RETRY_OPERATION, { id: randomOid() }, userA.token);
        expect(unknown.errors?.[0]?.message).toBe('Operation not found');

        const nonFailed = await gqlRaw(RETRY_OPERATION, { id: runningOp.opId }, userA.token);
        expect(nonFailed.errors?.[0]?.message).toBe('仅失败的操作可以重试');

        const detail = await gqlRaw(CLOUD_HOST_SETUP_OPERATION, { id: failedOp.opId }, userA.token);
        expect(detail.errors, JSON.stringify(detail.errors)).toBeUndefined();
        const operation = detail.data?.cloudHostSetupOperation;
        expect(operation).toMatchObject({
          id: failedOp.opId,
          kind: 'GITHUB_SETUP',
          status: 'FAILED',
          error: 'old failure',
        });
        expect(operation.steps).toEqual([
          { key: 'workload', status: 'PENDING', detail: null },
          { key: 'gitSetup', status: 'FAILED', detail: 'old failure' },
          { key: 'session', status: 'PENDING', detail: null },
        ]);
        expect(typeof operation.createdAt).toBe('string');
        expect(typeof operation.updatedAt).toBe('string');
        expect(operation).toHaveProperty('sessionId', null);

        const invalidRepo = await gqlRaw(
          SETUP_GITHUB_PROJECT,
          {
            input: {
              controllerId: host.controllerId,
              accountId: randomOid(),
              repoFullName: 'not-a-repo',
              targetPath: '/home/worker/workspace',
            },
          },
          userA.token,
        );
        expect(invalidRepo.errors?.[0]?.message).toBe('仓库格式应为 owner/repo');

        const invalidPrefix = await gqlRaw(
          SETUP_GITHUB_PROJECT,
          {
            input: {
              controllerId: host.controllerId,
              accountId: randomOid(),
              repoFullName: 'owner/repo',
              targetPath: 'relative/path',
            },
          },
          userA.token,
        );
        expect(invalidPrefix.errors?.[0]?.message).toBe('前缀地址必须以 / 或 ~ 开头');

        const before = await db
          .collection('cloud_host_setup_operations')
          .findOne({ _id: oid(failedOp.opId) });
        const foreignRetry = await gqlRaw(RETRY_OPERATION, { id: failedOp.opId }, userB.token);
        expect(foreignRetry.errors?.[0]?.message).toBe('Operation not found');
        const foreignDetail = await gqlRaw(
          CLOUD_HOST_SETUP_OPERATION,
          { id: failedOp.opId },
          userB.token,
        );
        expect(foreignDetail.errors).toBeUndefined();
        expect(foreignDetail.data?.cloudHostSetupOperation ?? null).toBeNull();
        expect(
          await db.collection('cloud_host_setup_operations').findOne({ _id: oid(failedOp.opId) }),
        ).toEqual(before);
      } finally {
        await cleanupFixtures(db, {
          hostIds: [host.hostId],
          controllerIds: [host.controllerId],
          workspaceIds: [host.workspaceId],
          operationIds: [failedOp.opId, runningOp.opId],
        });
      }
    });
  },
);

describe.skipIf(!HAS_MONGO)('API-CHDS9 部分唯一索引运行期形态与迁移 050 账本', () => {
  afterAll(async () => {
    await closeMongo();
  });

  it('API-CHDS9: index shape, migration ledger and DB uniqueness combinations', async () => {
    const db = await getDb();
    const indexes = await readIndexes(db, 'cloud_host_setup_operations');
    const target = indexes.find(
      (index) => index.name === 'cloud_host_setup_github_running',
    );
    expect(target).toBeDefined();
    expect(target?.key).toEqual({ controllerId: 1, kind: 1 });
    expect(target?.unique).toBe(true);
    expect(target?.partialFilterExpression).toEqual({
      kind: 'githubSetup',
      status: 'RUNNING',
    });
    expect(indexes.some((index) => index.name === 'controllerId_1_status_1')).toBe(true);
    expect(indexes.some((index) => index.name === 'userId_1_createdAt_-1')).toBe(true);

    const ledger = await readMigrationLedger(
      db,
      '050-cloud-host-setup-github-running-index',
    );
    expect(ledger).toBeTruthy();
    expect(ledger?.executedAt).toBeTruthy();

    const now = new Date();
    const insertedIds: mongoose.Types.ObjectId[] = [];
    const makeDoc = (
      controllerId: mongoose.Types.ObjectId,
      kind: 'githubSetup' | 'installWorkload',
      status: 'RUNNING' | 'SUCCEEDED' | 'FAILED',
    ) => {
      const _id = new mongoose.Types.ObjectId();
      insertedIds.push(_id);
      return {
        _id,
        userId: new mongoose.Types.ObjectId(),
        tenantId: new mongoose.Types.ObjectId(),
        controllerId,
        hostId: new mongoose.Types.ObjectId(),
        kind,
        status,
        steps: [],
        createdAt: now,
        updatedAt: now,
      };
    };
    const controller1 = new mongoose.Types.ObjectId();
    const controller2 = new mongoose.Types.ObjectId();
    try {
      const first = makeDoc(controller1, 'githubSetup', 'RUNNING');
      await db.collection('cloud_host_setup_operations').insertOne(first as never);
      const duplicate = makeDoc(controller1, 'githubSetup', 'RUNNING');
      await expect(
        db.collection('cloud_host_setup_operations').insertOne(duplicate as never),
      ).rejects.toMatchObject({ code: 11000 });

      await expect(
        db
          .collection('cloud_host_setup_operations')
          .insertMany([
            makeDoc(controller1, 'installWorkload', 'RUNNING'),
            makeDoc(controller1, 'installWorkload', 'RUNNING'),
            makeDoc(controller1, 'githubSetup', 'SUCCEEDED'),
            makeDoc(controller2, 'githubSetup', 'RUNNING'),
          ] as never),
      ).resolves.toBeTruthy();
    } finally {
      if (insertedIds.length > 0) {
        await db
          .collection('cloud_host_setup_operations')
          .deleteMany({ _id: { $in: insertedIds } });
      }
    }
  });
});
