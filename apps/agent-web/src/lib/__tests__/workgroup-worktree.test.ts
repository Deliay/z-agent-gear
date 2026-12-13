import { describe, expect, it } from 'vitest';
import {
  countDestroyableWorktrees,
  memberWorktreeModeLabel,
  sharedWorktreeDestroySummary,
  worktreeDestroySummary,
  worktreeModeLabel,
  worktreeScopeLabel,
} from '../workgroup-worktree';

describe('worktreeDestroySummary（T-WGWT-WEB6）', () => {
  it('基础文案展示成功 / 失败数量', () => {
    expect(
      worktreeDestroySummary({
        destroyed: 2,
        failed: 0,
        skipped: 0,
        rejected: 0,
        results: [],
        shared: null,
      }),
    ).toBe('已清理 2 个，失败 0 个');
  });

  it('越界拒绝与幂等跳过非零时追加说明（不隐藏安全信号）', () => {
    expect(
      worktreeDestroySummary({
        destroyed: 1,
        failed: 1,
        skipped: 2,
        rejected: 1,
        results: [],
        shared: null,
      }),
    ).toBe('已清理 1 个，失败 1 个，越界拒绝 1 个，跳过 2 个');
  });

  it('批量统计已包含共享项，不再重复累加', () => {
    expect(
      worktreeDestroySummary({
        destroyed: 2,
        failed: 0,
        skipped: 0,
        rejected: 0,
        results: [],
        shared: { success: true, skipped: false, rejected: false, error: null },
      }),
    ).toBe('已清理 2 个，失败 0 个');
  });
});

describe('workgroup worktree labels（T-WGWTM-WEB1）', () => {
  it('组级三态标签与存量默认', () => {
    expect(worktreeModeLabel('NONE')).toBe('不建 Worktree');
    expect(worktreeModeLabel('GROUP_SHARED')).toBe('工作组共享 Worktree');
    expect(worktreeModeLabel('PER_MEMBER')).toBe('每个成员独立 Worktree');
    expect(worktreeModeLabel(null)).toBe('每个成员独立 Worktree');
  });

  it('成员覆盖请求与生效范围标签', () => {
    expect(memberWorktreeModeLabel('INHERIT')).toBe('跟随组默认');
    expect(memberWorktreeModeLabel('ISOLATED')).toBe('独立副本');
    expect(memberWorktreeModeLabel('WORKSPACE')).toBe('直接工作区');
    expect(worktreeScopeLabel('GROUP_SHARED')).toBe('组共享');
    expect(worktreeScopeLabel('MEMBER_ISOLATED')).toBe('成员独立');
    expect(worktreeScopeLabel(null)).toBe('直接工作区');
  });

  it('可销毁计数只含 NONE / FAILED，排除 REMOVED / PENDING，并含共享行', () => {
    const rows = [
      { cleanupState: 'NONE' as const },
      { cleanupState: 'FAILED' as const },
      { cleanupState: 'REMOVED' as const },
      { cleanupState: 'PENDING' as const },
    ];
    expect(countDestroyableWorktrees(rows)).toBe(2);
    expect(
      countDestroyableWorktrees(rows, {
        worktreePath: '/w',
        worktreeBranch: 'b',
        activeSessionCount: 0,
        cleanupState: 'NONE',
        cleanupError: null,
        cleanupAttemptedAt: null,
        removedAt: null,
      }),
    ).toBe(3);
    expect(
      countDestroyableWorktrees(rows, {
        worktreePath: '/w',
        worktreeBranch: 'b',
        activeSessionCount: 0,
        cleanupState: 'PENDING',
        cleanupError: null,
        cleanupAttemptedAt: null,
        removedAt: null,
      }),
    ).toBe(2);
    expect(countDestroyableWorktrees([])).toBe(0);
  });
});

describe('sharedWorktreeDestroySummary（T-WGWTM-WEB4）', () => {
  it('成功 / 跳过 / 越界 / 失败文案区分', () => {
    expect(
      sharedWorktreeDestroySummary({ success: true, skipped: false, rejected: false, error: null }),
    ).toBe('工作组共享副本已清理');
    expect(
      sharedWorktreeDestroySummary({ success: false, skipped: true, rejected: false, error: null }),
    ).toBe('工作组共享副本无需清理（已跳过）');
    expect(
      sharedWorktreeDestroySummary({
        success: false,
        skipped: false,
        rejected: true,
        error: 'out of scope',
      }),
    ).toBe('工作组共享副本路径越界，已拒绝，请人工核对登记路径');
    expect(
      sharedWorktreeDestroySummary({
        success: false,
        skipped: false,
        rejected: false,
        error: 'controller offline',
      }),
    ).toBe('工作组共享副本清理失败：controller offline');
  });
});
