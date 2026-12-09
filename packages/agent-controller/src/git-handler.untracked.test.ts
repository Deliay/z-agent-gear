import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { GitHandler } from './git-handler.js';

/**
 * 真实 git 集成（不 mock child_process）：验证 untracked 单文件 patch 是合法 unified diff，
 * 前端 `UnifiedDiffView` 可按 `@@` hunk 头解析。
 */
describe('GitHandler untracked patch（真实 git）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zag-untracked-'));

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('untracked 单文件返回含 hunk 头的 unified diff', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    writeFileSync(join(dir, 'new.txt'), 'line-a\nline-b\n');

    const result = await new GitHandler().diff(dir, {
      scope: 'WORKING_TREE',
      filePath: 'new.txt',
    });

    expect(result.code).toBeUndefined();
    expect(result.patch).toContain('--- /dev/null');
    expect(result.patch).toContain('+++ b/new.txt');
    expect(result.patch).toMatch(/@@ -0,0 \+1,2 @@/);
    expect(result.truncated).toBe(false);
  });

  it('超过 512KB 的 untracked 文件不生成 patch 且 truncated=true', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir }).toString();
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(600 * 1024));

    const result = await new GitHandler().diff(dir, {
      scope: 'WORKING_TREE',
      filePath: 'big.txt',
    });

    expect(result.truncated).toBe(true);
    expect(result.sizeBytes).toBeGreaterThan(512 * 1024);
    expect(result.patch).toBe('');
  });

  it('新目录展开为逐文件（-uall），二进制标记且 diff/stage 可用', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'zag-dir-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd: repo });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
      mkdirSync(join(repo, 'newdir', 'sub'), { recursive: true });
      writeFileSync(join(repo, 'newdir', 'a.txt'), 'hello\n');
      writeFileSync(join(repo, 'newdir', 'sub', 'b.bin'), Buffer.from([0, 1, 2]));

      const handler = new GitHandler();
      const status = await handler.status(repo);
      const paths = status.untracked?.map((entry) => entry.path) ?? [];
      expect(paths).toContain('newdir/a.txt');
      expect(paths).toContain('newdir/sub/b.bin');
      expect(paths.every((path) => !path.endsWith('/'))).toBe(true);
      expect(status.untracked?.find((entry) => entry.path === 'newdir/sub/b.bin')?.binary).toBe(true);
      expect(status.untracked?.find((entry) => entry.path === 'newdir/a.txt')?.binary).toBe(false);

      const patch = await handler.diff(repo, {
        scope: 'WORKING_TREE',
        filePath: 'newdir/a.txt',
      });
      expect(patch.code).toBeUndefined();
      expect(patch.patch).toMatch(/@@ -0,0 \+1(,\d+)? @@/);

      const staged = await handler.stage(repo, ['newdir/a.txt'], true);
      expect(staged.success).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('二进制 untracked 文件不出 patch（binary 标记）', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir }).toString();
    writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 3]));

    const result = await new GitHandler().diff(dir, {
      scope: 'WORKING_TREE',
      filePath: 'bin.dat',
    });

    expect(result.patch).toBe('');
    expect(result.files.find((file) => file.path === 'bin.dat')?.binary).toBe(true);
  });
});
