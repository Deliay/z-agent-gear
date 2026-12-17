import { describe, expect, it } from 'vitest';
import {
  countDestroyableWorktrees,
  hasInFlightPending,
  isPendingRetryable,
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
    expect(memberWorktreeModeLabel('WORKING_DIRECTORY')).toBe('直接工作目录');
    expect(memberWorktreeModeLabel('WORKSPACE')).toBe('直接工作目录');
    expect(worktreeScopeLabel('GROUP_SHARED')).toBe('组共享');
    expect(worktreeScopeLabel('MEMBER_ISOLATED')).toBe('成员独立');
    expect(worktreeScopeLabel(null)).toBe('直接工作目录');
  });

});

describe('cleanupRetryable 与双判据（T-WGSTB-WEB2）', () => {
  it('可销毁计数按 cleanupRetryable：NONE / FAILED / 超租约 PENDING 计入，租约内 PENDING / REMOVED 排除', () => {
    const rows = [
      { cleanupState: 'NONE' as const, cleanupRetryable: true },
      { cleanupState: 'FAILED' as const, cleanupRetryable: true },
      { cleanupState: 'PENDING' as const, cleanupRetryable: true },
      { cleanupState: 'PENDING' as const, cleanupRetryable: false },
      { cleanupState: 'REMOVED' as const, cleanupRetryable: false },
    ];
    expect(countDestroyableWorktrees(rows)).toBe(3);
    expect(countDestroyableWorktrees([])).toBe(0);
  });

  it('组共享行同口径计入', () => {
    const retryableShared = {
      worktreePath: '/w',
      worktreeBranch: 'b',
      activeSessionCount: 0,
      cleanupState: 'PENDING' as const,
      cleanupError: null,
      cleanupAttemptedAt: null,
      removedAt: null,
      cleanupRetryable: true,
    };
    expect(countDestroyableWorktrees([], retryableShared)).toBe(1);
    expect(
      countDestroyableWorktrees([], { ...retryableShared, cleanupRetryable: false }),
    ).toBe(0);
  });

  it('excludeKinds 按成员类型排除编排者独立副本（ACTIVE 组批量入口）', () => {
    const rows = [
      { kind: 'ORCHESTRATOR' as const, cleanupState: 'NONE' as const, cleanupRetryable: true },
      { kind: 'MEMBER' as const, cleanupState: 'NONE' as const, cleanupRetryable: true },
    ];
    expect(countDestroyableWorktrees(rows)).toBe(2);
    expect(countDestroyableWorktrees(rows, null, { excludeKinds: ['ORCHESTRATOR'] })).toBe(1);
    expect(countDestroyableWorktrees(rows, null, { excludeKinds: [] })).toBe(2);
  });

  it('cleanupRetryable 缺字段时按不可销毁 / 非在飞处理（避免无限轮询）', () => {
    const legacyRow = { cleanupState: 'PENDING' as const };
    expect(hasInFlightPending([legacyRow])).toBe(false);
    expect(isPendingRetryable(legacyRow)).toBe(false);
    expect(countDestroyableWorktrees([legacyRow])).toBe(0);
  });

  it('双判据互斥：在飞 PENDING 只触发轮询，超租约 PENDING 只展示可重试', () => {
    const inFlight = { cleanupState: 'PENDING' as const, cleanupRetryable: false };
    const retryable = { cleanupState: 'PENDING' as const, cleanupRetryable: true };

    expect(hasInFlightPending([inFlight])).toBe(true);
    expect(isPendingRetryable(inFlight)).toBe(false);

    expect(hasInFlightPending([retryable])).toBe(false);
    expect(isPendingRetryable(retryable)).toBe(true);

    // 同一行不得同时为真
    expect(hasInFlightPending([retryable]) && isPendingRetryable(retryable)).toBe(false);
    expect(hasInFlightPending([inFlight]) && isPendingRetryable(inFlight)).toBe(false);
  });

  it('共享行参与在飞轮询与可重试判定', () => {
    const shared = { cleanupState: 'PENDING' as const, cleanupRetryable: false };
    expect(hasInFlightPending([], shared)).toBe(true);
    expect(isPendingRetryable(shared)).toBe(false);
    expect(hasInFlightPending([], { ...shared, cleanupRetryable: true })).toBe(false);
    expect(isPendingRetryable({ ...shared, cleanupRetryable: true })).toBe(true);
  });

  it('非 PENDING 行不进入任一判据', () => {
    expect(hasInFlightPending([{ cleanupState: 'NONE', cleanupRetryable: true }])).toBe(false);
    expect(isPendingRetryable({ cleanupState: 'FAILED', cleanupRetryable: true })).toBe(false);
    expect(isPendingRetryable(null)).toBe(false);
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
