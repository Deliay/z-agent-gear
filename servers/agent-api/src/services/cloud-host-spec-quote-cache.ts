import { logger as rootLogger } from '../observability/logger.js';
import { getRedisClient } from '../middleware/redis.js';
import { billingClient } from './billing-client.js';

const logger = rootLogger.child({ component: 'cloud-host-spec-quote-cache' });

/** 规格报价短期复用窗口上限（PRD 功能点 2：展示价格刷新不超过 1 分钟）。 */
export const SPEC_QUOTE_CACHE_TTL_SECONDS = 60;
/** 进程内 L1 有界容量（超出按插入序淘汰最旧键）。 */
export const SPEC_QUOTE_L1_MAX_ENTRIES = 500;

export interface SpecQuoteCacheValue {
  hourlyCredits: number;
  tiers: Array<{ label: string; amountCredits: number }>;
}

export interface SpecQuoteCacheSpec {
  cpu: number;
  memoryGi: number;
  ephemeralStorageGi: number;
}

interface UpstreamSpecQuote extends SpecQuoteCacheValue {
  [key: string]: unknown;
}

export interface SpecQuoteCacheRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  ttl?(key: string): Promise<number>;
}

export type SpecQuoteFetcher = (
  spec: SpecQuoteCacheSpec,
) => Promise<UpstreamSpecQuote>;

export interface SpecQuoteCacheOptions {
  fetcher?: SpecQuoteFetcher;
  /** 显式 null 关闭 Redis L2；缺省惰性读取共享 Redis 客户端。 */
  redis?: SpecQuoteCacheRedis | null;
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}

export interface SpecQuoteCache {
  get(spec: SpecQuoteCacheSpec): Promise<SpecQuoteCacheValue>;
  reset(): void;
}

/**
 * 规格报价缓存键：仅由三个平台规格资源量归一得到，不含用户/租户/工作区信息。
 * 非法/非有限数值返回空串，由调用方直连上游（不缓存、保留原有错误语义）。
 */
export function specQuoteCacheKey(spec: SpecQuoteCacheSpec): string {
  const cpu = Number(spec.cpu);
  const memoryGi = Number(spec.memoryGi);
  const ephemeralStorageGi = Number(spec.ephemeralStorageGi);
  if (
    !Number.isFinite(cpu) ||
    !Number.isFinite(memoryGi) ||
    !Number.isFinite(ephemeralStorageGi)
  ) {
    return '';
  }
  return `cloud-host-spec-quote:${cpu}:${memoryGi}:${ephemeralStorageGi}`;
}

function normalizeSpecValues(spec: SpecQuoteCacheSpec): SpecQuoteCacheSpec | null {
  const cpu = Number(spec.cpu);
  const memoryGi = Number(spec.memoryGi);
  const ephemeralStorageGi = Number(spec.ephemeralStorageGi);
  if (
    !Number.isFinite(cpu) ||
    !Number.isFinite(memoryGi) ||
    !Number.isFinite(ephemeralStorageGi)
  ) {
    return null;
  }
  return { cpu, memoryGi, ephemeralStorageGi };
}

function pickQuote(raw: {
  hourlyCredits: number;
  tiers?: Array<{ label?: unknown; amountCredits?: unknown }>;
}): SpecQuoteCacheValue {
  const hourlyCredits = Number(raw.hourlyCredits);
  if (!Number.isFinite(hourlyCredits)) {
    throw new Error('invalid spec quote');
  }
  const tiers = Array.isArray(raw.tiers)
    ? raw.tiers.map((tier) => ({
        label: String(tier.label ?? ''),
        amountCredits: Number(tier.amountCredits ?? 0),
      }))
    : [];
  return { hourlyCredits, tiers };
}

function parseCachedValue(raw: string): SpecQuoteCacheValue | null {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object') return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.hourlyCredits !== 'number' || !Number.isFinite(record.hourlyCredits)) {
    return null;
  }
  if (!Array.isArray(record.tiers)) return null;
  return pickQuote({
    hourlyCredits: record.hourlyCredits,
    tiers: record.tiers as Array<{ label?: unknown; amountCredits?: unknown }>,
  });
}

