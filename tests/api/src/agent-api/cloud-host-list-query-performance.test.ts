import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import {
  CLOUD_CONTROLLER_INTERNAL_TOKEN,
  CLOUD_CONTROLLER_URL,
  HAS_CLOUD_CONTROLLER,
  HAS_INTERNAL_TOKEN,
  HAS_MONGO,
  HAS_REDIS,
  STORAGE_ENABLED,
  archiveCallback,
  createCustomModel,
  createFrontUser,
  createHarnessContainer,
  createMockModelServer,
  createProvider,
  createTeamWorkspaceFixture,
  deleteCloudHostSpec,
  deleteContainer,
  deleteCustomModel,
  deleteProvider,
  ensureHarnessWorkload,
  fundFrontUser,
  getDb,
  gql,
  gqlError,
  markCloudStorageOperationsSucceeded,
  personalGlobalWorkspaceId,
  readContainerSecret,
  readIndexes,
  redisDel,
  redisGet,
  redisSetWithTtl,
  redisTtl,
  restoreCallback,
  seedCloudContainer,
  seedCloudHost,
  seedCloudHostSpec,
  seedCloudStorage,
  seedController,
  seedSession,
  seedWorkingDirectory,
  uniqueSuffix,
  waitFor,
  type FrontUser,
} from './cloud-host-list-query-performance-support.js';

const CLOUD_HOST_FIELDS = `
  id name controllerId status harnessTypes harnessKeys defaultSessionId activeSessionCount
  containerId createdAt readyAt stoppedAt failureReason deletedAt workingDirectoryId
  hasDefaultWorkingDirectory defaultWorkspace hasDefaultWorkspace defaultWorkingDirectory
  workloadInstalling
  storage { id name sizeGi status usageBytes hourlyCredits }
  storageRestoring
  spec { id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits }
  agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes }
`;
const MY_CLOUD_HOSTS = `query { myCloudHosts { ${CLOUD_HOST_FIELDS} } }`;
const CLOUD_HOST_QUERY = `query CloudHost($id: ID!) { cloudHost(id: $id) { ${CLOUD_HOST_FIELDS} } }`;
const CONTROLLERS_QUERY = `query { controllers { id name type status cloudHost { ${CLOUD_HOST_FIELDS} } } }`;
const STOP_IMPACT_QUERY = `query StopImpact($id: ID!) { cloudHostStopImpact(id: $id) { activeSessionCount sessionsWillBeLost } }`;

const DEFAULT_WORKSPACE = process.env.CLOUD_HOST_DEFAULT_WORKSPACE || '/home/worker/workspace';

function oidString(): string {
  return new mongoose.Types.ObjectId().toString();
}

async function cleanupByIds(
  db: mongoose.mongo.Db,
  ids: Record<string, string[]>,
): Promise<void> {
  for (const [collection, rawIds] of Object.entries(ids)) {
    const unique = [...new Set(rawIds.filter(Boolean))];
    if (unique.length === 0) continue;
    await db.collection(collection).deleteMany({
      _id: { $in: unique.map((id) => new mongoose.Types.ObjectId(id)) },
    });
  }
}

function track(ids: Record<string, string[]>, collection: string, id: string): void {
  (ids[collection] ??= []).push(id);
}

describe('API-CHLP1 云容器列表 30 台完整字段、排序与软删', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CHLP1: 30 台完整字段、createdAt 倒序、软删过滤与字段一致性',
    async () => {
      const db = await getDb();
      const user = await createFrontUser();
      const suffix = uniqueSuffix();
      const pgws = await personalGlobalWorkspaceId(db, user.userId);
      const ids: Record<string, string[]> = {};
      const base = Date.now() - 120_000;
      const seeded: Array<{
        name: string;
        index: number;
        status: string;
        controllerId: string;
        workingDirectoryId: string;
        workingDirectoryPath: string;
        storageId: string;
        storageName: string;
        storageUsage: number;
        storageHasArchive: boolean;
        containerId: string;
        activeCount: number;
        workloadInstalling: string | null;
        createdAt: Date;
      }> = [];
      try {
        for (let i = 0; i < 30; i += 1) {
          const controllerId = oidString();
          const workingDirectoryPath = `/work/chlp1-${suffix}-${i}`;
          const workingDirectoryId = await seedWorkingDirectory(db, user, {
            controllerId,
            path: workingDirectoryPath,
          });
          track(ids, 'workingdirectories', workingDirectoryId);
          const status = (['RUNNING', 'STARTING', 'STOPPED', 'FAILED'] as const)[i % 4];
          const activeCount = i % 3;
          const storageStatus = i % 2 === 0 ? 'IDLE' : 'ARCHIVED';
          const storageName = `chlp1-s-${suffix}-${i}`;
          const archive = {
            archiveId: `archive-${i}`,
            status: 'SUCCEEDED',
            fileName: `archive-${i}.tar.gz2`,
            path: `/archive/${pgws}/${oidString()}/archive-${i}.tar.gz2`,
            usageBytes: 2048 + i,
          };
          const storageId = await seedCloudStorage(db, user, {
            name: storageName,
            sizeGi: 10,
            status: storageStatus,
            usageBytes: 100 + i,
            resourceWorkspaceId: pgws,
            currentArchive: storageStatus === 'ARCHIVED' ? archive : null,
          });
          track(ids, 'cloudstorages', storageId);
          const hostId = oidString();
          const containerId = oidString();
          const createdAt = new Date(base + i * 1000);
          const hostName = `chlp1-host-${suffix}-${i}`;
          await seedCloudHost(db, user, {
            _id: hostId,
            controllerId,
            status,
            workingDirectoryId,
            storageId,
            containerId,
            name: hostName,
            specId: `spec-${suffix}`,
            specName: '4C 8G 20G',
            specCpu: 4,
            specMemoryGi: 8,
            specEphemeralStorageGi: 20,
            createdAt,
            updatedAt: createdAt,
          });
          track(ids, 'cloudhosts', hostId);
          const workloadName = `wl-installing-${i}`;
          await seedCloudContainer(db, {
            _id: containerId,
            hostId,
            status: status === 'STARTING' ? 'initializing' : 'online',
            agentGearVersion: '2.19.0',
            currentWorkloadName: status === 'STARTING' ? workloadName : null,
            createdAt: new Date(base + i * 1000 + 500),
          });
          track(ids, 'cloudcontainers', containerId);
          for (let s = 0; s < activeCount; s += 1) {
            track(
              ids,
              'sessions',
              await seedSession(db, user, {
                controllerId,
                status: s === 0 ? 'idling' : 'running',
                workspaceId: pgws,
              }),
            );
          }
          track(
            ids,
            'sessions',
            await seedSession(db, user, {
              controllerId,
              status: 'ended',
              workspaceId: pgws,
            }),
          );
          seeded.push({
            name: hostName,
            index: i,
            status,
            controllerId,
            workingDirectoryId,
            workingDirectoryPath,
            storageId,
            storageName,
            storageUsage: 100 + i,
            storageHasArchive: storageStatus === 'ARCHIVED',
            containerId,
            activeCount,
            workloadInstalling: status === 'STARTING' ? workloadName : null,
            createdAt,
          });
        }
        const deletedId = await seedCloudHost(db, user, {
          controllerId: oidString(),
          status: 'STOPPED',
          name: `chlp1-deleted-${suffix}`,
          deletedAt: new Date(),
          resourceWorkspaceId: pgws,
        });
        track(ids, 'cloudhosts', deletedId);

        const data = await gql<any>(MY_CLOUD_HOSTS, undefined, user.token);
        const hosts = data.myCloudHosts as any[];
        expect(hosts).toHaveLength(30);
        expect(hosts.some((h) => h.id === deletedId)).toBe(false);
        const expectedOrder = [...seeded]
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((item) => item.name);
        expect(hosts.map((h) => h.name)).toEqual(expectedOrder);
        const byName = new Map(seeded.map((item) => [item.name, item]));
        for (const host of hosts) {
          const expected = byName.get(host.name)!;
          expect(host).toMatchObject({
            controllerId: expected.controllerId,
            status: expected.status,
            harnessTypes: ['OPENCODE'],
            harnessKeys: ['opencode'],
            containerId: expected.containerId,
            activeSessionCount: expected.activeCount,
            workingDirectoryId: expected.workingDirectoryId,
            hasDefaultWorkingDirectory: true,
            hasDefaultWorkspace: true,
            defaultWorkingDirectory: expected.workingDirectoryPath,
            defaultWorkspace: expected.workingDirectoryPath,
            workloadInstalling: expected.workloadInstalling,
            createdAt: expected.createdAt.toISOString(),
            failureReason: null,
            deletedAt: null,
            stoppedAt: null,
          });
          expect(host.storage).toMatchObject({
            id: expected.storageId,
            name: expected.storageName,
            sizeGi: 10,
            usageBytes: expected.storageUsage,
            status: expected.storageHasArchive ? 'ARCHIVED' : 'IDLE',
          });
          expect(typeof host.storage.hourlyCredits).toBe('number');
          expect(host.storageRestoring).toBe(
            expected.status === 'STARTING' && expected.storageHasArchive,
          );
          expect(host.spec).toMatchObject({
            id: `spec-${suffix}`,
            name: '4C 8G 20G',
            cpu: 4,
            memoryGi: 8,
            ephemeralStorageGi: 20,
            unlimited: false,
            isPreset: false,
          });
          expect(host.spec.hourlyCredits).toBeGreaterThan(0);
          expect(host.agentGearVersion.currentVersion).toBe('2.19.0');
          expect(typeof host.agentGearVersion.upgradeAvailable).toBe('boolean');
          expect(
            host.agentGearVersion.latestVersion === null ||
              typeof host.agentGearVersion.latestVersion === 'string',
          ).toBe(true);
          expect(typeof host.agentGearVersion.autoUpdateIntervalMinutes).toBe('number');
        }
      } finally {
        await cleanupByIds(db, ids);
      }
    },
    120_000,
  );
});

