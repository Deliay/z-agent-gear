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
export const APP_VIEWPORT_FRAME_CHANGE_EVENT = 'app-viewport-frame-change';

function dispatchViewportFrameChange(): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new Event(APP_VIEWPORT_FRAME_CHANGE_EVENT));
  } catch {
    // 事件派发异常静默降级
  }
}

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
    let changed = false;
    if (style.getPropertyValue(VIEWPORT_HEIGHT_VAR) !== heightValue) {
      style.setProperty(VIEWPORT_HEIGHT_VAR, heightValue);
      changed = true;
    }
    if (style.getPropertyValue(VIEWPORT_OFFSET_TOP_VAR) !== offsetTopValue) {
      style.setProperty(VIEWPORT_OFFSET_TOP_VAR, offsetTopValue);
      changed = true;
    }
    if (changed) dispatchViewportFrameChange();
  } catch {
    // 视口同步异常静默降级，不得阻断应用渲染
  }
}

export function clearViewportOverride(): void {
  if (typeof document === 'undefined') return;
  try {
    const style = document.documentElement.style;
    let changed = false;
    if (style.getPropertyValue(VIEWPORT_HEIGHT_VAR)) {
      style.removeProperty(VIEWPORT_HEIGHT_VAR);
      changed = true;
    }
    if (style.getPropertyValue(VIEWPORT_OFFSET_TOP_VAR)) {
      style.removeProperty(VIEWPORT_OFFSET_TOP_VAR);
      changed = true;
    }
    if (changed) dispatchViewportFrameChange();
  } catch {
    // 视口同步异常静默降级
  }
}

export type ViewportKeyboardPhase = 'inactive' | 'open' | 'dismissed';
export type ViewportKeyboardSource = 'visual-overlay' | 'resizes-content' | 'none';

export interface ViewportKeyboardSnapshot {
  phase: ViewportKeyboardPhase;
  source: ViewportKeyboardSource;
  /** 仅真实 open -> dismissed 边沿递增（旋转/缩放/卸载复位不递增） */
  transitionSeq: number;
}

export interface SoftKeyboardSignalState {
  snapshot: ViewportKeyboardSnapshot;
  baselineHeight: number | null;
}

export interface SoftKeyboardSignalInput {
  isMobile: boolean;
  hasVisualViewport: boolean;
  scale: number;
  override: ViewportOverride | null;
  /** override 生效时为 override.height，否则为布局视口高度 */
  effectiveHeight: number;
  layoutHeight: number;
  orientationReset?: boolean;
  thresholdPx?: number;
}

export const INITIAL_KEYBOARD_SNAPSHOT: ViewportKeyboardSnapshot = {
  phase: 'inactive',
  source: 'none',
  transitionSeq: 0,
};

function resetKeyboardSignal(
  prev: SoftKeyboardSignalState,
): SoftKeyboardSignalState {
  return {
    snapshot: {
      phase: 'inactive',
      source: 'none',
      transitionSeq: prev.snapshot.transitionSeq,
    },
    baselineHeight: null,
  };
}

/**
 * 软键盘生命周期只读信号派生（纯函数）。
 *
 * 仅由既有 ViewportHeightSync 在同一 rAF 合批中调用：
 * - iOS 覆盖模式：override 生效 -> open；清除且前态为 open -> dismissed（仅此路径递增 seq）
 * - Chromium resizes-content：有效高度相对方向内最大基线收缩超过阈值 -> open；恢复 -> dismissed
 * - 缩放守卫优先于 open -> dismissed 判定；旋转/卸载/不适用环境复位 inactive 且不产生 dismissed
 * - dismissed 保持稳定直到下一次真实 open 或显式复位
 */
export function deriveSoftKeyboardSignal(
  prev: SoftKeyboardSignalState,
  input: SoftKeyboardSignalInput,
): SoftKeyboardSignalState {
  const {
    isMobile,
    hasVisualViewport,
    scale,
    override,
    effectiveHeight,
    layoutHeight,
    orientationReset,
    thresholdPx,
  } = input;

  const threshold =
    typeof thresholdPx === 'number' && Number.isFinite(thresholdPx) && thresholdPx >= 0
      ? thresholdPx
      : VIEWPORT_KEYBOARD_THRESHOLD_PX;

  if (
    orientationReset ||
    !isMobile ||
    !hasVisualViewport ||
    !Number.isFinite(scale) ||
    Math.abs(scale - 1) > VIEWPORT_SCALE_EPSILON ||
    !Number.isFinite(effectiveHeight) ||
    effectiveHeight <= 0 ||
    !Number.isFinite(layoutHeight) ||
    layoutHeight <= 0
  ) {
    return resetKeyboardSignal(prev);
  }

  const prevSnapshot = prev.snapshot;
  const prevBaseline =
    prev.baselineHeight !== null &&
    Number.isFinite(prev.baselineHeight) &&
    prev.baselineHeight > 0
      ? prev.baselineHeight
      : null;

  if (override) {
    const source: ViewportKeyboardSource = 'visual-overlay';
    const baseline = Math.max(prevBaseline ?? layoutHeight, layoutHeight, effectiveHeight);
    return {
      snapshot: {
        phase: 'open',
        source,
        transitionSeq: prevSnapshot.transitionSeq,
      },
      baselineHeight: baseline,
    };
  }

  const baseline = Math.max(prevBaseline ?? effectiveHeight, effectiveHeight);
  const contraction = baseline - effectiveHeight;

  if (contraction > threshold) {
    return {
      snapshot: {
        phase: 'open',
        source: 'resizes-content',
        transitionSeq: prevSnapshot.transitionSeq,
      },
      baselineHeight: baseline,
    };
  }

  if (prevSnapshot.phase === 'open') {
    return {
      snapshot: {
        phase: 'dismissed',
        source: prevSnapshot.source === 'none' ? 'resizes-content' : prevSnapshot.source,
        transitionSeq: prevSnapshot.transitionSeq + 1,
      },
      baselineHeight: baseline,
    };
  }

  if (prevSnapshot.phase === 'dismissed') {
    return {
      snapshot: prevSnapshot,
      baselineHeight: baseline,
    };
  }

  return {
    snapshot: {
      phase: 'inactive',
      source: 'none',
      transitionSeq: prevSnapshot.transitionSeq,
    },
    baselineHeight: baseline,
  };
}
