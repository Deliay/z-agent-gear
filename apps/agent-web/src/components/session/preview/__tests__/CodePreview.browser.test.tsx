import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { CodePreview, resetCodePreviewModels } from '../CodePreview';

function codeContent(lines = 60): string {
  return Array.from({ length: lines }, (_, index) => `export const line${index + 1} = ${index + 1};`).join('\n');
}

async function waitForMonaco(): Promise<HTMLElement> {
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="code-editor-host"] .monaco-editor')).toBeTruthy();
    expect(document.querySelectorAll('.margin-view-overlays .line-numbers').length).toBeGreaterThan(0);
  }, { timeout: 15000, interval: 50 });
  return document.querySelector('[data-testid="code-editor-host"]') as HTMLElement;
}

function lineNumberElement(host: HTMLElement, line: number): HTMLElement {
  const elements = [...host.querySelectorAll('.margin-view-overlays .line-numbers')] as HTMLElement[];
  const found = elements.find((element) => element.textContent?.trim() === String(line));
  if (!found) throw new Error(`line ${line} not found`);
  return found;
}

function clickLineGutter(host: HTMLElement, line: number): void {
  const el = lineNumberElement(host, line);
  const rect = el.getBoundingClientRect();
  const clientX = rect.left + Math.max(2, rect.width / 2);
  const clientY = rect.top + rect.height / 2;
  el.dispatchEvent(new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
    buttons: 1,
    clientX,
    clientY,
  }));
  window.dispatchEvent(new MouseEvent('mouseup', {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
    clientX,
    clientY,
  }));
}

function clickContentPoint(host: HTMLElement): void {
  const line = host.querySelector('.view-lines .view-line') as HTMLElement | null;
  if (!line) throw new Error('view-line not found');
  const rect = line.getBoundingClientRect();
  const clientX = rect.left + 24;
  const clientY = rect.top + rect.height / 2;
  line.dispatchEvent(new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
    buttons: 1,
    clientX,
    clientY,
  }));
  window.dispatchEvent(new MouseEvent('mouseup', {
    bubbles: true,
    cancelable: true,
    view: window,
    button: 0,
    clientX,
    clientY,
  }));
}

async function mountPreview(content: string, width = 760, height = 420) {
  await renderWithProviders(
    <div style={{ width: `${width}px`, height: `${height}px` }}>
      <CodePreview sessionId="sess-browser" filePath="src/demo.ts" content={content} onConfirm={() => {}} />
    </div>,
  );
  return waitForMonaco();
}