describe('API-CHLP2 活动会话数聚合口径与跨工作区/租户隔离', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CHLP2: 三入口 activeSessionCount 一致且排除 ended/跨工作区/跨租户',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const ids: Record<string, string[]> = {};
      try {
        const ctrl1 = oidString();
        const ctrl2 = oidString();
        const h1 = await seedCloudHost(db, userA, {
          controllerId: ctrl1,
          resourceWorkspaceId: pgws,
          status: 'RUNNING',
          specCpu: 2,
          specMemoryGi: 4,
          specEphemeralStorageGi: 10,
        });
        const h2 = await seedCloudHost(db, userA, {
          controllerId: ctrl2,
          resourceWorkspaceId: pgws,
          status: 'RUNNING',
        });
        track(ids, 'cloudhosts', h1);
        track(ids, 'cloudhosts', h2);
        track(ids, 'controllers', await seedController(db, userA, { _id: ctrl1, type: 'cloud' }));
        track(ids, 'controllers', await seedController(db, userA, { _id: ctrl2, type: 'cloud' }));

        for (const status of ['idling', 'running', 'connecting']) {
          track(
            ids,
            'sessions',
            await seedSession(db, userA, { controllerId: ctrl1, status, workspaceId: pgws }),
          );
        }
        track(
          ids,
          'sessions',
          await seedSession(db, userA, { controllerId: ctrl1, status: 'ended', workspaceId: pgws }),
        );
        track(
          ids,
          'sessions',
          await seedSession(db, userA, {
            controllerId: ctrl1,
            status: 'idling',
            workspaceId: oidString(),
          }),
        );
        track(
          ids,
          'sessions',
          await seedSession(db, userA, {
            controllerId: ctrl1,
            status: 'idling',
            workspaceId: pgws,
            tenantId: oidString(),
          }),
        );
        track(
          ids,
          'sessions',
          await seedSession(db, userA, { controllerId: ctrl2, status: 'idling', workspaceId: pgws }),
        );

        const list = await gql<any>(MY_CLOUD_HOSTS, undefined, userA.token);
        const byId = new Map(list.myCloudHosts.map((h: any) => [h.id, h]));
        expect(byId.get(h1)?.activeSessionCount).toBe(3);
        expect(byId.get(h2)?.activeSessionCount).toBe(1);

        const h1Detail = await gql<any>(CLOUD_HOST_QUERY, { id: h1 }, userA.token);
        const h2Detail = await gql<any>(CLOUD_HOST_QUERY, { id: h2 }, userA.token);
        expect(h1Detail.cloudHost.activeSessionCount).toBe(3);
        expect(h2Detail.cloudHost.activeSessionCount).toBe(1);

        const controllers = await gql<any>(CONTROLLERS_QUERY, undefined, userA.token);
        const ctrlMap = new Map(controllers.controllers.map((c: any) => [c.id, c]));
        expect(ctrlMap.get(ctrl1)?.cloudHost).toMatchObject({ id: h1, activeSessionCount: 3 });
        expect(ctrlMap.get(ctrl2)?.cloudHost).toMatchObject({ id: h2, activeSessionCount: 1 });
      } finally {
        await cleanupByIds(db, ids);
      }
    },
  );
});

describe('API-CHLP3 workloadInstalling 短路与最新初始化容器', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CHLP3: 非 STARTING 恒 null；STARTING 取 createdAt 最新 initializing 名称且无陈旧缓存',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const ids: Record<string, string[]> = {};
      try {
        const hStart = await seedCloudHost(db, userA, {
          status: 'STARTING',
          resourceWorkspaceId: pgws,
          specCpu: 2,
          specMemoryGi: 4,
          specEphemeralStorageGi: 10,
        });
        const hRun = await seedCloudHost(db, userA, { status: 'RUNNING', resourceWorkspaceId: pgws });
        const hStop = await seedCloudHost(db, userA, { status: 'STOPPED', resourceWorkspaceId: pgws });
        const hFail = await seedCloudHost(db, userA, { status: 'FAILED', resourceWorkspaceId: pgws });
        for (const id of [hStart, hRun, hStop, hFail]) track(ids, 'cloudhosts', id);
        const base = Date.now() - 100_000;
        for (const [name, at] of [
          ['w-old', base + 1000],
          ['w-new', base + 3000],
          ['w-mid', base + 2000],
        ] as const) {
          track(
            ids,
            'cloudcontainers',
            await seedCloudContainer(db, {
              hostId: hStart,
              status: 'initializing',
              currentWorkloadName: name,
              createdAt: new Date(at),
            }),
          );
        }
        for (const hostId of [hRun, hStop, hFail]) {
          track(
            ids,
            'cloudcontainers',
            await seedCloudContainer(db, {
              hostId,
              status: 'initializing',
              currentWorkloadName: `should-not-show-${hostId.slice(-4)}`,
              createdAt: new Date(base + 4000),
            }),
          );
        }

        const list = await gql<any>(
          `query { myCloudHosts { id workloadInstalling } }`,
          undefined,
          userA.token,
        );
        const listMap = new Map(list.myCloudHosts.map((h: any) => [h.id, h.workloadInstalling]));
        expect(listMap.get(hStart)).toBe('w-new');
        expect(listMap.get(hRun)).toBeNull();
        expect(listMap.get(hStop)).toBeNull();
        expect(listMap.get(hFail)).toBeNull();

        for (const [id, expected] of [
          [hStart, 'w-new'],
          [hRun, null],
          [hStop, null],
          [hFail, null],
        ] as const) {
          const detail = await gql<any>(
            `query($id: ID!) { cloudHost(id: $id) { id workloadInstalling } }`,
            { id },
            userA.token,
          );
          expect(detail.cloudHost.workloadInstalling).toBe(expected);
        }

        track(
          ids,
          'cloudcontainers',
          await seedCloudContainer(db, {
            hostId: hStart,
            status: 'initializing',
            currentWorkloadName: 'w-newest',
            createdAt: new Date(base + 5000),
          }),
        );
        const refreshed = await gql<any>(
          `query($id: ID!) { cloudHost(id: $id) { id workloadInstalling } }`,
          { id: hStart },
          userA.token,
        );
        expect(refreshed.cloudHost.workloadInstalling).toBe('w-newest');
      } finally {
        await cleanupByIds(db, ids);
      }
    },
  );
});

