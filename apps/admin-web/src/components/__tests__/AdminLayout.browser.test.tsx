import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Route, Routes } from 'react-router-dom';
import AdminLayout from '../AdminLayout';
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
});
