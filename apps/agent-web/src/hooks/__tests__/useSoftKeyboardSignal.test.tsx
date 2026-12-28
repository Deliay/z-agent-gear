import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSoftKeyboardSignal } from '../useSoftKeyboardSignal';
import {
  getViewportKeyboardSnapshot,
  publishViewportKeyboardSnapshot,
  resetViewportKeyboardSignal,
} from '@/lib/viewport-keyboard-signal';

beforeEach(() => {
  resetViewportKeyboardSignal({ transitionSeq: 0 });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
});

afterEach(() => {
  resetViewportKeyboardSignal({ transitionSeq: 0 });
  vi.restoreAllMocks();
});

describe('useSoftKeyboardSignal', () => {
  it('T-CSC-HOOK1 激活时初始化当前 seq，不重放陈旧 dismissed；新递增边沿才回调', () => {
    publishViewportKeyboardSnapshot({ phase: 'dismissed', source: 'visual-overlay', transitionSeq: 1 });
    const onDismissed = vi.fn();
    const { result } = renderHook(() =>
      useSoftKeyboardSignal({ active: true, onDismissed }),
    );
    expect(result.current.transitionSeq).toBe(1);
    expect(onDismissed).not.toHaveBeenCalled();

    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'open', source: 'visual-overlay', transitionSeq: 1 });
    });
    expect(result.current.phase).toBe('open');

    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'dismissed', source: 'visual-overlay', transitionSeq: 2 });
    });
    expect(onDismissed).toHaveBeenCalledTimes(1);
    expect(onDismissed).toHaveBeenCalledWith({
      phase: 'dismissed',
      source: 'visual-overlay',
      transitionSeq: 2,
    });
  });

  it('T-CSC-HOOK2 旋转/缩放复位（phase inactive、seq 不变）不触发 dismissed 回调', () => {
    const onDismissed = vi.fn();
    const { result } = renderHook(() =>
      useSoftKeyboardSignal({ active: true, onDismissed }),
    );
    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'open', source: 'resizes-content', transitionSeq: 0 });
    });
    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'inactive', source: 'none', transitionSeq: 0 });
    });
    expect(result.current.phase).toBe('inactive');
    expect(onDismissed).not.toHaveBeenCalled();
  });

  it('T-CSC-HOOK3 active=false 或卸载后解绑，不再收到回调；重新激活不重放当前 seq', () => {
    const onDismissed = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ active }) => useSoftKeyboardSignal({ active, onDismissed }),
      { initialProps: { active: false } },
    );
    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'open', source: 'visual-overlay', transitionSeq: 1 });
      publishViewportKeyboardSnapshot({ phase: 'dismissed', source: 'visual-overlay', transitionSeq: 2 });
    });
    expect(onDismissed).not.toHaveBeenCalled();

    rerender({ active: true });
    expect(onDismissed).not.toHaveBeenCalled();

    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'open', source: 'visual-overlay', transitionSeq: 2 });
      publishViewportKeyboardSnapshot({ phase: 'dismissed', source: 'visual-overlay', transitionSeq: 3 });
    });
    expect(onDismissed).toHaveBeenCalledTimes(1);

    unmount();
    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'open', source: 'visual-overlay', transitionSeq: 3 });
      publishViewportKeyboardSnapshot({ phase: 'dismissed', source: 'visual-overlay', transitionSeq: 4 });
    });
    expect(onDismissed).toHaveBeenCalledTimes(1);
  });

  it('T-CSC-HOOK4 桌面环境不订阅也不回调', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true });
    const onDismissed = vi.fn();
    renderHook(() => useSoftKeyboardSignal({ active: true, onDismissed }));
    act(() => {
      publishViewportKeyboardSnapshot({ phase: 'dismissed', source: 'resizes-content', transitionSeq: 1 });
    });
    expect(onDismissed).not.toHaveBeenCalled();
    expect(getViewportKeyboardSnapshot().phase).toBe('dismissed');
  });
});
