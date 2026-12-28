import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cdp, page } from 'vitest/browser';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';
import InputBox from '../InputBox';

type TestCdpClient = { send(method: string, params?: Record<string, unknown>): Promise<unknown> };
function sendCdp(method: string, params?: Record<string, unknown>): Promise<unknown> {
  return (cdp() as unknown as TestCdpClient).send(method, params);
}

function islandElement(): HTMLElement {
  const element = document.querySelector('[data-testid="input-island"]') as HTMLElement | null;
  if (!element) throw new Error('input island not found');
  return element;
}

async function presentationMode(): Promise<string | null> {
  return document.querySelector('[data-testid="input-box"]')?.getAttribute('data-presentation') ?? null;
}

describe('InputBox 折叠/展开呈现（browser）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(async () => {
    await sendCdp('Emulation.setEmulatedMedia', { features: [] });
  });

  it('T-CSC-B1 移动端默认折叠显著矮于展开态，点击聚焦展开且焦点/首字符不丢失，无横向溢出', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);

    const island = islandElement();
    const collapsedHeight = island.getBoundingClientRect().height;
    expect(await presentationMode()).toBe('collapsed');
    expect(island.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    await expect.element(page.getByRole('textbox')).toBeVisible();
    expect(page.getByRole('button', { name: /发送/ }).query()).toBeNull();

    const textarea = page.getByRole('textbox');
    await textarea.click();
    expect(await presentationMode()).toBe('expanded');
    await expect.poll(() => island.getBoundingClientRect().height).toBeGreaterThan(collapsedHeight + 20);
    await expect.element(page.getByRole('button', { name: /发送/ })).toBeVisible();
    expect(document.activeElement).toBe(textarea.element());

    await textarea.fill('abc');
    expect((textarea.element() as HTMLTextAreaElement).value).toBe('abc');
    expect(document.activeElement).toBe(textarea.element());
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(island);
  });

  it('T-CSC-B2 360px 窄视口下折叠/展开/草稿摘要均无横向溢出，触控热区 ≥44px', async () => {
    await setViewport({ width: 360, height: 800 });
    await renderWithProviders(
      <InputBox
        onSend={vi.fn()}
        disabled={false}
        sessionId="s1"
        availableCommands={[{ name: 'clear', description: 'Clear session' }]}
      />,
    );

    const textarea = page.getByRole('textbox');
    await textarea.click();
    // 展开态移动端关键控件热区 ≥44px（图片/斜杠/收起）
    for (const testId of ['prompt-image-add', 'prompt-slash-trigger', 'composer-collapse']) {
      const rect = document.querySelector(`[data-testid="${testId}"]`)?.getBoundingClientRect();
      expect(rect?.height ?? 0, `${testId} height`).toBeGreaterThanOrEqual(43.5);
      expect(rect?.width ?? 0, `${testId} width`).toBeGreaterThanOrEqual(43.5);
    }
    const longDraft = 'https://example.com/' + 'a'.repeat(260);
    await textarea.fill(longDraft);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(islandElement());

    const collapseButton = page.getByTestId('composer-collapse');
    await expect.element(collapseButton).toBeVisible();
    expect(collapseButton.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
    await collapseButton.click();
    expect(await presentationMode()).toBe('collapsed');

    const summary = page.getByTestId('composer-draft-summary');
    await expect.element(summary).toBeVisible();
    expect(summary.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
    expect(summary.element().textContent).toContain('草稿');
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(islandElement());

    await summary.click();
    expect(await presentationMode()).toBe('expanded');
    expect((page.getByRole('textbox').element() as HTMLTextAreaElement).value).toBe(longDraft);
    expect(document.activeElement).toBe(page.getByRole('textbox').element());
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-CSC-B3 折叠态隐藏工具区不进入可访问树/Tab 顺序（保持挂载 inert/aria-hidden）', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(
      <InputBox
        onSend={vi.fn()}
        onSetConfigOption={vi.fn().mockResolvedValue(undefined)}
        configOptions={[{ id: 'auto_save', name: 'Autosave', type: 'boolean', currentValue: 'false' }]}
        modes={[{ id: 'code', name: 'Code' }]}
        currentModeId="code"
        onSetMode={vi.fn().mockResolvedValue(undefined)}
        disabled={false}
      />,
    );
    const footer = document.querySelector('[data-testid="input-island-footer"]') as HTMLElement;
    const top = document.querySelector('[data-testid="input-island-top"]') as HTMLElement;
    expect(footer.getAttribute('aria-hidden')).toBe('true');
    expect(top.getAttribute('aria-hidden')).toBe('true');
    expect(footer.hasAttribute('inert')).toBe(true);
    expect(top.hasAttribute('inert')).toBe(true);
    expect(page.getByRole('switch').query()).toBeNull();
    expect(page.getByRole('button', { name: /发送/ }).query()).toBeNull();

    await page.getByRole('textbox').click();
    expect(footer.getAttribute('aria-hidden')).toBeNull();
    expect(top.getAttribute('aria-hidden')).toBeNull();
    await expect.element(page.getByRole('switch')).toBeVisible();
    await expect.element(page.getByRole('button', { name: /Code/ })).toBeVisible();
  });

  it('T-CSC-B4 运行中/发送中折叠态状态与停止可见、≥44px、不展开且防重复触发', async () => {
    await setViewport('MOBILE');
    let resolveStop: (value: void) => void = () => {};
    const onStop = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = resolve;
        }),
    );
    await renderWithProviders(
      <InputBox onSend={vi.fn()} onStop={onStop} disabled={false} isWorking={true} />,
    );
    expect(await presentationMode()).toBe('collapsed');
    const status = page.getByRole('status');
    await expect.element(status).toBeVisible();
    expect(status.element().textContent).toContain('生成中');
    const stop = page.getByTestId('composer-collapsed-stop');
    await expect.element(stop).toBeVisible();
    const stopElement = stop.element() as HTMLButtonElement;
    expect(stopElement.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);

    // 双击仅触发一次 onStop，在途禁用且不展开
    stopElement.click();
    stopElement.click();
    expect(onStop).toHaveBeenCalledTimes(1);
    await expect.poll(() => stopElement.disabled).toBe(true);
    expect(await presentationMode()).toBe('collapsed');

    resolveStop();
    await expect.poll(() => stopElement.disabled).toBe(false);
    stopElement.click();
    await expect.poll(() => onStop).toHaveBeenCalledTimes(2);
    expect(await presentationMode()).toBe('collapsed');
  });

  it('T-CSC-B5 带草稿显式收起显示只读摘要，重新展开文本/焦点完整恢复且过渡使用 motion-safe', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);
    const textarea = page.getByRole('textbox');
    await textarea.click();
    await textarea.fill('第一行内容\n第二行内容');

    const footer = document.querySelector('[data-testid="input-island-footer"]') as HTMLElement;
    expect(footer.className).toContain('motion-safe:transition-all');
    expect(footer.className).toContain('duration-200');

    await page.getByTestId('composer-collapse').click();
    expect(await presentationMode()).toBe('collapsed');
    const summary = page.getByTestId('composer-draft-summary');
    await expect.element(summary).toBeVisible();
    expect(summary.element().textContent).toContain('第一行内容');
    expect(summary.element().textContent).not.toContain('第二行内容');
    expect(page.getByRole('button', { name: /发送/ }).query()).toBeNull();

    await summary.click();
    expect(await presentationMode()).toBe('expanded');
    const restored = page.getByRole('textbox');
    await expect.element(restored).toBeVisible();
    expect((restored.element() as HTMLTextAreaElement).value).toBe('第一行内容\n第二行内容');
    expect(document.activeElement).toBe(restored.element());
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-CSC-B25 prefers-reduced-motion 下真实计算样式无过渡且展开/收起即时完成', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);
    const textarea = page.getByRole('textbox');
    await textarea.click();
    const footer = document.querySelector('[data-testid="input-island-footer"]') as HTMLElement;
    const top = document.querySelector('[data-testid="input-island-top"]') as HTMLElement;
    await expect.poll(() => Number.parseFloat(window.getComputedStyle(footer).transitionDuration)).toBeGreaterThan(0);

    await sendCdp('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await expect
      .poll(() => Number.parseFloat(window.getComputedStyle(footer).transitionDuration))
      .toBeLessThan(0.001);
    expect(Number.parseFloat(window.getComputedStyle(top).transitionDuration)).toBeLessThan(0.001);

    // 减少动效下收起即时完成（无需等待 200ms 过渡）
    await page.getByTestId('composer-collapse').click();
    expect(await presentationMode()).toBe('collapsed');
    expect(footer.getAttribute('aria-hidden')).toBe('true');
  });
});
