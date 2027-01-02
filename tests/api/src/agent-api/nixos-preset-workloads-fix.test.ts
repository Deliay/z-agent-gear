import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import {
  ERR_WORKLOAD_NOT_INSTALLABLE,
  HAS_MONGO,
  HARNESS_ENABLED,
  NIXOS_CONTAINER_KEY,
  UBUNTU_CONTAINER_KEY,
  baselineSideEffects,
  cleanupFixtures,
  cleanupNpfWorkloads,
  createFrontUser,
  createNpfWorkload,
  ensureAdminLogin,
  errIncompatible,
  getDb,
  getNixosPresetIds,
  gqlRaw,
  oid,
  seedGithubAccountFixture,
  seedNpfHost,
  uniqueSuffix,
} from './nixos-preset-workloads-fix-support.js';

const SHOULD_RUN = HARNESS_ENABLED && HAS_MONGO;

const WORKLOADS = `
  query Workloads($controllerId: ID!) {
    cloudHostWorkloads(controllerId: $controllerId) {
      workloadId name displayName workloadKind harnessKey containerKey presetKey isPreset installed
    }
  }
`;

const CATALOG = `
  query Catalog($containerKey: String) {
    cloudHostWorkloadCatalog(containerKey: $containerKey) {
      workloadId name displayName workloadKind containerKey presetKey isPreset installed installedAt source
    }
  }
`;

const SETUP = `
  mutation Setup($input: SetupCloudHostGithubProjectInput!) {
    setupCloudHostGithubProject(input: $input) {
      id kind status steps { key status detail } sessionId error
    }
  }
`;

type WorkloadItem = {
  workloadId: string;
  name: string;
  displayName: string;
  workloadKind: string;
  harnessKey: string | null;
  containerKey: string | null;
  presetKey: string | null;
  isPreset: boolean;
  installed: boolean;
  installedAt?: string | null;
  source?: string | null;
};

type SetupOperation = {
  id: string;
  kind: string;
  status: string;
  steps: Array<{ key: string; status: string; detail: string | null }>;
  sessionId: string | null;
  error: string | null;
};

async function createStandard(
  token: string,
  suffix: string,
  overrides: Record<string, unknown> = {},
) {
  return createNpfWorkload(token, {
    name: `npf-std-${suffix}`,
    initScript: 'echo ok',
    workloadKind: 'STANDARD',
    visibility: 'PUBLIC',
    ...overrides,
  });
}

async function createHarness(
  token: string,
  suffix: string,
  overrides: Record<string, unknown> = {},
) {
  return createNpfWorkload(token, {
    name: `npf-harness-${suffix}`,
    initScript: 'echo harness',
    workloadKind: 'HARNESS',
    harnessKey: `qa_${suffix}`.slice(0, 32),
    acpCommand: 'qa-acp',
    acpArgs: [],
    visibility: 'PUBLIC',
    ...overrides,
  });
}

async function createContainerWorkload(token: string, suffix: string) {
  return createNpfWorkload(token, {
    name: `npf-container-${suffix}`,
    displayName: `Container Visible ${suffix}`,
    workloadKind: 'CONTAINER',
    containerKey: `npf-container-${suffix}`.slice(0, 32),
    containerImage: `registry.example/npf-container:${suffix}`,
    visibility: 'PUBLIC',
    visibleTenantIds: [],
  });
}

