/** 距底阈值：滚动位置距底部 24px 内视为「贴底跟随」 */
export const TERMINAL_BOTTOM_THRESHOLD = 24;

export interface TerminalScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * 是否贴底（默认自动滚动跟随）：用户上滚超过阈值即暂停跟随，
 * 点击「回到底部」后恢复。
 */
export function isTerminalNearBottom(
  { scrollTop, scrollHeight, clientHeight }: TerminalScrollMetrics,
  threshold = TERMINAL_BOTTOM_THRESHOLD,
): boolean {
  if (!Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return true;
  return scrollHeight - scrollTop - clientHeight <= threshold;
}
