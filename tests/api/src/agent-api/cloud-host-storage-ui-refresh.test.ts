import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import {
  HAS_MONGO,
  HAS_REDIS,
  STORAGE_ENABLED,
  cleanupUiRefreshFixture,
  createFrontUser,
  createTeamWorkspaceFixture,
  getDb,
  gql,
  gqlError,
  gqlRaw,
  oid,
  readCloudStorageDoc,
  seedActiveSession,
  seedCloudHost,
  seedCloudHostSpec,
  seedCloudStorage,
  seedController,
  seedControllerWorkspace,
  seedSetupOperation,
  uniqueSuffix,
  updateCloudStorageStatus,
} from './cloud-host-storage-ui-refresh-support.js';

const CLOUD_HOST_FIELDS = `
  id name controllerId status failureReason deletedAt
  agentGearVersion { currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes }
`;
const CLOUD_HOST_QUERY = `query CloudHost($id: ID!) { cloudHost(id: $id) { ${CLOUD_HOST_FIELDS} } }`;

const SETUP_OPERATION_QUERY = `
  query SetupOperation($id: ID!) {
    cloudHostSetupOperation(id: $id) {
      id kind status steps { key status detail } sessionId error createdAt updatedAt
    }
  }
`;
const RETRY_SETUP_OPERATION = `
  mutation RetrySetupOperation($id: ID!) {
    retryCloudHostSetupOperation(id: $id) { id status }
  }
`;

const SPECS_QUERY = `
  query {
    cloudHostSpecs {
      id name cpu memoryGi ephemeralStorageGi unlimited isPreset hourlyCredits
    }
  }
`;
const SPEC_QUOTE_QUERY = `
  query Quote($specId: ID!) {
    cloudHostSpecBillingQuote(specId: $specId) { hourlyCredits }
  }
`;

const STOP_IMPACT_QUERY = `
  query StopImpact($id: ID!) {
    cloudHostStopImpact(id: $id) {
      activeSessionCount
      sessionsWillBeLost
      sessions { id title status acpServerType }
      storage { id name sizeGi status usageBytes hourlyCredits }
    }
  }
`;
const STOP_CLOUD_HOST = `
  mutation StopCloudHost($id: ID!, $force: Boolean) {
    stopCloudHost(id: $id, force: $force) { id status stoppedAt }
  }
`;

const CLOUD_STORAGE_FIELDS = `
  fragment CloudStorageFields on CloudStorage {
    id name sizeGi status
    currentArchive { id fileName status failureReason }
    currentRestore { id status failureReason }
    failureReason destroyedAt
    createdBy { id name }
  }
`;
const SETTINGS_OVERVIEW_STORAGES = `
  query SettingsCloudStorages {
    settingsOverview { cloudStorages { ...CloudStorageFields } }
  }
  ${CLOUD_STORAGE_FIELDS}
`;
const CLOUD_STORAGES_QUERY = `
  query CloudStorages($onlyAttachable: Boolean!, $includeDestroyed: Boolean!) {
    cloudStorages(onlyAttachable: $onlyAttachable, includeDestroyed: $includeDestroyed) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`;
const CLOUD_STORAGE_DETAIL = `
  query CloudStorageDetail($id: ID!) {
    cloudStorage(id: $id) {
      id name sizeGi status
      currentArchive { id fileName status failureReason sourcePvcReleased }
      currentRestore { id status failureReason }
      failureReason destroyedAt
    }
  }
`;

const CONTROLLERS_QUERY = `
  query {
    controllers {
      id type
      cloudHost {
        id status failureReason deletedAt
        agentGearVersion {
          currentVersion latestVersion upgradeAvailable autoUpdateIntervalMinutes
        }
      }
    }
  }
`;

function oidString(): string {
  return new mongoose.Types.ObjectId().toString();
}

function track(ids: Partial<Record<string, string[]>>, collection: string, id: string): void {
  (ids[collection] ??= []).push(id);
}

function sortById(items: Array<{ id: string }>): Array<{ id: string }> {
  return [...items].sort((a, b) => a.id.localeCompare(b.id));
}

function expectAgentGearVersionShape(version: Record<string, any>): void {
  expect(version).not.toBeNull();
  expect(version.currentVersion === null || typeof version.currentVersion === 'string').toBe(true);
  expect(version.latestVersion === null || typeof version.latestVersion === 'string').toBe(true);
  expect(typeof version.upgradeAvailable).toBe('boolean');
  expect(typeof version.autoUpdateIntervalMinutes).toBe('number');
}

