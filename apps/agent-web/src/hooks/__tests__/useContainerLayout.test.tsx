import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import { useContainerLayout } from '../useContainerLayout';

type ROCallback = (entries: Array<{ contentBoxSize: Array<{ inlineSize: number }>; contentRect: { width: number } }>) => void;

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ROCallback;
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(callback: ROCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }
  emit(width: number) {
    rectWidth = width;
    this.callback([
      {
        contentBoxSize: [{ inlineSize: width }],
        contentRect: { width },
      },
    ]);
  }
}

function Harness({ renderCount }: { renderCount: { current: number } }) {
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const layout = useContainerLayout<HTMLDivElement>(hostEl);
  renderCount.current += 1;
  return (
    <div
      ref={setHostEl}
      data-testid="host"
      data-tier={layout.tier}
      data-horizontal={String(layout.allowHorizontal)}
      data-density={layout.density}
      data-wide-meta={layout.wideMeta}
      data-wide-status={layout.wideStatus}
      data-measured={String(layout.measured)}
      data-width={String(layout.width)}
    />
  );
}

let rafQueue: Array<{ id: number; callback: FrameRequestCallback }> = [];
let nextRafId = 1;
let rectWidth = 0;

function flushRaf() {
  const queue = rafQueue;
  rafQueue = [];
  act(() => {
    queue.forEach((item) => item.callback(performance.now()));
  });
}

function setInnerWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