describe('API-CHLP4 辅助字段缺失/旧集合/归属校验与降级', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CHLP4: 正常/旧目录/他人目录/缺失/无目录/归档非 STARTING 均不阻断主体',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const ids: Record<string, string[]> = {};
      try {
        const cGood = oidString();
        const cOther = oidString();
        const goodDirId = await seedWorkingDirectory(db, userA, {
          controllerId: cGood,
          path: `/work/good-${uniqueSuffix()}`,
        });
        track(ids, 'workingdirectories', goodDirId);
        const archive = {
          archiveId: 'a-good',
          status: 'SUCCEEDED',
          fileName: 'good.tar.gz2',
          path: `/archive/${pgws}/${oidString()}/good.tar.gz2`,
          usageBytes: 4096,
        };
        const goodStorageId = await seedCloudStorage(db, userA, {
          name: `chlp4-good-${uniqueSuffix()}`,
          sizeGi: 10,
          status: 'ARCHIVED',
          usageBytes: 200,
          currentArchive: archive,
        });
        track(ids, 'cloudstorages', goodStorageId);
        const hGood = await seedCloudHost(db, userA, {
          status: 'STARTING',
          controllerId: cGood,
          workingDirectoryId: goodDirId,
          storageId: goodStorageId,
          specCpu: 2,
          specMemoryGi: 4,
          specEphemeralStorageGi: 10,
        });
        const legacyDirId = oidString();
        await seedWorkingDirectory(db, userA, {
          id: legacyDirId,
          controllerId: cGood,
          path: `/work/legacy-${uniqueSuffix()}`,
          legacyOnly: true,
        });
        const hLegacy = await seedCloudHost(db, userA, {
          controllerId: cGood,
          workingDirectoryId: legacyDirId,
        });
        const otherDirId = await seedWorkingDirectory(db, userA, {
          controllerId: cOther,
          path: `/work/other-${uniqueSuffix()}`,
        });
        track(ids, 'workingdirectories', otherDirId);
        const hOtherDir = await seedCloudHost(db, userA, {
          controllerId: cGood,
          workingDirectoryId: otherDirId,
        });
        const hMissing = await seedCloudHost(db, userA, {
          controllerId: cGood,
          workingDirectoryId: oidString(),
          storageId: oidString(),
          containerId: oidString(),
          status: 'RUNNING',
        });
        const hNoWd = await seedCloudHost(db, userA, {
          controllerId: cGood,
          workingDirectoryId: null,
          workspaceId: null,
        });
        const nonStartingStorageId = await seedCloudStorage(db, userA, {
          name: `chlp4-ns-${uniqueSuffix()}`,
          sizeGi: 10,
          status: 'ARCHIVED',
          currentArchive: { ...archive, archiveId: 'a-nonstarting' },
        });
        track(ids, 'cloudstorages', nonStartingStorageId);
        const hNonStartingArchive = await seedCloudHost(db, userA, {
          controllerId: cOther,
          status: 'RUNNING',
          storageId: nonStartingStorageId,
        });
        for (const id of [hGood, hLegacy, hOtherDir, hMissing, hNoWd, hNonStartingArchive]) {
          track(ids, 'cloudhosts', id);
        }

        const data = await gql<any>(MY_CLOUD_HOSTS, undefined, userA.token);
        const map = new Map(data.myCloudHosts.map((h: any) => [h.id, h]));
        const good = map.get(hGood);
        expect(good).toMatchObject({
          hasDefaultWorkingDirectory: true,
          storageRestoring: true,
        });
        const goodDoc = await db.collection('workingdirectories').findOne({ _id: new mongoose.Types.ObjectId(goodDirId) });
        expect(good.defaultWorkingDirectory).toBe(goodDoc!.path);
        expect(good.defaultWorkspace).toBe(goodDoc!.path);
        expect(good.storage).toMatchObject({
          id: goodStorageId,
          sizeGi: 10,
          status: 'ARCHIVED',
          usageBytes: 200,
        });
        expect(typeof good.storage.hourlyCredits).toBe('number');

        const legacy = map.get(hLegacy);
        const legacyDoc = await db
          .collection('controllerworkspaces')
          .findOne({ _id: new mongoose.Types.ObjectId(legacyDirId) });
        expect(legacy.defaultWorkingDirectory).toBe(legacyDoc!.path);
        expect(legacy.hasDefaultWorkingDirectory).toBe(true);

        expect(map.get(hOtherDir)).toMatchObject({
          defaultWorkingDirectory: DEFAULT_WORKSPACE,
          hasDefaultWorkingDirectory: true,
        });
        expect(map.get(hNoWd)).toMatchObject({
          defaultWorkingDirectory: DEFAULT_WORKSPACE,
          hasDefaultWorkingDirectory: false,
        });
        const missing = map.get(hMissing);
        expect(missing).toMatchObject({
          defaultWorkingDirectory: DEFAULT_WORKSPACE,
          storage: null,
          storageRestoring: false,
          spec: null,
        });
        expect(missing.agentGearVersion).toMatchObject({
          currentVersion: null,
          upgradeAvailable: false,
        });
        expect(
          missing.agentGearVersion.latestVersion === null ||
            typeof missing.agentGearVersion.latestVersion === 'string',
        ).toBe(true);

        const nonStarting = map.get(hNonStartingArchive);
        expect(nonStarting.storage).not.toBeNull();
        expect(nonStarting.storageRestoring).toBe(false);
      } finally {
        await cleanupByIds(db, ids);
      }
    },
  );
});

describe('API-CHLP5 鉴权、跨租户/工作区隔离、团队工作区与软删语义', () => {
  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN)(
    'API-CHLP5: 未登录拒绝、跨用户不可见、团队工作区可见性、软删与本地控制器',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const teamAdmin = await createFrontUser();
      const teamDeveloper = await createFrontUser();
      const outsider = await createFrontUser();
      const ids: Record<string, string[]> = {};
      try {
        const pgwsA = await personalGlobalWorkspaceId(db, userA.userId);
        const ctrlA = oidString();
        const hostA = await seedCloudHost(db, userA, {
          controllerId: ctrlA,
          resourceWorkspaceId: pgwsA,
          status: 'RUNNING',
          specCpu: 2,
          specMemoryGi: 4,
          specEphemeralStorageGi: 10,
        });
        track(ids, 'cloudhosts', hostA);
        track(ids, 'controllers', await seedController(db, userA, { _id: ctrlA, type: 'cloud' }));
        const deletedControllerId = oidString();
        const deletedHost = await seedCloudHost(db, userA, {
          controllerId: deletedControllerId,
          resourceWorkspaceId: pgwsA,
          status: 'STOPPED',
          deletedAt: new Date(),
          name: `deleted-${uniqueSuffix()}`,
        });
        track(ids, 'cloudhosts', deletedHost);
        track(
          ids,
          'controllers',
          await seedController(db, userA, { _id: deletedControllerId, type: 'cloud' }),
        );
        const localControllerId = oidString();
        track(
          ids,
          'controllers',
          await seedController(db, userA, {
            _id: localControllerId,
            type: 'local',
            workspaceId: pgwsA,
          }),
        );

        // ① 未登录
        for (const query of [
          MY_CLOUD_HOSTS,
          `query($id: ID!) { cloudHost(id: $id) { id } }`,
          CONTROLLERS_QUERY,
        ]) {
          const err = await gqlError(query, { id: hostA }, undefined);
          expect(err.message).toBe('Not authenticated');
        }

        // ② 跨用户/跨租户
        const bList = await gql<any>(MY_CLOUD_HOSTS, undefined, userB.token);
        expect(bList.myCloudHosts.map((h: any) => h.id)).not.toContain(hostA);
        const bDetail = await gql<any>(CLOUD_HOST_QUERY, { id: hostA }, userB.token);
        expect(bDetail.cloudHost).toBeNull();
        const bControllers = await gql<any>(CONTROLLERS_QUERY, undefined, userB.token);
        expect(bControllers.controllers.map((c: any) => c.id)).not.toContain(ctrlA);

        // ③ 团队工作区
        const team = await createTeamWorkspaceFixture(teamAdmin, teamDeveloper);
        const teamHost = await seedCloudHost(db, teamAdmin, {
          tenantId: team.tenantId,
          resourceWorkspaceId: team.workspaceId,
          controllerId: oidString(),
          status: 'RUNNING',
          specCpu: 2,
          specMemoryGi: 4,
          specEphemeralStorageGi: 10,
        });
        track(ids, 'cloudhosts', teamHost);
        for (const [token, label] of [
          [teamAdmin.token, 'admin'],
          [teamDeveloper.token, 'developer'],
        ] as const) {
          const headers = { 'x-workspace-id': team.workspaceId };
          const list = await gql<any>(
            'query { myCloudHosts { id status } }',
            undefined,
            token,
            headers,
          );
          expect(
            list.myCloudHosts.some((h: any) => h.id === teamHost),
            `${label} should see team host`,
          ).toBe(true);
          const detail = await gql<any>(
            'query($id: ID!) { cloudHost(id: $id) { id status } }',
            { id: teamHost },
            token,
            headers,
          );
          expect(detail.cloudHost).toMatchObject({ id: teamHost, status: 'RUNNING' });
        }
        const outsiderList = await gql<any>(MY_CLOUD_HOSTS, undefined, outsider.token);
        expect(outsiderList.myCloudHosts.map((h: any) => h.id)).not.toContain(teamHost);
        const outsiderDetail = await gql<any>(CLOUD_HOST_QUERY, { id: teamHost }, outsider.token);
        expect(outsiderDetail.cloudHost).toBeNull();
        const outsiderWithHeader = await gqlError(
          'query { myCloudHosts { id } }',
          undefined,
          outsider.token,
          { 'x-workspace-id': team.workspaceId },
        );
        expect(outsiderWithHeader.errors.length).toBeGreaterThan(0);

        const globalContext = await gql<any>(
          'query { myCloudHosts { id } }',
          undefined,
          teamAdmin.token,
          { 'x-workspace-id': team.globalWorkspaceId },
        );
        expect(globalContext.myCloudHosts.map((h: any) => h.id)).not.toContain(teamHost);
        const teamDetailGlobal = await gql<any>(
          'query($id: ID!) { cloudHost(id: $id) { id } }',
          { id: teamHost },
          teamAdmin.token,
          { 'x-workspace-id': team.globalWorkspaceId },
        );
        expect(teamDetailGlobal.cloudHost).toBeNull();

        // ④ 软删语义：列表/Controller 不出现，cloudHost(id) 仍返回
        const aList = await gql<any>(
          'query { myCloudHosts { id deletedAt } }',
          undefined,
          userA.token,
        );
        expect(aList.myCloudHosts.map((h: any) => h.id)).not.toContain(deletedHost);
        expect(aList.myCloudHosts.map((h: any) => h.id)).toContain(hostA);
        const deletedDetail = await gql<any>(
          'query($id: ID!) { cloudHost(id: $id) { id deletedAt } }',
          { id: deletedHost },
          userA.token,
        );
        expect(deletedDetail.cloudHost).toMatchObject({
          id: deletedHost,
          deletedAt: expect.any(String),
        });
        const aControllers = await gql<any>(CONTROLLERS_QUERY, undefined, userA.token);
        const controllerHostIds = aControllers.controllers
          .map((c: any) => c.cloudHost?.id)
          .filter(Boolean);
        expect(controllerHostIds).not.toContain(deletedHost);
        // ⑤ 本地控制器 cloudHost 为 null
        const local = aControllers.controllers.find((c: any) => c.id === localControllerId);
        expect(local).toBeDefined();
        expect(local.cloudHost).toBeNull();
      } finally {
        await cleanupByIds(db, ids);
      }
    },
    90_000,
  );
});