describe('API-UIR1 cloudHost 启动/故障/软删/隔离契约', () => {
  it.skipIf(!HAS_MONGO)(
    'API-UIR1: cloudHost(id) 启动/故障/软删/隔离契约（需 MONGODB_URI）',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const ids: Partial<Record<string, string[]>> = {};
      try {
        const controllerId = oidString();
        track(
          ids,
          'controllers',
          await seedController(db, userA, { _id: controllerId, type: 'cloud', status: 'online' }),
        );
        const workingDirectoryId = await seedControllerWorkspace(db, userA, { controllerId });
        track(ids, 'workingdirectories', workingDirectoryId);
        const hostId = await seedCloudHost(db, userA, {
          controllerId,
          status: 'STARTING',
          failureReason: null,
          deletedAt: null,
          workingDirectoryId,
        });
        track(ids, 'cloudhosts', hostId);

        const first = await gql<any>(CLOUD_HOST_QUERY, { id: hostId }, userA.token);
        expect(first.cloudHost).toMatchObject({
          id: hostId,
          controllerId,
          status: 'STARTING',
          failureReason: null,
          deletedAt: null,
        });
        expectAgentGearVersionShape(first.cloudHost.agentGearVersion);

        await db.collection('cloudhosts').updateOne(
          { _id: oid(hostId) },
          { $set: { status: 'FAILED', failureReason: '容器启动超时' } },
        );
        const failed = await gql<any>(CLOUD_HOST_QUERY, { id: hostId }, userA.token);
        expect(failed.cloudHost).toMatchObject({
          status: 'FAILED',
          failureReason: '容器启动超时',
        });

        await db
          .collection('cloudhosts')
          .updateOne({ _id: oid(hostId) }, { $set: { deletedAt: new Date() } });
        const softDeleted = await gql<any>(CLOUD_HOST_QUERY, { id: hostId }, userA.token);
        expect(softDeleted.cloudHost).not.toBeNull();
        expect(softDeleted.cloudHost).toMatchObject({
          id: hostId,
          status: 'FAILED',
          failureReason: '容器启动超时',
        });
        expect(typeof softDeleted.cloudHost.deletedAt).toBe('string');

        const foreign = await gql<any>(CLOUD_HOST_QUERY, { id: hostId }, userB.token);
        expect(foreign.cloudHost).toBeNull();

        const missing = await gql<any>(CLOUD_HOST_QUERY, { id: oidString() }, userA.token);
        expect(missing.cloudHost).toBeNull();

        const unauth = await gqlError(CLOUD_HOST_QUERY, { id: hostId }, undefined);
        expect(unauth.message).toBe('Not authenticated');
      } finally {
        await cleanupUiRefreshFixture(db, ids);
      }
    },
  );
});

describe('API-UIR2 cloudHostSetupOperation 字段/隔离与重试错误口径', () => {
  it.skipIf(!HAS_MONGO)(
    'API-UIR2: cloudHostSetupOperation 字段/隔离与重试错误口径（需 MONGODB_URI）',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const ids: Partial<Record<string, string[]>> = {};
      try {
        const controllerId = oidString();
        track(
          ids,
          'controllers',
          await seedController(db, userA, { _id: controllerId, type: 'cloud', status: 'online' }),
        );
        const workingDirectoryId = await seedControllerWorkspace(db, userA, { controllerId });
        track(ids, 'workingdirectories', workingDirectoryId);
        const hostId = await seedCloudHost(db, userA, {
          controllerId,
          status: 'RUNNING',
          workingDirectoryId,
        });
        track(ids, 'cloudhosts', hostId);
        const operationId = await seedSetupOperation(db, {
          userId: userA.userId,
          tenantId: userA.tenantId,
          controllerId,
          hostId,
          kind: 'githubSetup',
          status: 'FAILED',
          steps: [
            { key: 'workload', status: 'SUCCEEDED', detail: null },
            { key: 'gitSetup', status: 'FAILED', detail: 'git clone failed' },
            { key: 'session', status: 'SKIPPED', detail: null },
          ],
          sessionId: null,
          error: 'git clone failed',
        });
        track(ids, 'cloud_host_setup_operations', operationId);

        const detail = await gql<any>(SETUP_OPERATION_QUERY, { id: operationId }, userA.token);
        expect(detail.cloudHostSetupOperation).toMatchObject({
          id: operationId,
          kind: 'GITHUB_SETUP',
          status: 'FAILED',
          sessionId: null,
          error: 'git clone failed',
        });
        expect(detail.cloudHostSetupOperation.steps).toEqual([
          { key: 'workload', status: 'SUCCEEDED', detail: null },
          { key: 'gitSetup', status: 'FAILED', detail: 'git clone failed' },
          { key: 'session', status: 'SKIPPED', detail: null },
        ]);
        expect(typeof detail.cloudHostSetupOperation.createdAt).toBe('string');
        expect(detail.cloudHostSetupOperation.createdAt.length).toBeGreaterThan(0);
        expect(typeof detail.cloudHostSetupOperation.updatedAt).toBe('string');
        expect(detail.cloudHostSetupOperation.updatedAt.length).toBeGreaterThan(0);

        const foreignDetail = await gql<any>(
          SETUP_OPERATION_QUERY,
          { id: operationId },
          userB.token,
        );
        expect(foreignDetail.cloudHostSetupOperation).toBeNull();

        const missingDetail = await gql<any>(
          SETUP_OPERATION_QUERY,
          { id: oidString() },
          userA.token,
        );
        expect(missingDetail.cloudHostSetupOperation).toBeNull();

        const missingRetry = await gqlError(
          RETRY_SETUP_OPERATION,
          { id: oidString() },
          userA.token,
        );
        expect(missingRetry.message).toBe('Operation not found');

        const foreignRetry = await gqlError(
          RETRY_SETUP_OPERATION,
          { id: operationId },
          userB.token,
        );
        expect(foreignRetry.message).toBe('Operation not found');

        const unauthQuery = await gqlError(
          SETUP_OPERATION_QUERY,
          { id: operationId },
          undefined,
        );
        expect(unauthQuery.message).toBe('Not authenticated');
        const unauthRetry = await gqlError(
          RETRY_SETUP_OPERATION,
          { id: operationId },
          undefined,
        );
        expect(unauthRetry.message).toBe('Not authenticated');
      } finally {
        await cleanupUiRefreshFixture(db, ids);
      }
    },
  );
});

