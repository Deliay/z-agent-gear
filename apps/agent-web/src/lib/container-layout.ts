/**
 * 容器宽度驱动的离散布局档位（Issue #945）。
 *
 * 纯函数、无 DOM/React 依赖：调用方不重复推导 1024/640 阈值。
 * - wide：>= 1024px（允许左右分栏与布局预设）
 * - compact：640px ~ 1023px
 * - narrow：< 640px
 *
 * `density` 仅描述 wide 档内部工具栏的呈现密度，不改变档位语义。
 */

export const LAYOUT_WIDE_MIN = 1024;
export const LAYOUT_COMPACT_MIN = 640;
/** wide 紧边界内部密度上限（含下界不含上界）；>= 该值使用完整文本工具栏 */
export const WIDE_DENSE_MAX = 1104;
/** wide 档次要元信息（需要关注摘要）内联展示的最小宽度；不足时收纳进「更多操作」 */
export const WIDE_META_ATTENTION_MIN = 1240;
/** wide 档来源元信息（分叉自/接力自）内联展示的最小宽度；不足时收纳进「更多操作」 */
export const WIDE_META_FULL_MIN = 1680;
/** wide 档次要状态徽标（已归档/终端接管中等）内联展示的最小宽度；不足时收纳进「更多操作」 */
export const WIDE_STATUS_INLINE_MIN = 1440;

export type LayoutTier = 'wide' | 'compact' | 'narrow';
export type ToolbarDensity = 'full' | 'dense';
/** wide 档次要元信息的内联展示级别（不改变档位语义） */
export type WideMetaMode = 'minimal' | 'attention' | 'full';
/** wide 档次要状态徽标的展示方式：menu=收纳进更多菜单，inline=左簇内联 */
export type WideStatusMode = 'menu' | 'inline';

export interface LayoutMetrics {
  tier: LayoutTier;
  allowHorizontal: boolean;
  density: ToolbarDensity;
  wideMeta: WideMetaMode;
  wideStatus: WideStatusMode;
}

export function resolveLayoutTier(width: number): LayoutTier {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  if (safeWidth >= LAYOUT_WIDE_MIN) return 'wide';
  if (safeWidth >= LAYOUT_COMPACT_MIN) return 'compact';
  return 'narrow';
}

export function resolveLayoutMetrics(width: number): LayoutMetrics {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const tier = resolveLayoutTier(safeWidth);
  const wideMeta: WideMetaMode =
    tier !== 'wide'
      ? 'full'
      : safeWidth < WIDE_META_ATTENTION_MIN
        ? 'minimal'
        : safeWidth < WIDE_META_FULL_MIN
          ? 'attention'
          : 'full';
  const wideStatus: WideStatusMode =
    tier === 'wide' && safeWidth < WIDE_STATUS_INLINE_MIN ? 'menu' : 'inline';
  return {
    tier,
    allowHorizontal: tier === 'wide',
    density: tier === 'wide' && safeWidth < WIDE_DENSE_MAX ? 'dense' : 'full',
    wideMeta,
    wideStatus,
  };
}
