import { describe, expect, it } from 'vitest';
import {
  LAYOUT_COMPACT_MIN,
  LAYOUT_WIDE_MIN,
  WIDE_DENSE_MAX,
  WIDE_META_ATTENTION_MIN,
  WIDE_META_FULL_MIN,
  WIDE_STATUS_INLINE_MIN,
  resolveLayoutMetrics,
  resolveLayoutTier,
} from '../container-layout';

describe('container-layout 纯函数（T-SHC-CL）', () => {
  it('T-SHC-CL1 边界值：1024/1023/640/639 正确分档', () => {
    expect(LAYOUT_WIDE_MIN).toBe(1024);
    expect(LAYOUT_COMPACT_MIN).toBe(640);
    expect(resolveLayoutTier(1024)).toBe('wide');
    expect(resolveLayoutTier(1023)).toBe('compact');
    expect(resolveLayoutTier(640)).toBe('compact');
    expect(resolveLayoutTier(639)).toBe('narrow');
  });

  it('T-SHC-CL2 allowHorizontal 仅 wide 为真', () => {
    expect(resolveLayoutMetrics(1440).allowHorizontal).toBe(true);
    expect(resolveLayoutMetrics(1024).allowHorizontal).toBe(true);
    expect(resolveLayoutMetrics(1023).allowHorizontal).toBe(false);
    expect(resolveLayoutMetrics(640).allowHorizontal).toBe(false);
    expect(resolveLayoutMetrics(639).allowHorizontal).toBe(false);
  });

  it('T-SHC-CL3 wide 紧边界密度与次要元信息级别仅影响呈现，不改变档位', () => {
    expect(WIDE_DENSE_MAX).toBe(1104);
    expect(WIDE_META_ATTENTION_MIN).toBe(1240);
    expect(WIDE_META_FULL_MIN).toBe(1680);
    expect(WIDE_STATUS_INLINE_MIN).toBe(1440);
    expect(resolveLayoutMetrics(1024)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'dense', wideMeta: 'minimal', wideStatus: 'menu' });
    expect(resolveLayoutMetrics(1103)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'dense', wideMeta: 'minimal', wideStatus: 'menu' });
    expect(resolveLayoutMetrics(1104)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'minimal', wideStatus: 'menu' });
    expect(resolveLayoutMetrics(1239)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'minimal', wideStatus: 'menu' });
    expect(resolveLayoutMetrics(1240)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'attention', wideStatus: 'menu' });
    expect(resolveLayoutMetrics(1264)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'attention', wideStatus: 'menu' });
    expect(resolveLayoutMetrics(1439)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'attention', wideStatus: 'menu' });
    expect(resolveLayoutMetrics(1440)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'attention', wideStatus: 'inline' });
    expect(resolveLayoutMetrics(1600)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'attention', wideStatus: 'inline' });
    expect(resolveLayoutMetrics(1679)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'attention', wideStatus: 'inline' });
    expect(resolveLayoutMetrics(1680)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full', wideMeta: 'full', wideStatus: 'inline' });
    expect(resolveLayoutMetrics(1023)).toEqual({ tier: 'compact', allowHorizontal: false, density: 'full', wideMeta: 'full', wideStatus: 'inline' });
    expect(resolveLayoutMetrics(639)).toEqual({ tier: 'narrow', allowHorizontal: false, density: 'full', wideMeta: 'full', wideStatus: 'inline' });
  });

  it('T-SHC-CL4 非有限/0/负宽度安全回退为 narrow', () => {
    for (const width of [0, -1, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveLayoutMetrics(width)).toEqual({ tier: 'narrow', allowHorizontal: false, density: 'full', wideMeta: 'full', wideStatus: 'inline' });
      expect(resolveLayoutTier(width)).toBe('narrow');
    }
  });
});
