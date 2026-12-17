import type {
  WorkgroupMemberKind,
  WorkgroupMemberWorktreeMode,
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

/** 成员覆盖请求标签：跟随组默认 / 独立副本 / 直接工作目录 */
export function memberWorktreeModeLabel(mode?: WorkgroupMemberWorktreeMode | string | null): string {
  switch (mode) {
    case 'ISOLATED':
      return '独立副本';
    case 'WORKING_DIRECTORY':
      return '直接工作目录';
    case 'WORKSPACE':
      // deprecated 兼容值：兼容窗口内旧值/旧缓存仍归一为 canonical 标签
      return '直接工作目录';
    case 'INHERIT':
      return '跟随组默认';
    default:
      return '跟随组默认';
  }
}

/** 生效范围标签：组共享 / 成员独立 / 直接工作目录（null = 不持有副本） */
export function worktreeScopeLabel(scope?: WorkgroupWorktreeScope | string | null): string {
  switch (scope) {
    case 'GROUP_SHARED':
      return '组共享';
    case 'MEMBER_ISOLATED':
      return '成员独立';
    default:
      return '直接工作目录';
  }
}

/**
 * 清理状态行（成员级 / 组共享级通用）。
 * `cleanupRetryable` 由服务端派生（`NONE` + `FAILED` + 超租约 `PENDING`），
 * 前端**不做时间比较、不复制租约常量**；缺省视为不可销毁，避免误判。
 */
export interface CleanupStateRow {
  cleanupState: WorkgroupWorktreeCleanupState;
  cleanupRetryable?: boolean | null;
}

export interface DestroyableMemberRow extends CleanupStateRow {
  /** 成员类型；批量入口按 kind 排除编排者副本（不依赖 slug 规则） */
  kind?: WorkgroupMemberKind | null;
}

/**
 * 「在飞清理中」判据（**专供轮询**）：`PENDING` 且租约未过期。
 * 与 `isPendingRetryable` 互斥，禁止互相取反复用。
 */
export function hasInFlightPending(
  rows: ReadonlyArray<CleanupStateRow>,
  shared?: CleanupStateRow | null,
): boolean {
  // 必须显式 === false（租约未过期）；缺字段按「非在飞」处理，
  // 避免服务端漏字段时退化为无限轮询（D19）。
  const isInFlight = (row: CleanupStateRow) =>
    row.cleanupState === 'PENDING' && row.cleanupRetryable === false;
  return rows.some(isInFlight) || (shared != null && isInFlight(shared));
}

/**
 * 「可重试」判据（**专供渲染**）：`PENDING` 且租约已过期（中断遗留）。
 * 与 `hasInFlightPending` 互斥。
 */
export function isPendingRetryable(item?: CleanupStateRow | null): boolean {
  return item != null && item.cleanupState === 'PENDING' && item.cleanupRetryable === true;
}

/**
 * 待销毁数量 = 成员独立行 + 组共享行，统一按服务端 `cleanupRetryable === true` 统计。
 * `opts.excludeKinds` 用于 Worktrees 页签在 `!archived` 时排除编排者独立副本
 * （`ACTIVE` 工作组禁止销毁编排者副本，避免确认数字虚高）；归档/删除弹窗不排除。
 * 编排者判定与行内保护同用 `kind === 'ORCHESTRATOR'`，不复制 slug 规则。
 */
export function countDestroyableWorktrees(
  members: ReadonlyArray<DestroyableMemberRow>,
  shared?: CleanupStateRow | null,
  opts?: { excludeKinds?: ReadonlyArray<WorkgroupMemberKind> },
): number {
  const excluded = new Set(opts?.excludeKinds ?? []);
  const memberCount = members.filter((row) => {
    if (row.kind && excluded.has(row.kind)) return false;
    return row.cleanupRetryable === true;
  }).length;
  const sharedCount = shared && shared.cleanupRetryable === true ? 1 : 0;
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
