import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { AnnotationTargetSource, LineRange, ReviewComment } from '../../../lib/preview/types';
import type { MonacoEditorLike, EditorMouseEventLike } from '../../../lib/preview/monaco-types';
import {
  annotationSelectionReducer,
  initialAnnotationSelectionState,
  selectionRange,
  type AnnotationSelectionState,
} from '../../../lib/preview/annotation-selection';
import { clampCodeAnchorRange, clampLineRange, normalizeLineRange, unionStartLineRange } from '../../../lib/preview/annotation-range';

const GUTTER_LINE_NUMBERS = 3;
const GUTTER_LINE_DECORATIONS = 4;
const GUTTER_GLYPH_MARGIN = 2;
const GUTTER_TARGET_TYPES = new Set([GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS]);

export interface UseAnnotationSelectionOptions {
  editor: MonacoEditorLike | null;
  annotateEnabled: boolean;
  editable: boolean;
  comments: readonly ReviewComment[];
  lineCount: number;
  /** 打开前拦截（草稿非空确认）：返回 false 表示推迟打开并保留当前面板 */
  beforeOpen?: (range: LineRange, source: AnnotationTargetSource) => boolean;
  onOpen?: (range: LineRange, source: AnnotationTargetSource) => void;
  onClose?: () => void;
  onEscapeOpen?: () => void;
}

export interface UseAnnotationSelectionResult {
  state: AnnotationSelectionState;
  range: LineRange | null;
  openTarget: (range: LineRange, source: AnnotationTargetSource) => void;
  close: () => void;
  cancelSelecting: () => void;
}

function clampLine(line: number, lineCount: number): number {
  const max = Math.max(1, Math.floor(Number.isFinite(lineCount) ? lineCount : 1));
  const value = Math.floor(Number.isFinite(line) ? line : 1);
  return Math.min(Math.max(1, value), max);
}

function eventLine(event: EditorMouseEventLike | null | undefined): number | null {
  const line = event?.target?.position?.lineNumber;
  return typeof line === 'number' && Number.isFinite(line) ? line : null;
}

function eventTargetType(event: EditorMouseEventLike | null | undefined): number | undefined {
  return event?.target?.type;
}

