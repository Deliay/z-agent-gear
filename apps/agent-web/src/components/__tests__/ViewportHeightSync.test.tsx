import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import ViewportHeightSync from '../ViewportHeightSync';
import { clearViewportOverride } from '@/lib/viewport-height';
import {
  getViewportKeyboardSnapshot,
  resetViewportKeyboardSignal,
  subscribeViewportKeyboard,
} from '@/lib/viewport-keyboard-signal';

interface MockVisualViewport {
  height: number;
  offsetTop: number;
  scale: number;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  trigger: (type: string) => void;
}

let vv: MockVisualViewport;
let rafQueue: Map<number, FrameRequestCallback>;
let rafId: number;

function flushRaf() {
  const callbacks = [...rafQueue.values()];
  rafQueue.clear();
  for (const callback of callbacks) callback(16);
}

function setVisualViewport(mock: MockVisualViewport | undefined) {
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: mock,
  });
}

beforeEach(() => {
  clearViewportOverride();
  resetViewportKeyboardSignal({ transitionSeq: 0 });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
  const listeners = new Map<string, Set<EventListener>>();
  vv = {
    height: 760,
    offsetTop: 0,
    scale: 1,
    addEventListener: vi.fn((type: string, listener: EventListener) => {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(listener);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, listener: EventListener) => {
      listeners.get(type)?.delete(listener);
    }),
    trigger: (type: string) => {
      for (const listener of listeners.get(type) ?? []) {
        listener(new Event(type));
      }
    },
  };
  setVisualViewport(vv);
  rafQueue = new Map();
  rafId = 1;
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      const id = rafId++;
      rafQueue.set(id, callback);
      return id;
    }),
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn((id: number) => {
      rafQueue.delete(id);
    }),
  );
});

