import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  HAS_MONGO,
  HARNESS_ENABLED,
  CAPABILITIES_QUERY,
  CREATE_HOST_MUTATION,
  MY_HOSTS_QUERY,
  adminCreateWorkload,
  adminDeleteWorkload,
  cleanupHistoricCloudHost,
  createFrontUser,
  createFundedFrontUser,
  ensureAdminLogin,
  findBuiltInContainers,
  getBillingAccountId,
  getDb,
  getDefaultSpecId,
  gql,
  seedHistoricCloudHost,
  setContainerVisibility,
  snapshotUserSideEffects,
  stopAndDeleteHost,
  uniqueSuffix,
  type BuiltInContainerCapture,
  type UserSideEffectsSnapshot,
} from './cloud-host-container-selection-support.js';

/**
 * 云容器基础镜像创建、可见性校验与 Harness 联动修复（Issue #970）后端 API 集成测试。
 *
 * Spec：docs/engineering/plan/20270102-fix-cloud-host-container-selection-api-spec.md
 * 覆盖 API-CH-CS1 ~ API-CH-CS10；环境门控：HARNESS_ENABLED=true 且 MONGODB_URI 就绪。
 */

function visibilityInput(raw: unknown): 'PUBLIC' | 'HIDDEN' {
  return String(raw ?? 'public').trim().toLowerCase() === 'hidden' ? 'HIDDEN' : 'PUBLIC';
}

function expectNoSideEffectsAdded(
  before: UserSideEffectsSnapshot,
  after: UserSideEffectsSnapshot,
): void {
  expect(after.hostIds).toEqual(before.hostIds);
  expect(after.invoices.map((item) => item.id)).toEqual(before.invoices.map((item) => item.id));
  expect(after.controllerIds).toEqual(before.controllerIds);
  expect(after.cloudControllerIds).toEqual(before.cloudControllerIds);
  expect(after.controllerKeys).toEqual(before.controllerKeys);
  expect(after.availableBalance).toBe(before.availableBalance);
  expect(after.db).toEqual(before.db);
}

function workloadPlanIds(container: Record<string, unknown> | null): string[] {
  const plan = (container?.workloadPlan ?? []) as Array<{ workloadId?: unknown }>;
  return plan.map((entry) => String(entry.workloadId));
}

describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)(
  'Cloud host container selection API (API-CH-CS1~CS10)',
  () => {
    let adminToken = '';
    let db: mongoose.mongo.Db;
    let capture: BuiltInContainerCapture;
    const createdWorkloadIds: string[] = [];
    const suffix = uniqueSuffix();

    beforeAll(async () => {
      adminToken = await ensureAdminLogin();
      db = await getDb();
      const docs = await findBuiltInContainers(db);
      capture = {
        ubuntu: docs.ubuntu,
        nixos: docs.nixos,
        original: {
          ubuntu: {
            visibility: visibilityInput(docs.ubuntu.visibility),
            visibleTenantIds: Array.isArray(docs.ubuntu.visibleTenantIds)
              ? docs.ubuntu.visibleTenantIds.map(String)
              : [],
            containerKey: docs.ubuntu.containerKey,
          },
          nixos: {
            visibility: visibilityInput(docs.nixos.visibility),
            visibleTenantIds: Array.isArray(docs.nixos.visibleTenantIds)
              ? docs.nixos.visibleTenantIds.map(String)
              : [],
            containerKey: docs.nixos.containerKey,
          },
        },
      };
      expect(capture.original.ubuntu.containerKey).toBe('ubuntu-container');
      expect(capture.original.nixos.containerKey).toBe('nixos-container');
      // 夹具基线：归一内置镜像为 PUBLIC，afterAll 恢复原始配置
      await setContainerVisibility(adminToken, String(docs.ubuntu._id), 'PUBLIC', []);
      await setContainerVisibility(adminToken, String(docs.nixos._id), 'PUBLIC', []);
    }, 30_000);

    afterAll(async () => {
      for (const id of [...createdWorkloadIds].reverse()) {
        await adminDeleteWorkload(adminToken, id);
      }
      if (capture && adminToken) {
        await setContainerVisibility(
          adminToken,
          String(capture.ubuntu._id),
          capture.original.ubuntu.visibility as 'PUBLIC' | 'HIDDEN',
          capture.original.ubuntu.visibleTenantIds,
        ).catch(() => undefined);
        await setContainerVisibility(
          adminToken,
          String(capture.nixos._id),
          capture.original.nixos.visibility as 'PUBLIC' | 'HIDDEN',
          capture.original.nixos.visibleTenantIds,
        ).catch(() => undefined);
      }
    }, 30_000);

    async function createContainerWorkload(input: {
      containerKey: string;
      containerImage: string;
      displayName?: string;
      visibility?: 'PUBLIC' | 'HIDDEN';
      visibleTenantIds?: string[];
    }): Promise<string> {
      const created = await adminCreateWorkload(adminToken, {
        name: `cs-c-${input.containerKey}-${suffix}`.slice(0, 64),
        displayName: input.displayName ?? input.containerKey,
        workloadKind: 'CONTAINER',
        containerKey: input.containerKey,
        containerImage: input.containerImage,
        visibility: input.visibility ?? 'PUBLIC',
        visibleTenantIds: input.visibleTenantIds ?? [],
      });
      createdWorkloadIds.push(created.id);
      return created.id;
    }

    async function createHarnessWorkload(input: {
      harnessKey: string;
      displayName: string;
      dependsOnWorkloadIds?: string[];
      visibility?: 'PUBLIC' | 'HIDDEN';
      visibleTenantIds?: string[];
    }): Promise<string> {
      const created = await adminCreateWorkload(adminToken, {
        name: `cs-h-${input.harnessKey}-${suffix}`.slice(0, 64),
        displayName: input.displayName,
        workloadKind: 'HARNESS',
        harnessKey: input.harnessKey,
        acpCommand: 'qa-acp',
        acpArgs: [],
        initScript: 'echo ok',
        dependsOnWorkloadIds: input.dependsOnWorkloadIds ?? [],
        visibility: input.visibility ?? 'PUBLIC',
        visibleTenantIds: input.visibleTenantIds ?? [],
      });
      createdWorkloadIds.push(created.id);
      return created.id;
    }

    async function createStandardWorkload(input: {
      name: string;
      dependsOnWorkloadIds?: string[];
      visibility?: 'PUBLIC' | 'HIDDEN';
      visibleTenantIds?: string[];
    }): Promise<string> {
      // admin-api 约束：STANDARD 不得携带 harness config（含 displayName），展示名回退 name
      const created = await adminCreateWorkload(adminToken, {
        name: input.name,
        workloadKind: 'STANDARD',
        initScript: 'echo ok',
        dependsOnWorkloadIds: input.dependsOnWorkloadIds ?? [],
        visibility: input.visibility ?? 'PUBLIC',
        visibleTenantIds: input.visibleTenantIds ?? [],
      });
      createdWorkloadIds.push(created.id);
      return created.id;
    }

    it('API-CH-CS1: capabilities derives harness containerKey and preserves visibility filtering', async () => {
      const s = uniqueSuffix();
      const ubuntuId = String(capture.ubuntu._id);
      const nixosId = String(capture.nixos._id);
      const hiddenContainerKey = `cs-hidden-${s}`;
      const hiddenContainerId = await createContainerWorkload({
        containerKey: hiddenContainerKey,
        containerImage: `registry.example.com/cs-hidden:${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });

      const userA = await createFrontUser();
      const userB = await createFrontUser();

      const genericKey = `g_${s}`;
      const ubuntuHKey = `u_h_${s}`;
      const nixosHKey = `n_h_${s}`;
      const transitiveKey = `tr_h_${s}`;
      const hiddenHKey = `x_h_${s}`;
      const tenantHKey = `t_h_${s}`;
      const hiddenDepHKey = `d_h_${s}`;

      await createHarnessWorkload({
        harnessKey: genericKey,
        displayName: `Generic ${s}`,
        dependsOnWorkloadIds: [],
      });
      await createHarnessWorkload({
        harnessKey: ubuntuHKey,
        displayName: `Ubuntu H ${s}`,
        dependsOnWorkloadIds: [ubuntuId],
      });
      await createHarnessWorkload({
        harnessKey: nixosHKey,
        displayName: `NixOS H ${s}`,
        dependsOnWorkloadIds: [nixosId],
      });
      const nixosStdId = await createStandardWorkload({
        name: `cs-nixos-std-cs1-${s}`,
        dependsOnWorkloadIds: [nixosId],
      });
      await createHarnessWorkload({
        harnessKey: transitiveKey,
        displayName: `Transitive H ${s}`,
        dependsOnWorkloadIds: [nixosStdId],
      });
      await createHarnessWorkload({
        harnessKey: hiddenHKey,
        displayName: `Hidden H ${s}`,
        dependsOnWorkloadIds: [ubuntuId],
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      await createHarnessWorkload({
        harnessKey: tenantHKey,
        displayName: `Tenant H ${s}`,
        dependsOnWorkloadIds: [nixosId],
        visibility: 'HIDDEN',
        visibleTenantIds: [userA.tenantId],
      });
      await createHarnessWorkload({
        harnessKey: hiddenDepHKey,
        displayName: `Hidden Dep H ${s}`,
        dependsOnWorkloadIds: [hiddenContainerId],
      });

      const capsA = await gql(CAPABILITIES_QUERY, undefined, userA.token);
      expect(capsA.errors).toBeUndefined();
      const capA = capsA.data.cloudHostCapabilities;
      expect(capA.enabled).toBe(true);
      const harnessA = new Map<string, Record<string, unknown>>(
        (capA.harnessOptions as Array<Record<string, unknown>>).map((option) => [
          String(option.harnessKey),
          option,
        ]),
      );
      expect(harnessA.get(genericKey)).toMatchObject({
        displayName: `Generic ${s}`,
        source: 'CUSTOM',
        available: true,
        containerKey: null,
      });
      expect(harnessA.get(ubuntuHKey)?.containerKey).toBe('ubuntu-container');
      expect(harnessA.get(nixosHKey)?.containerKey).toBe('nixos-container');
      expect(harnessA.get(transitiveKey)?.containerKey).toBe('nixos-container');
      expect(harnessA.get(hiddenDepHKey)?.containerKey).toBe(hiddenContainerKey);
      expect(harnessA.has(hiddenHKey)).toBe(false);
      expect(harnessA.get(tenantHKey)?.containerKey).toBe('nixos-container');
      for (const builtin of ['opencode', 'kimi_code', 'deepseek_harness']) {
        if (harnessA.has(builtin)) {
          expect(harnessA.get(builtin)?.containerKey).toBeNull();
        }
      }
      const containerKeysA = (capA.containerOptions as Array<Record<string, unknown>>).map(
        (item) => String(item.containerKey),
      );
      expect(containerKeysA).toContain('ubuntu-container');
      expect(containerKeysA).toContain('nixos-container');
      expect(containerKeysA).not.toContain(hiddenContainerKey);
      const ubuntuOptionA = (capA.containerOptions as Array<Record<string, unknown>>).find(
        (item) => item.containerKey === 'ubuntu-container',
      );
      expect(ubuntuOptionA?.isDefault).toBe(true);
      expect(capA.supportedHarnesses).toEqual(
        (capA.harnessOptions as Array<{ harnessKey: string }>).map((item) => item.harnessKey),
      );

      const capsB = await gql(CAPABILITIES_QUERY, undefined, userB.token);
      expect(capsB.errors).toBeUndefined();
      const capB = capsB.data.cloudHostCapabilities;
      const harnessB = new Map<string, Record<string, unknown>>(
        (capB.harnessOptions as Array<Record<string, unknown>>).map((option) => [
          String(option.harnessKey),
          option,
        ]),
      );
      expect(harnessB.has(hiddenHKey)).toBe(false);
      expect(harnessB.has(tenantHKey)).toBe(false);
      expect(harnessB.get(genericKey)?.containerKey).toBeNull();
      expect(harnessB.get(ubuntuHKey)?.containerKey).toBe('ubuntu-container');
      expect(harnessB.get(nixosHKey)?.containerKey).toBe('nixos-container');
      expect(harnessB.get(transitiveKey)?.containerKey).toBe('nixos-container');
      expect(harnessB.get(hiddenDepHKey)?.containerKey).toBe(hiddenContainerKey);
      const containerKeysB = (capB.containerOptions as Array<Record<string, unknown>>).map(
        (item) => String(item.containerKey),
      );
      expect(containerKeysB).toContain('ubuntu-container');
      expect(containerKeysB).toContain('nixos-container');
      expect(containerKeysB).not.toContain(hiddenContainerKey);
      expect(capB.supportedHarnesses).toEqual(
        (capB.harnessOptions as Array<{ harnessKey: string }>).map((item) => item.harnessKey),
      );
      const serializedB = JSON.stringify(capB);
      expect(serializedB).not.toContain(`Hidden H ${s}`);
      expect(serializedB).not.toContain(`Tenant H ${s}`);
      expect(harnessB.has(hiddenHKey)).toBe(false);
      // 隐藏容器不作为 containerOptions 泄露，但公开 Harness 的派生 containerKey 仍透出依赖 slug
      expect(containerKeysB).not.toContain(hiddenContainerKey);
    }, 60_000);

    it('API-CH-CS2: explicit nixos-container with NixOS workload creates NixOS end-to-end', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const nixosStdId = await createStandardWorkload({
        name: `cs-nixos-std-cs2-${s}`,
        dependsOnWorkloadIds: [String(capture.nixos._id)],
      });
      const opencode = await db
        .collection('cloudworkloads')
        .findOne({ workloadKind: 'harness', harnessKey: 'opencode' });
      expect(opencode).toBeTruthy();
      let hostId = '';
      try {
        const created = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-nixos-wl-${s}`,
            specId,
            containerKey: 'nixos-container',
            harnessKeys: ['opencode'],
            workloadIds: [nixosStdId],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(created.errors).toBeUndefined();
        const host = created.data.createCloudHost;
        hostId = host.id;
        expect(host).toMatchObject({
          status: 'STARTING',
          containerKey: 'nixos-container',
          containerDisplayName: capture.nixos.displayName,
        });
        expect(host.harnessKeys).toContain('opencode');

        const hostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(host.id) });
        expect(hostDoc).toBeTruthy();
        expect(String(hostDoc?.containerWorkloadId)).toBe(String(capture.nixos._id));
        expect(hostDoc?.containerKey).toBe('nixos-container');
        expect(hostDoc?.containerDisplayName).toBe(capture.nixos.displayName);
        expect(hostDoc?.containerImage).toBe(capture.nixos.containerImage);
        expect(hostDoc?.containerImage).not.toBe(capture.ubuntu.containerImage);

        const container = await db.collection('cloudcontainers').findOne({ hostId: host.id });
        expect(container).toBeTruthy();
        expect(container?.containerKey).toBe('nixos-container');
        expect(container?.image).toBe(capture.nixos.containerImage);
        const planIds = workloadPlanIds(container);
        expect(planIds).toContain(String(opencode?._id));
        expect(planIds).toContain(nixosStdId);
        expect(planIds).not.toContain(String(capture.nixos._id));
        expect(planIds).not.toContain(String(capture.ubuntu._id));

        // 计费口径：GraphQL credits 与 DB 整数分
        const invoicesRes = await gql<{ myBillingInvoices: Array<Record<string, unknown>> }>(
          `query { myBillingInvoices(page: 1, pageSize: 100) { id type amount refType refId } }`,
          undefined,
          funded.token,
        );
        expect(invoicesRes.errors).toBeUndefined();
        const hostCharges = (invoicesRes.data?.myBillingInvoices ?? []).filter(
          (item) =>
            item.type === 'charge' &&
            item.refType === 'cloud_host' &&
            item.refId === host.id,
        );
        expect(hostCharges).toHaveLength(1);
        expect(hostCharges[0].amount).toBe(-5);
        const accountId = await getBillingAccountId(db, funded.tenantId);
        const dbCharge = await db.collection('billinginvoices').findOne({
          accountId,
          type: 'charge',
          refType: 'cloud_host',
          refId: host.id,
        });
        expect(dbCharge?.amount).toBe(-500);
      } finally {
        await stopAndDeleteHost(funded.token, hostId);
      }
    }, 60_000);

    it('API-CH-CS3: explicit nixos-container without workloads still creates NixOS (no Ubuntu fallback)', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      let hostId = '';
      try {
        const created = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-nixos-empty-${s}`,
            specId,
            containerKey: 'nixos-container',
            harnessKeys: [],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(created.errors).toBeUndefined();
        const host = created.data.createCloudHost;
        hostId = host.id;
        expect(host).toMatchObject({
          status: 'STARTING',
          containerKey: 'nixos-container',
          containerDisplayName: capture.nixos.displayName,
        });

        const hostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(host.id) });
        expect(String(hostDoc?.containerWorkloadId)).toBe(String(capture.nixos._id));
        expect(hostDoc?.containerKey).toBe('nixos-container');
        expect(hostDoc?.containerImage).toBe(capture.nixos.containerImage);
        expect(hostDoc?.containerImage).not.toBe(capture.ubuntu.containerImage);

        const container = await db.collection('cloudcontainers').findOne({ hostId: host.id });
        expect(container?.image).toBe(capture.nixos.containerImage);
        expect(container?.containerKey).toBe('nixos-container');
        expect(workloadPlanIds(container)).toEqual([]);
      } finally {
        await stopAndDeleteHost(funded.token, hostId);
      }
    }, 60_000);

    it('API-CH-CS4: omitted/null/empty containerKey uses visible default Ubuntu', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const hostIds: string[] = [];
      try {
        const inputs: Array<Record<string, unknown>> = [
          {
            name: `cs-default-omitted-${s}`,
            specId,
            harnessKeys: [],
            createDefaultSession: false,
          },
          {
            name: `cs-default-null-${s}`,
            specId,
            harnessKeys: [],
            containerKey: null,
            createDefaultSession: false,
          },
          {
            name: `cs-default-empty-${s}`,
            specId,
            harnessKeys: [],
            containerKey: '',
            createDefaultSession: false,
          },
        ];
        for (const input of inputs) {
          const created = await gql(CREATE_HOST_MUTATION, { input }, funded.token);
          expect(created.errors).toBeUndefined();
          const host = created.data.createCloudHost;
          hostIds.push(host.id);
          expect(host).toMatchObject({
            status: 'STARTING',
            containerKey: 'ubuntu-container',
            containerDisplayName: capture.ubuntu.displayName,
          });
          const hostDoc = await db
            .collection('cloudhosts')
            .findOne({ _id: new mongoose.Types.ObjectId(host.id) });
          expect(String(hostDoc?.containerWorkloadId)).toBe(String(capture.ubuntu._id));
          expect(hostDoc?.containerKey).toBe('ubuntu-container');
          expect(hostDoc?.containerDisplayName).toBe(capture.ubuntu.displayName);
          expect(hostDoc?.containerImage).toBe(capture.ubuntu.containerImage);
          const container = await db.collection('cloudcontainers').findOne({ hostId: host.id });
          expect(container?.containerKey).toBe('ubuntu-container');
          expect(container?.image).toBe(capture.ubuntu.containerImage);
        }
      } finally {
        for (const id of hostIds) await stopAndDeleteHost(funded.token, id);
      }
    }, 60_000);

    it('API-CH-CS5: hidden default Ubuntu rejects omitted/explicit with zero side effects, retry succeeds', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const baseline = await snapshotUserSideEffects(db, funded, funded.token);
      let retryHostId = '';
      try {
        await setContainerVisibility(adminToken, String(capture.ubuntu._id), 'HIDDEN', []);
        const caps = await gql(CAPABILITIES_QUERY, undefined, funded.token);
        expect(caps.errors).toBeUndefined();
        expect(
          (caps.data.cloudHostCapabilities.containerOptions as Array<{ containerKey: string }>).some(
            (option) => option.containerKey === 'ubuntu-container',
          ),
        ).toBe(false);

        const omitted = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-hidden-default-${s}`,
            specId,
            harnessKeys: ['opencode'],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(omitted.errors?.[0]?.message).toBe(
          'container image is not available: ubuntu-container',
        );

        const explicit = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-hidden-explicit-${s}`,
            specId,
            harnessKeys: ['opencode'],
            containerKey: 'ubuntu-container',
            createDefaultSession: false,
          },
        }, funded.token);
        expect(explicit.errors?.[0]?.message).toBe(
          'container image is not available: ubuntu-container',
        );

        const after = await snapshotUserSideEffects(db, funded, funded.token);
        expect(after.hostIds).toEqual([]);
        expect(
          after.invoices.filter((item) => item.type === 'charge' || item.refType === 'cloud_host'),
        ).toEqual([]);
        expectNoSideEffectsAdded(baseline, after);
      } finally {
        await setContainerVisibility(adminToken, String(capture.ubuntu._id), 'PUBLIC', []);
      }

      try {
        const retry = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-retry-visible-${s}`,
            specId,
            containerKey: 'nixos-container',
            harnessKeys: [],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(retry.errors).toBeUndefined();
        const host = retry.data.createCloudHost;
        retryHostId = host.id;
        expect(host).toMatchObject({
          status: 'STARTING',
          containerKey: 'nixos-container',
        });
        const hostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(host.id) });
        expect(hostDoc?.containerImage).toBe(capture.nixos.containerImage);
        const container = await db.collection('cloudcontainers').findOne({ hostId: host.id });
        expect(container?.image).toBe(capture.nixos.containerImage);

        const afterRetry = await snapshotUserSideEffects(db, funded, funded.token);
        const newCharges = afterRetry.invoices.filter(
          (item) =>
            item.type === 'charge' &&
            item.refType === 'cloud_host' &&
            item.refId === host.id,
        );
        expect(newCharges).toHaveLength(1);
        expect(newCharges[0].amount).toBe(-5);
        expect(afterRetry.invoices.length).toBe(baseline.invoices.length + 1);
        expect(afterRetry.db.invoiceTotal).toBe(baseline.db.invoiceTotal + 1);
        expect(afterRetry.db.invoiceChargeCloudHost).toBe(
          baseline.db.invoiceChargeCloudHost + 1,
        );
        expect(afterRetry.db.invoiceAdjustCloudHost).toBe(baseline.db.invoiceAdjustCloudHost);
        const accountId = await getBillingAccountId(db, funded.tenantId);
        const dbCharge = await db.collection('billinginvoices').findOne({
          accountId,
          type: 'charge',
          refType: 'cloud_host',
          refId: host.id,
        });
        expect(dbCharge?.amount).toBe(-500);
        expect(
          await db.collection('billinginvoices').countDocuments({
            accountId,
            type: 'adjust',
            refType: 'cloud_host',
            refId: host.id,
          }),
        ).toBe(0);
      } finally {
        await stopAndDeleteHost(funded.token, retryHostId);
      }
    }, 90_000);

    it('API-CH-CS6: hidden NixOS/custom and missing containers reject uniformly with zero side effects', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const hiddenContainerKey = `cs-hidden-${s}`;
      await createContainerWorkload({
        containerKey: hiddenContainerKey,
        containerImage: `registry.example.com/cs-hidden:${s}`,
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      const baseline = await snapshotUserSideEffects(db, funded, funded.token);
      let positiveHostId = '';
      try {
        await setContainerVisibility(adminToken, String(capture.nixos._id), 'HIDDEN', []);
        const cases = [
          { key: 'nixos-container', name: `cs-hidden-nixos-${s}` },
          { key: hiddenContainerKey, name: `cs-hidden-custom-${s}` },
          { key: `cs-missing-${s}`, name: `cs-missing-${s}` },
        ];
        for (const item of cases) {
          const res = await gql(CREATE_HOST_MUTATION, {
            input: {
              name: item.name,
              specId,
              containerKey: item.key,
              harnessKeys: [],
              createDefaultSession: false,
            },
          }, funded.token);
          expect(res.errors?.[0]?.message).toBe(`container image is not available: ${item.key}`);
          expect(res.errors?.[0]?.message).not.toContain('internal error');
          expect(res.errors?.[0]?.message).not.toContain('not found');
          expect(res.errors?.[0]?.message).not.toContain('tenant');
          const after = await snapshotUserSideEffects(db, funded, funded.token);
          expect(after.hostIds).toEqual([]);
          expect(
            after.invoices.filter(
              (invoice) => invoice.type === 'charge' || invoice.refType === 'cloud_host',
            ),
          ).toEqual([]);
          expectNoSideEffectsAdded(baseline, after);
        }
      } finally {
        await setContainerVisibility(adminToken, String(capture.nixos._id), 'PUBLIC', []);
      }

      try {
        const positive = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-visible-after-${s}`,
            specId,
            containerKey: 'ubuntu-container',
            harnessKeys: [],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(positive.errors).toBeUndefined();
        const host = positive.data.createCloudHost;
        positiveHostId = host.id;
        expect(host).toMatchObject({
          status: 'STARTING',
          containerKey: 'ubuntu-container',
        });
        const hostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(host.id) });
        expect(hostDoc?.containerKey).toBe('ubuntu-container');
        expect(hostDoc?.containerImage).toBe(capture.ubuntu.containerImage);
      } finally {
        await stopAndDeleteHost(funded.token, positiveHostId);
      }
    }, 90_000);

    it('API-CH-CS7: unseeded default falls back historically; explicit unseeded rejects; explicit NixOS works', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const tempUbuntuKey = `cs-tmp-ubuntu-${s}`;
      const originalUbuntuKey = capture.original.ubuntu.containerKey;
      let legacyHostId = '';
      let nixosHostId = '';
      try {
        // 仅模拟升级前目录未初始化态（非正常业务写入）
        await db
          .collection('cloudworkloads')
          .updateOne({ _id: capture.ubuntu._id }, { $set: { containerKey: tempUbuntuKey } });
        expect(
          await db
            .collection('cloudworkloads')
            .findOne({ workloadKind: 'container', containerKey: 'ubuntu-container' }),
        ).toBeNull();

        const legacy = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-unseeded-fallback-${s}`,
            specId,
            harnessKeys: [],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(legacy.errors).toBeUndefined();
        const legacyHost = legacy.data.createCloudHost;
        legacyHostId = legacyHost.id;
        expect(legacyHost).toMatchObject({
          status: 'STARTING',
          containerKey: 'ubuntu-container',
          containerDisplayName: 'Ubuntu',
        });
        const legacyDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(legacyHost.id) });
        expect(legacyDoc?.containerWorkloadId ?? null).toBeNull();
        expect(legacyDoc?.containerKey).toBe('ubuntu-container');
        expect(legacyDoc?.containerDisplayName).toBe('Ubuntu');
        expect(legacyDoc?.containerImage ?? null).toBeNull();
        const legacyContainer = await db
          .collection('cloudcontainers')
          .findOne({ hostId: legacyHost.id });
        expect(legacyContainer?.containerKey).toBe('ubuntu-container');
        expect(legacyContainer?.image).not.toBe(capture.nixos.containerImage);

        const baselineAfterStep1 = await snapshotUserSideEffects(db, funded, funded.token);
        const explicitUnseeded = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-explicit-unseeded-${s}`,
            specId,
            containerKey: 'ubuntu-container',
            harnessKeys: [],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(explicitUnseeded.errors?.[0]?.message).toBe(
          'container image is not available: ubuntu-container',
        );
        const afterStep2 = await snapshotUserSideEffects(db, funded, funded.token);
        expect(afterStep2.hostIds).toEqual(baselineAfterStep1.hostIds);
        expect(afterStep2.invoices.map((item) => item.id)).toEqual(
          baselineAfterStep1.invoices.map((item) => item.id),
        );
        expect(afterStep2.db).toEqual(baselineAfterStep1.db);

        const nixos = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-explicit-nixos-${s}`,
            specId,
            containerKey: 'nixos-container',
            harnessKeys: [],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(nixos.errors).toBeUndefined();
        const nixosHost = nixos.data.createCloudHost;
        nixosHostId = nixosHost.id;
        expect(nixosHost).toMatchObject({
          status: 'STARTING',
          containerKey: 'nixos-container',
        });
        const nixosDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(nixosHost.id) });
        expect(String(nixosDoc?.containerWorkloadId)).toBe(String(capture.nixos._id));
        expect(nixosDoc?.containerKey).toBe('nixos-container');
        expect(nixosDoc?.containerImage).toBe(capture.nixos.containerImage);
        const nixosContainer = await db
          .collection('cloudcontainers')
          .findOne({ hostId: nixosHost.id });
        expect(nixosContainer?.containerKey).toBe('nixos-container');
        expect(nixosContainer?.image).toBe(capture.nixos.containerImage);
      } finally {
        await db
          .collection('cloudworkloads')
          .updateOne({ _id: capture.ubuntu._id }, { $set: { containerKey: originalUbuntuKey } });
        const restored = await db
          .collection('cloudworkloads')
          .findOne({ _id: capture.ubuntu._id });
        expect(restored?.containerKey).toBe(originalUbuntuKey);
        expect(
          await db
            .collection('cloudworkloads')
            .findOne({ workloadKind: 'container', containerKey: 'ubuntu-container' }),
        ).toBeTruthy();
        expect(
          await db
            .collection('cloudworkloads')
            .countDocuments({ containerKey: tempUbuntuKey }),
        ).toBe(0);
        await stopAndDeleteHost(funded.token, legacyHostId);
        await stopAndDeleteHost(funded.token, nixosHostId);
      }
    }, 90_000);

    it('API-CH-CS8: server rejects incompatible Harness/workload; generic Harness succeeds', async () => {
      const s = uniqueSuffix();
      const funded = await createFundedFrontUser();
      const specId = await getDefaultSpecId(funded.token);
      const ubuntuId = String(capture.ubuntu._id);
      const nixosId = String(capture.nixos._id);
      const ubuntuStdName = `cs-ubuntu-std-${s}`;
      const ubuntuStdId = await createStandardWorkload({
        name: ubuntuStdName,
        dependsOnWorkloadIds: [ubuntuId],
      });
      const nixosStdId = await createStandardWorkload({
        name: `cs-nixos-std-${s}`,
        dependsOnWorkloadIds: [nixosId],
      });
      const ubuntuHKey = `u_h_${s}`;
      const ubuntuHDisplayName = `CS Ubuntu Harness ${s}`;
      const ubuntuHId = await createHarnessWorkload({
        harnessKey: ubuntuHKey,
        displayName: ubuntuHDisplayName,
        dependsOnWorkloadIds: [ubuntuId],
      });
      await createHarnessWorkload({
        harnessKey: `n_h_${s}`,
        displayName: `CS NixOS Harness ${s}`,
        dependsOnWorkloadIds: [nixosId],
      });
      const genericHKey = `g_h_${s}`;
      const genericHId = await createHarnessWorkload({
        harnessKey: genericHKey,
        displayName: `CS Generic Harness ${s}`,
        dependsOnWorkloadIds: [],
      });
      const baseline = await snapshotUserSideEffects(db, funded, funded.token);
      let nixosHostId = '';
      let ubuntuHostId = '';
      try {
        const conflictHarness = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-conflict-harness-${s}`,
            specId,
            containerKey: 'nixos-container',
            harnessKeys: [ubuntuHKey],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(conflictHarness.errors?.[0]?.message).toBe(
          `workload is incompatible with selected container: ${ubuntuHDisplayName}`,
        );
        let after = await snapshotUserSideEffects(db, funded, funded.token);
        expect(after.hostIds).toEqual([]);
        expect(
          after.invoices.filter((invoice) => invoice.type === 'charge' || invoice.refType === 'cloud_host'),
        ).toEqual([]);
        expectNoSideEffectsAdded(baseline, after);

        const conflictStandard = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-conflict-std-${s}`,
            specId,
            containerKey: 'nixos-container',
            harnessKeys: [],
            workloadIds: [ubuntuStdId],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(conflictStandard.errors?.[0]?.message).toBe(
          `workload is incompatible with selected container: ${ubuntuStdName}`,
        );
        after = await snapshotUserSideEffects(db, funded, funded.token);
        expect(after.hostIds).toEqual([]);
        expect(
          after.invoices.filter((invoice) => invoice.type === 'charge' || invoice.refType === 'cloud_host'),
        ).toEqual([]);
        expectNoSideEffectsAdded(baseline, after);

        const nixosCreated = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-compatible-nixos-${s}`,
            specId,
            containerKey: 'nixos-container',
            harnessKeys: [genericHKey],
            workloadIds: [nixosStdId],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(nixosCreated.errors).toBeUndefined();
        const nixosHost = nixosCreated.data.createCloudHost;
        nixosHostId = nixosHost.id;
        expect(nixosHost).toMatchObject({
          containerKey: 'nixos-container',
          containerDisplayName: capture.nixos.displayName,
        });
        const nixosHostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(nixosHost.id) });
        expect(nixosHostDoc?.containerKey).toBe('nixos-container');
        expect(nixosHostDoc?.containerImage).toBe(capture.nixos.containerImage);
        const nixosContainer = await db
          .collection('cloudcontainers')
          .findOne({ hostId: nixosHost.id });
        expect(nixosContainer?.image).toBe(capture.nixos.containerImage);
        const nixosPlan = workloadPlanIds(nixosContainer);
        expect(nixosPlan).toContain(genericHId);
        expect(nixosPlan).toContain(nixosStdId);
        expect(nixosPlan).not.toContain(ubuntuStdId);
        expect(nixosPlan).not.toContain(ubuntuHId);
        expect(nixosPlan).not.toContain(String(capture.nixos._id));
        expect(nixosPlan).not.toContain(String(capture.ubuntu._id));

        const ubuntuCreated = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-compatible-ubuntu-${s}`,
            specId,
            containerKey: 'ubuntu-container',
            harnessKeys: [ubuntuHKey],
            workloadIds: [ubuntuStdId],
            createDefaultSession: false,
          },
        }, funded.token);
        expect(ubuntuCreated.errors).toBeUndefined();
        const ubuntuHost = ubuntuCreated.data.createCloudHost;
        ubuntuHostId = ubuntuHost.id;
        expect(ubuntuHost).toMatchObject({
          containerKey: 'ubuntu-container',
          containerDisplayName: capture.ubuntu.displayName,
        });
        const ubuntuHostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(ubuntuHost.id) });
        expect(ubuntuHostDoc?.containerKey).toBe('ubuntu-container');
        expect(ubuntuHostDoc?.containerImage).toBe(capture.ubuntu.containerImage);
        const ubuntuContainer = await db
          .collection('cloudcontainers')
          .findOne({ hostId: ubuntuHost.id });
        expect(ubuntuContainer?.image).toBe(capture.ubuntu.containerImage);
        const ubuntuPlan = workloadPlanIds(ubuntuContainer);
        expect(ubuntuPlan).toContain(ubuntuHId);
        expect(ubuntuPlan).toContain(ubuntuStdId);
      } finally {
        await stopAndDeleteHost(funded.token, nixosHostId);
        await stopAndDeleteHost(funded.token, ubuntuHostId);
      }
    }, 90_000);

    it('API-CH-CS9: multi-tenant visibility and unauthenticated boundary', async () => {
      const s = uniqueSuffix();
      const userA = await createFundedFrontUser();
      const userB = await createFrontUser();
      const specId = await getDefaultSpecId(userA.token);
      const tenantContainerKey = `cs-tenant-${s}`;
      const tenantContainerDisplayName = `Tenant Container ${s}`;
      const tenantContainerId = await createContainerWorkload({
        containerKey: tenantContainerKey,
        containerImage: `registry.example.com/cs-tenant:${s}`,
        displayName: tenantContainerDisplayName,
        visibility: 'HIDDEN',
        visibleTenantIds: [userA.tenantId],
      });
      const tenantContainerDoc = await db
        .collection('cloudworkloads')
        .findOne({ _id: new mongoose.Types.ObjectId(tenantContainerId) });
      const tenantHKey = `t_h_${s}`;
      const tenantHDisplayName = `Tenant H ${s}`;
      await createHarnessWorkload({
        harnessKey: tenantHKey,
        displayName: tenantHDisplayName,
        dependsOnWorkloadIds: [tenantContainerId],
        visibility: 'HIDDEN',
        visibleTenantIds: [userA.tenantId],
      });

      const baselineB = await snapshotUserSideEffects(db, userB, userB.token);
      let userAHostId = '';

      const unauthCaps = await gql(CAPABILITIES_QUERY);
      expect(unauthCaps.errors?.[0]?.message).toBe('Not authenticated');
      const unauthCreate = await gql(CREATE_HOST_MUTATION, {
        input: {
          name: `cs-unauth-${s}`,
          specId,
          containerKey: 'ubuntu-container',
          harnessKeys: [],
          createDefaultSession: false,
        },
      });
      expect(unauthCreate.errors?.[0]?.message).toBe('Not authenticated');

      const capsA = await gql(CAPABILITIES_QUERY, undefined, userA.token);
      expect(capsA.errors).toBeUndefined();
      const capA = capsA.data.cloudHostCapabilities;
      const containerOptionA = (capA.containerOptions as Array<Record<string, unknown>>).find(
        (option) => option.containerKey === tenantContainerKey,
      );
      expect(containerOptionA).toMatchObject({
        containerKey: tenantContainerKey,
        displayName: tenantContainerDisplayName,
        isDefault: false,
      });
      const harnessOptionA = (capA.harnessOptions as Array<Record<string, unknown>>).find(
        (option) => option.harnessKey === tenantHKey,
      );
      expect(harnessOptionA?.containerKey).toBe(tenantContainerKey);

      const capsB = await gql(CAPABILITIES_QUERY, undefined, userB.token);
      expect(capsB.errors).toBeUndefined();
      const capB = capsB.data.cloudHostCapabilities;
      expect(
        (capB.containerOptions as Array<{ containerKey: string }>).some(
          (option) => option.containerKey === tenantContainerKey,
        ),
      ).toBe(false);
      expect(
        (capB.harnessOptions as Array<{ harnessKey: string; displayName: string }>).some(
          (option) => option.harnessKey === tenantHKey || option.displayName === tenantHDisplayName,
        ),
      ).toBe(false);
      const serializedB = JSON.stringify(capB);
      expect(serializedB).not.toContain(tenantContainerKey);
      expect(serializedB).not.toContain(tenantContainerDisplayName);
      expect(serializedB).not.toContain(tenantHKey);
      expect(serializedB).not.toContain(tenantHDisplayName);

      const bHidden = await gql(CREATE_HOST_MUTATION, {
        input: {
          name: `cs-b-hidden-${s}`,
          specId,
          containerKey: tenantContainerKey,
          harnessKeys: [],
          createDefaultSession: false,
        },
      }, userB.token);
      expect(bHidden.errors?.[0]?.message).toBe(
        `container image is not available: ${tenantContainerKey}`,
      );
      let afterB = await snapshotUserSideEffects(db, userB, userB.token);
      expect(afterB.hostIds).toEqual([]);
      expectNoSideEffectsAdded(baselineB, afterB);

      const bHarness = await gql(CREATE_HOST_MUTATION, {
        input: {
          name: `cs-b-harness-${s}`,
          specId,
          containerKey: 'ubuntu-container',
          harnessKeys: [tenantHKey],
          createDefaultSession: false,
        },
      }, userB.token);
      expect(bHarness.errors?.[0]?.message).toBe(`harness is not available: ${tenantHKey}`);
      afterB = await snapshotUserSideEffects(db, userB, userB.token);
      expect(afterB.hostIds).toEqual([]);
      expect(
        afterB.invoices.filter(
          (invoice) => invoice.type === 'charge' || invoice.refType === 'cloud_host',
        ),
      ).toEqual([]);
      expectNoSideEffectsAdded(baselineB, afterB);

      try {
        const created = await gql(CREATE_HOST_MUTATION, {
          input: {
            name: `cs-a-tenant-${s}`,
            specId,
            containerKey: tenantContainerKey,
            harnessKeys: [tenantHKey],
            createDefaultSession: false,
          },
        }, userA.token);
        expect(created.errors).toBeUndefined();
        const host = created.data.createCloudHost;
        userAHostId = host.id;
        expect(host).toMatchObject({
          containerKey: tenantContainerKey,
          containerDisplayName: tenantContainerDisplayName,
        });
        const hostDoc = await db
          .collection('cloudhosts')
          .findOne({ _id: new mongoose.Types.ObjectId(host.id) });
        expect(String(hostDoc?.containerWorkloadId)).toBe(
          String(tenantContainerDoc?._id ?? tenantContainerId),
        );
        expect(hostDoc?.containerImage).toBe(String(tenantContainerDoc?.containerImage));
        const container = await db.collection('cloudcontainers').findOne({ hostId: host.id });
        expect(container?.image).toBe(String(tenantContainerDoc?.containerImage));
        expect(container?.containerKey).toBe(tenantContainerKey);
      } finally {
        await stopAndDeleteHost(userA.token, userAHostId);
      }
    }, 90_000);

    it('API-CH-CS10: historic cloud hosts without image snapshot fall back to Ubuntu, NixOS snapshot preserved', async () => {
      const s = uniqueSuffix();
      const userHist = await createFrontUser();
      const legacyId = await seedHistoricCloudHost(db, userHist, {
        name: `host-legacy-${s}`,
      });
      const nixosSnapshotImage = `registry.example.com/worker-nixos-history:${s}`;
      const nixosId = await seedHistoricCloudHost(db, userHist, {
        name: `host-nixos-${s}`,
        containerKey: 'nixos-container',
        containerDisplayName: 'NixOS',
        containerImage: nixosSnapshotImage,
        containerWorkloadId: new mongoose.Types.ObjectId(),
      });
      try {
        const res = await gql<{
          myCloudHosts: Array<{
            id: string;
            name: string;
            status: string;
            containerKey: string;
            containerDisplayName: string;
          }>;
        }>(MY_HOSTS_QUERY, undefined, userHist.token);
        expect(res.errors).toBeUndefined();
        const hosts = res.data?.myCloudHosts ?? [];
        const legacy = hosts.find((item) => item.id === legacyId.toString());
        const nixos = hosts.find((item) => item.id === nixosId.toString());
        expect(legacy).toMatchObject({
          name: `host-legacy-${s}`,
          status: 'STOPPED',
          containerKey: 'ubuntu-container',
          containerDisplayName: 'Ubuntu',
        });
        expect(nixos).toMatchObject({
          name: `host-nixos-${s}`,
          status: 'STOPPED',
          containerKey: 'nixos-container',
          containerDisplayName: 'NixOS',
        });

        const legacyDoc = await db.collection('cloudhosts').findOne({ _id: legacyId });
        expect(legacyDoc?.containerKey ?? null).toBeNull();
        const nixosDoc = await db.collection('cloudhosts').findOne({ _id: nixosId });
        expect(nixosDoc?.containerKey).toBe('nixos-container');
        expect(nixosDoc?.containerDisplayName).toBe('NixOS');
      } finally {
        await cleanupHistoricCloudHost(db, [legacyId, nixosId]);
      }
    }, 60_000);
  },
);
