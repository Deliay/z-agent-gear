import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  cloudHostFind: vi.fn(),
  sessionFind: vi.fn(),
  pushHarnessModels: vi.fn(),
  systemWorkspaceContext: vi.fn(),
  findAllModels: vi.fn(),
  findAllProviders: vi.fn(),
  invalidateAllAcpOptions: vi.fn(),
  redisState: { current: null as unknown },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: () => mocks.redisState.current,
}));

vi.mock('../models/cloud-host.js', () => ({
  CloudHost: { find: mocks.cloudHostFind },
}));

vi.mock('../models/session.js', () => ({
  Session: { find: mocks.sessionFind },
}));

vi.mock('./cloud-controller-client.js', () => ({
  CloudControllerUnavailableError: class CloudControllerUnavailableError extends Error {},
  CloudControllerRequestError: class CloudControllerRequestError extends Error {},
  cloudControllerClient: { pushHarnessModels: mocks.pushHarnessModels },
}));

vi.mock('./workspace-service.js', () => ({
  workspaceService: { systemWorkspaceContext: mocks.systemWorkspaceContext },
}));

vi.mock('./model.js', () => ({
  modelService: { findAll: mocks.findAllModels },
}));

vi.mock('./provider.js', () => ({
  providerService: { findAll: mocks.findAllProviders },
}));

vi.mock('./acp-options-cache.js', () => ({
  invalidateAllAcpOptions: mocks.invalidateAllAcpOptions,
}));

import { applyGlobalModelRefresh, pushModelProvisionForAllRunning, pushModelProvisionForTenant } from './cloud-host-model-push.js';
import { config } from '../config/index.js';
import { getWorkspaceContext } from './workspace-context.js';
import { FakeRedis } from './fake-redis.js';
import { DistributedLock } from './distributed-lock.js';

function hostsChain(hosts: unknown[]) {
  return {
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(hosts),
    }),
  };
}

function sessionsChain(sessions: Array<{ controllerId?: string; modelAccessMode?: string }>) {
  return {
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(sessions),
    }),
  };
}

function contextFor(id: string, tenantId = 'tenant-1') {
  return {
    id,
    tenantId,
    type: 'normal',
    role: 'admin',
    readOnly: false,
    globalWorkspaceId: 'ws-global',
  };
}

function host(
  id: string,
  workspaceId: string | null,
  containerId: string | null = `container-${id}`,
  controllerId: string | null = null,
) {
  return { _id: id, resourceWorkspaceId: workspaceId, containerId, controllerId };
}

let fakeRedis: FakeRedis;

beforeEach(() => {
  vi.clearAllMocks();
  fakeRedis = new FakeRedis();
  mocks.redisState.current = fakeRedis;
  config.providersSyncEnabled = false;
  mocks.cloudHostFind.mockReturnValue(hostsChain([]));
  mocks.sessionFind.mockReturnValue(sessionsChain([]));
  mocks.findAllModels.mockResolvedValue([]);
  mocks.findAllProviders.mockResolvedValue([]);
  mocks.pushHarnessModels.mockResolvedValue({ delivered: true });
  mocks.invalidateAllAcpOptions.mockResolvedValue(0);
});

