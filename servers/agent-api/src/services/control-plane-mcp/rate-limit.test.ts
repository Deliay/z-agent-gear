import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  counts: new Map<string, number>(),
  fail: false,
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({
    incr: async (key: string) => {
      if (state.fail) throw new Error('redis down');
      const next = (state.counts.get(key) ?? 0) + 1;
      state.counts.set(key, next);
      return next;
    },
    expire: async () => 1,
  }),
}));

import { checkRateLimit, rateLimitKey, retryAfterSeconds } from './rate-limit.js';
import type { ControlPlaneAuth } from './types.js';

const authA: ControlPlaneAuth = {
  patId: 'pat-a',
  userId: 'u1',
  tenantId: 't1',
  workspaceIds: ['w1'],
  scopes: ['SESSIONS_READ'],
};
const authB: ControlPlaneAuth = { ...authA, patId: 'pat-b' };

beforeEach(() => {
  state.counts.clear();
  state.fail = false;
});

describe('T-CPMCP2 per-PAT 固定窗口限流', () => {
  it('key 含 patId 与 UTC 分钟', () => {
    const now = new Date('2026-12-10T05:37:04.000Z');
    expect(rateLimitKey('pat-a', now)).toBe('ratelimit:control-plane-mcp:pat-a:202612100537');
    expect(retryAfterSeconds(now)).toBe(56);
  });

  it('默认 60/min：第 61 次拒绝，不同 PAT 互不影响', async () => {
    for (let i = 0; i < 60; i += 1) {
      expect((await checkRateLimit(authA)).allowed).toBe(true);
    }
    const limited = await checkRateLimit(authA);
    expect(limited.allowed).toBe(false);
    expect(limited.retryAfter).toBeGreaterThan(0);
    expect((await checkRateLimit(authB)).allowed).toBe(true);
  });

  it('Redis 故障 fail-open', async () => {
    state.fail = true;
    expect((await checkRateLimit(authA)).allowed).toBe(true);
  });
});