describe('API-UIR3 cloudHostSpecs 可见性/字段/排序与不可见规格报价拒绝', () => {
  it.skipIf(!HAS_MONGO)(
    'API-UIR3: cloudHostSpecs 可见性/字段/排序与不可见规格报价拒绝（需 MONGODB_URI）',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const suffix = uniqueSuffix();
      const ids: Partial<Record<string, string[]>> = {};
      try {
        const specAId = await seedCloudHostSpec(db, {
          name: `uir3-spec-a-${suffix}`,
          cpu: 4,
          memoryGi: 8,
          ephemeralStorageGi: 20,
          whitelistEnabled: true,
          allowedTenantIds: [userA.tenantId],
        });
        const specBId = await seedCloudHostSpec(db, {
          name: `uir3-spec-b-${suffix}`,
          cpu: 1,
          memoryGi: 2,
          ephemeralStorageGi: 5,
          whitelistEnabled: true,
          allowedTenantIds: [userB.tenantId],
        });
        track(ids, 'cloudhostspecs', specAId);
        track(ids, 'cloudhostspecs', specBId);

        const listA = await gql<any>(SPECS_QUERY, undefined, userA.token);
        const specsA = listA.cloudHostSpecs as any[];
        const idsA = specsA.map((spec) => spec.id);
        expect(idsA).toContain(specAId);
        expect(idsA).not.toContain(specBId);

        const visibleA = specsA.find((spec) => spec.id === specAId);
        expect(visibleA).toMatchObject({
          id: specAId,
          name: `uir3-spec-a-${suffix}`,
          cpu: 4,
          memoryGi: 8,
          ephemeralStorageGi: 20,
          unlimited: false,
          isPreset: false,
        });
        expect(Number.isInteger(visibleA.cpu)).toBe(true);
        expect(Number.isInteger(visibleA.memoryGi)).toBe(true);
        expect(Number.isInteger(visibleA.ephemeralStorageGi)).toBe(true);
        expect(typeof visibleA.unlimited).toBe('boolean');
        expect(typeof visibleA.isPreset).toBe('boolean');
        expect(typeof visibleA.hourlyCredits).toBe('number');
        expect(specsA.every((spec) => typeof spec.hourlyCredits === 'number')).toBe(true);

        for (let i = 1; i < specsA.length; i += 1) {
          const previous = specsA[i - 1];
          const current = specsA[i];
          const compared =
            previous.cpu - current.cpu ||
            previous.memoryGi - current.memoryGi ||
            previous.ephemeralStorageGi - current.ephemeralStorageGi;
          expect(compared).toBeGreaterThanOrEqual(0);
        }

        const listB = await gql<any>(SPECS_QUERY, undefined, userB.token);
        const idsB = (listB.cloudHostSpecs as any[]).map((spec) => spec.id);
        expect(idsB).toContain(specBId);
        expect(idsB).not.toContain(specAId);

        const hiddenQuote = await gqlError(
          SPEC_QUOTE_QUERY,
          { specId: specAId },
          userB.token,
        );
        expect(hiddenQuote.message).toBe('spec not found');

        const unauth = await gqlError(SPECS_QUERY, undefined, undefined);
        expect(unauth.message).toBe('Not authenticated');
      } finally {
        await cleanupUiRefreshFixture(db, ids);
      }
    },
  );
});