describe('API-CHLP6 cloudHost 与 Controller.cloudHost 字段一致性', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CHLP6: cloudHost / Controller.cloudHost / myCloudHosts 一致与 stopImpact 回归',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const ids: Record<string, string[]> = {};
      try {
        const controllerId = oidString();
        const dirId = await seedWorkingDirectory(db, userA, {
          controllerId,
          path: `/work/chlp6-${uniqueSuffix()}`,
        });
        track(ids, 'workingdirectories', dirId);
        const archive = {
          archiveId: 'a-chlp6',
          status: 'SUCCEEDED',
          fileName: 'chlp6.tar.gz2',
          path: `/archive/${pgws}/${oidString()}/chlp6.tar.gz2`,
          usageBytes: 1024,
        };
        const storageId = await seedCloudStorage(db, userA, {
          name: `chlp6-s-${uniqueSuffix()}`,
          sizeGi: 10,
          status: 'ARCHIVED',
          usageBytes: 512,
          currentArchive: archive,
        });
        track(ids, 'cloudstorages', storageId);
        const containerId = oidString();
        const hostId = await seedCloudHost(db, userA, {
          controllerId,
          status: 'RUNNING',
          workingDirectoryId: dirId,
          storageId,
          containerId,
          specId: `spec-chlp6`,
          specName: '4C 8G 20G',
          specCpu: 4,
          specMemoryGi: 8,
          specEphemeralStorageGi: 20,
        });
        track(ids, 'cloudhosts', hostId);
        track(
          ids,
          'controllers',
          await seedController(db, userA, { _id: controllerId, type: 'cloud' }),
        );
        const localId = oidString();
        track(ids, 'controllers', await seedController(db, userA, { _id: localId, type: 'local' }));
        track(
          ids,
          'cloudcontainers',
          await seedCloudContainer(db, {
            _id: containerId,
            hostId,
            status: 'initializing',
            currentWorkloadName: 'init-x',
            agentGearVersion: '2.19.0',
          }),
        );
        for (const status of ['idling', 'running']) {
          track(
            ids,
            'sessions',
            await seedSession(db, userA, { controllerId, status, workspaceId: pgws }),
          );
        }
        track(
          ids,
          'sessions',
          await seedSession(db, userA, { controllerId, status: 'ended', workspaceId: pgws }),
        );

        const detail = (await gql<any>(CLOUD_HOST_QUERY, { id: hostId }, userA.token)).cloudHost;
        const list = await gql<any>(MY_CLOUD_HOSTS, undefined, userA.token);
        const listHost = list.myCloudHosts.find((h: any) => h.id === hostId);
        const controllers = await gql<any>(CONTROLLERS_QUERY, undefined, userA.token);
        const cloudController = controllers.controllers.find((c: any) => c.id === controllerId);
        const localController = controllers.controllers.find((c: any) => c.id === localId);
        const controllerHost = cloudController?.cloudHost;

        expect(detail.activeSessionCount).toBe(2);
        expect(detail.workloadInstalling).toBeNull();
        const dirDoc = await db
          .collection('workingdirectories')
          .findOne({ _id: new mongoose.Types.ObjectId(dirId) });
        expect(detail.defaultWorkingDirectory).toBe(dirDoc!.path);
        expect(controllerHost).toEqual(detail);
        expect(listHost).toEqual(detail);
        expect(localController?.cloudHost).toBeNull();
        expect(controllerHost.storage).toMatchObject({
          id: storageId,
          sizeGi: 10,
          status: 'ARCHIVED',
          usageBytes: 512,
        });
        expect(controllerHost.storageRestoring).toBe(false);
        expect(controllerHost.spec.hourlyCredits).toBe(detail.spec.hourlyCredits);
        expect(controllerHost.agentGearVersion).toEqual(detail.agentGearVersion);

        const impact = await gql<any>(STOP_IMPACT_QUERY, { id: hostId }, userA.token);
        expect(impact.cloudHostStopImpact.activeSessionCount).toBe(2);
      } finally {
        await cleanupByIds(db, ids);
      }
    },
  );
});

