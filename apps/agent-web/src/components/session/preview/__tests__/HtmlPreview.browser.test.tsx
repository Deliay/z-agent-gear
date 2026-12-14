import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport } from '@/test/browser';
import { HtmlPreview } from '../HtmlPreview';

const HTML = '<html><body><button id="go">Go</button><script>window.__ready = true;</script></body></html>';

describe('HtmlPreview · 真实 iframe 模式切换不重载（T-HTP-B1）', () => {
  it('切换批注模式不重建 iframe、srcDoc 不变（0 次文档重载）', async () => {
    await setViewport('DESKTOP');
    let loadCount = 0;
    const onLoad = (): void => {
      loadCount += 1;
    };
    document.addEventListener('load', onLoad, true);
    try {
      const screen = await renderWithProviders(<HtmlPreview html={HTML} filePath="a.html" onConfirm={() => {}} />);
      await expect.element(screen.getByTestId('html-preview-frame')).toBeVisible();
      // 等待初始文档加载完成（iframe load 事件在捕获阶段监听）
      await vi.waitFor(() => expect(loadCount).toBeGreaterThanOrEqual(1));
      loadCount = 0;
      const frame = screen.getByTestId('html-preview-frame').element() as HTMLIFrameElement;
      const initialSrcDoc = frame.getAttribute('srcdoc');

      await screen.getByTestId('html-annotate-toggle').click();
      await expect.element(screen.getByTestId('html-confirm')).toBeVisible();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(screen.getByTestId('html-preview-frame').element()).toBe(frame);
      expect(frame.getAttribute('srcdoc')).toBe(initialSrcDoc);
      expect(loadCount).toBe(0);
      expect(initialSrcDoc).toContain('var MODE = { annotate: false, locate: false }');
    } finally {
      document.removeEventListener('load', onLoad, true);
    }
  });
});