describe('API-UIR4 cloudHostStopImpact 影响范围字段与强制停止契约错误', () => {
  it.skipIf(!HAS_MONGO)(
    'API-UIR4: cloudHostStopImpact 影响范围字段与 stopCloudHost(force:false) 竞态错误（需 MONGODB_URI；子步骤⑤需 Redis）',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const suffix = uniqueSuffix();
      const ids: Partial<Record<string, string[]>> = {};
      try {
        const controllerId = oidString();
        track(
          ids,
          'controllers',
          await seedController(db, userA, { _id: controllerId, type: 'cloud', status: 'online' }),
        );
        const workingDirectoryId = await seedControllerWorkspace(db, userA, { controllerId });
        track(ids, 'workingdirectories', workingDirectoryId);
        const hostId = oidString();
        const storageName = `uir4-storage-${suffix}`;
        const storageId = await seedCloudStorage(db, userA, {
          name: storageName,
          sizeGi: 10,
          status: 'ATTACHED',
          usageBytes: 2048,
          attachedCloudHostId: hostId,
          attachedControllerId: controllerId,
        });
        track(ids, 'cloudstorages', storageId);
        await seedCloudHost(db, userA, {
          _id: hostId,
          controllerId,
          status: 'RUNNING',
          storageId,
          workingDirectoryId,
        });
        track(ids, 'cloudhosts', hostId);
        const sessionIds = [
          await seedActiveSession(db, userA, {
            controllerId,
            hostId,
            title: `uir4-session-a-${suffix}`,
          }),
          await seedActiveSession(db, userA, {
            controllerId,
            hostId,
            title: `uir4-session-b-${suffix}`,
          }),
        ];
        for (const sessionId of sessionIds) track(ids, 'sessions', sessionId);

        const impact = await gql<any>(STOP_IMPACT_QUERY, { id: hostId }, userA.token);
        expect(impact.cloudHostStopImpact).toMatchObject({
          activeSessionCount: 2,
          sessionsWillBeLost: true,
        });
        expect(impact.cloudHostStopImpact.sessions).toHaveLength(2);
        for (const session of impact.cloudHostStopImpact.sessions) {
          expect(typeof session.id).toBe('string');
          expect(typeof session.title).toBe('string');
          expect(session.status).toBe('running');
          expect(typeof session.acpServerType).toBe('string');
        }
        expect(
          new Set(impact.cloudHostStopImpact.sessions.map((session: any) => session.id)),
        ).toEqual(new Set(sessionIds));
        expect(impact.cloudHostStopImpact.storage).toEqual({
          id: storageId,
          name: storageName,
          sizeGi: 10,
          status: 'ATTACHED',
          usageBytes: 2048,
          hourlyCredits: 5,
        });

        const foreign = await gqlError(STOP_IMPACT_QUERY, { id: hostId }, userB.token);
        expect(foreign.message).toBe('Cloud host not found');

        const unauth = await gqlError(STOP_IMPACT_QUERY, { id: hostId }, undefined);
        expect(unauth.message).toBe('Not authenticated');

        if (HAS_REDIS) {
          const rejected = await gqlError(
            STOP_CLOUD_HOST,
            { id: hostId, force: false },
            userA.token,
          );
          expect(rejected.message).toBe(
            'stopping this cloud host will permanently lose all active sessions',
          );
          const hostDoc = await db
            .collection('cloudhosts')
            .findOne({ _id: oid(hostId) });
          expect(hostDoc?.status).toBe('RUNNING');
          expect(hostDoc?.stoppedAt ?? null).toBeNull();
        }
      } finally {
        await cleanupUiRefreshFixture(db, ids);
      }
    },
  );
});

