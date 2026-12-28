export interface ViewportOverrideInput {
  visualHeight: number;
  offsetTop: number;
  scale: number;
  layoutHeight: number;
  isMobile: boolean;
  thresholdPx?: number;
}

export interface ViewportOverride {
  height: number;
  offsetTop: number;
}

export const VIEWPORT_KEYBOARD_THRESHOLD_PX = 120;
export const VIEWPORT_SCALE_EPSILON = 0.05;

const VIEWPORT_HEIGHT_VAR = '--app-viewport-height';
const VIEWPORT_OFFSET_TOP_VAR = '--app-viewport-offset-top';

export function resolveViewportOverride({
  visualHeight,
  offsetTop,
  scale,
  layoutHeight,
  isMobile,
  thresholdPx = VIEWPORT_KEYBOARD_THRESHOLD_PX,
}: ViewportOverrideInput): ViewportOverride | null {
  if (!isMobile) return null;
  if (!Number.isFinite(visualHeight) || visualHeight <= 0) return null;
  if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return null;
  if (!Number.isFinite(scale) || Math.abs(scale - 1) > VIEWPORT_SCALE_EPSILON) return null;
  if (!Number.isFinite(thresholdPx) || thresholdPx < 0) return null;
  if (layoutHeight - visualHeight <= thresholdPx) return null;
  const safeOffsetTop = Number.isFinite(offsetTop) && offsetTop > 0 ? offsetTop : 0;
  return { height: visualHeight, offsetTop: safeOffsetTop };
}

export function isMobileViewportEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const coarsePointer =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints ?? 0 : 0;
    return maxTouchPoints > 0 || coarsePointer;
  } catch {
    return false;
  }
}

export function applyViewportOverride(override: ViewportOverride): void {
  if (typeof document === 'undefined') return;
  try {
    const style = document.documentElement.style;
    const heightValue = `${override.height}px`;
    const offsetTopValue = `${Number.isFinite(override.offsetTop) && override.offsetTop > 0 ? override.offsetTop : 0}px`;
    if (style.getPropertyValue(VIEWPORT_HEIGHT_VAR) !== heightValue) {
      style.setProperty(VIEWPORT_HEIGHT_VAR, heightValue);
    }
    if (style.getPropertyValue(VIEWPORT_OFFSET_TOP_VAR) !== offsetTopValue) {
      style.setProperty(VIEWPORT_OFFSET_TOP_VAR, offsetTopValue);
    }
  } catch {
    // 视口同步异常静默降级，不得阻断应用渲染
  }
}

export function clearViewportOverride(): void {
  if (typeof document === 'undefined') return;
  try {
    const style = document.documentElement.style;
    if (style.getPropertyValue(VIEWPORT_HEIGHT_VAR)) {
      style.removeProperty(VIEWPORT_HEIGHT_VAR);
    }
    if (style.getPropertyValue(VIEWPORT_OFFSET_TOP_VAR)) {
      style.removeProperty(VIEWPORT_OFFSET_TOP_VAR);
    }
  } catch {
    // 视口同步异常静默降级
  }
}
