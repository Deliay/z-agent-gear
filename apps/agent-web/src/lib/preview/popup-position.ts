/**
 * 批注弹层视口定位纯函数（提案 §5.1 / 实现计划 FE-10）：
 * 固定层 + 上下翻转 + 水平钳制 + 最大高度内部滚动。
 */
export interface PopupRectLike {
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface PopupViewport {
  width: number;
  height: number;
}

export interface PopupSize {
  width: number;
  height: number;
}

export interface PopupPosition {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: 'above' | 'below';
}

export const POPUP_MARGIN = 8;
export const POPUP_GAP = 8;
export const POPUP_FALLBACK_WIDTH = 288;
export const POPUP_FALLBACK_HEIGHT = 160;

export function normalizePopupRect(rect?: PopupRectLike | null): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
} | null {
  if (!rect) return null;
  const left = rect.left ?? rect.x;
  const top = rect.top ?? rect.y;
  const right = rect.right ?? (left !== undefined && rect.width !== undefined ? left + rect.width : undefined);
  const bottom = rect.bottom ?? (top !== undefined && rect.height !== undefined ? top + rect.height : undefined);
  if (
    left === undefined || top === undefined || right === undefined || bottom === undefined ||
    !Number.isFinite(left) || !Number.isFinite(top) || !Number.isFinite(right) || !Number.isFinite(bottom)
  ) {
    return null;
  }
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export function computePopupPosition(
  anchorRaw: PopupRectLike | null | undefined,
  viewport: PopupViewport,
  size: PopupSize,
): PopupPosition {
  const anchor = normalizePopupRect(anchorRaw);
  const viewportWidth = Math.max(0, viewport.width);
  const viewportHeight = Math.max(0, viewport.height);
  const measuredWidth = size.width > 0 ? size.width : POPUP_FALLBACK_WIDTH;
  const width = Math.min(measuredWidth, Math.max(0, viewportWidth - POPUP_MARGIN * 2));
  const maxLeft = Math.max(POPUP_MARGIN, viewportWidth - width - POPUP_MARGIN);

  const desiredLeft = anchor ? anchor.left : POPUP_MARGIN;
  const left = Math.min(maxLeft, Math.max(POPUP_MARGIN, desiredLeft));

  const measuredHeight = size.height > 0 ? size.height : POPUP_FALLBACK_HEIGHT;
  const anchorTop = anchor ? anchor.top : POPUP_MARGIN;
  const anchorBottom = anchor ? anchor.bottom : POPUP_MARGIN;

  const spaceBelow = Math.max(0, viewportHeight - POPUP_MARGIN - (anchorBottom + POPUP_GAP));
  const spaceAbove = Math.max(0, anchorTop - POPUP_GAP - POPUP_MARGIN);
  const placement: 'above' | 'below' =
    spaceBelow < measuredHeight && spaceAbove > spaceBelow ? 'above' : 'below';

  if (placement === 'above') {
    const maxHeight = Math.max(0, spaceAbove);
    const height = Math.min(measuredHeight, maxHeight);
    const top = Math.max(POPUP_MARGIN, anchorTop - POPUP_GAP - height);
    return { left, top, width, maxHeight, placement };
  }

  const rawTop = anchorBottom + POPUP_GAP;
  const maxHeight = Math.max(0, Math.min(viewportHeight - POPUP_MARGIN - rawTop, viewportHeight - POPUP_MARGIN * 2));
  const top = Math.min(
    Math.max(POPUP_MARGIN, rawTop),
    Math.max(POPUP_MARGIN, viewportHeight - POPUP_MARGIN),
  );
  return { left, top, width, maxHeight, placement };
}
