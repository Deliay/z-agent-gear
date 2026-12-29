import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Route, Routes } from 'react-router-dom';
import AdminLayout from '../AdminLayout';
import WorkloadFormDialog from '../cloud-workloads/WorkloadFormDialog';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
  expectNoDocumentVerticalScroll,
} from '@/test/browser';

const admin = { id: '1', username: 'admin', mustChangePassword: false };

function renderAdmin() {
  return renderWithProviders(
    <Routes>
      <Route element={<AdminLayout />}>
        <Route path="/models" element={<div data-testid="admin-content">模型配置内容</div>} />
      </Route>
    </Routes>,
    { initialEntries: ['/models'], auth: { token: 'token', admin } },
  );
}

describe('AdminLayout（real Chromium 动态可用区）', () => {
  it('移动端外壳高度跟随有效视口，主内容内部滚动且根滚动锁定，抽屉落入有效视口帧', async () => {
    await setViewport('MOBILE');
    setAppViewportOverride({ heightPx: 600, offsetTopPx: 40 });
    await renderAdmin();
    await expect.element(page.getByTestId('admin-content')).toBeVisible();

    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(true);
    const root = document.querySelector('.h-app-viewport') as HTMLElement;
    expect(root.className).toContain('h-app-viewport');
    expect(root.getBoundingClientRect().height).toBeCloseTo(600, 0);
    expect(getComputedStyle(root).overflowY).not.toBe('auto');
    const main = document.getElementById('main-content') as HTMLElement;
    expect(getComputedStyle(main).overflowY).toBe('auto');
    expect(main.className).toContain('min-h-0');
    expectNoHorizontalOverflow(document.documentElement);
    expectNoDocumentVerticalScroll();

    await page.getByRole('button', { name: '打开导航菜单' }).click();
    const sheet = document.querySelector('[data-slot="sheet-content"]') as HTMLElement;
    await expect.element(page.getByRole('dialog')).toBeVisible();
    await expect.poll(() => sheet.getBoundingClientRect().left).toBeGreaterThanOrEqual(-1);
    await expect.poll(() => sheet.getBoundingClientRect().top).toBeGreaterThanOrEqual(39);
    expect(sheet.getBoundingClientRect().top).toBeCloseTo(40, 0);
    expect(sheet.getBoundingClientRect().height).toBeCloseTo(600, 0);
    expectElementWithinAppViewport(sheet);
  });

  it('桌面视口保持两栏布局且高度贴合视口', async () => {
    await setViewport('DESKTOP');
    await renderAdmin();
    await expect.element(page.getByTestId('admin-content')).toBeVisible();
    const root = document.querySelector('.h-app-viewport') as HTMLElement;
    expect(root.getBoundingClientRect().height).toBeCloseTo(800, 0);
    expect(getComputedStyle(root).display).toBe('grid');
    expectNoHorizontalOverflow(document.documentElement);
    expectNoDocumentVerticalScroll();
  });
  it('业务弹窗叠在管理后台外壳之上时同样落于有效视口帧内', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await renderWithProviders(
      <Routes>
        <Route element={<AdminLayout />}>
          <Route
            path="/cloud-workloads"
            element={
              <WorkloadFormDialog open onOpenChange={() => {}} onSave={vi.fn().mockResolvedValue(undefined)} />
            }
          />
        </Route>
      </Routes>,
      { initialEntries: ['/cloud-workloads'], auth: { token: 'token', admin } },
    );
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expectElementWithinAppViewport(content);
    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(true);
    expectNoDocumentVerticalScroll();
    expectNoHorizontalOverflow(document.documentElement);
    await page.getByRole('button', { name: '关闭' }).click();
  });
});