describe('API-UIR5 settingsOverview.cloudStorages 与 cloudStorages 一致性及筛选/隔离', () => {
  it.skipIf(!HAS_MONGO || !STORAGE_ENABLED)(
    'API-UIR5: settingsOverview.cloudStorages 与 cloudStorages 主列表/已销毁/可挂载筛选一致性（需 MONGODB_URI；CLOUD_STORAGE_ENABLED!==false）',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const suffix = uniqueSuffix();
      const ids: Partial<Record<string, string[]>> = {};
      try {
        const archivedArchive = {
          archiveId: `uir5-archived-archive-${suffix}`,
          fileName: 'archived.tar.gz2',
          path: `/archive/${suffix}/archived.tar.gz2`,
          status: 'SUCCEEDED',
          failureReason: null,
        };
        const runningArchive = {
          archiveId: `uir5-running-archive-${suffix}`,
          fileName: 'running.tar.gz2',
          path: `/archive/${suffix}/running.tar.gz2`,
          status: 'RUNNING',
          failureReason: null,
        };
        const runningRestore = {
          operationId: `uir5-running-restore-${suffix}`,
          status: 'RUNNING',
          failureReason: null,
        };
        const fixtures: Array<{ status: string; overrides?: Record<string, unknown> }> = [
          { status: 'CREATING' },
          { status: 'ATTACHING' },
          { status: 'ARCHIVED', overrides: { currentArchive: archivedArchive } },
          { status: 'ARCHIVING', overrides: { currentArchive: runningArchive } },
          { status: 'RESTORING', overrides: { currentRestore: runningRestore } },
          { status: 'DESTROYING' },
          { status: 'IDLE' },
          { status: 'DESTROYED', overrides: { destroyedAt: new Date() } },
          {
            status: 'CREATE_FAILED',
            overrides: { destroyedAt: new Date(), failureReason: 'pvc bind failed' },
          },
        ];
        const idByStatus: Record<string, string> = {};
        for (const fixture of fixtures) {
          const storageId = await seedCloudStorage(db, userA, {
            name: `uir5-${fixture.status.toLowerCase()}-${suffix}`,
            sizeGi: 10,
            status: fixture.status,
            ...(fixture.overrides ?? {}),
          });
          idByStatus[fixture.status] = storageId;
          track(ids, 'cloudstorages', storageId);
        }
        const allIds = Object.values(idByStatus);
        const listedStatuses = [
          'CREATING',
          'ATTACHING',
          'ARCHIVED',
          'ARCHIVING',
          'RESTORING',
          'DESTROYING',
          'IDLE',
        ];
        const listedIds = listedStatuses.map((status) => idByStatus[status]);

        const overview = await gql<any>(SETTINGS_OVERVIEW_STORAGES, undefined, userA.token);
        const direct = await gql<any>(
          CLOUD_STORAGES_QUERY,
          { onlyAttachable: false, includeDestroyed: false },
          userA.token,
        );
        const overviewStorages = overview.settingsOverview.cloudStorages as any[];
        const directStorages = direct.cloudStorages as any[];

        expect(directStorages).toHaveLength(listedStatuses.length);
        expect(new Set(directStorages.map((item) => item.id))).toEqual(new Set(listedIds));
        expect(sortById(overviewStorages)).toEqual(sortById(directStorages));

        for (const item of directStorages) {
          expect(typeof item.name).toBe('string');
          expect(typeof item.sizeGi).toBe('number');
          expect(typeof item.status).toBe('string');
          expect(listedStatuses).toContain(item.status);
          expect(item.destroyedAt).toBeNull();
          expect(item.createdBy).toMatchObject({
            id: userA.userId,
            name: expect.any(String),
          });
          expect(item.createdBy.name.length).toBeGreaterThan(0);
          if (item.status === 'ARCHIVING') {
            expect(item.currentArchive).toMatchObject({
              id: runningArchive.archiveId,
              fileName: runningArchive.fileName,
              status: 'RUNNING',
              failureReason: null,
            });
          } else if (item.status === 'RESTORING') {
            expect(item.currentRestore).toMatchObject({
              id: runningRestore.operationId,
              status: 'RUNNING',
              failureReason: null,
            });
          } else if (item.status === 'ARCHIVED') {
            expect(item.currentArchive).toMatchObject({
              id: archivedArchive.archiveId,
              fileName: archivedArchive.fileName,
              status: 'SUCCEEDED',
              failureReason: null,
            });
          } else {
            expect(item.currentArchive).toBeNull();
            expect(item.currentRestore).toBeNull();
          }
        }

        const withDestroyed = await gql<any>(
          CLOUD_STORAGES_QUERY,
          { onlyAttachable: false, includeDestroyed: true },
          userA.token,
        );
        const destroyedList = withDestroyed.cloudStorages as any[];
        expect(new Set(destroyedList.map((item) => item.id))).toEqual(new Set(allIds));
        for (const status of ['DESTROYED', 'CREATE_FAILED']) {
          const folded = destroyedList.find((item) => item.id === idByStatus[status]);
          expect(folded).toBeTruthy();
          expect(typeof folded.destroyedAt).toBe('string');
          if (status === 'CREATE_FAILED') {
            expect(folded.failureReason).toBe('pvc bind failed');
          }
        }

        const attachable = await gql<any>(
          CLOUD_STORAGES_QUERY,
          { onlyAttachable: true, includeDestroyed: false },
          userA.token,
        );
        const attachableList = attachable.cloudStorages as any[];
        expect(new Set(attachableList.map((item) => item.id))).toEqual(
          new Set([idByStatus.IDLE, idByStatus.ARCHIVED]),
        );

        const listB = await gql<any>(
          CLOUD_STORAGES_QUERY,
          { onlyAttachable: false, includeDestroyed: false },
          userB.token,
        );
        const idsB = new Set((listB.cloudStorages as any[]).map((item) => item.id));
        for (const id of allIds) expect(idsB.has(id)).toBe(false);

        // 工作区隔离：同一用户的团队工作区与个人全局工作区互不串用
        const team = await createTeamWorkspaceFixture(userA);
        const teamStorageId = await seedCloudStorage(db, userA, {
          name: `uir5-team-${suffix}`,
          sizeGi: 10,
          status: 'IDLE',
          tenantId: team.tenantId,
          resourceWorkspaceId: team.workspaceId,
        });
        track(ids, 'cloudstorages', teamStorageId);
        const teamList = await gql<any>(
          CLOUD_STORAGES_QUERY,
          { onlyAttachable: false, includeDestroyed: false },
          userA.token,
          { 'x-workspace-id': team.workspaceId },
        );
        const teamIds = (teamList.cloudStorages as any[]).map((item) => item.id);
        expect(teamIds).toEqual([teamStorageId]);
        expect(teamIds.some((id: string) => allIds.includes(id))).toBe(false);

        const personalAfterTeam = await gql<any>(
          CLOUD_STORAGES_QUERY,
          { onlyAttachable: false, includeDestroyed: false },
          userA.token,
        );
        expect(
          (personalAfterTeam.cloudStorages as any[]).map((item) => item.id),
        ).not.toContain(teamStorageId);
      } finally {
        await cleanupUiRefreshFixture(db, ids);
      }
    },
  );
});

