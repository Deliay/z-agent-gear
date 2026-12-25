import { useEffect, useState } from 'react';

/** 防抖值 hook：输入变化后延迟 `delayMs` 才更新返回值，用于减少高频输入触发的 GraphQL 预览请求。 */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    if (delayMs <= 0) {
      setDebounced(value);
      return;
    }
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
