import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  bindings: [] as Array<{ _id: string }>,
}));

vi.mock('../../models/im-user-binding.js', () => ({
  ImUserBinding: {
    find: () => ({
      select: () => ({ lean: async () => mocks.bindings }),
    }),
  },
}));

import { ImHealthService, wechatBindingHealthKey, healthKey } from './im-health-service.js';

function createRedis() {
  const map = new Map<string, string>();
  return {
    map,
    async set(key: string, value: string) {
      map.set(key, value);
      return 'OK';
    },
    async get(key: string) { return map.get(key) ?? null; },
    async del(key: string) { map.delete(key); return 1; },
  };
}

describe('ImHealthService 微信聚合状态', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bindings = [];
  });

  it('按活跃 binding 的 poller health 聚合（任一 CONNECTED 即连接态，不按数量推断）', async () => {
    const redis = createRedis();
    const service = new ImHealthService(() => redis as never);
    mocks.bindings = [{ _id: 'b1' }, { _id: 'b2' }];
    await redis.set(wechatBindingHealthKey('b1'), JSON.stringify({ status: 'DISCONNECTED', lastEventAt: null, lastErrorCode: null, updatedAt: new Date().toISOString() }));
    await redis.set(wechatBindingHealthKey('b2'), JSON.stringify({ status: 'CONNECTED', lastEventAt: '2026-01-01T00:00:00Z', lastErrorCode: null, updatedAt: new Date().toISOString() }));
    const state = await service.get({ _id: 'c1', enabled: true, platform: 'WECHAT' });
    expect(state.status).toBe('CONNECTED');
    expect(state.lastEventAt).toBe('2026-01-01T00:00:00Z');
  });

  it('无 health key 时聚合为 DISCONNECTED（不再按 ACTIVE 绑定计数直接判 CONNECTED）', async () => {
    const redis = createRedis();
    const service = new ImHealthService(() => redis as never);
    mocks.bindings = [{ _id: 'b1' }];
    expect((await service.get({ _id: 'c1', enabled: true, platform: 'WECHAT' })).status).toBe('DISCONNECTED');
  });

  it('无活跃绑定回退 DISABLED；停用/软删直接 DISABLED', async () => {
    const redis = createRedis();
    const service = new ImHealthService(() => redis as never);
    mocks.bindings = [];
    expect((await service.get({ _id: 'c1', enabled: true, platform: 'WECHAT' })).status).toBe('DISABLED');
    await redis.set(healthKey('c1'), JSON.stringify({ status: 'CONNECTED', updatedAt: '2026-01-01T00:00:00Z' }));
    expect((await service.get({ _id: 'c1', enabled: false, platform: 'SLACK' })).status).toBe('DISABLED');
    expect((await service.get({ _id: 'c1', enabled: true, deletedAt: new Date(), platform: 'SLACK' })).status).toBe('DISABLED');
  });

  it('微信 binding health 保留未提供字段：CONNECTED 后 DISCONNECTED 不抹掉 lastEventAt，markEvent 更新 binding 而非连接 key', async () => {
    const redis = createRedis();
    const service = new ImHealthService(() => redis as never);
    const eventAt = '2026-02-02T10:00:00.000Z';
    await service.setWechatBinding('b1', { status: 'CONNECTED', lastEventAt: eventAt });
    await service.setWechatBinding('b1', { status: 'DISCONNECTED', lastErrorCode: 'NETWORK' });
    const raw = JSON.parse(redis.map.get(wechatBindingHealthKey('b1'))!);
    expect(raw).toMatchObject({ status: 'DISCONNECTED', lastEventAt: eventAt, lastErrorCode: 'NETWORK' });
    // 连接级 markEvent 不应影响微信聚合读取的 binding health
    await service.markEvent('c1');
    expect(redis.map.has(healthKey('c1'))).toBe(true);
    mocks.bindings = [{ _id: 'b1' }];
    const state = await service.get({ _id: 'c1', enabled: true, platform: 'WECHAT' });
    expect(state.lastEventAt).toBe(eventAt);
  });
});
