import { describe, it, expect, vi, beforeEach } from 'vitest';
import { page } from 'vitest/browser';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';
import McpAccessGuideDialog from '../McpAccessGuideDialog';

vi.mock('@/lib/api-base', () => ({
  getApiBase: () =>
    'https://agent-api.a-very-long-subdomain-for-layout-testing.example.com/base/path/with/segments',
}));

function dialogElement(): HTMLElement {
  const element = document.querySelector('[data-testid="mcp-access-guide"]') as HTMLElement | null;
  if (!element) throw new Error('mcp access guide dialog not found');
  return element;
}

describe('T-WEBPAT8 MCP 接入配置弹窗（browser）', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it('窄视口下超长端点与长 JSON 无横向溢出，字号不低于 12px', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(<McpAccessGuideDialog open onOpenChange={vi.fn()} />);

    await expect.element(page.getByTestId('mcp-access-guide')).toBeVisible();
    await expect.element(page.getByTestId('mcp-config-snippet')).toBeVisible();

    expectNoHorizontalOverflow(dialogElement());
    expectNoHorizontalOverflow(document.documentElement);

    const snippet = document.querySelector('[data-testid="mcp-config-snippet"]') as HTMLElement;
    const fontSize = Number.parseFloat(window.getComputedStyle(snippet).fontSize);
    expect(fontSize).toBeGreaterThanOrEqual(12);

    const endpoint = document.querySelector('[data-testid="mcp-endpoint"]') as HTMLElement;
    const endpointFont = Number.parseFloat(window.getComputedStyle(endpoint).fontSize);
    expect(endpointFont).toBeGreaterThanOrEqual(12);
  });

  it('桌面视口复制配置可用且不破坏布局', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(<McpAccessGuideDialog open onOpenChange={vi.fn()} />);

    await page.getByRole('button', { name: '复制配置' }).click();
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    expectNoHorizontalOverflow(dialogElement());
    expectNoHorizontalOverflow(document.documentElement);
  });
  it('注入有效视口高度后内层滚动区 65% 等比缩放，固定代码块 max-h-64 保持', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await renderWithProviders(<McpAccessGuideDialog open onOpenChange={vi.fn()} />);
    await expect.element(page.getByTestId('mcp-access-guide')).toBeVisible();
    const dialog = dialogElement();
    expectElementWithinAppViewport(dialog);
    const scrollArea = dialog.querySelector('[class*="0.65"]') as HTMLElement;
    expect(scrollArea).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(scrollArea).maxHeight)).toBeCloseTo(273, 0);
    const codeBlock = dialog.querySelector('.max-h-64') as HTMLElement;
    expect(codeBlock).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(codeBlock).maxHeight)).toBeCloseTo(256, 0);
    expectNoHorizontalOverflow(dialog);
  });
});
