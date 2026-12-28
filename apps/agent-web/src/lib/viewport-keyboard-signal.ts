import {
  INITIAL_KEYBOARD_SNAPSHOT,
  type ViewportKeyboardSnapshot,
} from './viewport-height';

/**
 * 模块级只读软键盘信号外部 store（无 React Context / 无根级重渲染）。
 * 仅 ViewportHeightSync 发布；输入区按需订阅。
 */

let snapshot: ViewportKeyboardSnapshot = INITIAL_KEYBOARD_SNAPSHOT;
const listeners = new Set<() => void>();

export function getViewportKeyboardSnapshot(): ViewportKeyboardSnapshot {
  return snapshot;
}

export function subscribeViewportKeyboard(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishViewportKeyboardSnapshot(
  next: ViewportKeyboardSnapshot,
): void {
  if (
    next.phase === snapshot.phase &&
    next.source === snapshot.source &&
    next.transitionSeq === snapshot.transitionSeq
  ) {
    return;
  }
  snapshot = {
    phase: next.phase,
    source: next.source,
    transitionSeq: next.transitionSeq,
  };
  for (const listener of [...listeners]) {
    listener();
  }
}

export interface ResetViewportKeyboardOptions {
  baselineOnly?: boolean;
  /** 测试清理时可重置序号；生产复位默认保留当前 transitionSeq */
  transitionSeq?: number;
}

export function resetViewportKeyboardSignal(
  options: ResetViewportKeyboardOptions = {},
): void {
  const preservedSeq = options.transitionSeq ?? snapshot.transitionSeq;
  publishViewportKeyboardSnapshot({
    phase: 'inactive',
    source: 'none',
    transitionSeq: preservedSeq,
  });
}
