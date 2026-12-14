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

  it('T-MIA-WEB-B1 行内面板位于目标行下方、容器尺寸不变、随滚动贴合', async () => {
    const host = await mountPreview(codeContent(70), 760, 420);
    await page.getByTestId('code-annotate-toggle').click();
    const hostRectBefore = host.getBoundingClientRect();
    clickLineGutter(host, 12);
    await expect.element(page.getByTestId('inline-annotation-zone')).toBeVisible();

    const hostRectAfter = host.getBoundingClientRect();
    expect(Math.abs(hostRectAfter.height - hostRectBefore.height)).toBeLessThanOrEqual(2);

    await new Promise((resolve) => setTimeout(resolve, 120));
    const lineRectBefore = lineNumberElement(host, 12).getBoundingClientRect();
    const panelBefore = page.getByTestId('inline-annotation-zone').element().getBoundingClientRect();
    expect(panelBefore.top).toBeGreaterThanOrEqual(lineRectBefore.bottom - 2);

    const editorEl = host.querySelector('.monaco-editor') as HTMLElement;
    await userEvent.wheel(editorEl, { delta: { y: 40 } });
    await vi.waitFor(() => {
      const lineRectAfter = lineNumberElement(host, 12).getBoundingClientRect();
      expect(lineRectAfter.top).toBeLessThan(lineRectBefore.top - 10);
    });
    const lineDelta = lineNumberElement(host, 12).getBoundingClientRect().top - lineRectBefore.top;
    const panelDelta = page.getByTestId('inline-annotation-zone').element().getBoundingClientRect().top - panelBefore.top;
    expect(Math.abs(panelDelta - lineDelta)).toBeLessThanOrEqual(3);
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

  it('T-MIA-WEB-B3 主题即时切换；面板输入 / 快捷键不被 Monaco 劫持；主题切换保留草稿', async () => {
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

    fireEscape(input);
    await vi.waitFor(() => expect(screenQuery('inline-annotation-zone')).toBeNull());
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

function fireEscape(target: HTMLElement): void {
  target.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
  }));
}
