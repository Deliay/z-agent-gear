import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import MarkdownContent from '../MarkdownContent';
import { buildLineOffsets } from '../../../lib/preview/markdown-sourcepos';
import {
  buildRangeFromOffsets,
  isMarkdownAnchorValid,
  resolveMarkdownSelection,
  selectionInsideContainer,
} from '../../../lib/preview/markdown-selection';
import {
  clearInstance,
  destroyInstance,
  isHighlightSupported,
  registerInstance,
  setLocate,
  setPending as setPendingHighlight,
  syncComments,
  type CommentHighlightEntry,
} from '../../../lib/preview/markdown-highlight';
import {
  blockLengthBucket,
  logPreviewEvent,
  PREVIEW_EVENTS,
} from '../../../lib/preview/preview-events';
import { annotationAnchorLabel } from '../../../lib/preview/annotation-label';
import type { PopupRectLike } from '../../../lib/preview/popup-position';
import { AnnotationPopup } from './AnnotationPopup';
import { AnnotationList } from './AnnotationList';
import { useLocateFeedback } from './useLocateFeedback';
import type {
  AnnotationBatch,
  ReviewAnchor,
  ReviewAnnotationBinding,
  ReviewComment,
} from '../../../lib/preview/types';

/**
 * Markdown 预览 + 文本选择批注（提案 §3.3 / 实现计划 FE-12）。
 *
 * - 选区经 markdown-selection 三级映射（精确区间 / 唯一检索 / 块级兜底）；
 * - 高亮采用 CSS Custom Highlight API 注册表，不修改 React 托管 DOM；
 * - 容器外选区静默忽略，容器内无法映射提示；
 * - 预览态与评审态共用 locateComment 入口，锚点失效回执 not-found。
 */
export interface MarkdownPreviewProps extends ReviewAnnotationBinding {
  source: string;
  readOnly?: boolean;
  filePath?: string;
  truncated?: boolean;
  onConfirm?: (batch: AnnotationBatch) => void;
  onUnmappable?: () => void;
}

interface PendingSelection {
  anchor: Extract<ReviewAnchor, { kind: 'markdown' }>;
  range: Range;
  rect: PopupRectLike;
  containerRect: PopupRectLike;
}

