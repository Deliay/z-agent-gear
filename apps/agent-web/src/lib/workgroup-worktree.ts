import type { WorkgroupWorktreeDestroyResultData } from '@/graphql/workgroup';

/**
 * Worktree 批量 / 单项销毁结果 → 中文 toast 文案（#648）。
 * 基础口径「已清理 X 个，失败 Y 个」；越界拒绝与幂等跳过按非零追加，避免隐藏安全信号。
 */
export function worktreeDestroySummary(result: WorkgroupWorktreeDestroyResultData): string {
  const base = `已清理 ${result.destroyed} 个，失败 ${result.failed} 个`;
  const extras: string[] = [];
  if (result.rejected > 0) extras.push(`越界拒绝 ${result.rejected} 个`);
  if (result.skipped > 0) extras.push(`跳过 ${result.skipped} 个`);
  return extras.length > 0 ? `${base}，${extras.join('，')}` : base;
}
