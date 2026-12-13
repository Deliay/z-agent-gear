import type {
  WorkgroupMemberWorktreeMode,
  WorkgroupSharedWorktreeData,
  WorkgroupSharedWorktreeDestroyResultData,
  WorkgroupWorktreeCleanupState,
  WorkgroupWorktreeDestroyResultData,
  WorkgroupWorktreeScope,
  WorktreeMode,
} from '@/graphql/workgroup';

/**
 * 工作组 Worktree 三态策略 / 成员覆盖的展示文案与计数纯函数（#760）。
 * 标签与计数集中在本模块，禁止在页面内散落字符串映射。
 */

/** 组级策略标签：不建 / 组共享 / 每成员独立（null 按存量默认 PER_MEMBER） */
export function worktreeModeLabel(mode?: WorktreeMode | string | null): string {
  switch (mode) {
    case 'NONE':
      return '不建 Worktree';
    case 'GROUP_SHARED':
      return '工作组共享 Worktree';
    case 'PER_MEMBER':
      return '每个成员独立 Worktree';
    default:
      return '每个成员独立 Worktree';
  }
}

/** 成员覆盖请求标签：跟随组默认 / 独立副本 / 直接工作区 */
export function memberWorktreeModeLabel(mode?: WorkgroupMemberWorktreeMode | string | null): string {
  switch (mode) {
    case 'ISOLATED':
      return '独立副本';
    case 'WORKSPACE':
      return '直接工作区';
    case 'INHERIT':
      return '跟随组默认';
    default:
      return '跟随组默认';
  }
}

/** 生效范围标签：组共享 / 成员独立 / 直接工作区（null = 不持有副本） */
export function worktreeScopeLabel(scope?: WorkgroupWorktreeScope | string | null): string {
  switch (scope) {
    case 'GROUP_SHARED':
      return '组共享';
    case 'MEMBER_ISOLATED':
      return '成员独立';
    default:
      return '直接工作区';
  }
}

/** 可清理口径：仅 NONE / FAILED；REMOVED 终态与 PENDING 在飞排除 */
export function isDestroyableCleanupState(state?: WorkgroupWorktreeCleanupState | string | null): boolean {
  return state === 'NONE' || state === 'FAILED';
}

/**
 * 待销毁数量 = 成员独立行（NONE / FAILED）+ 组共享行（同口径）。
 * 默认不传共享行；调用方按组是否仍协作决定是否计入（ACTIVE 组批量会跳过共享项）。
 */
export function countDestroyableWorktrees(
  members: ReadonlyArray<{ cleanupState: WorkgroupWorktreeCleanupState }>,
  shared?: WorkgroupSharedWorktreeData | null,
): number {
  const memberCount = members.filter((row) => isDestroyableCleanupState(row.cleanupState)).length;
  const sharedCount = shared && isDestroyableCleanupState(shared.cleanupState) ? 1 : 0;
  return memberCount + sharedCount;
}

/**
 * Worktree 批量 / 单项销毁结果 → 中文 toast 文案（#648）。
 * 基础口径「已清理 X 个，失败 Y 个」；越界拒绝与幂等跳过按非零追加，避免隐藏安全信号。
 * 统计字段已按契约包含组共享副本（#760），无需再次累加。
 */
export function worktreeDestroySummary(result: WorkgroupWorktreeDestroyResultData): string {
  const base = `已清理 ${result.destroyed} 个，失败 ${result.failed} 个`;
  const extras: string[] = [];
  if (result.rejected > 0) extras.push(`越界拒绝 ${result.rejected} 个`);
  if (result.skipped > 0) extras.push(`跳过 ${result.skipped} 个`);
  return extras.length > 0 ? `${base}，${extras.join('，')}` : base;
}

/** 单行销毁组共享副本的结果 → 中文提示（越界拒绝是安全信号，单独强调） */
export function sharedWorktreeDestroySummary(
  result: WorkgroupSharedWorktreeDestroyResultData,
): string {
  if (result.rejected) return '工作组共享副本路径越界，已拒绝，请人工核对登记路径';
  if (result.success) return '工作组共享副本已清理';
  if (result.skipped) return '工作组共享副本无需清理（已跳过）';
  return result.error
    ? `工作组共享副本清理失败：${result.error}`
    : '工作组共享副本清理失败，可在页签重试';
}
