import { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * 预览态批注定位失败反馈（实现计划 FE-19 / T-LOC1~3）。
 * 批注被删除、内容变化（resetKey）或确认清空时自动清理失败标记。
 */
export interface LocateFeedback {
  locateFailedIds: ReadonlySet<string>;
  markLocated: (id: string) => void;
  markFailed: (id: string) => void;
  reset: () => void;
}

export function useLocateFeedback(
  commentIds: readonly string[] = [],
  resetKey?: unknown,
): LocateFeedback {
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const idsKey = commentIds.join('\u0000');

  useEffect(() => {
    setFailed((prev) => {
      if (prev.size === 0) return prev;
      const allowed = new Set(commentIds);
      const next = new Set<string>();
      for (const id of prev) {
        if (allowed.has(id)) next.add(id);
      }
      if (next.size === prev.size) return prev;
      return next;
    });
    // idsKey 捕获 commentIds 内容变化，避免数组引用变化导致无谓更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey]);

  useEffect(() => {
    setFailed((prev) => (prev.size === 0 ? prev : new Set()));
  }, [resetKey]);

  const markLocated = useCallback((id: string) => {
    setFailed((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const markFailed = useCallback((id: string) => {
    setFailed((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setFailed((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  return useMemo(
    () => ({ locateFailedIds: failed, markLocated, markFailed, reset }),
    [failed, markLocated, markFailed, reset],
  );
}
