import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { adminGql, ensureAdminLogin } from './helpers.js';
import { createFrontUser } from '../support/front-users.js';
import { personalWorkspaceId } from '../support/control-plane.js';

/**
 * 工作负载 Harness 注册与租户可见性（ADMIN-WL / ADMIN-VIS 节选）。
 *
 * 契约：`contracts/admin-cloud-workload.graphql`
 * 红线：错误文案逐字；拒绝路径零新增；public 保存后名单清空；内置 Harness 不可删除。
 */
const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

function agentGql(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  }).then((res) => res.json() as Promise<{ data?: any; errors?: Array<{ message: string }> }>);
}

const FIELDS = `
  id name workloadKind isPreset harnessKey displayName acpCommand acpArgs probeCommand
  visibility visibleTenantIds initScript postScript updatedAt
`;

const CREATE = `
  mutation Create($input: CreateCloudWorkloadInput!) {
    adminCreateCloudWorkload(input: $input) { ${FIELDS} }
  }
`;

const UPDATE = `
  mutation Update($id: ID!, $input: UpdateCloudWorkloadInput!) {
    adminUpdateCloudWorkload(id: $id, input: $input) { ${FIELDS} }
  }
`;

const DELETE = `mutation Delete($id: ID!) { adminDeleteCloudWorkload(id: $id) }`;

const LIST = `query List { adminCloudWorkloads { ${FIELDS} } }`;

const HARNESS_CONFIGS = `query Configs { adminHarnessConfigs { harnessKey displayName source compactCommand } }`;

const UPSERT_CONFIG = `
  mutation Upsert($harnessKey: String!, $compactCommand: String!) {
    upsertHarnessConfig(harnessKey: $harnessKey, compactCommand: $compactCommand) { harnessKey compactCommand }
  }
`;

interface WorkloadNode {
  id: string;
  name: string;
  workloadKind: string;
  isPreset: boolean;
  harnessKey: string | null;
  displayName: string;
  acpCommand: string | null;
  acpArgs: string[];
  probeCommand: string | null;
  visibility: string;
  visibleTenantIds: string[];
  initScript: string | null;
  postScript: string | null;
}

async function mongoDb(): Promise<mongoose.mongo.Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return mongoose.connection.db ?? null;
}