describe('API-CHLP7/8 规格报价缓存 L2/TTL/值纯净/复用/实时余额/不可见拒绝', () => {
  function randomTriple() {
    return {
      cpu: 40 + Math.floor(Math.random() * 20),
      memoryGi: 120 + Math.floor(Math.random() * 80),
      ephemeralStorageGi: 60 + Math.floor(Math.random() * 120),
    };
  }
  function cacheKey(triple: { cpu: number; memoryGi: number; ephemeralStorageGi: number }) {
    return `cloud-host-spec-quote:${triple.cpu}:${triple.memoryGi}:${triple.ephemeralStorageGi}`;
  }

  it.skipIf(!HAS_MONGO || !HAS_REDIS)(
    'API-CHLP7: Redis L2 命中、缓存键/TTL/值形状与三入口一致',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const suffix = uniqueSuffix();
      const triple = randomTriple();
      const key = cacheKey(triple);
      const ids: Record<string, string[]> = {};
      try {
        await redisDel(key);
        await redisSetWithTtl(
          key,
          JSON.stringify({
            hourlyCredits: 123.45,
            tiers: [{ label: 'cache-probe', amountCredits: 123.45 }],
          }),
          45,
        );
        const specId = await seedCloudHostSpec(db, {
          name: `chlp7-spec-${suffix}`,
          cpu: triple.cpu,
          memoryGi: triple.memoryGi,
          ephemeralStorageGi: triple.ephemeralStorageGi,
          whitelistEnabled: false,
        });
        track(ids, 'cloudhostspecs', specId);
        const hostId = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          specId,
          specName: `chlp7-spec-${suffix}`,
          specCpu: triple.cpu,
          specMemoryGi: triple.memoryGi,
          specEphemeralStorageGi: triple.ephemeralStorageGi,
        });
        track(ids, 'cloudhosts', hostId);

        const specs = await gql<any>(
          `query { cloudHostSpecs { id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits } }`,
          undefined,
          userA.token,
        );
        const spec = specs.cloudHostSpecs.find((item: any) => item.id === specId);
        expect(spec).toMatchObject({
          id: specId,
          name: `chlp7-spec-${suffix}`,
          cpu: triple.cpu,
          memoryGi: triple.memoryGi,
          ephemeralStorageGi: triple.ephemeralStorageGi,
          hourlyCredits: 123.45,
        });

        const quote = await gql<any>(
          `query($specId: ID!) {
            cloudHostSpecBillingQuote(specId: $specId) {
              hourlyCredits tiers { label amountCredits } availableBalance
            }
          }`,
          { specId },
          userA.token,
        );
        expect(quote.cloudHostSpecBillingQuote.hourlyCredits).toBe(123.45);
        expect(quote.cloudHostSpecBillingQuote.tiers).toEqual([
          { label: 'cache-probe', amountCredits: 123.45 },
        ]);

        const hostDetail = await gql<any>(
          `query($id: ID!) { cloudHost(id: $id) { id spec { hourlyCredits } } }`,
          { id: hostId },
          userA.token,
        );
        expect(hostDetail.cloudHost.spec.hourlyCredits).toBe(123.45);

        const raw = await redisGet(key);
        expect(raw).not.toBeNull();
        const parsed = JSON.parse(raw!);
        expect(Object.keys(parsed).sort()).toEqual(['hourlyCredits', 'tiers']);
        expect(parsed).toEqual({
          hourlyCredits: 123.45,
          tiers: [{ label: 'cache-probe', amountCredits: 123.45 }],
        });
        for (const forbidden of [
          'tenantId',
          'userId',
          'workspaceId',
          'availableBalance',
        ]) {
          expect(raw!).not.toContain(forbidden);
        }
        const ttl = await redisTtl(key);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(60);
        expect(ttl).toBeLessThanOrEqual(45);
      } finally {
        await redisDel(key);
        await cleanupByIds(db, ids);
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_REDIS)(
    'API-CHLP8: 跨用户安全复用、多主机/多规格、不可见规格拒绝与余额实时',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const pgwsA = await personalGlobalWorkspaceId(db, userA.userId);
      const suffix = uniqueSuffix();
      const triple1 = randomTriple();
      const triple2 = randomTriple();
      const triple3 = randomTriple();
      const key1 = cacheKey(triple1);
      const key2 = cacheKey(triple2);
      const key3 = cacheKey(triple3);
      const ids: Record<string, string[]> = {};
      try {
        await redisDel(key1, key2, key3);
        await redisSetWithTtl(key1, JSON.stringify({ hourlyCredits: 111.11, tiers: [] }), 45);
        await redisSetWithTtl(key2, JSON.stringify({ hourlyCredits: 222.22, tiers: [] }), 45);
        const spec1Id = await seedCloudHostSpec(db, {
          name: `chlp8-s1-${suffix}`,
          ...triple1,
          whitelistEnabled: false,
        });
        const spec2Id = await seedCloudHostSpec(db, {
          name: `chlp8-s2-${suffix}`,
          ...triple2,
          whitelistEnabled: false,
        });
        const spec3Id = await seedCloudHostSpec(db, {
          name: `chlp8-s3-hidden-${suffix}`,
          ...triple3,
          whitelistEnabled: true,
          allowedTenantIds: [],
        });
        for (const id of [spec1Id, spec2Id, spec3Id]) track(ids, 'cloudhostspecs', id);
        const hostIds: string[] = [];
        for (let i = 0; i < 5; i += 1) {
          const id = await seedCloudHost(db, userA, {
            resourceWorkspaceId: pgwsA,
            specId: spec1Id,
            specName: `chlp8-s1-${suffix}`,
            specCpu: triple1.cpu,
            specMemoryGi: triple1.memoryGi,
            specEphemeralStorageGi: triple1.ephemeralStorageGi,
          });
          hostIds.push(id);
          track(ids, 'cloudhosts', id);
        }
        const host2 = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgwsA,
          specId: spec2Id,
          specName: `chlp8-s2-${suffix}`,
          specCpu: triple2.cpu,
          specMemoryGi: triple2.memoryGi,
          specEphemeralStorageGi: triple2.ephemeralStorageGi,
        });
        track(ids, 'cloudhosts', host2);

        for (const token of [userA.token, userB.token]) {
          const data = await gql<any>(
            `query { cloudHostSpecs { id hourlyCredits } }`,
            undefined,
            token,
          );
          const map = new Map(data.cloudHostSpecs.map((s: any) => [s.id, s.hourlyCredits]));
          expect(map.get(spec1Id)).toBe(111.11);
          expect(map.get(spec2Id)).toBe(222.22);
        }
        const bHosts = await gql<any>(
          `query { myCloudHosts { id spec { hourlyCredits } } }`,
          undefined,
          userB.token,
        );
        expect(bHosts.myCloudHosts).toEqual([]);

        const aHosts = await gql<any>(
          `query { myCloudHosts { id spec { hourlyCredits } } }`,
          undefined,
          userA.token,
        );
        const hostPriceMap = new Map(
          aHosts.myCloudHosts.map((h: any) => [h.id, h.spec?.hourlyCredits]),
        );
        for (const id of hostIds) expect(hostPriceMap.get(id)).toBe(111.11);
        expect(hostPriceMap.get(host2)).toBe(222.22);

        const raw1 = await redisGet(key1);
        const raw2 = await redisGet(key2);
        for (const raw of [raw1, raw2]) {
          expect(raw).not.toBeNull();
          for (const forbidden of [
            'tenantId',
            'userId',
            'workspaceId',
            'availableBalance',
            userA.userId,
            userB.userId,
          ]) {
            expect(raw!).not.toContain(forbidden);
          }
        }

        const hiddenQuote = await gqlError(
          `query($specId: ID!) { cloudHostSpecBillingQuote(specId: $specId) { hourlyCredits } }`,
          { specId: spec3Id },
          userA.token,
        );
        expect(hiddenQuote.message).toBe('spec not found');
        const specsA = await gql<any>(`query { cloudHostSpecs { id } }`, undefined, userA.token);
        expect(specsA.cloudHostSpecs.map((s: any) => s.id)).not.toContain(spec3Id);
        expect(await redisGet(key3)).toBeNull();

        const setBalance = async (cashBalanceCents: number) => {
          const now = new Date();
          await db.collection('billingaccounts').updateOne(
            { ownerType: 'tenant', ownerId: userA.userId },
            {
              $set: {
                ownerName: userA.username,
                cashBalance: cashBalanceCents,
                giftBalance: 0,
                creditLimit: 0,
                frozenAmount: 0,
                status: 'active',
                updatedAt: now,
              },
              $setOnInsert: {
                ownerType: 'tenant',
                ownerId: userA.userId,
                invoiceSeq: 0,
                appliedLedgerIds: [],
                insufficientSince: null,
                createdAt: now,
              },
            },
            { upsert: true },
          );
        };
        const quoteQuery = `query($specId: ID!) {
          cloudHostSpecBillingQuote(specId: $specId) { hourlyCredits availableBalance }
        }`;
        await setBalance(12345);
        const firstQuote = await gql<any>(quoteQuery, { specId: spec1Id }, userA.token);
        expect(firstQuote.cloudHostSpecBillingQuote).toMatchObject({
          hourlyCredits: 111.11,
          availableBalance: 123.45,
        });
        await setBalance(67890);
        const secondQuote = await gql<any>(quoteQuery, { specId: spec1Id }, userA.token);
        expect(secondQuote.cloudHostSpecBillingQuote).toMatchObject({
          hourlyCredits: 111.11,
          availableBalance: 678.9,
        });
      } finally {
        await redisDel(key1, key2, key3);
        await cleanupByIds(db, ids);
      }
    },
    60_000,
  );
});

