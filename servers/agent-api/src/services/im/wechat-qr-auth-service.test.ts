import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  connection: null as Record<string, unknown> | null,
}));

vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: {
    findOne: () => ({
      lean: async () => mocks.connection,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(mocks.connection).then(resolve),
    }),
  },
}));

vi.mock('./im-user-binding-service.js', () => ({
  imUserBindingService: { upsertActiveBinding: vi.fn() },
}));

import { WechatQrAuthService, wechatQrKey, type StoredQrSession } from './wechat-qr-auth-service.js';

const CONNECTION_ID = '507f1f77bcf86cd799439011';
const USER = '507f1f77bcf86cd799439012';
const TENANT = '507f1f77bcf86cd799439013';
const NOW = Date.parse('2027-01-02T00:00:00.000Z');

function createFakeRedis() {
  const map = new Map<string, string>();
  const ttlMs = new Map<string, number | null>();
  const sets: Array<{ key: string; value: string; ttlMs: number | null; nx: boolean }> = [];
  return {
    map,
    ttlMs,
    sets,
    async set(key: string, value: string, ...args: unknown[]) {
      let ttl: number | null = null;
      let nx = false;
      for (let i = 0; i < args.length; i += 1) {
        const arg = String(args[i]).toUpperCase();
        if (arg === 'EX') {
          ttl = Number(args[i + 1]) * 1_000;
          i += 1;
        } else if (arg === 'PX') {
          ttl = Number(args[i + 1]);
          i += 1;
        } else if (arg === 'NX') {
          nx = true;
        }
      }
      if (nx && map.has(key)) return null;
      map.set(key, value);
      ttlMs.set(key, ttl);
      sets.push({ key, value, ttlMs: ttl, nx });
      return 'OK';
    },
    async get(key: string) {
      return map.get(key) ?? null;
    },
    async del(key: string) {
      map.delete(key);
      ttlMs.delete(key);
      return 1;
    },
    async eval(script: string, _numKeys: number, ...args: unknown[]) {
      const key = String(args[0]);
      if (script.includes('pexpire')) {
        if (map.get(key) === args[1]) {
          ttlMs.set(key, Number(args[2]));
          return 1;
        }
        return 0;
      }
      if (script.includes('cjson.decode')) {
        const current = map.get(key);
        if (!current) return 0;
        try {
          const parsed = JSON.parse(current) as { status?: string };
          if (parsed.status === 'CONFIRMED' || parsed.status === 'EXPIRED' || parsed.status === 'FAILED') {
            return 0;
          }
        } catch {
          return 0;
        }
        map.set(key, String(args[1]));
        ttlMs.set(key, Number(args[2]) * 1_000);
        return 1;
      }
      if (map.get(key) === args[1]) {
        map.delete(key);
        ttlMs.delete(key);
        return 1;
      }
      return 0;
    },
  };
}

function createFakePoller() {
  return {
    ensureStarted: vi.fn(async (..._args: unknown[]) => undefined),
    stopPoller: vi.fn(async (..._args: unknown[]) => undefined),
    stopAllPollers: vi.fn(async (..._args: unknown[]) => undefined),
    stopPollersForConnection: vi.fn(async (..._args: unknown[]) => undefined),
    resetForTests: vi.fn(async (..._args: unknown[]) => undefined),
  };
}

function baseConnection(): Record<string, unknown> {
  return {
    _id: CONNECTION_ID,
    platform: 'WECHAT',
    mode: 'ILINK_POLLING',
    enabled: true,
    tenantId: TENANT,
    deletedAt: null,
    toObject() {
      return this;
    },
  };
}

function storedSession(overrides: Partial<StoredQrSession> = {}): StoredQrSession {
  return {
    userId: USER,
    tenantId: TENANT,
    appConnectionId: CONNECTION_ID,
    status: 'PENDING',
    qrContent: 'https://liteapp.weixin.qq.com/q/test',
    qrImageDataUrl: 'data:image/png;base64,AA',
    pollToken: 'poll-token-secret',
    expiresAt: new Date(NOW + 300_000).toISOString(),
    errorCode: null,
    ...overrides,
  };
}

function setup() {
  const redis = createFakeRedis();
  const poller = createFakePoller();
  const startQrAuth = vi.fn();
  const pollQrAuth = vi.fn();
  const renderer = vi.fn(async (content: string | null | undefined) =>
    content ? `data:image/png;base64,${Buffer.from(String(content)).toString('base64')}` : null,
  );
  const service = new WechatQrAuthService({
    redisFactory: () => redis as never,
    now: () => NOW,
    renderer,
    poller: poller as never,
    platformClient: () => ({ startQrAuth, pollQrAuth }) as never,
  });
  return { redis, poller, startQrAuth, pollQrAuth, renderer, service };
}

