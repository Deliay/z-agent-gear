import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({
  get: vi.fn(),
  publish: vi.fn(),
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({ get: state.get }),
}));
vi.mock('../../middleware/publish.js', () => ({
  publish: state.publish,
}));

import {
  publishScopeCommand,
  scopeResultKey,
  waitScopeResult,
  sendScopeCommandAndWait,
  SCOPE_INIT_TIMEOUT_MS,
  SCOPE_RELEASE_TIMEOUT_MS,
  newScopeRequestId,
} from './command-client.js';

describe('scope command client（T-WFRS7）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.publish.mockResolvedValue(1);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('超时常量为 init 30s / release 60s', () => {
    expect(SCOPE_INIT_TIMEOUT_MS).toBe(30_000);
    expect(SCOPE_RELEASE_TIMEOUT_MS).toBe(60_000);
  });

  it('发布 scope:init 白名单载荷并校验 scopeId', async () => {
    const scopeId = 'a'.repeat(24);
    await publishScopeCommand({
      type: 'scope:init',
      requestId: 'req-1',
      controllerId: 'ctrl-1',
      scopeId,
      generation: 1,
    });
    expect(state.publish).toHaveBeenCalledWith('session:command', {
      type: 'scope:init',
      requestId: 'req-1',
      controllerId: 'ctrl-1',
      scopeId,
      generation: 1,
    });
    await expect(
      publishScopeCommand({
        type: 'scope:init',
        requestId: 'req-2',
        controllerId: 'ctrl-1',
        scopeId: '../../etc',
      }),
    ).rejects.toThrow('invalid scopeId');
  });

  it('正常结果解析 success/runtime/details', async () => {
    const scopeId = 'b'.repeat(24);
    state.get.mockResolvedValue(
      JSON.stringify({
        success: true,
        runtime: { cgroupV2: true, dockerProxy: true, tmpPath: '/tmp/x', proxySocket: '/tmp/x.sock' },
      }),
    );
    const result = await sendScopeCommandAndWait(
      { type: 'scope:init', controllerId: 'ctrl-1', scopeId, generation: 2 },
      100,
      { pollIntervalMs: 1 },
    );
    expect(result.success).toBe(true);
    expect(result.runtime).toEqual({
      cgroupV2: true,
      dockerProxy: true,
      tmpPath: '/tmp/x',
      proxySocket: '/tmp/x.sock',
    });
    const requestId = vi.mocked(state.publish).mock.calls[0][1].requestId as string;
    expect(state.get).toHaveBeenCalledWith(scopeResultKey(requestId));
  });

  it('失败回执透传 error 与 details', async () => {
    state.get.mockResolvedValue(
      JSON.stringify({
        success: false,
        error: 'SCOPE_RELEASE_FAILED',
        details: { containersRemoved: 1, networksRemoved: 0 },
      }),
    );
    const result = await waitScopeResult('r1', 100, { pollIntervalMs: 1 });
    expect(result).toMatchObject({
      success: false,
      error: 'SCOPE_RELEASE_FAILED',
      details: { containersRemoved: 1, networksRemoved: 0 },
    });
  });

  it('非法结果结构返回 INVALID_RESULT', async () => {
    state.get.mockResolvedValue('{"not":"a result"}');
    const result = await waitScopeResult('bad-shape', 10, { pollIntervalMs: 1 });
    expect(result.success).toBe(false);
    expect(result.error).toContain('INVALID_RESULT');
  });

  it('结果缺失超时（fake timers）', async () => {
    vi.useFakeTimers();
    state.get.mockResolvedValue(null);
    const promise = waitScopeResult('missing', 500, { pollIntervalMs: 100 });
    await vi.advanceTimersByTimeAsync(700);
    const result = await promise;
    expect(result.success).toBe(false);
    expect(result.error).toContain('TIMEOUT');
    expect(result.error).not.toMatch(/\/tmp|\/sys|secret/i);
  });

  it('newScopeRequestId 唯一', () => {
    expect(newScopeRequestId('scope')).not.toBe(newScopeRequestId('scope'));
  });
});
