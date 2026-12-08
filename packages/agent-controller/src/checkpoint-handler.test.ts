import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, unlinkSync, readFileSync, truncateSync, existsSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CheckpointHandler } from './checkpoint-handler.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  }).trim();
}

function setupRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zag-ck-test-'));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'test']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  writeFileSync(join(dir, 'tracked.txt'), 'base\n');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
}

describe('CheckpointHandler（T-CKH1~7）', () => {
  let repo: string;
  let handler: CheckpointHandler;

  beforeEach(() => {
    repo = setupRepo();
    handler = new CheckpointHandler();
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('T-CKH1 零污染捕获：status/暂存区/HEAD/log 逐字不变，untracked 纳入快照', async () => {
    writeFileSync(join(repo, 'tracked.txt'), 'changed\n');
    writeFileSync(join(repo, 'untracked.txt'), 'new\n');
    const before = {
      status: git(repo, ['status', '--porcelain']),
      cached: git(repo, ['diff', '--cached']),
      head: git(repo, ['rev-parse', 'HEAD']),
      log: git(repo, ['log', '--oneline']),
    };

    const captured = await handler.capture(repo, 'sess-1', 'msg-1');

    expect(captured).not.toBeNull();
    expect(captured!.turnSeq).toBe(1);
    expect(captured!.partial).toBe(false);
    expect(git(repo, ['status', '--porcelain'])).toBe(before.status);
    expect(git(repo, ['diff', '--cached'])).toBe(before.cached);
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(before.head);
    expect(git(repo, ['log', '--oneline'])).toBe(before.log);
    const treePaths = git(repo, ['ls-tree', '-r', '--name-only', captured!.treeSha]).split('\n');
    expect(treePaths).toContain('untracked.txt');
    expect(treePaths).toContain('tracked.txt');
  });

  it('T-CKH1b 非 Git 目录静默跳过', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'zag-nongit-'));
    try {
      await expect(handler.capture(plain, 'sess-1')).resolves.toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('T-CKH2 大文件跳过 + partial + trailer 全量清单往返', async () => {
    const big = join(repo, 'big.bin');
    writeFileSync(big, '');
    truncateSync(big, 51 * 1024 * 1024);
    writeFileSync(join(repo, 'small.txt'), 'small\n');

    const captured = await handler.capture(repo, 'sess-1');
    expect(captured).not.toBeNull();
    expect(captured!.partial).toBe(true);
    expect(captured!.skippedPaths).toContain('big.bin');

    const body = git(repo, ['cat-file', 'commit', captured!.commitSha]);
    expect(body).toContain('zag-skipped: big.bin');
  });

  it('T-CKH3 预览：当前磁盘（含 untracked）→ 目标快照的净差异', async () => {
    writeFileSync(join(repo, 'removed-later.txt'), 'kept in snapshot\n');
    const target = await handler.capture(repo, 'sess-1');
    expect(target).not.toBeNull();
    // 当前磁盘：修改 tracked、新增 untracked、删除快照内文件、提交新文件
    writeFileSync(join(repo, 'tracked.txt'), 'modified\n');
    writeFileSync(join(repo, 'untracked-later.txt'), 'new\n');
    unlinkSync(join(repo, 'removed-later.txt'));
    writeFileSync(join(repo, 'docs.txt'), 'doc\n');
    git(repo, ['add', 'docs.txt']);
    git(repo, ['commit', '-m', 'docs']);

    const preview = await handler.preview(repo, target!.treeSha, target!.commitSha, target!.baseHeadSha);
    const map = new Map(preview.files.map((file) => [file.path, file.changeType]));
    // 语义：当前磁盘 → 目标快照（将发生的还原动作）
    expect(map.get('tracked.txt')).toBe('modified');
    expect(map.get('untracked-later.txt')).toBe('deleted');
    expect(map.get('docs.txt')).toBe('deleted');
    expect(map.get('removed-later.txt')).toBe('added');
    expect(preview.modifiedCount).toBe(1);
    expect(preview.addedCount).toBe(1);
    expect(preview.deletedCount).toBe(2);
    expect(preview.headAdvanced).toBe(true);
    expect(preview.commitsSince).toBe(1);
  });

  it('T-CKH4 五步还原：文件准确还原、untracked 清理、索引回 HEAD、HEAD 不动', async () => {
    writeFileSync(join(repo, 'tracked.txt'), 'snapshot\n');
    writeFileSync(join(repo, 'snapshot-only.txt'), 'only\n');
    const target = await handler.capture(repo, 'sess-1');
    expect(target).not.toBeNull();
    const headBefore = git(repo, ['rev-parse', 'HEAD']);

    // 快照后变更：修改、删除、新增 tracked、新增 untracked
    writeFileSync(join(repo, 'tracked.txt'), 'later\n');
    unlinkSync(join(repo, 'snapshot-only.txt'));
    writeFileSync(join(repo, 'later-added.txt'), 'later\n');
    git(repo, ['add', 'later-added.txt']);
    git(repo, ['commit', '-m', 'later']);
    const headAfterCommit = git(repo, ['rev-parse', 'HEAD']);

    const result = await handler.revert(repo, 'sess-1', target!.treeSha, target!.commitSha);
    expect(result.success).toBe(true);
    expect(result.preRevert).toBeTruthy();
    expect(readFileSync(join(repo, 'tracked.txt'), 'utf8')).toBe('snapshot\n');
    expect(readFileSync(join(repo, 'snapshot-only.txt'), 'utf8')).toBe('only\n');
    expect(existsSync(join(repo, 'later-added.txt'))).toBe(false);
    expect(git(repo, ['diff', '--cached'])).toBe('');
    // 从不移动 HEAD / 不回退提交
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(headAfterCommit);
    expect(headAfterCommit).not.toBe(headBefore);
  });

  it('T-CKH4b skipPreRevert：兜底/undo 复用不再生 pre-revert ref', async () => {
    writeFileSync(join(repo, 'tracked.txt'), 'target\n');
    const target = await handler.capture(repo, 'sess-1');
    writeFileSync(join(repo, 'tracked.txt'), 'later\n');

    const result = await handler.revert(repo, 'sess-1', target!.treeSha, target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(result.preRevert).toBeUndefined();
    const refs = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/zag/checkpoints/sess-1/']);
    expect(refs.split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('T-CKH4d skipPreRevert 中途失败：恢复到调用前磁盘内容', async () => {
    writeFileSync(join(repo, 'tracked.txt'), 'snapshot\n');
    const target = await handler.capture(repo, 'sess-origin');
    writeFileSync(join(repo, 'tracked.txt'), 'caller-origin\n');
    const refsBefore = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/zag/checkpoints/sess-origin/']);

    const result = await handler.revert(repo, 'sess-origin', 'deadbeefdeadbeef', target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(false);
    expect(readFileSync(join(repo, 'tracked.txt'), 'utf8')).toBe('caller-origin\n');
    const refsAfter = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/zag/checkpoints/sess-origin/']);
    expect(refsAfter).toBe(refsBefore);
  });

  it('T-CKH6c 符号链接逃逸：清理 untracked 不得删除仓库外目标', async () => {
    const outsideDir = mkdtempSync(join(tmpdir(), 'zag-symlink-outside-'));
    const outsideFile = join(outsideDir, 'secret.txt');
    writeFileSync(outsideFile, 'secret\n');
    const target = await handler.capture(repo, 'sess-symlink');
    try {
      symlinkSync(outsideDir, join(repo, 'evil-link'), 'dir');
      symlinkSync(outsideFile, join(repo, 'evil-file'), 'file');

      const preview = await handler.preview(repo, target!.treeSha, target!.commitSha, target!.baseHeadSha);
      expect(preview.files.some((file) => file.path === 'evil-link' || file.path === 'evil-file')).toBe(true);

      const result = await handler.revert(repo, 'sess-symlink', target!.treeSha, target!.commitSha, {
        skipPreRevert: true,
      });
      expect(result.success).toBe(true);
      expect(existsSync(outsideFile)).toBe(true);
      expect(readFileSync(outsideFile, 'utf8')).toBe('secret\n');
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('T-CKH5 skippedPaths 排除：被跳过文件还原后原样保留', async () => {
    const big = join(repo, 'big.bin');
    writeFileSync(big, '');
    truncateSync(big, 51 * 1024 * 1024);
    const target = await handler.capture(repo, 'sess-1');
    expect(target!.partial).toBe(true);

    const sizeBefore = readFileSync(big).length;
    const result = await handler.revert(repo, 'sess-1', target!.treeSha, target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(existsSync(big)).toBe(true);
    expect(readFileSync(big).length).toBe(sizeBefore);
  });

  it('T-CKH7 prune：keep 上限、preserveTurnSeqs 保留、keep=0 全清', async () => {
    writeFileSync(join(repo, 'tracked.txt'), 'turn1\n');
    const one = await handler.capture(repo, 'sess-1');
    writeFileSync(join(repo, 'tracked.txt'), 'turn2\n');
    const two = await handler.capture(repo, 'sess-1');
    writeFileSync(join(repo, 'tracked.txt'), 'turn3\n');
    const three = await handler.capture(repo, 'sess-1');
    expect([one!.turnSeq, two!.turnSeq, three!.turnSeq]).toEqual([1, 2, 3]);

    const pruned = await handler.prune(repo, 'sess-1', 1, [one!.turnSeq]);
    expect(pruned.success).toBe(true);
    let refs = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/zag/checkpoints/sess-1/'])
      .split('\n')
      .filter(Boolean);
    // keep=1 保留最新；preserve turn1 亦保留
    expect(refs).toHaveLength(2);
    expect(refs.some((ref) => ref.endsWith('/3'))).toBe(true);
    expect(refs.some((ref) => ref.endsWith('/1'))).toBe(true);

    const all = await handler.prune(repo, 'sess-1', 0);
    expect(all.success).toBe(true);
    refs = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/zag/checkpoints/sess-1/'])
      .split('\n')
      .filter(Boolean);
    expect(refs).toHaveLength(0);
  });

  it('T-CKH6b 子目录边界：仅还原会话目录内文件，兄弟目录/仓库根改动不被误伤', async () => {
    const boundary = join(repo, 'packages/foo');
    mkdirSync(boundary, { recursive: true });
    writeFileSync(join(boundary, 'a.txt'), 'inside-v1\n');
    writeFileSync(join(repo, 'outside.txt'), 'outside-v1\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'subdir']);

    writeFileSync(join(boundary, 'a.txt'), 'inside-v2\n');
    const target = await handler.capture(boundary, 'sess-sub');
    expect(target).not.toBeNull();

    writeFileSync(join(boundary, 'a.txt'), 'inside-v3\n');
    writeFileSync(join(boundary, 'new.txt'), 'new\n');
    writeFileSync(join(repo, 'outside.txt'), 'outside-v2\n');

    const result = await handler.revert(boundary, 'sess-sub', target!.treeSha, target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(readFileSync(join(boundary, 'a.txt'), 'utf8')).toBe('inside-v2\n');
    expect(existsSync(join(boundary, 'new.txt'))).toBe(false);
    // 边界外改动保持现状
    expect(readFileSync(join(repo, 'outside.txt'), 'utf8')).toBe('outside-v2\n');
  });

  it('T-CKH3b staged rename：捕获/预览不失败，快照树不含旧路径', async () => {
    writeFileSync(join(repo, 'old-name.txt'), 'rename me\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'old file']);
    git(repo, ['mv', 'old-name.txt', 'new-name.txt']);

    const captured = await handler.capture(repo, 'sess-rename');
    expect(captured).not.toBeNull();
    const treePaths = git(repo, ['ls-tree', '-r', '--name-only', captured!.treeSha]).split('\n');
    expect(treePaths).toContain('new-name.txt');
    expect(treePaths).not.toContain('old-name.txt');

    writeFileSync(join(repo, 'new-name.txt'), 'changed\n');
    const preview = await handler.preview(repo, captured!.treeSha, captured!.commitSha, captured!.baseHeadSha);
    expect(preview.files.some((file) => file.path === 'new-name.txt')).toBe(true);

    const result = await handler.revert(repo, 'sess-rename', captured!.treeSha, captured!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(existsSync(join(repo, 'old-name.txt'))).toBe(false);
    expect(readFileSync(join(repo, 'new-name.txt'), 'utf8')).toBe('rename me\n');
  });

  it('T-CKH5b tracked skipped 文件还原后原样保留（不被 HEAD 旧版本覆盖）', async () => {
    const big = join(repo, 'tracked-big.bin');
    writeFileSync(big, 'v1-padding\n');
    truncateSync(big, 51 * 1024 * 1024);
    git(repo, ['add', 'tracked-big.bin']);
    git(repo, ['commit', '-m', 'tracked big v1']);

    // 工作区改为 v3 大文件（触发单文件 >50MB 跳过；HEAD 仍是 v1）
    writeFileSync(big, 'v3-worktree\n');
    truncateSync(big, 51 * 1024 * 1024);
    const captured = await handler.capture(repo, 'sess-big');
    expect(captured).not.toBeNull();
    expect(captured!.partial).toBe(true);
    expect(captured!.skippedPaths).toContain('tracked-big.bin');

    const result = await handler.revert(repo, 'sess-big', captured!.treeSha, captured!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(readFileSync(big).subarray(0, 12).toString()).toBe('v3-worktree\n');
  });

  it('T-CKH1c staged-new：预览显示 deleted 且还原真实删除，计数一致', async () => {
    const target = await handler.capture(repo, 'sess-staged');
    writeFileSync(join(repo, 'staged-new.txt'), 'staged\n');
    git(repo, ['add', 'staged-new.txt']);

    const preview = await handler.preview(repo, target!.treeSha, target!.commitSha, target!.baseHeadSha);
    expect(preview.files).toEqual([{ path: 'staged-new.txt', changeType: 'deleted' }]);

    const result = await handler.revert(repo, 'sess-staged', target!.treeSha, target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(result.revertedFileCount).toBe(preview.files.length);
    expect(existsSync(join(repo, 'staged-new.txt'))).toBe(false);
  });

  it('T-CKH1d staged rename：还原恢复旧路径且新路径不残留', async () => {
    writeFileSync(join(repo, 'old-staged.txt'), 'old\n');
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'old staged']);
    const target = await handler.capture(repo, 'sess-staged-rename');
    git(repo, ['mv', 'old-staged.txt', 'new-staged.txt']);

    const preview = await handler.preview(repo, target!.treeSha, target!.commitSha, target!.baseHeadSha);
    expect(preview.files.map((file) => `${file.changeType}:${file.path}`).sort()).toEqual([
      'added:old-staged.txt',
      'deleted:new-staged.txt',
    ]);

    const result = await handler.revert(repo, 'sess-staged-rename', target!.treeSha, target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(readFileSync(join(repo, 'old-staged.txt'), 'utf8')).toBe('old\n');
    expect(existsSync(join(repo, 'new-staged.txt'))).toBe(false);
  });

  it('T-CKH3c 快照后新增 >50MB untracked 文件：预览可见并被还原删除', async () => {
    const target = await handler.capture(repo, 'sess-big-untracked');
    const big = join(repo, 'post-big.bin');
    writeFileSync(big, 'post\n');
    truncateSync(big, 51 * 1024 * 1024);

    const preview = await handler.preview(repo, target!.treeSha, target!.commitSha, target!.baseHeadSha);
    expect(preview.files).toContainEqual({ path: 'post-big.bin', changeType: 'deleted' });

    const result = await handler.revert(repo, 'sess-big-untracked', target!.treeSha, target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(existsSync(big)).toBe(false);
  });

  it('T-CKH3d 快照中 skipped 的 tracked 大文件不出现在预览、还原不覆盖', async () => {
    const big = join(repo, 'skipped-tracked.bin');
    writeFileSync(big, 'v1\n');
    truncateSync(big, 51 * 1024 * 1024);
    git(repo, ['add', 'skipped-tracked.bin']);
    git(repo, ['commit', '-m', 'big v1']);
    writeFileSync(big, 'v3-worktree\n');
    truncateSync(big, 51 * 1024 * 1024);
    const target = await handler.capture(repo, 'sess-skip-preview');
    expect(target!.skippedPaths).toContain('skipped-tracked.bin');

    const preview = await handler.preview(repo, target!.treeSha, target!.commitSha, target!.baseHeadSha);
    expect(preview.files.some((file) => file.path === 'skipped-tracked.bin')).toBe(false);

    const result = await handler.revert(repo, 'sess-skip-preview', target!.treeSha, target!.commitSha, {
      skipPreRevert: true,
    });
    expect(result.success).toBe(true);
    expect(readFileSync(big).subarray(0, 12).toString()).toBe('v3-worktree\n');
  });

  it('T-CKH4c 子目录失败回退：skipped tracked 大文件保持工作区内容', async () => {
    const boundary = join(repo, 'packages/sub-big');
    mkdirSync(boundary, { recursive: true });
    const big = join(boundary, 'big.bin');
    writeFileSync(big, 'v1\n');
    truncateSync(big, 51 * 1024 * 1024);
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'sub big v1']);
    writeFileSync(big, 'v3-worktree\n');
    truncateSync(big, 51 * 1024 * 1024);

    const target = await handler.capture(boundary, 'sess-sub-fail');
    expect(target!.skippedPaths).toContain('packages/sub-big/big.bin');

    const result = await handler.revert(boundary, 'sess-sub-fail', 'deadbeefdeadbeef', target!.commitSha);
    expect(result.success).toBe(false);
    expect(readFileSync(big).subarray(0, 12).toString()).toBe('v3-worktree\n');
  });

  it('T-CKH6 边界安全：会话路径在仓库外时拒绝还原', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'zag-outside-'));
    try {
      const result = await handler.revert(repo, 'sess-1', 'deadbeef', 'deadbeef');
      expect(result.success).toBe(false);
      await expect(handler.revert(outside, 'sess-1', 'deadbeef', 'deadbeef')).resolves.toMatchObject({
        success: false,
      });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
