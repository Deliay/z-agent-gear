import { describe, it, expect } from 'vitest';
import { ImLeaseService, connectionLeaseKey, wechatLeaseKey } from './im-lease-service.js';

function createFakeRedis() {
  const store = new Map<string, string>();
  let fail = false;
  return {
    store,
    setFail(value: boolean) {
      fail = value;
    },
    async get(key: string) {
      if (fail) throw new Error('redis down');
      return store.get(key) ?? null;
    },
    async set(key: string, value: string, _px: string, _ttl: number, _nx: string) {
      if (fail) throw new Error('redis down');
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    async eval(script: string, _numKeys: number, key: string, token: string, ttl?: string) {
      if (fail) throw new Error('redis down');
      if (script.includes('pexpire')) {
        if (store.get(key) === token) {
          void ttl;
          return 1;
        }
        return 0;
      }
      if (store.get(key) === token) {
        store.delete(key);
        return 1;
      }
      return 0;
    },
  };
}

describe('ImLeaseService', () => {
  it('acquires SET NX PX lease, renews/releases only by holder, fail-closed on Redis error', async () => {
    const redis = createFakeRedis();
    const service = new ImLeaseService(() => redis as never);
    const key = connectionLeaseKey('c1');
    expect(key).toBe('im:gateway:lease:c1');
    expect(wechatLeaseKey('b1')).toBe('im:gateway:lease:wechat:b1');

    const tokenA = service.newToken();
    const tokenB = service.newToken();
    expect(await service.acquire(key, tokenA)).toBe(true);
    expect(await service.acquire(key, tokenB)).toBe(false);
    expect(await service.currentHolder(key)).toBe(tokenA);
    expect(await service.renew(key, tokenB)).toBe(false);
    expect(await service.renew(key, tokenA)).toBe(true);
    expect(await service.release(key, tokenB)).toBe(false);
    expect(redis.store.has(key)).toBe(true);
    expect(await service.release(key, tokenA)).toBe(true);
    expect(redis.store.has(key)).toBe(false);

    redis.setFail(true);
    expect(await service.acquire(key, tokenA)).toBe(false);
    expect(await service.renew(key, tokenA)).toBe(false);
    expect(await service.release(key, tokenA)).toBe(false);
  });
});
