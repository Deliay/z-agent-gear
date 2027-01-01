import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_VIEWPORT_FRAME_CHANGE_EVENT,
  applyViewportOverride,
  clearViewportOverride,
  deriveSoftKeyboardSignal,
  INITIAL_KEYBOARD_SNAPSHOT,
  isMobileViewportEnvironment,
  resolveViewportOverride,
  type SoftKeyboardSignalInput,
  type SoftKeyboardSignalState,
} from '../viewport-height';

afterEach(() => {
  clearViewportOverride();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('resolveViewportOverride', () => {
  it('桌面/无触控环境不写入覆盖', () => {
    expect(
      resolveViewportOverride({
        visualHeight: 500,
        offsetTop: 0,
        scale: 1,
        layoutHeight: 844,
        isMobile: false,
      }),
    ).toBeNull();
  });

  it('双指缩放 scale 明显偏离 1 时不覆盖', () => {
    expect(
      resolveViewportOverride({
        visualHeight: 500,
        offsetTop: 0,
        scale: 1.4,
        layoutHeight: 844,
        isMobile: true,
      }),
    ).toBeNull();
  });

  it('移动端可视高度显著收缩时同时返回 height 与 offsetTop', () => {
    expect(
      resolveViewportOverride({
        visualHeight: 500,
        offsetTop: 42,
        scale: 1,
        layoutHeight: 844,
        isMobile: true,
      }),
    ).toEqual({ height: 500, offsetTop: 42 });
  });

  it('工具栏变化在安全阈值内时不覆盖（交由 dvh 跟随）', () => {
    expect(
      resolveViewportOverride({
        visualHeight: 760,
        offsetTop: 0,
        scale: 1,
        layoutHeight: 844,
        isMobile: true,
      }),
    ).toBeNull();
  });

  it('支持注入阈值并对非法输入防御', () => {
    expect(
      resolveViewportOverride({
        visualHeight: 700,
        offsetTop: 0,
        scale: 1,
        layoutHeight: 844,
        isMobile: true,
        thresholdPx: 100,
      }),
    ).toEqual({ height: 700, offsetTop: 0 });
    expect(
      resolveViewportOverride({
        visualHeight: Number.NaN,
        offsetTop: 0,
        scale: 1,
        layoutHeight: 844,
        isMobile: true,
      }),
    ).toBeNull();
    expect(
      resolveViewportOverride({
        visualHeight: 500,
        offsetTop: Number.NaN,
        scale: 1,
        layoutHeight: 844,
        isMobile: true,
      }),
    ).toEqual({ height: 500, offsetTop: 0 });
  });
});

describe('applyViewportOverride / clearViewportOverride', () => {
  it('写入两个根级 CSS 变量，值未变化时不重复写入 DOM', () => {
    const setPropertySpy = vi.spyOn(document.documentElement.style, 'setProperty');
    applyViewportOverride({ height: 500, offsetTop: 42 });
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('500px');
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('42px');
    expect(setPropertySpy).toHaveBeenCalledTimes(2);

    setPropertySpy.mockClear();
    applyViewportOverride({ height: 500, offsetTop: 42 });
    expect(setPropertySpy).not.toHaveBeenCalled();
  });

  it('清除覆盖时删除两项内联变量', () => {
    applyViewportOverride({ height: 480, offsetTop: 60 });
    clearViewportOverride();
    expect(document.documentElement.style.getPropertyValue('--app-viewport-height')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--app-viewport-offset-top')).toBe('');
  });

  it('异常静默降级不抛出', () => {
    vi.spyOn(document.documentElement.style, 'setProperty').mockImplementation(() => {
      throw new Error('style failed');
    });
    expect(() => applyViewportOverride({ height: 480, offsetTop: 0 })).not.toThrow();
  });

  it('高度/偏移值实际变化时派发 app-viewport-frame-change，值未变化不重复派发', () => {
    const listener = vi.fn();
    window.addEventListener(APP_VIEWPORT_FRAME_CHANGE_EVENT, listener);
    try {
      applyViewportOverride({ height: 480, offsetTop: 40 });
      expect(listener).toHaveBeenCalledTimes(1);
      applyViewportOverride({ height: 480, offsetTop: 40 });
      expect(listener).toHaveBeenCalledTimes(1);
      applyViewportOverride({ height: 460, offsetTop: 40 });
      expect(listener).toHaveBeenCalledTimes(2);
      clearViewportOverride();
      expect(listener).toHaveBeenCalledTimes(3);
      clearViewportOverride();
      expect(listener).toHaveBeenCalledTimes(3);
    } finally {
      window.removeEventListener(APP_VIEWPORT_FRAME_CHANGE_EVENT, listener);
    }
  });
});

describe('isMobileViewportEnvironment', () => {
  it('依据触控点或 coarse pointer 识别移动环境', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
    expect(isMobileViewportEnvironment()).toBe(true);
  });
});

function initialSignalState(): SoftKeyboardSignalState {
  return { snapshot: { ...INITIAL_KEYBOARD_SNAPSHOT }, baselineHeight: null };
}

function signalInput(overrides: Partial<SoftKeyboardSignalInput> = {}): SoftKeyboardSignalInput {
  return {
    isMobile: true,
    hasVisualViewport: true,
    scale: 1,
    override: null,
    effectiveHeight: 844,
    layoutHeight: 844,
    ...overrides,
  };
}

describe('deriveSoftKeyboardSignal', () => {
  it('T-CSC-VHS1 iOS 覆盖模式：override 生效 open，清除后 dismissed 且 seq+1，dismissed 稳定', () => {
    const first = deriveSoftKeyboardSignal(
      initialSignalState(),
      signalInput({ override: { height: 500, offsetTop: 20 }, effectiveHeight: 500 }),
    );
    expect(first.snapshot).toEqual({ phase: 'open', source: 'visual-overlay', transitionSeq: 0 });

    const second = deriveSoftKeyboardSignal(first, signalInput());
    expect(second.snapshot).toEqual({
      phase: 'dismissed',
      source: 'visual-overlay',
      transitionSeq: 1,
    });

    const third = deriveSoftKeyboardSignal(second, signalInput());
    expect(third.snapshot).toEqual(second.snapshot);

    const reopened = deriveSoftKeyboardSignal(
      third,
      signalInput({ override: { height: 480, offsetTop: 12 }, effectiveHeight: 480 }),
    );
    expect(reopened.snapshot).toEqual({
      phase: 'open',
      source: 'visual-overlay',
      transitionSeq: 1,
    });
  });

  it('T-CSC-VHS2 iOS 无 override 且前态非 open 时保持 inactive，不产生 dismissed', () => {
    const result = deriveSoftKeyboardSignal(initialSignalState(), signalInput());
    expect(result.snapshot).toEqual({ phase: 'inactive', source: 'none', transitionSeq: 0 });
    expect(result.baselineHeight).toBe(844);
  });

  it('T-CSC-VHS3 Chromium resizes-content：有效高度相对基线显著收缩 open，恢复 dismissed', () => {
    const base = deriveSoftKeyboardSignal(initialSignalState(), signalInput());
    const open = deriveSoftKeyboardSignal(
      base,
      signalInput({ effectiveHeight: 500, layoutHeight: 500 }),
    );
    expect(open.snapshot).toEqual({ phase: 'open', source: 'resizes-content', transitionSeq: 0 });

    const dismissed = deriveSoftKeyboardSignal(
      open,
      signalInput({ effectiveHeight: 844, layoutHeight: 844 }),
    );
    expect(dismissed.snapshot).toEqual({
      phase: 'dismissed',
      source: 'resizes-content',
      transitionSeq: 1,
    });
  });

  it('T-CSC-VHS4 地址栏小幅伸缩在阈值内不误报 open/dismissed', () => {
    const base = deriveSoftKeyboardSignal(initialSignalState(), signalInput({ effectiveHeight: 800 }));
    const small = deriveSoftKeyboardSignal(
      base,
      signalInput({ effectiveHeight: 744, layoutHeight: 744 }),
    );
    expect(small.snapshot.phase).toBe('inactive');
    expect(small.snapshot.transitionSeq).toBe(0);
    const back = deriveSoftKeyboardSignal(
      small,
      signalInput({ effectiveHeight: 800, layoutHeight: 800 }),
    );
    expect(back.snapshot.phase).toBe('inactive');
    expect(back.snapshot.transitionSeq).toBe(0);
  });

  it('T-CSC-VHS5 桌面/无 visualViewport/非法值均复位 inactive 且不产 dismissed、不递增 seq', () => {
    const open: SoftKeyboardSignalState = {
      snapshot: { phase: 'open', source: 'visual-overlay', transitionSeq: 3 },
      baselineHeight: 844,
    };
    const cases: Partial<SoftKeyboardSignalInput>[] = [
      { isMobile: false },
      { hasVisualViewport: false },
      { effectiveHeight: 0 },
      { layoutHeight: Number.NaN },
    ];
    for (const override of cases) {
      const result = deriveSoftKeyboardSignal(open, signalInput(override));
      expect(result.snapshot).toEqual({ phase: 'inactive', source: 'none', transitionSeq: 3 });
      expect(result.baselineHeight).toBeNull();
    }
  });

  it('T-CSC-VHS6 orientationReset 复位基线/inactive 且不产 dismissed、不递增 seq', () => {
    const open: SoftKeyboardSignalState = {
      snapshot: { phase: 'open', source: 'resizes-content', transitionSeq: 2 },
      baselineHeight: 844,
    };
    const result = deriveSoftKeyboardSignal(
      open,
      signalInput({ orientationReset: true, effectiveHeight: 844 }),
    );
    expect(result.snapshot).toEqual({ phase: 'inactive', source: 'none', transitionSeq: 2 });
    expect(result.baselineHeight).toBeNull();
  });

  it('T-CSC-VHS7 open 态双指缩放（scale 偏离 1）复位 inactive/none，不产 dismissed 且 seq 不增', () => {
    for (const source of ['visual-overlay', 'resizes-content'] as const) {
      const open: SoftKeyboardSignalState = {
        snapshot: { phase: 'open', source, transitionSeq: 4 },
        baselineHeight: 844,
      };
      const result = deriveSoftKeyboardSignal(
        open,
        signalInput({ scale: 1.4, effectiveHeight: 500, layoutHeight: 844 }),
      );
      expect(result.snapshot).toEqual({ phase: 'inactive', source: 'none', transitionSeq: 4 });
      expect(result.baselineHeight).toBeNull();
    }
  });

  it('T-CSC-VHS8 阈值可注入且非法阈值回落默认；transitionSeq 仅真实收起递增', () => {
    const base = deriveSoftKeyboardSignal(initialSignalState(), signalInput());
    const custom = deriveSoftKeyboardSignal(
      base,
      signalInput({ effectiveHeight: 724, layoutHeight: 724, thresholdPx: 100 }),
    );
    expect(custom.snapshot.phase).toBe('open');

    const invalidThreshold = deriveSoftKeyboardSignal(
      base,
      signalInput({ effectiveHeight: 744, layoutHeight: 744, thresholdPx: Number.NaN }),
    );
    expect(invalidThreshold.snapshot.phase).toBe('inactive');
  });
});
