import { useEffect } from 'react';
import {
  applyViewportOverride,
  clearViewportOverride,
  isMobileViewportEnvironment,
  resolveViewportOverride,
} from '@/lib/viewport-height';

/**
 * 根级视口高度同步器：唯一消费 visualViewport 的位置。
 * 仅在移动端软键盘覆盖可视区时写入 height + offsetTop，不触发 React 重渲染。
 */
export default function ViewportHeightSync() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let disposed = false;
    let frame: number | null = null;

    const readVisualViewport = (): VisualViewport | null => {
      try {
        return window.visualViewport ?? null;
      } catch {
        return null;
      }
    };

    const compute = () => {
      frame = null;
      if (disposed) return;
      try {
        const visualViewport = readVisualViewport();
        if (!visualViewport) {
          clearViewportOverride();
          return;
        }
        const override = resolveViewportOverride({
          visualHeight: visualViewport.height,
          offsetTop: visualViewport.offsetTop,
          scale: visualViewport.scale,
          layoutHeight: window.innerHeight,
          isMobile: isMobileViewportEnvironment(),
        });
        if (override) applyViewportOverride(override);
        else clearViewportOverride();
      } catch {
        clearViewportOverride();
      }
    };

    const schedule = () => {
      if (disposed || frame !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        frame = requestAnimationFrame(() => compute());
      } else {
        frame = setTimeout(() => compute(), 0) as unknown as number;
      }
    };

    const handleResize = () => schedule();
    const handleScroll = () => schedule();
    const handleOrientationChange = () => {
      clearViewportOverride();
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleOrientationChange);
    const visualViewport = readVisualViewport();
    if (visualViewport) {
      visualViewport.addEventListener('resize', handleResize);
      visualViewport.addEventListener('scroll', handleScroll);
    }

    schedule();

    return () => {
      disposed = true;
      if (frame !== null) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        else clearTimeout(frame);
        frame = null;
      }
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleOrientationChange);
      if (visualViewport) {
        visualViewport.removeEventListener('resize', handleResize);
        visualViewport.removeEventListener('scroll', handleScroll);
      }
      clearViewportOverride();
    };
  }, []);

  return null;
}
