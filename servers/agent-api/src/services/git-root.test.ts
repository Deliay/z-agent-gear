import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: { find: vi.fn() },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(),
}));

import { Session } from '../models/session.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import {
  GIT_ROOT_MEMO_TTL_SECONDS,
  isGitWriteTargetShared,
  normalizePath,
  pathsOverlap,
  resolveGitRoot,
} from './git-root.js';

const lean = (value: unknown) => ({ lean: vi.fn().mockResolvedValue(value) });

let redis: {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
  redis = {
    get: vi.fn(),
    set: vi.fn().mockResolvedValue('OK'),
    del: vi.fn().mockResolvedValue(1),
  };
  vi.mocked(getRedisClient).mockReturnValue(redis as never);
  vi.mocked(publish).mockResolvedValue(undefined as never);
});

describe('git-root（P0-2 抽取单一来源）', () => {
  it('normalizePath / pathsOverlap 口径不变', () => {
    expect(normalizePath('/repo/../repo/pkg')).toBe('/repo/pkg');
    expect(pathsOverlap('/repo', '/repo/pkg')).toBe(true);
    expect(pathsOverlap('/repo/a', '/repo/b')).toBe(false);
  });

  it('resolveGitRoot memo 命中直接返回（不重复 RPC）', async () => {
    redis.get.mockResolvedValue('/repo');
    await expect(resolveGitRoot('ctrl-1', '/repo/pkg')).resolves.toBe('/repo');
    expect(publish).not.toHaveBeenCalled();
  });

  it('resolveGitRoot 未命中经 git:check 探测并写 memo（EX 3600）', async () => {
    redis.get.mockResolvedValueOnce(null).mockResolvedValueOnce(
      JSON.stringify({ isGitRepo: true, topLevel: '/repo' }),
    );
    await expect(resolveGitRoot('ctrl-1', '/repo/pkg')).resolves.toBe('/repo');
    expect(publish).toHaveBeenCalledWith(
      'session:command',
      expect.objectContaining({ type: 'git:check', controllerId: 'ctrl-1', path: '/repo/pkg' }),
    );
    expect(redis.set).toHaveBeenCalledWith(
      'git:root:ctrl-1:/repo/pkg',
      '/repo',
      'EX',
      GIT_ROOT_MEMO_TTL_SECONDS,
    );
  });

  it('resolveGitRoot 非 Git 写 sentinel "-" 并返回 null', async () => {
    redis.get.mockResolvedValueOnce(null).mockResolvedValueOnce(
      JSON.stringify({ isGitRepo: false }),
    );
    await expect(resolveGitRoot('ctrl-1', '/not-a-repo')).resolves.toBeNull();
    expect(redis.set).toHaveBeenCalledWith(
      'git:root:ctrl-1:/not-a-repo',
      '-',
      'EX',
      GIT_ROOT_MEMO_TTL_SECONDS,
    );
  });

  it('Worktree 会话天然隔离（不查 Session.find）', async () => {
    await expect(
      isGitWriteTargetShared({ _id: 's1', controllerId: 'c1', cwd: '/repo', worktreePath: '/wt' }),
    ).resolves.toBe(false);
    expect(Session.find).not.toHaveBeenCalled();
  });

  it('前缀重叠判定共享', async () => {
    vi.mocked(Session.find).mockReturnValue(
      lean([{ _id: 's2', controllerId: 'c1', cwd: '/repo/pkg-a/sub', worktreePath: null }]) as never,
    );
    redis.get.mockResolvedValue('-');
    await expect(
      isGitWriteTargetShared({ _id: 's1', controllerId: 'c1', cwd: '/repo/pkg-a', worktreePath: null }),
    ).resolves.toBe(true);
  });

  it('同 top-level（兄弟子目录）判定共享', async () => {
    vi.mocked(Session.find).mockReturnValue(
      lean([{ _id: 's2', controllerId: 'c1', cwd: '/repo/pkg-b', worktreePath: null }]) as never,
    );
    redis.get.mockResolvedValue('/repo');
    await expect(
      isGitWriteTargetShared({ _id: 's1', controllerId: 'c1', cwd: '/repo/pkg-a', worktreePath: null }),
    ).resolves.toBe(true);
  });

  it('无同根活跃会话时放行', async () => {
    vi.mocked(Session.find).mockReturnValue(lean([]) as never);
    await expect(
      isGitWriteTargetShared({ _id: 's1', controllerId: 'c1', cwd: '/repo', worktreePath: null }),
    ).resolves.toBe(false);
  });
});
