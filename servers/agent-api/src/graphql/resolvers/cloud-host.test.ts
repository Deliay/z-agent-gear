import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/cloud-host-service.js', () => ({
  cloudHostService: {
    getCapabilities: vi.fn(),
    list: vi.fn(),
    stopImpact: vi.fn(),
    create: vi.fn(),
    stop: vi.fn(),
    delete: vi.fn(),
    mapCloudHost: vi.fn((host: Record<string, unknown>, activeSessionCount = 0) => ({ id: String(host._id), ...host, activeSessionCount })),
    getAgentGearVersionInfo: vi.fn(),
    upgradeCloudHostAgentGear: vi.fn(),
  },
  resolveDefaultWorkingDirectoryPath: (
    host: Record<string, unknown>,
    directory: Record<string, unknown> | null,
    requestUserId: string,
    hasWorkspaceContext = false,
  ) => {
    const fallback = process.env.CLOUD_HOST_DEFAULT_WORKSPACE || '/home/worker/workspace';
    if (!directory || !directory.path) return fallback;
    const owned = hasWorkspaceContext
      ? String(directory.controllerId ?? '') === String(host.controllerId ?? '')
      : String(directory.userId ?? '') === String(host.userId ?? requestUserId);
    return owned ? String(directory.path) : fallback;
  },
  toCloudHostGraphQLError: (err: unknown): never => {
    const message = err instanceof Error ? err.message : String(err);
    const whitelist = new Set([
      'Not authenticated',
      'Cloud host not found',
      'cloud host is not running',
      'container is not online',
      'agent-gear upgrade is not supported by the current version',
      'agent-gear upgrade already in progress',
    ]);
    throw new Error(whitelist.has(message) ? message : 'internal error');
  },
}));

vi.mock('../../models/cloud-host.js', () => ({
  CloudHost: { findOne: vi.fn() },
}));

vi.mock('../../models/session.js', () => ({
  Session: { countDocuments: vi.fn() },
}));

vi.mock('../../services/billing-client.js', () => ({
  billingClient: { getPriceQuote: vi.fn(), getAccount: vi.fn() },
}));

import { cloudHostResolvers } from './cloud-host.js';
import { cloudHostService } from '../../services/cloud-host-service.js';
import { CloudHost } from '../../models/cloud-host.js';
import { Session } from '../../models/session.js';
import { billingClient } from '../../services/billing-client.js';
import { runWithWorkspace } from '../../services/workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { cloudHostSpecService } from '../../services/cloud-host-spec-service.js';
import { config } from '../../config/index.js';

const context = { currentUser: null } as never;
const authContext = { currentUser: { id: 'user-1', username: 'u' } } as never;

function loadersContext(loaders: Record<string, unknown>) {
  return {
    currentUser: { id: '507f1f77bcf86cd7994390c1', username: 'u' },
    cloudHostLoaders: loaders,
  } as never;
}

function loaderMap(overrides: Record<string, unknown> = {}) {
  return {
    hostStorage: { load: vi.fn().mockResolvedValue(null) },
    containerAgentGearVersion: { load: vi.fn().mockResolvedValue(null) },
    workloadInstalling: { load: vi.fn().mockResolvedValue(null) },
    workingDirectory: { load: vi.fn().mockResolvedValue(null) },
    controllerCloudHost: { load: vi.fn().mockResolvedValue(null) },
    activeSessionCount: { load: vi.fn().mockResolvedValue(0) },
    ...overrides,
  };
}

const HOST_ID = '507f1f77bcf86cd799439011';

