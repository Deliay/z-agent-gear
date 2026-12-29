import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useDebouncedValue } from '../useDebouncedValue';

describe('useDebouncedValue', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('快速连续变更仅在延迟窗口结束后输出最终稳定值', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ value }) => useDebouncedValue(value, 300), {
      initialProps: { value: 'a' },
    });
    expect(result.current).toBe('a');

    rerender({ value: 'ab' });
    rerender({ value: 'abc' });
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(result.current).toBe('a');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe('abc');

    rerender({ value: 'abcd' });
    rerender({ value: 'abcde' });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current).toBe('abcde');
  });

  it('delayMs <= 0 时立即同步值', () => {
    const { result, rerender } = renderHook(
      ({ value }) => useDebouncedValue(value, 0),
      { initialProps: { value: 'x' } },
    );
    rerender({ value: 'y' });
    expect(result.current).toBe('y');
  });
});