describe('API-UIR6 cloudStorage 详情瞬态/失败子状态字段与状态更新后再读取', () => {
  it.skipIf(!HAS_MONGO || !STORAGE_ENABLED)(
    'API-UIR6: cloudStorage(id) 详情瞬态/失败子状态字段、状态更新后再读取与不可见语义（需 MONGODB_URI；CLOUD_STORAGE_ENABLED!==false）',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const suffix = uniqueSuffix();
      const ids: Partial<Record<string, string[]>> = {};
      try {
        const storageS1 = await seedCloudStorage(db, userA, {
          name: `uir6-s1-${suffix}`,
          sizeGi: 10,
          status: 'ARCHIVING',
          currentArchive: {
            archiveId: `ar-1-${suffix}`,
            fileName: 'data.tar.gz2',
            path: '/archive/data',
            status: 'FAILED',
            failureReason: 'archive disk full',
          },
        });
        const storageS2 = await seedCloudStorage(db, userA, {
          name: `uir6-s2-${suffix}`,
          sizeGi: 10,
          status: 'RESTORING',
          currentRestore: {
            operationId: `op-1-${suffix}`,
            status: 'FAILED',
            failureReason: 'restore pvc pending',
          },
        });
        track(ids, 'cloudstorages', storageS1);
        track(ids, 'cloudstorages', storageS2);

        const detail1 = await gql<any>(CLOUD_STORAGE_DETAIL, { id: storageS1 }, userA.token);
        const s1 = detail1.cloudStorage;
        expect(s1).toMatchObject({
          id: storageS1,
          status: 'ARCHIVING',
          currentArchive: {
            id: `ar-1-${suffix}`,
            fileName: 'data.tar.gz2',
            status: 'FAILED',
            failureReason: 'archive disk full',
            sourcePvcReleased: null,
          },
          currentRestore: null,
          destroyedAt: null,
        });
        expect(s1).toHaveProperty('failureReason');
        expect(s1.failureReason === null || typeof s1.failureReason === 'string').toBe(true);

        const detail2 = await gql<any>(CLOUD_STORAGE_DETAIL, { id: storageS2 }, userA.token);
        const s2 = detail2.cloudStorage;
        expect(s2).toMatchObject({
          id: storageS2,
          status: 'RESTORING',
          currentArchive: null,
          currentRestore: {
            id: `op-1-${suffix}`,
            status: 'FAILED',
            failureReason: 'restore pvc pending',
          },
          destroyedAt: null,
        });
        expect(s2).toHaveProperty('failureReason');

        await updateCloudStorageStatus(db, storageS1, {
          status: 'ARCHIVED',
          'currentArchive.status': 'SUCCEEDED',
          'currentArchive.failureReason': null,
        });
        const converged = await gql<any>(CLOUD_STORAGE_DETAIL, { id: storageS1 }, userA.token);
        expect(converged.cloudStorage).toMatchObject({
          id: storageS1,
          status: 'ARCHIVED',
          currentArchive: {
            id: `ar-1-${suffix}`,
            fileName: 'data.tar.gz2',
            status: 'SUCCEEDED',
            failureReason: null,
          },
          currentRestore: null,
        });
        const docAfterUpdate = await readCloudStorageDoc(db, storageS1);
        expect(docAfterUpdate?.status).toBe('ARCHIVED');
        expect(docAfterUpdate?.currentArchive?.status).toBe('SUCCEEDED');

        const foreign = await gql<any>(CLOUD_STORAGE_DETAIL, { id: storageS1 }, userB.token);
        expect(foreign.cloudStorage).toBeNull();

        const missing = await gql<any>(CLOUD_STORAGE_DETAIL, { id: oidString() }, userA.token);
        expect(missing.cloudStorage).toBeNull();

        const unauth = await gqlError(CLOUD_STORAGE_DETAIL, { id: storageS1 }, undefined);
        expect(unauth.message).toBe('Not authenticated');
      } finally {
        await cleanupUiRefreshFixture(db, ids);
      }
    },
  );
});

