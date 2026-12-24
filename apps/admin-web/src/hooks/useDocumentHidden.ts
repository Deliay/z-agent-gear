import { useEffect, useState } from 'react';

function readDocumentHidden(): boolean {
  return typeof document !== 'undefined' && typeof document.hidden === 'boolean'
    ? document.hidden
    : false;
}

/**
 * 订阅浏览器标签页可见性：true 表示隐藏（document.hidden）。
 * 可见性 API 缺失或非浏览器环境按可见（false）处理，保证刷新可用。
 */
export function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState<boolean>(readDocumentHidden);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => setHidden(readDocumentHidden());
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, []);

  return hidden;
}
