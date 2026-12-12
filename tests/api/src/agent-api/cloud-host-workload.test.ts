import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

// 云主机工作负载/ Github 设置 API（需要 Aspire 全量服务 + MONGODB_URI + HARNESS_ENABLED=true）。
// 不调用真实 GitHub：成功签发 token 由 services/github.test.ts 覆盖。
const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const HARNESS_ENABLED = process.env.HARNESS_ENABLED === 'true';
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

async function mongoDb(): Promise<mongoose.mongo.Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return mongoose.connection.db ?? null;
}

function gql(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  }).then((res) => res.json() as Promise<{ data?: any; errors?: Array<{ message: string }> }>);
}

const WORKLOADS = `
  query Workloads($controllerId: ID!) {
    cloudHostWorkloads(controllerId: $controllerId) {
      workloadId name displayName harnessKey workloadKind isPreset installed installedAt source paramSchema dependsOnWorkloadIds
    }
  }
`;

const CATALOG = `
  query Catalog {
    cloudHostWorkloadCatalog {
      workloadId name workloadKind isPreset installed installedAt source dependsOnWorkloadIds
    }
  }
`;

const CAPABILITIES = `
  query Caps { cloudHostCapabilities { enabled harnessOptions { harnessKey displayName source } } }
`;

const INSTALL = `
  mutation Install($input: InstallCloudHostWorkloadInput!) {
    installCloudHostWorkload(input: $input) {
      id kind status steps { key status detail } sessionId error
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

const OPERATION = `
  query Operation($id: ID!) {
    cloudHostSetupOperation(id: $id) { id kind status steps { key status detail } }
  }
`;

const RETRY = `
  mutation Retry($id: ID!) {
    retryCloudHostSetupOperation(id: $id) { id status }
  }
