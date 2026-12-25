import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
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
});
