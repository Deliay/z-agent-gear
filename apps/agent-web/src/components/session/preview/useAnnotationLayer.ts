import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { MonacoEditorLike, OverlayWidgetLike, ViewZoneLike } from '../../../lib/preview/monaco-types';
import type { LineRange } from '../../../lib/preview/types';
import type { MonacoModule } from '../../../lib/preview/monaco-loader';
import { logger } from '../../../lib/logger';

export interface UseAnnotationLayerOptions {
  editor: MonacoEditorLike | null;
  /** 用于读取 monaco.editor.EditorOption.lineHeight 等真实配置 */
  monaco?: MonacoModule | null;
  sessionId?: string;
  filePath: string;
  /** 行内面板是否展开 */
  active: boolean;
  /** 面板目标 range（占位放在 endLine 下方） */
  range: LineRange | null;
  lineCount: number;
  /** InlineAnnotationZone ResizeObserver 上报高度 */
  panelHeight: number;
  /** 注册图层清理函数：编辑器销毁前先调用，保证 Portal → Overlay → Zone → Editor 顺序 */
  registerCleanup?: MutableRefObject<(() => void) | null>;
}

export interface UseAnnotationLayerResult {
  /** Portal 宿主节点（非降级时存在） */
  overlayHost: HTMLElement | null;
  fallback: boolean;
  fallbackReason: string | null;
}

const DEFAULT_PANEL_HEIGHT = 96;

function clampLine(line: number, lineCount: number): number {
  const max = Math.max(1, Math.floor(Number.isFinite(lineCount) ? lineCount : 1));
  const value = Number.isFinite(line) ? Math.floor(line) : 1;
  return Math.min(Math.max(1, value), max);
}

