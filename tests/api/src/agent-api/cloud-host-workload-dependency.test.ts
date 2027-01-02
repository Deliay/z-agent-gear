import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  CLOUD_HOST_WORKLOAD_CATALOG_QUERY,
  CLOUD_HOST_WORKLOADS_QUERY,
  CONTROLLERS_QUERY,
  CREATE_HOST_MUTATION,
  HAS_MONGO,
  HARNESS_ENABLED,
  MY_HOSTS_QUERY,
  builtInOriginalVisibility,
  cleanupHistoricCloudHost,
  createContainerWorkload,
  createFrontUser,
  createFundedFrontUser,
  createHarnessWorkload,
  createStandardWorkload,
  deleteWorkload,
  ensureAdminLogin,
  findBuiltInContainers,
  getDb,
  getDefaultSpecId,
  gql,
  seedHistoricCloudHost,
  setContainerVisibility,
  stopAndDeleteHost,
  uniqueSuffix,
  updateWorkload,
  type BuiltInContainerDoc,
  type CloudHostSnapshot,
  type WorkloadItemView,
} from './cloud-host-workload-dependency-support.js';

/**
 * 云容器基础镜像展示与工作负载依赖体验修复（Issue #974）后端 API 集成测试。
 *
 * Spec：docs/engineering/plan/20270102-feat-cloud-host-image-display-and-dependency-api-spec.md
 * 覆盖 API-CHD-1 ~ API-CHD-7；环境门控：HARNESS_ENABLED=true 且 MONGODB_URI 就绪。
 */

interface CatalogData {
  cloudHostWorkloadCatalog: WorkloadItemView[];
}

interface RuntimeWorkloadsData {
  cloudHostWorkloads: WorkloadItemView[];
}

interface CreateHostData {
  createCloudHost: CloudHostSnapshot;
}

interface MyHostsData {
  myCloudHosts: Array<{
    id: string;
    name: string;
    status: string;
    containerKey: string;
    containerDisplayName: string;
  }>;
}

interface ControllersData {
  controllers: Array<{
    id: string;
    name: string;
    type: string;
    status: string;
    cloudHost: {
      id: string;
      containerKey: string;
      containerDisplayName: string;
    } | null;
  }>;
}

const SKIP_REASON = [
  !HARNESS_ENABLED ? 'HARNESS_ENABLED=true' : null,
  !HAS_MONGO ? 'MONGODB_URI' : null,
]
  .filter(Boolean)
  .join(' and ');

describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)(
  SKIP_REASON
    ? `Cloud host image display & workload dependency API (API-CHD-1~7) [skipped: requires ${SKIP_REASON}]`
    : 'Cloud host image display & workload dependency API (API-CHD-1~7)',
  () => {
    let adminToken = '';
    let db: mongoose.mongo.Db;
    let ubuntuDoc: BuiltInContainerDoc;
    let nixosDoc: BuiltInContainerDoc;
    let originalVisibility: {
      ubuntu: ReturnType<typeof builtInOriginalVisibility>;
      nixos: ReturnType<typeof builtInOriginalVisibility>;
    };
    const createdWorkloadIds: string[] = [];

    beforeAll(async () => {
      adminToken = await ensureAdminLogin();
      db = await getDb();
      const docs = await findBuiltInContainers(db);
      ubuntuDoc = docs.ubuntu;
      nixosDoc = docs.nixos;
      originalVisibility = {
        ubuntu: builtInOriginalVisibility(docs.ubuntu),
        nixos: builtInOriginalVisibility(docs.nixos),
      };
      expect(originalVisibility.ubuntu.containerKey).toBe('ubuntu-container');
      expect(originalVisibility.nixos.containerKey).toBe('nixos-container');
      // 夹具基线：归一内置镜像可见性为 PUBLIC，afterAll 恢复原始配置。
      await setContainerVisibility(adminToken, String(ubuntuDoc._id), 'PUBLIC', []);
      await setContainerVisibility(adminToken, String(nixosDoc._id), 'PUBLIC', []);
    }, 30_000);

    afterAll(async () => {
      for (const id of [...createdWorkloadIds].reverse()) {
        await deleteWorkload(adminToken, id);
      }
      if (adminToken && ubuntuDoc && nixosDoc) {
        await setContainerVisibility(
          adminToken,
          String(ubuntuDoc._id),
          originalVisibility.ubuntu.visibility,
          originalVisibility.ubuntu.visibleTenantIds,
        );
        await setContainerVisibility(
          adminToken,
          String(nixosDoc._id),
          originalVisibility.nixos.visibility,
          originalVisibility.nixos.visibleTenantIds,
        );
        // 断言内置镜像可见性已精确恢复，避免残留影响后续套件。
        for (const [doc, original] of [
          [ubuntuDoc, originalVisibility.ubuntu],
          [nixosDoc, originalVisibility.nixos],
        ] as const) {
          const restored = await db.collection('cloudworkloads').findOne({ _id: doc._id });
          expect(String(restored?.visibility ?? 'public').toUpperCase()).toBe(original.visibility);
          expect(
            (Array.isArray(restored?.visibleTenantIds)
              ? (restored!.visibleTenantIds as unknown[]).map(String)
              : []
            ).sort(),
          ).toEqual([...original.visibleTenantIds].sort());
        }
      }
    }, 30_000);

    it('API-CHD-1: 创建期目录返回可读依赖（顺序/展示名/类型/容器剔除/兼容字段原样）', async () => {
      const s = uniqueSuffix();
      const ubuntuId = String(ubuntuDoc._id);
      const depA = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-dep-a-${s}`,
        dependsOnWorkloadIds: [ubuntuId],
      });
      const depB = await createHarnessWorkload(adminToken, createdWorkloadIds, {
        name: `cs-dep-b-name-${s}`,
        harnessKey: `csdpb${s}`.slice(0, 32),
        displayName: `Readable Dep B ${s}`,
      });
      const sharedDep = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-shared-${s}`,
      });
      const hiddenDep = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-hidden-dep-${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      const parent = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-parent-catalog-${s}`,
        dependsOnWorkloadIds: [depA, ubuntuId, depB, hiddenDep, sharedDep],
      });
      const userA = await createFrontUser();

      const res = await gql<CatalogData>(
        CLOUD_HOST_WORKLOAD_CATALOG_QUERY,
        { containerKey: 'ubuntu-container' },
        userA.token,
      );
      expect(res.errors).toBeUndefined();
      const items = res.data?.cloudHostWorkloadCatalog ?? [];
      expect(items.some((item) => item.workloadId === parent)).toBe(true);
      expect(items.every((item) => item.workloadKind !== 'CONTAINER')).toBe(true);

      const parentItem = items.find((item) => item.workloadId === parent);
      expect(parentItem).toBeTruthy();
      expect(parentItem?.dependsOnWorkloadIds).toEqual([
        depA,
        ubuntuId,
        depB,
        hiddenDep,
        sharedDep,
      ]);
      expect(parentItem?.dependsOnWorkloads).toEqual([
        {
          workloadId: depA,
          name: `cs-dep-a-${s}`,
          displayName: `cs-dep-a-${s}`,
          workloadKind: 'STANDARD',
        },
        {
          workloadId: depB,
          name: `cs-dep-b-name-${s}`,
          displayName: `Readable Dep B ${s}`,
          workloadKind: 'HARNESS',
        },
        {
          workloadId: sharedDep,
          name: `cs-shared-${s}`,
          displayName: `cs-shared-${s}`,
          workloadKind: 'STANDARD',
        },
      ]);
      expect(parentItem?.containerKey).toBe('ubuntu-container');
      expect(
        (parentItem?.dependsOnWorkloads ?? []).some((dep) => dep.workloadKind === 'CONTAINER'),
      ).toBe(false);

      const depAItem = items.find((item) => item.workloadId === depA);
      expect(depAItem?.dependsOnWorkloads).toEqual([]);
      const sharedItem = items.find((item) => item.workloadId === sharedDep);
      expect(sharedItem?.dependsOnWorkloads).toEqual([]);
      const serializedDeps = JSON.stringify(parentItem?.dependsOnWorkloads);
      expect(serializedDeps).not.toContain(ubuntuId);
      expect(serializedDeps).not.toContain(hiddenDep);
      expect(serializedDeps).not.toContain(`cs-hidden-dep-${s}`);
    }, 60_000);

    it('API-CHD-2: 隐藏与租户专属依赖在派生字段省略、不泄露名称/存在性，兼容字段原样', async () => {
      const s = uniqueSuffix();
      const ubuntuId = String(ubuntuDoc._id);
      const userA = await createFrontUser();
      const userB = await createFrontUser();
      const hiddenStd = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-hidden-std-${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      const tenantOnlyStd = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-tenant-only-${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [userA.tenantId],
      });
      const parentPublic = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-parent-vis-${s}`,
        visibility: 'PUBLIC',
        dependsOnWorkloadIds: [hiddenStd, tenantOnlyStd, ubuntuId],
      });
      const parentTenantHidden = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-parent-tenant-hidden-${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [userA.tenantId],
        dependsOnWorkloadIds: [ubuntuId],
      });

      const resA = await gql<CatalogData>(CLOUD_HOST_WORKLOAD_CATALOG_QUERY, undefined, userA.token);
      expect(resA.errors).toBeUndefined();
      const itemsA = resA.data?.cloudHostWorkloadCatalog ?? [];
      const parentPublicA = itemsA.find((item) => item.workloadId === parentPublic);
      expect(parentPublicA).toBeTruthy();
      expect(parentPublicA?.dependsOnWorkloadIds).toEqual([hiddenStd, tenantOnlyStd, ubuntuId]);
      expect(parentPublicA?.dependsOnWorkloads).toEqual([
        {
          workloadId: tenantOnlyStd,
          name: `cs-tenant-only-${s}`,
          displayName: `cs-tenant-only-${s}`,
          workloadKind: 'STANDARD',
        },
      ]);
      const parentTenantHiddenA = itemsA.find((item) => item.workloadId === parentTenantHidden);
      expect(parentTenantHiddenA).toBeTruthy();
      expect(parentTenantHiddenA?.dependsOnWorkloads).toEqual([]);
      expect(itemsA.some((item) => item.workloadId === hiddenStd)).toBe(false);

      const resB = await gql<CatalogData>(CLOUD_HOST_WORKLOAD_CATALOG_QUERY, undefined, userB.token);
      expect(resB.errors).toBeUndefined();
      const itemsB = resB.data?.cloudHostWorkloadCatalog ?? [];
      const parentPublicB = itemsB.find((item) => item.workloadId === parentPublic);
      expect(parentPublicB).toBeTruthy();
      expect(parentPublicB?.dependsOnWorkloadIds).toEqual([hiddenStd, tenantOnlyStd, ubuntuId]);
      expect(parentPublicB?.dependsOnWorkloads).toEqual([]);
      expect(itemsB.some((item) => item.workloadId === parentTenantHidden)).toBe(false);
      expect(itemsB.some((item) => item.workloadId === hiddenStd)).toBe(false);
      expect(itemsB.some((item) => item.workloadId === tenantOnlyStd)).toBe(false);
      const serializedB = JSON.stringify(resB);
      expect(serializedB).not.toContain(`cs-hidden-std-${s}`);
      expect(serializedB).not.toContain(`cs-tenant-only-${s}`);
      expect(serializedB).not.toContain(`cs-parent-tenant-hidden-${s}`);
      const serializedDepsB = JSON.stringify(parentPublicB?.dependsOnWorkloads);
      expect(serializedDepsB).not.toContain(hiddenStd);
      expect(serializedDepsB).not.toContain(tenantOnlyStd);
    }, 60_000);

    it('API-CHD-3: 已删除/缺失依赖在派生字段省略且不泄露名称与 ID，父项保留', async () => {
      const s = uniqueSuffix();
      const ubuntuId = String(ubuntuDoc._id);
      const tempDep = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-temp-dep-${s}`,
        visibility: 'PUBLIC',
      });
      const parentDeleted = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-parent-deleted-${s}`,
        visibility: 'PUBLIC',
        dependsOnWorkloadIds: [tempDep, ubuntuId],
      });
      const keepDep = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-keep-dep-${s}`,
        visibility: 'PUBLIC',
      });
      const parentDeleted2 = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-parent-deleted2-${s}`,
        visibility: 'PUBLIC',
        dependsOnWorkloadIds: [tempDep, keepDep],
      });

      const deleted = await deleteWorkload(adminToken, tempDep);
      expect(deleted).toBe(true);
      expect(
        await db.collection('cloudworkloads').findOne({ _id: new mongoose.Types.ObjectId(tempDep) }),
      ).toBeNull();

      const userA = await createFrontUser();
      const res = await gql<CatalogData>(CLOUD_HOST_WORKLOAD_CATALOG_QUERY, undefined, userA.token);
      expect(res.errors).toBeUndefined();
      const items = res.data?.cloudHostWorkloadCatalog ?? [];
      const parentDeletedItem = items.find((item) => item.workloadId === parentDeleted);
      const parentDeleted2Item = items.find((item) => item.workloadId === parentDeleted2);
      expect(parentDeletedItem).toBeTruthy();
      expect(parentDeleted2Item).toBeTruthy();
      expect(parentDeletedItem?.dependsOnWorkloadIds).toEqual([tempDep, ubuntuId]);
      expect(parentDeletedItem?.dependsOnWorkloads).toEqual([]);
      expect(parentDeleted2Item?.dependsOnWorkloadIds).toEqual([tempDep, keepDep]);
      expect(parentDeleted2Item?.dependsOnWorkloads).toEqual([
        {
          workloadId: keepDep,
          name: `cs-keep-dep-${s}`,
          displayName: `cs-keep-dep-${s}`,
          workloadKind: 'STANDARD',
        },
      ]);
      expect(JSON.stringify(parentDeleted2Item?.dependsOnWorkloads)).not.toContain(tempDep);
      expect(JSON.stringify(parentDeleted2Item?.dependsOnWorkloads)).not.toContain(
        `cs-temp-dep-${s}`,
      );
      expect(items.some((item) => item.workloadId === tempDep)).toBe(false);
    }, 60_000);

    it('API-CHD-4: 运行期 cloudHostWorkloads 返回同口径可读依赖（宿主兼容过滤 + 容器/隐藏剔除）', async () => {
      const s = uniqueSuffix();
      const ubuntuId = String(ubuntuDoc._id);
      const nixosId = String(nixosDoc._id);
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const nixosStd = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-rt-nixos-${s}`,
        dependsOnWorkloadIds: [nixosId],
      });
      const visibleDep = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-rt-dep-${s}`,
        dependsOnWorkloadIds: [nixosId],
      });
      const runtimeParent = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-rt-parent-${s}`,
        dependsOnWorkloadIds: [visibleDep, nixosId],
      });
      const hiddenStd = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-rt-hidden-${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      const runtimeParentWithHidden = await createStandardWorkload(
        adminToken,
        createdWorkloadIds,
        {
          name: `cs-rt-parent-hidden-${s}`,
          dependsOnWorkloadIds: [visibleDep, hiddenStd],
        },
      );
      const hiddenParent = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-rt-hidden-parent-${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [],
        dependsOnWorkloadIds: [nixosId],
      });
      const ubuntuOnlyStd = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-rt-ubuntu-${s}`,
        dependsOnWorkloadIds: [ubuntuId],
      });

      let hostId = '';
      try {
        const created = await gql<CreateHostData>(
          CREATE_HOST_MUTATION,
          {
            input: {
              name: `cs-rt-host-${s}`,
              specId,
              containerKey: 'nixos-container',
              harnessKeys: [],
              createDefaultSession: false,
            },
          },
          funded.token,
        );
        expect(created.errors).toBeUndefined();
        const host = created.data?.createCloudHost;
        expect(host).toBeTruthy();
        hostId = host!.id;
        expect(host).toMatchObject({
          status: 'STARTING',
          containerKey: 'nixos-container',
        });

        const res = await gql<RuntimeWorkloadsData>(
          CLOUD_HOST_WORKLOADS_QUERY,
          { controllerId: host!.controllerId },
          funded.token,
        );
        expect(res.errors).toBeUndefined();
        const items = res.data?.cloudHostWorkloads ?? [];
        expect(items.some((item) => item.workloadKind === 'CONTAINER')).toBe(false);
        for (const expectedId of [runtimeParent, runtimeParentWithHidden, visibleDep, nixosStd]) {
          expect(items.some((item) => item.workloadId === expectedId)).toBe(true);
        }
        expect(items.some((item) => item.workloadId === ubuntuOnlyStd)).toBe(false);
        expect(items.some((item) => item.workloadId === hiddenStd)).toBe(false);
        expect(items.some((item) => item.workloadId === hiddenParent)).toBe(false);

        const runtimeParentItem = items.find((item) => item.workloadId === runtimeParent);
        expect(runtimeParentItem?.dependsOnWorkloadIds).toEqual([visibleDep, nixosId]);
        expect(runtimeParentItem?.dependsOnWorkloads).toEqual([
          {
            workloadId: visibleDep,
            name: `cs-rt-dep-${s}`,
            displayName: `cs-rt-dep-${s}`,
            workloadKind: 'STANDARD',
          },
        ]);
        expect(JSON.stringify(runtimeParentItem?.dependsOnWorkloads)).not.toContain(nixosId);

        const withHiddenItem = items.find(
          (item) => item.workloadId === runtimeParentWithHidden,
        );
        expect(withHiddenItem?.dependsOnWorkloadIds).toEqual([visibleDep, hiddenStd]);
        expect(withHiddenItem?.dependsOnWorkloads).toEqual([
          {
            workloadId: visibleDep,
            name: `cs-rt-dep-${s}`,
            displayName: `cs-rt-dep-${s}`,
            workloadKind: 'STANDARD',
          },
        ]);
        const withHiddenSerialized = JSON.stringify(withHiddenItem?.dependsOnWorkloads);
        expect(withHiddenSerialized).not.toContain(hiddenStd);
        expect(withHiddenSerialized).not.toContain(`cs-rt-hidden-${s}`);

        expect(items.find((item) => item.workloadId === nixosStd)?.dependsOnWorkloads).toEqual([]);
        expect(items.find((item) => item.workloadId === visibleDep)?.dependsOnWorkloads).toEqual([]);
      } finally {
        await stopAndDeleteHost(funded.token, hostId);
      }
    }, 90_000);

    it('API-CHD-5: 未登录鉴权与跨租户/跨用户隔离', async () => {
      const s = uniqueSuffix();
      const ubuntuId = String(ubuntuDoc._id);
      const userA = await createFundedFrontUser();
      const userB = await createFrontUser();
      const specId = await getDefaultSpecId(userA.token);
      const tenantHiddenParent = await createStandardWorkload(adminToken, createdWorkloadIds, {
        name: `cs-auth-parent-${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [userA.tenantId],
        dependsOnWorkloadIds: [ubuntuId],
      });

      let hostId = '';
      try {
        const created = await gql<CreateHostData>(
          CREATE_HOST_MUTATION,
          {
            input: {
              name: `cs-auth-host-${s}`,
              specId,
              containerKey: 'nixos-container',
              harnessKeys: [],
              createDefaultSession: false,
            },
          },
          userA.token,
        );
        expect(created.errors).toBeUndefined();
        const host = created.data?.createCloudHost;
        expect(host).toBeTruthy();
        hostId = host!.id;
        const controllerA = host!.controllerId;

        const unauthCatalog = await gql<CatalogData>(CLOUD_HOST_WORKLOAD_CATALOG_QUERY);
        expect(unauthCatalog.errors?.[0]?.message).toBe('Not authenticated');
        const unauthWorkloads = await gql<RuntimeWorkloadsData>(CLOUD_HOST_WORKLOADS_QUERY, {
          controllerId: controllerA,
        });
        expect(unauthWorkloads.errors?.[0]?.message).toBe('Not authenticated');

        const resA = await gql<CatalogData>(CLOUD_HOST_WORKLOAD_CATALOG_QUERY, undefined, userA.token);
        expect(resA.errors).toBeUndefined();
        const tenantHiddenA = (resA.data?.cloudHostWorkloadCatalog ?? []).find(
          (item) => item.workloadId === tenantHiddenParent,
        );
        expect(tenantHiddenA).toBeTruthy();
        expect(tenantHiddenA?.dependsOnWorkloads).toEqual([]);

        const resB = await gql<CatalogData>(CLOUD_HOST_WORKLOAD_CATALOG_QUERY, undefined, userB.token);
        expect(resB.errors).toBeUndefined();
        const itemsB = resB.data?.cloudHostWorkloadCatalog ?? [];
        expect(itemsB.some((item) => item.workloadId === tenantHiddenParent)).toBe(false);
        const serializedB = JSON.stringify(resB);
        expect(serializedB).not.toContain(`cs-auth-parent-${s}`);
        expect(serializedB).not.toContain(tenantHiddenParent);

        const foreignWorkloads = await gql<RuntimeWorkloadsData>(
          CLOUD_HOST_WORKLOADS_QUERY,
          { controllerId: controllerA },
          userB.token,
        );
        expect(foreignWorkloads.errors?.[0]?.message).toBe('Cloud host not found');
        expect(foreignWorkloads.data?.cloudHostWorkloads ?? null).toBeNull();
      } finally {
        await stopAndDeleteHost(userA.token, hostId);
      }
    }, 90_000);

    it('API-CHD-6: 创建响应/读取接口含基础镜像字段，历史无快照行读侧回退 Ubuntu', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const legacyId = await seedHistoricCloudHost(db, funded, {
        name: `cs-snap-legacy-${s}`,
      });
      let hostId = '';
      try {
        const created = await gql<CreateHostData>(
          CREATE_HOST_MUTATION,
          {
            input: {
              name: `cs-snap-nixos-${s}`,
              specId,
              containerKey: 'nixos-container',
              harnessKeys: [],
              createDefaultSession: false,
            },
          },
          funded.token,
        );
        expect(created.errors).toBeUndefined();
        const host = created.data?.createCloudHost;
        expect(host).toBeTruthy();
        hostId = host!.id;
        expect(host).toMatchObject({
          status: 'STARTING',
          containerKey: 'nixos-container',
          containerDisplayName: nixosDoc.displayName,
        });

        const hostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(host!.id) });
        expect(hostDoc).toBeTruthy();
        expect(hostDoc?.containerKey).toBe('nixos-container');
        expect(hostDoc?.containerDisplayName).toBe(nixosDoc.displayName);
        expect(hostDoc?.containerImage).toBe(nixosDoc.containerImage);
        expect(String(hostDoc?.containerWorkloadId)).toBe(String(nixosDoc._id));

        const mineRes = await gql<MyHostsData>(MY_HOSTS_QUERY, undefined, funded.token);
        expect(mineRes.errors).toBeUndefined();
        const hosts = mineRes.data?.myCloudHosts ?? [];
        const newHost = hosts.find((item) => item.id === host!.id);
        expect(newHost).toMatchObject({
          name: `cs-snap-nixos-${s}`,
          containerKey: 'nixos-container',
          containerDisplayName: nixosDoc.displayName,
        });
        const legacyHost = hosts.find((item) => item.id === legacyId.toString());
        expect(legacyHost).toMatchObject({
          containerKey: 'ubuntu-container',
          containerDisplayName: 'Ubuntu',
        });
        const legacyDoc = await db.collection('cloudhosts').findOne({ _id: legacyId });
        expect(legacyDoc?.containerKey ?? null).toBeNull();
        expect(legacyDoc?.containerDisplayName ?? null).toBeNull();

        const ctrlRes = await gql<ControllersData>(CONTROLLERS_QUERY, undefined, funded.token);
        expect(ctrlRes.errors).toBeUndefined();
        const controller = (ctrlRes.data?.controllers ?? []).find(
          (item) => item.id === host!.controllerId,
        );
        expect(controller).toBeTruthy();
        expect(controller?.type).toBe('cloud');
        expect(controller?.cloudHost).toMatchObject({
          id: host!.id,
          containerKey: 'nixos-container',
          containerDisplayName: nixosDoc.displayName,
        });
        const legacyController = (ctrlRes.data?.controllers ?? []).find(
          (item) => item.cloudHost?.id === legacyId.toString(),
        );
        expect(legacyController).toBeUndefined();
      } finally {
        await stopAndDeleteHost(funded.token, hostId);
        await cleanupHistoricCloudHost(db, [legacyId]);
      }
    }, 90_000);

    it('API-CHD-7: 基础镜像展示名快照口径——管理员改名不影响已创建云容器', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const customKey = `cs-snap-${s}`;
      const snapshotDisplayName = `Snapshot Image ${s}`;
      const renamedDisplayName = `Renamed Image ${s}`;
      const customImage = `registry.example.com/cs-snap:${s}`;
      const customContainerId = await createContainerWorkload(adminToken, createdWorkloadIds, {
        name: `cs-snap-img-${s}`,
        containerKey: customKey,
        displayName: snapshotDisplayName,
        containerImage: customImage,
        visibility: 'PUBLIC',
      });

      let hostId = '';
      try {
        const created = await gql<CreateHostData>(
          CREATE_HOST_MUTATION,
          {
            input: {
              name: `cs-snap-custom-${s}`,
              specId,
              containerKey: customKey,
              harnessKeys: [],
              createDefaultSession: false,
            },
          },
          funded.token,
        );
        expect(created.errors).toBeUndefined();
        const host = created.data?.createCloudHost;
        expect(host).toBeTruthy();
        hostId = host!.id;
        expect(host).toMatchObject({
          status: 'STARTING',
          containerKey: customKey,
          containerDisplayName: snapshotDisplayName,
        });

        const hostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(host!.id) });
        expect(hostDoc).toBeTruthy();
        expect(hostDoc?.containerKey).toBe(customKey);
        expect(hostDoc?.containerDisplayName).toBe(snapshotDisplayName);
        expect(hostDoc?.containerImage).toBe(customImage);
        expect(String(hostDoc?.containerWorkloadId)).toBe(customContainerId);

        const updated = await updateWorkload(adminToken, customContainerId, {
          displayName: renamedDisplayName,
        });
        expect(updated.id).toBe(customContainerId);
        expect(updated.displayName).toBe(renamedDisplayName);
        expect(updated.containerKey).toBe(customKey);
        expect(updated.containerImage).toBe(customImage);
        expect(updated.visibility).toBe('PUBLIC');
        const updatedDoc = await db
          .collection('cloudworkloads')
          .findOne({ _id: new mongoose.Types.ObjectId(customContainerId) });
        expect(updatedDoc?.displayName).toBe(renamedDisplayName);

        const mineRes = await gql<MyHostsData>(MY_HOSTS_QUERY, undefined, funded.token);
        expect(mineRes.errors).toBeUndefined();
        const mine = (mineRes.data?.myCloudHosts ?? []).find((item) => item.id === host!.id);
        expect(mine).toMatchObject({
          containerKey: customKey,
          containerDisplayName: snapshotDisplayName,
        });
        expect(JSON.stringify(mine)).not.toContain(renamedDisplayName);

        const ctrlRes = await gql<ControllersData>(CONTROLLERS_QUERY, undefined, funded.token);
        expect(ctrlRes.errors).toBeUndefined();
        const controller = (ctrlRes.data?.controllers ?? []).find(
          (item) => item.id === host!.controllerId,
        );
        expect(controller).toBeTruthy();
        expect(controller?.type).toBe('cloud');
        expect(controller?.cloudHost).toMatchObject({
          id: host!.id,
          containerKey: customKey,
          containerDisplayName: snapshotDisplayName,
        });
        expect(JSON.stringify(controller?.cloudHost)).not.toContain(renamedDisplayName);
      } finally {
        await stopAndDeleteHost(funded.token, hostId);
      }
    }, 90_000);
  },
);