function chain(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

describe('cloudHostResolvers authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['cloudHostCapabilities', () => cloudHostResolvers.Query.cloudHostCapabilities({}, {}, context)],
    ['myCloudHosts', () => cloudHostResolvers.Query.myCloudHosts({}, {}, context)],
    ['cloudHostBillingQuote', () => cloudHostResolvers.Query.cloudHostBillingQuote({}, {}, context)],
    [
      'cloudHostWorkloadCatalog',
      () => cloudHostResolvers.Query.cloudHostWorkloadCatalog({}, {}, context),
    ],
    [
      'cloudHostStopImpact',
      () => cloudHostResolvers.Query.cloudHostStopImpact({}, { id: '507f1f77bcf86cd799439011' }, context),
    ],
    [
      'createCloudHost',
      () =>
        cloudHostResolvers.Mutation.createCloudHost(
          {},
          { input: { name: 'x', harnessTypes: ['OPENCODE'], specId: '507f1f77bcf86cd7994390b1' } },
          context,
        ),
    ],
    [
      'stopCloudHost',
      () => cloudHostResolvers.Mutation.stopCloudHost({}, { id: '507f1f77bcf86cd799439011' }, context),
    ],
    [
      'deleteCloudHost',
      () => cloudHostResolvers.Mutation.deleteCloudHost({}, { id: '507f1f77bcf86cd799439011' }, context),
    ],
    [
      'upgradeCloudHostAgentGear',
      () =>
        cloudHostResolvers.Mutation.upgradeCloudHostAgentGear(
          {},
          { controllerId: '507f1f77bcf86cd799439012' },
          context,
        ),
    ],
  ])('%s requires authentication', async (_name, invoke) => {
    await expect(invoke()).rejects.toThrow('Not authenticated');
  });

  it('does not call the service for unauthenticated requests', () => {
    expect(cloudHostService.create).not.toHaveBeenCalled();
    expect(cloudHostService.stop).not.toHaveBeenCalled();
    expect(cloudHostService.delete).not.toHaveBeenCalled();
  });
});

