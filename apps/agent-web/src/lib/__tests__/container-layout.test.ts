import { describe, expect, it } from 'vitest';
import {
  LAYOUT_COMPACT_MIN,
  LAYOUT_WIDE_MIN,
  WIDE_DENSE_MAX,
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

  it('T-SHC-CL3 wide 紧边界密度仅影响呈现密度，不改变档位', () => {
    expect(WIDE_DENSE_MAX).toBe(1400);
    expect(resolveLayoutMetrics(1024)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'dense' });
    expect(resolveLayoutMetrics(1103)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'dense' });
    expect(resolveLayoutMetrics(1104)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'dense' });
    expect(resolveLayoutMetrics(1399)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'dense' });
    expect(resolveLayoutMetrics(1400)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full' });
    expect(resolveLayoutMetrics(1440)).toEqual({ tier: 'wide', allowHorizontal: true, density: 'full' });
    expect(resolveLayoutMetrics(1023)).toEqual({ tier: 'compact', allowHorizontal: false, density: 'full' });
    expect(resolveLayoutMetrics(639)).toEqual({ tier: 'narrow', allowHorizontal: false, density: 'full' });
  });

  it('T-SHC-CL4 非有限/0/负宽度安全回退为 narrow', () => {
    for (const width of [0, -1, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveLayoutMetrics(width)).toEqual({ tier: 'narrow', allowHorizontal: false, density: 'full' });
      expect(resolveLayoutTier(width)).toBe('narrow');
    }
  });
});
