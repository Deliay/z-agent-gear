import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '../sheet';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectNoHorizontalOverflow,
  expectElementWithinAppViewport,
} from '@/test/browser';

describe('SheetContent (real Chromium viewport frame)', () => {
  it('移动矮屏与软键盘覆盖帧下抽屉全高贴合有效视口帧并仅内部滚动', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 60 });
    const onOpenChange = vi.fn();
    const screen = await renderWithProviders(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>节点详情</SheetTitle>
            <SheetDescription>侧边抽屉</SheetDescription>
          </SheetHeader>
          <div className="space-y-3">
            {Array.from({ length: 40 }, (_, index) => (
              <p key={index}>抽屉内容 {index + 1}</p>
            ))}
          </div>
          <SheetFooter>
            <button type="button">底部操作</button>
          </SheetFooter>
        </SheetContent>
      </Sheet>,
    );

    await expect.element(page.getByText('节点详情')).toBeVisible();
    await expect.poll(() => {
      const el = document.querySelector('[data-slot="sheet-content"]') as HTMLElement | null;
      return el ? el.getBoundingClientRect().right : Number.POSITIVE_INFINITY;
    }).toBeLessThanOrEqual(321);
    const content = document.querySelector('[data-slot="sheet-content"]') as HTMLElement;
    const frame = document.querySelector('[data-slot="sheet-frame"]') as HTMLElement;
    expect(frame.className).toContain('app-viewport-frame');
    expect(content.className).not.toContain('fixed');
    expect(getComputedStyle(content).overflowY).toBe('auto');
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);
    expect(content.getBoundingClientRect().top).toBeCloseTo(60, 0);
    expect(content.getBoundingClientRect().height).toBeCloseTo(480, 0);
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);

    const closeButton = screen.getByRole('button', { name: '关闭' }).element() as HTMLElement;
    expectElementWithinAppViewport(closeButton);
    await page.getByRole('button', { name: '关闭' }).click();
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });
});