describe('pushModelProvisionForTenant（T-CP1）', () => {
  it('only selects RUNNING non-deleted hosts of the tenant（缺失 container/workspace 的存量行由逐台 warn 跳过）', async () => {
    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.cloudHostFind).toHaveBeenCalledWith({
      status: 'RUNNING',
      deletedAt: null,
      tenantId: 'tenant-1',
    });
  });

  it('recomputes the payload per host inside its own workspace context (two workspaces → two payloads)', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1'), host('h2', 'ws-2')]));
    mocks.systemWorkspaceContext.mockImplementation(async (workspaceId: string) =>
      contextFor(workspaceId),
    );
    mocks.findAllModels.mockImplementation(async () => {
      const context = getWorkspaceContext();
      // 绝不能裸跑 findAll：每次都要有 ALS 工作区上下文（D2）
      expect(context).toBeDefined();
      if (context?.id === 'ws-1') {
        return [
          { name: 'model-ws1', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 1000 },
        ];
      }
      return [
        { name: 'model-ws2', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 2000 },
      ];
    });
    mocks.findAllProviders.mockImplementation(async () => {
      expect(getWorkspaceContext()).toBeDefined();
      return [{ id: 'p1', name: 'Provider 1', isEnabled: true, createdAt: '2026-01-01T00:00:00.000Z' }];
    });

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.systemWorkspaceContext).toHaveBeenCalledWith('ws-1');
    expect(mocks.systemWorkspaceContext).toHaveBeenCalledWith('ws-2');
    const payloads = new Map(
      mocks.pushHarnessModels.mock.calls.map(([containerId, provision]) => [containerId, provision]),
    );
    expect(payloads.get('container-h1').providers[1].models).toEqual([
      { id: 'model-ws1', contextLength: 1000 },
    ]);
    expect(payloads.get('container-h2').providers[1].models).toEqual([
      { id: 'model-ws2', contextLength: 2000 },
    ]);
  });

  it('skips hosts with missing containerId or unresolvable workspace context', async () => {
    mocks.cloudHostFind.mockReturnValue(
      hostsChain([
        host('h1', 'ws-1'),
        host('h2', null),
        host('h3', 'ws-3'),
      ]),
    );
    mocks.systemWorkspaceContext.mockImplementation(async (workspaceId: string) =>
      workspaceId === 'ws-3' ? undefined : contextFor(workspaceId),
    );

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1);
    expect(mocks.pushHarnessModels).toHaveBeenCalledWith(
      'container-h1',
      expect.any(Object),
      false,
    );
    // 上下文解析失败的 h3 与缺 workspace 的 h2 都不触发 find*
    expect(mocks.findAllModels).toHaveBeenCalledTimes(1);
  });

  it('skips a host whose containerId is empty', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', '')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.pushHarnessModels).not.toHaveBeenCalled();
  });

  it('returns immediately for an empty tenantId', async () => {
    await pushModelProvisionForTenant('');
    expect(mocks.cloudHostFind).not.toHaveBeenCalled();
  });

  it('P1-B: minimal 由服务端按平台开关 + 主机全部活跃会话 protocol 决定', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1', 'c1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));

    // 平台关闭（一键止损）→ 即使主机会话全 protocol 也必须全量
    mocks.sessionFind.mockReturnValue(sessionsChain([{ controllerId: 'c1', modelAccessMode: 'protocol' }]));
    await pushModelProvisionForTenant('tenant-1');
    expect(mocks.pushHarnessModels).toHaveBeenLastCalledWith(
      'container-h1',
      expect.any(Object),
      false,
    );

    // 平台开启 + 主机全部活跃会话 protocol → 精简
    config.providersSyncEnabled = true;
    mocks.pushHarnessModels.mockClear();
    await pushModelProvisionForTenant('tenant-1');
    expect(mocks.pushHarnessModels).toHaveBeenLastCalledWith(
      'container-h1',
      expect.any(Object),
      true,
    );

    // 任一会话 file-sync/fallback → 全量（D10：服务端重推全量）
    mocks.pushHarnessModels.mockClear();
    mocks.sessionFind.mockReturnValue(
      sessionsChain([{ controllerId: 'c1', modelAccessMode: 'protocol' }, { controllerId: 'c1', modelAccessMode: 'file-sync' }]),
    );
    await pushModelProvisionForTenant('tenant-1');
    expect(mocks.pushHarnessModels).toHaveBeenLastCalledWith(
      'container-h1',
      expect.any(Object),
      false,
    );

    // 无活跃会话 → 全量（安全优先）
    mocks.pushHarnessModels.mockClear();
    mocks.sessionFind.mockReturnValue(sessionsChain([]));
    await pushModelProvisionForTenant('tenant-1');
    expect(mocks.pushHarnessModels).toHaveBeenLastCalledWith(
      'container-h1',
      expect.any(Object),
      false,
    );
  });
});