describe('API-CHLP9~11 运行期模型清单下发', () => {
  async function assertSecretContains(
    db: mongoose.mongo.Db,
    containerId: string,
    modelName: string,
    timeoutMs = 60_000,
  ): Promise<Record<string, any>> {
    return waitFor(
      async () => {
        const secret = await readContainerSecret(db, containerId);
        if (!secret?.modelProviders) return null;
        const raw = String(secret.modelProviders);
        return raw.includes(modelName) ? secret : null;
      },
      { label: `container ${containerId} secret contains ${modelName}`, timeoutMs },
    );
  }

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-CHLP9: 同工作区多台 RUNNING 主机同一清单送达，单台失败/缺失/非运行隔离',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const suffix = uniqueSuffix();
      const modelName = `chlp-a-${suffix}`;
      const extraName = `chlp-a-extra-${suffix}`;
      const mock = await createMockModelServer([{ id: modelName, contextLength: 64000 }]);
      const ids: Record<string, string[]> = {};
      const containers: string[] = [];
      let providerId = '';
      let customModelId = '';
      try {
        const workloadId = await ensureHarnessWorkload(db);
        const provider = await createProvider(userA.token, mock.port, `chlp-prov-${suffix}`);
        providerId = provider.providerId;
        const containerIds: string[] = [];
        for (let i = 0; i < 3; i += 1) {
          const created = await createHarnessContainer(
            CLOUD_CONTROLLER_URL,
            CLOUD_CONTROLLER_INTERNAL_TOKEN,
            {
              hostId: oidString(),
              userId: userA.userId,
              tenantId: userA.tenantId,
              workspaceId: String(pgws),
              hostName: `chlp9-harness-${suffix}-${i}`,
              workloadId,
            },
          );
          containers.push(created.id);
          containerIds.push(created.id);
        }
        const [c1, c2, c3] = containerIds;
        const initialC3 = await readContainerSecret(db, c3);
        const h1 = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          containerId: c1,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        const h2 = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          containerId: c2,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        const h3 = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          containerId: oidString(),
          status: 'RUNNING',
          controllerId: oidString(),
        });
        const h4 = await seedCloudHost(db, userA, {
          resourceWorkspaceId: null,
          containerId: c3,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        const h5 = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          containerId: c3,
          status: 'STOPPED',
          controllerId: oidString(),
        });
        for (const id of [h1, h2, h3, h4, h5]) track(ids, 'cloudhosts', id);

        const extra = await createCustomModel(
          userA.token,
          providerId,
          extraName,
          4096,
        );
        customModelId = extra.id;

        const [secret1, secret2] = await Promise.all([
          assertSecretContains(db, c1, modelName),
          assertSecretContains(db, c2, modelName),
        ]);
        expect(secret1.modelProviders).toBeTruthy();
        expect(JSON.parse(secret1.modelProviders)).toEqual(
          JSON.parse(secret2.modelProviders),
        );
        const parsed = JSON.parse(secret1.modelProviders);
        const text = JSON.stringify(parsed);
        expect(text).toContain(modelName);
        expect(text).toContain(extraName);

        // 等待一轮后确认 C3 未被写入（缺失工作区 + 非 RUNNING 均跳过）
        await new Promise((resolve) => setTimeout(resolve, 500));
        const afterC3 = await readContainerSecret(db, c3);
        expect(afterC3?.modelProviders ?? null).toBe(initialC3?.modelProviders ?? null);
      } finally {
        for (const id of containers) {
          await deleteContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, id);
        }
        if (containers.length > 0) {
          await db
            .collection('cloudcontainersecrets')
            .deleteMany({ containerId: { $in: containers } });
        }
        await cleanupByIds(db, ids);
        if (customModelId) await deleteCustomModel(userA.token, customModelId);
        if (providerId) await deleteProvider(userA.token, providerId);
        await mock.close();
      }
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-CHLP10: 不同工作区/租户模型清单隔离不串用',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const pgwsA = await personalGlobalWorkspaceId(db, userA.userId);
      const pgwsB = await personalGlobalWorkspaceId(db, userB.userId);
      const suffix = uniqueSuffix();
      const nameA = `chlp-a2-${suffix}`;
      const nameB = `chlp-b2-${suffix}`;
      const extraA = `chlp-a2-extra-${suffix}`;
      const extraB = `chlp-b2-extra-${suffix}`;
      const mockA = await createMockModelServer([{ id: nameA, contextLength: 32000 }]);
      const mockB = await createMockModelServer([{ id: nameB, contextLength: 32000 }]);
      const ids: Record<string, string[]> = {};
      const containers: string[] = [];
      let providerA = '';
      let providerB = '';
      let customA = '';
      let customB = '';
      try {
        const workloadId = await ensureHarnessWorkload(db);
        const pA = await createProvider(userA.token, mockA.port, `chlp-prov-a-${suffix}`);
        providerA = pA.providerId;
        const pB = await createProvider(userB.token, mockB.port, `chlp-prov-b-${suffix}`);
        providerB = pB.providerId;
        const ca = (
          await createHarnessContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, {
            hostId: oidString(),
            userId: userA.userId,
            tenantId: userA.tenantId,
            workspaceId: String(pgwsA),
            hostName: `chlp10-a-${suffix}`,
            workloadId,
          })
        ).id;
        const cb = (
          await createHarnessContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, {
            hostId: oidString(),
            userId: userB.userId,
            tenantId: userB.tenantId,
            workspaceId: String(pgwsB),
            hostName: `chlp10-b-${suffix}`,
            workloadId,
          })
        ).id;
        containers.push(ca, cb);
        const initialB = await readContainerSecret(db, cb);
        const ha = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgwsA,
          containerId: ca,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        const hb = await seedCloudHost(db, userB, {
          resourceWorkspaceId: pgwsB,
          containerId: cb,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        track(ids, 'cloudhosts', ha);
        track(ids, 'cloudhosts', hb);

        const extra = await createCustomModel(userA.token, providerA, extraA, 4096);
        customA = extra.id;
        const secretA = await assertSecretContains(db, ca, nameA);
        expect(String(secretA.modelProviders)).toContain(nameA);
        expect(String(secretA.modelProviders)).toContain(extraA);
        expect(String(secretA.modelProviders)).not.toContain(nameB);

        await new Promise((resolve) => setTimeout(resolve, 500));
        const secretBUnchanged = await readContainerSecret(db, cb);
        expect(secretBUnchanged?.modelProviders ?? null).toBe(initialB?.modelProviders ?? null);

        const extraBB = await createCustomModel(userB.token, providerB, extraB, 4096);
        customB = extraBB.id;
        const secretB = await assertSecretContains(db, cb, nameB);
        expect(String(secretB.modelProviders)).toContain(nameB);
        expect(String(secretB.modelProviders)).toContain(extraB);
        expect(String(secretB.modelProviders)).not.toContain(nameA);

        const secretAAfter = await assertSecretContains(db, ca, nameA);
        expect(String(secretAAfter.modelProviders)).not.toContain(nameB);
      } finally {
        for (const id of containers) {
          await deleteContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, id);
        }
        if (containers.length > 0) {
          await db
            .collection('cloudcontainersecrets')
            .deleteMany({ containerId: { $in: containers } });
        }
        await cleanupByIds(db, ids);
        if (customA) await deleteCustomModel(userA.token, customA);
        if (customB) await deleteCustomModel(userB.token, customB);
        if (providerA) await deleteProvider(userA.token, providerA);
        if (providerB) await deleteProvider(userB.token, providerB);
        await mockA.close();
        await mockB.close();
      }
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_CLOUD_CONTROLLER)(
    'API-CHLP11: 连续两轮变更使用最新清单，缺失 containerId/workspace 跳过',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const suffix = uniqueSuffix();
      const name1 = `chlp-r1-${suffix}`;
      const name2 = `chlp-r2-${suffix}`;
      const name3 = `chlp-r3-${suffix}`;
      const mock = await createMockModelServer([{ id: name1, contextLength: 16000 }]);
      const ids: Record<string, string[]> = {};
      const containers: string[] = [];
      let providerId = '';
      let model2Id = '';
      let model3Id = '';
      try {
        const workloadId = await ensureHarnessWorkload(db);
        const provider = await createProvider(userA.token, mock.port, `chlp11-prov-${suffix}`);
        providerId = provider.providerId;
        const container = (
          await createHarnessContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, {
            hostId: oidString(),
            userId: userA.userId,
            tenantId: userA.tenantId,
            workspaceId: String(pgws),
            hostName: `chlp11-harness-${suffix}`,
            workloadId,
          })
        ).id;
        containers.push(container);
        const h = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          containerId: container,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        const hMissing = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          containerId: null,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        const hNoWs = await seedCloudHost(db, userA, {
          resourceWorkspaceId: null,
          containerId: container,
          status: 'RUNNING',
          controllerId: oidString(),
        });
        for (const id of [h, hMissing, hNoWs]) track(ids, 'cloudhosts', id);

        const m2 = await createCustomModel(userA.token, providerId, name2, 4096);
        model2Id = m2.id;
        const secretRound1 = await waitFor(
          async () => {
            const secret = await readContainerSecret(db, container);
            const raw = String(secret?.modelProviders ?? '');
            return raw.includes(name1) && raw.includes(name2) ? secret : null;
          },
          { label: 'round1 secret contains r1/r2', timeoutMs: 60_000 },
        );
        const parsedRound1 = JSON.parse(secretRound1.modelProviders);
        expect(JSON.stringify(parsedRound1)).toContain(name1);
        expect(JSON.stringify(parsedRound1)).toContain(name2);
        const rawRound1 = String(secretRound1.modelProviders);

        const m3 = await createCustomModel(userA.token, providerId, name3, 8192);
        model3Id = m3.id;
        const secretRound2 = await waitFor(
          async () => {
            const secret = await readContainerSecret(db, container);
            const raw = String(secret?.modelProviders ?? '');
            return raw !== rawRound1 && raw.includes(name3) ? secret : null;
          },
          { label: 'round2 secret updates with r3', timeoutMs: 60_000 },
        );
        const parsedRound2 = JSON.parse(secretRound2.modelProviders);
        expect(JSON.stringify(parsedRound2)).toContain(name3);
        expect(String(secretRound2.modelProviders)).not.toBe(rawRound1);

        const missingDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(hMissing) });
        expect(missingDoc?.containerId).toBeNull();
        const noWsDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(hNoWs) });
        expect(noWsDoc?.resourceWorkspaceId).toBeNull();
      } finally {
        for (const id of containers) {
          await deleteContainer(CLOUD_CONTROLLER_URL, CLOUD_CONTROLLER_INTERNAL_TOKEN, id);
        }
        if (containers.length > 0) {
          await db
            .collection('cloudcontainersecrets')
            .deleteMany({ containerId: { $in: containers } });
        }
        await cleanupByIds(db, ids);
        if (model3Id) await deleteCustomModel(userA.token, model3Id);
        if (model2Id) await deleteCustomModel(userA.token, model2Id);
        if (providerId) await deleteProvider(userA.token, providerId);
        await mock.close();
      }
    },
    90_000,
  );
});

