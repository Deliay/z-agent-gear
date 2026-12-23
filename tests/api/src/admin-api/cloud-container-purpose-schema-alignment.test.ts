import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  ADMIN_API_BASE,
  ADMIN_GRAPHQL_URL,
  CREATE_WORKING_DIRECTORY,
  HAS_ADMIN,
  HAS_CONTROLLER_API,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  HAS_MONGO,
  HOME_DIR,
  INTERNAL_API_TOKEN,
  STORAGE_ENABLED,
  adminGql,
  cleanupCreatedControllerContainers,
  cleanupFixtures,
  createFrontUser,
  createHarnessContainerForHost,
  createIdleContainer,
  createWorkingDirectory,
  deleteCloudControllerContainer,
  ensureAdminLogin,
  ensureHarnessWorkloadTracked,
  gql,
  gqlError,
  getDb,
  oid,
  personalGlobalWorkspaceId,
  postAgentInternalRaw,
  postAgentInternalWithAuthorization,
  readCloudContainer,
  readIndexes,
  registerFakeController,
  seedCloudContainer,
  seedCloudHost,
  seedCloudStorage,
  seedControllerWithLegacyWorkspace,
  snapshotDoc,
  uniqueSuffix,
  uniqueTag,
  type FrontUser,
} from './cloud-container-purpose-schema-alignment-support.js';

const LIST = `
  query AdminCloudContainers {
    adminCloudContainers {
      id
      name
      status
      purpose
      refId
      createdAt
      connectedAt
      exitedAt
      exitReason
      workloads { id name }
      currentWorkloadName
    }
  }
`;

const LIST_FULL = `
  query AdminCloudContainersFull {
    adminCloudContainers {
      id
      name
      status
      purpose
      refId
      createdAt
      connectedAt
      exitedAt
      exitReason
      workloads { id name }
      currentWorkloadName
      billingAccountId
      billingStartedAt
      installedWorkloads { workloadId name installedAt source }
    }
  }
`;

const CONTROL_PLANE = `
  query AdminCloudContainerControlPlane {
    adminCloudContainerControlPlane { online message }
  }
`;

const START = `
  mutation AdminStartCloudContainer($purpose: CloudContainerPurpose!) {
    adminStartCloudContainer(purpose: $purpose) {
      id
      name
      status
      purpose
      createdAt
      workloads { id name }
      currentWorkloadName
    }
  }
`;

const DESTROY = `
  mutation AdminDestroyCloudContainer($id: ID!) {
    adminDestroyCloudContainer(id: $id)
  }
`;

const MY_CLOUD_HOSTS = `
  query MyCloudHosts {
    myCloudHosts {
      id
      status
      workloadInstalling
      agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes }
      containerId
    }
  }
`;

const CLOUD_HOST = `
  query CloudHost($id: ID!) {
    cloudHost(id: $id) {
      id
      status
      workloadInstalling
      agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes }
      containerId
    }
  }
`;

const ISSUES_LINKAGES = `
  query CloudHostIssuesLinkages($controllerId: ID!) {
    cloudHostIssuesLinkages(controllerId: $controllerId) { id }
  }
`;

const UPGRADE_AGENT_GEAR = `
  mutation UpgradeCloudHostAgentGear($controllerId: ID!) {
    upgradeCloudHostAgentGear(controllerId: $controllerId) { accepted }
  }
`;

const TOGGLE_WORKING_DIRECTORY = `
  mutation ToggleWorkingDirectory($id: ID!) {
    toggleWorkingDirectory(id: $id) { id isEnabled }
  }
`;

const ALLOWED_CONTAINER_STATUSES = [
  'CREATING',
  'CONNECTING',
  'INITIALIZING',
  'ONLINE',
  'EXITED',
  'DESTROYING',
  'FAILED',
];
const ALLOWED_PURPOSES = ['IDLE', 'HARNESS', 'ADMIN_TASK', 'WORKFLOW', 'SESSION'];

function newObjectId(): string {
  return new mongoose.Types.ObjectId().toString();
}

function expectNoLeak(text: string, label: string): void {
  for (const forbidden of [
    'zag_k_cpsa_test_secret',
    'zag_sk_cpsa_test_secret',
    'hostEndpoint',
    'hostKey',
    'modelApiKey',
    'MongoServerError',
    'stack',
    'Authorization',
  ]) {
    expect(text, `${label} 不得包含敏感/内部字段 ${forbidden}`).not.toContain(forbidden);
  }
  if (INTERNAL_API_TOKEN) {
    expect(text, `${label} 不得包含内部令牌`).not.toContain(INTERNAL_API_TOKEN);
  }
}

