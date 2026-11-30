import { useEffect, useState } from 'react';

/** 订阅 <html class="dark"> 变化，不依赖 ThemeProvider（测试/嵌入场景安全） */
export function useIsDark(): boolean {
  const read = () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    setDark(read());
    return () => observer.disconnect();
  }, []);
  return dark;
}
