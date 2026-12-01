import { beforeEach, describe, expect, it } from 'vitest';
import ThemeToggle from './ThemeToggle';
import { renderWithProviders, setViewport } from '@/test/browser';

describe('ThemeToggle (L2 real Chromium)', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.classList.remove('dark', 'light');
  });

  it('在真实浏览器中循环切换 light → dark → system，并同步更新 html.dark 与 localStorage', async () => {
    await setViewport('DESKTOP');
    localStorage.setItem('theme', 'light');

    const screen = await renderWithProviders(<ThemeToggle />);
    const btn = screen.getByRole('button', { name: '明亮模式' });
    await expect.element(btn).toBeVisible();
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    // light -> dark
    await btn.click();
    await expect.element(screen.getByRole('button', { name: '黑暗模式' })).toBeVisible();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('theme')).toBe('dark');

    // dark -> system
    await screen.getByRole('button', { name: '黑暗模式' }).click();
    await expect.element(screen.getByRole('button', { name: '跟随系统' })).toBeVisible();
    expect(localStorage.getItem('theme')).toBe('system');

    // system -> light
    await screen.getByRole('button', { name: '跟随系统' }).click();
    await expect.element(screen.getByRole('button', { name: '明亮模式' })).toBeVisible();
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem('theme')).toBe('light');
  });
});
