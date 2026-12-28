import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyViewportOverride,
  clearViewportOverride,
  isMobileViewportEnvironment,
  resolveViewportOverride,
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
});

describe('isMobileViewportEnvironment', () => {
  it('依据触控点或 coarse pointer 识别移动环境', () => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 2, configurable: true });
    expect(isMobileViewportEnvironment()).toBe(true);
  });
});