function makeInstanceId(): string {
  return `md-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function rectOfRange(range: Range): PopupRectLike {
  try {
    const rect = range.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  } catch {
    return {};
  }
}

export function MarkdownPreview({
  source,
  filePath,
  truncated = false,
  onConfirm,
  onUnmappable,
  mode = 'preview',
  comments,
  editable = true,
  activeCommentId = null,
  onAddComment,
  onLocateResult,
}: MarkdownPreviewProps) {
  const controlled = mode === 'review';
  const [annotate, setAnnotate] = useState(false);
  const [localComments, setLocalComments] = useState<ReviewComment[]>([]);
  const [pending, setPending] = useState<PendingSelection | null>(null);
  const [summary, setSummary] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const [instanceId] = useState(() => makeInstanceId());
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fallbackElRef = useRef<HTMLElement | null>(null);

  const lineOffsets = useMemo(() => buildLineOffsets(source), [source]);
  const effectiveComments = useMemo(
    () => (controlled ? comments ?? [] : localComments),
    [controlled, comments, localComments],
  );
  const commentsRef = useRef<ReviewComment[]>(effectiveComments);
  useEffect(() => {
    commentsRef.current = effectiveComments;
  }, [effectiveComments]);
  const { locateFailedIds, markLocated, markFailed, reset: resetLocateFeedback } = useLocateFeedback(
    effectiveComments.map((comment) => comment.id),
    source,
  );

  const sourceposEnabled = controlled ? true : annotate;
  const selectionEnabled = controlled ? editable : annotate;
  const highlightsActive = controlled || annotate;

  // 注册/销毁实例（多实例高亮注册表）
  useEffect(() => {
    registerInstance(instanceId);
    return () => {
      destroyInstance(instanceId);
    };
  }, [instanceId]);

  // 内容变更：清空本实例高亮、待确认选区与降级定位态
  useEffect(() => {
    setPending(null);
    clearInstance(instanceId);
    return () => {
      if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
      fallbackElRef.current?.classList.remove('md-annotation-locate');
      fallbackElRef.current = null;
    };
  }, [source, instanceId]);

  // 批注评论高亮与批注列表按 id 对账（不修改 DOM）
  useEffect(() => {
    if (!highlightsActive) {
      clearInstance(instanceId);
      return;
    }
    const root = containerRef.current;
    const entries: CommentHighlightEntry[] = [];
    if (root) {
      for (const comment of effectiveComments) {
        if (comment.anchor.kind !== 'markdown') continue;
        if (!isMarkdownAnchorValid(comment.anchor, source)) continue;
        const range = buildRangeFromOffsets(
          root,
          source,
          lineOffsets,
          comment.anchor.startOffset,
          comment.anchor.endOffset,
        );
        if (range && !range.collapsed) entries.push({ id: comment.id, range });
      }
    }
    syncComments(instanceId, entries);
  }, [highlightsActive, effectiveComments, source, lineOffsets, instanceId]);

  // 当前待输入选区高亮
  useEffect(() => {
    if (highlightsActive && pending) {
      setPendingHighlight(instanceId, pending.range);
    } else {
      setPendingHighlight(instanceId, null);
    }
  }, [highlightsActive, pending, instanceId]);

  // 预览模式关闭批注模式后收起待确认选区
  useEffect(() => {
    if (controlled || annotate) return;
    setPending(null);
    setPendingHighlight(instanceId, null);
  }, [controlled, annotate, instanceId]);

  const clearFallbackLocate = useCallback(() => {
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    fallbackElRef.current?.classList.remove('md-annotation-locate');
    fallbackElRef.current = null;
  }, []);

  useEffect(() => clearFallbackLocate, [clearFallbackLocate]);

  const locateComment = useCallback((commentId: string): 'located' | 'not-found' => {
    const comment = commentsRef.current.find((item) => item.id === commentId);
    if (!comment || comment.anchor.kind !== 'markdown') {
      logPreviewEvent(PREVIEW_EVENTS.locateNotFound, { reason: 'comment-missing' });
      return 'not-found';
    }
    if (!isMarkdownAnchorValid(comment.anchor, source)) {
      logPreviewEvent(PREVIEW_EVENTS.locateNotFound, { reason: 'anchor-invalid' });
      return 'not-found';
    }
    const root = containerRef.current;
    if (!root) {
      logPreviewEvent(PREVIEW_EVENTS.locateNotFound, { reason: 'container-missing' });
      return 'not-found';
    }
    const range = buildRangeFromOffsets(
      root,
      source,
      lineOffsets,
      comment.anchor.startOffset,
      comment.anchor.endOffset,
    );
    if (!range) {
      logPreviewEvent(PREVIEW_EVENTS.locateNotFound, { reason: 'range-missing' });
      return 'not-found';
    }
    const startEl = range.startContainer.nodeType === 1
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
    const target = (startEl?.closest('[data-sourcepos]') as HTMLElement | null) ?? (startEl as HTMLElement | null) ?? root;
    target.scrollIntoView?.({ block: 'center' });
    clearFallbackLocate();
    if (isHighlightSupported()) {
      setLocate(instanceId, range);
    } else {
      target.classList.add('md-annotation-locate');
      fallbackElRef.current = target;
      fallbackTimerRef.current = setTimeout(() => {
        target.classList.remove('md-annotation-locate');
        if (fallbackElRef.current === target) fallbackElRef.current = null;
        fallbackTimerRef.current = null;
      }, 2000);
    }
    return 'located';
  }, [clearFallbackLocate, instanceId, lineOffsets, source]);

  // 受控态：activeCommentId 变化时经共用入口定位并回执
  useEffect(() => {
    if (!controlled) return;
    if (!activeCommentId) {
      setLocate(instanceId, null);
      return;
    }
    const comment = commentsRef.current.find((item) => item.id === activeCommentId);
    if (!comment || comment.anchor.kind !== 'markdown') return;
    const outcome = locateComment(activeCommentId);
    onLocateResult?.(activeCommentId, outcome);
  }, [controlled, activeCommentId, locateComment, onLocateResult, instanceId]);

  const closePending = useCallback((restoreFocus: boolean) => {
    setPending(null);
    setPendingHighlight(instanceId, null);
    window.getSelection()?.removeAllRanges();
    if (restoreFocus) containerRef.current?.focus();
  }, [instanceId]);

  const handleMouseUp = useCallback(() => {
    if (!selectionEnabled) return;
    const container = containerRef.current;
    if (!container) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!selectionInsideContainer(range, container)) {
      // 容器外选区静默忽略（selection-outside）
      return;
    }
    const selectedText = range.toString();
    if (selectedText.trim() === '') return;
    const cloned = range.cloneRange();
    const resolution = resolveMarkdownSelection({
      range: cloned,
      container,
      source,
      lineOffsets,
    });
    if (!resolution) {
      logPreviewEvent(PREVIEW_EVENTS.markdownUnmappable, { reason: 'unmappable' });
      (onUnmappable ?? (() => toast.error('该选择无法映射到原文')))();
      return;
    }
    if (resolution.level !== 'dom-exact') {
      logPreviewEvent(PREVIEW_EVENTS.markdownFallback, {
        resolutionLevel: resolution.level,
        blockLengthBucket: blockLengthBucket(resolution.anchor.text.length),
      });
    }
    const containerRect = container.getBoundingClientRect();
    setPending({
      anchor: resolution.anchor,
      range: cloned,
      rect: rectOfRange(cloned),
      containerRect: {
        left: containerRect.left,
        top: containerRect.top,
        right: containerRect.right,
        bottom: containerRect.bottom,
        width: containerRect.width,
        height: containerRect.height,
      },
    });
    setPendingHighlight(instanceId, cloned);
    selection.removeAllRanges();
  }, [instanceId, lineOffsets, onUnmappable, selectionEnabled, source]);

  const addComment = useCallback((body: string) => {
    if (body === '' || !pending) return;
    const comment: ReviewComment = {
      id: `md-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${effectiveComments.length}`,
      anchor: pending.anchor,
      body,
      createdAt: new Date().toISOString(),
    };
    if (controlled) {
      onAddComment?.(comment);
    } else {
      setLocalComments((prev) => [...prev, comment]);
    }
    closePending(true);
  }, [closePending, controlled, effectiveComments.length, onAddComment, pending]);

  const confirm = useCallback(() => {
    onConfirm?.({
      target: { source: 'markdown', ...(filePath ? { filePath } : {}) },
      comments: localComments,
      ...(summary.trim() !== '' ? { summary: summary.trim() } : {}),
    });
    setLocalComments([]);
    setSummary('');
    closePending(true);
    clearFallbackLocate();
    setLocate(instanceId, null);
    clearInstance(instanceId);
    resetLocateFeedback();
  }, [clearFallbackLocate, closePending, filePath, instanceId, localComments, onConfirm, resetLocateFeedback, summary]);

  const handleListLocate = useCallback((id: string) => {
    const outcome = locateComment(id);
    if (outcome === 'located') markLocated(id);
    else markFailed(id);
  }, [locateComment, markFailed, markLocated]);

  const updateLocalComment = useCallback((id: string, body: string) => {
    setLocalComments((prev) => prev.map((comment) => (
      comment.id === id ? { ...comment, body } : comment
    )));
  }, []);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="markdown-preview">
      {truncated && (
        <div className="border-b border-warning/40 bg-warning/10 px-2 py-1 text-xs" data-testid="md-truncated">
          文件过大，内容已截断展示
        </div>
      )}
      {!controlled && (
        <div className="flex items-center gap-2 border-b border-border px-2 py-1">
          <button
            type="button"
            className={`rounded-sm px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${annotate ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            onClick={() => {
              const next = !annotate;
              setAnnotate(next);
              if (!next) closePending(false);
            }}
            data-testid="md-annotate-toggle"
          >
            批注模式
          </button>
          {annotate && (
            <button
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={confirm}
              disabled={localComments.length === 0}
              data-testid="md-confirm"
            >
              确认回传
            </button>
          )}
        </div>
      )}
      <div
        ref={containerRef}
        tabIndex={-1}
        className="min-w-0 flex-1 overflow-auto p-2 focus-visible:outline-none"
        onMouseUp={handleMouseUp}
        data-testid="md-content"
      >
        <MarkdownContent content={source} annotate={sourceposEnabled} />
      </div>
      {!controlled && annotate && (
        <div className="border-t border-border p-2">
          {pending && (
            <AnnotationPopup
              anchorLabel={annotationAnchorLabel(pending.anchor)}
              anchorRect={pending.rect}
              containerRect={pending.containerRect}
              onConfirm={addComment}
              onCancel={() => closePending(true)}
            />
          )}
          <AnnotationList
            comments={localComments}
            onRemove={(id) => setLocalComments((prev) => prev.filter((c) => c.id !== id))}
            onUpdate={updateLocalComment}
            onLocate={handleListLocate}
            locateFailedIds={locateFailedIds}
          />
          <div className="mt-2">
            <input
              className="w-full rounded-sm border border-input bg-background px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              placeholder="总体意见（可选）"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              data-testid="md-summary"
            />
          </div>
        </div>
      )}
      {controlled && pending && selectionEnabled && (
        <div className="border-t border-border p-2">
          <AnnotationPopup
            anchorLabel={annotationAnchorLabel(pending.anchor)}
            anchorRect={pending.rect}
            containerRect={pending.containerRect}
            onConfirm={addComment}
            onCancel={() => closePending(true)}
          />
        </div>
      )}
    </div>
  );
}
