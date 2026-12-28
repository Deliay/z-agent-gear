import { useEffect } from 'react';

const SCROLL_LOCK_CLASS = 'app-shell-scroll-locked';

/**
 * 仅在主外壳（MainLayout / AdminLayout）挂载期间锁定根级文档滚动，
 * 认证/登录/改密/回调页不挂载以保留短屏可滚动能力。
 */
export function useRootScrollLock(enabled = true): void {
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    const root = document.documentElement;
    root.classList.add(SCROLL_LOCK_CLASS);
    return () => {
      root.classList.remove(SCROLL_LOCK_CLASS);
    };
  }, [enabled]);
}

export default useRootScrollLock;
