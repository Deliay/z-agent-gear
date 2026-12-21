import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSpecQuoteCache,
  SPEC_QUOTE_CACHE_TTL_SECONDS,
  SPEC_QUOTE_L1_MAX_ENTRIES,
  specQuoteCacheKey,
  type SpecQuoteCacheRedis,
} from './cloud-host-spec-quote-cache.js';

class FakeRedis implements SpecQuoteCacheRedis {
  data = new Map<string, { value: string; ttl: number }>();
  getCalls = 0;
  setCalls = 0;
  failGet: unknown = null;
  failSet: unknown = null;
  invalidJson = false;

  reset(): void {
    this.data.clear();
    this.getCalls = 0;
    this.setCalls = 0;
    this.failGet = null;
    this.failSet = null;
    this.invalidJson = false;
  }

  async get(key: string): Promise<string | null> {
    this.getCalls += 1;
    if (this.failGet) throw this.failGet;
    if (this.invalidJson && this.data.has(key)) return '{not-json';
    return this.data.get(key)?.value ?? null;
  }

  async set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown> {
    this.setCalls += 1;
    if (this.failSet) throw this.failSet;
    if (mode !== 'EX') throw new Error('expected EX');
    this.data.set(key, { value, ttl: seconds });
    return 'OK';
  }

  async ttl(key: string): Promise<number> {
    return this.data.get(key)?.ttl ?? -2;
  }
}

function quote(hourlyCredits: number) {
  return {
    hourlyCredits,
    tiers: [{ label: 'tier-1', amountCredits: hourlyCredits / 2 }],
  };
}