describe('pushModelProvisionForAllRunning（T-CP2）', () => {
  it('caps concurrency at 5', async () => {
    const hosts = Array.from({ length: 12 }, (_, index) => host(`h${index}`, `ws${index}`));
    mocks.cloudHostFind.mockReturnValue(hostsChain(hosts));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));

    let inFlight = 0;
    let maxInFlight = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.pushHarnessModels.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (inFlight === 5) release();
      await gate;
      inFlight -= 1;
      return { delivered: true };
    });

    await pushModelProvisionForAllRunning();

    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(12);
    expect(maxInFlight).toBe(5);
  });

  it('keeps pushing other hosts when one host throws (never rejects)', async () => {
    mocks.cloudHostFind.mockReturnValue(
      hostsChain([host('h1', 'ws-1'), host('h2', 'ws-2'), host('h3', 'ws-3')]),
    );
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.pushHarnessModels.mockImplementation(async (containerId: string) => {
      if (containerId === 'container-h2') throw new Error('control plane down');
      return { delivered: true };
    });

    await expect(pushModelProvisionForAllRunning()).resolves.toBeUndefined();
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(3);
  });

  it('treats delivered:false as a warn-only outcome', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.pushHarnessModels.mockResolvedValue({ delivered: false, reason: 'worker_unsupported' });

    await expect(pushModelProvisionForAllRunning()).resolves.toBeUndefined();
  });
});

describe('applyGlobalModelRefresh（T-CP3）', () => {
  it('pushes to every RUNNING host and invalidates all ACP option caches once', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1'), host('h2', 'ws-2')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));

    await applyGlobalModelRefresh();

    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
    expect(mocks.invalidateAllAcpOptions).toHaveBeenCalledTimes(1);
  });

  it('merges concurrent triggers into a single round (single-flight)', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.pushHarnessModels.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ delivered: true }), 5)),
    );

    const first = applyGlobalModelRefresh();
    const second = applyGlobalModelRefresh();
    const third = applyGlobalModelRefresh();

    await Promise.all([second, third]);
    await first;

    expect(mocks.invalidateAllAcpOptions).toHaveBeenCalledTimes(1);
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1);
  });

  it('runs one extra round when a new trigger arrives during a round', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    let resolveFirst: (() => void) | undefined;
    mocks.pushHarnessModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = () => resolve({ delivered: true });
        }),
    );
    mocks.pushHarnessModels.mockResolvedValue({ delivered: true });

    const first = applyGlobalModelRefresh();
    await vi.waitFor(() => expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1));
    // 进行中新增触发 → 结束后补跑一轮
    const mid = applyGlobalModelRefresh();
    await mid;
    resolveFirst?.();
    await first;

    expect(mocks.invalidateAllAcpOptions).toHaveBeenCalledTimes(2);
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
  });
});

