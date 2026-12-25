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
  slackHandlers: null as any,
  wecomHandlers: null as any,
  normalizeEvents: vi.fn(),
  executeActionPayload: vi.fn(),
  recordActionCallback: vi.fn(),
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
  imInboundService: {
    accept: (...a: unknown[]) => mocks.inboundAccept(...a),
    recordActionCallback: (...a: unknown[]) => mocks.recordActionCallback(...a),
  },
}));
vi.mock('./im-event-normalizer.js', () => ({ normalizeImInboundEvent: (...a: unknown[]) => mocks.normalizeEvents(...a) }));
vi.mock('./im-action-service.js', () => ({
  imActionService: { executeFromActionPayload: (...a: unknown[]) => mocks.executeActionPayload(...a) },
}));
vi.mock('./im-app-connection-service.js', () => ({ decryptConnectionCredentials: () => ({}) }));
vi.mock('./gateways/slack-socket-gateway.js', () => ({
  SlackSocketGateway: class {
    constructor(_connection: unknown, _credentials: unknown, handlers: any) {
      mocks.slackHandlers = handlers;
    }
    async start() {
      mocks.startedConnections.push(String(mocks.startedConnections.length + 1));
      return { stop: vi.fn() };
    }
  },
}));
vi.mock('./gateways/feishu-long-connection-gateway.js', () => ({ FeishuLongConnectionGateway: class {} }));
vi.mock('./gateways/qq-ws-gateway.js', () => ({ QqWsGateway: class {} }));
vi.mock('./gateways/wecom-ws-gateway.js', () => ({
  WecomWsGateway: class {
    constructor(_connection: unknown, _credentials: unknown, handlers: any) {
      mocks.wecomHandlers = handlers;
    }
    async start() {
      mocks.startedConnections.push(`wecom-${mocks.startedConnections.length + 1}`);
      return { stop: vi.fn() };
    }
  },
}));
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
    mocks.normalizeEvents.mockReturnValue([]);
    mocks.inboundAccept.mockResolvedValue({ duplicate: false, eventId: 'e1' });
    mocks.recordActionCallback.mockResolvedValue({ duplicate: false, eventId: 'a1' });
    mocks.slackHandlers = null;
    mocks.wecomHandlers = null;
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

  it('多副本/本副本凭据或 mode revision 变化：reconcile 立即 stop/释放租约并用新凭据重启', async () => {
    const base = {
      _id: 'c1', platform: 'SLACK', mode: 'SOCKET_MODE', enabled: true, deletedAt: null,
      tenantId: 't1', userId: 'u1', publicConfig: {}, credentialsUpdatedAt: new Date('2026-01-01T00:00:00Z'),
      credentialsEncrypted: { iv: 'a', ciphertext: 'old', tag: 't' },
    };
    mocks.connectionFind.mockResolvedValue([base]);
    mocks.bindingFind.mockResolvedValue([]);
    const lease = { acquire: mocks.acquire, renew: mocks.renew, release: mocks.release };
    const supervisor = new ImGatewaySupervisor({ lease: lease as never, reconcileIntervalMs: 60_000 });
    await supervisor.reconcile();
    expect(mocks.startedConnections).toHaveLength(1);

    // 另一副本更新凭据/模式后，本副本下一次 reconcile 感知 revision 变化并停旧启动新
    mocks.connectionFind.mockResolvedValue([{
      ...base,
      credentialsUpdatedAt: new Date('2026-01-02T00:00:00Z'),
      credentialsEncrypted: { iv: 'a', ciphertext: 'new', tag: 't' },
    }]);
    mocks.release.mockClear();
    await supervisor.reconcile();
    expect(mocks.release).toHaveBeenCalledWith('im:gateway:lease:c1', expect.any(String));
    expect(mocks.startedConnections).toHaveLength(2);
    expect(mocks.acquire).toHaveBeenCalledTimes(2);
  });

  it('微信同一 binding 重扫凭据更新：reconcile 停旧 poller 并释放租约后用新 botToken 重启', async () => {
    const wechatConn = {
      _id: 'c1', platform: 'WECHAT', mode: 'ILINK_POLLING', enabled: true, deletedAt: null,
      tenantId: 't1', userId: 'u1', publicConfig: {},
    };
    mocks.connectionFind.mockImplementation((query: any) =>
      query?.platform === 'WECHAT' ? [wechatConn] : [],
    );
    const bindingBase = {
      _id: 'b1', platform: 'WECHAT', status: 'ACTIVE', appConnectionId: 'c1', externalUserId: 'wx-1',
      wechatCredentialEncrypted: { iv: 'a', ciphertext: 'old-bot', tag: 't' },
      wechatCredentialUpdatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    mocks.bindingFind.mockResolvedValue([bindingBase]);
    const lease = { acquire: mocks.acquire, renew: mocks.renew, release: mocks.release };
    const supervisor = new ImGatewaySupervisor({ lease: lease as never, reconcileIntervalMs: 60_000 });
    await supervisor.reconcile();
    expect(mocks.startedPollers).toHaveLength(1);

    mocks.bindingFind.mockResolvedValue([{
      ...bindingBase,
      wechatCredentialEncrypted: { iv: 'a', ciphertext: 'new-bot', tag: 't' },
      wechatCredentialUpdatedAt: new Date('2026-01-02T00:00:00Z'),
    }]);
    mocks.release.mockClear();
    await supervisor.reconcile();
    expect(mocks.release).toHaveBeenCalledWith('im:gateway:lease:wechat:b1', expect.any(String));
    expect(mocks.startedPollers).toHaveLength(2);
    expect(mocks.acquire).toHaveBeenCalledTimes(2);
  });

  it('长连接 onEnvelope 不吞 accept 失败；Slack Socket Mode interactive 同步执行并返回原卡片更新 payload', async () => {
    const connectionFind = [{
      _id: 'c1', platform: 'SLACK', mode: 'SOCKET_MODE', enabled: true, deletedAt: null,
      tenantId: 't1', userId: 'u1', publicConfig: {}, credentialsEncrypted: { iv: 'a', ciphertext: 'c', tag: 't' },
    }];
    mocks.connectionFind.mockResolvedValue(connectionFind);
    mocks.bindingFind.mockResolvedValue([]);
    const lease = { acquire: mocks.acquire, renew: mocks.renew, release: mocks.release };
    const supervisor = new ImGatewaySupervisor({ lease: lease as never, reconcileIntervalMs: 60_000 });
    await supervisor.reconcile();
    const handlers = mocks.slackHandlers;
    expect(handlers).toBeTruthy();

    mocks.normalizeEvents.mockReturnValue([{
      platform: 'SLACK', eventKind: 'MESSAGE', externalEventId: 'Ev-fail', externalUserId: 'U1', text: 'hi',
    }]);
    mocks.inboundAccept.mockRejectedValueOnce(new Error('sidecar unavailable'));
    await expect(handlers.onEnvelope({ envelope_id: 'env-fail', payload: { type: 'event_callback' } }))
      .rejects.toThrow('sidecar unavailable');

    mocks.normalizeEvents.mockReturnValue([{
      platform: 'SLACK', eventKind: 'ACTION_CALLBACK', externalEventId: 'act-1', externalUserId: 'U1',
      actionToken: 'tok-1', actionPayload: { action: 'approve', at: 'tok-1' },
    }]);
    mocks.executeActionPayload.mockResolvedValue({
      result: 'handled', message: '已批准', deepLink: null,
      updatedCard: { blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '已批准' } }] },
    });
    const ack = await handlers.onEnvelope({
      type: 'interactive',
      envelope_id: 'env-action',
      payload: { type: 'block_actions', user: { id: 'U1' }, channel: { id: 'D1' }, actions: [] },
    });
    expect(mocks.executeActionPayload).toHaveBeenCalledTimes(1);
    expect(ack).toMatchObject({
      payload: {
        replace_original: true,
        text: '已批准',
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: '已批准' } }],
      },
    });
  });


  it('企微 WS 鉴权失效断开时健康状态更新为 DISCONNECTED/IM_AUTH_INVALID，runtime 由网关重连而非死占用', async () => {
    mocks.connectionFind.mockResolvedValue([{
      _id: 'c-wc', platform: 'WECOM', mode: 'WECOM_WS', enabled: true, deletedAt: null,
      tenantId: 't1', userId: 'u1', publicConfig: { corpId: 'corp-1', agentId: '1000002' },
      credentialsEncrypted: { iv: 'a', ciphertext: 'c', tag: 't' },
    }]);
    mocks.bindingFind.mockResolvedValue([]);
    const lease = { acquire: mocks.acquire, renew: mocks.renew, release: mocks.release };
    const supervisor = new ImGatewaySupervisor({ lease: lease as never, reconcileIntervalMs: 60_000 });
    await supervisor.reconcile();
    expect(mocks.wecomHandlers).toBeTruthy();
    mocks.healthSet.mockClear();
    mocks.wecomHandlers.onDisconnected('IM_AUTH_INVALID');
    expect(mocks.healthSet).toHaveBeenCalledWith('c-wc', {
      status: 'DISCONNECTED', lastErrorCode: 'IM_AUTH_INVALID',
    });
    await supervisor.stopAll();
    expect(mocks.release).toHaveBeenCalledWith('im:gateway:lease:c-wc', expect.any(String));
  });

});