describe('CodePreview · 真实 Monaco 浏览器回归（T-MIA-WEB-B1~B4）', () => {
  beforeEach(async () => {
    resetCodePreviewModels();
    document.documentElement.classList.remove('dark');
    await setViewport('DESKTOP');
  });

  it('T-MIA-WEB-B1 面板位于目标行下方且不遮挡下一行；容器尺寸不变；高度随长文本增长；随滚动贴合；横向滚动不漂移', async () => {
    const longLine = `export const longLine = "${'x'.repeat(220)}";`;
    const content = [longLine, ...Array.from({ length: 69 }, (_, index) => `export const line${index + 2} = ${index + 2};`)].join('\n');
    const host = await mountPreview(content, 760, 420);
    await page.getByTestId('code-annotate-toggle').click();
    const hostRectBefore = host.getBoundingClientRect();
    clickLineGutter(host, 6);
    await expect.element(page.getByTestId('inline-annotation-zone')).toBeVisible();

    const hostRectAfter = host.getBoundingClientRect();
    expect(Math.abs(hostRectAfter.height - hostRectBefore.height)).toBeLessThanOrEqual(1);

    // 面板 border-box 高度与 ViewZone 占位一致：面板底边不得遮挡下一行 L7
    const assertPanelAboveNextLine = async (): Promise<void> => {
      await vi.waitFor(() => {
        const panel = page.getByTestId('inline-annotation-zone').element().getBoundingClientRect();
        const lineRect = lineNumberElement(host, 6).getBoundingClientRect();
        const nextLineRect = lineNumberElement(host, 7).getBoundingClientRect();
        expect(panel.top).toBeGreaterThanOrEqual(lineRect.bottom - 1);
        expect(panel.bottom).toBeLessThanOrEqual(nextLineRect.top + 1);
      });
    };
    await assertPanelAboveNextLine();

    // 多行输入使面板高度增长后仍不遮挡下一行
    await page.getByTestId('inline-annotation-input').fill('第一行\n第二行\n第三行\n第四行');
    await assertPanelAboveNextLine();

    // 横向滚动：代码横向移动但面板 left 不变（以横向滚动条滑块位置变化确认确实发生了横向滚动）
    const editorEl = host.querySelector('.monaco-editor') as HTMLElement;
    const horizontalSlider = host.querySelector('.scrollbar.horizontal .slider') as HTMLElement | null;
    const horizontalBefore = horizontalSlider
      ? `${horizontalSlider.style.left}|${horizontalSlider.getAttribute('aria-valuenow')}`
      : '';
    const panelLeftBefore = page.getByTestId('inline-annotation-zone').element().getBoundingClientRect().left;
    await userEvent.wheel(editorEl, { delta: { x: 120 } });
    await vi.waitFor(() => {
      const slider = host.querySelector('.scrollbar.horizontal .slider') as HTMLElement | null;
      const horizontalAfter = slider
        ? `${slider.style.left}|${slider.getAttribute('aria-valuenow')}`
        : '';
      expect(horizontalAfter).not.toBe(horizontalBefore);
    });
    const panelLeftAfter = page.getByTestId('inline-annotation-zone').element().getBoundingClientRect().left;
    expect(Math.abs(panelLeftAfter - panelLeftBefore)).toBeLessThanOrEqual(1);

    // 纵向滚动：面板与目标行同步移动（精确 1px 容差）
    const lineRectBefore = lineNumberElement(host, 6).getBoundingClientRect();
    const panelBefore = page.getByTestId('inline-annotation-zone').element().getBoundingClientRect();
    await userEvent.wheel(editorEl, { delta: { y: 40 } });
    await vi.waitFor(() => {
      const lineRectAfter = lineNumberElement(host, 6).getBoundingClientRect();
      expect(lineRectAfter.top).toBeLessThan(lineRectBefore.top - 10);
    });
    const lineDelta = lineNumberElement(host, 6).getBoundingClientRect().top - lineRectBefore.top;
    const panelDelta = page.getByTestId('inline-annotation-zone').element().getBoundingClientRect().top - panelBefore.top;
    expect(Math.abs(panelDelta - lineDelta)).toBeLessThanOrEqual(1);
  });

  it('T-MIA-WEB-B2 正文点击/划选不触发批注，Gutter 点击展开行内面板', async () => {
    const host = await mountPreview(codeContent(30), 760, 380);
    await page.getByTestId('code-annotate-toggle').click();

    clickContentPoint(host);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(screenQuery('inline-annotation-zone')).toBeNull();

    clickLineGutter(host, 3);
    await expect.element(page.getByTestId('inline-annotation-zone')).toBeVisible();
    await expect.element(page.getByTestId('inline-zone-range')).toHaveTextContent('L3');
    expect(document.activeElement).toBe(page.getByTestId('inline-annotation-input').element());
  });

  it('T-MIA-WEB-B2 拖拽指针移出浏览器窗口结束 Selecting 并保留已选范围', async () => {
    const host = await mountPreview(codeContent(20), 760, 380);
    await page.getByTestId('code-annotate-toggle').click();
    const startLine = lineNumberElement(host, 3).getBoundingClientRect();
    lineNumberElement(host, 3).dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      buttons: 1,
      clientX: startLine.left + 4,
      clientY: startLine.top + startLine.height / 2,
    }));
    const endLine = lineNumberElement(host, 5);
    const endRect = endLine.getBoundingClientRect();
    window.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: endRect.left + 4,
      clientY: endRect.top + endRect.height / 2,
    }));
    document.documentElement.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    await expect.element(page.getByTestId('inline-annotation-zone')).toBeVisible();
    await expect.element(page.getByTestId('inline-zone-range')).toHaveTextContent('L3-L5');
  });

  it('T-MIA-WEB-B3 主题即时切换；面板输入/快捷键不被劫持；点击面板不移动代码光标；编辑器聚焦时 Esc 收起', async () => {
    const host = await mountPreview(codeContent(20), 760, 380);
    const background = host.querySelector('.monaco-editor-background') as HTMLElement;
    const lightBg = getComputedStyle(background).backgroundColor;
    document.documentElement.classList.add('dark');
    await vi.waitFor(() => {
      expect(getComputedStyle(background).backgroundColor).not.toBe(lightBg);
    });

    await page.getByTestId('code-annotate-toggle').click();
    clickLineGutter(host, 2);
    await expect.element(page.getByTestId('inline-annotation-input')).toBeVisible();
    await page.getByTestId('inline-annotation-input').fill('行内输入不被劫持');
    expect((page.getByTestId('inline-annotation-input').element() as HTMLTextAreaElement).value).toBe('行内输入不被劫持');

    // 主题二次切换不丢草稿
    document.documentElement.classList.remove('dark');
    await vi.waitFor(() => {
      expect(getComputedStyle(background).backgroundColor).toBe(lightBg);
    });
    expect((page.getByTestId('inline-annotation-input').element() as HTMLTextAreaElement).value).toBe('行内输入不被劫持');

    const input = page.getByTestId('inline-annotation-input').element() as HTMLTextAreaElement;
    input.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    }));
    await expect.element(page.getByTestId('inline-comment-item')).toHaveTextContent('行内输入不被劫持');
    expect(page.getByTestId('inline-annotation-zone').element()).toBeTruthy();

    // 点击正文聚焦编辑器并放置光标；再点击面板，代码光标位置不得移动
    const viewLine = host.querySelector('.view-lines .view-line') as HTMLElement;
    await page.elementLocator(viewLine).click();
    await vi.waitFor(() => expect(host.querySelector('.cursors-layer .cursor')).toBeTruthy());
    const cursorBefore = (host.querySelector('.cursors-layer .cursor') as HTMLElement).getBoundingClientRect();
    await page.getByTestId('inline-zone-range').click();
    const cursorAfter = (host.querySelector('.cursors-layer .cursor') as HTMLElement).getBoundingClientRect();
    expect(Math.abs(cursorAfter.left - cursorBefore.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(cursorAfter.top - cursorBefore.top)).toBeLessThanOrEqual(1);

    // 编辑器聚焦时按 Esc 收起面板并回焦编辑器
    await page.elementLocator(viewLine).click();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(screenQuery('inline-annotation-zone')).toBeNull());
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it('T-MIA-WEB-B4 375px 窄容器 + 超长无空格批注正文不横向溢出', async () => {
    await setViewport({ width: 375, height: 720 });
    const longLine = `const x = "${'a'.repeat(300)}";`;
    await mountPreview(`${longLine}\n${longLine}\n${longLine}`, 340, 380);
    await page.getByTestId('code-annotate-toggle').click();
    await page.getByTestId('code-add-annotation').click();
    await expect.element(page.getByTestId('inline-annotation-input')).toBeVisible();
    const longBody = 'b'.repeat(500);
    await page.getByTestId('inline-annotation-input').fill(longBody);
    await page.getByTestId('inline-annotation-submit').click();
    await expect.element(page.getByTestId('inline-comment-item')).toHaveTextContent(longBody);
    const zone = page.getByTestId('inline-annotation-zone').element();
    expect(zone.scrollWidth - zone.clientWidth).toBeLessThanOrEqual(1);
    expectNoHorizontalOverflow(document.documentElement);
  });
});

function screenQuery(testId: string): Element | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}
