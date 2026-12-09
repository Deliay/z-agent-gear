import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return {
    ...actual,
    realpathSync: vi.fn((path: string) => path),
    existsSync: vi.fn(() => true),
    lstatSync: vi.fn(() => ({ isFile: () => true, size: 10 })),
    readFileSync: vi.fn(() => Buffer.from('hello\n')),
    mkdtempSync: vi.fn(() => '/tmp/zag-git-test'),
    rmSync: vi.fn(),
  };
});

import { execFile } from 'child_process';
import { GitHandler, GIT_EMPTY_TREE, GIT_DIFF_MAX_BYTES } from './git-handler.js';
import { createTestLogger, type TestLogger } from './observability/testing.js';

type ExecCallback = (err: Error | null, stdout: string, stderr: string) => void;

interface FakeResult {
  stdout?: string;
  stderr?: string;
  error?: Error;
}

function installGit(handler: (args: string[]) => FakeResult): void {
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    args: string[],
    _opts: unknown,
    cb: ExecCallback,
  ) => {
    const result = handler(args);
    if (result.error) cb(result.error, result.stdout ?? '', result.stderr ?? '');
    else cb(null, result.stdout ?? '', result.stderr ?? '');
    return {} as never;
  }) as never);
}

function argsOf(callIndex = -1): string[] {
  const calls = vi.mocked(execFile).mock.calls;
  const call = calls.at(callIndex) as unknown as [string, string[], unknown, unknown];
  return call[1];
}

function callsWithArgs(fragment: string): string[][] {
  return vi
    .mocked(execFile)
    .mock.calls.map((call) => (call as unknown as [string, string[]])[1])
    .filter((args) => args?.some((arg) => arg.includes(fragment)));
}