export function useAnnotationLayer({
  editor,
  monaco,
  sessionId,
  filePath,
  active,
  range,
  lineCount,
  panelHeight,
  registerCleanup,
}: UseAnnotationLayerOptions): UseAnnotationLayerResult {
  const [overlayHost, setOverlayHost] = useState<HTMLElement | null>(null);
  const [fallback, setFallback] = useState(false);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);

  const overlayHostRef = useRef<HTMLElement | null>(null);
  const overlayWidgetRef = useRef<OverlayWidgetLike | null>(null);
  const zoneRef = useRef<ViewZoneLike | null>(null);
  const zoneIdRef = useRef<string | null>(null);
  const zoneDomRef = useRef<HTMLElement | null>(null);
  const zoneTopRef = useRef<number | null>(null);
  const appliedHeightRef = useRef<number>(DEFAULT_PANEL_HEIGHT);
  const afterLineRef = useRef(1);
  const lineCountRef = useRef(lineCount);
  const panelHeightRef = useRef(panelHeight);
  const editorRef = useRef(editor);
  const monacoRef = useRef(monaco);
  const rangeRef = useRef<LineRange | null>(range);

  useEffect(() => {
    lineCountRef.current = lineCount;
    panelHeightRef.current = panelHeight;
    editorRef.current = editor;
    monacoRef.current = monaco;
    rangeRef.current = range;
  });

  useEffect(() => {
    afterLineRef.current = range ? clampLine(range.endLine, lineCount) : 1;
  }, [range, lineCount]);

  const applyPosition = useCallback((): void => {
    const host = overlayHostRef.current;
    const ed = editorRef.current;
    if (!host || !ed) return;
    const layout = ed.getLayoutInfo?.() ?? {};
    const left = layout.contentLeft ?? 0;
    const width = layout.contentWidth ?? layout.width ?? 0;
    let top = zoneTopRef.current;
    if (top === null) {
      const afterLine = afterLineRef.current;
      const lineTop = ed.getTopForLineNumber?.(afterLine) ?? 0;
      let lineHeight = 0;
      if (typeof layout.lineHeight === 'number' && layout.lineHeight > 0) {
        lineHeight = layout.lineHeight;
      }
      if (lineHeight <= 0) {
        const editorNamespace = monacoRef.current?.editor as unknown as
          | { EditorOption?: { lineHeight?: number } }
          | undefined;
        // monaco.d.ts: EditorOption.lineHeight = 75（未知/降级环境仅作 id 兜底）
        const lineHeightOptionId = editorNamespace?.EditorOption?.lineHeight ?? 75;
        try {
          const optionValue = ed.getOption?.(lineHeightOptionId);
          if (typeof optionValue === 'number' && optionValue > 0) lineHeight = optionValue;
        } catch {
          // 降级环境忽略
        }
      }
      if (lineHeight <= 0) lineHeight = 20;
      const scrollTop = ed.getScrollTop?.() ?? 0;
      top = lineTop + lineHeight - scrollTop;
    }
    const height = panelHeightRef.current || DEFAULT_PANEL_HEIGHT;
    const editorHeight = layout.height ?? 0;
    const fullyOut = editorHeight > 0 && (top + height <= 0 || top >= editorHeight);
    host.style.top = `${top}px`;
    host.style.left = `${left}px`;
    host.style.width = `${Math.max(0, width)}px`;
    host.style.visibility = fullyOut ? 'hidden' : 'visible';
    host.style.setProperty(
      '--zag-annotation-max-height',
      `${Math.min(400, Math.max(96, Math.round(editorHeight * 0.5) || 400))}px`,
    );
    if (overlayWidgetRef.current) ed.layoutOverlayWidget?.(overlayWidgetRef.current);
  }, []);

  // 创建 / 销毁 OverlayWidget + ViewZone（切换目标复用同一 zone 与宿主）
  useEffect(() => {
    const ed = editor;
    if (!ed) return;
    const initialRange = rangeRef.current;
    if (!active || !initialRange) return;

    let disposed = false;
    let cleanupListeners: (() => void) | null = null;

    const cleanup = (): void => {
      if (disposed) return;
      disposed = true;
      cleanupListeners?.();
      cleanupListeners = null;
      const widget = overlayWidgetRef.current;
      if (widget) {
        try {
          ed.removeOverlayWidget?.(widget);
        } catch {
          // 忽略已销毁编辑器
        }
        overlayWidgetRef.current = null;
      }
      const zoneId = zoneIdRef.current;
      if (zoneId !== null) {
        try {
          ed.changeViewZones?.((accessor) => accessor.removeZone(zoneId));
        } catch {
          // 忽略已销毁编辑器
        }
        zoneIdRef.current = null;
      }
      zoneRef.current = null;
      zoneDomRef.current?.remove();
      zoneDomRef.current = null;
      overlayHostRef.current?.remove();
      overlayHostRef.current = null;
      zoneTopRef.current = null;
      if (registerCleanup && registerCleanup.current === cleanup) {
        registerCleanup.current = null;
      }
    };

    if (registerCleanup) registerCleanup.current = cleanup;

    try {
      const panelHeightNow = panelHeightRef.current || DEFAULT_PANEL_HEIGHT;
      if (!ed.addOverlayWidget || !ed.changeViewZones) {
        throw new Error('overlay/viewzone API unavailable');
      }

      const host = document.createElement('div');
      host.className = 'zag-annotation-overlay-host';
      host.style.position = 'absolute';
      host.style.pointerEvents = 'none';
      host.style.overflow = 'hidden';
      host.style.zIndex = '20';
      overlayHostRef.current = host;

      const widget: OverlayWidgetLike = {
        getId: () => `zag-annotation-overlay-${sessionId ?? 'preview'}-${filePath}`,
        getDomNode: () => host,
        getPosition: () => null,
      };
      overlayWidgetRef.current = widget;
      ed.addOverlayWidget(widget);
      const editorDom = ed.getDomNode?.();
      if (editorDom && !host.isConnected) editorDom.appendChild(host);

      const placeholder = document.createElement('div');
      placeholder.className = 'zag-annotation-zone-placeholder';
      placeholder.setAttribute('aria-hidden', 'true');
      zoneDomRef.current = placeholder;

      const afterLine = clampLine(initialRange.endLine, lineCountRef.current);
      afterLineRef.current = afterLine;
      const zone: ViewZoneLike = {
        afterLineNumber: afterLine,
        heightInPx: panelHeightNow,
        suppressMouseDown: true,
        domNode: placeholder,
        onDomNodeTop: (top: number) => {
          // D2：onDomNodeTop 已是计入滚动的视口相对坐标，直接作为 Overlay top
          zoneTopRef.current = top;
          applyPosition();
        },
        onComputedHeight: (height: number) => {
          if (Number.isFinite(height) && height > 0) appliedHeightRef.current = height;
        },
      };
      zoneRef.current = zone;
      zoneTopRef.current = null;
      ed.changeViewZones((accessor) => {
        zoneIdRef.current = accessor.addZone(zone);
      });
      appliedHeightRef.current = panelHeightNow;

      const onScroll = (): void => {
        // 某些实现滚动时不重发 onDomNodeTop，清理缓存让兜底公式生效
        zoneTopRef.current = null;
        applyPosition();
      };
      const scrollSub = ed.onDidScrollChange?.(onScroll);
      const layoutSub = ed.onDidLayoutChange?.(() => applyPosition());
      const onResize = (): void => applyPosition();
      window.addEventListener('resize', onResize);
      cleanupListeners = () => {
        if (scrollSub && typeof scrollSub === 'object') scrollSub.dispose?.();
        if (layoutSub && typeof layoutSub === 'object') layoutSub.dispose?.();
        window.removeEventListener('resize', onResize);
      };

      setFallback(false);
      setFallbackReason(null);
      setOverlayHost(host);
      applyPosition();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      cleanup();
      setFallback(true);
      setFallbackReason(reason);
      setOverlayHost(null);
      logger.warn(
        { event: 'preview.annotation.zone.fallback', sessionId, filePath, reason },
        'preview.annotation.zone.fallback',
      );
    }

    return cleanup;
  }, [editor, active, sessionId, filePath, registerCleanup, applyPosition]);

  // 切换目标行：复用同一占位与 Overlay 宿主，仅更新 afterLineNumber 并 layoutZone
  useEffect(() => {
    const ed = editorRef.current;
    const zone = zoneRef.current;
    const zoneId = zoneIdRef.current;
    if (!ed || !zone || zoneId === null || !active || !range) return;
    const nextLine = clampLine(range.endLine, lineCount);
    if (zone.afterLineNumber === nextLine) return;
    zone.afterLineNumber = nextLine;
    afterLineRef.current = nextLine;
    zoneTopRef.current = null;
    try {
      ed.changeViewZones?.((accessor) => accessor.layoutZone(zoneId));
    } catch {
      // 忽略
    }
    applyPosition();
  }, [range, lineCount, active, applyPosition]);

  // 高度自适应：变化 > 1px 才 layoutZone，避免 ResizeObserver 抖动
  useEffect(() => {
    const ed = editorRef.current;
    const zone = zoneRef.current;
    const zoneId = zoneIdRef.current;
    if (!ed || !zone || zoneId === null || !active) return;
    const nextHeight = Math.max(1, Math.round(panelHeight));
    if (Math.abs(nextHeight - appliedHeightRef.current) <= 1) return;
    zone.heightInPx = nextHeight;
    appliedHeightRef.current = nextHeight;
    try {
      ed.changeViewZones?.((accessor) => accessor.layoutZone(zoneId));
    } catch {
      // 忽略
    }
    applyPosition();
  }, [panelHeight, active, applyPosition]);

  // 卸载时兜底清理（正常卸载顺序由 useMonacoEditor.beforeDisposeRef 先触发）
  useEffect(() => () => {
    registerCleanup?.current?.();
  }, [registerCleanup]);

  return { overlayHost, fallback, fallbackReason };
}
