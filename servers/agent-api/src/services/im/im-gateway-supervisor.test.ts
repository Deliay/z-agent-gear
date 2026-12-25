import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  connectionFind: vi.fn(),
  bindingFind: vi.fn(),
  acquire: vi.fn(),
  renew: vi.fn(),
  release: vi.fn(),
  stopConnection: vi.fn(),
  startedConnections: [] as string[],
  startedPollers: [] as string[],
  inboundAccept: vi.fn(),
  healthSet: vi.fn(),
  healthSetWechat: vi.fn(),
  healthClear: vi.fn(),
}));

vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: { find: (query: unknown) => ({ lean: () => mocks.connectionFind(query) }) },
}));
vi.mock('../../models/im-user-binding.js', () => ({
  ImUserBinding: { find: (query: unknown) => ({ lean: () => mocks.bindingFind(query) }) },
}));
vi.mock('./im-health-service.js', () => ({
  imHealthService: {
    set: (...a: unknown[]) => mocks.healthSet(...a),
    setWechatBinding: (...a: unknown[]) => mocks.healthSetWechat(...a),
    clearWechatBinding: (...a: unknown[]) => mocks.healthClear(...a),
  },
}));
vi.mock('./im-inbound-service.js', () => ({
  imInboundService: { accept: (...a: unknown[]) => mocks.inboundAccept(...a) },
}));
vi.mock('./im-event-normalizer.js', () => ({ normalizeImInboundEvent: () => [] }));
vi.mock('./im-app-connection-service.js', () => ({ decryptConnectionCredentials: () => ({}) }));
vi.mock('./gateways/slack-socket-gateway.js', () => ({
  SlackSocketGateway: class { async start() { mocks.startedConnections.push(String(1)); return { stop: () => undefined }; } },
}));
vi.mock('./gateways/feishu-long-connection-gateway.js', () => ({ FeishuLongConnectionGateway: class {} }));
vi.mock('./gateways/qq-ws-gateway.js', () => ({ QqWsGateway: class {} }));
vi.mock('./gateways/wecom-ws-gateway.js', () => ({ WecomWsGateway: class {} }));
vi.mock('./gateways/wechat-ilink-poller.js', () => ({
  WechatIlinkPoller: class {
    constructor(public connection: any, public creds: any, public callbacks: any) {}
    start() { mocks.startedPollers.push('poller'); }
    async stop() {}
  },
}));
vi.mock('../../config/index.js', () => ({
  config: { imWechatMaxActivePollers: 2 },
}));

import { ImGatewaySupervisor } from './im-gateway-supervisor.js';

describe('ImGatewaySupervisor 租约单活/微信按 bindingId 独立/fail-closed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.startedConnections.length = 0;
    mocks.startedPollers.length = 0;
    mocks.renew.mockResolvedValue(true);
    mocks.release.mockResolvedValue(true);
    mocks.acquire.mockResolvedValue(true);
  });

  it('连接级租约仅持有者可启动网关；另一副本获取失败不启动', async () => {
    mocks.connectionFind.mockResolvedValue([
      { _id: 'c1', platform: 'SLACK', mode: 'SOCKET_MODE', enabled: true, deletedAt: null, tenantId: 't1', userId: 'u1', publicConfig: {} },
    ]);
    mocks.bindingFind.mockResolvedValue([]);
    const leaseA = { acquire: mocks.acquire, renew: mocks.renew, release: mocks.release };
    const supervisorA = new ImGatewaySupervisor({ lease: leaseA as never, reconcileIntervalMs: 60_000 });
    await supervisorA.reconcile();
    expect(mocks.acquire).toHaveBeenCalledWith('im:gateway:lease:c1', expect.any(String));
    expect(mocks.startedConnections).toHaveLength(1);

    mocks.acquire.mockResolvedValue(false);
    const supervisorB = new ImGatewaySupervisor({ lease: leaseA as never, reconcileIntervalMs: 60_000 });
    await supervisorB.reconcile();
    expect(mocks.startedConnections).toHaveLength(1);

    await supervisorA.stopAll();
    expect(mocks.release).toHaveBeenCalledWith('im:gateway:lease:c1', expect.any(String));
  });

  it('个人微信按 bindingId 独立租约启动轮询；stopWechatBinding 本地 runtime 用 compare-and-del 释放，无 runtime 不做无条件 DEL', async () => {
    mocks.connectionFind.mockResolvedValue([]);
    mocks.bindingFind.mockResolvedValue([
      {
        _id: 'b1', platform: 'WECHAT', status: 'ACTIVE', appConnectionId: 'c1',
        wechatCredentialEncrypted: { iv: 'i', ciphertext: 'c', tag: 't' },
      },
      {
        _id: 'b2', platform: 'WECHAT', status: 'ACTIVE', appConnectionId: 'c1',
        wechatCredentialEncrypted: { iv: 'i', ciphertext: 'c', tag: 't' },
      },
    ]);
    // 第一次 connectionFind（连接级）返回 []，reconcileWechat 再查 WECHAT 连接返回 c1
    mocks.connectionFind.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { _id: 'c1', platform: 'WECHAT', mode: 'ILINK_POLLING', enabled: true, deletedAt: null, tenantId: 't1', userId: 'u1', publicConfig: {} },
    ]);
    // mock decrypt for binding credential: crypto.decrypt will attempt real decrypt with invalid iv; use valid empty payload via vi? simpler supervisor catches {}; poller created
    const lease = { acquire: mocks.acquire, renew: mocks.renew, release: mocks.release };
    const supervisor = new ImGatewaySupervisor({ lease: lease as never, reconcileIntervalMs: 60_000 });
    await supervisor.reconcile();
    expect(mocks.acquire).toHaveBeenCalledWith('im:gateway:lease:wechat:b1', expect.any(String));
    expect(mocks.acquire).toHaveBeenCalledWith('im:gateway:lease:wechat:b2', expect.any(String));
    expect(mocks.startedPollers).toHaveLength(2);

    await supervisor.stopWechatBinding('b1');
    expect(mocks.release).toHaveBeenCalledWith('im:gateway:lease:wechat:b1', expect.any(String));
    expect(mocks.healthClear).toHaveBeenCalledWith('b1');

    // 无本地 runtime 的 binding（另一副本持有）不调用 lease.release/force DEL
    mocks.release.mockClear();
    await supervisor.stopWechatBinding('b-other-copy');
    expect(mocks.release).not.toHaveBeenCalled();
    expect(mocks.healthClear).toHaveBeenCalledWith('b-other-copy');
  });

  it('Redis/租约不可用 fail-closed 不启动连接与轮询', async () => {
    mocks.connectionFind.mockResolvedValue([
      { _id: 'c1', platform: 'SLACK', mode: 'SOCKET_MODE', enabled: true, deletedAt: null, tenantId: 't1', userId: 'u1', publicConfig: {} },
    ]);
    mocks.bindingFind.mockResolvedValue([]);
    mocks.acquire.mockResolvedValue(false);
    const lease = { acquire: mocks.acquire, renew: mocks.renew, release: mocks.release };
    const supervisor = new ImGatewaySupervisor({ lease: lease as never, reconcileIntervalMs: 60_000 });
    await supervisor.reconcile();
    expect(mocks.startedConnections).toHaveLength(0);
  });
});