describe('cloudHostResolvers.Query.cloudHost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the host owned by the caller, including soft-deleted ones', async () => {
    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain({
        _id: HOST_ID,
        userId: 'user-1',
        name: 'host',
        controllerId: '507f1f77bcf86cd799439012',
        status: 'RUNNING',
        deletedAt: new Date(),
      }) as never,
    );
    const loaders = loaderMap({
      activeSessionCount: { load: vi.fn().mockResolvedValue(2) },
    });
    const contextWithLoaders = loadersContext(loaders);

    const result = await cloudHostResolvers.Query.cloudHost(
      {},
      { id: HOST_ID },
      contextWithLoaders,
    );

    // C-27：契约承诺「软删除仍返回」——显式断言 deletedAt 透传，而非仅断言对象存在
    expect(CloudHost.findOne).toHaveBeenCalledWith({ _id: HOST_ID, userId: '507f1f77bcf86cd7994390c1' });
    expect(loaders.activeSessionCount.load).toHaveBeenCalledWith('507f1f77bcf86cd799439012');
    expect(result).toMatchObject({ id: HOST_ID, name: 'host', activeSessionCount: 2 });
    expect(result).toMatchObject({ deletedAt: expect.anything() });
  });

  it('returns null for a malformed id without querying the database', async () => {
    await expect(
      cloudHostResolvers.Query.cloudHost({}, { id: 'not-an-id' }, authContext),
    ).resolves.toBeNull();
    expect(CloudHost.findOne).not.toHaveBeenCalled();
  });

  it('returns null when the host belongs to someone else', async () => {
    vi.mocked(CloudHost.findOne).mockReturnValue(chain(null) as never);
    await expect(
      cloudHostResolvers.Query.cloudHost({}, { id: HOST_ID }, authContext),
    ).resolves.toBeNull();
  });

  it('forwards createDefaultSession only when provided', async () => {
    vi.mocked(cloudHostService.create).mockResolvedValue({ id: 'host-1' } as never);

    await cloudHostResolvers.Mutation.createCloudHost(
      {},
      { input: { name: 'x', harnessTypes: ['OPENCODE'], createDefaultSession: false, specId: '507f1f77bcf86cd7994390b1' } },
      authContext,
    );
    expect(cloudHostService.create).toHaveBeenCalledWith('user-1', {
      name: 'x',
      harnessTypes: ['OPENCODE'],
      workloadIds: undefined,
      specId: '507f1f77bcf86cd7994390b1',
      createDefaultSession: false,
    });

    await cloudHostResolvers.Mutation.createCloudHost(
      {},
      { input: { name: 'y', harnessTypes: ['OPENCODE'], specId: '507f1f77bcf86cd7994390b1' } },
      authContext,
    );
    expect(vi.mocked(cloudHostService.create).mock.calls[1][1]).not.toHaveProperty(
      'createDefaultSession',
    );
  });

  it('T-AG-R1: forwards containerKey verbatim (string/null) and omits key when undefined', async () => {
    vi.mocked(cloudHostService.create).mockResolvedValue({ id: 'host-1' } as never);

    await cloudHostResolvers.Mutation.createCloudHost(
      {},
      {
        input: {
          name: 'x',
          harnessTypes: ['OPENCODE'],
          specId: '507f1f77bcf86cd7994390b1',
          containerKey: 'nixos-container',
        },
      },
      authContext,
    );
    expect(cloudHostService.create).toHaveBeenNthCalledWith(1, 'user-1', {
      name: 'x',
      harnessTypes: ['OPENCODE'],
      workloadIds: undefined,
      specId: '507f1f77bcf86cd7994390b1',
      containerKey: 'nixos-container',
    });

    await cloudHostResolvers.Mutation.createCloudHost(
      {},
      {
        input: {
          name: 'y',
          harnessTypes: ['OPENCODE'],
          specId: '507f1f77bcf86cd7994390b1',
          containerKey: null,
        },
      },
      authContext,
    );
    expect(vi.mocked(cloudHostService.create).mock.calls[1][1]).toEqual({
      name: 'y',
      harnessTypes: ['OPENCODE'],
      workloadIds: undefined,
      specId: '507f1f77bcf86cd7994390b1',
      containerKey: null,
    });

    await cloudHostResolvers.Mutation.createCloudHost(
      {},
      {
        input: {
          name: 'z',
          harnessTypes: ['OPENCODE'],
          specId: '507f1f77bcf86cd7994390b1',
        },
      },
      authContext,
    );
    expect(vi.mocked(cloudHostService.create).mock.calls[2][1]).not.toHaveProperty('containerKey');

    // 不 trim、不补默认：原样透传
    await cloudHostResolvers.Mutation.createCloudHost(
      {},
      {
        input: {
          name: 'spaced',
          harnessTypes: ['OPENCODE'],
          specId: '507f1f77bcf86cd7994390b1',
          containerKey: '  nixos-container  ',
        },
      },
      authContext,
    );
    expect(vi.mocked(cloudHostService.create).mock.calls[3][1]).toMatchObject({
      containerKey: '  nixos-container  ',
    });
  });

  it('passes githubAccountId through to the service', async () => {
    vi.mocked(cloudHostService.create).mockResolvedValue({ id: HOST_ID } as never);
    await cloudHostResolvers.Mutation.createCloudHost(
      {},
      { input: { name: 'x', harnessTypes: ['OPENCODE'], githubAccountId: '507f1f77bcf86cd799439099', specId: '507f1f77bcf86cd7994390b1' } },
      authContext,
    );
    expect(vi.mocked(cloudHostService.create).mock.calls[0][1]).toMatchObject({
      githubAccountId: '507f1f77bcf86cd799439099',
    });
  });
});

