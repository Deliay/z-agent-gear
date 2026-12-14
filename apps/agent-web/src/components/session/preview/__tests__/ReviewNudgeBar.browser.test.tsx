import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { ReviewNudgeBar } from '../ReviewNudgeBar';

describe('ReviewNudgeBar · 375px 触达触控热区与不溢出（T-RXP-WEB-B3-support）', () => {
  beforeEach(async () => {
    await setViewport('MOBILE');
  });

  it('移动端查看/稍后按钮触控高度与宽度均 ≥44px，超长文案不溢出', async () => {
    const onView = vi.fn();
    const onDismiss = vi.fn();
    const screen = await renderWithProviders(
      <ReviewNudgeBar fileCount={12345} onView={onView} onDismiss={onDismiss} />,
    );

    await expect.element(screen.getByTestId('review-nudge-bar')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    const viewRect = screen.getByTestId('review-nudge-view').element().getBoundingClientRect();
    expect(viewRect.height).toBeGreaterThanOrEqual(44);
    expect(viewRect.width).toBeGreaterThanOrEqual(44);
    const dismissRect = screen.getByTestId('review-nudge-dismiss').element().getBoundingClientRect();
    expect(dismissRect.height).toBeGreaterThanOrEqual(44);
    expect(dismissRect.width).toBeGreaterThanOrEqual(44);

    await screen.getByTestId('review-nudge-view').click();
    expect(onView).toHaveBeenCalledTimes(1);
    await screen.getByTestId('review-nudge-dismiss').click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