describe('cloud-host-model-push 单轮复用与批量会话判定（T-CHLP-PUSH1~8）', () => {
  function sessionRows(rows: Array<{ controllerId: string; modelAccessMode?: string }>) {
    return rows;
  }

  it('T-CHLP-PUSH1: 同工作区多台主机只计算一次 ModelProvision，但每台各自收到推送', async () => {
    mocks.cloudHostFind.mockReturnValue(
      hostsChain([host('h1', 'ws-1', 'container-h1'), host('h2', 'ws-1', 'container-h2')]),
    );
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.findAllModels.mockResolvedValue([
      { name: 'model-shared', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 1000 },
    ]);
    mocks.findAllProviders.mockResolvedValue([
      { id: 'p1', name: 'Provider 1', isEnabled: true, createdAt: '2026-01-01T00:00:00.000Z' },
    ]);

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.systemWorkspaceContext).toHaveBeenCalledTimes(1);
    expect(mocks.systemWorkspaceContext).toHaveBeenCalledWith('ws-1');
    expect(mocks.findAllModels).toHaveBeenCalledTimes(1);
    expect(mocks.findAllProviders).toHaveBeenCalledTimes(1);
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
    const payloads = mocks.pushHarnessModels.mock.calls.map((call) => call[1]);
    expect(payloads[0]).toEqual(payloads[1]);
    expect(payloads[0].providers[1].models).toEqual([{ id: 'model-shared', contextLength: 1000 }]);
  });

  it('T-CHLP-PUSH2: 不同工作区分别计算各自清单，不互相串用', async () => {
    mocks.cloudHostFind.mockReturnValue(
      hostsChain([host('h1', 'ws-1', 'container-h1'), host('h2', 'ws-2', 'container-h2')]),
    );
    mocks.systemWorkspaceContext.mockImplementation(async (workspaceId: string) =>
      contextFor(workspaceId),
    );
    mocks.findAllModels.mockImplementation(async () => {
      const context = getWorkspaceContext();
      return [
        { name: `model-${context?.id}`, isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 1000 },
      ];
    });
    mocks.findAllProviders.mockResolvedValue([
      { id: 'p1', name: 'Provider 1', isEnabled: true, createdAt: '2026-01-01T00:00:00.000Z' },
    ]);

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.systemWorkspaceContext).toHaveBeenCalledTimes(2);
    expect(mocks.findAllModels).toHaveBeenCalledTimes(2);
    const payloads = new Map(mocks.pushHarnessModels.mock.calls.map(([id, provision]) => [id, provision]));
    expect(payloads.get('container-h1').providers[1].models.map((m: { id: string }) => m.id)).toEqual(['model-ws-1']);
    expect(payloads.get('container-h2').providers[1].models.map((m: { id: string }) => m.id)).toEqual(['model-ws-2']);
  });

  it('T-CHLP-PUSH3: 共享工作区 Promise 拒绝被每台主机各自捕获，不影响其他工作区', async () => {
    mocks.cloudHostFind.mockReturnValue(
      hostsChain([
        host('h1', 'ws-1', 'container-h1'),
        host('h2', 'ws-1', 'container-h2'),
        host('h3', 'ws-2', 'container-h3'),
      ]),
    );
    mocks.systemWorkspaceContext.mockImplementation(async (workspaceId: string) =>
      contextFor(workspaceId),
    );
    mocks.findAllModels.mockImplementation(async () => {
      const context = getWorkspaceContext();
      if (context?.id === 'ws-1') throw new Error('ws-1 failed');
      return [{ name: 'model-ws2', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 1000 }];
    });
    mocks.findAllProviders.mockResolvedValue([
      { id: 'p1', name: 'Provider 1', isEnabled: true, createdAt: '2026-01-01T00:00:00.000Z' },
    ]);

    await expect(pushModelProvisionForTenant('tenant-1')).resolves.toBeUndefined();
    expect(mocks.systemWorkspaceContext).toHaveBeenCalledTimes(2);
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1);
    expect(mocks.pushHarnessModels).toHaveBeenCalledWith('container-h3', expect.any(Object), false);
  });

  it('T-CHLP-PUSH4: providersSyncEnabled 打开时活跃会话单次 $in 批量查询并分组判定精简模式', async () => {
    config.providersSyncEnabled = true;
    mocks.cloudHostFind.mockReturnValue(
      hostsChain([
        host('h1', 'ws-1', 'container-h1', 'ctrl-1'),
        host('h2', 'ws-1', 'container-h2', 'ctrl-2'),
        host('h3', 'ws-2', 'container-h3', 'ctrl-3'),
      ]),
    );
    mocks.systemWorkspaceContext.mockImplementation(async (workspaceId: string) => contextFor(workspaceId));
    const chain = sessionsChain(
      sessionRows([
        { controllerId: 'ctrl-1', modelAccessMode: 'protocol' },
        { controllerId: 'ctrl-1', modelAccessMode: 'protocol' },
        { controllerId: 'ctrl-2', modelAccessMode: 'protocol' },
        { controllerId: 'ctrl-2', modelAccessMode: 'file-sync' },
      ]),
    );
    mocks.sessionFind.mockReturnValue(chain);

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.sessionFind).toHaveBeenCalledTimes(1);
    expect(mocks.sessionFind).toHaveBeenCalledWith({
      controllerId: { $in: ['ctrl-1', 'ctrl-2', 'ctrl-3'] },
      status: { $ne: 'ended' },
      externalSessionId: { $nin: [null, ''] },
    });
    expect(chain.select).toHaveBeenCalledWith('controllerId modelAccessMode');
    const calls = new Map(mocks.pushHarnessModels.mock.calls.map(([id, , minimal]) => [id, minimal]));
    expect(calls.get('container-h1')).toBe(true);
    expect(calls.get('container-h2')).toBe(false);
    expect(calls.get('container-h3')).toBe(false);
  });

  it('T-CHLP-PUSH5: 平台开关关闭时零会话查询且全部全量模式', async () => {
    config.providersSyncEnabled = false;
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1', 'ctrl-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.sessionFind).not.toHaveBeenCalled();
    expect(mocks.pushHarnessModels).toHaveBeenCalledWith('container-h1', expect.any(Object), false);
  });

  it('T-CHLP-PUSH6: 批量活跃会话查询失败时降级全量模式并继续推送', async () => {
    config.providersSyncEnabled = true;
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1', 'ctrl-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.sessionFind.mockImplementation(() => {
      throw new Error('session query failed');
    });

    await expect(pushModelProvisionForTenant('tenant-1')).resolves.toBeUndefined();
    expect(mocks.pushHarnessModels).toHaveBeenCalledWith('container-h1', expect.any(Object), false);
  });

  it('T-CHLP-PUSH7: 连续两轮变更各自重新计算最新清单，不复用上一轮结果', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.findAllModels
      .mockResolvedValueOnce([
        { name: 'round-1-model', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 1000 },
      ])
      .mockResolvedValueOnce([
        { name: 'round-2-model', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 2000 },
      ]);
    mocks.findAllProviders.mockResolvedValue([
      { id: 'p1', name: 'Provider 1', isEnabled: true, createdAt: '2026-01-01T00:00:00.000Z' },
    ]);

    await pushModelProvisionForTenant('tenant-1');
    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.systemWorkspaceContext).toHaveBeenCalledTimes(2);
    expect(mocks.findAllModels).toHaveBeenCalledTimes(2);
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
    expect(mocks.pushHarnessModels.mock.calls[0][1].providers[1].models.map((m: { id: string }) => m.id)).toEqual([
      'round-1-model',
    ]);
    expect(mocks.pushHarnessModels.mock.calls[1][1].providers[1].models.map((m: { id: string }) => m.id)).toEqual([
      'round-2-model',
    ]);
  });

  it('T-CHLP-PUSH8: 缺失 workspaceId/containerId 的存量主机跳过，不影响有效主机', async () => {
    mocks.cloudHostFind.mockReturnValue(
      hostsChain([
        host('h-no-ws', null, 'container-1'),
        host('h-no-container', 'ws-1', null),
        host('h-ok', 'ws-1', 'container-ok'),
      ]),
    );
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));

    await pushModelProvisionForTenant('tenant-1');

    expect(mocks.systemWorkspaceContext).toHaveBeenCalledTimes(1);
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1);
    expect(mocks.pushHarnessModels).toHaveBeenCalledWith('container-ok', expect.any(Object), false);
  });
});

