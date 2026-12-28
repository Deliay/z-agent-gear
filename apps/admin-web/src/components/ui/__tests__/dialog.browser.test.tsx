import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../dialog';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectNoHorizontalOverflow,
  expectElementWithinAppViewport,
} from '@/test/browser';

function LongDialog({ onOpenChange = vi.fn() }: { onOpenChange?: (open: boolean) => void }) {
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>长内容弹窗</DialogTitle>
          <DialogDescription>验证有效视口帧内滚动与底部操作可达</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {Array.from({ length: 40 }, (_, index) => (
            <p key={index} className="text-sm text-muted-foreground">
              第 {index + 1} 行内容：弹窗内容超过可用区时仅在浮层内部纵向滚动。
            </p>
          ))}
        </div>
        <DialogFooter>
          <button type="button">确认操作</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

describe('DialogContent (real Chromium viewport frame)', () => {
  it('移动矮屏与软键盘覆盖帧下弹窗完整落入有效视口帧并仅内部滚动', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 60 });
    const onOpenChange = vi.fn();
    const screen = await renderWithProviders(<LongDialog onOpenChange={onOpenChange} />);

    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    const frame = document.querySelector('[data-slot="dialog-frame"]') as HTMLElement;
    expect(content).not.toBeNull();
    expect(frame).not.toBeNull();
    expect(frame.className).toContain('app-overlay-frame');
    expect(getComputedStyle(frame).pointerEvents).toBe('none');
    expect(getComputedStyle(content).overflowY).toBe('auto');
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);

    await expect.element(page.getByText('长内容弹窗')).toBeVisible();
    expectElementWithinAppViewport(content);
    await expect.poll(() => content.getBoundingClientRect().width).toBeCloseTo(320 - 32, 0);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(content);

    const closeButton = screen.getByRole('button', { name: '关闭' }).element() as HTMLElement;
    expectElementWithinAppViewport(closeButton);
    content.scrollTop = content.scrollHeight;
    expect(closeButton.getBoundingClientRect().top).toBeLessThanOrEqual(60 + 480);
    await page.getByRole('button', { name: '关闭' }).click();
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });

  it('桌面视口下宽屏弹窗宽度档位保持且无横向溢出', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>桌面宽弹窗</DialogTitle>
          </DialogHeader>
          <p>桌面内容</p>
        </DialogContent>
      </Dialog>,
    );
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    await expect.element(page.getByText('桌面宽弹窗')).toBeVisible();
    expect(content.clientWidth).toBeLessThanOrEqual(672);
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
  });
  it('浮层帧 pointer-events-none 使遮罩空白点击可穿透并关闭弹窗', async () => {
    await setViewport('MOBILE');
    const onOpenChange = vi.fn();
    await renderWithProviders(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>遮罩测试</DialogTitle>
          </DialogHeader>
          <p>点击遮罩关闭</p>
        </DialogContent>
      </Dialog>,
    );
    await expect.element(page.getByText('遮罩测试')).toBeVisible();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]') as HTMLElement;
    expect(overlay).not.toBeNull();
    await page.elementLocator(overlay).click({ position: { x: 5, y: 5 } });
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });
  it('关闭按钮不参与内容流，Header 预留右侧空间且与标题不重叠，Footer 桌面保留底部内边距', async () => {
    await setViewport('MOBILE');
    await renderWithProviders(
      <Dialog open onOpenChange={vi.fn()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>这是一个很长的弹窗标题用于验证关闭按钮不会覆盖标题内容</DialogTitle>
          </DialogHeader>
          <DialogFooter>
            <button type="button">保存</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    const header = document.querySelector('[data-slot="dialog-header"]') as HTMLElement;
    const title = document.querySelector('[data-slot="dialog-title"]') as HTMLElement;
    const close = document.querySelector('[data-slot="dialog-close"]') as HTMLElement;
    const footer = document.querySelector('[data-slot="dialog-footer"]') as HTMLElement;
    await expect.poll(() => header.getBoundingClientRect().top - content.getBoundingClientRect().top).toBeCloseTo(16, 0);
    expect(getComputedStyle(header).paddingRight).toBe('32px');
    const titleRect = title.getBoundingClientRect();
    const closeRect = close.getBoundingClientRect();
    expect(titleRect.right).toBeLessThanOrEqual(closeRect.left);
    expectElementWithinAppViewport(close);
    expect(Number.parseFloat(getComputedStyle(content).paddingBottom)).toBeGreaterThanOrEqual(16);
    expect(Number.parseFloat(getComputedStyle(footer).paddingBottom)).toBeGreaterThanOrEqual(16);
    expect(Number.parseFloat(getComputedStyle(document.querySelector('[data-slot="dialog-close-anchor"]') as HTMLElement).height)).toBe(0);
  });
});