describe('cloudHostResolvers.Controller.cloudHost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-CH-TEAM1: Controller.cloudHost 经请求级 loader 批量读取云容器与活动会话数', async () => {
    const loaders = loaderMap({
      controllerCloudHost: {
        load: vi.fn().mockResolvedValue({
          _id: HOST_ID,
          userId: 'user-2',
          controllerId: '507f1f77bcf86cd799439012',
          status: 'RUNNING',
          deletedAt: null,
        }),
      },
      activeSessionCount: { load: vi.fn().mockResolvedValue(3) },
    });
    const contextWithLoaders = loadersContext(loaders);

    const result = await runWithWorkspace(
      {
        id: 'ws-team',
        tenantId: '507f1f77bcf86cd7994390e1',
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: 'ws-global',
      },
      () =>
        cloudHostResolvers.Controller.cloudHost(
          { id: '507f1f77bcf86cd799439012', type: 'cloud' },
          {},
          contextWithLoaders,
        ),
    );

    expect(CloudHost.findOne).not.toHaveBeenCalled();
    expect(loaders.controllerCloudHost.load).toHaveBeenCalledWith('507f1f77bcf86cd799439012');
    expect(loaders.activeSessionCount.load).toHaveBeenCalledWith('507f1f77bcf86cd799439012');
    expect(result).toMatchObject({ id: HOST_ID, userId: 'user-2', activeSessionCount: 3 });
  });

  it('T-CH-TEAM2: Controller.cloudHost 无宿主返回 null；local 控制器不触发 loader', async () => {
    const loaders = loaderMap({
      controllerCloudHost: { load: vi.fn().mockResolvedValue(null) },
    });
    const contextWithLoaders = loadersContext(loaders);
    await expect(
      cloudHostResolvers.Controller.cloudHost(
        { id: '507f1f77bcf86cd799439012', type: 'cloud' },
        {},
        contextWithLoaders,
      ),
    ).resolves.toBeNull();
    expect(loaders.activeSessionCount.load).not.toHaveBeenCalled();

    await expect(
      cloudHostResolvers.Controller.cloudHost(
        { id: '507f1f77bcf86cd799439012', type: 'local' },
        {},
        contextWithLoaders,
      ),
    ).resolves.toBeNull();
    expect(loaders.controllerCloudHost.load).toHaveBeenCalledTimes(1);
  });
});

describe('cloudHostResolvers.Query.cloudHostBillingQuote', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-CH-QL1: 聚合价目与可用余额', async () => {
    vi.mocked(billingClient.getPriceQuote).mockResolvedValue([
      { productId: 'cloud_host.create', unitPrice: 5, currency: 'credits' },
      { productId: 'container.minute', unitPrice: 1, currency: 'credits' },
    ] as never);
    vi.mocked(billingClient.getAccount).mockResolvedValue({ availableBalance: 12.5 } as never);
    await expect(
      cloudHostResolvers.Query.cloudHostBillingQuote({}, {}, authContext),
    ).resolves.toEqual({ createCredits: 5, perMinuteCredits: 1, availableBalance: 12.5 });
  });

  it('T-CH-QL2: 计费不可用时降级回退默认价目且余额为 null', async () => {
    vi.mocked(billingClient.getPriceQuote).mockRejectedValue(new Error('down'));
    vi.mocked(billingClient.getAccount).mockRejectedValue(new Error('down'));
    await expect(
      cloudHostResolvers.Query.cloudHostBillingQuote({}, {}, authContext),
    ).resolves.toEqual({ createCredits: 5, perMinuteCredits: 1, availableBalance: null });
  });

  it('T-OBS B1: 降级告警错误对象进 err 字段（message/stack 不丢，不落 reason)', async () => {
    const warnSpy = vi.spyOn(rootLogger, 'warn').mockImplementation((() => rootLogger) as never);
    const priceErr = new Error('price service down');
    const accountErr = new Error('account service down');
    vi.mocked(billingClient.getPriceQuote).mockRejectedValue(priceErr);
    vi.mocked(billingClient.getAccount).mockRejectedValue(accountErr);

    await cloudHostResolvers.Query.cloudHostBillingQuote({}, {}, authContext);

    const priceCall = warnSpy.mock.calls.find(
      (c) => (c[0] as { event?: string })?.event === 'price-fallback',
    );
    expect(priceCall).toBeDefined();
    expect(priceCall![0]).toMatchObject({ err: priceErr });
    expect(priceCall![0]).not.toHaveProperty('reason');

    const accountCall = warnSpy.mock.calls.find(
      (c) => (c[0] as { event?: string })?.event === 'balance-unavailable',
    );
    expect(accountCall).toBeDefined();
    expect(accountCall![0]).toMatchObject({ err: accountErr });
    expect(accountCall![0]).not.toHaveProperty('reason');

    warnSpy.mockRestore();
  });
});

