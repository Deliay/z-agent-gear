import { describe, expect, it } from 'vitest';
import { worktreeDestroySummary } from '../workgroup-worktree';

describe('worktreeDestroySummary（T-WGWT-WEB6）', () => {
  it('基础文案展示成功 / 失败数量', () => {
    expect(
      worktreeDestroySummary({ destroyed: 2, failed: 0, skipped: 0, rejected: 0, results: [] }),
    ).toBe('已清理 2 个，失败 0 个');
  });

  it('越界拒绝与幂等跳过非零时追加说明（不隐藏安全信号）', () => {
    expect(
      worktreeDestroySummary({ destroyed: 1, failed: 1, skipped: 2, rejected: 1, results: [] }),
    ).toBe('已清理 1 个，失败 1 个，越界拒绝 1 个，跳过 2 个');
  });
});
