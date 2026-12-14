import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { ReviewNudgeBar } from '../ReviewNudgeBar';

describe('ReviewNudgeBar · 375px 触达不溢出（T-RXP-WEB-B3）', () => {
  beforeEach(async () => {
    await setViewport('MOBILE');
  });

  it('超长文件数文案不溢出，查看/稍后均可点击', async () => {
    const onView = vi.fn();
    const onDismiss = vi.fn();
    const screen = await renderWithProviders(
      <ReviewNudgeBar fileCount={12345} onView={onView} onDismiss={onDismiss} />,
    );

    await expect.element(screen.getByTestId('review-nudge-bar')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('review-nudge-view').click();
    expect(onView).toHaveBeenCalledTimes(1);
    await screen.getByTestId('review-nudge-dismiss').click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