afterEach(() => {
  clearViewportOverride();
  resetViewportKeyboardSignal({ transitionSeq: 0 });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ViewportHeightSync', () => {
  it('只注册一组 window 与 visualViewport 监听，卸载时解绑并清除覆盖', () => {
    const windowAdd = vi.spyOn(window, 'addEventListener');
    const windowRemove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<ViewportHeightSync />);

    expect(windowAdd).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(windowAdd).toHaveBeenCalledWith('orientationchange', expect.any(Function));
    expect(vv.addEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(vv.addEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));
    expect(windowAdd.mock.calls.filter(([type]) => type === 'resize')).toHaveLength(1);

    flushRaf();
    vv.height = 500;
    vv.offsetTop = 42;
    window.dispatchEvent(new Event('resize'));
    flushRaf();

    unmount();
    expect(windowRemove).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(windowRemove).toHaveBeenCalledWith('orientationchange', expect.any(Function));
    expect(vv.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(vv.removeEventListener).toHaveBeenCalledWith('scroll', expect.any(Function));
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('');
  });

  it('rAF 合并连续 resize/scroll，仅按最新 height/offsetTop 同批写入一次', () => {
    render(<ViewportHeightSync />);
    flushRaf();
    const raf = globalThis.requestAnimationFrame as unknown as ReturnType<typeof vi.fn>;
    raf.mockClear();

    vv.height = 520;
    vv.offsetTop = 0;
    window.dispatchEvent(new Event('resize'));
    vv.height = 480;
    vv.offsetTop = 60;
    window.dispatchEvent(new Event('resize'));
    vv.offsetTop = 72;
    vv.trigger('scroll');
    expect(raf).toHaveBeenCalledTimes(1);

    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('480px');
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('72px');
  });

  it('scroll 事件更新 offsetTop，键盘收起后恢复默认并清除内联覆盖', () => {
    render(<ViewportHeightSync />);
    flushRaf();
    vv.height = 500;
    vv.offsetTop = 0;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('500px');

    vv.offsetTop = 44;
    vv.trigger('scroll');
    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('44px');

    vv.height = 830;
    vv.offsetTop = 0;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('');
  });

  it('桌面端与双指缩放不写入覆盖', () => {
    render(<ViewportHeightSync />);
    flushRaf();
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true });
    vv.height = 500;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');

    Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
    vv.scale = 1.5;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');
  });

  it('旋屏事件立即清除两项内联覆盖', () => {
    render(<ViewportHeightSync />);
    flushRaf();
    vv.height = 500;
    vv.offsetTop = 40;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('500px');
    window.dispatchEvent(new Event('orientationchange'));
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('');
  });

  it('无 visualViewport 时静默降级不绑定 vv 监听', () => {
    setVisualViewport(undefined);
    const { unmount } = render(<ViewportHeightSync />);
    flushRaf();
    expect(() => {
      window.dispatchEvent(new Event('resize'));
      flushRaf();
    }).not.toThrow();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');
    unmount();
  });

  it('T-CSC-VHS11 同批 rAF compute 写入 CSS 变量并发布只读软键盘信号（open/dismissed）', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeViewportKeyboard(listener);
    const { unmount } = render(<ViewportHeightSync />);
    flushRaf();
    expect(getViewportKeyboardSnapshot().phase).toBe('inactive');
    expect(listener).toHaveBeenCalledTimes(0);

    vv.height = 500;
    vv.offsetTop = 40;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('500px');
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('40px');
    expect(getViewportKeyboardSnapshot()).toEqual({
      phase: 'open',
      source: 'visual-overlay',
      transitionSeq: 0,
    });
    expect(listener).toHaveBeenCalledTimes(1);

    // signal 未变化时不重复通知
    vv.offsetTop = 48;
    vv.trigger('scroll');
    flushRaf();
    expect(getViewportKeyboardSnapshot().phase).toBe('open');
    expect(listener).toHaveBeenCalledTimes(1);

    vv.height = 844;
    vv.offsetTop = 0;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(getViewportKeyboardSnapshot()).toEqual({
      phase: 'dismissed',
      source: 'visual-overlay',
      transitionSeq: 1,
    });
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    unmount();
  });

  it('T-CSC-VHS12 快照引用稳定：无变化不替换引用', () => {
    render(<ViewportHeightSync />);
    flushRaf();
    const snapshotBefore = getViewportKeyboardSnapshot();
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(getViewportKeyboardSnapshot()).toBe(snapshotBefore);
  });

  it('T-CSC-VHS13 orientationchange 复位覆盖与信号 inactive/none，不产生 dismissed、seq 不递增', () => {
    const seenPhases: string[] = [];
    subscribeViewportKeyboard(() => {
      seenPhases.push(getViewportKeyboardSnapshot().phase);
    });
    render(<ViewportHeightSync />);
    flushRaf();
    vv.height = 500;
    vv.offsetTop = 40;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(getViewportKeyboardSnapshot().phase).toBe('open');

    window.dispatchEvent(new Event('orientationchange'));
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');
    expect(getViewportKeyboardSnapshot()).toEqual({
      phase: 'inactive',
      source: 'none',
      transitionSeq: 0,
    });
    expect(seenPhases).not.toContain('dismissed');
  });

  it('T-CSC-VHS14 卸载复位信号 inactive/none 且不产 dismissed、seq 不递增', () => {
    const seenPhases: string[] = [];
    subscribeViewportKeyboard(() => {
      seenPhases.push(getViewportKeyboardSnapshot().phase);
    });
    const { unmount } = render(<ViewportHeightSync />);
    flushRaf();
    vv.height = 500;
    window.dispatchEvent(new Event('resize'));
    flushRaf();
    expect(getViewportKeyboardSnapshot().phase).toBe('open');

    seenPhases.length = 0;
    unmount();
    expect(getViewportKeyboardSnapshot()).toEqual({
      phase: 'inactive',
      source: 'none',
      transitionSeq: 0,
    });
    expect(seenPhases).not.toContain('dismissed');
  });

  it('同步器异常静默降级且不输出 console', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get() {
        throw new Error('visualViewport unavailable');
      },
    });
    expect(() => {
      const { unmount } = render(<ViewportHeightSync />);
      flushRaf();
      unmount();
    }).not.toThrow();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    setVisualViewport(vv);
  });
});
