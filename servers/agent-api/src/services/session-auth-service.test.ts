import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: {
    findOne: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn().mockResolvedValue(1),
}));

import { GraphQLError } from 'graphql';
import {
  SessionAuthService,
  AUTH_TIMEOUT_ERROR,
  LOGOUT_TIMEOUT_ERROR,
  AUTH_RESULT_INVALID_ERROR,
  LOGOUT_RESULT_INVALID_ERROR,
} from './session-auth-service.js';
import { Session } from '../models/session.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';

const mockRedis = {
  get: vi.fn(),
  del: vi.fn(),
};

function mockSession(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'sess-1',
    controllerId: 'ctrl-1',
    userId: 'user-1',
    ...overrides,
  };
}

describe('SessionAuthService', () => {
  let service: SessionAuthService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(mockSession()) } as never);
    mockRedis.get.mockResolvedValue(null);
    service = new SessionAuthService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('authenticate', () => {
    it('T-AGS1: 非归属人拒绝（Session not found）且不发布命令', async () => {
      vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);

      await expect(
        service.authenticate({ userId: 'other-user', sessionId: 'sess-1', methodId: 'env' }),
      ).rejects.toThrow('Session not found');
      expect(publish).not.toHaveBeenCalled();
      expect(Session.findOne).toHaveBeenCalledWith({ _id: 'sess-1', userId: 'other-user' });
    });

    it('T-AGS1b: 同工作区非本人 Bot 会话拒绝（Session not found）且不发布命令', async () => {
      vi.mocked(Session.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockSession({ botId: 'bot-1', userId: 'other-user' })),
      } as never);

      await expect(
        service.authenticate({ userId: 'user-1', sessionId: 'sess-1', methodId: 'env' }),
      ).rejects.toThrow('Session not found');
      expect(publish).not.toHaveBeenCalled();
    });

    it('T-AGS2: 发布 session:command acp:authenticate（requestId/sessionId/controllerId/methodId/input）', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ success: true }));

      const promise = service.authenticate({
        userId: 'user-1',
        sessionId: 'sess-1',
        methodId: 'env',
        input: { API_KEY: 'sk-secret' },
      });
      await vi.advanceTimersByTimeAsync(500);
      await promise;

      const command = vi.mocked(publish).mock.calls[0]![1] as Record<string, unknown>;
      expect(command).toMatchObject({
        type: 'acp:authenticate',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        methodId: 'env',
        input: { API_KEY: 'sk-secret' },
      });
      expect(typeof command.requestId).toBe('string');
      expect((command.requestId as string).length).toBeGreaterThan(0);
    });

    it('T-AGS2b: 未提供 input 时不携带 input 键（旧报文形状）', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ success: true }));

      const promise = service.authenticate({ userId: 'user-1', sessionId: 'sess-1', methodId: 'oauth' });
      await vi.advanceTimersByTimeAsync(500);
      await promise;

      const command = vi.mocked(publish).mock.calls[0]![1] as Record<string, unknown>;
      expect(command).not.toHaveProperty('input');
    });

    it('T-AGS3: 结果键成功 → {success:true, authRequired:false}', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ success: true }));

      const promise = service.authenticate({ userId: 'user-1', sessionId: 'sess-1', methodId: 'env' });
      await vi.advanceTimersByTimeAsync(500);

      await expect(promise).resolves.toEqual({ success: true, authRequired: false });
      expect(mockRedis.get).toHaveBeenCalledWith(expect.stringMatching(/^acp:authenticate:/));
    });

    it('T-AGS3b: 结果键失败 → {success:false, authRequired:true, error}（error 逐字透传）', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ success: false, error: 'bad credentials' }));

      const promise = service.authenticate({ userId: 'user-1', sessionId: 'sess-1', methodId: 'env' });
      await vi.advanceTimersByTimeAsync(500);

      await expect(promise).resolves.toEqual({
        success: false,
        authRequired: true,
        error: 'bad credentials',
      });
    });

    it('T-AGS3d: 结果键 JSON 脏数据 → 明确错误（不伪装成超时）', async () => {
      mockRedis.get.mockResolvedValue('not-json');

      const promise = service.authenticate({ userId: 'user-1', sessionId: 'sess-1', methodId: 'env' });
      await vi.advanceTimersByTimeAsync(500);

      await expect(promise).resolves.toEqual({
        success: false,
        authRequired: true,
        error: AUTH_RESULT_INVALID_ERROR,
      });
      expect(AUTH_RESULT_INVALID_ERROR).toBe('invalid authentication result');
      expect(AUTH_RESULT_INVALID_ERROR).not.toBe(AUTH_TIMEOUT_ERROR);
    });

    it('T-AGS3c: 60s（500ms × 120）无结果 → 超时文案逐字 authentication timed out', async () => {
      const promise = service.authenticate({ userId: 'user-1', sessionId: 'sess-1', methodId: 'env' });
      await vi.advanceTimersByTimeAsync(500 * 120 + 1);

      await expect(promise).resolves.toEqual({
        success: false,
        authRequired: true,
        error: AUTH_TIMEOUT_ERROR,
      });
      expect(AUTH_TIMEOUT_ERROR).toBe('authentication timed out');
      expect(mockRedis.get).toHaveBeenCalledTimes(120);
    });
  });

  describe('logout', () => {
    it('T-AGS1: 非归属人拒绝（Session not found）', async () => {
      vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);

      await expect(service.logout({ userId: 'other', sessionId: 'sess-1' })).rejects.toThrow('Session not found');
    });

    it('T-AGS2: 发布 session:command acp:logout（不携带 methodId/input）', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ success: true }));

      const promise = service.logout({ userId: 'user-1', sessionId: 'sess-1' });
      await vi.advanceTimersByTimeAsync(500);
      await promise;

      const command = vi.mocked(publish).mock.calls[0]![1] as Record<string, unknown>;
      expect(command).toMatchObject({ type: 'acp:logout', sessionId: 'sess-1', controllerId: 'ctrl-1' });
      expect(command).not.toHaveProperty('methodId');
      expect(command).not.toHaveProperty('input');
      expect(mockRedis.get).toHaveBeenCalledWith(expect.stringMatching(/^acp:logout:/));
    });

    it('T-AGS4: 失败抛 GraphQLError（error 逐字透传）', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ success: false, error: 'logout failed' }));

      const promise = service.logout({ userId: 'user-1', sessionId: 'sess-1' });
      // 先挂 rejection handler（计时器推进期间立即拒绝，迟挂会触发 Unhandled Rejection）
      const errorPromise = promise.catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(500);

      // 单次消费（同一 rejected promise 不得重复挂 handler）
      const error = await errorPromise;
      expect(error).toBeInstanceOf(GraphQLError);
      expect((error as GraphQLError).message).toBe('logout failed');
    });

    it('T-AGS4b: 超时抛 GraphQLError(logout timed out)', async () => {
      const promise = service.logout({ userId: 'user-1', sessionId: 'sess-1' });
      const assertion = expect(promise).rejects.toThrow(LOGOUT_TIMEOUT_ERROR);
      await vi.advanceTimersByTimeAsync(500 * 120 + 1);
      await assertion;
      expect(LOGOUT_TIMEOUT_ERROR).toBe('logout timed out');
    });

    it('T-AGS4c: 结果键 JSON 脏数据 → 明确错误（不伪装成超时）', async () => {
      mockRedis.get.mockResolvedValue('not-json');

      const promise = service.logout({ userId: 'user-1', sessionId: 'sess-1' });
      const errorPromise = promise.catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(500);

      const error = await errorPromise;
      expect(error).toBeInstanceOf(GraphQLError);
      expect((error as GraphQLError).message).toBe(LOGOUT_RESULT_INVALID_ERROR);
      expect(LOGOUT_RESULT_INVALID_ERROR).not.toBe(LOGOUT_TIMEOUT_ERROR);
    });

    it('成功返回 true', async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ success: true }));

      const promise = service.logout({ userId: 'user-1', sessionId: 'sess-1' });
      await vi.advanceTimersByTimeAsync(500);

      await expect(promise).resolves.toBe(true);
    });
  });
});