describe('API-CHLP12/13 云存储写操作返回与失败/回滚语义', () => {
  const CREATE_STORAGE = `
    mutation Create($input: CreateCloudStorageInput!) {
      createCloudStorage(input: $input) { id name sizeGi status }
    }
  `;
  const STORAGE_DETAIL = `
    query Storage($id: ID!) {
      cloudStorage(id: $id) {
        id name sizeGi status hourlyCredits hourlyCreditsFull
        currentArchive { id fileName status usageBytes }
        currentRestore { id status failureReason }
        forkedFromStorageId
      }
    }
  `;
  const ARCHIVE_STORAGE = `mutation($id: ID!) {
    archiveCloudStorage(id: $id) {
      id status currentArchive { id fileName status usageBytes }
    }
  }`;
  const RESTORE_STORAGE = `mutation($id: ID!) {
    restoreCloudStorageToArchive(id: $id) {
      id status currentRestore { id status failureReason }
      currentArchive { id status }
    }
  }`;
  const FORK_STORAGE = `mutation($id: ID!, $input: ForkCloudStorageInput!) {
    forkCloudStorage(id: $id, input: $input) {
      id name sizeGi status forkedFromStorageId
      currentRestore { id status }
    }
  }`;
  const DESTROY_STORAGE = `mutation($id: ID!) { destroyCloudStorage(id: $id) { id status } }`;

  async function newFundedUser(): Promise<FrontUser> {
    const user = await createFrontUser();
    await fundFrontUser(user.userId, user.username, 10_000);
    return user;
  }

  async function createStorage(token: string, name: string): Promise<any> {
    const data = await gql<any>(CREATE_STORAGE, { input: { name, sizeGi: 10 } }, token);
    return data.createCloudStorage;
  }

  async function storageDoc(db: mongoose.mongo.Db, id: string): Promise<any> {
    return db.collection('cloudstorages').findOne({ _id: new mongoose.Types.ObjectId(id) });
  }

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN || !STORAGE_ENABLED)(
    'API-CHLP12: 归档/回调/半价/fork/复原/列表与摘要回归',
    async () => {
      const db = await getDb();
      const user = await newFundedUser();
      const suffix = uniqueSuffix();
      const createdIds: string[] = [];
      try {
        const source = await createStorage(user.token, `chlp12-src-${suffix}`);
        createdIds.push(source.id);
        expect(source.status).toBe('IDLE');

        const archived = await gql<any>(ARCHIVE_STORAGE, { id: source.id }, user.token);
        expect(archived.archiveCloudStorage).toMatchObject({
          id: source.id,
          status: 'ARCHIVING',
          currentArchive: { status: 'PENDING' },
        });
        let doc = await storageDoc(db, source.id);
        expect(doc.status).toBe('ARCHIVING');
        expect(doc.currentArchive.operationId).toMatch(/^[a-f0-9]{24}$/);
        expect(doc.currentArchive.archiveId).toMatch(/^[a-f0-9]{24}$/);
        expect(archived.archiveCloudStorage.currentArchive.id).toBe(doc.currentArchive.archiveId);

        const archiveCb = await archiveCallback(source.id, {
          archiveId: doc.currentArchive.archiveId,
          operationId: doc.currentArchive.operationId,
          storageId: source.id,
          fileName: doc.currentArchive.fileName,
          path: doc.currentArchive.path,
          status: 'SUCCEEDED',
          usageBytes: 5_368_709_120,
          sourcePvcReleased: true,
        });
        expect(archiveCb.status).toBe(200);
        const archivedDetail = await waitFor(
          async () => {
            const detail = await gql<any>(STORAGE_DETAIL, { id: source.id }, user.token);
            return detail.cloudStorage?.status === 'ARCHIVED' &&
              detail.cloudStorage?.currentArchive?.status === 'SUCCEEDED'
              ? detail.cloudStorage
              : null;
          },
          { label: 'source archived', timeoutMs: 30_000 },
        );
        expect(archivedDetail.hourlyCredits).toBe(archivedDetail.hourlyCreditsFull / 2);
        await markCloudStorageOperationsSucceeded(db, source.id, 'archive');

        const forkName = `chlp12-fork-${suffix}`;
        const forked = await gql<any>(
          FORK_STORAGE,
          { id: source.id, input: { name: forkName } },
          user.token,
        );
        const fork = forked.forkCloudStorage;
        expect(fork).toMatchObject({
          name: forkName,
          sizeGi: 10,
          status: 'CREATING',
          forkedFromStorageId: source.id,
        });
        if (fork.id) createdIds.push(fork.id);
        const forkDoc = await storageDoc(db, fork.id);
        expect(forkDoc.status).toBe('CREATING');
        expect(forkDoc.currentRestore.operationId).toMatch(/^[a-f0-9]{24}$/);

        const forkCb = await restoreCallback(fork.id, {
          operationId: forkDoc.currentRestore.operationId,
          storageId: fork.id,
          status: 'SUCCEEDED',
        });
        expect(forkCb.status).toBe(200);
        const forkDetail = await waitFor(
          async () => {
            const detail = await gql<any>(STORAGE_DETAIL, { id: fork.id }, user.token);
            return detail.cloudStorage?.status === 'IDLE' ? detail.cloudStorage : null;
          },
          { label: 'fork IDLE', timeoutMs: 30_000 },
        );
        expect(forkDetail.forkedFromStorageId).toBe(source.id);

        await db.collection('cloudstorages').updateOne(
          { _id: new mongoose.Types.ObjectId(source.id) },
          { $set: { status: 'IDLE', currentRestore: null } },
        );
        const restored = await gql<any>(RESTORE_STORAGE, { id: source.id }, user.token);
        expect(restored.restoreCloudStorageToArchive).toMatchObject({
          id: source.id,
          status: 'RESTORING',
          currentRestore: { status: 'PENDING' },
        });
        expect(restored.restoreCloudStorageToArchive.currentRestore.id).toMatch(/^[a-f0-9]{24}$/);
        doc = await storageDoc(db, source.id);
        expect(doc.status).toBe('RESTORING');
        expect(doc.currentRestore.operationId).toMatch(/^[a-f0-9]{24}$/);

        const restoreCb = await restoreCallback(source.id, {
          operationId: doc.currentRestore.operationId,
          storageId: source.id,
          status: 'SUCCEEDED',
          usageBytes: 1024,
        });
        expect(restoreCb.status).toBe(200);
        const restoredDetail = await waitFor(
          async () => {
            const detail = await gql<any>(STORAGE_DETAIL, { id: source.id }, user.token);
            return detail.cloudStorage?.status === 'IDLE' &&
              (detail.cloudStorage?.currentRestore ?? null) === null
              ? detail.cloudStorage
              : null;
          },
          { label: 'source restored IDLE', timeoutMs: 30_000 },
        );
        expect(restoredDetail.hourlyCredits).toBe(restoredDetail.hourlyCreditsFull);

        const list = await gql<any>(
          `query { cloudStorages { id name status sizeGi } }`,
          undefined,
          user.token,
        );
        const listMap = new Map(list.cloudStorages.map((s: any) => [s.id, s]));
        expect(listMap.get(source.id)).toMatchObject({ status: 'IDLE', sizeGi: 10 });
        expect(listMap.get(fork.id)).toMatchObject({ status: 'IDLE', sizeGi: 10 });

        const detail = await gql<any>(STORAGE_DETAIL, { id: source.id }, user.token);
        expect(detail.cloudStorage).toMatchObject({
          id: source.id,
          status: 'IDLE',
          forkedFromStorageId: null,
        });
        expect(detail.cloudStorage.currentRestore).toBeNull();
        expect(Number.isFinite(detail.cloudStorage.hourlyCredits)).toBe(true);
      } finally {
        if (createdIds.length > 0) {
          await db.collection('cloudstorages').deleteMany({
            _id: { $in: createdIds.map((id) => new mongoose.Types.ObjectId(id)) },
          });
          await db.collection('cloudstorageoperations').deleteMany({
            storageId: { $in: createdIds },
          });
        }
      }
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_INTERNAL_TOKEN || !STORAGE_ENABLED)(
    'API-CHLP13: 状态冲突/未命中/控制面异常错误文案与回滚语义',
    async () => {
      const db = await getDb();
      const user = await newFundedUser();
      const pgws = await personalGlobalWorkspaceId(db, user.userId);
      const suffix = uniqueSuffix();
      const cleanupStorageIds: string[] = [];
      try {
        const s = await createStorage(user.token, `chlp13-s-${suffix}`);
        cleanupStorageIds.push(s.id);
        const archived = await gql<any>(ARCHIVE_STORAGE, { id: s.id }, user.token);
        expect(archived.archiveCloudStorage.status).toBe('ARCHIVING');
        const conflict = await gqlError(ARCHIVE_STORAGE, { id: s.id }, user.token);
        expect(conflict.message).toBe('storage is not archivable');
        expect((await storageDoc(db, s.id)).status).toBe('ARCHIVING');

        const s2 = await createStorage(user.token, `chlp13-s2-${suffix}`);
        cleanupStorageIds.push(s2.id);
        const noArchive = await gqlError(RESTORE_STORAGE, { id: s2.id }, user.token);
        expect(noArchive.message).toBe('storage has no archive');
        let s2Doc = await storageDoc(db, s2.id);
        expect(s2Doc.status).toBe('IDLE');
        expect(s2Doc.currentArchive ?? null).toBeNull();

        const forkName = `chlp13-fork-${suffix}`;
        const notForkable = await gqlError(
          FORK_STORAGE,
          { id: s2.id, input: { name: forkName } },
          user.token,
        );
        expect(notForkable.message).toBe('storage is not forkable');
        s2Doc = await storageDoc(db, s2.id);
        expect(s2Doc.status).toBe('IDLE');
        expect(
          await db.collection('cloudstorages').countDocuments({ nameKey: forkName.toLowerCase() }),
        ).toBe(0);

        const missingId = oidString();
        const archiveMissing = await gqlError(ARCHIVE_STORAGE, { id: missingId }, user.token);
        expect(archiveMissing.message).toBe('storage not found');
        const destroyMissing = await gqlError(DESTROY_STORAGE, { id: missingId }, user.token);
        expect(destroyMissing.message).toBe('storage not found');
        expect(
          await db.collection('cloudstorages').countDocuments({
            _id: new mongoose.Types.ObjectId(missingId),
          }),
        ).toBe(0);

        const s3Id = await seedCloudStorage(db, user, {
          name: `chlp13-s3-${suffix}`,
          sizeGi: 10,
          status: 'IDLE',
          resourceWorkspaceId: pgws,
          currentArchive: null,
        });
        cleanupStorageIds.push(s3Id);
        const s3Error = await gqlError(ARCHIVE_STORAGE, { id: s3Id }, user.token);
        expect(['storage not found', 'control plane unavailable']).toContain(s3Error.message);
        const s3Doc = await storageDoc(db, s3Id);
        expect(s3Doc.status).toBe('IDLE');
        expect(s3Doc.currentArchive ?? null).toBeNull();

        const s4Id = await seedCloudStorage(db, user, {
          name: `chlp13-s4-${suffix}`,
          sizeGi: 10,
          status: 'IDLE',
          resourceWorkspaceId: pgws,
          createdBy: user.userId,
          currentArchive: {
            archiveId: 'archive-s4',
            status: 'SUCCEEDED',
            fileName: 's4.tar.gz2',
            path: '/nonexistent.tar.gz2',
            usageBytes: 1024,
          },
        });
        cleanupStorageIds.push(s4Id);
        const s4Error = await gqlError(RESTORE_STORAGE, { id: s4Id }, user.token);
        expect(['control plane unavailable', 'storage has no archive']).toContain(s4Error.message);
        const s4Doc = await storageDoc(db, s4Id);
        expect(s4Doc.status).toBe('RESTORING');
        expect(s4Doc.currentRestore?.status).toBe('FAILED');
      } finally {
        if (cleanupStorageIds.length > 0) {
          await db.collection('cloudstorages').deleteMany({
            _id: { $in: cleanupStorageIds.map((id) => new mongoose.Types.ObjectId(id)) },
          });
          await db.collection('cloudstorageoperations').deleteMany({
            storageId: { $in: cleanupStorageIds },
          });
        }
      }
    },
    90_000,
  );
});

