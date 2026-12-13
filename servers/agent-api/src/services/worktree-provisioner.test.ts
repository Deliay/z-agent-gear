import { describe, it, expect, beforeEach, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  commands: [] as Array<Record<string, unknown>>,
  results: new Map<string, string>(),
  handlers: new Map<string, (() => Record<string, unknown> | null) | null>(),
  logs: [] as Array<{ level: string; fields: Record<string, unknown>; msg: string }>,
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(async (_channel: string, payload: Record<string, unknown>) => {
    hoisted.commands.push(payload);
    const type = String(payload.type);
    const handler = hoisted.handlers.get(type);
    if (handler === null) return;
    const result = handler ? handler() : { success: true };
    if (!result) return;
    hoisted.results.set(`${type}:${String(payload.requestId)}`, JSON.stringify(result));
  }),
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: () => ({
    get: async (key: string) => hoisted.results.get(key) ?? null,
    del: async (key: string) => {
      hoisted.results.delete(key);
      return 1;
    },
  }),
}));

vi.mock('../observability/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../observability/logger.js')>();
  const sink = {
    debug: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'debug', fields, msg }),
    info: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'info', fields, msg }),
    warn: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'warn', fields, msg }),
    error: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'error', fields, msg }),
    fatal: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'fatal', fields, msg }),
    child: () => sink,
  };
  return { ...actual, logger: sink };
});

const { provisionWorktree, rollbackProvisionedWorktree } = await import(
  './worktree-provisioner.js'
);

const COMMITTER = {
  name: 'Deliay',
  email: 'deliay@example.com',
  coAuthorName: 'zag-bot[bot]',
  coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
};

function addCommand() {
  return hoisted.commands.find((command) => command.type === 'git:worktree:add');
}

beforeEach(() => {
  hoisted.commands.length = 0;
  hoisted.results.clear();
  hoisted.handlers.clear();
  hoisted.logs.length = 0;
});

describe('provisionWorktree（T-WGWTM4~6）', () => {
  it('成功：下发 git:worktree:add（repoPath/worktreePath/branch/committer）并返回回执', async () => {
    const result = await provisionWorktree({
      controllerId: 'ctrl-1',
      controller: { worktreeDir: '/data/wt', homeDir: '/home/dev' },
      workspace: { name: 'my-project', path: '/home/dev/my-project' },
      branchSuffix: 'Alpha/group-shared',
      worktreeCommitter: COMMITTER,
    });

    const command = addCommand()!;
    expect(command).toMatchObject({
      controllerId: 'ctrl-1',
      repoPath: '/home/dev/my-project',
      committer: COMMITTER,
    });
    expect(String(command.worktreePath)).toMatch(
      /^\/data\/wt\/my-project\/Alpha\/group-shared-[a-f0-9]{8}$/,
    );
    expect(String(command.branch)).toMatch(/^my-project\/Alpha\/group-shared-[a-f0-9]{8}$/);
    expect(result.worktreePath).toBe(String(command.worktreePath));
    expect(result.worktreeBranch).toBe(String(command.branch));
    expect(hoisted.logs.some((entry) => entry.msg === 'shared worktree provision succeeded')).toBe(
      true,
    );
  });

  it('路径绝对化：回执 `~/...` 按 homeDir 展开', async () => {
    hoisted.handlers.set('git:worktree:add', () => ({
      success: true,
      worktreePath: '~/.zag/worktrees/my-project/Alpha/group-shared-abcd1234',
      branch: 'my-project/Alpha/group-shared-abcd1234',
    }));
    const result = await provisionWorktree({
      controllerId: 'ctrl-1',
      controller: { homeDir: '/home/dev' },
      workspace: { name: 'my-project', path: '/home/dev/my-project' },
      branchSuffix: 'Alpha/group-shared',
    });
    expect(result.worktreePath).toBe(
      '/home/dev/.zag/worktrees/my-project/Alpha/group-shared-abcd1234',
    );
  });

  it('未上报 homeDir 且目录含 `~` → 明确报错引导配置绝对路径', async () => {
    hoisted.handlers.set('git:worktree:add', () => ({
      success: true,
      worktreePath: '~/.zag/worktrees/my-project/Alpha/group-shared-abcd1234',
      branch: 'my-project/Alpha/group-shared-abcd1234',
    }));
    await expect(
      provisionWorktree({
        controllerId: 'ctrl-1',
        controller: {},
        workspace: { name: 'my-project', path: '/home/dev/my-project' },
        branchSuffix: 'Alpha/group-shared',
      }),
    ).rejects.toThrow(/未上报 homeDir/);
  });

  it('命令失败 → 归一为 WORKTREE_ADD_FAILED', async () => {
    hoisted.handlers.set('git:worktree:add', () => ({
      success: false,
      error: 'permission denied',
    }));
    await expect(
      provisionWorktree({
        controllerId: 'ctrl-1',
        controller: { worktreeDir: '/data/wt' },
        workspace: { name: 'p', path: '/repo' },
        branchSuffix: 'Alpha/group-shared',
      }),
    ).rejects.toThrow('WORKTREE_ADD_FAILED: permission denied');
  });

  it('超时 → WORKTREE_ADD_FAILED（30s 总预算）', async () => {
    vi.useFakeTimers();
    hoisted.handlers.set('git:worktree:add', () => null);
    const promise = provisionWorktree({
      controllerId: 'ctrl-1',
      controller: { worktreeDir: '/data/wt' },
      workspace: { name: 'p', path: '/repo' },
      branchSuffix: 'Alpha/group-shared',
    });
    promise.catch(() => {});
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(promise).rejects.toThrow('WORKTREE_ADD_FAILED: 等待 git worktree add 超时');
    vi.useRealTimers();
  });

  it('回滚：先 git:worktree:remove{force} 成功即止', async () => {
    hoisted.handlers.set('git:worktree:remove', () => ({ success: true }));
    await rollbackProvisionedWorktree({
      controllerId: 'ctrl-1',
      repoPath: '/repo',
      worktreePath: '/data/wt/p/x',
    });
    expect(hoisted.commands.map((command) => command.type)).toEqual(['git:worktree:remove']);
    expect(hoisted.commands[0]).toMatchObject({ force: true, worktreePath: '/data/wt/p/x' });
  });

  it('回滚：git 失败回退 fs:remove-dir；双失败仅 warn', async () => {
    hoisted.handlers.set('git:worktree:remove', () => ({ success: false, error: 'locked' }));
    hoisted.handlers.set('fs:remove-dir', () => ({ success: false, error: 'denied' }));
    await rollbackProvisionedWorktree({
      controllerId: 'ctrl-1',
      worktreePath: '/data/wt/p/x',
    });
    expect(hoisted.commands.map((command) => command.type)).toEqual([
      'git:worktree:remove',
      'fs:remove-dir',
    ]);
    expect(
      hoisted.logs.some((entry) => entry.msg === 'shared worktree cleanup rollback failed'),
    ).toBe(true);
  });
});
