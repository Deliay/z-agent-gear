import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  redis: null as any,
}));

vi.mock('../../models/im-inbound-event.js', () => ({
  ImInboundEvent: { create: (...args: unknown[]) => mocks.create(...args) },
}));

import { ImInboundService, inboundDedupeKey, inboundSensitiveKey, readImInboundSensitive } from './im-inbound-service.js';
import { encrypt } from '../crypto.js';

function createRedis() {
  const map = new Map<string, string>();
  return {
    map,
    async set(key: string, value: string) {
      if (map.has(key)) return null;
      map.set(key, value);
      return 'OK';
    },
    async get(key: string) { return map.get(key) ?? null; },
    async del(key: string) { map.delete(key); return 1; },
    async xadd() { return '1-0'; },
  };
}

const connection = {
  _id: '507f1f77bcf86cd799439011',
  tenantId: '507f1f77bcf86cd799439012',
  userId: '507f1f77bcf86cd799439013',
  platform: 'SLACK',
};

const event = {
  platform: 'SLACK' as const,
  connectionId: String(connection._id),
  externalEventId: 'Ev-1',
  eventKind: 'MESSAGE' as const,
  externalUserId: 'U-1',
  channelId: 'D-1',
  threadKey: null,
  routeTypeHint: 'DM' as const,
  mentionBot: false,
  text: 'secret body /approve ABCD',
  actionPayload: { at: 'action-token-secret', value: { at: 'action-token-secret' } },
  actionToken: 'action-token-secret',
  callbackToken: 'verify-token-secret',
  messageId: 'm1',
};

describe('ImInboundService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redis = createRedis();
  });

  it('持久化白名单 payload 不含正文/令牌，敏感字段仅加密存 Redis sidecar', async () => {
    mocks.create.mockResolvedValue({ _id: '507f1f77bcf86cd799439099', status: 'PENDING' });
    const service = new ImInboundService(() => mocks.redis);
    const res = await service.accept(connection as never, event as never);
    expect(res.duplicate).toBe(false);
    const createArg = mocks.create.mock.calls[0][0];
    const stored = JSON.stringify(createArg.payload);
    expect(stored).not.toContain('secret body');
    expect(stored).not.toContain('action-token-secret');
    expect(stored).not.toContain('verify-token-secret');
    expect(stored).not.toContain('text');
    expect(createArg.payload.externalUserId).toBe('U-1');
    const side = await readImInboundSensitive('507f1f77bcf86cd799439099', () => mocks.redis as never);
    expect(side?.text).toBe('secret body /approve ABCD');
    expect(side?.actionToken).toBe('action-token-secret');
    const rawSide = mocks.redis.map.get(inboundSensitiveKey('507f1f77bcf86cd799439099'));
    expect(rawSide).not.toContain('secret body');
    expect(JSON.parse(rawSide!).iv).toBeTruthy();
  });

  it('DB 非重复失败回滚 Redis 去重键，避免 600s 内重试误判重复', async () => {
    mocks.create.mockRejectedValue(new Error('mongo down'));
    const service = new ImInboundService(() => mocks.redis);
    await expect(service.accept(connection as never, event as never)).rejects.toThrow('mongo down');
    const key = inboundDedupeKey('SLACK', String(connection._id), 'Ev-1');
    expect(mocks.redis.map.has(key)).toBe(false);
  });

  it('重复事件命中 Redis 快速去重不再写库', async () => {
    mocks.create.mockResolvedValue({ _id: 'e1', status: 'PENDING' });
    const service = new ImInboundService(() => mocks.redis);
    await service.accept(connection as never, event as never);
    const second = await service.accept(connection as never, event as never);
    expect(second.duplicate).toBe(true);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('加密工具产物不含明文（sidecar 加密格式校验）', () => {
    const encrypted = encrypt(JSON.stringify({ context_token: 'ctx' }));
    expect(JSON.stringify(encrypted)).not.toContain('ctx');
  });
});