describe('cloud-host-model-push 跨副本 single-flight（T-CCRL-PUSH-SF）', () => {
  it('other replica holding tenant lock: trigger returns without pushing and writes pending with PX <= 300s', async () => {
    fakeRedis.seed('agent-api:lock:model-refresh:tenant:tenant-1', 'other-replica-token', 30_000);
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1')]));

    await expect(pushModelProvisionForTenant('tenant-1')).resolves.toBeUndefined();

    expect(mocks.cloudHostFind).not.toHaveBeenCalled();
    expect(mocks.pushHarnessModels).not.toHaveBeenCalled();
    expect(fakeRedis.get('agent-api:model-refresh:pending:tenant:tenant-1')).toBe('1');
    const ttl = fakeRedis.pttl('agent-api:model-refresh:pending:tenant:tenant-1');
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300_000);
    // 释放锁/pending 清理
    fakeRedis.del('agent-api:lock:model-refresh:tenant:tenant-1');
    fakeRedis.del('agent-api:model-refresh:pending:tenant:tenant-1');
  });

  it('holds tenant lock during round, loops on pending, cleans lock and pending, and recomputes latest config', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    let releaseFirst!: () => void;
    mocks.pushHarnessModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirst = () => resolve({ delivered: true });
        }),
    );
    mocks.pushHarnessModels.mockResolvedValue({ delivered: true });

    const first = pushModelProvisionForTenant('tenant-1');
    await vi.waitFor(() => expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1));
    // 轮次进行中：锁键存在并带 TTL
    expect(fakeRedis.get('agent-api:lock:model-refresh:tenant:tenant-1')).toBeTruthy();
    expect(fakeRedis.pttl('agent-api:lock:model-refresh:tenant:tenant-1')).toBeGreaterThan(0);

    // 轮次中触发 → 只标记 pending，不阻塞调用方
    const mid = pushModelProvisionForTenant('tenant-1');
    await mid;

    releaseFirst();
    await first;
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
    expect(mocks.cloudHostFind).toHaveBeenCalledTimes(2);
    // 结束后锁与 pending 清理
    expect(fakeRedis.get('agent-api:lock:model-refresh:tenant:tenant-1')).toBeNull();
    expect(fakeRedis.get('agent-api:model-refresh:pending:tenant:tenant-1')).toBeNull();
  });

  it('global refresh uses global keys and concurrent triggers in same tick merge into one round', async () => {
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.pushHarnessModels.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ delivered: true }), 5)),
    );

    const first = applyGlobalModelRefresh();
    const second = applyGlobalModelRefresh();
    const third = applyGlobalModelRefresh();
    await Promise.all([second, third, first]);

    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1);
    expect(mocks.invalidateAllAcpOptions).toHaveBeenCalledTimes(1);
    expect(fakeRedis.get('agent-api:lock:model-refresh:global')).toBeNull();
    expect(fakeRedis.get('agent-api:model-refresh:pending:global')).toBeNull();
  });

  it('falls back to in-process single-flight when Redis is unavailable and logs fallback', async () => {
    fakeRedis.unavailable = true;
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    let release!: () => void;
    mocks.pushHarnessModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ delivered: true });
        }),
    );
    mocks.pushHarnessModels.mockResolvedValue({ delivered: true });

    const first = pushModelProvisionForTenant('tenant-1');
    await vi.waitFor(() => expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1));
    const mid = pushModelProvisionForTenant('tenant-1');
    await mid;
    release();
    await first;
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
  });

  it('tenant dimensions use independent locks and empty tenantId does not touch lock', async () => {
    fakeRedis.seed('agent-api:lock:model-refresh:tenant:t1', 'other', 30_000);
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h2', 'ws-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    await pushModelProvisionForTenant('t2');
    expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1);
    expect(fakeRedis.get('agent-api:model-refresh:pending:tenant:t1')).toBeNull();
    expect(fakeRedis.get('agent-api:model-refresh:pending:tenant:t2')).toBeNull();

    mocks.cloudHostFind.mockClear();
    await pushModelProvisionForTenant('');
    expect(mocks.cloudHostFind).not.toHaveBeenCalled();
  });
});