function canonicalIndexes(
  indexes: Array<{ name?: string; key: Record<string, unknown>; unique?: boolean }>,
): string {
  return JSON.stringify(
    [...indexes]
      .map((index) => ({
        name: index.name ?? '',
        key: index.key,
        unique: index.unique === true,
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  );
}

describe('API-CPSA 容器用途识别与内部数据一致性（Issue #848）', () => {
  it.skipIf(!HAS_MONGO || !HAS_ADMIN || !HAS_CLOUD_CONTROLLER || !HAS_INTERNAL_TOKEN)(
    'API-CPSA1: admin-api 在线列表映射 harness → HARNESS 与 idle → IDLE 回归 (需 MONGODB_URI + ADMIN_API_URL + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const adminToken = await ensureAdminLogin();
      const db = await getDb();
      const user = await createFrontUser();
      const workload = await ensureHarnessWorkloadTracked(db);
      const createdContainerIds: string[] = [];
      try {
        const hostId = newObjectId();
        const hostName = `cpsa-harness-${uniqueSuffix()}`;
        const harness = await createHarnessContainerForHost(db, {
          hostId,
          userId: user.userId,
          tenantId: user.tenantId,
          hostName,
          harnessTypes: ['opencode'],
          workloadId: workload.id,
        });
        createdContainerIds.push(harness.id);
        const idle = await createIdleContainer();
        createdContainerIds.push(idle.id);

        const listBody = await adminGql<{ adminCloudContainers: any[] }>(
          LIST,
          undefined,
          adminToken,
        );
        expect(listBody.errors, JSON.stringify(listBody.errors)).toBeUndefined();
        const rows = listBody.data!.adminCloudContainers;
        expect(Array.isArray(rows)).toBe(true);

        const harnessRow = rows.find((row) => row.id === harness.id);
        expect(harnessRow, 'adminCloudContainers 应包含刚创建的 harness 容器').toBeTruthy();
        expect(harnessRow.purpose).toBe('HARNESS');
        expect(harnessRow.name).toBe(harness.name);
        expect(ALLOWED_CONTAINER_STATUSES).toContain(harnessRow.status);
        expect(Array.isArray(harnessRow.workloads)).toBe(true);
        expect(harnessRow).toHaveProperty('currentWorkloadName');

        const idleRow = rows.find((row) => row.id === idle.id);
        expect(idleRow, 'adminCloudContainers 应包含刚创建的 idle 容器').toBeTruthy();
        expect(idleRow.purpose).toBe('IDLE');
        expect(idleRow.name).toBe(idle.name);

        const cpBody = await adminGql<{
          adminCloudContainerControlPlane: { online: boolean; message: string | null };
        }>(CONTROL_PLANE, undefined, adminToken);
        expect(cpBody.errors, JSON.stringify(cpBody.errors)).toBeUndefined();
        expect(cpBody.data!.adminCloudContainerControlPlane).toEqual({
          online: true,
          message: null,
        });

        const raw = JSON.stringify(listBody);
        expectNoLeak(raw, 'API-CPSA1');
        expect(raw).not.toContain('secrets');
      } finally {
        await cleanupCreatedControllerContainers(createdContainerIds);
        await cleanupFixtures(db, {
          containerIds: createdContainerIds,
          workloadIds: workload.created ? [workload.id] : [],
        });
      }
    },
  );

  it.skipIf(!HAS_MONGO || !HAS_ADMIN || !HAS_CLOUD_CONTROLLER || !HAS_INTERNAL_TOKEN)(
    'API-CPSA2: GraphQL 枚举含 HARNESS、adminStartCloudContainer 仍仅允许 IDLE 且匿名守卫 (需 MONGODB_URI + ADMIN_API_URL + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const adminToken = await ensureAdminLogin();
      const db = await getDb();
      const countBefore = await db.collection('cloudcontainers').countDocuments({});
      let startedId: string | null = null;
      try {
        for (const purpose of ['HARNESS', 'WORKFLOW']) {
          const body = await adminGql<any>(START, { purpose }, adminToken);
          expect(body.errors, `${purpose} 应返回业务错误`).toBeTruthy();
          expect(body.errors!.length).toBeGreaterThan(0);
          expect(body.errors![0].message).toBe('该任务类型暂未开放');
          expect(body.errors![0].message).not.toContain('Variable');
          expect(body.errors![0].message).not.toContain('Unknown enum value');
          expect(body.data?.adminStartCloudContainer ?? null).toBeNull();
        }
        expect(await db.collection('cloudcontainers').countDocuments({})).toBe(countBefore);

        const idleStart = await adminGql<any>(START, { purpose: 'IDLE' }, adminToken);
        expect(idleStart.errors, JSON.stringify(idleStart.errors)).toBeUndefined();
        const started = idleStart.data!.adminStartCloudContainer;
        expect(started.purpose).toBe('IDLE');
        expect(typeof started.id).toBe('string');
        expect(started.id.length).toBeGreaterThan(0);
        startedId = started.id;

        const countWithIdle = await db.collection('cloudcontainers').countDocuments({});

        const anonList = await adminGql(LIST);
        expect(anonList.errors?.[0].message).toBe('Not authenticated');
        const anonStart = await adminGql(START, { purpose: 'HARNESS' });
        expect(anonStart.errors?.[0].message).toBe('Not authenticated');
        expect(await db.collection('cloudcontainers').countDocuments({})).toBe(countWithIdle);
      } finally {
        if (startedId) {
          await adminGql(DESTROY, { id: startedId }, adminToken).catch(() => undefined);
          await deleteCloudControllerContainer(startedId).catch(() => undefined);
        }
        await cleanupFixtures(db, { containerIds: startedId ? [startedId] : [] });
      }
    },
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER || !HAS_INTERNAL_TOKEN)(
    'API-CPSA3: cloudcontainers 索引形态稳定且只读镜像读取 agentGearVersion/workloadInstalling 不修改文档 (需 MONGODB_URI + API_URL + CLOUD_CONTROLLER_URL + CLOUD_CONTROLLER_INTERNAL_TOKEN)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const indexesBefore = await readIndexes(db, 'cloudcontainers');
      const expectedIndexNames = [
        '_id_',
        'cloud_container_archive_callback',
        'cloud_container_archive_inflight',
        'cloud_container_archive_start',
        'cloud_container_host_created',
        'cloud_container_status_updated',
        'hostId_1',
        'name_1',
        'status_1',
        'storageId_1',
        'tenantId_1',
        'workspaceId_1',
      ];
      expect(indexesBefore.map((index) => index.name).sort()).toEqual(expectedIndexNames);
      const nameIndex = indexesBefore.find((index) => index.name === 'name_1');
      expect(nameIndex?.unique).toBe(true);
      for (const index of indexesBefore) {
        if (index.name !== '_id_' && index.name !== 'name_1') {
          expect(index.unique === true, `${index.name} 不得为唯一索引`).toBe(false);
        }
        expect(
          Object.keys(index.key).some((key) => key.includes('workloadIds')),
          '不存在 workloadIds 索引',
        ).toBe(false);
      }
      const signatures = indexesBefore.map((index) => JSON.stringify(index.key));
      expect(new Set(signatures).size).toBe(signatures.length);

      const fixture = await seedControllerWithLegacyWorkspace(db, user);
      const pgws = await personalGlobalWorkspaceId(db, user.userId);
      const hRunId = newObjectId();
      const hStartId = newObjectId();
      const cRunId = newObjectId();
      const cStartId = newObjectId();
      const extraOldId = newObjectId();
      const workloadA = newObjectId();
      const workloadB = newObjectId();
      const now = new Date();

      const cleanupIds: string[] = [cRunId, cStartId, extraOldId];
      try {
        await seedCloudHost(db, user, {
          _id: hRunId,
          status: 'RUNNING',
          controllerId: fixture.controllerId,
          keyId: fixture.keyId,
          workspaceId: fixture.workspaceId,
          workingDirectoryId: fixture.workspaceId,
          containerId: cRunId,
          createDefaultSession: false,
          resourceWorkspaceId: String(pgws),
        });
        await seedCloudHost(db, user, {
          _id: hStartId,
          status: 'STARTING',
          controllerId: fixture.controllerId,
          keyId: fixture.keyId,
          workspaceId: fixture.workspaceId,
          workingDirectoryId: fixture.workspaceId,
          containerId: cStartId,
          createDefaultSession: false,
          resourceWorkspaceId: String(pgws),
        });

        await seedCloudContainer(db, {
          _id: cRunId,
          name: `cpsa-run-${uniqueSuffix()}`,
          hostId: hRunId,
          purpose: 'harness',
          status: 'online',
          agentGearVersion: '2.30.0',
          mustFailure: false,
          workloadIds: [workloadA, workloadB],
          workloadPlan: [
            { workloadId: workloadA, params: {}, implicit: false, required: true },
            { workloadId: workloadB, params: { mode: 'fast' }, implicit: true, required: false },
          ],
          currentWorkloadName: null,
          userId: user.userId,
          tenantId: user.tenantId,
          workspaceId: fixture.workspaceId,
          createdAt: new Date(now.getTime() - 3000),
          updatedAt: now,
        });
        await seedCloudContainer(db, {
          _id: cStartId,
          name: `cpsa-start-new-${uniqueSuffix()}`,
          hostId: hStartId,
          purpose: 'harness',
          status: 'initializing',
          agentGearVersion: null,
          mustFailure: false,
          currentWorkloadName: 'init-new',
          userId: user.userId,
          tenantId: user.tenantId,
          workspaceId: fixture.workspaceId,
          createdAt: now,
          updatedAt: now,
        });
        await seedCloudContainer(db, {
          _id: extraOldId,
          name: `cpsa-start-old-${uniqueSuffix()}`,
          hostId: hStartId,
          purpose: 'harness',
          status: 'initializing',
          agentGearVersion: null,
          mustFailure: false,
          currentWorkloadName: 'init-old',
          userId: user.userId,
          tenantId: user.tenantId,
          workspaceId: fixture.workspaceId,
          createdAt: new Date(now.getTime() - 60_000),
          updatedAt: new Date(now.getTime() - 60_000),
        });

        const snapshotBefore = {
          cRun: snapshotDoc(await readCloudContainer(db, cRunId)),
          cStart: snapshotDoc(await readCloudContainer(db, cStartId)),
          extraOld: snapshotDoc(await readCloudContainer(db, extraOldId)),
        };
        expect(snapshotBefore.cRun).toBeTruthy();
        expect(snapshotBefore.cStart).toBeTruthy();
        expect(snapshotBefore.extraOld).toBeTruthy();

        const myBody = await gql<{ myCloudHosts: any[] }>(MY_CLOUD_HOSTS, undefined, user.token);
        const hosts = myBody.myCloudHosts;
        const runHost = hosts.find((host) => host.id === hRunId);
        const startHost = hosts.find((host) => host.id === hStartId);
        expect(runHost, 'myCloudHosts 应包含 RUNNING 主机').toBeTruthy();
        expect(startHost, 'myCloudHosts 应包含 STARTING 主机').toBeTruthy();

        expect(runHost.status).toBe('RUNNING');
        expect(runHost.containerId).toBe(cRunId);
        expect(runHost.workloadInstalling).toBeNull();
        expect(runHost.agentGearVersion.currentVersion).toBe('2.30.0');

        expect(startHost.status).toBe('STARTING');
        expect(startHost.containerId).toBe(cStartId);
        expect(startHost.workloadInstalling).toBe('init-new');
        const startVersion = startHost.agentGearVersion?.currentVersion;
        expect(startVersion === null || typeof startVersion === 'string').toBe(true);

        const oneBody = await gql<{ cloudHost: any }>(
          CLOUD_HOST,
          { id: hStartId },
          user.token,
        );
        expect(oneBody.cloudHost?.workloadInstalling).toBe('init-new');

        expect(snapshotDoc(await readCloudContainer(db, cRunId))).toEqual(snapshotBefore.cRun);
        expect(snapshotDoc(await readCloudContainer(db, cStartId))).toEqual(snapshotBefore.cStart);
        expect(snapshotDoc(await readCloudContainer(db, extraOldId))).toEqual(snapshotBefore.extraOld);

        const indexesAfter = await readIndexes(db, 'cloudcontainers');
        expect(canonicalIndexes(indexesAfter)).toBe(canonicalIndexes(indexesBefore));
      } finally {
        await cleanupFixtures(db, {
          hostIds: [hRunId, hStartId],
          controllerIds: [fixture.controllerId],
          controllerWorkspaceIds: [fixture.workspaceId],
          containerIds: cleanupIds,
        });
      }
    },
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN)(
    'API-CPSA4: 云容器内部回调 ready/terminal 统一 Bearer 鉴权且合法 token 保持幂等 (需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedControllerWithLegacyWorkspace(db, user);
      const hostId = newObjectId();
      const hostSnapshotBefore = await (async () => {
        await seedCloudHost(db, user, {
          _id: hostId,
          status: 'STARTING',
          controllerId: fixture.controllerId,
          keyId: fixture.keyId,
          workspaceId: fixture.workspaceId,
          workingDirectoryId: fixture.workspaceId,
          containerId: newObjectId(),
          createDefaultSession: true,
          harnessTypes: ['OPENCODE'],
          harnessKeys: ['opencode'],
        });
        return snapshotDoc(
          await db.collection('cloudhosts').findOne({ _id: oid(hostId) }),
        );
      })();
      const controllerOid = oid(fixture.controllerId);
      try {
        const sessionsBefore = await db
          .collection('sessions')
          .countDocuments({ controllerId: controllerOid });

        const readyPath = `/internal/cloud-hosts/${hostId}/ready`;
        const terminalPath = `/internal/cloud-hosts/${hostId}/terminal`;
        const unauthorizedCalls: Array<{ label: string; response: Response }> = [];
        unauthorizedCalls.push({
          label: 'ready missing',
          response: await postAgentInternalWithAuthorization(readyPath),
        });
        unauthorizedCalls.push({
          label: 'ready wrong',
          response: await postAgentInternalRaw(readyPath, undefined, 'wrong-token'),
        });
        unauthorizedCalls.push({
          label: 'ready empty bearer',
          response: await postAgentInternalWithAuthorization(readyPath, 'Bearer '),
        });
        unauthorizedCalls.push({
          label: 'terminal missing',
          response: await postAgentInternalWithAuthorization(terminalPath, undefined, {
            status: 'stopped',
          }),
        });
        unauthorizedCalls.push({
          label: 'terminal wrong',
          response: await postAgentInternalRaw(
            terminalPath,
            { status: 'stopped' },
            'wrong-token',
          ),
        });
        unauthorizedCalls.push({
          label: 'terminal empty bearer',
          response: await postAgentInternalWithAuthorization(terminalPath, 'Bearer ', {
            status: 'stopped',
          }),
        });

        for (const call of unauthorizedCalls) {
          expect(call.response.status, call.label).toBe(401);
          expect(await call.response.json(), call.label).toEqual({ error: 'UNAUTHORIZED' });
        }

        expect(
          snapshotDoc(await db.collection('cloudhosts').findOne({ _id: oid(hostId) })),
        ).toEqual(hostSnapshotBefore);
        expect(
          await db.collection('sessions').countDocuments({ controllerId: controllerOid }),
        ).toBe(sessionsBefore);

        const ready = await postAgentInternalRaw(readyPath, undefined, INTERNAL_API_TOKEN);
        expect(ready.status).toBe(200);
        const hostAfterReady = await db
          .collection('cloudhosts')
          .findOne({ _id: oid(hostId) });
        expect(hostAfterReady?.status).toBe('RUNNING');
        expect(hostAfterReady?.readyAt).toBeTruthy();
        expect(hostAfterReady?.defaultSessionId).toBeTruthy();
        expect(
          await db.collection('sessions').countDocuments({ controllerId: controllerOid }),
        ).toBe(1);
        const defaultSessionId = String(hostAfterReady?.defaultSessionId);

        const readyAgain = await postAgentInternalRaw(
          readyPath,
          undefined,
          INTERNAL_API_TOKEN,
        );
        expect(readyAgain.status).toBe(200);
        expect(
          await db.collection('sessions').countDocuments({ controllerId: controllerOid }),
        ).toBe(1);
        const hostAfterAgain = await db
          .collection('cloudhosts')
          .findOne({ _id: oid(hostId) });
        expect(String(hostAfterAgain?.defaultSessionId)).toBe(defaultSessionId);
      } finally {
        await cleanupFixtures(db, {
          hostIds: [hostId],
          controllerIds: [fixture.controllerId],
          controllerWorkspaceIds: [fixture.workspaceId],
        });
      }
    },
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN || !STORAGE_ENABLED)(
    'API-CPSA5: 云存储内部回调 archives/usage/restores 统一鉴权与既有 400/404 语义 (需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const storageId = await seedCloudStorage(db, user, {
        name: `cpsa-storage-${uniqueSuffix()}`,
        sizeGi: 10,
        status: 'ATTACHED',
      });
      const storageBefore = snapshotDoc(
        await db.collection('cloudstorages').findOne({ _id: oid(storageId) }),
      );
      try {
        const bodies: Record<string, Record<string, unknown>> = {
          archives: { archiveId: 'a1', status: 'RUNNING' },
          usage: { usageBytes: 1 },
          restores: { operationId: 'op-1', status: 'RUNNING' },
        };
        for (const [endpoint, body] of Object.entries(bodies)) {
          const path = `/internal/cloud-storages/${storageId}/${endpoint}`;
          const missing = await postAgentInternalWithAuthorization(path, undefined, body);
          expect(missing.status, `${endpoint} missing token`).toBe(401);
          expect(await missing.json()).toEqual({ error: 'UNAUTHORIZED' });
          const wrong = await postAgentInternalRaw(path, body, 'wrong-token');
          expect(wrong.status, `${endpoint} wrong token`).toBe(401);
          expect(await wrong.json()).toEqual({ error: 'UNAUTHORIZED' });
          const empty = await postAgentInternalWithAuthorization(path, 'Bearer ', body);
          expect(empty.status, `${endpoint} empty bearer`).toBe(401);
          expect(await empty.json()).toEqual({ error: 'UNAUTHORIZED' });
        }
        expect(
          snapshotDoc(await db.collection('cloudstorages').findOne({ _id: oid(storageId) })),
        ).toEqual(storageBefore);

        const invalidCases: Array<[string, Record<string, unknown>]> = [
          ['archives', { status: 'RUNNING' }],
          ['usage', { usageBytes: -1 }],
          ['restores', { operationId: 'op-1', status: 'DONE' }],
        ];
        for (const [endpoint, body] of invalidCases) {
          const response = await postAgentInternalRaw(
            `/internal/cloud-storages/${storageId}/${endpoint}`,
            body,
            INTERNAL_API_TOKEN,
          );
          expect(response.status, `${endpoint} invalid body`).toBe(400);
          expect(await response.json()).toEqual({ error: 'INVALID_BODY' });
        }

        const missingStorage = await postAgentInternalRaw(
          `/internal/cloud-storages/${newObjectId()}/usage`,
          { usageBytes: 1 },
          INTERNAL_API_TOKEN,
        );
        expect(missingStorage.status).toBe(404);
        expect(await missingStorage.json()).toEqual({ error: 'NOT_FOUND' });

        expect(
          snapshotDoc(await db.collection('cloudstorages').findOne({ _id: oid(storageId) })),
        ).toEqual(storageBefore);
      } finally {
        await cleanupFixtures(db, { storageIds: [storageId] });
      }
    },
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN)(
    'API-CPSA6: 双鉴权端点 github-credential/commit-identity 服务令牌路径与拒绝语义回归 (需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fixture = await seedControllerWithLegacyWorkspace(db, user);
      const hostId = newObjectId();
      try {
        await seedCloudHost(db, user, {
          _id: hostId,
          status: 'RUNNING',
          controllerId: fixture.controllerId,
          keyId: fixture.keyId,
          workspaceId: fixture.workspaceId,
          workingDirectoryId: fixture.workspaceId,
          containerId: newObjectId(),
          createDefaultSession: false,
        });
        const controllerId = fixture.controllerId;
        const commitPath = `/internal/cloud-hosts/${controllerId}/commit-identity`;
        const credentialPath = `/internal/cloud-hosts/${controllerId}/github-credential`;

        for (const [label, response] of [
          ['commit missing', await postAgentInternalWithAuthorization(commitPath)],
          ['commit wrong', await postAgentInternalRaw(commitPath, undefined, 'wrong-token')],
          ['credential missing', await postAgentInternalWithAuthorization(credentialPath)],
          ['credential wrong', await postAgentInternalRaw(credentialPath, undefined, 'wrong-token')],
        ] as Array<[string, Response]>) {
          expect(response.status, label).toBe(401);
          const body = await response.json();
          expect(body, label).toEqual({ error: 'UNAUTHORIZED' });
          expect(JSON.stringify(body), label).not.toContain('wrong-token');
        }

        const commitAllowed = await postAgentInternalRaw(
          commitPath,
          undefined,
          INTERNAL_API_TOKEN,
        );
        expect(commitAllowed.status).toBe(200);
        const commitBody = (await commitAllowed.json()) as Record<string, unknown>;
        expect(['agent_only', 'unset']).toContain(commitBody.mode);
        if (commitBody.mode === 'unset') {
          expect(commitBody).toEqual({ mode: 'unset' });
        } else {
          expect(Object.keys(commitBody).sort()).toEqual(['email', 'mode', 'name']);
          expect(String(commitBody.name)).toContain('[bot]');
          expect(String(commitBody.email)).toContain('[bot]@');
        }
        expect(commitBody).not.toHaveProperty('customName');
        expect(commitBody).not.toHaveProperty('customEmail');
        expect(JSON.stringify(commitBody)).not.toContain('secret');

        const credentialAllowed = await postAgentInternalRaw(
          credentialPath,
          undefined,
          INTERNAL_API_TOKEN,
        );
        expect(credentialAllowed.status).toBe(404);
        expect(await credentialAllowed.json()).toEqual({ error: 'NO_BINDING' });

        const unknownController = newObjectId();
        const unknownResponse = await postAgentInternalRaw(
          `/internal/cloud-hosts/${unknownController}/github-credential`,
          undefined,
          INTERNAL_API_TOKEN,
        );
        expect(unknownResponse.status).toBe(404);
        expect(await unknownResponse.json()).toEqual({ error: 'NOT_FOUND' });
      } finally {
        await cleanupFixtures(db, {
          hostIds: [hostId],
          controllerIds: [fixture.controllerId],
          controllerWorkspaceIds: [fixture.workspaceId],
        });
      }
    },
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN || !HAS_CONTROLLER_API)(
    'API-CPSA7: 公开错误白名单大小写变体原样透传且工作目录错误码保持不变 (需 MONGODB_URI + API_URL + INTERNAL_API_TOKEN + CONTROLLER_API_URL)',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const fake = await registerFakeController(user.token, uniqueTag('cpsa7'));
      try {
        const lowerCaseError = await gqlError(
          ISSUES_LINKAGES,
          { controllerId: newObjectId() },
          user.token,
        );
        expect(lowerCaseError.message).toBe('cloud host not found');
        expect(lowerCaseError.code).toBeUndefined();

        const upperCaseError = await gqlError(
          UPGRADE_AGENT_GEAR,
          { controllerId: newObjectId() },
          user.token,
        );
        expect(upperCaseError.message).toBe('Cloud host not found');
        expect(upperCaseError.code).toBeUndefined();

        const path = `${HOME_DIR}/cpsa7-${uniqueSuffix()}`;
        const created = await createWorkingDirectory(user.token, fake.controllerId, path);
        expect(created.id).toBeTruthy();
        const countBeforeDup = await db.collection('workingdirectories').countDocuments({
          controllerId: oid(fake.controllerId),
        });
        const duplicate = await gqlError(
          CREATE_WORKING_DIRECTORY,
          { input: { controllerId: fake.controllerId, path } },
          user.token,
        );
        expect(duplicate.message).toBe('Working directory already exists');
        expect(duplicate.code).toBe('WORKING_DIRECTORY_ALREADY_EXISTS');
        expect(
          await db.collection('workingdirectories').countDocuments({
            controllerId: oid(fake.controllerId),
          }),
        ).toBe(countBeforeDup);

        const missingDirectory = await gqlError(
          TOGGLE_WORKING_DIRECTORY,
          { id: newObjectId() },
          user.token,
        );
        expect(missingDirectory.message).toBe('Working directory not found');
        expect(missingDirectory.code).toBe('WORKING_DIRECTORY_NOT_FOUND');

        const errorPayload = JSON.stringify([
          lowerCaseError.errors,
          upperCaseError.errors,
          duplicate.errors,
          missingDirectory.errors,
        ]);
        expectNoLeak(errorPayload, 'API-CPSA7');
      } finally {
        fake.stop();
        await cleanupFixtures(db, {
          controllerIds: [fake.controllerId],
          workingDirectoryControllerIds: [fake.controllerId],
        });
      }
    },
  );

  it.skipIf(!HAS_MONGO || !HAS_ADMIN || !HAS_INTERNAL_TOKEN)(
    'API-CPSA8: 鉴权守卫、契约完整字段与内部端点既有 404/400 语义回归 (需 MONGODB_URI + API_URL + ADMIN_API_URL + INTERNAL_API_TOKEN)',
    async () => {
      expect(ADMIN_GRAPHQL_URL).toBeTruthy();
      expect(ADMIN_API_BASE).toBeTruthy();
      const adminToken = await ensureAdminLogin();
      const db = await getDb();
      const user: FrontUser = await createFrontUser();
      const fixture = await seedControllerWithLegacyWorkspace(db, user);
      const hostId = newObjectId();
      const containerCountBefore = await db.collection('cloudcontainers').countDocuments({});
      const hostCountBefore = await db.collection('cloudhosts').countDocuments({});
      try {
        const adminListAnon = await adminGql(LIST);
        expect(adminListAnon.errors?.[0].message).toBe('Not authenticated');
        const adminCpAnon = await adminGql(CONTROL_PLANE);
        expect(adminCpAnon.errors?.[0].message).toBe('Not authenticated');
        const adminStartAnon = await adminGql(START, { purpose: 'HARNESS' });
        expect(adminStartAnon.errors?.[0].message).toBe('Not authenticated');

        const agentHostsAnon = await gqlError(`query { myCloudHosts { id } }`);
        expect(agentHostsAnon.message).toBe('Not authenticated');
        const agentHostAnon = await gqlError(CLOUD_HOST, { id: newObjectId() });
        expect(agentHostAnon.message).toBe('Not authenticated');

        expect(await db.collection('cloudcontainers').countDocuments({})).toBe(containerCountBefore);
        expect(await db.collection('cloudhosts').countDocuments({})).toBe(hostCountBefore);

        const fullResponse = await adminGql<{ adminCloudContainers: any[] }>(
          LIST_FULL,
          undefined,
          adminToken,
        );
        expect(fullResponse.errors, JSON.stringify(fullResponse.errors)).toBeUndefined();
        const containers = fullResponse.data!.adminCloudContainers;
        expect(Array.isArray(containers)).toBe(true);
        for (const container of containers) {
          expect(ALLOWED_PURPOSES).toContain(container.purpose);
          expect(ALLOWED_CONTAINER_STATUSES).toContain(container.status);
          expect(container).toHaveProperty('installedWorkloads');
          expect(container).toHaveProperty('workloads');
        }
        const fullRaw = JSON.stringify(fullResponse);
        expect(fullRaw).not.toContain('Cannot query field');
        expectNoLeak(fullRaw, 'API-CPSA8');

        const unknownHostId = newObjectId();
        const unknownReady = await postAgentInternalRaw(
          `/internal/cloud-hosts/${unknownHostId}/ready`,
          undefined,
          INTERNAL_API_TOKEN,
        );
        expect(unknownReady.status).toBe(404);
        expect(await unknownReady.json()).toEqual({ error: 'NOT_FOUND' });

        const unknownTerminal = await postAgentInternalRaw(
          `/internal/cloud-hosts/${unknownHostId}/terminal`,
          { status: 'running' },
          INTERNAL_API_TOKEN,
        );
        expect(unknownTerminal.status).toBe(404);
        expect(await unknownTerminal.json()).toEqual({ error: 'NOT_FOUND' });

        await seedCloudHost(db, user, {
          _id: hostId,
          status: 'STARTING',
          controllerId: fixture.controllerId,
          keyId: fixture.keyId,
          workspaceId: fixture.workspaceId,
          workingDirectoryId: fixture.workspaceId,
          containerId: newObjectId(),
          createDefaultSession: false,
        });
        const hostBefore = snapshotDoc(
          await db.collection('cloudhosts').findOne({ _id: oid(hostId) }),
        );
        const invalidTerminal = await postAgentInternalRaw(
          `/internal/cloud-hosts/${hostId}/terminal`,
          { status: 'running' },
          INTERNAL_API_TOKEN,
        );
        expect(invalidTerminal.status).toBe(400);
        expect(await invalidTerminal.json()).toEqual({ error: 'INVALID_BODY' });
        expect(
          snapshotDoc(await db.collection('cloudhosts').findOne({ _id: oid(hostId) })),
        ).toEqual(hostBefore);

        const invalidArchive = await postAgentInternalRaw(
          `/internal/cloud-storages/${newObjectId()}/archives`,
          { status: 'RUNNING' },
          INTERNAL_API_TOKEN,
        );
        expect(invalidArchive.status).toBe(400);
        expect(await invalidArchive.json()).toEqual({ error: 'INVALID_BODY' });
      } finally {
        await cleanupFixtures(db, {
          hostIds: [hostId],
          controllerIds: [fixture.controllerId],
          controllerWorkspaceIds: [fixture.workspaceId],
        });
      }
    },
  );
});
