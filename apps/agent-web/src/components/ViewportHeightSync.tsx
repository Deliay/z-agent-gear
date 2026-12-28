import { useEffect, useRef } from 'react';
import {
  applyViewportOverride,
  clearViewportOverride,
  deriveSoftKeyboardSignal,
  INITIAL_KEYBOARD_SNAPSHOT,
  isMobileViewportEnvironment,
  resolveViewportOverride,
  type SoftKeyboardSignalState,
} from '@/lib/viewport-height';
import {
  getViewportKeyboardSnapshot,
  publishViewportKeyboardSnapshot,
} from '@/lib/viewport-keyboard-signal';

/**
 * 根级视口高度同步器：唯一消费 visualViewport 的位置。
 * 仅在移动端软键盘覆盖可视区时写入 height + offsetTop，不触发 React 重渲染。
 * 同一 rAF 合批中派生并发布只读软键盘生命周期信号（供输入区按需订阅）。
 */
export default function ViewportHeightSync() {
  const orientationResetRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let disposed = false;
    let frame: number | null = null;
    let signalState: SoftKeyboardSignalState = {
      snapshot: getViewportKeyboardSnapshot() ?? INITIAL_KEYBOARD_SNAPSHOT,
      baselineHeight: null,
    };

    const publish = (next: SoftKeyboardSignalState) => {
      signalState = next;
      publishViewportKeyboardSnapshot(next.snapshot);
    };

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
        const orientationReset = orientationResetRef.current;
        orientationResetRef.current = false;
        const visualViewport = readVisualViewport();
        const isMobile = isMobileViewportEnvironment();
        if (!visualViewport) {
          clearViewportOverride();
          publish(
            deriveSoftKeyboardSignal(signalState, {
              isMobile,
              hasVisualViewport: false,
              scale: 1,
              override: null,
              effectiveHeight: window.innerHeight,
              layoutHeight: window.innerHeight,
              orientationReset,
            }),
          );
          return;
        }
        const layoutHeight = window.innerHeight;
        const scale = visualViewport.scale;
        const override = resolveViewportOverride({
          visualHeight: visualViewport.height,
          offsetTop: visualViewport.offsetTop,
          scale,
          layoutHeight,
          isMobile,
        });
        if (override) applyViewportOverride(override);
        else clearViewportOverride();

        const effectiveHeight = override ? override.height : layoutHeight;
        publish(
          deriveSoftKeyboardSignal(signalState, {
            isMobile,
            hasVisualViewport: true,
            scale,
            override,
            effectiveHeight,
            layoutHeight,
            orientationReset,
          }),
        );
      } catch {
        clearViewportOverride();
        publish({
          snapshot: {
            phase: 'inactive',
            source: 'none',
            transitionSeq: signalState.snapshot.transitionSeq,
          },
          baselineHeight: null,
        });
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
      orientationResetRef.current = true;
      publish({
        snapshot: {
          phase: 'inactive',
          source: 'none',
          transitionSeq: signalState.snapshot.transitionSeq,
        },
        baselineHeight: null,
      });
      schedule();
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
      publish({
        snapshot: {
          phase: 'inactive',
          source: 'none',
          transitionSeq: signalState.snapshot.transitionSeq,
        },
        baselineHeight: null,
      });
    };
  }, []);

  return null;
}
