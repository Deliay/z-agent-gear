// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLocateFeedback } from '../useLocateFeedback';

describe('useLocateFeedback（T-LOC1~3）', () => {
  it('T-LOC1 markFailed / markLocated 按 id 增删且不误伤其他 id', () => {
    const { result } = renderHook(() => useLocateFeedback(['c1', 'c2']));
    act(() => result.current.markFailed('c1'));
    act(() => result.current.markFailed('c2'));
    expect(Array.from(result.current.locateFailedIds).sort()).toEqual(['c1', 'c2']);
    act(() => result.current.markLocated('c1'));
    expect(Array.from(result.current.locateFailedIds)).toEqual(['c2']);
  });

  it('T-LOC2 批注删除 / resetKey 变化自动清理失败标记', () => {
    const { result, rerender } = renderHook(
      ({ ids, key }) => useLocateFeedback(ids, key),
      { initialProps: { ids: ['c1', 'c2'], key: 'v1' } },
    );
    act(() => {
      result.current.markFailed('c1');
      result.current.markFailed('c2');
    });
    rerender({ ids: ['c2'], key: 'v1' });
    expect(Array.from(result.current.locateFailedIds)).toEqual(['c2']);
    rerender({ ids: ['c2'], key: 'v2' });
    expect(Array.from(result.current.locateFailedIds)).toEqual([]);
  });

  it('T-LOC3 reset 清空且卸载不抛错、实例隔离', () => {
    const first = renderHook(() => useLocateFeedback(['c1']));
    const second = renderHook(() => useLocateFeedback(['c1']));
    act(() => first.result.current.markFailed('c1'));
    expect(first.result.current.locateFailedIds.has('c1')).toBe(true);
    expect(second.result.current.locateFailedIds.has('c1')).toBe(false);
    act(() => first.result.current.reset());
    expect(first.result.current.locateFailedIds.size).toBe(0);
    expect(() => first.unmount()).not.toThrow();
  });
});
