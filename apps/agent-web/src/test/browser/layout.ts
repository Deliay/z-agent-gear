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

export interface AppViewportOverride {
  heightPx?: number;
  offsetTopPx?: number;
}

/**
 * 在根级注入 --app-viewport-height / --app-viewport-offset-top 模拟软键盘覆盖与 iOS offsetTop。
 * 真实浏览器下用于覆盖动态视口与偏移场景，afterEach 由 setup 清理。
 */
export function setAppViewportOverride({ heightPx, offsetTopPx }: AppViewportOverride): void {
  const style = document.documentElement.style;
  if (heightPx !== undefined) style.setProperty('--app-viewport-height', `${heightPx}px`);
  if (offsetTopPx !== undefined) style.setProperty('--app-viewport-offset-top', `${offsetTopPx}px`);
  window.dispatchEvent(new Event('app-viewport-frame-change'));
}

export function clearAppViewportOverride(): void {
  document.documentElement.style.removeProperty('--app-viewport-height');
  document.documentElement.style.removeProperty('--app-viewport-offset-top');
  window.dispatchEvent(new Event('app-viewport-frame-change'));
}

function parsePx(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed.endsWith('px')) return null;
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 断言元素完整落入有效视口帧（top = offsetTop，height = app viewport height）。
 * 未注入覆盖值时退化为当前真实 window 视口。
 */
export function expectElementWithinAppViewport(
  element: HTMLElement,
  options: { tolerancePx?: number } = {},
): void {
  const tolerance = options.tolerancePx ?? 1;
  const style = document.documentElement.style;
  const height =
    parsePx(style.getPropertyValue('--app-viewport-height')) ?? window.innerHeight;
  const offsetTop = parsePx(style.getPropertyValue('--app-viewport-offset-top')) ?? 0;
  const rect = element.getBoundingClientRect();
  expect(
    rect.top,
    `Expected element top (${rect.top}px) >= app viewport top (${offsetTop}px - ${tolerance}px)`,
  ).toBeGreaterThanOrEqual(offsetTop - tolerance);
  expect(
    rect.bottom,
    `Expected element bottom (${rect.bottom}px) <= app viewport bottom (${offsetTop + height}px + ${tolerance}px)`,
  ).toBeLessThanOrEqual(offsetTop + height + tolerance);
  expect(
    rect.left,
    `Expected element left (${rect.left}px) >= -${tolerance}px`,
  ).toBeGreaterThanOrEqual(-tolerance);
  expect(
    rect.right,
    `Expected element right (${rect.right}px) <= viewport width (${window.innerWidth}px + ${tolerance}px)`,
  ).toBeLessThanOrEqual(window.innerWidth + tolerance);
}

/**
 * 断言根文档不存在纵向多余滚动（唯一滚动应发生在页面内容区/浮层内部）。
 */
export function expectNoDocumentVerticalScroll(tolerancePx = 1): void {
  const el = document.documentElement;
  const overflow = el.scrollHeight - el.clientHeight;
  expect(
    overflow,
    `Expected no document vertical scroll (<= ${tolerancePx}px), but scrollHeight=${el.scrollHeight}px, clientHeight=${el.clientHeight}px`,
  ).toBeLessThanOrEqual(tolerancePx);
}
