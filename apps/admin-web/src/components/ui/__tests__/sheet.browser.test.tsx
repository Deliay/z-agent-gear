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
  it('桌面端抽屉保留基础底部/顶部内边距，Footer 不重复叠加安全区 padding，Header 预留关闭按钮空间', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(
      <Sheet open onOpenChange={vi.fn()}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>很长的抽屉标题用于验证关闭按钮不会覆盖标题内容</SheetTitle>
          </SheetHeader>
          <div>抽屉正文</div>
          <SheetFooter>
            <button type="button">保存</button>
          </SheetFooter>
        </SheetContent>
      </Sheet>,
    );
    await expect.element(page.getByText('抽屉正文')).toBeVisible();
    const content = document.querySelector('[data-slot="sheet-content"]') as HTMLElement;
    const header = document.querySelector('[data-slot="sheet-header"]') as HTMLElement;
    const title = document.querySelector('[data-slot="sheet-title"]') as HTMLElement;
    const close = document.querySelector('[data-slot="sheet-close"]') as HTMLElement;
    const footer = document.querySelector('[data-slot="sheet-footer"]') as HTMLElement;
    expect(Number.parseFloat(getComputedStyle(content).paddingBottom)).toBeCloseTo(20, 0);
    expect(Number.parseFloat(getComputedStyle(content).paddingTop)).toBeCloseTo(20, 0);
    expect(Number.parseFloat(getComputedStyle(footer).paddingBottom)).toBe(0);
    await expect.poll(() => header.getBoundingClientRect().top - content.getBoundingClientRect().top).toBeCloseTo(20, 0);
    expect(getComputedStyle(header).paddingRight).toBe('32px');
    await expect.poll(() => title.getBoundingClientRect().right).toBeLessThanOrEqual(close.getBoundingClientRect().left);
  });
  it('左侧抽屉在窄屏键盘覆盖帧下贴左且全高落于有效视口帧内', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 60 });
    await renderWithProviders(
      <Sheet open onOpenChange={vi.fn()}>
        <SheetContent side="left" className="sm:max-w-[260px]">
          <SheetHeader>
            <SheetTitle>后台导航</SheetTitle>
          </SheetHeader>
          <div className="space-y-3">
            {Array.from({ length: 40 }, (_, index) => (
              <p key={index}>导航项 {index + 1}</p>
            ))}
          </div>
        </SheetContent>
      </Sheet>,
    );
    await expect.element(page.getByText('后台导航')).toBeVisible();
    await expect.poll(() => {
      const el = document.querySelector('[data-slot="sheet-content"]') as HTMLElement | null;
      return el ? el.getBoundingClientRect().left : Number.POSITIVE_INFINITY;
    }).toBeCloseTo(0, 0);
    const content = document.querySelector('[data-slot="sheet-content"]') as HTMLElement;
    expect(content.getAttribute('data-side')).toBe('left');
    expect(content.className).toContain('mr-auto');
    expect(content.getBoundingClientRect().top).toBeCloseTo(60, 0);
    expect(content.getBoundingClientRect().height).toBeCloseTo(480, 0);
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
  });
});
