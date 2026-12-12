import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../models/controller.js', () => ({
  Controller: {
    findOne: vi.fn(),
  },
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../../middleware/publish.js', () => ({
  publish: vi.fn(),
}));

import { createWorkflowWorktree } from './workflow-worktree.js';
import { Controller } from '../../models/controller.js';
import { getRedisClient } from '../../middleware/redis.js';
import { publish } from '../../middleware/publish.js';

const mockRedis = { get: vi.fn(), del: vi.fn() };

describe('createWorkflowWorktree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Controller.findOne).mockReturnValue({ lean: async () => null } as never);
    vi.mocked(publish).mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('add 超时后异步 best-effort 发起 remove 命令（避免遗留孤儿 worktree/分支）', async () => {
    vi.useFakeTimers();
    mockRedis.get.mockResolvedValue(null);

    const pending = createWorkflowWorktree(
      'ctrl-1',
      { _id: 'ws-1', name: 'demo-ws', path: '/repo' },
      'demo-flow',
    );

    await vi.advanceTimersByTimeAsync(30_000);
    await expect(pending).rejects.toThrow('创建工作流 Worktree 超时');

    // 第一次 publish 是 add，超时清理会追加一条 remove
    expect(vi.mocked(publish).mock.calls[0][1]).toMatchObject({ type: 'git:worktree:add' });
    expect(vi.mocked(publish).mock.calls[1][1]).toMatchObject({ type: 'git:worktree:remove' });

    // 推进清理链路自身等待（10s），避免 fake timer 残留
    await vi.advanceTimersByTimeAsync(10_000);
  });
});
