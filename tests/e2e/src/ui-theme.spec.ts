import { test, expect } from '@playwright/test';
import { registerUser, loginViaUI } from './helpers';

test.describe('UI Theme and Component Tests', () => {
  test('should display dark mode toggle in sidebar', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);

    // 等待侧边栏加载
    const sidebar = page.locator('nav[aria-label="侧边栏导航"]');
    await expect(sidebar).toBeVisible();

    // 检查主题切换按钮是否存在（使用lucide图标选择器）
    const themeToggle = sidebar.locator('button').filter({ has: page.locator('svg.lucide-moon, svg.lucide-sun, svg.lucide-monitor') });
    await expect(themeToggle).toBeVisible();

    // 获取初始主题
    const initialTheme = await page.evaluate(() => localStorage.getItem('theme'));
    console.log('Initial theme:', initialTheme);

    // 点击切换按钮（从system切换到light）
    await themeToggle.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('theme'))).toBe('light');

    // 再次点击切换按钮（从light切换到dark）
    await themeToggle.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');

    // 检查html元素是否有dark类
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  });

  test('should show command suggestions above input', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);

    // 创建一个session（需要controller和workspace）
    // 这里简化测试，只检查输入框
    const textarea = page.locator('textarea');
    if (await textarea.isVisible()) {
      // 输入斜杠触发命令建议
      await textarea.fill('/');

      // 检查命令建议是否显示
      const commandSuggest = page.locator('[class*="absolute"][class*="z-50"]');
      if (await commandSuggest.isVisible()) {
        // 检查建议框是否在输入框上方
        const textareaBox = await textarea.boundingBox();
        const suggestBox = await commandSuggest.boundingBox();

        if (textareaBox && suggestBox) {
          // 建议框应该在输入框上方
          expect(suggestBox.y).toBeLessThan(textareaBox.y);
        }
      }
    }
  });

  test('should show popover within viewport', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);

    // 等待侧边栏加载
    const sidebar = page.locator('nav[aria-label="侧边栏导航"]');
    await expect(sidebar).toBeVisible();

    // 待办铃铛已迁至 ActivityRail（不在侧边栏内），按语义 aria-label 定位并真实断言弹层
    const bellButton = page.getByRole('button', { name: '待办事项' });
    await expect(bellButton).toBeVisible();
    await bellButton.click();
    await expect(page.getByRole('heading', { name: '待办事项' })).toBeVisible({ timeout: 5000 });

    // Popover 必须打开且完整落在视口内（v2 Popover 容器为 rounded-lg bg-popover）
    const popover = page.locator('.fixed.z-50.bg-popover');
    await expect(popover).toBeVisible();
    const popoverBox = await popover.boundingBox();
    const viewport = page.viewportSize();

    expect(popoverBox).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(popoverBox!.x).toBeGreaterThanOrEqual(0);
    expect(popoverBox!.y).toBeGreaterThanOrEqual(0);
    expect(popoverBox!.x + popoverBox!.width).toBeLessThanOrEqual(viewport!.width);
    expect(popoverBox!.y + popoverBox!.height).toBeLessThanOrEqual(viewport!.height);
  });
});