describe('GitHandler', () => {
  let handler: GitHandler;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    testLog = createTestLogger('git-handler');
    handler = new GitHandler(testLog.logger);
  });

  describe('check / init（execFile 参数数组）', () => {
    it('check 返回仓库、分支与 topLevel', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--git-dir') return { stdout: '.git\n' };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'main\n' };
        if (args[0] === 'branch') return { stdout: 'main\ndevelop\n' };
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        return {};
      });

      const result = await handler.check('/repo');
      expect(result).toMatchObject({
        isGitRepo: true,
        currentBranch: 'main',
        branches: ['main', 'develop'],
        defaultBranch: 'main',
        topLevel: '/repo',
      });
      expect(vi.mocked(execFile).mock.calls[0][0]).toBe('git');
    });

    it('非 Git 仓库返回 isGitRepo=false', async () => {
      installGit(() => ({ error: new Error('fatal: not a git repository') }));
      const result = await handler.check('/tmp');
      expect(result.isGitRepo).toBe(false);
    });

    it('init 使用 argv 而非 shell 拼接', async () => {
      installGit(() => ({}));
      const result = await handler.init('/repo');
      expect(result.success).toBe(true);
      expect(argsOf(0)).toEqual(['init']);
      expect(argsOf(1)).toEqual(['branch', '-m', 'main']);
    });
  });

  describe('status（T-GDCH2）', () => {
    it('解析三清单、MM 双分组、rename oldPath、ahead/behind、originUrl', async () => {
      const porcelain = [
        'M  a.ts',
        ' M b.ts',
        'MM c.ts',
        'R  new.ts',
        'old.ts',
        '?? u.ts',
        '',
      ].join('\0');
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'feat/x\n' };
        if (args[0] === 'status') return { stdout: porcelain };
        if (args[0] === 'diff' && args[1] === '--cached') return { stdout: '1\t2\ta.ts\0' };
        if (args[0] === 'diff' && args[1] === '--numstat') return { stdout: '3\t4\tb.ts\0' };
        if (args[0] === 'rev-parse' && args[1] === '--verify') return { stdout: 'main\n' };
        if (args[0] === 'rev-list') return { stdout: '1\t2\n' };
        if (args[0] === 'remote') return { stdout: 'git@github.com:Owner/Repo.git\n' };
        if (args[0] === 'ls-remote') return { stdout: 'abc\trefs/heads/feat/x\n' };
        if (args[0] === 'rev-parse' && args.includes('@{u}')) return { stdout: 'origin/feat/x\n' };
        return {};
      });

      const result = await handler.status('/repo', 'main');
      expect(result.isClean).toBe(false);
      expect(result.isGitRepo).toBe(true);
      expect(result.currentBranch).toBe('feat/x');
      expect(result.ahead).toBe(2);
      expect(result.behind).toBe(1);
      expect(result.originUrl).toBe('git@github.com:Owner/Repo.git');
      expect(result.hasUpstream).toBe(true);
      // 有 upstream 时不探测远端分支（热路径零额外网络）
      expect(result.hasRemoteBranch).toBeUndefined();
      expect(callsWithArgs('ls-remote').length).toBe(0);
      expect(result.staged?.map((entry) => entry.path)).toEqual(['a.ts', 'c.ts', 'new.ts']);
      expect(result.staged?.find((entry) => entry.path === 'new.ts')?.oldPath).toBe('old.ts');
      expect(result.unstaged?.map((entry) => entry.path)).toEqual(['b.ts', 'c.ts']);
      expect(result.untracked?.map((entry) => entry.path)).toEqual(['u.ts']);
    });

    it('非 Git 目录返回 isGitRepo=false 与空清单', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse') return { error: new Error('not a git repository') };
        return {};
      });
      const result = await handler.status('/tmp');
      expect(result.isGitRepo).toBe(false);
      expect(result.isClean).toBe(true);
      expect(result.staged).toEqual([]);
      expect(result.unstaged).toEqual([]);
      expect(result.untracked).toEqual([]);
    });

    it('无 upstream 时才探测远端分支；ls-remote 失败按未知（null）放行', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args.includes('@{u}')) return { error: new Error('no upstream') };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'feat/x\n' };
        if (args[0] === 'status') return { stdout: '' };
        if (args[0] === 'ls-remote') return { stdout: 'abc\trefs/heads/feat/x\n' };
        return {};
      });
      const found = await handler.status('/repo');
      expect(found.hasUpstream).toBe(false);
      expect(found.hasRemoteBranch).toBe(true);
      expect(callsWithArgs('ls-remote').length).toBe(1);

      vi.clearAllMocks();
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args.includes('@{u}')) return { error: new Error('no upstream') };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'feat/x\n' };
        if (args[0] === 'status') return { stdout: '' };
        if (args[0] === 'ls-remote') return { error: new Error('network unreachable') };
        return {};
      });
      const unknown = await handler.status('/repo');
      expect(unknown.hasRemoteBranch).toBeNull();
    });

    it('status 对 untracked 做二进制探测（binary:true）', async () => {
      const { readFileSync } = await import('fs');
      vi.mocked(readFileSync).mockReturnValueOnce(Buffer.from([0, 1, 2]));
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'feat/x\n' };
        if (args[0] === 'status') return { stdout: '?? bin.dat\0' };
        if (args[0] === 'rev-parse' && args.includes('@{u}')) return { error: new Error('no upstream') };
        return {};
      });
      const result = await handler.status('/repo');
      expect(result.untracked?.[0]).toMatchObject({ path: 'bin.dat', binary: true });
    });
  });

  describe('diff（T-GDCH3/4）', () => {
    function workingTreeGit(overrides: (args: string[]) => FakeResult | undefined = () => undefined) {
      installGit((args) => {
        const override = overrides(args);
        if (override) return override;
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args[1] === '--verify') return { stdout: 'HEAD\n' };
        if (args[0] === 'diff' && args[1] === '--numstat') return { stdout: '2\t1\tsrc/a.ts\0' };
        if (args[0] === 'diff' && args[1] === '--name-status') return { stdout: 'M\0src/a.ts\0' };
        if (args[0] === 'diff') return { stdout: '@@ -1 +1 @@\n-a\n+b\n' };
        if (args[0] === 'ls-files') return { stdout: 'new.txt\0' };
        return {};
      });
    }

    it('WORKING_TREE 合并暂存+未暂存并并入 untracked', async () => {
      workingTreeGit();
      const result = await handler.diff('/repo', { scope: 'WORKING_TREE' });
      expect(result.files.map((file) => [file.path, file.changeType])).toEqual([
        ['src/a.ts', 'modified'],
        ['new.txt', 'untracked'],
      ]);
      expect(result.truncated).toBe(false);
    });

    it('WORKING_TREE unborn HEAD 退化为空树对比', async () => {
      workingTreeGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--verify') return { error: new Error('unknown revision') };
        return undefined;
      });
      await handler.diff('/repo', { scope: 'WORKING_TREE' });
      const diffArgs = callsWithArgs('--numstat')[0];
      expect(diffArgs).toContain(GIT_EMPTY_TREE);
    });

    it('VS_BASE 使用两步 merge-base → diff', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args[1] === '--verify') return { stdout: 'main\n' };
        if (args[0] === 'merge-base') return { stdout: 'mb123\n' };
        if (args[0] === 'diff' && args[1] === '--numstat') return { stdout: '1\t1\ta.ts\0' };
        if (args[0] === 'diff' && args[1] === '--name-status') return { stdout: 'M\0a.ts\0' };
        return {};
      });
      const result = await handler.diff('/repo', { scope: 'VS_BASE', baseBranch: 'main' });
      expect(result.files.map((file) => file.path)).toEqual(['a.ts']);
      expect(result.baseBranch).toBe('main');
      expect(callsWithArgs('merge-base').length).toBe(1);
      expect(callsWithArgs('mb123').some((args) => args.includes('HEAD'))).toBe(true);
    });

    it('VS_BASE 无法解析基准分支返回 BASE_REF_NOT_FOUND', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args[1] === '--verify') return { error: new Error('unknown revision') };
        return {};
      });
      const result = await handler.diff('/repo', { scope: 'VS_BASE', baseBranch: 'main' });
      expect(result.code).toBe('BASE_REF_NOT_FOUND');
    });

    it('危险 baseBranch 形态（选项注入）直接拒绝，不执行 git 命令', async () => {
      workingTreeGit();
      const optionInjection = await handler.diff('/repo', {
        scope: 'VS_BASE',
        baseBranch: '--output=/tmp/x',
      });
      expect(optionInjection.code).toBe('VALIDATION_ERROR');
      const whitespace = await handler.diff('/repo', {
        scope: 'VS_BASE',
        baseBranch: 'feat x',
      });
      expect(whitespace.code).toBe('VALIDATION_ERROR');
      expect(vi.mocked(execFile)).not.toHaveBeenCalled();
    });

    it('untracked 单文件走 git diff --no-index 生成合法 patch', async () => {
      workingTreeGit();
      const result = await handler.diff('/repo', {
        scope: 'WORKING_TREE',
        filePath: 'new.txt',
      });
      expect(result.patch).toContain('@@');
      expect(callsWithArgs('--no-index').length).toBe(1);
    });

    it('单文件 patch 超过 512KB 截断并标注 sizeBytes', async () => {
      const bigPatch = 'x'.repeat(GIT_DIFF_MAX_BYTES + 100);
      workingTreeGit((args) => {
        if (args[0] === 'diff' && !args.includes('--numstat') && !args.includes('--name-status')) {
          return { stdout: bigPatch };
        }
        return undefined;
      });
      const result = await handler.diff('/repo', { scope: 'WORKING_TREE', filePath: 'src/a.ts' });
      expect(result.truncated).toBe(true);
      expect(result.sizeBytes).toBeGreaterThan(GIT_DIFF_MAX_BYTES);
      expect(result.patch?.length).toBeLessThanOrEqual(GIT_DIFF_MAX_BYTES);
    });

    it('二进制 numstat 归一 binary=true 且增删为 null', async () => {
      workingTreeGit((args) => {
        if (args[0] === 'diff' && args[1] === '--numstat') return { stdout: '-\t-\timg.png\0' };
        if (args[0] === 'diff' && args[1] === '--name-status') return { stdout: 'M\0img.png\0' };
        return undefined;
      });
      const result = await handler.diff('/repo', { scope: 'WORKING_TREE' });
      const entry = result.files.find((file) => file.path === 'img.png');
      expect(entry?.binary).toBe(true);
      expect(entry?.additions).toBeNull();
      expect(entry?.deletions).toBeNull();
    });
  });

  describe('stage（T-GDCH5）', () => {
    beforeEach(() => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        return {};
      });
    });

    it('git add -- <paths> 作为独立 argv', async () => {
      const result = await handler.stage('/repo', ['src/a.ts', 'src/b.ts'], true);
      expect(result.success).toBe(true);
      const addArgs = callsWithArgs('add')[0];
      expect(addArgs).toEqual(['add', '--', 'src/a.ts', 'src/b.ts']);
    });

    it('staged=false 执行 git reset --', async () => {
      const result = await handler.stage('/repo', ['src/a.ts'], false);
      expect(result.success).toBe(true);
      expect(callsWithArgs('reset')[0]).toEqual(['reset', '--', 'src/a.ts']);
    });

    it('拒绝绝对路径与 .. 越界（不执行 git add）', async () => {
      expect((await handler.stage('/repo', ['../etc/passwd'], true)).code).toBe('PATH_OUT_OF_BOUNDS');
      expect((await handler.stage('/repo', ['/abs/path'], true)).code).toBe('PATH_OUT_OF_BOUNDS');
      expect(callsWithArgs('add').length).toBe(0);
    });
  });

  describe('commit（T-GDCH1/6）', () => {
    it('message 注入载荷作为单个 argv，永不进 shell', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args.includes('commit')) return { stdout: '[feat/x abc1234] feat: x\n' };
        return {};
      });
      const message = 'feat: x"; rm -rf / $(whoami) `id`';
      await handler.commit('/repo', { message, stageAll: false });

      const commitArgs = callsWithArgs('commit').find((args) => args.includes('-m'))!;
      expect(commitArgs.at(-1)).toBe(message);
      expect(commitArgs).toContain('-m');
      expect(vi.mocked(execFile).mock.calls.some((call) => (call[2] as { shell?: boolean })?.shell === true)).toBe(false);
    });

    it('committer 注入 env、trailer 与 -c 覆盖（UNSET 不误加）', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args.includes('commit')) return { stdout: '[feat/x abc1234] feat: x\n' };
        return {};
      });
      await handler.commit('/repo', {
        message: 'feat: x',
        committer: {
          name: 'Alice',
          email: 'alice@example.com',
          coAuthorName: 'z-agent-gear[bot]',
          coAuthorEmail: '1+bot@users.noreply.github.com',
        },
      });

      const commitCall = vi
        .mocked(execFile)
        .mock.calls.find((call) => (call[1] as string[]).includes('commit')) as unknown as [
        string,
        string[],
        { env: NodeJS.ProcessEnv },
      ];
      expect(commitCall[2].env.GIT_AUTHOR_NAME).toBe('Alice');
      expect(commitCall[2].env.GIT_COMMITTER_EMAIL).toBe('alice@example.com');
      expect(commitCall[1]).toContain('zag.coAuthorName=z-agent-gear[bot]');
      expect(commitCall[1].at(-1)).toContain('Co-authored-by: z-agent-gear[bot]');

      vi.clearAllMocks();
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args.includes('commit')) return { stdout: '[feat/x abc1234] feat: x\n' };
        return {};
      });
      await handler.commit('/repo', { message: 'feat: x' });
      const plain = callsWithArgs('commit').find((args) => args.includes('-m'))!;
      expect(plain).toContain('zag.coAuthorName=');
      expect(plain.at(-1)).not.toContain('Co-authored-by:');
    });

    it('空提交归一 NOTHING_TO_COMMIT', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args.includes('commit')) {
          return { error: new Error('nothing to commit, working tree clean') };
        }
        return {};
      });
      const result = await handler.commit('/repo', { message: 'feat: x' });
      expect(result.success).toBe(false);
      expect(result.code).toBe('NOTHING_TO_COMMIT');
    });

    it('commitHash 从提交输出解析', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args.includes('commit')) return { stdout: '[feat/x abcdef1] feat: x\n' };
        return {};
      });
      const result = await handler.commit('/repo', { message: 'feat: x' });
      expect(result.commitHash).toBe('abcdef1');
    });
  });

  describe('push（T-GDCH7）', () => {
    it('默认分支强推防御触发 PUSH_DEFAULT_BRANCH_BLOCKED', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'main\n' };
        return {};
      });
      const result = await handler.push('/repo', { branch: 'main', force: true } as never);
      expect(result.code).toBe('PUSH_DEFAULT_BRANCH_BLOCKED');
    });

    it('detached HEAD 拒绝推送，不创建远端 HEAD 分支', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'HEAD\n' };
        return {};
      });
      const result = await handler.push('/repo', {});
      expect(result).toMatchObject({ success: false, code: 'PR_DETACHED_HEAD' });
      expect(callsWithArgs('push').length).toBe(0);
    });

    it('普通推送不携带 --force，非快进归一错误码', async () => {
      installGit((args) => {
        if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { stdout: '/repo\n' };
        if (args[0] === 'rev-parse' && args.includes('@{u}')) return { error: new Error('no upstream') };
        if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'feat/x\n' };
        if (args[0] === 'push') return { error: new Error('! [rejected] non-fast-forward') };
        return {};
      });
      const result = await handler.push('/repo', {});
      expect(result.code).toBe('PUSH_REJECTED_NON_FAST_FORWARD');
      expect(callsWithArgs('push')[0]).not.toContain('--force');
      expect(callsWithArgs('push')[0]).toContain('--set-upstream');
    });
  });

  describe('prFallback（T-GDCH8）', () => {
    it('gh pr create 解析 URL 与编号', async () => {
      installGit((args) => {
        if (args[0] === 'pr' && args[1] === 'create') {
          return { stdout: 'https://github.com/owner/repo/pull/42\n' };
        }
        return {};
      });
      const result = await handler.prFallback('/repo', { action: 'create', title: 'feat: x' });
      expect(result.success).toBe(true);
      expect(result.number).toBe(42);
      expect(callsWithArgs('create')[0]).toEqual([
        'pr',
        'create',
        '--title',
        'feat: x',
        '--body',
        '',
      ]);
    });

    it('gh pr view --json 返回 title/state/draft/base/head 事实', async () => {
      installGit((args) => {
        if (args[0] === 'pr' && args[1] === 'view') {
          return {
            stdout: JSON.stringify({
              number: 7,
              url: 'https://github.com/owner/repo/pull/7',
              title: 'feat: x',
              state: 'MERGED',
              isDraft: false,
              baseRefName: 'main',
              headRefName: 'feat/x',
            }),
          };
        }
        return {};
      });
      const result = await handler.prFallback('/repo', { action: 'view' });
      expect(result).toMatchObject({
        success: true,
        existed: true,
        number: 7,
        title: 'feat: x',
        state: 'MERGED',
        draft: false,
        baseBranch: 'main',
        headBranch: 'feat/x',
      });
    });

    it('gh 不可用归一 GH_UNAVAILABLE', async () => {
      installGit(() => ({ error: new Error('spawn gh ENOENT') }));
      const result = await handler.prFallback('/repo', { action: 'view' });
      expect(result.code).toBe('GH_UNAVAILABLE');
    });
  });
});