describe('API-UIR7 controllers.cloudHost 状态/版本投影与本地控制器差异', () => {
  it.skipIf(!HAS_MONGO)(
    'API-UIR7: controllers.cloudHost 状态/版本投影与本地控制器差异（需 MONGODB_URI）',
    async () => {
      const db = await getDb();
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const ids: Partial<Record<string, string[]>> = {};
      try {
        const cloudControllerId = oidString();
        const localControllerId = oidString();
        track(
          ids,
          'controllers',
          await seedController(db, userA, {
            _id: cloudControllerId,
            type: 'cloud',
            status: 'online',
          }),
        );
        track(
          ids,
          'controllers',
          await seedController(db, userA, {
            _id: localControllerId,
            type: 'local',
            status: 'online',
          }),
        );
        const workingDirectoryId = await seedControllerWorkspace(db, userA, {
          controllerId: cloudControllerId,
        });
        track(ids, 'workingdirectories', workingDirectoryId);
        const hostId = await seedCloudHost(db, userA, {
          controllerId: cloudControllerId,
          status: 'STARTING',
          failureReason: null,
          deletedAt: null,
          workingDirectoryId,
        });
        track(ids, 'cloudhosts', hostId);

        const first = await gql<any>(CONTROLLERS_QUERY, undefined, userA.token);
        const controllers = first.controllers as any[];
        const cloudController = controllers.find((controller) => controller.id === cloudControllerId);
        expect(cloudController).toMatchObject({
          id: cloudControllerId,
          type: 'cloud',
        });
        expect(cloudController.cloudHost).toMatchObject({
          id: hostId,
          status: 'STARTING',
          failureReason: null,
          deletedAt: null,
        });
        expectAgentGearVersionShape(cloudController.cloudHost.agentGearVersion);

        const localController = controllers.find((controller) => controller.id === localControllerId);
        expect(localController).toMatchObject({ id: localControllerId, type: 'local' });
        expect(localController.cloudHost).toBeNull();

        await db
          .collection('cloudhosts')
          .updateOne({ _id: oid(hostId) }, { $set: { status: 'STOPPING' } });
        const stopping = await gql<any>(CONTROLLERS_QUERY, undefined, userA.token);
        const stoppingHost = (stopping.controllers as any[]).find(
          (controller) => controller.id === cloudControllerId,
        )?.cloudHost;
        expect(stoppingHost).toMatchObject({ id: hostId, status: 'STOPPING' });

        await db.collection('cloudhosts').updateOne(
          { _id: oid(hostId) },
          { $set: { status: 'RUNNING', failureReason: null } },
        );
        const running = await gql<any>(CONTROLLERS_QUERY, undefined, userA.token);
        const runningHost = (running.controllers as any[]).find(
          (controller) => controller.id === cloudControllerId,
        )?.cloudHost;
        expect(runningHost).toMatchObject({
          id: hostId,
          status: 'RUNNING',
          failureReason: null,
        });

        const foreign = await gql<any>(CONTROLLERS_QUERY, undefined, userB.token);
        const foreignIds = new Set(
          (foreign.controllers as any[]).map((controller) => controller.id),
        );
        expect(foreignIds.has(cloudControllerId)).toBe(false);
        expect(foreignIds.has(localControllerId)).toBe(false);

        const unauth = await gqlError(CONTROLLERS_QUERY, undefined, undefined);
        expect(unauth.message).toBe('Not authenticated');
      } finally {
        await cleanupUiRefreshFixture(db, ids);
      }
    },
  );
});