`;

async function newFrontUser(): Promise<{ token: string; userId: string; username: string }> {
  return createFrontUser();
}

describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)('Cloud Host Workload & Github API', () => {
  async function seedHost(userId: string) {
    const db = await mongoDb();
    if (!db) throw new Error('MONGODB_URI missing');
    const controllerId = new mongoose.Types.ObjectId();
    const hostId = new mongoose.Types.ObjectId();
    const workspaceId = new mongoose.Types.ObjectId();
    const keyId = new mongoose.Types.ObjectId();
    const globalWorkspaceId = await personalGlobalWorkspaceId(db, userId);
    await db.collection('controllers').insertOne({
      _id: controllerId,
      userId: new mongoose.Types.ObjectId(userId),
      tenantId: new mongoose.Types.ObjectId(userId),
      workspaceId: globalWorkspaceId,
      name: 'e2e-cloud',
      hostname: 'e2e-cloud',
      type: 'cloud',
      status: 'online',
      keyId,
      version: '2.6.0',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.collection('controllerworkspaces').insertOne({
      _id: workspaceId,
      userId: new mongoose.Types.ObjectId(userId),
      tenantId: new mongoose.Types.ObjectId(userId),
      controllerId,
      name: 'workspace',
      path: '/home/worker/workspace',
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.collection('cloudhosts').insertOne({
      _id: hostId,
      userId: new mongoose.Types.ObjectId(userId),
      tenantId: new mongoose.Types.ObjectId(userId),
      name: 'e2e-cloud',
      harnessTypes: ['OPENCODE'],
      status: 'RUNNING',
      controllerId,
      keyId,
      workspaceId,
      resourceWorkspaceId: globalWorkspaceId,
      containerId: new mongoose.Types.ObjectId().toString(),
      startedAt: new Date(),
      readyAt: new Date(),
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return {
      db,
      controllerId: controllerId.toString(),
      hostId: hostId.toString(),
      cleanup: async () => {
        await db.collection('cloudhosts').deleteOne({ _id: hostId });
        await db.collection('controllerworkspaces').deleteOne({ _id: workspaceId });
        await db.collection('controllers').deleteOne({ _id: controllerId });
        await db
          .collection('cloud_host_setup_operations')
          .deleteMany({ controllerId: new mongoose.Types.ObjectId(controllerId) });
        await db
          .collection('cloud_host_github_bindings')
          .deleteMany({ controllerId: new mongoose.Types.ObjectId(controllerId) });
      },
    };
  }

  async function seedGithubAccount(userId: string) {
    const db = await mongoDb();
    if (!db) throw new Error('MONGODB_URI missing');
    const accountId = new mongoose.Types.ObjectId();
    const installationId = Math.floor(Date.now() % 1_000_000_000) + Math.floor(Math.random() * 1000);
    await db.collection('githubaccounts').insertOne({
      _id: accountId,
      userId,
      tenantId: userId,
      workspaceId: (await personalGlobalWorkspaceId(db, userId)).toString(),
      githubUserId: installationId,
      githubLogin: `gh-${accountId.toString()}`,
      accessToken: 'encrypted',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.collection('githubinstallations').insertOne({
      accountId,
      installationId,
      accountLogin: `gh-${accountId.toString()}`,
      accountType: 'User',
      repos: [
        {
          repoId: 1,
          repoName: 'repo',
          fullName: 'owner/repo',
          private: false,
          permissions: { read: true, write: true },
        },
        {
          repoId: 2,
          repoName: 'repo2',
          fullName: 'owner/repo2',
          private: false,
          permissions: { read: true, write: true },
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return {
      accountId: accountId.toString(),
      cleanup: async () => {
        await db.collection('githubinstallations').deleteMany({ accountId });
        await db.collection('githubaccounts').deleteOne({ _id: accountId });
      },
    };
  }

  it('T-CHW-API1: 列表返回 Github 预制项并校验主机归属', async () => {
    const owner = await newFrontUser();
    const other = await newFrontUser();
    const seeded = await seedHost(owner.userId);
    try {
      const own = await gql(WORKLOADS, { controllerId: seeded.controllerId }, owner.token);
      expect(own.errors).toBeUndefined();
      expect(Array.isArray(own.data.cloudHostWorkloads)).toBe(true);

      const foreign = await gql(WORKLOADS, { controllerId: seeded.controllerId }, other.token);
      expect(foreign.errors?.[0]?.message).toBe('Cloud host not found');
    } finally {
      await seeded.cleanup();
    }
  });

  it('T-AH-API1: cloudHostWorkloads 含 harness 条目（kind 真实映射 + installed 标记）', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    const db = (await mongoDb())!;
    const harness = await db.collection('cloudworkloads').findOne({ presetKey: 'harness-opencode' });
    expect(harness, 'harness-opencode 预置项应由迁移 006 写入').toBeTruthy();
    const containerId = new mongoose.Types.ObjectId();
    await db.collection('cloudcontainers').insertOne({
      _id: containerId,
      name: `container-${containerId}`,
      namespace: 'zag-workers',
      status: 'online',
      purpose: 'harness',
      hostId: seeded.hostId,
      harnessTypes: ['opencode'],
      image: 'zero-tools/zag-worker:latest',
      installedWorkloads: [
        {
          workloadId: harness!._id.toString(),
          name: harness!.name,
          installedAt: new Date(),
          source: 'user',
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    try {
      const result = await gql(WORKLOADS, { controllerId: seeded.controllerId }, token);
      expect(result.errors).toBeUndefined();
      const items = result.data.cloudHostWorkloads as Array<Record<string, unknown>>;
      const harnessItem = items.find(
        (item) => item.workloadId === harness!._id.toString(),
      );
      expect(harnessItem).toMatchObject({
        name: 'OpenCode（Harness）',
        workloadKind: 'HARNESS',
        isPreset: true,
        installed: true,
        source: 'user',
      });
      // standard 条目仍为 STANDARD（真实映射，不再硬编码）
      expect(items.some((item) => item.workloadKind === 'STANDARD')).toBe(true);
      for (const item of items) {
        expect(['STANDARD', 'HARNESS']).toContain(item.workloadKind);
      }
    } finally {
      await db.collection('cloudcontainers').deleteOne({ _id: containerId });
      await seeded.cleanup();
    }
  });

  it('T-AH-API2: installCloudHostWorkload 放行 harness，已安装走 SKIPPED 幂等', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    const db = (await mongoDb())!;
    const harness = await db.collection('cloudworkloads').findOne({ presetKey: 'harness-opencode' });
    expect(harness).toBeTruthy();
    const workloadId = harness!._id.toString();
    const containerId = new mongoose.Types.ObjectId();
    await db.collection('cloudcontainers').insertOne({
      _id: containerId,
      name: `container-${containerId}`,
      namespace: 'zag-workers',
      status: 'online',
      purpose: 'harness',
      hostId: seeded.hostId,
      harnessTypes: ['opencode'],
      image: 'zero-tools/zag-worker:latest',
      installedWorkloads: [
        { workloadId, name: harness!.name, installedAt: new Date(), source: 'user' },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    async function installAndWait(): Promise<Record<string, any>> {
      const started = await gql(
        INSTALL,
        { input: { controllerId: seeded.controllerId, workloadId } },
        token,
      );
      expect(started.errors).toBeUndefined();
      const operationId = started.data.installCloudHostWorkload.id as string;
      for (let i = 0; i < 50; i += 1) {
        const polled = await gql(OPERATION, { id: operationId }, token);
        const operation = polled.data?.cloudHostSetupOperation;
        if (operation && operation.status !== 'RUNNING') return operation;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('install operation did not reach a terminal state');
    }

    try {
      // 已安装 → SKIPPED（幂等），且 harness 负载不再被拒绝为 Workload not found
      const first = await installAndWait();
      expect(first.status).toBe('SUCCEEDED');
      expect(first.steps[0]).toMatchObject({ key: 'workload', status: 'SKIPPED' });
      expect(first.steps[0].detail).toContain('已安装');

      const second = await installAndWait();
      expect(second.status).toBe('SUCCEEDED');
      expect(second.steps[0]).toMatchObject({ status: 'SKIPPED' });
    } finally {
      await db.collection('cloudcontainers').deleteOne({ _id: containerId });
      await seeded.cleanup();
    }
  });

  it('T-AH-API3 (AGENT-WL1/2/4/6): 可见目录 ∪ 已安装；隐藏负载不可新装；恢复 public 立即生效', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    const db = (await mongoDb())!;
    const hiddenInstalledId = new mongoose.Types.ObjectId();
    const hiddenNewId = new mongoose.Types.ObjectId();
    const containerId = new mongoose.Types.ObjectId();
    const now = new Date();
    await db.collection('cloudworkloads').insertMany([
      {
        _id: hiddenInstalledId,
        name: `hidden-installed-${hiddenInstalledId}`,
        initScript: 'echo ok',
        postScript: null,
        paramSchema: [],
        dependsOnWorkloadIds: [],
        workloadKind: 'standard',
        visibility: 'hidden',
        visibleTenantIds: [],
        isPreset: false,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: hiddenNewId,
        name: `hidden-new-${hiddenNewId}`,
        initScript: 'echo ok',
        postScript: null,
        paramSchema: [],
        dependsOnWorkloadIds: [],
        workloadKind: 'standard',
        visibility: 'hidden',
        visibleTenantIds: [],
        isPreset: false,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.collection('cloudcontainers').insertOne({
      _id: containerId,
      name: `container-${containerId}`,
      namespace: 'zag-workers',
      status: 'online',
      purpose: 'harness',
      hostId: seeded.hostId,
      harnessTypes: ['opencode'],
      image: 'zero-tools/zag-worker:latest',
      installedWorkloads: [
        {
          workloadId: hiddenInstalledId.toString(),
          name: `hidden-installed-${hiddenInstalledId}`,
          installedAt: now,
          source: 'user',
        },
      ],
      createdAt: now,
      updatedAt: now,
    });

    try {
      const listed = await gql(WORKLOADS, { controllerId: seeded.controllerId }, token);
      expect(listed.errors).toBeUndefined();
      const items = listed.data.cloudHostWorkloads as Array<Record<string, unknown>>;
      const installedHidden = items.find(
        (item) => item.workloadId === hiddenInstalledId.toString(),
      );
      expect(installedHidden).toMatchObject({ installed: true, workloadKind: 'STANDARD' });
      expect(items.some((item) => item.workloadId === hiddenNewId.toString())).toBe(false);

      const rejected = await gql(
        INSTALL,
        { input: { controllerId: seeded.controllerId, workloadId: hiddenNewId.toString() } },
        token,
      );
      expect(rejected.errors?.[0]?.message).toBe('Workload not found');
      // REG5：拒绝响应不泄露脚本/租户名单（仅统一不存在文案）
      expect(JSON.stringify(rejected)).not.toContain('echo ok');
      expect(JSON.stringify(rejected)).not.toContain('visibleTenantIds');

      await db
        .collection('cloudworkloads')
        .updateOne({ _id: hiddenNewId }, { $set: { visibility: 'public' } });
      const afterPublic = await gql(WORKLOADS, { controllerId: seeded.controllerId }, token);
      expect(
        (afterPublic.data.cloudHostWorkloads as Array<Record<string, unknown>>).some(
          (item) => item.workloadId === hiddenNewId.toString(),
        ),
      ).toBe(true);
    } finally {
      await db.collection('cloudcontainers').deleteOne({ _id: containerId });
      await db
        .collection('cloudworkloads')
        .deleteMany({ _id: { $in: [hiddenInstalledId, hiddenNewId] } });
      await seeded.cleanup();
    }
  }, 30_000);

  it('T-AH-API4 (AGENT-CAP4/AGENT-WL2): 已安装隐藏 Harness 保留展示但能力目录不暴露', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    const db = (await mongoDb())!;
    const key = `hidden_cap_${Date.now().toString(36)}`;
    const workloadId = new mongoose.Types.ObjectId();
    const containerId = new mongoose.Types.ObjectId();
    const now = new Date();
    await db.collection('cloudworkloads').insertOne({
      _id: workloadId,
      name: `hidden-harness-${workloadId}`,
      initScript: 'echo ok',
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
      workloadKind: 'harness',
      harnessKey: key,
      displayName: 'Hidden Harness',
      acpCommand: 'hidden',
      acpArgs: [],
      probeCommand: null,
      visibility: 'hidden',
      visibleTenantIds: [],
      isPreset: false,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection('cloudcontainers').insertOne({
      _id: containerId,
      name: `container-${containerId}`,
      namespace: 'zag-workers',
      status: 'online',
      purpose: 'harness',
      hostId: seeded.hostId,
      harnessTypes: ['opencode', key],
      image: 'zero-tools/zag-worker:latest',
      installedWorkloads: [
        { workloadId: workloadId.toString(), name: 'Hidden Harness', installedAt: now, source: 'user' },
      ],
      createdAt: now,
      updatedAt: now,
    });

    try {
      const listed = await gql(WORKLOADS, { controllerId: seeded.controllerId }, token);
      const item = (listed.data.cloudHostWorkloads as Array<Record<string, unknown>>).find(
        (entry) => entry.workloadId === workloadId.toString(),
      );
      expect(item).toMatchObject({ installed: true, harnessKey: key });

      const caps = await gql(CAPABILITIES, undefined, token);
      const keys = (caps.data.cloudHostCapabilities.harnessOptions as Array<{ harnessKey: string }>).map(
        (option) => option.harnessKey,
      );
      expect(keys).not.toContain(key);
    } finally {
      await db.collection('cloudcontainers').deleteOne({ _id: containerId });
      await db.collection('cloudworkloads').deleteOne({ _id: workloadId });
      await seeded.cleanup();
    }
  }, 30_000);

  it('T-CHG-API1: 相对路径/未授权仓库校验与 operation 归属', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    try {
      const relative = await gql(
        SETUP,
        {
          input: {
            controllerId: seeded.controllerId,
            accountId: new mongoose.Types.ObjectId().toString(),
            repoFullName: 'owner/repo',
            targetPath: 'relative/path',
          },
        },
        token,
      );
      expect(relative.errors?.[0]?.message).toBe('前缀地址必须以 / 或 ~ 开头');

      const traversal = await gql(
        SETUP,
        {
          input: {
            controllerId: seeded.controllerId,
            accountId: new mongoose.Types.ObjectId().toString(),
            repoFullName: 'owner/repo',
            targetPath: '/home/worker/../etc',
          },
        },
        token,
      );
      expect(traversal.errors?.[0]?.message).toBe('前缀地址不能包含 ..');

      const invalidRepo = await gql(
        SETUP,
        {
          input: {
            controllerId: seeded.controllerId,
            accountId: new mongoose.Types.ObjectId().toString(),
            repoFullName: 'not-a-repo',
            targetPath: '/home/worker/workspace',
          },
        },
        token,
      );
      expect(invalidRepo.errors?.[0]?.message).toBe('仓库格式应为 owner/repo');

      const retry = await gql(
        RETRY,
        { id: new mongoose.Types.ObjectId().toString() },
        token,
      );
      expect(retry.errors?.[0]?.message).toBe('Operation not found');
    } finally {
      await seeded.cleanup();
    }
  });

  it('T-GH-API-P3: 合法前缀通过校验后在授权处返回原错误', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    try {
      const unauthorized = await gql(
        SETUP,
        {
          input: {
            controllerId: seeded.controllerId,
            accountId: new mongoose.Types.ObjectId().toString(),
            repoFullName: 'owner/repo',
            targetPath: '/home/worker/workspace/',
          },
        },
        token,
      );
      // 进入授权阶段即视为前缀校验通过（账号不可见/不可用文案随作用域实现，均属该阶段）
      expect(unauthorized.errors?.[0]?.message).toMatch(
        /Github 账号不存在或(不属于当前用户|不可用)/,
      );
    } finally {
      await seeded.cleanup();
    }
  });

  it('T-GH-API-P4: ~ 前缀矩阵（合法形态归一后进入授权校验，非法形态拒绝）', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    try {
      const setup = (targetPath: string) =>
        gql(
          SETUP,
          {
            input: {
              controllerId: seeded.controllerId,
              accountId: new mongoose.Types.ObjectId().toString(),
              repoFullName: 'owner/repo',
              targetPath,
            },
          },
          token,
        );

      // 合法 ~ 形态通过归一，进入 Github 账号归属校验
      for (const targetPath of ['~/workspace', '~', '~/', '~//a', '/a/~']) {
        const result = await setup(targetPath);
        expect(result.errors?.[0]?.message).toMatch(
          /Github 账号不存在或(不属于当前用户|不可用)/,
        );
      }

      expect((await setup('~abc')).errors?.[0]?.message).toBe(
        '前缀地址必须以 / 或 ~ 开头',
      );
      expect((await setup('~x/y')).errors?.[0]?.message).toBe(
        '前缀地址必须以 / 或 ~ 开头',
      );
      expect((await setup('~/a/../b')).errors?.[0]?.message).toBe(
        '前缀地址不能包含 ..',
      );
    } finally {
      await seeded.cleanup();
    }
  });

  it('T-GH-API-L1/L2/L3: 首绑落库、异帐号拒绝、同帐号换仓库放行', async () => {
    const { token, userId } = await newFrontUser();
    const seeded = await seedHost(userId);
    const account1 = await seedGithubAccount(userId);
    const account2 = await seedGithubAccount(userId);
    const db = (await mongoDb())!;
    try {
      const first = await gql(
        SETUP,
        {
          input: {
            controllerId: seeded.controllerId,
            accountId: account1.accountId,
            repoFullName: 'owner/repo',
            targetPath: '/home/worker/workspace',
          },
        },
        token,
      );
      expect(first.errors).toBeUndefined();
      const host = await db.collection('cloudhosts').findOne({
        _id: new mongoose.Types.ObjectId(seeded.hostId),
      });
      expect(String(host?.githubAccountId)).toBe(account1.accountId);

      const foreign = await gql(
        SETUP,
        {
          input: {
            controllerId: seeded.controllerId,
            accountId: account2.accountId,
            repoFullName: 'owner/repo',
            targetPath: '/home/worker/workspace',
          },
        },
        token,
      );
      expect(foreign.errors?.[0]?.message).toBe('github account is locked');

      const sameAccount = await gql(
        SETUP,
        {
          input: {
            controllerId: seeded.controllerId,
            accountId: account1.accountId,
            repoFullName: 'owner/repo2',
            targetPath: '/home/worker/workspace',
          },
        },
        token,
      );
      expect(sameAccount.errors?.[0]?.message).not.toBe('github account is locked');
    } finally {
      await account1.cleanup();
      await account2.cleanup();
      await seeded.cleanup();
    }
  });

  it('T-CAT-API1/T-CAT-API2: 负载目录需登录且返回 standard 列表', async () => {
    const anonymous = await gql(CATALOG);
    expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');

    const { token } = await newFrontUser();
    const result = await gql(CATALOG, {}, token);
    expect(result.errors).toBeUndefined();
    const items = result.data.cloudHostWorkloadCatalog as Array<Record<string, unknown>>;
    expect(Array.isArray(items)).toBe(true);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.workloadKind).toBe('STANDARD');
      expect(item.installed).toBe(false);
      expect(item.installedAt).toBeNull();
      expect(item.source).toBeNull();
    }
    expect(items.map((item) => item.name)).toEqual(
      expect.arrayContaining(['Aspire', 'Docker', '.NET', 'MongoDB']),
    );
  });
});
