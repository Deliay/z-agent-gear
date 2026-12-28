import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setAppViewportOverride,
  setViewport,
  VIEWPORTS,
} from '@/test/browser';
import GlobalCommandPalette from './GlobalCommandPalette';

describe('GlobalCommandPalette 真实浏览器键盘与视口（F16）', () => {
  beforeEach(async () => {
    localStorage.clear();
    await setViewport(VIEWPORTS.DESKTOP);
  });

  it('输入框聚焦时 Ctrl+K 捕获呼出、不向原控件输入字符、Esc 关闭恢复焦点；桌面面板无横向溢出', async () => {
    renderWithProviders(
      <>
        <input data-testid="origin-input" defaultValue="" />
        <GlobalCommandPalette />
      </>,
    );
    const origin = page.getByTestId('origin-input');
    await origin.click();
    await userEvent.keyboard('{Control>}k{/Control}');
    await expect.element(page.getByTestId('command-palette')).toBeVisible();
    expect((document.activeElement as HTMLElement)?.getAttribute('data-testid')).toBe('command-palette-input');
    expect((document.querySelector('[data-testid="origin-input"]') as HTMLInputElement).value).toBe('');
    expectNoHorizontalOverflow(document.documentElement);

    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByTestId('command-palette')).not.toBeInTheDocument();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('origin-input');
  });

  it('375px 移动端不绑定快捷键也不展示面板', async () => {
    await setViewport({ width: 375, height: 812 });
    renderWithProviders(
      <>
        <input data-testid="origin-input" defaultValue="" />
        <GlobalCommandPalette />
      </>,
    );
    await page.getByTestId('origin-input').click();
    await userEvent.keyboard('{Control>}k{/Control}');
    expect(document.querySelector('[data-testid="command-palette"]')).toBeNull();
  });
  it('注入有效视口高度后命令面板 top 8% 偏移与 max-h 80% 等比缩放并落于帧内', async () => {
    await setViewport(VIEWPORTS.DESKTOP);
    setAppViewportOverride({ heightPx: 600, offsetTopPx: 40 });
    renderWithProviders(
      <>
        <input data-testid="origin-input" defaultValue="" />
        <GlobalCommandPalette />
      </>,
    );
    await page.getByTestId('origin-input').click();
    await userEvent.keyboard('{Control>}k{/Control}');
    const palette = page.getByTestId('command-palette');
    await expect.element(palette).toBeVisible();
    const element = palette.element() as HTMLElement;
    expectElementWithinAppViewport(element);
    expect(Number.parseFloat(getComputedStyle(element).maxHeight)).toBeCloseTo(480, 0);
    expect(Number.parseFloat(getComputedStyle(element).marginTop)).toBeCloseTo(48, 0);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(element);
    await userEvent.keyboard('{Escape}');
    await expect.element(palette).not.toBeInTheDocument();
  });
});
