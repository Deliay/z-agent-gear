import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import ModeSelectDialog from '../session/ModeSelectDialog';
import { ModelSelectDialog } from '../session/ModelSelectDialog';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectNoHorizontalOverflow,
  expectElementWithinAppViewport,
} from '@/test/browser';

const longModes = Array.from({ length: 40 }, (_, index) => ({
  id: `mode-${index}`,
  name: `模式 ${index + 1}`,
  description: `模式描述 ${index + 1}：超长内容应仅在浮层内部滚动`,
}));

const longModels = Array.from({ length: 40 }, (_, index) => ({
  id: `model-${index}`,
  name: `模型 ${index + 1}`,
  provider: 'provider',
}));

describe('手写浮层视口帧契约（real Chromium）', () => {
  it('ModeSelectDialog 在窄屏与键盘覆盖帧下落入有效视口帧且仅内部滚动', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await renderWithProviders(
      <ModeSelectDialog
        open
        modes={longModes}
        currentModeId="mode-0"
        loading={false}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const content = document.querySelector('[class*="max-h-app-viewport-inset"]') as HTMLElement;
    const frame = content.parentElement as HTMLElement;
    expect(frame.className).toContain('app-overlay-frame');
    expect(getComputedStyle(frame).pointerEvents).toBe('none');
    expect(getComputedStyle(content).pointerEvents).toBe('auto');
    expect(getComputedStyle(content).overflowY).toBe('auto');
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);
    await expect.element(page.getByText('切换模式')).toBeVisible();
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(content);
  });

  it('ModelSelectDialog 在键盘覆盖帧下完整落于视口帧内并保留固定像素列表区', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await renderWithProviders(
      <ModelSelectDialog
        open
        models={longModels}
        currentModelId="model-0"
        loading={false}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const content = document.querySelector('[class*="max-h-app-viewport-inset"]') as HTMLElement;
    const frame = content.parentElement as HTMLElement;
    expect(frame.className).toContain('app-overlay-frame');
    await expect.element(page.getByText('切换模型')).toBeVisible();
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
    const fixedList = content.querySelector('.max-h-72') as HTMLElement;
    expect(fixedList).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(fixedList).maxHeight)).toBeCloseTo(288, 0);
  });
});