describe('Admin harness workload registry API (ADMIN-WL)', () => {
  let token = '';
  const createdIds: string[] = [];
  const suffix = Date.now().toString(36);

  beforeAll(async () => {
    token = await ensureAdminLogin();
  }, 30_000);

  afterAll(async () => {
    for (const id of createdIds) {
      await adminGql(DELETE, { id }, token);
    }
  }, 30_000);

  async function create(input: Record<string, unknown>) {
    const res = await adminGql<{ adminCreateCloudWorkload: WorkloadNode }>(CREATE, { input }, token);
    if (res.data?.adminCreateCloudWorkload) createdIds.push(res.data.adminCreateCloudWorkload.id);
    return res;
  }

  it('ADMIN-WL1: 自定义 Harness 创建成功并回读字段', async () => {
    const key = `my_agent_${suffix}`;
    const res = await create({
      name: `Harness ${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: key,
      displayName: `My Agent ${suffix}`,
      acpCommand: 'my-agent',
      acpArgs: ['--acp', '--stdio'],
      probeCommand: 'my-agent --version',
      visibility: 'PUBLIC',
    });
    expect(res.errors).toBeUndefined();
    const workload = res.data!.adminCreateCloudWorkload;
    expect(workload).toMatchObject({
      workloadKind: 'HARNESS',
      harnessKey: key,
      displayName: `My Agent ${suffix}`,
      acpCommand: 'my-agent',
      acpArgs: ['--acp', '--stdio'],
      probeCommand: 'my-agent --version',
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    });

    if (HAS_MONGO) {
      const db = (await mongoDb())!;
      const doc = await db.collection('cloudworkloads').findOne({ harnessKey: key });
      expect(doc).toMatchObject({
        workloadKind: 'harness',
        harnessKey: key,
        acpCommand: 'my-agent',
        visibility: 'public',
        visibleTenantIds: [],
      });
    }
  }, 30_000);

  it('ADMIN-WL2/WL3/WL4/WL5: key 格式/保留字/重复/缺启动命令逐字拒绝且零新增', async () => {
    const before = HAS_MONGO ? await (await mongoDb())!.collection('cloudworkloads').countDocuments() : 0;

    const invalid = await create({
      name: `bad-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: 'My_Agent',
      acpCommand: 'x',
    });
    expect(invalid.errors?.[0]?.message).toBe('invalid harness key');

    const reserved = await create({
      name: `reserved-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: 'opencode',
      acpCommand: 'x',
    });
    expect(reserved.errors?.[0]?.message).toBe('harness key is reserved');

    const reservedUpper = await create({
      name: `reserved-upper-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: 'OPENCODE',
      acpCommand: 'x',
    });
    expect(reservedUpper.errors?.[0]?.message).toBe('harness key is reserved');

    const missingCommand = await create({
      name: `missing-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: `missing_${suffix}`,
    });
    expect(missingCommand.errors?.[0]?.message).toBe('acp command is required');

    if (HAS_MONGO) {
      const after = await (await mongoDb())!.collection('cloudworkloads').countDocuments();
      expect(after).toBe(before);
    }
  }, 30_000);

  it('ADMIN-WL4: 重复 harnessKey 拒绝', async () => {
    const key = `dup_${suffix}`;
    const first = await create({
      name: `dup-a-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: key,
      acpCommand: 'dup',
    });
    expect(first.errors).toBeUndefined();

    const second = await create({
      name: `dup-b-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: key,
      acpCommand: 'dup',
    });
    expect(second.errors?.[0]?.message).toBe('harness key already exists');
  }, 30_000);

  it('ADMIN-WL7: 标准负载携带 Harness 配置被拒绝', async () => {
    const res = await create({
      name: `std-harness-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'STANDARD',
      harnessKey: `std_${suffix}`,
      acpCommand: 'x',
    });
    expect(res.errors?.[0]?.message).toBe('harness config is only allowed for harness workload');
  }, 30_000);

  it('ADMIN-VIS1/2/3/4: 缺省 public、hidden 空名单、hidden 名单、public 清空名单', async () => {
    const defaultRes = await create({
      name: `vis-default-${suffix}`,
      initScript: 'echo ok',
    });
    expect(defaultRes.errors).toBeUndefined();
    expect(defaultRes.data!.adminCreateCloudWorkload).toMatchObject({
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    });

    const hiddenRes = await create({
      name: `vis-hidden-${suffix}`,
      initScript: 'echo ok',
      visibility: 'HIDDEN',
      visibleTenantIds: [],
    });
    expect(hiddenRes.errors).toBeUndefined();
    expect(hiddenRes.data!.adminCreateCloudWorkload).toMatchObject({
      visibility: 'HIDDEN',
      visibleTenantIds: [],
    });

    const tenantId = new mongoose.Types.ObjectId().toString();
    if (HAS_MONGO) {
      const db = (await mongoDb())!;
      await db.collection('tenants').insertOne({
        _id: new mongoose.Types.ObjectId(tenantId),
        name: `vis-tenant-${suffix}-${tenantId.slice(-6)}`,
        type: 'team',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    const withTenant = await create({
      name: `vis-tenant-${suffix}`,
      initScript: 'echo ok',
      visibility: 'HIDDEN',
      visibleTenantIds: [tenantId],
    });
    expect(withTenant.errors).toBeUndefined();
    const created = withTenant.data!.adminCreateCloudWorkload;
    expect(created.visibleTenantIds).toEqual([tenantId]);

    const publicAgain = await adminGql<{ adminUpdateCloudWorkload: WorkloadNode }>(
      UPDATE,
      { id: created.id, input: { visibility: 'PUBLIC', visibleTenantIds: [tenantId] } },
      token,
    );
    expect(publicAgain.errors).toBeUndefined();
    expect(publicAgain.data!.adminUpdateCloudWorkload).toMatchObject({
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    });
    if (HAS_MONGO) {
      const db = (await mongoDb())!;
      const doc = await db.collection('cloudworkloads').findOne({ _id: new mongoose.Types.ObjectId(created.id) });
      expect(doc?.visibleTenantIds).toEqual([]);
    }
  }, 30_000);

  it('ADMIN-WL6: args/probe 越界逐字拒绝', async () => {
    const longArgs = await create({
      name: `args-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: `args_${suffix}`,
      acpCommand: 'x',
      acpArgs: Array.from({ length: 21 }, () => 'a'),
    });
    expect(longArgs.errors?.[0]?.message).toBe('invalid acp args');

    const longArg = await create({
      name: `arg-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: `arg_${suffix}`,
      acpCommand: 'x',
      acpArgs: ['a'.repeat(129)],
    });
    expect(longArg.errors?.[0]?.message).toBe('invalid acp args');

    const longProbe = await create({
      name: `probe-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: `probe_${suffix}`,
      acpCommand: 'x',
      probeCommand: 'x'.repeat(513),
    });
    expect(longProbe.errors?.[0]?.message).toBe('invalid probe command');
  }, 30_000);

  it('ADMIN-WL8/VIS8: 类型与 key 不可变；列表含类型/可见性字段', async () => {
    const key = `immutable_${suffix}`;
    const created = await create({
      name: `immutable-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: key,
      acpCommand: 'x',
    });
    expect(created.errors).toBeUndefined();
    const id = created.data!.adminCreateCloudWorkload.id;

    const mutatedKind = await adminGql(
      UPDATE,
      { id, input: { workloadKind: 'STANDARD' } },
      token,
    );
    expect(mutatedKind.errors?.[0]?.message).toContain('workloadKind');

    const mutatedKey = await adminGql(
      UPDATE,
      { id, input: { harnessKey: 'renamed_key' } },
      token,
    );
    expect(mutatedKey.errors?.[0]?.message).toContain('harnessKey');

    const list = await adminGql<{ adminCloudWorkloads: WorkloadNode[] }>(LIST, undefined, token);
    const item = list.data!.adminCloudWorkloads.find((entry) => entry.id === id);
    expect(item).toMatchObject({
      workloadKind: 'HARNESS',
      harnessKey: key,
      displayName: `immutable-${suffix}`,
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    });
  }, 30_000);

  it('ADMIN-VIS5: 不存在的租户被拒绝且零修改', async () => {
    const res = await create({
      name: `vis-missing-${suffix}`,
      initScript: 'echo ok',
      visibility: 'HIDDEN',
      visibleTenantIds: [new mongoose.Types.ObjectId().toString()],
    });
    expect(res.errors?.[0]?.message).toBe('invalid tenant in visible tenants');
  }, 30_000);

  it('ADMIN-HC1/HC2/HC5: 配置列表含自定义、按 key upsert、删除后消失', async () => {
    const key = `cfg_${suffix}`;
    const created = await create({
      name: `cfg-workload-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: key,
      displayName: `Cfg ${suffix}`,
      acpCommand: 'cfg-agent',
      visibility: 'PUBLIC',
    });
    expect(created.errors).toBeUndefined();
    const workloadId = created.data!.adminCreateCloudWorkload.id;

    const list = await adminGql<{ adminHarnessConfigs: Array<{ harnessKey: string; source: string }> }>(
      HARNESS_CONFIGS,
      undefined,
      token,
    );
    const config = list.data!.adminHarnessConfigs.find((item) => item.harnessKey === key);
    expect(config).toMatchObject({ source: 'CUSTOM' });

    const upsert = await adminGql(
      UPSERT_CONFIG,
      { harnessKey: key, compactCommand: '/sum' },
      token,
    );
    expect(upsert.errors).toBeUndefined();

    await adminGql(DELETE, { id: workloadId }, token);
    const after = await adminGql<{ adminHarnessConfigs: Array<{ harnessKey: string }> }>(
      HARNESS_CONFIGS,
      undefined,
      token,
    );
    expect(after.data!.adminHarnessConfigs.some((item) => item.harnessKey === key)).toBe(false);
  }, 30_000);

  it('ADMIN-VIS6/7: 停用租户仍允许保存；名单上限 200', async () => {
    const tenantId = new mongoose.Types.ObjectId();
    if (HAS_MONGO) {
      const db = (await mongoDb())!;
      await db.collection('tenants').insertOne({
        _id: tenantId,
        name: `vis-disabled-${suffix}-${String(tenantId).slice(-6)}`,
        type: 'team',
        status: 'disabled',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
    try {
      const created = await create({
        name: `vis-disabled-${suffix}`,
        initScript: 'echo ok',
        visibility: 'HIDDEN',
        visibleTenantIds: [String(tenantId)],
      });
      expect(created.errors).toBeUndefined();
      const id = created.data!.adminCreateCloudWorkload.id;
      const updated = await adminGql<{ adminUpdateCloudWorkload: WorkloadNode }>(
        UPDATE,
        { id, input: { initScript: 'echo updated' } },
        token,
      );
      expect(updated.errors).toBeUndefined();
      expect(updated.data!.adminUpdateCloudWorkload.visibleTenantIds).toEqual([String(tenantId)]);
    } finally {
      if (HAS_MONGO) {
        const db = (await mongoDb())!;
        await db.collection('tenants').deleteOne({ _id: tenantId });
      }
    }

    const many = Array.from({ length: 201 }, () => new mongoose.Types.ObjectId().toString());
    const tooMany = await create({
      name: `vis-many-${suffix}`,
      initScript: 'echo ok',
      visibility: 'HIDDEN',
      visibleTenantIds: many,
    });
    expect(tooMany.errors?.[0]?.message).toBe('too many visible tenants');
  }, 30_000);

  it.skipIf(!HAS_MONGO)('ADMIN-WL10: 删除自定义 Harness 清理配置行且存量云电脑不受影响', async () => {
    const key = `delcfg_${suffix}`;
    const created = await create({
      name: `delcfg-workload-${suffix}`,
      initScript: 'echo ok',
      workloadKind: 'HARNESS',
      harnessKey: key,
      acpCommand: 'del-agent',
      visibility: 'PUBLIC',
    });
    expect(created.errors).toBeUndefined();
    const workloadId = created.data!.adminCreateCloudWorkload.id;

    const upsert = await adminGql(UPSERT_CONFIG, { harnessKey: key, compactCommand: '/del' }, token);
    expect(upsert.errors).toBeUndefined();

    const db = (await mongoDb())!;
    const user = await createFrontUser();
    const resourceWorkspaceId = new mongoose.Types.ObjectId(await personalWorkspaceId(user.token));
    const hostId = new mongoose.Types.ObjectId();
    const controllerId = new mongoose.Types.ObjectId();
    const cwId = new mongoose.Types.ObjectId();
    const keyId = new mongoose.Types.ObjectId();
    const now = new Date();
    await db.collection('controllers').insertOne({
      _id: controllerId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      workspaceId: resourceWorkspaceId,
      name: `delcfg-${controllerId}`,
      hostname: `delcfg-${controllerId}`,
      type: 'cloud',
      version: '2.30.0',
      keyId,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection('controllerworkspaces').insertOne({
      _id: cwId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      controllerId,
      name: 'workspace',
      path: '/home/worker/workspace',
      isEnabled: true,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection('cloudhosts').insertOne({
      _id: hostId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      name: `delcfg-host-${hostId}`,
      harnessKeys: [key],
      harnessTypes: [],
      status: 'RUNNING',
      controllerId,
      keyId,
      workspaceId: cwId,
      resourceWorkspaceId,
      createdAt: now,
      updatedAt: now,
    });
    const containerId = new mongoose.Types.ObjectId();
    await db.collection('cloudcontainers').insertOne({
      _id: containerId,
      name: `container-${hostId}`,
      namespace: 'zag-workers',
      status: 'online',
      purpose: 'harness',
      hostId: hostId.toString(),
      harnessTypes: [key],
      installedWorkloads: [
        { workloadId, name: `delcfg-workload-${suffix}`, installedAt: now, source: 'user' },
      ],
      image: 'zero-tools/zag-worker:latest',
      createdAt: now,
      updatedAt: now,
    });

    try {
      const deleted = await adminGql(DELETE, { id: workloadId }, token);
      expect(deleted.errors).toBeUndefined();

      const configs = await adminGql<{ adminHarnessConfigs: Array<{ harnessKey: string }> }>(
        HARNESS_CONFIGS,
        undefined,
        token,
      );
      expect(configs.data!.adminHarnessConfigs.some((item) => item.harnessKey === key)).toBe(false);
      expect(await db.collection('harnessconfigs').countDocuments({ harnessKey: key })).toBe(0);
      const host = await db.collection('cloudhosts').findOne({ _id: hostId });
      expect(host?.harnessKeys).toEqual([key]);
      expect(host?.status).toBe('RUNNING');

      const caps = await agentGql(
        'query { cloudHostCapabilities { harnessOptions { harnessKey } } }',
        undefined,
        user.token,
      );
      expect(caps.errors).toBeUndefined();
      expect(
        (caps.data.cloudHostCapabilities.harnessOptions as Array<{ harnessKey: string }>).some(
          (option) => option.harnessKey === key,
        ),
      ).toBe(false);

      const workloadsRes = await agentGql(
        `query($controllerId: ID!) { cloudHostWorkloads(controllerId: $controllerId) { workloadId name installed harnessKey } }`,
        { controllerId: controllerId.toString() },
        user.token,
      );
      expect(workloadsRes.errors).toBeUndefined();
      const installedItem = (workloadsRes.data.cloudHostWorkloads as Array<Record<string, unknown>>).find(
        (item) => item.workloadId === workloadId,
      );
      expect(installedItem).toMatchObject({
        installed: true,
        name: `delcfg-workload-${suffix}`,
        harnessKey: null,
      });
    } finally {
      await db.collection('cloudcontainers').deleteOne({ _id: containerId });
      await db.collection('cloudhosts').deleteOne({ _id: hostId });
      await db.collection('controllerworkspaces').deleteOne({ _id: cwId });
      await db.collection('controllers').deleteOne({ _id: controllerId });
    }
  }, 30_000);

  it('ADMIN-WL9: 内置 Harness 不可删除、命令不可变，可改显示名/可见性/压缩指令', async () => {
    const list = await adminGql<{ adminCloudWorkloads: WorkloadNode[] }>(LIST, undefined, token);
    const preset = list.data!.adminCloudWorkloads.find((item) => item.isPreset && item.harnessKey);
    expect(preset).toBeTruthy();
    const configsBefore = await adminGql<{
      adminHarnessConfigs: Array<{ harnessKey: string; compactCommand: string }>;
    }>(HARNESS_CONFIGS, undefined, token);
    const originalCompact =
      configsBefore.data!.adminHarnessConfigs.find((item) => item.harnessKey === preset!.harnessKey)
        ?.compactCommand ?? '/compact';

    try {
      const deleted = await adminGql(DELETE, { id: preset!.id }, token);
      expect(deleted.errors?.[0]?.message).toBe('preset workload cannot be deleted');

      const commandChanged = await adminGql(
        UPDATE,
        { id: preset!.id, input: { acpCommand: 'hijacked' } },
        token,
      );
      expect(commandChanged.errors?.[0]?.message).toBe('preset harness command is immutable');

      const editable = await adminGql<{ adminUpdateCloudWorkload: WorkloadNode }>(
        UPDATE,
        {
          id: preset!.id,
          input: {
            displayName: `${preset!.displayName}-edited`,
            visibility: 'HIDDEN',
            visibleTenantIds: [],
          },
        },
        token,
      );
      expect(editable.errors).toBeUndefined();
      expect(editable.data!.adminUpdateCloudWorkload).toMatchObject({
        displayName: `${preset!.displayName}-edited`,
        visibility: 'HIDDEN',
        visibleTenantIds: [],
      });

      const compactUpdated = await adminGql(
        UPDATE,
        { id: preset!.id, input: { compactCommand: '/preset-compact' } },
        token,
      );
      expect(compactUpdated.errors).toBeUndefined();
      const configs = await adminGql<{
        adminHarnessConfigs: Array<{ harnessKey: string; compactCommand: string }>;
      }>(HARNESS_CONFIGS, undefined, token);
      expect(
        configs.data!.adminHarnessConfigs.find((item) => item.harnessKey === preset!.harnessKey)
          ?.compactCommand,
      ).toBe('/preset-compact');
    } finally {
      // 恢复共享内置行默认口径，避免污染后续套件（Spec §5.6）。
      await adminGql(
        UPDATE,
        {
          id: preset!.id,
          input: {
            displayName: preset!.displayName,
            visibility: preset!.visibility,
            visibleTenantIds: preset!.visibleTenantIds,
          },
        },
        token,
      );
      await adminGql(
        UPSERT_CONFIG,
        { harnessKey: preset!.harnessKey, compactCommand: originalCompact },
        token,
      );
    }
  }, 30_000);
});