describe('cloud-host-spec-quote-cache（T-CHLP-CACHE1~8）', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    redis = new FakeRedis();
  });

  it('T-CHLP-CACHE1: 键仅由三元组归一组成；值仅保留 hourlyCredits/tiers（无身份/余额/prices）', async () => {
    expect(specQuoteCacheKey({ cpu: 4, memoryGi: 8, ephemeralStorageGi: 20 })).toBe(
      'cloud-host-spec-quote:4:8:20',
    );
    expect(
      specQuoteCacheKey({
        cpu: '4' as unknown as number,
        memoryGi: '8' as unknown as number,
        ephemeralStorageGi: '20' as unknown as number,
      }),
    ).toBe('cloud-host-spec-quote:4:8:20');

    const fetcher = vi.fn().mockResolvedValue({
      specId: 'spec-1',
      name: '4C 8G 20G',
      cpu: 4,
      memoryGi: 8,
      ephemeralStorageGi: 20,
      unlimited: false,
      prices: { cpu: 1 },
      hourlyCredits: 123.45,
      tiers: [{ label: 'tier-1', amountCredits: 61.725 }],
      availableBalance: 999999,
      tenantId: 'tenant-a',
    });
    const cache = createSpecQuoteCache({ fetcher, redis });
    const value = await cache.get({ cpu: 4, memoryGi: 8, ephemeralStorageGi: 20 });
    expect(value).toEqual({
      hourlyCredits: 123.45,
      tiers: [{ label: 'tier-1', amountCredits: 61.725 }],
    });
    expect(Object.keys(value).sort()).toEqual(['hourlyCredits', 'tiers']);

    const stored = redis.data.get('cloud-host-spec-quote:4:8:20');
    expect(stored?.ttl).toBe(SPEC_QUOTE_CACHE_TTL_SECONDS);
    expect(JSON.parse(stored!.value)).toEqual(value);
    const raw = stored!.value;
    for (const forbidden of ['tenant', 'user', 'workspace', 'availableBalance', 'specId', 'prices']) {
      expect(raw).not.toContain(forbidden);
    }
  });

  it('T-CHLP-CACHE2: L1 命中不调用上游；60s 过期后重新取价', async () => {
    let now = 1_000_000;
    const fetcher = vi.fn().mockResolvedValue(quote(820));
    const cache = createSpecQuoteCache({ fetcher, redis: null, now: () => now });

    await cache.get({ cpu: 8, memoryGi: 16, ephemeralStorageGi: 20 });
    await cache.get({ cpu: 8, memoryGi: 16, ephemeralStorageGi: 20 });
    expect(fetcher).toHaveBeenCalledTimes(1);

    now += (SPEC_QUOTE_CACHE_TTL_SECONDS - 1) * 1000;
    await cache.get({ cpu: 8, memoryGi: 16, ephemeralStorageGi: 20 });
    expect(fetcher).toHaveBeenCalledTimes(1);

    now += 1000;
    fetcher.mockResolvedValueOnce(quote(999));
    const refreshed = await cache.get({ cpu: 8, memoryGi: 16, ephemeralStorageGi: 20 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(refreshed.hourlyCredits).toBe(999);
  });

  it('T-CHLP-CACHE3: L1 有界（默认 500）按最旧淘汰', async () => {
    expect(SPEC_QUOTE_L1_MAX_ENTRIES).toBe(500);
    const fetcher = vi.fn(async (spec) => quote(Number(spec.cpu)));
    const cache = createSpecQuoteCache({ fetcher, redis: null });
    for (let i = 1; i <= 500; i += 1) {
      await cache.get({ cpu: i, memoryGi: 1, ephemeralStorageGi: 0 });
    }
    expect(fetcher).toHaveBeenCalledTimes(500);
    await cache.get({ cpu: 500, memoryGi: 1, ephemeralStorageGi: 0 });
    expect(fetcher).toHaveBeenCalledTimes(500);

    // 第 501 个键写入时淘汰最旧 key（cpu=1）
    await cache.get({ cpu: 501, memoryGi: 1, ephemeralStorageGi: 0 });
    expect(fetcher).toHaveBeenCalledTimes(501);
    await cache.get({ cpu: 1, memoryGi: 1, ephemeralStorageGi: 0 });
    expect(fetcher).toHaveBeenCalledTimes(502);
  });

  it('T-CHLP-CACHE4: Redis L2 命中回填 L1 且不调用上游', async () => {
    const key = 'cloud-host-spec-quote:7:13:17';
    redis.data.set(key, {
      value: JSON.stringify(quote(123.45)),
      ttl: 45,
    });
    const fetcher = vi.fn().mockResolvedValue(quote(999));
    const cache = createSpecQuoteCache({ fetcher, redis });

    const first = await cache.get({ cpu: 7, memoryGi: 13, ephemeralStorageGi: 17 });
    expect(first.hourlyCredits).toBe(123.45);
    expect(fetcher).not.toHaveBeenCalled();
    expect(redis.getCalls).toBe(1);

    const second = await cache.get({ cpu: 7, memoryGi: 13, ephemeralStorageGi: 17 });
    expect(second.hourlyCredits).toBe(123.45);
    expect(fetcher).not.toHaveBeenCalled();
    expect(redis.getCalls).toBe(1);
  });

  it('T-CHLP-CACHE5: 冷缓存同 key 并发只触发一次上游（single-flight），所有等待方结果一致', async () => {
    let resolve!: (value: ReturnType<typeof quote>) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<ReturnType<typeof quote>>((res) => {
          resolve = res;
        }),
    );
    const cache = createSpecQuoteCache({ fetcher, redis });

    const pending = Array.from({ length: 10 }, () =>
      cache.get({ cpu: 4, memoryGi: 8, ephemeralStorageGi: 20 }),
    );
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    resolve(quote(820));
    const results = await Promise.all(pending);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(results.every((item) => item.hourlyCredits === 820)).toBe(true);
    expect(redis.setCalls).toBe(1);

    await cache.get({ cpu: 4, memoryGi: 8, ephemeralStorageGi: 20 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('T-CHLP-CACHE6: 上游失败不写 L1/Redis，下一请求可重试', async () => {
    const error = new Error('billing down');
    const fetcher = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(quote(820));
    const cache = createSpecQuoteCache({ fetcher, redis });

    await expect(cache.get({ cpu: 4, memoryGi: 8, ephemeralStorageGi: 20 })).rejects.toBe(error);
    expect(redis.setCalls).toBe(0);
    expect(redis.data.size).toBe(0);

    const retry = await cache.get({ cpu: 4, memoryGi: 8, ephemeralStorageGi: 20 });
    expect(retry.hourlyCredits).toBe(820);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(redis.setCalls).toBe(1);
  });

  it('T-CHLP-CACHE7: Redis 读写/解析异常仅降级不抛错', async () => {
    redis.failGet = new Error('redis down');
    redis.failSet = new Error('redis down');
    const fetcher = vi.fn().mockResolvedValue(quote(820));
    const cache = createSpecQuoteCache({ fetcher, redis });
    await expect(cache.get({ cpu: 4, memoryGi: 8, ephemeralStorageGi: 20 })).resolves.toMatchObject({
      hourlyCredits: 820,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);

    redis.failGet = null;
    redis.failSet = null;
    redis.invalidJson = true;
    redis.data.set('cloud-host-spec-quote:9:9:9', { value: '{not-json', ttl: 40 });
    fetcher.mockResolvedValueOnce(quote(55));
    await expect(cache.get({ cpu: 9, memoryGi: 9, ephemeralStorageGi: 9 })).resolves.toMatchObject({
      hourlyCredits: 55,
    });
  });

  it('T-CHLP-CACHE8: 非法/NaN 资源量直连上游、不缓存且保留原错误路径', async () => {
    const error = new Error('invalid spec');
    const fetcher = vi.fn().mockRejectedValue(error);
    const cache = createSpecQuoteCache({ fetcher, redis });
    await expect(
      cache.get({ cpu: Number.NaN, memoryGi: 8, ephemeralStorageGi: 20 }),
    ).rejects.toBe(error);
    expect(redis.setCalls).toBe(0);
    expect(redis.getCalls).toBe(0);
  });
});