describe('WechatQrAuthService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connection = baseConnection();
  });

  it('start 校验接入存在/平台/启用', async () => {
    const { service } = setup();
    mocks.connection = null;
    await expect(service.start(USER, TENANT, CONNECTION_ID)).rejects.toThrow('Im connection not found');
    mocks.connection = { ...baseConnection(), platform: 'SLACK' };
    await expect(service.start(USER, TENANT, CONNECTION_ID)).rejects.toThrow('IM_NOT_SUPPORTED');
    mocks.connection = { ...baseConnection(), enabled: false };
    await expect(service.start(USER, TENANT, CONNECTION_ID)).rejects.toThrow('Im connection not enabled');
  });

  it('start 成功：分离 pollToken/qrContent、服务端渲染图片、写会话并异步启动 poller', async () => {
    const { redis, poller, startQrAuth, renderer, service } = setup();
    startQrAuth.mockResolvedValue({
      ok: true,
      qrContent: 'https://liteapp.weixin.qq.com/q/demo',
      pollToken: 'poll-token-secret',
    });
    const started = await service.start(USER, TENANT, CONNECTION_ID);
    expect(renderer).toHaveBeenCalledWith('https://liteapp.weixin.qq.com/q/demo');
    expect(started.status).toBe('PENDING');
    expect(started.qrId).toBeTruthy();
    expect(started.qrContent).toBe('https://liteapp.weixin.qq.com/q/demo');
    expect(started.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(started.expiresAt).toBe(new Date(NOW + 300_000).toISOString());
    expect(started.errorCode).toBeNull();
    expect(JSON.stringify(started)).not.toContain('poll-token-secret');
    expect('pollToken' in started).toBe(false);

    const raw = JSON.parse(redis.map.get(wechatQrKey(started.qrId))!);
    expect(raw).toMatchObject({
      userId: USER,
      tenantId: TENANT,
      appConnectionId: CONNECTION_ID,
      status: 'PENDING',
      qrContent: 'https://liteapp.weixin.qq.com/q/demo',
      qrImageDataUrl: started.qrImageDataUrl,
      pollToken: 'poll-token-secret',
      expiresAt: started.expiresAt,
      errorCode: null,
    });
    expect(redis.ttlMs.get(wechatQrKey(started.qrId))).toBe(300_000);
    expect(poller.ensureStarted).toHaveBeenCalledTimes(1);
    expect(poller.ensureStarted.mock.calls[0][0]).toBe(started.qrId);
  });

  it('start 渲染失败/上游缺字段：抛 IM_QR_AUTH_NOT_FOUND，不创建会话、不启动 poller', async () => {
    const { redis, poller, startQrAuth, renderer, service } = setup();
    startQrAuth.mockResolvedValue({
      ok: true,
      qrContent: 'https://liteapp.weixin.qq.com/q/demo',
      pollToken: 'poll-token-secret',
    });
    renderer.mockResolvedValueOnce(null);
    await expect(service.start(USER, TENANT, CONNECTION_ID)).rejects.toThrow('IM_QR_AUTH_NOT_FOUND');
    expect(redis.map.size).toBe(0);
    expect(poller.ensureStarted).not.toHaveBeenCalled();

    renderer.mockRejectedValueOnce(new Error('boom'));
    await expect(service.start(USER, TENANT, CONNECTION_ID)).rejects.toThrow('IM_QR_AUTH_NOT_FOUND');
    expect(redis.map.size).toBe(0);

    for (const result of [
      undefined,
      { ok: false },
      { ok: true, qrContent: 'x', pollToken: '' },
      { ok: true, qrContent: '', pollToken: 'x' },
    ]) {
      startQrAuth.mockResolvedValueOnce(result);
      await expect(service.start(USER, TENANT, CONNECTION_ID)).rejects.toThrow('IM_QR_AUTH_NOT_FOUND');
    }
    expect(redis.map.size).toBe(0);
    expect(poller.ensureStarted).not.toHaveBeenCalled();
  });

  it('getSession 投影：仅 PENDING 返回展示字段，pollToken 永不投影', async () => {
    const { redis, poller, service } = setup();
    const qrId = 'qr-1';
    redis.map.set(wechatQrKey(qrId), JSON.stringify(storedSession({ status: 'PENDING' })));
    const pending = await service.getSession(USER, TENANT, qrId);
    expect(pending).toMatchObject({
      status: 'PENDING',
      qrContent: 'https://liteapp.weixin.qq.com/q/test',
      qrImageDataUrl: 'data:image/png;base64,AA',
      errorCode: null,
    });
    expect(JSON.stringify(pending)).not.toContain('poll-token-secret');
    expect(poller.ensureStarted).toHaveBeenCalled();

    redis.map.set(wechatQrKey(qrId), JSON.stringify(storedSession({ status: 'SCANNED' })));
    const scanned = await service.getSession(USER, TENANT, qrId);
    expect(scanned).toMatchObject({ status: 'SCANNED', qrContent: null, qrImageDataUrl: null });

    redis.map.set(
      wechatQrKey(qrId),
      JSON.stringify(storedSession({ status: 'FAILED', errorCode: 'IM_BINDING_CONFLICT' })),
    );
    const failed = await service.getSession(USER, TENANT, qrId);
    expect(failed).toMatchObject({
      status: 'FAILED',
      qrContent: null,
      qrImageDataUrl: null,
      errorCode: 'IM_BINDING_CONFLICT',
    });
  });

  it('所有权/跨租户/不存在统一 IM_QR_AUTH_NOT_FOUND', async () => {
    const { redis, poller, service } = setup();
    const qrId = 'qr-own';
    redis.map.set(wechatQrKey(qrId), JSON.stringify(storedSession()));
    await expect(service.getSession('other-user', TENANT, qrId)).rejects.toThrow('IM_QR_AUTH_NOT_FOUND');
    await expect(service.getSession(USER, 'other-tenant', qrId)).rejects.toThrow('IM_QR_AUTH_NOT_FOUND');
    await expect(service.getSession(USER, TENANT, 'missing')).rejects.toThrow('IM_QR_AUTH_NOT_FOUND');
    expect(poller.ensureStarted).not.toHaveBeenCalled();
  });

  it('非终态懒启动 poller 且读路径不直接调用平台；终态不重启 poller', async () => {
    const { redis, poller, pollQrAuth, service } = setup();
    const qrId = 'qr-lazy';
    redis.map.set(wechatQrKey(qrId), JSON.stringify(storedSession()));
    await service.getSession(USER, TENANT, qrId);
    expect(poller.ensureStarted).toHaveBeenCalledTimes(1);
    expect(pollQrAuth).not.toHaveBeenCalled();

    poller.ensureStarted.mockClear();
    redis.map.set(
      wechatQrKey(qrId),
      JSON.stringify(storedSession({ status: 'CONFIRMED', errorCode: null })),
    );
    const confirmed = await service.getSession(USER, TENANT, qrId);
    expect(confirmed.status).toBe('CONFIRMED');
    expect(poller.ensureStarted).not.toHaveBeenCalled();
  });

  it('到期会话读侧收敛 EXPIRED + IM_QR_AUTH_EXPIRED，清展示字段/pollToken、TTL 60s、停止 poller', async () => {
    const { redis, poller, service } = setup();
    const qrId = 'qr-expired';
    redis.map.set(
      wechatQrKey(qrId),
      JSON.stringify(storedSession({ expiresAt: new Date(NOW - 1_000).toISOString() })),
    );
    const payload = await service.getSession(USER, TENANT, qrId);
    expect(payload).toMatchObject({
      status: 'EXPIRED',
      errorCode: 'IM_QR_AUTH_EXPIRED',
      qrContent: null,
      qrImageDataUrl: null,
    });
    const raw = JSON.parse(redis.map.get(wechatQrKey(qrId))!);
    expect(raw.status).toBe('EXPIRED');
    expect(raw.qrContent).toBeNull();
    expect(raw.qrImageDataUrl).toBeNull();
    expect(raw.pollToken).toBeNull();
    expect(redis.ttlMs.get(wechatQrKey(qrId))).toBe(60_000);
    expect(poller.stopPoller).toHaveBeenCalledWith(qrId, 'terminal');
    expect(poller.ensureStarted).not.toHaveBeenCalled();
  });

  it('旧格式会话（缺 pollToken）收敛 EXPIRED + IM_QR_AUTH_EXPIRED 不抛异常', async () => {
    const { redis, poller, service } = setup();
    const qrId = 'qr-legacy';
    const legacy = storedSession();
    delete legacy.pollToken;
    redis.map.set(wechatQrKey(qrId), JSON.stringify(legacy));
    const payload = await service.getSession(USER, TENANT, qrId);
    expect(payload).toMatchObject({
      status: 'EXPIRED',
      errorCode: 'IM_QR_AUTH_EXPIRED',
      qrContent: null,
      qrImageDataUrl: null,
    });
    expect(redis.ttlMs.get(wechatQrKey(qrId))).toBe(60_000);
    expect(poller.stopPoller).toHaveBeenCalledWith(qrId, 'terminal');
  });

  it('生命周期方法委托 poller', async () => {
    const { poller, service } = setup();
    await service.stopAllPollers();
    await service.stopPollersForConnection(CONNECTION_ID);
    await service.stopPoller('qr-1');
    await service.resetForTests();
    expect(poller.stopAllPollers).toHaveBeenCalled();
    expect(poller.stopPollersForConnection).toHaveBeenCalledWith(CONNECTION_ID);
    expect(poller.stopPoller).toHaveBeenCalledWith('qr-1', 'terminal');
    expect(poller.resetForTests).toHaveBeenCalled();
  });
});