describe('云电脑工作组件版本与立即升级 resolver（T-UPG-R）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-UPG-R1: CloudHost.agentGearVersion 委托 service；service 抛错降级 null 不拖垮查询', async () => {
    const info = {
      currentVersion: '2.19.0',
      latestVersion: '2.20.0',
      upgradeAvailable: true,
      autoUpdateIntervalMinutes: 10,
    };
    vi.mocked(cloudHostService.getAgentGearVersionInfo).mockResolvedValueOnce(info as never);
    await expect(
      cloudHostResolvers.CloudHost.agentGearVersion({ id: HOST_ID } as never, {}, authContext),
    ).resolves.toEqual(info);

    vi.mocked(cloudHostService.getAgentGearVersionInfo).mockRejectedValueOnce(
      new Error('boom'),
    );
    await expect(
      cloudHostResolvers.CloudHost.agentGearVersion({ id: HOST_ID } as never, {}, authContext),
    ).resolves.toMatchObject({
      currentVersion: null,
      latestVersion: null,
      upgradeAvailable: false,
    });
  });

  it('T-UPG-R2: 未认证 → Not authenticated；白名单六条逐字透传；未命中 → internal error；参数透传', async () => {
    await expect(
      cloudHostResolvers.Mutation.upgradeCloudHostAgentGear(
        {},
        { controllerId: '507f1f77bcf86cd799439012' },
        context,
      ),
    ).rejects.toThrow('Not authenticated');

    for (const message of [
      'Cloud host not found',
      'cloud host is not running',
      'container is not online',
      'agent-gear upgrade is not supported by the current version',
      'agent-gear upgrade already in progress',
    ]) {
      vi.mocked(cloudHostService.upgradeCloudHostAgentGear).mockRejectedValueOnce(
        new Error(message),
      );
      await expect(
        cloudHostResolvers.Mutation.upgradeCloudHostAgentGear(
          {},
          { controllerId: '507f1f77bcf86cd799439012' },
          authContext,
        ),
      ).rejects.toThrow(message);
    }

    vi.mocked(cloudHostService.upgradeCloudHostAgentGear).mockRejectedValueOnce(
      new Error('UnexpectedFailure'),
    );
    await expect(
      cloudHostResolvers.Mutation.upgradeCloudHostAgentGear(
        {},
        { controllerId: '507f1f77bcf86cd799439012' },
        authContext,
      ),
    ).rejects.toThrow('internal error');

    vi.mocked(cloudHostService.upgradeCloudHostAgentGear).mockResolvedValueOnce({
      accepted: true,
    });
    await expect(
      cloudHostResolvers.Mutation.upgradeCloudHostAgentGear(
        {},
        { controllerId: '507f1f77bcf86cd799439012' },
        authContext,
      ),
    ).resolves.toEqual({ accepted: true });
    expect(cloudHostService.upgradeCloudHostAgentGear).toHaveBeenLastCalledWith(
      '507f1f77bcf86cd799439012',
      'user-1',
    );
  });
});


