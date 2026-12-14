import type { MonacoModule } from './monaco-loader';

/**
 * Monaco 主题即时同步（提案 §5.1 / D12）。
 * 监听 `<html class>` 变化，全局调用 `monaco.editor.setTheme`；进程内单例 observer，
 * 按订阅引用计数在最后一个订阅解除时断开。
 */
export function monacoThemeName(): 'vs' | 'vs-dark' {
  if (typeof document === 'undefined') return 'vs';
  return document.documentElement.classList.contains('dark') ? 'vs-dark' : 'vs';
}

type MonacoLike = Pick<MonacoModule, 'editor'>;

interface Subscriber {
  monaco: MonacoLike;
  listener?: () => void;
}

let observer: MutationObserver | null = null;
let subscribers = new Set<Subscriber>();

function applyThemeToSubscriber(subscriber: Subscriber): void {
  const theme = monacoThemeName();
  try {
    subscriber.monaco.editor.setTheme(theme);
  } catch {
    // 测试/降级环境无 setTheme 时忽略
  }
  subscriber.listener?.();
}

function handleThemeMutation(): void {
  for (const subscriber of subscribers) applyThemeToSubscriber(subscriber);
}

function ensureObserver(): void {
  if (observer || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
  observer = new MutationObserver(handleThemeMutation);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}

/** 订阅主题变化并立即应用当前主题；返回解除订阅函数 */
export function syncMonacoTheme(monaco: MonacoLike, listener?: () => void): () => void {
  const subscriber: Subscriber = { monaco, listener };
  subscribers.add(subscriber);
  ensureObserver();
  applyThemeToSubscriber(subscriber);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    subscribers.delete(subscriber);
    if (subscribers.size === 0) {
      observer?.disconnect();
      observer = null;
    }
  };
}

/** 测试辅助：强制清理单例 observer 与订阅者 */
export function resetMonacoThemeSync(): void {
  observer?.disconnect();
  observer = null;
  subscribers = new Set();
}
