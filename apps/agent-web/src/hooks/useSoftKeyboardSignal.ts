import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { isMobileViewportEnvironment } from '@/lib/viewport-height';
import type { ViewportKeyboardSnapshot } from '@/lib/viewport-height';
import {
  getViewportKeyboardSnapshot,
  subscribeViewportKeyboard,
} from '@/lib/viewport-keyboard-signal';

export interface UseSoftKeyboardSignalOptions {
  /** 折叠态/卸载时由 InputBox 关闭按需订阅 */
  active: boolean;
  onDismissed?: (snapshot: ViewportKeyboardSnapshot) => void;
}

const noopSubscribe = () => () => {};

/**
 * 按需订阅只读软键盘收起信号：
 * - 仅 active 且移动环境时真正订阅，折叠/卸载解绑；
 * - 激活时以当前 transitionSeq 初始化基线，不重放陈旧 dismissed；
 * - 仅 transitionSeq 新递增时回调；旋转/缩放复位（phase inactive、seq 不变）不触发。
 */
export function useSoftKeyboardSignal({
  active,
  onDismissed,
}: UseSoftKeyboardSignalOptions): ViewportKeyboardSnapshot {
  const enabled = active && isMobileViewportEnvironment();
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!enabled) return noopSubscribe();
      return subscribeViewportKeyboard(listener);
    },
    [enabled],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    getViewportKeyboardSnapshot,
    getViewportKeyboardSnapshot,
  );
  const lastSeenSeqRef = useRef<number | null>(null);
  const onDismissedRef = useRef(onDismissed);

  useEffect(() => {
    onDismissedRef.current = onDismissed;
  });

  useEffect(() => {
    if (!enabled) {
      lastSeenSeqRef.current = null;
      return;
    }
    if (lastSeenSeqRef.current === null) {
      lastSeenSeqRef.current = snapshot.transitionSeq;
      return;
    }
    if (snapshot.transitionSeq > lastSeenSeqRef.current) {
      lastSeenSeqRef.current = snapshot.transitionSeq;
      if (snapshot.phase === 'dismissed') {
        onDismissedRef.current?.(snapshot);
      }
      return;
    }
    lastSeenSeqRef.current = snapshot.transitionSeq;
  }, [enabled, snapshot]);

  return snapshot;
}