describe.skipIf(!SHOULD_RUN)('NixOS preset workloads fix API (Issue #972)', () => {
  let adminToken = '';

  beforeAll(async () => {
    adminToken = await ensureAdminLogin();
  });

  it('API-NPF-AG1: cloudHostWorkloads 在 NixOS 宿主返回 presetKey 且过滤/可见性与鉴权边界不变', async () => {
    const owner = await createFrontUser();
    const other = await createFrontUser();
    const db = await getDb();
    const ids = await getNixosPresetIds(db);
    const host = await seedNpfHost(db, owner, { containerKey: NIXOS_CONTAINER_KEY });
    const suffix = uniqueSuffix();
    const createdIds: string[] = [];
    try {
      const nixosStd = await createStandard(adminToken, `nixos-${suffix}`, {
        name: `npf-nixos-std-${suffix}`,
        dependsOnWorkloadIds: [ids.nixosContainerId],
      });
      createdIds.push(nixosStd.id);
      const ubuntuStd = await createStandard(adminToken, `ubuntu-${suffix}`, {
        name: `npf-ubuntu-std-${suffix}`,
        dependsOnWorkloadIds: [ids.ubuntuContainerId],
      });
      createdIds.push(ubuntuStd.id);
      const genericStd = await createStandard(adminToken, `generic-${suffix}`, {
        name: `npf-generic-std-${suffix}`,
        dependsOnWorkloadIds: [],
      });
      createdIds.push(genericStd.id);
      const harnessBound = await createHarness(adminToken, `bound-${suffix}`, {
        name: `npf-harness-bound-${suffix}`,
        harnessKey: `qa_${suffix}`.slice(0, 32),
        dependsOnWorkloadIds: [ids.nixosContainerId],
      });
      createdIds.push(harnessBound.id);
      const hiddenStd = await createStandard(adminToken, `hidden-${suffix}`, {
        name: `npf-hidden-std-${suffix}`,
        dependsOnWorkloadIds: [ids.nixosContainerId],
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      createdIds.push(hiddenStd.id);

      const res = await gqlRaw<{ cloudHostWorkloads: WorkloadItem[] }>(
        WORKLOADS,
        { controllerId: host.controllerId },
        owner.token,
      );
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
      const items = res.data!.cloudHostWorkloads;

      const githubNixos = items.find((item) => item.workloadId === ids.githubNixosId);
      expect(githubNixos).toMatchObject({
        name: 'Github (NixOS)',
        displayName: 'Github (NixOS)',
        workloadKind: 'STANDARD',
        presetKey: 'github-nixos',
        isPreset: true,
      });
      expect(items.some((item) => item.name === 'Github')).toBe(false);
      expect(items.find((item) => item.workloadId === nixosStd.id)?.presetKey).toBeNull();
      expect(items.find((item) => item.workloadId === genericStd.id)?.presetKey).toBeNull();
      expect(items.find((item) => item.workloadId === harnessBound.id)).toMatchObject({
        workloadKind: 'HARNESS',
        presetKey: null,
      });
      expect(items.some((item) => item.workloadId === ubuntuStd.id)).toBe(false);
      expect(items.some((item) => item.workloadId === hiddenStd.id)).toBe(false);
      for (const item of items) {
        expect(item.presetKey === null || typeof item.presetKey === 'string').toBe(true);
        expect(item.presetKey).not.toBe('github');
      }
      expect(items.filter((item) => item.presetKey === 'github-nixos')).toHaveLength(1);

      const anonymous = await gqlRaw(WORKLOADS, { controllerId: host.controllerId });
      expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');
      const foreign = await gqlRaw(
        WORKLOADS,
        { controllerId: host.controllerId },
        other.token,
      );
      expect(foreign.errors?.[0]?.message).toBe('Cloud host not found');
    } finally {
      await cleanupNpfWorkloads(adminToken, createdIds);
      await host.cleanup();
    }
  });

  it('API-NPF-AG2: cloudHostWorkloadCatalog 按 containerKey 过滤并返回 presetKey（NixOS/Ubuntu 对照）', async () => {
    const user = await createFrontUser();
    const db = await getDb();
    const ids = await getNixosPresetIds(db);
    const suffix = uniqueSuffix();
    const createdIds: string[] = [];
    try {
      const nixosStd = await createStandard(adminToken, `cat-nixos-${suffix}`, {
        name: `npf-cat-nixos-${suffix}`,
        dependsOnWorkloadIds: [ids.nixosContainerId],
      });
      createdIds.push(nixosStd.id);
      const ubuntuStd = await createStandard(adminToken, `cat-ubuntu-${suffix}`, {
        name: `npf-cat-ubuntu-${suffix}`,
        dependsOnWorkloadIds: [ids.ubuntuContainerId],
      });
      createdIds.push(ubuntuStd.id);
      const genericStd = await createStandard(adminToken, `cat-generic-${suffix}`, {
        name: `npf-cat-generic-${suffix}`,
        dependsOnWorkloadIds: [],
      });
      createdIds.push(genericStd.id);
      const hiddenStd = await createStandard(adminToken, `cat-hidden-${suffix}`, {
        name: `npf-cat-hidden-${suffix}`,
        dependsOnWorkloadIds: [ids.nixosContainerId],
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      createdIds.push(hiddenStd.id);

      const nixosRes = await gqlRaw<{ cloudHostWorkloadCatalog: WorkloadItem[] }>(
        CATALOG,
        { containerKey: NIXOS_CONTAINER_KEY },
        user.token,
      );
      expect(nixosRes.errors, JSON.stringify(nixosRes.errors)).toBeUndefined();
      const nixosItems = nixosRes.data!.cloudHostWorkloadCatalog;
      for (const item of nixosItems) {
        expect(item.workloadKind).toBe('STANDARD');
        expect(item.installed).toBe(false);
        expect(item.installedAt ?? null).toBeNull();
        expect(item.source ?? null).toBeNull();
      }
      expect(nixosItems.find((item) => item.workloadId === ids.githubNixosId)).toMatchObject({
        name: 'Github (NixOS)',
        presetKey: 'github-nixos',
        containerKey: NIXOS_CONTAINER_KEY,
      });
      expect(nixosItems.find((item) => item.workloadId === nixosStd.id)).toMatchObject({
        presetKey: null,
        containerKey: NIXOS_CONTAINER_KEY,
      });
      expect(nixosItems.find((item) => item.workloadId === genericStd.id)).toMatchObject({
        presetKey: null,
        containerKey: null,
      });
      expect(nixosItems.some((item) => item.name === 'Github')).toBe(false);
      expect(nixosItems.some((item) => item.workloadId === ubuntuStd.id)).toBe(false);
      expect(nixosItems.some((item) => item.workloadId === hiddenStd.id)).toBe(false);

      const ubuntuRes = await gqlRaw<{ cloudHostWorkloadCatalog: WorkloadItem[] }>(
        CATALOG,
        { containerKey: UBUNTU_CONTAINER_KEY },
        user.token,
      );
      expect(ubuntuRes.errors, JSON.stringify(ubuntuRes.errors)).toBeUndefined();
      const ubuntuItems = ubuntuRes.data!.cloudHostWorkloadCatalog;
      for (const item of ubuntuItems) {
        expect(item.workloadKind).toBe('STANDARD');
        expect(item.installed).toBe(false);
      }
      expect(ubuntuItems.find((item) => item.name === 'Github')).toMatchObject({
        presetKey: 'github',
        containerKey: UBUNTU_CONTAINER_KEY,
      });
      expect(ubuntuItems.find((item) => item.workloadId === ubuntuStd.id)).toMatchObject({
        presetKey: null,
        containerKey: UBUNTU_CONTAINER_KEY,
      });
      expect(ubuntuItems.some((item) => item.workloadId === ids.githubNixosId)).toBe(false);
      expect(ubuntuItems.some((item) => item.workloadId === nixosStd.id)).toBe(false);

      const anonymous = await gqlRaw(CATALOG, { containerKey: NIXOS_CONTAINER_KEY });
      expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');
    } finally {
      await cleanupNpfWorkloads(adminToken, createdIds);
    }
  });

  it('API-NPF-AG3: 非法 ObjectId/不存在/不可见/非 standard 统一拒绝且零副作用', async () => {
    const owner = await createFrontUser();
    const db = await getDb();
    const ids = await getNixosPresetIds(db);
    const host = await seedNpfHost(db, owner, { containerKey: NIXOS_CONTAINER_KEY });
    const account = await seedGithubAccountFixture(db, owner, [{ fullName: 'owner/repo' }]);
    const suffix = uniqueSuffix();
    const createdIds: string[] = [];
    try {
      const hiddenStd = await createStandard(adminToken, `ag3-hidden-${suffix}`, {
        name: `npf-ag3-hidden-${suffix}`,
        dependsOnWorkloadIds: [ids.nixosContainerId],
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });
      createdIds.push(hiddenStd.id);
      const harnessBound = await createHarness(adminToken, `ag3-bound-${suffix}`, {
        name: `npf-ag3-harness-${suffix}`,
        harnessKey: `qa_ag3_${suffix}`.slice(0, 32),
        dependsOnWorkloadIds: [ids.nixosContainerId],
      });
      createdIds.push(harnessBound.id);
      const containerVisible = await createContainerWorkload(adminToken, `ag3-${suffix}`);
      createdIds.push(containerVisible.id);
      const genericStd = await createStandard(adminToken, `ag3-generic-${suffix}`, {
        name: `npf-ag3-generic-${suffix}`,
        dependsOnWorkloadIds: [],
      });
      createdIds.push(genericStd.id);

      const baseline = await baselineSideEffects(db, host.hostId, host.controllerId);
      expect(baseline).toEqual({ githubAccountId: null, operations: 0, bindings: 0, containers: 0 });

      const setup = (workloadIds: string[]) =>
        gqlRaw<{ setupCloudHostGithubProject: SetupOperation }>(
          SETUP,
          {
            input: {
              controllerId: host.controllerId,
              accountId: account.accountId,
              repoFullName: 'owner/repo',
              targetPath: '/home/worker/workspace',
              workloadIds,
              createSession: false,
            },
          },
          owner.token,
        );

      const rejectCases = [
        ['invalid object id', ['not-an-object-id']],
        ['missing', [new mongoose.Types.ObjectId().toString()]],
        ['hidden/not visible', [hiddenStd.id]],
        ['harness non-standard', [harnessBound.id]],
        ['public container non-standard', [containerVisible.id]],
      ] as const;

      for (const [label, workloadIds] of rejectCases) {
        const res = await setup([...workloadIds]);
        expect(res.errors?.[0]?.message, label).toBe(ERR_WORKLOAD_NOT_INSTALLABLE);
        expect(JSON.stringify(res.errors), label).not.toContain('CastError');
        expect(JSON.stringify(res.errors), label).not.toContain('internal error');
        expect(await baselineSideEffects(db, host.hostId, host.controllerId), label).toEqual(
          baseline,
        );
      }
      // 重复非法请求（幂等拒绝）无残留累积
      const repeat = await setup(['not-an-object-id']);
      expect(repeat.errors?.[0]?.message).toBe(ERR_WORKLOAD_NOT_INSTALLABLE);
      expect(await baselineSideEffects(db, host.hostId, host.controllerId)).toEqual(baseline);

      // 失败后同一 host/account 使用合法兼容负载仍可创建（无 RUNNING 冲突残留）
      const ok = await setup([genericStd.id]);
      expect(ok.errors, JSON.stringify(ok.errors)).toBeUndefined();
      expect(ok.data?.setupCloudHostGithubProject.kind).toBe('GITHUB_SETUP');
      expect(mongoose.isValidObjectId(ok.data?.setupCloudHostGithubProject.id)).toBe(true);
    } finally {
      await host.cleanup();
      await new Promise((resolve) => setTimeout(resolve, 200));
      await cleanupFixtures(db, {
        controllerIds: [host.controllerId],
        workspaceIds: [host.workspaceId],
        hostIds: [host.hostId],
      });
      await account.cleanup();
      await cleanupNpfWorkloads(adminToken, createdIds);
    }
  });

  it('API-NPF-AG4: 跨镜像不兼容额外负载逐字拒绝且零副作用（NixOS↔Ubuntu 双向）', async () => {
    const owner = await createFrontUser();
    const db = await getDb();
    const ids = await getNixosPresetIds(db);
    const nixosHost = await seedNpfHost(db, owner, { containerKey: NIXOS_CONTAINER_KEY });
    const ubuntuHost = await seedNpfHost(db, owner, { containerKey: UBUNTU_CONTAINER_KEY });
    const account = await seedGithubAccountFixture(db, owner, [{ fullName: 'owner/repo' }]);
    const suffix = uniqueSuffix();
    const createdIds: string[] = [];
    try {
      const nixosStd = await createNpfWorkload(adminToken, {
        name: `npf-ag4-nixos-${suffix}`,
        initScript: 'echo ok',
        workloadKind: 'STANDARD',
        visibility: 'PUBLIC',
        dependsOnWorkloadIds: [ids.nixosContainerId],
      });
      createdIds.push(nixosStd.id);
      const ubuntuStd = await createNpfWorkload(adminToken, {
        name: `npf-ag4-ubuntu-${suffix}`,
        initScript: 'echo ok',
        workloadKind: 'STANDARD',
        visibility: 'PUBLIC',
        dependsOnWorkloadIds: [ids.ubuntuContainerId],
      });
      createdIds.push(ubuntuStd.id);
      // 受控夹具：admin 契约不允许 STANDARD 携带 displayName；直接补展示名以验证错误文案使用 name 而非 displayName
      await db.collection('cloudworkloads').updateOne(
        { _id: oid(nixosStd.id) },
        { $set: { displayName: `NixOS Std Display ${suffix}` } },
      );
      await db.collection('cloudworkloads').updateOne(
        { _id: oid(ubuntuStd.id) },
        { $set: { displayName: `Ubuntu Std Display ${suffix}` } },
      );
      nixosStd.displayName = `NixOS Std Display ${suffix}`;
      ubuntuStd.displayName = `Ubuntu Std Display ${suffix}`;

      const call = (hostControllerId: string, workloadId: string) =>
        gqlRaw<{ setupCloudHostGithubProject: SetupOperation }>(
          SETUP,
          {
            input: {
              controllerId: hostControllerId,
              accountId: account.accountId,
              repoFullName: 'owner/repo',
              targetPath: '/home/worker/workspace',
              workloadIds: [workloadId],
              createSession: false,
            },
          },
          owner.token,
        );

      const nixosBaseline = await baselineSideEffects(db, nixosHost.hostId, nixosHost.controllerId);
      const res1 = await call(nixosHost.controllerId, ubuntuStd.id);
      expect(res1.errors?.[0]?.message).toBe(errIncompatible(ubuntuStd.name));
      expect(res1.errors?.[0]?.message).not.toContain(ubuntuStd.displayName);
      expect(
        await baselineSideEffects(db, nixosHost.hostId, nixosHost.controllerId),
      ).toEqual(nixosBaseline);

      const ubuntuBaseline = await baselineSideEffects(
        db,
        ubuntuHost.hostId,
        ubuntuHost.controllerId,
      );
      const res2 = await call(ubuntuHost.controllerId, nixosStd.id);
      expect(res2.errors?.[0]?.message).toBe(errIncompatible(nixosStd.name));
      expect(res2.errors?.[0]?.message).not.toContain(nixosStd.displayName);
      expect(
        await baselineSideEffects(db, ubuntuHost.hostId, ubuntuHost.controllerId),
      ).toEqual(ubuntuBaseline);
    } finally {
      await account.cleanup();
      await nixosHost.cleanup();
      await ubuntuHost.cleanup();
      await cleanupNpfWorkloads(adminToken, createdIds);
    }
  });

  it('API-NPF-AG5: 兼容额外负载创建成功、去重保序排除固定 Github ID 与鉴权边界', async () => {
    const owner = await createFrontUser();
    const other = await createFrontUser();
    const db = await getDb();
    const ids = await getNixosPresetIds(db);
    const host = await seedNpfHost(db, owner, { containerKey: NIXOS_CONTAINER_KEY });
    const account = await seedGithubAccountFixture(db, owner, [{ fullName: 'owner/repo' }]);
    const suffix = uniqueSuffix();
    const createdIds: string[] = [];
    let operationId = '';
    try {
      const nixosStd = await createStandard(adminToken, `ag5-nixos-${suffix}`, {
        name: `npf-ag5-nixos-${suffix}`,
        dependsOnWorkloadIds: [ids.nixosContainerId],
      });
      createdIds.push(nixosStd.id);
      const genericStd = await createStandard(adminToken, `ag5-generic-${suffix}`, {
        name: `npf-ag5-generic-${suffix}`,
        dependsOnWorkloadIds: [],
      });
      createdIds.push(genericStd.id);

      const input = {
        controllerId: host.controllerId,
        accountId: account.accountId,
        repoFullName: 'owner/repo',
        targetPath: '/home/worker/workspace',
        workloadIds: [ids.githubNixosId, nixosStd.id, genericStd.id, nixosStd.id],
        createSession: false,
      };
      const baseline = await baselineSideEffects(db, host.hostId, host.controllerId);
      expect(baseline).toEqual({ githubAccountId: null, operations: 0, bindings: 0, containers: 0 });

      const anonymous = await gqlRaw(SETUP, { input });
      expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');
      expect(await baselineSideEffects(db, host.hostId, host.controllerId)).toEqual(baseline);

      const foreign = await gqlRaw(SETUP, { input }, other.token);
      expect(foreign.errors?.[0]?.message).toBe('Cloud host not found');
      expect(await baselineSideEffects(db, host.hostId, host.controllerId)).toEqual(baseline);

      const res = await gqlRaw<{ setupCloudHostGithubProject: SetupOperation }>(
        SETUP,
        { input },
        owner.token,
      );
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
      const operation = res.data!.setupCloudHostGithubProject;
      operationId = operation.id;
      expect(operation.kind).toBe('GITHUB_SETUP');
      expect(mongoose.isValidObjectId(operation.id)).toBe(true);
      expect(operation.steps.map((step) => step.key)).toEqual(
        expect.arrayContaining(['workload', 'gitSetup', 'session']),
      );
      expect(operation.steps.find((step) => step.key === 'session')?.status).toBe('SKIPPED');

      const dbOp = await db
        .collection('cloud_host_setup_operations')
        .findOne({ _id: oid(operation.id) });
      expect(dbOp).toBeTruthy();
      expect(dbOp!.kind).toBe('githubSetup');
      expect(String(dbOp!.hostId)).toBe(host.hostId);
      expect(String(dbOp!.controllerId)).toBe(host.controllerId);
      expect(String(dbOp!.tenantId)).toBe(owner.tenantId);
      expect(dbOp!.repoFullName).toBe('owner/repo');
      expect(dbOp!.targetPath).toBe('/home/worker/workspace/owner/repo');
      expect(['RUNNING', 'FAILED']).toContain(dbOp!.status);
      expect((dbOp!.setupWorkloadIds as unknown[]).map(String)).toEqual([
        nixosStd.id,
        genericStd.id,
      ]);
      expect((dbOp!.setupWorkloadIds as unknown[]).map(String)).not.toContain(ids.githubNixosId);

      const hostDoc = await db.collection('cloudhosts').findOne({ _id: host.hostObjectId });
      expect(String(hostDoc?.githubAccountId)).toBe(account.accountId);
    } finally {
      if (operationId) {
        await db
          .collection('cloud_host_setup_operations')
          .deleteOne({ _id: oid(operationId) })
          .catch(() => undefined);
      }
      await host.cleanup();
      // 异步步骤可能晚于 cleanup 写入，短暂等待后按 controllerId 再精确清理一次
      await new Promise((resolve) => setTimeout(resolve, 200));
      await cleanupFixtures(db, {
        controllerIds: [host.controllerId],
        workspaceIds: [host.workspaceId],
        hostIds: [host.hostId],
      });
      await account.cleanup();
      await cleanupNpfWorkloads(adminToken, createdIds);
    }
  });
});
