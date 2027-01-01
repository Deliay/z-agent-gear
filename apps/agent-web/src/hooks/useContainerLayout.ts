import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  resolveLayoutMetrics,
  type LayoutMetrics,
  type LayoutTier,
  type ToolbarDensity,
} from '../lib/container-layout';

export interface ContainerLayoutState extends LayoutMetrics {
  /** 是否已取得真实容器布局宽度（false 表示使用视口回退/测试回退） */
  measured: boolean;
  /** 最近一次采用的宽度（仅用于调试/测试断言；逐像素变化不触发重渲染） */
  width: number;
}

export interface UseContainerLayoutResult extends ContainerLayoutState {
  tier: LayoutTier;
  allowHorizontal: boolean;
  density: ToolbarDensity;
}

function readViewportWidth(): number {
  if (typeof window === 'undefined') return 1024;
  const width = window.innerWidth;
  return Number.isFinite(width) && width > 0 ? width : 1024;
}

function metricsEqual(a: ContainerLayoutState, b: ContainerLayoutState): boolean {
  return (
    a.tier === b.tier &&
    a.allowHorizontal === b.allowHorizontal &&
    a.density === b.density &&
    a.wideMeta === b.wideMeta &&
    a.wideStatus === b.wideStatus &&
    a.measured === b.measured
  );
}

function initialFromViewport(): ContainerLayoutState {
  const width = readViewportWidth();
  return { ...resolveLayoutMetrics(width), measured: false, width };
}

/**
 * 观测元素实际布局宽度并输出离散档位与左右分屏门控。
 *
 * - 挂载时优先读取 getBoundingClientRect().width（>0 才采用）；
 * - 有 ResizeObserver 时观察元素，rAF 合批；仅离散变化时 setState；
 * - 无 ResizeObserver / SSR 时回退 window.innerWidth 并监听 resize；
 * - 已挂载后短暂宽度为 0 时保留上一次有效档位；
 * - 卸载时 disconnect / removeEventListener / cancelAnimationFrame。
 */
export function useContainerLayout<T extends HTMLElement = HTMLElement>(
  element: T | null,
): UseContainerLayoutResult {
  const [state, setState] = useState<ContainerLayoutState>(initialFromViewport);
  const [latest] = useState<{ value: ContainerLayoutState }>(() => ({ value: state }));

  const commit = useCallback(
    (width: number, measured: boolean) => {
      if (!Number.isFinite(width) || width <= 0) return;
      const metrics = resolveLayoutMetrics(width);
      const next: ContainerLayoutState = { ...metrics, measured, width };
      if (metricsEqual(latest.value, next)) return;
      latest.value = next;
      setState(next);
    },
    [latest],
  );

  useEffect(() => {
    let disposed = false;
    let rafId = 0;
    let pending: { width: number; measured: boolean } | null = null;

    const flush = () => {
      rafId = 0;
      if (disposed || !pending) {
        pending = null;
        return;
      }
      const next = pending;
      pending = null;
      commit(next.width, next.measured);
    };

    const schedule = (width: number, measured: boolean) => {
      pending = { width, measured };
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(flush);
    };

    const readElementWidth = (): number => {
      if (!element) return 0;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 ? rect.width : 0;
    };

    const initialWidth = readElementWidth();
    if (initialWidth > 0) {
      commit(initialWidth, true);
    }

    const hasResizeObserver = typeof ResizeObserver !== 'undefined';
    let observer: ResizeObserver | null = null;

    if (hasResizeObserver && element) {
      observer = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        // 优先使用 border-box 布局宽度（getBoundingClientRect），与容器可用宽度口径一致；
        // contentBoxSize 扣除了组件自身 padding，用于带内边距的 header 会把阈值误差引入档位判定。
        let width = readElementWidth();
        if (width <= 0 && entry) {
          const box = Array.isArray(entry.contentBoxSize)
            ? entry.contentBoxSize[0]
            : entry.contentBoxSize;
          if (box && typeof box.inlineSize === 'number' && box.inlineSize > 0) {
            width = box.inlineSize;
          }
        }
        if (width <= 0) width = entry?.contentRect?.width ?? 0;
        if (width > 0) schedule(width, true);
      });
      observer.observe(element);
    } else {
      const onResize = () => {
        schedule(readViewportWidth(), false);
      };
      window.addEventListener('resize', onResize);
      return () => {
        disposed = true;
        window.removeEventListener('resize', onResize);
        if (rafId !== 0) cancelAnimationFrame(rafId);
      };
    }

    return () => {
      disposed = true;
      observer?.disconnect();
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [commit, element]);

  return useMemo(
    () => ({
      ...state,
      tier: state.tier,
      allowHorizontal: state.allowHorizontal,
      density: state.density,
    }),
    [state],
  );
}

export default useContainerLayout;
