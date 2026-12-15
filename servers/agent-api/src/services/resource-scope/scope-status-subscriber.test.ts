import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  onControllerAdopted: vi.fn(),
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({
    duplicate: () => ({
      subscribe: vi.fn().mockResolvedValue(1),
      unsubscribe: vi.fn().mockResolvedValue(1),
      disconnect: vi.fn(),
      on: vi.fn(),
    }),
  }),
}));
vi.mock('./service.js', () => ({
  resourceScopeService: { onControllerAdopted: state.onControllerAdopted },
}));

import { ScopeStatusSubscriber } from './scope-status-subscriber.js';

beforeEach(() => {
  vi.clearAllMocks();
  state.onControllerAdopted.mockResolvedValue(undefined);
});

describe('scope status subscriber（T-WFRS14）', () => {
  const subscriber = new ScopeStatusSubscriber();

  it('scope:adopted 派发 onControllerAdopted（含空清单）', async () => {
    await subscriber.handleMessage(
      JSON.stringify({
        event: 'scope:adopted',
        controllerId: 'ctrl-1',
        scopes: [{ scopeId: 'a'.repeat(24), generation: 1, active: true, dockerProxyEnabled: true }],
      }),
    );
    expect(state.onControllerAdopted).toHaveBeenCalledWith('ctrl-1', [
      { scopeId: 'a'.repeat(24), generation: 1, active: true, dockerProxyEnabled: true },
    ]);

    await subscriber.handleMessage(
      JSON.stringify({ event: 'scope:adopted', controllerId: 'ctrl-1', scopes: [] }),
    );
    expect(state.onControllerAdopted).toHaveBeenLastCalledWith('ctrl-1', []);
  });

  it('结果事件仅记录日志不触发 adopted；非法 JSON 不抛错', async () => {
    await subscriber.handleMessage(
      JSON.stringify({
        event: 'scope:init:result',
        controllerId: 'ctrl-1',
        scopeId: 'a'.repeat(24),
        requestId: 'r1',
        success: true,
      }),
    );
    await subscriber.handleMessage('not-json');
    expect(state.onControllerAdopted).not.toHaveBeenCalled();
  });

  it('adopted 异常被捕获不冒泡', async () => {
    state.onControllerAdopted.mockRejectedValue(new Error('db down'));
    await expect(
      subscriber.handleMessage(
        JSON.stringify({ event: 'scope:adopted', controllerId: 'ctrl-1', scopes: [] }),
      ),
    ).resolves.toBeUndefined();
  });
});