export function useAnnotationSelection({
  editor,
  annotateEnabled,
  editable,
  comments,
  lineCount,
  beforeOpen,
  onOpen,
  onClose,
  onEscapeOpen,
}: UseAnnotationSelectionOptions): UseAnnotationSelectionResult {
  const [state, dispatch] = useReducer(annotationSelectionReducer, initialAnnotationSelectionState);
  const stateRef = useRef(state);
  const editorRef = useRef(editor);
  const annotateEnabledRef = useRef(annotateEnabled);
  const editableRef = useRef(editable);
  const commentsRef = useRef(comments);
  const lineCountRef = useRef(lineCount);
  const beforeOpenRef = useRef(beforeOpen);
  const onOpenRef = useRef(onOpen);
  const onCloseRef = useRef(onClose);
  const onEscapeOpenRef = useRef(onEscapeOpen);

  useEffect(() => {
    stateRef.current = state;
    editorRef.current = editor;
    annotateEnabledRef.current = annotateEnabled;
    editableRef.current = editable;
    commentsRef.current = comments;
    lineCountRef.current = lineCount;
    beforeOpenRef.current = beforeOpen;
    onOpenRef.current = onOpen;
    onCloseRef.current = onClose;
    onEscapeOpenRef.current = onEscapeOpen;
  });

  const previousOpenStateRef = useRef<AnnotationSelectionState | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const rafRef = useRef<number | null>(null);
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  const dragLineRef = useRef<number | null>(null);
  const lastOpenPhaseRef = useRef(false);

  const stopDrag = useCallback((cancel = false) => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = null;
    pointerRef.current = null;
    dragLineRef.current = null;
    if (cancel) {
      // 由调用方决定状态恢复/收敛
    }
  }, []);

  const openTarget = useCallback((range: LineRange, source: AnnotationTargetSource) => {
    const currentLineCount = Math.max(1, lineCountRef.current || 1);
    const clamped = clampLineRange(normalizeLineRange(range.startLine, range.endLine), currentLineCount);
    if (beforeOpenRef.current && !beforeOpenRef.current(clamped, source)) return;
    if (source === 'gutter') {
      dispatch({ type: 'gutter-down', line: clamped.startLine, lineCount: currentLineCount, editable: true });
      dispatch({ type: 'drag-end', line: clamped.endLine, lineCount: currentLineCount });
    } else if (source === 'glyph') {
      dispatch({ type: 'glyph-open', line: clamped.startLine, lineCount: currentLineCount, range: clamped });
    } else if (source === 'toolbar') {
      dispatch({ type: 'toolbar', range: clamped, lineCount: currentLineCount, editable: true });
    } else {
      dispatch({ type: 'locate', range: clamped, lineCount: currentLineCount });
    }
    onOpenRef.current?.(clamped, source);
  }, []);

  const close = useCallback(() => {
    stopDrag();
    previousOpenStateRef.current = null;
    dispatch({ type: 'esc' });
  }, [stopDrag]);

  const cancelSelecting = useCallback(() => {
    stopDrag();
    if (previousOpenStateRef.current) {
      dispatch({ type: 'restore', state: previousOpenStateRef.current });
      previousOpenStateRef.current = null;
    } else {
      dispatch({ type: 'esc' });
    }
  }, [stopDrag]);

  // 仅注解模式开启时响应 Gutter；正文区域零拦截
  useEffect(() => {
    if (!editor) return;
    const onMouseDown = (event: EditorMouseEventLike): void => {
      if (!annotateEnabledRef.current) return;
      const targetType = eventTargetType(event);
      if (targetType === undefined || !GUTTER_TARGET_TYPES.has(targetType)) return;
      const line = eventLine(event);
      if (line === null) return;
      const liveLineCount = editor.getModel?.()?.getLineCount?.() ?? lineCountRef.current;
      const currentLineCount = Math.max(1, liveLineCount || 1);
      const current = stateRef.current;
      if (current.phase === 'open') previousOpenStateRef.current = current;

      // 与装饰聚合使用同一锚点收敛口径：完全越界锚点不渲染 Glyph，也不参与点击匹配
      const hasGlyphComments = commentsRef.current.some((comment) => {
        if (comment.anchor.kind !== 'code') return false;
        const clamped = clampCodeAnchorRange(comment.anchor, currentLineCount);
        return clamped !== null && clamped.startLine === line;
      });

      // 点击已有批注 Glyph（只读态也可打开）
      if (targetType === GUTTER_GLYPH_MARGIN && hasGlyphComments) {
        const range = unionStartLineRange(commentsRef.current, line, currentLineCount);
        if (beforeOpenRef.current && !beforeOpenRef.current(clampLineRange(range, currentLineCount), 'glyph')) {
          if (current.phase === 'open') dispatch({ type: 'restore', state: current });
          previousOpenStateRef.current = null;
          return;
        }
        dispatch({ type: 'glyph-open', line, lineCount: currentLineCount, range });
        onOpenRef.current?.(clampLineRange(range, currentLineCount), 'glyph');
        previousOpenStateRef.current = null;
        return;
      }

      if (!editableRef.current) {
        return;
      }

      const shiftKey = Boolean(event.event?.shiftKey);
      if (shiftKey) {
        if (beforeOpenRef.current) {
          const base = current.anchorLine ?? line;
          const range = clampLineRange(normalizeLineRange(base, line), currentLineCount);
          if (!beforeOpenRef.current(range, 'gutter')) {
            if (current.phase === 'open') dispatch({ type: 'restore', state: current });
            previousOpenStateRef.current = null;
            return;
          }
        }
        dispatch({ type: 'shift-click', line, lineCount: currentLineCount, editable: true });
        const nextAnchor = current.anchorLine ?? line;
        onOpenRef.current?.(clampLineRange(normalizeLineRange(nextAnchor, line), currentLineCount), 'gutter');
        previousOpenStateRef.current = null;
        return;
      }

      const clamped = clampLine(line, currentLineCount);
      dispatch({ type: 'gutter-down', line: clamped, lineCount: currentLineCount, editable: true });
      dragLineRef.current = clamped;
      const el = editor.getDomNode?.() ?? null;

      const resolveLineAt = (clientX: number, clientY: number): number | null => {
        const target = editor.getTargetAtClientPoint?.(clientX, clientY);
        if (target?.position?.lineNumber !== undefined) {
          return clampLine(target.position.lineNumber, currentLineCount);
        }
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        if (rect.height <= 0) return null;
        if (clientY < rect.top) return clampLine((dragLineRef.current ?? 1) - 1, currentLineCount);
        if (clientY > rect.bottom) return clampLine((dragLineRef.current ?? 1) + 1, currentLineCount);
        return null;
      };

      const scheduleAutoScroll = (): void => {
        if (rafRef.current !== null || typeof requestAnimationFrame !== 'function') return;
        const tick = (): void => {
          rafRef.current = null;
          const pointer = pointerRef.current;
          if (!pointer || !dragCleanupRef.current) return;
          const rect = el?.getBoundingClientRect();
          if (rect && rect.height > 0) {
            const edge = 24;
            let nextLine: number | null = null;
            if (pointer.y < rect.top + edge) {
              nextLine = clampLine((dragLineRef.current ?? 1) - 1, currentLineCount);
            } else if (pointer.y > rect.bottom - edge) {
              nextLine = clampLine((dragLineRef.current ?? 1) + 1, currentLineCount);
            }
            if (nextLine !== null && nextLine !== dragLineRef.current) {
              dragLineRef.current = nextLine;
              editor.revealLine?.(nextLine);
              dispatch({ type: 'drag-move', line: nextLine, lineCount: currentLineCount });
              rafRef.current = requestAnimationFrame(tick);
            }
          }
        };
        rafRef.current = requestAnimationFrame(tick);
      };

      let moved = false;
      const handleMouseMove = (mouseEvent: MouseEvent): void => {
        moved = true;
        pointerRef.current = { x: mouseEvent.clientX, y: mouseEvent.clientY };
        const resolved = resolveLineAt(mouseEvent.clientX, mouseEvent.clientY);
        if (resolved !== null) {
          dragLineRef.current = resolved;
          dispatch({ type: 'drag-move', line: resolved, lineCount: currentLineCount });
        }
        scheduleAutoScroll();
      };

      const finishSelection = (finalLine: number): void => {
        stopDrag();
        if (
          previousOpenStateRef.current &&
          beforeOpenRef.current
        ) {
          const range = clampLineRange(
            normalizeLineRange(stateRef.current.anchorLine ?? finalLine, finalLine),
            currentLineCount,
          );
          if (!beforeOpenRef.current(range, 'gutter')) {
            dispatch({ type: 'restore', state: previousOpenStateRef.current });
            previousOpenStateRef.current = null;
            return;
          }
        }
        const anchor = stateRef.current.anchorLine ?? clamped;
        dispatch({ type: 'drag-end', line: finalLine, lineCount: currentLineCount });
        previousOpenStateRef.current = null;
        onOpenRef.current?.(clampLineRange(normalizeLineRange(anchor, finalLine), currentLineCount), 'gutter');
      };

      const handleMouseUp = (mouseEvent: MouseEvent): void => {
        const resolved = moved ? resolveLineAt(mouseEvent.clientX, mouseEvent.clientY) : null;
        const finalLine = resolved ?? dragLineRef.current ?? clamped;
        finishSelection(finalLine);
      };

      const handleWindowLeave = (): void => {
        if (!dragCleanupRef.current) return;
        const finalLine = dragLineRef.current ?? clamped;
        finishSelection(finalLine);
      };

      const handleMouseOut = (mouseEvent: MouseEvent): void => {
        if (mouseEvent.relatedTarget === null) handleWindowLeave();
      };

      const handleBlur = (): void => {
        stopDrag();
        if (previousOpenStateRef.current) {
          dispatch({ type: 'restore', state: previousOpenStateRef.current });
          previousOpenStateRef.current = null;
        } else {
          dispatch({ type: 'blur' });
        }
      };

      const handleKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key !== 'Escape') return;
        stopDrag();
        // 正在新选时取消；若由已有面板开始切换，则恢复原面板
        if (previousOpenStateRef.current) {
          dispatch({ type: 'restore', state: previousOpenStateRef.current });
          previousOpenStateRef.current = null;
        } else {
          dispatch({ type: 'esc' });
        }
      };

      window.addEventListener('mousemove', handleMouseMove, true);
      window.addEventListener('mouseup', handleMouseUp, true);
      window.addEventListener('mouseout', handleMouseOut, true);
      window.addEventListener('blur', handleBlur);
      window.addEventListener('keydown', handleKeyDown, true);
      document.documentElement.addEventListener('mouseleave', handleWindowLeave);
      dragCleanupRef.current = () => {
        window.removeEventListener('mousemove', handleMouseMove, true);
        window.removeEventListener('mouseup', handleMouseUp, true);
        window.removeEventListener('mouseout', handleMouseOut, true);
        window.removeEventListener('blur', handleBlur);
        window.removeEventListener('keydown', handleKeyDown, true);
        document.documentElement.removeEventListener('mouseleave', handleWindowLeave);
      };
    };

    const maybeSubscribe = editor.onMouseDown?.(onMouseDown);
    return () => {
      if (maybeSubscribe && typeof maybeSubscribe === 'object') maybeSubscribe.dispose?.();
      stopDrag();
    };
  }, [editor, stopDrag]);

  // annotateEnabled 关闭：立即取消 selecting 并收起面板，不重建编辑器
  useEffect(() => {
    if (annotateEnabled) return;
    stopDrag();
    previousOpenStateRef.current = null;
    if (stateRef.current.phase !== 'idle') {
      dispatch({ type: 'annotate-off' });
    }
  }, [annotateEnabled, stopDrag]);

  // 只读态切换时取消尚未收敛的新选
  useEffect(() => {
    if (editable) return;
    if (stateRef.current.phase === 'selecting') {
      stopDrag();
      if (previousOpenStateRef.current) {
        dispatch({ type: 'restore', state: previousOpenStateRef.current });
        previousOpenStateRef.current = null;
      } else {
        dispatch({ type: 'esc' });
      }
    }
  }, [editable, stopDrag]);

  // Esc 收起 / 面板关闭通知
  useEffect(() => {
    if (state.phase === 'open') {
      lastOpenPhaseRef.current = true;
      return;
    }
    if (state.phase === 'idle' && lastOpenPhaseRef.current) {
      lastOpenPhaseRef.current = false;
      onCloseRef.current?.();
    }
  }, [state.phase]);

  useEffect(() => {
    if (!annotateEnabled || state.phase !== 'open') return;
    const handleKeyDown = (keyEvent: KeyboardEvent): void => {
      if (keyEvent.key !== 'Escape') return;
      if (keyEvent.defaultPrevented) return;
      const target = keyEvent.target as HTMLElement | null;
      if (target?.closest?.('[data-inline-annotation-zone]')) return;
      onEscapeOpenRef.current?.();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [annotateEnabled, state.phase]);

  // 卸载清理
  useEffect(() => () => {
    stopDrag();
  }, [stopDrag]);

  const range = useMemo(() => selectionRange(state), [state]);
  const clampedRange = useMemo(
    () => (range ? clampLineRange(range, Math.max(1, lineCount || 1)) : null),
    [range, lineCount],
  );

  return {
    state,
    range: clampedRange,
    openTarget,
    close,
    cancelSelecting,
  };
}