describe('cloud-host-model-push 返工修复（释放窗口丢唤醒 / acquire 丢唤醒 / 锁丢失接管）', () => {
  it('tenant: trigger during releaseOrContinue await is not dropped and runs one more round with latest config', async () => {
    const lockKey = 'agent-api:lock:model-refresh:tenant:tenant-1';
    const pendingKey = 'agent-api:model-refresh:pending:tenant:tenant-1';
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.findAllModels
      .mockResolvedValueOnce([
        { name: 'round-1-model', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 1000 },
      ])
      .mockResolvedValueOnce([
        { name: 'round-2-model', isEnabled: true, scope: 'user', providerId: 'p1', contextLength: 2000 },
      ]);
    mocks.findAllProviders.mockResolvedValue([
      { id: 'p1', name: 'Provider 1', isEnabled: true, createdAt: '2026-01-01T00:00:00.000Z' },
    ]);
    mocks.pushHarnessModels.mockResolvedValue({ delivered: true });

    const original = DistributedLock.prototype.releaseOrContinue;
    let releaseStarted!: () => void;
    let allowRelease!: () => void;
    const started = new Promise<void>((resolve) => {
      releaseStarted = resolve;
    });
    const allow = new Promise<void>((resolve) => {
      allowRelease = resolve;
    });
    let firstReleaseCall = true;
    const spy = vi
      .spyOn(DistributedLock.prototype, 'releaseOrContinue')
      .mockImplementation(async function (this: DistributedLock, handle, pendingKeyInput) {
        if (firstReleaseCall) {
          firstReleaseCall = false;
          releaseStarted();
          await allow;
        }
        return original.call(this, handle, pendingKeyInput);
      });

    try {
      const first = pushModelProvisionForTenant('tenant-1');
      await started;
      // 轮次已完成，正在 await releaseOrContinue；此时同进程新触发不能被静默丢弃
      await pushModelProvisionForTenant('tenant-1');
      allowRelease();
      await first;

      expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
      const secondProvision = mocks.pushHarnessModels.mock.calls[1]![1];
      expect(secondProvision.providers[1].models.map((m: { id: string }) => m.id)).toEqual([
        'round-2-model',
      ]);
      expect(fakeRedis.get(lockKey)).toBeNull();
      expect(fakeRedis.get(pendingKey)).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('global: trigger during releaseOrContinue await runs another round and cleans lock/pending', async () => {
    const lockKey = 'agent-api:lock:model-refresh:global';
    const pendingKey = 'agent-api:model-refresh:pending:global';
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.pushHarnessModels.mockResolvedValue({ delivered: true });
    mocks.invalidateAllAcpOptions.mockResolvedValue(0);

    const original = DistributedLock.prototype.releaseOrContinue;
    let releaseStarted!: () => void;
    let allowRelease!: () => void;
    const started = new Promise<void>((resolve) => {
      releaseStarted = resolve;
    });
    const allow = new Promise<void>((resolve) => {
      allowRelease = resolve;
    });
    let firstReleaseCall = true;
    const spy = vi
      .spyOn(DistributedLock.prototype, 'releaseOrContinue')
      .mockImplementation(async function (this: DistributedLock, handle, pendingKeyInput) {
        if (firstReleaseCall) {
          firstReleaseCall = false;
          releaseStarted();
          await allow;
        }
        return original.call(this, handle, pendingKeyInput);
      });

    try {
      const first = applyGlobalModelRefresh();
      await started;
      await applyGlobalModelRefresh();
      allowRelease();
      await first;

      expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
      expect(mocks.invalidateAllAcpOptions).toHaveBeenCalledTimes(2);
      expect(fakeRedis.get(lockKey)).toBeNull();
      expect(fakeRedis.get(pendingKey)).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('acquire await: local trigger recorded while MARKED_PENDING is retried and eventually pushes latest config', async () => {
    const lockKey = 'agent-api:lock:model-refresh:tenant:tenant-1';
    const pendingKey = 'agent-api:model-refresh:pending:tenant:tenant-1';
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    mocks.pushHarnessModels.mockResolvedValue({ delivered: true });

    const originalTry = DistributedLock.prototype.tryAcquireOrMarkPending;
    let calls = 0;
    let releaseAcquire!: (result: { status: 'MARKED_PENDING' }) => void;
    const deferred = new Promise<{ status: 'MARKED_PENDING' }>((resolve) => {
      releaseAcquire = resolve;
    });
    const spy = vi
      .spyOn(DistributedLock.prototype, 'tryAcquireOrMarkPending')
      .mockImplementation(async function (
        this: DistributedLock,
        lockKeyInput,
        pendingKeyInput,
        options,
      ) {
        const index = calls;
        calls += 1;
        if (index === 0) return deferred;
        return originalTry.call(this, lockKeyInput, pendingKeyInput, options);
      });

    try {
      const first = pushModelProvisionForTenant('tenant-1');
      await vi.waitFor(() => expect(calls).toBe(1));
      // 获取 await 期间到达的新触发必须被记录（phase 不得为 merging）
      await pushModelProvisionForTenant('tenant-1');
      expect(mocks.pushHarnessModels).not.toHaveBeenCalled();
      releaseAcquire({ status: 'MARKED_PENDING' });
      await first;

      // 外层 finally 转为重试：重新竞争锁并执行一轮（读取最新配置）
      await vi.waitFor(() => expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () => {
        expect(calls).toBeGreaterThanOrEqual(2);
        expect(fakeRedis.get(lockKey)).toBeNull();
        expect(fakeRedis.get(pendingKey)).toBeNull();
      });
      expect(mocks.cloudHostFind).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('lock lost during round with local pending adopts new handle, runs extra round and leaves no lock/timer leak', async () => {
    const lockKey = 'agent-api:lock:model-refresh:tenant:tenant-1';
    const pendingKey = 'agent-api:model-refresh:pending:tenant:tenant-1';
    mocks.cloudHostFind.mockReturnValue(hostsChain([host('h1', 'ws-1', 'container-h1')]));
    mocks.systemWorkspaceContext.mockResolvedValue(contextFor('ws-1'));
    let oldToken = '';
    let releaseFirst!: () => void;
    mocks.pushHarnessModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          // 模拟轮次中租约丢失（TTL 过期/被删除）
          oldToken = fakeRedis.get(lockKey) ?? '';
          fakeRedis.del(lockKey);
          releaseFirst = () => resolve({ delivered: true });
        }),
    );
    mocks.pushHarnessModels.mockResolvedValue({ delivered: true });
    const releaseSpy = vi.spyOn(DistributedLock.prototype, 'releaseOrContinue');

    try {
      const first = pushModelProvisionForTenant('tenant-1');
      await vi.waitFor(() => expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(1));
      expect(oldToken).toBeTruthy();
      // 轮次中本地触发 pending=true；锁已丢失时 Lua 会 ACQUIRED 新 handle
      await pushModelProvisionForTenant('tenant-1');
      releaseFirst();
      await first;

      expect(mocks.pushHarnessModels).toHaveBeenCalledTimes(2);
      // 接管新 handle：第二次轮次结束后用新 handle 释放（非旧 token）
      expect(releaseSpy).toHaveBeenCalledTimes(1);
      const releasedHandle = releaseSpy.mock.calls[0]![0];
      expect(releasedHandle.token).not.toBe(oldToken);
      expect(fakeRedis.get(lockKey)).toBeNull();
      expect(fakeRedis.get(pendingKey)).toBeNull();
      // 等待超过事件循环/续租窗口，确认旧/新 handle 续租定时器均已停止、不重建锁
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(fakeRedis.get(lockKey)).toBeNull();
      expect(fakeRedis.get(pendingKey)).toBeNull();
    } finally {
      releaseSpy.mockRestore();
    }
  });
});