export function createSpecQuoteCache(options: SpecQuoteCacheOptions = {}): SpecQuoteCache {
  const fetcher: SpecQuoteFetcher =
    options.fetcher ?? ((spec) => billingClient.getSpecQuote(spec) as unknown as Promise<UpstreamSpecQuote>);
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? SPEC_QUOTE_CACHE_TTL_SECONDS * 1000;
  const maxEntries = Math.max(1, options.maxEntries ?? SPEC_QUOTE_L1_MAX_ENTRIES);
  const entries = new Map<string, { value: SpecQuoteCacheValue; expiresAt: number }>();
  const inflight = new Map<string, Promise<SpecQuoteCacheValue>>();

  function resolveRedis(): SpecQuoteCacheRedis | null {
    if (options.redis !== undefined) return options.redis;
    return getRedisClient() as unknown as SpecQuoteCacheRedis;
  }

  function writeL1(key: string, value: SpecQuoteCacheValue, remainingMs?: number | null): void {
    entries.delete(key);
    const effectiveTtl =
      remainingMs !== null && remainingMs !== undefined && remainingMs > 0
        ? Math.min(ttlMs, remainingMs)
        : ttlMs;
    entries.set(key, { value, expiresAt: now() + effectiveTtl });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  async function readL2(
    key: string,
  ): Promise<{ value: SpecQuoteCacheValue; remainingMs: number | null } | null> {
    const redis = resolveRedis();
    if (!redis) return null;
    let raw: string | null = null;
    try {
      raw = await redis.get(key);
    } catch (err) {
      logger.warn({ err, key }, 'spec quote cache read failed');
      return null;
    }
    if (raw === null || raw === undefined) return null;
    let value: SpecQuoteCacheValue | null = null;
    try {
      value = parseCachedValue(raw);
    } catch (err) {
      logger.warn({ err, key }, 'spec quote cache decode failed');
      return null;
    }
    if (!value) {
      logger.warn({ key }, 'spec quote cache decode failed');
      return null;
    }
    let remainingMs: number | null = null;
    if (typeof redis.ttl === 'function') {
      try {
        const ttlSeconds = await redis.ttl(key);
        if (typeof ttlSeconds === 'number' && ttlSeconds > 0) {
          remainingMs = ttlSeconds * 1000;
        }
      } catch (err) {
        logger.warn({ err, key }, 'spec quote cache ttl read failed');
      }
    }
    return { value, remainingMs };
  }

  async function writeL2(key: string, value: SpecQuoteCacheValue): Promise<void> {
    const redis = resolveRedis();
    if (!redis) return;
    try {
      await redis.set(
        key,
        JSON.stringify(value),
        'EX',
        Math.max(1, Math.ceil(ttlMs / 1000)),
      );
    } catch (err) {
      logger.warn({ err, key }, 'spec quote cache write failed');
    }
  }

  async function load(
    spec: SpecQuoteCacheSpec,
    key: string,
  ): Promise<SpecQuoteCacheValue> {
    const cached = await readL2(key);
    if (cached) {
      writeL1(key, cached.value, cached.remainingMs);
      return cached.value;
    }
    const raw = await fetcher(spec);
    const value = pickQuote(raw);
    writeL1(key, value);
    await writeL2(key, value);
    return value;
  }

  return {
    async get(spec: SpecQuoteCacheSpec): Promise<SpecQuoteCacheValue> {
      const normalized = normalizeSpecValues(spec);
      if (!normalized) {
        // 非法资源量直连上游：保留原样错误路径，不写缓存。
        return pickQuote(await fetcher(spec));
      }
      const key = specQuoteCacheKey(normalized);
      const hit = entries.get(key);
      if (hit) {
        if (hit.expiresAt > now()) return hit.value;
        entries.delete(key);
      }
      const pending = inflight.get(key);
      if (pending) return pending;

      const promise = load(normalized, key);
      inflight.set(key, promise);
      try {
        return await promise;
      } finally {
        if (inflight.get(key) === promise) inflight.delete(key);
      }
    },
    reset(): void {
      entries.clear();
      inflight.clear();
    },
  };
}

const defaultCache = createSpecQuoteCache();

/** 默认共享规格报价缓存（进程级 L1 + Redis L2 + single-flight）。 */
export function getCachedSpecQuote(spec: SpecQuoteCacheSpec): Promise<SpecQuoteCacheValue> {
  return defaultCache.get(spec);
}

/** 单测隔离入口：清空默认缓存 L1 与在途请求。 */
export function resetSpecQuoteCacheForTest(): void {
  defaultCache.reset();
}
