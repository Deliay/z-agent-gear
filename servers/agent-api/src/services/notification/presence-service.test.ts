import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { getRedisClient } from '../../middleware/redis.js';
import { PresenceService } from './presence-service.js';

function redisMock() {
  return { set: vi.fn().mockResolvedValue('OK'), del: vi.fn().mockResolvedValue(1), exists: vi.fn() };
}

describe('PresenceService（T-NTE2 / API-NT27）', () => {
  const service = new PresenceService();
  let redis: ReturnType<typeof redisMock>;

  beforeEach(() => {
    vi.clearAllMocks();
    redis = redisMock();
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
  });

  it('SSE 活跃：SET notification:sse:{userId} EX 60 / 续约 / 清理', async () => {
    await service.markSseActive('u1');
    expect(redis.set).toHaveBeenCalledWith('notification:sse:u1', 'v', 'EX', 60);
    await service.renewSse('u1');
    expect(redis.set).toHaveBeenCalledTimes(2);
    await service.clearSse('u1');
    expect(redis.del).toHaveBeenCalledWith('notification:sse:u1');
  });

  it('presence：visible=true SET / false 立即 DEL', async () => {
    await service.touchActivity('u1', true);
    expect(redis.set).toHaveBeenCalledWith('notification:presence:u1', 'v', 'EX', 60);
    await service.touchActivity('u1', false);
    expect(redis.del).toHaveBeenCalledWith('notification:presence:u1');
  });

  it('isWebActive：双键同时存在才在线，任一缺失视为离席', async () => {
    redis.exists.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
    await expect(service.isWebActive('u1')).resolves.toBe(true);

    redis.exists.mockReset();
    redis.exists.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    await expect(service.isWebActive('u1')).resolves.toBe(false);

    redis.exists.mockReset();
    redis.exists.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(service.isWebActive('u1')).resolves.toBe(false);
  });

  it('Redis 异常降级：写操作仅告警，读操作视为离席（宁可多推不漏推）', async () => {
    redis.set.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.touchActivity('u1', true)).resolves.toBeUndefined();
    redis.exists.mockRejectedValueOnce(new Error('redis down'));
    await expect(service.isWebActive('u1')).resolves.toBe(false);
  });
});
