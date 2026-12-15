import { useEffect, useRef, useState } from 'react';
import type { LineRange, ReviewComment } from '../../../lib/preview/types';
import type {
  DecorationsCollectionLike,
  EditorMouseEventLike,
  MonacoEditorLike,
} from '../../../lib/preview/monaco-types';
import {
  buildCommentGlyphDecorations,
  buildCommentLineDecorations,
  buildFocusDecorations,
  buildHoverDecorations,
  buildSelectionDecorations,
  type DecorationSpec,
} from '../../../lib/preview/annotation-decorations';

export interface UseAnnotationDecorationsOptions {
  editor: MonacoEditorLike | null;
  selectionRange: LineRange | null;
  comments: readonly ReviewComment[];
  activeCommentId: string | null;
  lineCount: number;
  showAddGlyph: boolean;
  focusLine?: number;
}

interface DecorationCollections {
  selection: DecorationsCollectionLike;
  commentLines: DecorationsCollectionLike;
  commentGlyphs: DecorationsCollectionLike;
  hover: DecorationsCollectionLike;
  focus: DecorationsCollectionLike;
}

function createCollection(editor: MonacoEditorLike): DecorationsCollectionLike {
  if (editor.createDecorationsCollection) {
    return editor.createDecorationsCollection([]);
  }
  // 兜底：兼容仅提供 deltaDecorations 的旧桩
  let previous: string[] = [];
  return {
    set(decorations: readonly DecorationSpec[]) {
      previous = editor.deltaDecorations?.(previous, decorations) ?? [];
      return previous;
    },
    clear() {
      previous = editor.deltaDecorations?.(previous, []) ?? [];
    },
    dispose() {
      previous = editor.deltaDecorations?.(previous, []) ?? [];
    },
  };
}

function setCollection(collection: DecorationsCollectionLike, decorations: DecorationSpec[]): void {
  collection.set(decorations);
}

export function useAnnotationDecorations({
  editor,
  selectionRange,
  comments,
  activeCommentId,
  lineCount,
  showAddGlyph,
  focusLine,
}: UseAnnotationDecorationsOptions): void {
  const collectionsRef = useRef<DecorationCollections | null>(null);
  const [hoverLine, setHoverLine] = useState<number | null>(null);
  const hoverLineRef = useRef<number | null>(null);
  const [focusStage, setFocusStage] = useState<'highlight' | 'marker'>('highlight');

  // 创建 5 个独立 collection（选区 / 批注行 / Glyph / 悬停 + / 焦点）
  useEffect(() => {
    if (!editor) return;
    const collections: DecorationCollections = {
      selection: createCollection(editor),
      commentLines: createCollection(editor),
      commentGlyphs: createCollection(editor),
      hover: createCollection(editor),
      focus: createCollection(editor),
    };
    collectionsRef.current = collections;
    return () => {
      for (const collection of Object.values(collections)) {
        try {
          collection.clear?.();
          collection.dispose?.();
        } catch {
          // 忽略已销毁编辑器
        }
      }
      collectionsRef.current = null;
    };
  }, [editor]);

  // 选区装饰
  useEffect(() => {
    const collection = collectionsRef.current?.selection;
    if (!collection) return;
    setCollection(collection, buildSelectionDecorations(selectionRange, lineCount));
  }, [selectionRange, lineCount, editor]);

  // 批注行背景 / Glyph 装饰
  useEffect(() => {
    const collections = collectionsRef.current;
    if (!collections) return;
    setCollection(collections.commentLines, buildCommentLineDecorations(comments, activeCommentId, lineCount));
    setCollection(collections.commentGlyphs, buildCommentGlyphDecorations(comments, activeCommentId, lineCount));
  }, [comments, activeCommentId, lineCount, editor]);

  // 悬停「+」：仅可编辑批注时响应；行号变化才更新
  useEffect(() => {
    if (!editor || !showAddGlyph) {
      hoverLineRef.current = null;
      setHoverLine(null);
      return;
    }
    const onMove = (event: EditorMouseEventLike): void => {
      const targetType = event?.target?.type;
      // 仅行号槽 / Glyph Margin / 行装饰区悬停显示「+」；正文（CONTENT_TEXT=6）不显示
      const isGutter = targetType === 2 || targetType === 3 || targetType === 4;
      const line = event?.target?.position?.lineNumber;
      const next = isGutter && typeof line === 'number' && Number.isFinite(line) && line >= 1
        ? Math.floor(line)
        : null;
      if (next === hoverLineRef.current) return;
      hoverLineRef.current = next;
      setHoverLine(next);
    };
    const onLeave = (): void => {
      if (hoverLineRef.current === null) return;
      hoverLineRef.current = null;
      setHoverLine(null);
    };
    const moveSub = editor.onMouseMove?.(onMove);
    const leaveSub = editor.onMouseLeave?.(onLeave);
    return () => {
      if (moveSub && typeof moveSub === 'object') moveSub.dispose?.();
      if (leaveSub && typeof leaveSub === 'object') leaveSub.dispose?.();
      hoverLineRef.current = null;
    };
  }, [editor, showAddGlyph]);

  useEffect(() => {
    const collection = collectionsRef.current?.hover;
    if (!collection) return;
    setCollection(collection, buildHoverDecorations(hoverLine, lineCount));
  }, [hoverLine, lineCount, editor]);

  // 焦点定位：3s 高亮后收敛为常驻标记
  useEffect(() => {
    if (!focusLine || focusLine < 1) {
      setFocusStage('highlight');
      return;
    }
    setFocusStage('highlight');
    const timer = setTimeout(() => setFocusStage('marker'), 3000);
    return () => clearTimeout(timer);
  }, [focusLine]);

  useEffect(() => {
    const collection = collectionsRef.current?.focus;
    if (!collection) return;
    setCollection(collection, buildFocusDecorations(focusLine ?? null, focusStage, lineCount));
  }, [focusLine, focusStage, lineCount, editor]);
}