describe('API-CHLP14 运行期索引形态与重复声明清理', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CHLP14: 新增固定名索引存在、无重复 controllerId 索引、既有索引保留',
    async () => {
      const db = await getDb();
      const hostIndexes = await readIndexes(db, 'cloudhosts');
      const storageIndexes = await readIndexes(db, 'cloudstorages');
      const findIndex = (indexes: any[], name: string) =>
        indexes.find((index) => index.name === name);

      const workspaceIndex = findIndex(hostIndexes, 'cloud_host_workspace_deleted_created');
      expect(workspaceIndex).toBeDefined();
      expect(workspaceIndex!.key).toEqual({
        resourceWorkspaceId: 1,
        deletedAt: 1,
        createdAt: -1,
      });
      expect(workspaceIndex!.unique).toBeUndefined();
      expect(workspaceIndex!.partialFilterExpression).toBeUndefined();

      const statusIndex = findIndex(hostIndexes, 'cloud_host_status_deleted');
      expect(statusIndex).toBeDefined();
      expect(statusIndex!.key).toEqual({ status: 1, deletedAt: 1 });
      expect(statusIndex!.unique).toBeUndefined();
      expect(statusIndex!.partialFilterExpression).toBeUndefined();

      const controllerIdIndexes = hostIndexes.filter((index) => {
        const keys = Object.keys(index.key ?? {});
        return keys.length === 1 && keys[0] === 'controllerId' && index.key.controllerId === 1;
      });
      expect(controllerIdIndexes).toHaveLength(1);

      const storageStatusIndex = findIndex(storageIndexes, 'cloud_storage_status_updated');
      expect(storageStatusIndex).toBeDefined();
      expect(storageStatusIndex!.key).toEqual({ status: 1, updatedAt: 1 });
      expect(storageStatusIndex!.unique).toBeUndefined();
      expect(storageStatusIndex!.partialFilterExpression).toBeUndefined();

      for (const name of [
        'cloud_storage_workspace_status',
        'uniq_cloud_storage_workspace_name',
        'uniq_cloud_storage_attached_host',
        'cloud_storage_tenant',
        'cloud_storage_status_billing',
        'cloud_storage_fork_source',
      ]) {
        expect(findIndex(storageIndexes, name), `missing ${name}`).toBeDefined();
      }
    },
  );
});

describe('API-CHLP15 既有契约字段/别名/错误文案回归', () => {
  it.skipIf(!HAS_MONGO)(
    'API-CHLP15: 预制规格价格、错误语义、未登录、旧别名与契约外字段不泄露',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const pgws = await personalGlobalWorkspaceId(db, userA.userId);
      const ids: Record<string, string[]> = {};
      try {
        const specs = await gql<any>(
          `query { cloudHostSpecs { id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits } }`,
          undefined,
          userA.token,
        );
        const preset = specs.cloudHostSpecs.find((s: any) => s.name === '8C 16G 20G');
        expect(preset).toBeTruthy();
        expect(preset).toMatchObject({ name: '8C 16G 20G', hourlyCredits: 820 });

        const missingSpecQuote = await gqlError(
          `query($specId: ID!) { cloudHostSpecBillingQuote(specId: $specId) { hourlyCredits } }`,
          { specId: oidString() },
          userA.token,
        );
        expect(missingSpecQuote.message).toBe('spec not found');

        const invalidHost = await gql<any>(
          `query { cloudHost(id: "not-an-id") { id } }`,
          undefined,
          userA.token,
        );
        expect(invalidHost.cloudHost).toBeNull();

        const billing = await gql<any>(
          `query { cloudHostBillingQuote { createCredits perMinuteCredits availableBalance } }`,
          undefined,
          userA.token,
        );
        expect(billing.cloudHostBillingQuote).toMatchObject({
          createCredits: 5,
          perMinuteCredits: 1,
        });
        expect(
          billing.cloudHostBillingQuote.availableBalance === null ||
            typeof billing.cloudHostBillingQuote.availableBalance === 'number',
        ).toBe(true);

        const hostId = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          controllerId: oidString(),
          status: 'RUNNING',
          specCpu: 2,
          specMemoryGi: 4,
          specEphemeralStorageGi: 10,
        });
        const deletedId = await seedCloudHost(db, userA, {
          resourceWorkspaceId: pgws,
          controllerId: oidString(),
          status: 'STOPPED',
          deletedAt: new Date(),
        });
        track(ids, 'cloudhosts', hostId);
        track(ids, 'cloudhosts', deletedId);

        const list = await gql<any>(
          `query {
            myCloudHosts {
              id harnessTypes defaultWorkspace hasDefaultWorkspace
              defaultWorkingDirectory hasDefaultWorkingDirectory deletedAt
            }
          }`,
          undefined,
          userA.token,
        );
        expect(list.myCloudHosts.map((h: any) => h.id)).toContain(hostId);
        expect(list.myCloudHosts.map((h: any) => h.id)).not.toContain(deletedId);
        const host = list.myCloudHosts.find((h: any) => h.id === hostId);
        expect(host.defaultWorkspace).toBe(host.defaultWorkingDirectory);
        expect(host.hasDefaultWorkspace).toBe(host.hasDefaultWorkingDirectory);
        expect(Array.isArray(host.harnessTypes)).toBe(true);

        const deletedDetail = await gql<any>(
          `query($id: ID!) { cloudHost(id: $id) { id deletedAt } }`,
          { id: deletedId },
          userA.token,
        );
        expect(deletedDetail.cloudHost).toMatchObject({
          id: deletedId,
          deletedAt: expect.any(String),
        });

        const introspect = await gql<any>(
          `query {
            cloudHostType: __type(name: "CloudHost") { fields(includeDeprecated: true) { name } }
            summaryType: __type(name: "CloudStorageSummary") { fields(includeDeprecated: true) { name } }
          }`,
          undefined,
          userA.token,
        );
        const cloudHostFields = introspect.cloudHostType.fields.map((f: any) => f.name);
        const summaryFields = introspect.summaryType.fields.map((f: any) => f.name);
        for (const field of [
          'harnessTypes',
          'defaultWorkspace',
          'hasDefaultWorkspace',
          'defaultWorkingDirectory',
          'workingDirectoryId',
        ]) {
          expect(cloudHostFields).toContain(field);
        }
        expect(cloudHostFields).not.toContain('currentArchive');
        expect(cloudHostFields).not.toContain('hasCurrentArchive');
        expect(summaryFields).not.toContain('currentArchive');

        for (const [query, variables] of [
          [MY_CLOUD_HOSTS, undefined],
          [CLOUD_HOST_QUERY, { id: hostId }],
          ['query { cloudHostSpecs { id } }', undefined],
          ['query { cloudHostBillingQuote { createCredits } }', undefined],
        ] as const) {
          const err = await gqlError(query, variables, undefined);
          expect(err.message).toBe('Not authenticated');
        }
      } finally {
        await cleanupByIds(db, ids);
      }
    },
  );
});