describe('云容器字段请求级 loader / 短路（T-CHLP-RES1~6）', () => {
  const STORAGE_ID = '507f1f77bcf86cd7994390a9';
  const DIRECTORY_ID = '507f1f77bcf86cd7994390c9';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-CHLP-RES1: myCloudHosts 委托 cloudHostService.list(userId)', async () => {
    vi.mocked(cloudHostService.list).mockResolvedValue([{ id: HOST_ID }] as never);
    const result = await cloudHostResolvers.Query.myCloudHosts({}, {}, authContext);
    expect(cloudHostService.list).toHaveBeenCalledWith('user-1');
    expect(result).toEqual([{ id: HOST_ID }]);
  });

  it('T-CHLP-RES2: workloadInstalling 非 STARTING 直接 null 且零 loader 调用；STARTING 走 loader', async () => {
    const loaders = loaderMap({
      workloadInstalling: { load: vi.fn().mockResolvedValue('installing-workload') },
    });
    const ctx = loadersContext(loaders);

    await expect(
      cloudHostResolvers.CloudHost.workloadInstalling(
        { id: HOST_ID, status: 'RUNNING' },
        {},
        ctx,
      ),
    ).resolves.toBeNull();
    await expect(
      cloudHostResolvers.CloudHost.workloadInstalling(
        { id: HOST_ID, status: 'STOPPED' },
        {},
        ctx,
      ),
    ).resolves.toBeNull();
    expect(loaders.workloadInstalling.load).not.toHaveBeenCalled();

    await expect(
      cloudHostResolvers.CloudHost.workloadInstalling(
        { id: HOST_ID, status: 'STARTING' },
        {},
        ctx,
      ),
    ).resolves.toBe('installing-workload');
    expect(loaders.workloadInstalling.load).toHaveBeenCalledWith(HOST_ID);
  });

  it('T-CHLP-RES3: storage/storageRestoring 走 hostStorage loader 且不暴露 currentArchive；非 STARTING 短路', async () => {
    const hostStorageEntry = {
      summary: { id: STORAGE_ID, name: 's', sizeGi: 10, status: 'ARCHIVED', usageBytes: 100 },
      hasCurrentArchive: true,
    };
    const loaders = loaderMap({
      hostStorage: { load: vi.fn().mockResolvedValue(hostStorageEntry) },
    });
    const ctx = loadersContext(loaders);
    const parent = { id: HOST_ID, status: 'STARTING', storageId: STORAGE_ID };

    const summary = await cloudHostResolvers.CloudHost.storage(parent, {}, ctx);
    expect(summary).toEqual(hostStorageEntry.summary);
    expect(summary).not.toHaveProperty('currentArchive');
    await expect(
      cloudHostResolvers.CloudHost.storageRestoring(parent, {}, ctx),
    ).resolves.toBe(true);
    expect(loaders.hostStorage.load).toHaveBeenCalledTimes(2);
    expect(loaders.hostStorage.load).toHaveBeenCalledWith(STORAGE_ID);

    const callsBefore = (loaders.hostStorage.load as ReturnType<typeof vi.fn>).mock.calls.length;
    await expect(
      cloudHostResolvers.CloudHost.storageRestoring(
        { id: HOST_ID, status: 'RUNNING', storageId: STORAGE_ID },
        {},
        ctx,
      ),
    ).resolves.toBe(false);
    expect((loaders.hostStorage.load as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);
  });

  it('T-CHLP-RES4: defaultWorkingDirectory 经 loader 并按上下文控制器/用户归属校验后回退', async () => {
    const directory = {
      id: DIRECTORY_ID,
      path: '/work/repo',
      controllerId: '507f1f77bcf86cd799439012',
      userId: '507f1f77bcf86cd7994390c1',
    };
    const loaders = loaderMap({
      workingDirectory: { load: vi.fn().mockResolvedValue(directory) },
    });
    const ctx = loadersContext(loaders);
    const parent = {
      id: HOST_ID,
      controllerId: '507f1f77bcf86cd799439012',
      workingDirectoryId: DIRECTORY_ID,
    };

    const withContext = await runWithWorkspace(
      {
        id: 'ws-team',
        tenantId: '507f1f77bcf86cd7994390e1',
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: 'ws-global',
      },
      () => cloudHostResolvers.CloudHost.defaultWorkingDirectory(parent, {}, ctx),
    );
    expect(withContext).toBe('/work/repo');
    expect(loaders.workingDirectory.load).toHaveBeenCalledWith(DIRECTORY_ID);

    const wrongController = await runWithWorkspace(
      {
        id: 'ws-team',
        tenantId: '507f1f77bcf86cd7994390e1',
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: 'ws-global',
      },
      () =>
        cloudHostResolvers.CloudHost.defaultWorkingDirectory(
          { ...parent, controllerId: '507f1f77bcf86cd799439099' },
          {},
          ctx,
        ),
    );
    expect(wrongController).toBe(config.cloudHostDefaultWorkspace);

    const withoutContext = await cloudHostResolvers.CloudHost.defaultWorkspace(parent, {}, ctx);
    expect(withoutContext).toBe('/work/repo');
    const wrongUser = await cloudHostResolvers.CloudHost.defaultWorkspace(
      { ...parent, userId: '507f1f77bcf86cd7994390ff' },
      {},
      ctx,
    );
    expect(wrongUser).toBe(config.cloudHostDefaultWorkspace);

    vi.mocked(loaders.workingDirectory.load).mockResolvedValueOnce(null);
    await expect(
      cloudHostResolvers.CloudHost.defaultWorkingDirectory(parent, {}, ctx),
    ).resolves.toBe(config.cloudHostDefaultWorkspace);
  });

  it('T-CHLP-RES5: agentGearVersion 经 loader 取当前版本后装配；loader 异常整字段降级', async () => {
    const loaders = loaderMap({
      containerAgentGearVersion: { load: vi.fn().mockResolvedValue('2.19.0') },
    });
    const ctx = loadersContext(loaders);
    const info = {
      currentVersion: '2.19.0',
      latestVersion: '2.20.0',
      upgradeAvailable: true,
      autoUpdateIntervalMinutes: 10,
    };
    vi.mocked(cloudHostService.getAgentGearVersionInfo).mockResolvedValueOnce(info as never);
    const parent = { id: HOST_ID, containerId: '507f1f77bcf86cd799439021' };
    await expect(
      cloudHostResolvers.CloudHost.agentGearVersion(parent, {}, ctx),
    ).resolves.toEqual(info);
    expect(loaders.containerAgentGearVersion.load).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439021',
    );
    expect(cloudHostService.getAgentGearVersionInfo).toHaveBeenCalledWith(parent, '2.19.0');

    vi.mocked(loaders.containerAgentGearVersion.load).mockRejectedValueOnce(new Error('boom'));
    await expect(
      cloudHostResolvers.CloudHost.agentGearVersion(parent, {}, ctx),
    ).resolves.toEqual({
      currentVersion: null,
      latestVersion: null,
      upgradeAvailable: false,
      autoUpdateIntervalMinutes: config.agentGearAutoUpdateIntervalMinutes,
    });
  });

  it('T-CHLP-RES6: CloudHost.spec 复用缓存报价入口并在失败时回退本地价目', async () => {
    const parent = {
      specId: 'spec-1',
      specName: '8C 16G 20G',
      specCpu: 8,
      specMemoryGi: 16,
      specEphemeralStorageGi: 20,
    };
    const spy = vi
      .spyOn(cloudHostSpecService, 'quoteHourlyCredits')
      .mockResolvedValueOnce(555);
    await expect(cloudHostResolvers.CloudHost.spec(parent)).resolves.toMatchObject({
      id: 'spec-1',
      hourlyCredits: 555,
    });
    expect(spy).toHaveBeenCalledWith({ cpu: 8, memoryGi: 16, ephemeralStorageGi: 20 });

    spy.mockRejectedValueOnce(new Error('billing down'));
    await expect(cloudHostResolvers.CloudHost.spec(parent)).resolves.toMatchObject({
      hourlyCredits: 820,
    });
    spy.mockRestore();
  });
});
