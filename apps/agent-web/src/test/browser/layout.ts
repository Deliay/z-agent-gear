import { expect } from 'vitest';
import { page } from 'vitest/browser';

export interface ViewportSize {
  width: number;
  height: number;
}

/**
 * 常用视口尺寸预设（覆盖桌面宽屏、标准桌面、平板、移动端及超窄移动端）。
 */
export const VIEWPORTS = {
  DESKTOP_WIDE: { width: 1440, height: 900 },
  DESKTOP: { width: 1280, height: 800 },
  TABLET: { width: 768, height: 1024 },
  MOBILE: { width: 390, height: 844 },
  MOBILE_NARROW: { width: 320, height: 568 },
} as const satisfies Record<string, ViewportSize>;

export type ViewportPreset = keyof typeof VIEWPORTS;

/**
 * 切换真实浏览器视口大小，并等待一帧确保 CSS 媒体查询与布局重排完成。
 */
export async function setViewport(viewport: ViewportPreset | ViewportSize): Promise<void> {
  const size = typeof viewport === 'string' ? VIEWPORTS[viewport] : viewport;
  await page.viewport(size.width, size.height);
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

/**
 * 断言容器（默认 document.documentElement）不存在横向溢出。
 * 真实浏览器中允许 <= 1px 的亚像素取整误差（scrollWidth - clientWidth <= tolerancePx）。
 */
export function expectNoHorizontalOverflow(
  container: HTMLElement | null = document.documentElement,
  tolerancePx = 1,
): void {
  expect(container, 'expectNoHorizontalOverflow: target container must exist').not.toBeNull();
  const el = container!;
  const overflow = el.scrollWidth - el.clientWidth;
  expect(
    overflow,
    `Expected no horizontal overflow (<= ${tolerancePx}px), but scrollWidth=${el.scrollWidth}px, clientWidth=${el.clientWidth}px (overflow=${overflow}px)`,
  ).toBeLessThanOrEqual(tolerancePx);
}

/**
 * 断言指定元素的可见边界盒完全落在当前视口横向范围内。
 */
export function expectElementWithinViewport(
  element: HTMLElement,
  tolerancePx = 1,
): void {
  const rect = element.getBoundingClientRect();
  expect(
    rect.left,
    `Expected element left (${rect.left}px) >= -${tolerancePx}px`,
  ).toBeGreaterThanOrEqual(-tolerancePx);
  expect(
    rect.right,
    `Expected element right (${rect.right}px) <= viewport width (${window.innerWidth}px + ${tolerancePx}px)`,
  ).toBeLessThanOrEqual(window.innerWidth + tolerancePx);
}
