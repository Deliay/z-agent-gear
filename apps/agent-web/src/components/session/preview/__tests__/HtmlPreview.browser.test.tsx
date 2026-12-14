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

  it('T-HTP-B2 真实 iframe 父子高亮收敛；模式切换后滚动与页面内变量保持', async () => {
    await setViewport('DESKTOP');
    const interactiveHtml = `<!doctype html><html><head><style>
      body { margin: 0; }
      .spacer { height: 2400px; }
    </style></head><body>
      <button id="go">Go</button>
      <div class="spacer">spacer</div>
      <script>
        window.__marker = 1;
        window.addEventListener('message', function (e) {
          var d = e.data;
          if (!d || !d.testCmd) return;
          if (d.testCmd === 'scroll') {
            window.scrollTo(0, 600);
            window.parent.postMessage({ testProbe: 'scrolled', id: d.id, scrollY: window.scrollY, marker: window.__marker }, '*');
          } else if (d.testCmd === 'status') {
            var go = document.getElementById('go');
            window.parent.postMessage({
              testProbe: 'status',
              id: d.id,
              scrollY: window.scrollY,
              marker: window.__marker,
              selected: go.getAttribute('data-zag-selected'),
              annotated: go.getAttribute('data-zag-annotated')
            }, '*');
          } else if (d.testCmd === 'click') {
            document.getElementById('go').click();
          }
        });
      </script>
    </body></html>`;
    let loadCount = 0;
    const onLoad = (): void => { loadCount += 1; };
    const probes: Array<Record<string, unknown>> = [];
    const onProbe = (event: MessageEvent): void => {
      const data = event.data as Record<string, unknown> | null;
      if (data && typeof data.testProbe === 'string') probes.push(data);
    };
    document.addEventListener('load', onLoad, true);
    window.addEventListener('message', onProbe);
    try {
      const screen = await renderWithProviders(
        <HtmlPreview html={interactiveHtml} filePath="index.html" onConfirm={() => {}} />,
      );
      await expect.element(screen.getByTestId('html-preview-frame')).toBeVisible();
      await vi.waitFor(() => expect(loadCount).toBeGreaterThanOrEqual(1));
      const iframe = screen.getByTestId('html-preview-frame').element() as HTMLIFrameElement;
      let seq = 0;
      const command = async (cmd: string, probe: string): Promise<Record<string, unknown>> => {
        const id = ++seq;
        iframe.contentWindow?.postMessage({ testCmd: cmd, id }, '*');
        await expect.poll(() => probes.find((p) => p.testProbe === probe && p.id === id), { timeout: 5000 }).toBeTruthy();
        return probes.find((p) => p.testProbe === probe && p.id === id)!;
      };

      const scrolled = await command('scroll', 'scrolled');
      expect(Number(scrolled.scrollY)).toBeGreaterThan(0);
      expect(scrolled.marker).toBe(1);
      const scrollBefore = scrolled.scrollY;

      // 切换批注模式：文档不重建，滚动与页面内变量保持
      await screen.getByTestId('html-annotate-toggle').click();
      await expect.element(screen.getByTestId('html-confirm')).toBeVisible();
      const statusAfterToggle = await command('status', 'status');
      expect(statusAfterToggle.scrollY).toBe(scrollBefore);
      expect(statusAfterToggle.marker).toBe(1);

      // iframe 内点击元素 → 父级选中集合 → syncHighlights 收敛 data-zag-selected
      iframe.contentWindow?.postMessage({ testCmd: 'click' }, '*');
      await expect.element(screen.getByTestId('html-annotate-selected')).toBeVisible();
      await expect.poll(async () => (await command('status', 'status')).selected).toBe('1');

      // 确认追加 → 父级清空本次选择、标记已批注高亮
      await screen.getByTestId('html-annotate-selected').click();
      await expect.element(screen.getByTestId('annotation-popup')).toBeVisible();
      await screen.getByTestId('annotation-input').fill('真实 iframe 批注');
      await screen.getByTestId('annotation-confirm').click();
      await expect.element(screen.getByText('真实 iframe 批注')).toBeVisible();
      await expect.poll(async () => {
        const status = await command('status', 'status');
        return status.selected === null && status.annotated === '1';
      }).toBe(true);

      // 删除批注 → 已批注高亮同步移除
      await screen.getByTestId('annotation-remove').click();
      await expect.poll(async () => (await command('status', 'status')).annotated).toBeNull();
      const finalStatus = await command('status', 'status');
      expect(finalStatus.marker).toBe(1);
      expect(finalStatus.scrollY).toBe(scrollBefore);
    } finally {
      document.removeEventListener('load', onLoad, true);
      window.removeEventListener('message', onProbe);
    }
  });
});