describe('API-UIR8 契约零漂移、鉴权与非法/不存在 ID 错误口径', () => {
  it.skipIf(!HAS_MONGO)(
    'API-UIR8: 契约零漂移 introspection 字段集合、鉴权与非法 ID 错误口径（需 MONGODB_URI）',
    async () => {
      const userA = await createFrontUser();
      const introspection = `
        query Introspection {
          cloudHost: __type(name: "CloudHost") { fields { name } }
          cloudStorage: __type(name: "CloudStorage") { fields { name } }
          setupOperation: __type(name: "CloudHostSetupOperation") { fields { name } }
          stopImpact: __type(name: "CloudHostStopImpact") { fields { name } }
          spec: __type(name: "CloudHostSpec") { fields { name } }
          settingsOverview: __type(name: "SettingsOverview") { fields { name } }
          queryType: __type(name: "Query") { fields { name } }
          mutationType: __type(name: "Mutation") { fields { name } }
        }
      `;
      const expected: Record<string, string[]> = {
        cloudHost: [
          'id',
          'name',
          'controllerId',
          'status',
          'failureReason',
          'deletedAt',
          'agentGearVersion',
          'spec',
          'storage',
        ],
        cloudStorage: [
          'id',
          'name',
          'sizeGi',
          'status',
          'currentArchive',
          'currentRestore',
          'failureReason',
          'destroyedAt',
          'createdBy',
          'attachedCloudHostId',
          'archiveSpace',
        ],
        setupOperation: [
          'id',
          'kind',
          'status',
          'steps',
          'sessionId',
          'error',
          'createdAt',
          'updatedAt',
        ],
        stopImpact: ['activeSessionCount', 'sessionsWillBeLost', 'sessions', 'storage'],
        spec: [
          'id',
          'name',
          'cpu',
          'memoryGi',
          'ephemeralStorageGi',
          'unlimited',
          'isPreset',
          'hourlyCredits',
        ],
        settingsOverview: ['cloudStorages'],
        queryType: [
          'cloudHost',
          'cloudHostSpecs',
          'cloudHostSetupOperation',
          'cloudHostStopImpact',
          'settingsOverview',
          'controllers',
          'cloudStorages',
          'cloudStorage',
        ],
        mutationType: [
          'stopCloudHost',
          'upgradeCloudHostAgentGear',
          'retryCloudHostSetupOperation',
          'archiveCloudStorage',
          'restoreCloudStorageToArchive',
          'retryCloudStorageArchive',
          'refreshCloudStorageUsage',
          'destroyCloudStorage',
        ],
      };

      const schema = await gql<any>(introspection, undefined, userA.token);
      for (const [key, fields] of Object.entries(expected)) {
        const type = schema[key];
        expect(type, `type ${key}`).toBeTruthy();
        expect(Array.isArray(type.fields), `type ${key} fields`).toBe(true);
        const fieldNames = new Set(type.fields.map((field: any) => field.name));
        for (const field of fields) {
          expect(fieldNames.has(field), `${key}.${field}`).toBe(true);
        }
      }

      const unauthCases: Array<[string, Record<string, unknown> | undefined]> = [
        [CLOUD_HOST_QUERY, { id: '507f1f77bcf86cd799439011' }],
        ['query { cloudStorages { id } }', undefined],
        ['query { settingsOverview { cloudStorages { id } } }', undefined],
        ['query { controllers { id } }', undefined],
      ];
      for (const [query, variables] of unauthCases) {
        const err = await gqlError(query, variables, undefined);
        expect(err.message).toBe('Not authenticated');
      }

      const missingStorage = await gqlRaw(
        CLOUD_STORAGE_DETAIL,
        { id: '507f1f77bcf86cd799439011' },
        userA.token,
      );
      expect(missingStorage.errors).toBeUndefined();
      expect(missingStorage.data?.cloudStorage).toBeNull();

      const missingHost = await gqlRaw(
        CLOUD_HOST_QUERY,
        { id: '507f1f77bcf86cd799439011' },
        userA.token,
      );
      expect(missingHost.errors).toBeUndefined();
      expect(missingHost.data?.cloudHost).toBeNull();

      for (const id of ['507f1f77bcf86cd799439011', 'not-an-object-id']) {
        const err = await gqlError(STOP_IMPACT_QUERY, { id }, userA.token);
        expect(err.message).toBe('Cloud host not found');
        expect(err.message).not.toContain('Cannot query field');
        for (const item of err.errors) {
          expect(item.message).not.toContain('internal error');
          expect(item.message).not.toContain('stack');
        }
      }
    },
  );
});
