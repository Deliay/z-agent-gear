import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  startQr: vi.fn(),
  pollQr: vi.fn(),
  upsert: vi.fn(),
  startRuntime: vi.fn(async (..._args: unknown[]) => undefined),
  redis: null as any,
}));

vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: {
    findOne: () => ({
      lean: async () => mocks.redis.connection,
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(mocks.redis.connection).then(resolve),
      toObject() { return mocks.redis.connection; },
    }),
  },
}));
vi.mock('./im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ startQrAuth: (...a: unknown[]) => mocks.startQr(...a), pollQrAuth: (...a: unknown[]) => mocks.pollQr(...a) }),
}));
vi.mock('./im-user-binding-service.js', () => ({
  imUserBindingService: { upsertActiveBinding: (...a: unknown[]) => mocks.upsert(...a) },
}));
vi.mock('./im-bootstrap.js', () => ({
  startImWechatRuntime: (...a: unknown[]) => mocks.startRuntime(...a),
}));

import { WechatQrAuthService, wechatQrKey } from './wechat-qr-auth-service.js';

function createRedis() {
  const map = new Map<string, string>();
  return {
    map,
    connection: null as any,
    async set(key: string, value: string, _ex?: string, _ttl?: number, nx?: string) {
      if (nx === 'NX' && map.has(key)) return null;
      map.set(key, value);
      return 'OK';
    },
    async get(key: string) { return map.get(key) ?? null; },
    async del(key: string) { map.delete(key); return 1; },
    async eval(script: string, _n: number, key: string, token: string) {
      if (script.includes("get") && map.get(key) === token) { map.delete(key); return 1; }
      return 0;
    },
  };
}

const CONNECTION_ID = '507f1f77bcf86cd799439011';
const USER = '507f1f77bcf86cd799439012';
const TENANT = '507f1f77bcf86cd799439013';

describe('WechatQrAuthService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redis = createRedis();
    mocks.redis.connection = {
      _id: CONNECTION_ID, platform: 'WECHAT', mode: 'ILINK_POLLING', enabled: true, tenantId: TENANT, deletedAt: null,
      toObject() { return this; }, lean: async () => this,
    };
    mocks.startQr.mockResolvedValue({ ok: true, qrContent: 'qr-content', qrImageDataUrl: 'data:image/png;base64,AA' });
    mocks.upsert.mockResolvedValue({ id: 'binding-1', status: 'ACTIVE' });
  });

  it('start → PENDING；仅发起人可读；SCANNED → CONFIRMED 仅 upsert 一次并启动轮询', async () => {
    const service = new WechatQrAuthService(() => mocks.redis);
    const started = await service.start(USER, TENANT, CONNECTION_ID);
    expect(started.status).toBe('PENDING');
    expect(started.qrContent).toBe('qr-content');

    await expect(service.getSession('other-user', TENANT, started.qrId)).rejects.toThrow('IM_QR_AUTH_NOT_FOUND');
    mocks.pollQr.mockResolvedValueOnce({ status: 'SCANNED' });
    expect((await service.getSession(USER, TENANT, started.qrId)).status).toBe('SCANNED');
    mocks.pollQr.mockResolvedValueOnce({
      status: 'CONFIRMED', botToken: 'bot-token-secret', ilinkBotId: 'ilink-bot', externalUserId: 'wx-user', displayName: 'WeChat',
    });
    const confirmed = await service.getSession(USER, TENANT, started.qrId);
    expect(confirmed.status).toBe('CONFIRMED');
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.upsert.mock.calls[0][0]).toMatchObject({
      userId: USER, tenantId: TENANT, appConnectionId: CONNECTION_ID,
      externalUserId: 'wx-user', bindMethod: 'QR',
    });
    const encrypted = mocks.upsert.mock.calls[0][0].wechatCredentialEncrypted;
    expect(JSON.stringify(encrypted)).not.toContain('bot-token-secret');
    expect(mocks.startRuntime).toHaveBeenCalledWith('binding-1');
  });

  it('并发确认锁被占用时不重复 upsert；过期返回 EXPIRED 且不泄露二维码', async () => {
    const service = new WechatQrAuthService(() => mocks.redis);
    const started = await service.start(USER, TENANT, CONNECTION_ID);
    mocks.pollQr.mockResolvedValueOnce({ status: 'CONFIRMED', botToken: 'bt', externalUserId: 'wx-user' });
    mocks.redis.map.set(`im:wechat:qr:lock:${started.qrId}`, 'other-lock');
    const locked = await service.getSession(USER, TENANT, started.qrId);
    expect(locked.status).toBe('PENDING');
    expect(mocks.upsert).not.toHaveBeenCalled();

    const raw = JSON.parse(mocks.redis.map.get(wechatQrKey(started.qrId))!);
    raw.expiresAt = new Date(Date.now() - 1000).toISOString();
    mocks.redis.map.set(wechatQrKey(started.qrId), JSON.stringify(raw));
    const expired = await service.getSession(USER, TENANT, started.qrId);
    expect(expired.status).toBe('EXPIRED');
    expect(expired.errorCode).toBe('IM_QR_AUTH_EXPIRED');
    expect(expired.qrContent).toBeNull();
  });
});