describe('useContainerLayout（T-SHC-HK）', () => {
  const originalRect = HTMLElement.prototype.getBoundingClientRect;

  beforeEach(() => {
    MockResizeObserver.instances = [];
    rafQueue = [];
    nextRafId = 1;
    rectWidth = 0;
    setInnerWidth(1280);
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, callback });
      return id;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => {
      rafQueue = rafQueue.filter((item) => item.id !== id);
    }));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = rectWidth;
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: width,
        bottom: 40,
        width,
        height: 40,
        toJSON: () => ({}),
      } as DOMRect;
    });
  });

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setInnerWidth(1024);
  });

  it('T-SHC-HK1 初始实测宽度优先于视口并标记 measured', () => {
    setInnerWidth(1440);
    rectWidth = 900;
    const renderCount = { current: 0 };
    render(<Harness renderCount={renderCount} />);
    const host = screen.getByTestId('host');
    expect(host.dataset.tier).toBe('compact');
    expect(host.dataset.horizontal).toBe('false');
    expect(host.dataset.density).toBe('full');
    expect(host.dataset.measured).toBe('true');
    expect(host.dataset.width).toBe('900');
  });

  it('T-SHC-HK2 rAF 合批：连续宽度上报仅在帧回调后合并为一次更新', () => {
    rectWidth = 900;
    const renderCount = { current: 0 };
    render(<Harness renderCount={renderCount} />);
    const afterMount = renderCount.current;
    const observer = MockResizeObserver.instances[0];
    expect(observer).toBeTruthy();

    act(() => {
      observer.emit(910);
      observer.emit(920);
      observer.emit(930);
    });
    expect(renderCount.current).toBe(afterMount);
    expect(rafQueue).toHaveLength(1);

    flushRaf();
    expect(renderCount.current).toBe(afterMount);
    expect(screen.getByTestId('host').dataset.tier).toBe('compact');
  });

  it('T-SHC-HK3 仅离散档位变化触发 setState，同档位逐像素变化不重渲染', () => {
    rectWidth = 900;
    const renderCount = { current: 0 };
    render(<Harness renderCount={renderCount} />);
    const observer = MockResizeObserver.instances[0];
    const afterMount = renderCount.current;

    act(() => {
      observer.emit(950);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount);
    expect(screen.getByTestId('host').dataset.tier).toBe('compact');

    act(() => {
      observer.emit(1030);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 1);
    expect(screen.getByTestId('host').dataset.tier).toBe('wide');
    expect(screen.getByTestId('host').dataset.horizontal).toBe('true');
    expect(screen.getByTestId('host').dataset.density).toBe('dense');

    act(() => {
      observer.emit(1103);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 1);
    expect(screen.getByTestId('host').dataset.density).toBe('dense');

    act(() => {
      observer.emit(1104);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 2);
    expect(screen.getByTestId('host').dataset.density).toBe('full');
  });

  it('T-SHC-HK4 卸载清理：disconnect 观察器并取消未执行 rAF', () => {
    rectWidth = 900;
    const renderCount = { current: 0 };
    const { unmount } = render(<Harness renderCount={renderCount} />);
    const observer = MockResizeObserver.instances[0];
    act(() => {
      observer.emit(700);
    });
    expect(rafQueue).toHaveLength(1);
    const pendingId = rafQueue[0].id;
    unmount();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    expect(globalThis.cancelAnimationFrame).toHaveBeenCalledWith(pendingId);
    expect(rafQueue).toHaveLength(0);
  });

  it('T-SHC-HK5 无 ResizeObserver 回退视口并响应 resize（measured=false）', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    setInnerWidth(700);
    const renderCount = { current: 0 };
    render(<Harness renderCount={renderCount} />);
    const host = screen.getByTestId('host');
    expect(host.dataset.tier).toBe('compact');
    expect(host.dataset.measured).toBe('false');
    expect(host.dataset.width).toBe('700');

    setInnerWidth(1200);
    act(() => {
      window.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new Event('resize'));
    });
    expect(rafQueue).toHaveLength(1);
    expect(host.dataset.tier).toBe('compact');
    flushRaf();
    expect(host.dataset.tier).toBe('wide');
    expect(host.dataset.measured).toBe('false');
    expect(host.dataset.width).toBe('1200');
  });

  it('T-SHC-HK6 挂载后宽度短暂为 0 保持上次有效档位', () => {
    rectWidth = 900;
    const renderCount = { current: 0 };
    render(<Harness renderCount={renderCount} />);
    const observer = MockResizeObserver.instances[0];
    const afterMount = renderCount.current;
    rectWidth = 0;
    act(() => {
      observer.emit(0);
    });
    flushRaf();
    expect(screen.getByTestId('host').dataset.tier).toBe('compact');
    expect(screen.getByTestId('host').dataset.measured).toBe('true');
    expect(renderCount.current).toBe(afterMount);
  });

  it('T-SHC-HK7 不读取 visualViewport、不输出 console', () => {
    rectWidth = 900;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let accessed = false;
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get() {
        accessed = true;
        return undefined;
      },
    });
    try {
      render(<Harness renderCount={{ current: 0 }} />);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'visualViewport', originalDescriptor);
      } else {
        delete (window as unknown as Record<string, unknown>).visualViewport;
      }
    }
    expect(accessed).toBe(false);
    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('T-SHC-HK8 1024 紧边界实测进入 wide dense；1104/1264 进入 wide full', () => {
    rectWidth = 1024;
    render(<Harness renderCount={{ current: 0 }} />);
    const observer = MockResizeObserver.instances[0];
    expect(screen.getByTestId('host').dataset.tier).toBe('wide');
    expect(screen.getByTestId('host').dataset.density).toBe('dense');
    expect(screen.getByTestId('host').dataset.horizontal).toBe('true');

    act(() => {
      observer.emit(1103);
    });
    flushRaf();
    expect(screen.getByTestId('host').dataset.density).toBe('dense');

    act(() => {
      observer.emit(1104);
    });
    flushRaf();
    expect(screen.getByTestId('host').dataset.tier).toBe('wide');
    expect(screen.getByTestId('host').dataset.density).toBe('full');
    expect(screen.getByTestId('host').dataset.horizontal).toBe('true');

    act(() => {
      observer.emit(1264);
    });
    flushRaf();
    expect(screen.getByTestId('host').dataset.density).toBe('full');
  });

  it('T-SHC-HK9 wide 次要元信息级别跨阈值更新，同级别逐像素变化不重渲染', () => {
    rectWidth = 1104;
    const renderCount = { current: 0 };
    render(<Harness renderCount={renderCount} />);
    const observer = MockResizeObserver.instances[0];
    const host = screen.getByTestId('host');
    const afterMount = renderCount.current;
    expect(host.dataset.wideMeta).toBe('minimal');

    act(() => {
      observer.emit(1200);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount);
    expect(host.dataset.wideMeta).toBe('minimal');

    act(() => {
      observer.emit(1239);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount);
    expect(host.dataset.wideMeta).toBe('minimal');

    act(() => {
      observer.emit(1240);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 1);
    expect(host.dataset.wideMeta).toBe('attention');

    act(() => {
      observer.emit(1600);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 2);
    expect(host.dataset.wideMeta).toBe('attention');

    act(() => {
      observer.emit(1680);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 3);
    expect(host.dataset.wideMeta).toBe('full');
  });

  it('T-SHC-HK10 wide 次要状态徽标展示方式跨 1440 阈值更新，同级别逐像素变化不重渲染', () => {
    rectWidth = 1240;
    const renderCount = { current: 0 };
    render(<Harness renderCount={renderCount} />);
    const observer = MockResizeObserver.instances[0];
    const host = screen.getByTestId('host');
    const afterMount = renderCount.current;
    expect(host.dataset.wideStatus).toBe('menu');

    act(() => {
      observer.emit(1264);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount);
    expect(host.dataset.wideStatus).toBe('menu');

    act(() => {
      observer.emit(1439);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount);
    expect(host.dataset.wideStatus).toBe('menu');

    act(() => {
      observer.emit(1440);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 1);
    expect(host.dataset.wideStatus).toBe('inline');

    act(() => {
      observer.emit(1600);
    });
    flushRaf();
    expect(renderCount.current).toBe(afterMount + 1);
    expect(host.dataset.wideStatus).toBe('inline');
  });
});
