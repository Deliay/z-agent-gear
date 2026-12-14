import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import MarkdownContent from '../MarkdownContent';
import {
  buildLineOffsets,
  mapSelectionToSource,
  parseSourcePos,
  sourcePosToOffsets,
} from '../../../lib/preview/markdown-sourcepos';
import { AnnotationPopup } from './AnnotationPopup';
import { AnnotationList } from './AnnotationList';
import type {
  AnnotationBatch,
  ReviewAnnotationBinding,
  ReviewComment,
} from '../../../lib/preview/types';

/**
 * Markdown 预览 + 文本选择批注（提案 §5.2 实现点 3）。
 *
 * 预览模式（缺省）：批注模式注入 `data-sourcepos`（仅批注模式，预览零开销）；
 * `onMouseUp` 取选区 anchor/focus 节点最近 `[data-sourcepos]` 并集换算源文 offset，
 * 切片原文（含标记符号）；不可映射 toast「该选择无法映射到原文」。
 *
 * 评审模式（`mode='review'`，受控）：恒注入 `data-sourcepos`（终态也要能定位）、
 * 无「批注模式」/「确认回传」/ 单文件总体意见；`editable=false` 时不响应选择，
 * `activeCommentId` 按 `startOffset/endOffset` 定位段落并临时高亮，找不到回执 not-found。
 */
export interface MarkdownPreviewProps extends ReviewAnnotationBinding {
  source: string;
  readOnly?: boolean;
  filePath?: string;
  /** 内容因 maxBytes 截断（顶部提示条） */
  truncated?: boolean;
  onConfirm?: (batch: AnnotationBatch) => void;
  /** 注入测试用提示（默认 alert，测试可注入 spy） */
  onUnmappable?: () => void;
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
  const [pending, setPending] = useState<{ text: string; startOffset: number; endOffset: number } | null>(null);
  const [summary, setSummary] = useState('');
  const highlightRef = useRef<Range | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const commentsRef = useRef<ReviewComment[]>([]);
  const lineOffsets = useMemo(() => buildLineOffsets(source), [source]);
  const effectiveComments = useMemo(
    () => (controlled ? comments ?? [] : localComments),
    [controlled, comments, localComments],
  );
  // 定位逻辑只在 activeCommentId 变化时读一次批注
  useEffect(() => {
    commentsRef.current = effectiveComments;
  }, [effectiveComments]);
  // 评审模式恒注入 sourcepos（终态定位依赖）；预览模式仅批注模式注入
  const sourceposEnabled = controlled ? true : annotate;
  const selectionEnabled = controlled ? editable : annotate;

  const handleMouseUp = useCallback(() => {
    if (!selectionEnabled) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const anchorEl = (selection.anchorNode?.nodeType === 1
      ? selection.anchorNode
      : selection.anchorNode?.parentElement) as Element | null;
    const focusEl = (selection.focusNode?.nodeType === 1
      ? selection.focusNode
      : selection.focusNode?.parentElement) as Element | null;
    const anchorPos = anchorEl?.closest('[data-sourcepos]')?.getAttribute('data-sourcepos');
    const focusPos = focusEl?.closest('[data-sourcepos]')?.getAttribute('data-sourcepos');
    const offsets = mapSelectionToSource(anchorPos, focusPos, source, lineOffsets);
    if (!offsets) {
      (onUnmappable ?? (() => toast.error('该选择无法映射到原文')))();
      return;
    }
    setPending({
      text: source.slice(offsets.startOffset, offsets.endOffset),
      startOffset: offsets.startOffset,
      endOffset: offsets.endOffset,
    });
    // B1：保留原生选区作为「选择后视觉高亮」，确认批注后由 highlightRef 包裹覆盖层
    highlightRef.current = range.cloneRange();
  }, [lineOffsets, onUnmappable, selectionEnabled, source]);

  const addComment = useCallback((body: string) => {
    if (body === '' || !pending) return;
    const comment: ReviewComment = {
      id: `md-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${effectiveComments.length}`,
      anchor: { kind: 'markdown', text: pending.text, startOffset: pending.startOffset, endOffset: pending.endOffset },
      body,
      createdAt: new Date().toISOString(),
    };
    if (controlled) {
      onAddComment?.(comment);
    } else {
      // B1：确认批注后将选区包裹为持久高亮覆盖层（跨界选区 best-effort，失败保留列表呈现）
      try {
        const mark = document.createElement('mark');
        mark.className = 'md-annotation-highlight';
        highlightRef.current?.surroundContents(mark);
      } catch { /* 跨节点选区无法整体包裹，忽略 */ }
      setLocalComments((prev) => [...prev, comment]);
    }
    highlightRef.current = null;
    window.getSelection()?.removeAllRanges();
    setPending(null);
  }, [controlled, effectiveComments.length, onAddComment, pending]);

  // 定位：activeCommentId → offset 所在段落滚动 + 临时高亮；无法定位回执 not-found
  useEffect(() => {
    if (!controlled || !activeCommentId) return;
    const comment = commentsRef.current.find((item) => item.id === activeCommentId);
    if (!comment || comment.anchor.kind !== 'markdown') return;
    const root = containerRef.current;
    if (!root) {
      onLocateResult?.(activeCommentId, 'not-found');
      return;
    }
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-sourcepos]'));
    let target: HTMLElement | null = null;
    for (const node of nodes) {
      const pos = parseSourcePos(node.getAttribute('data-sourcepos'));
      if (!pos) continue;
      const offsets = sourcePosToOffsets(pos, source, lineOffsets);
      if (!offsets) continue;
      if (comment.anchor.startOffset >= offsets.startOffset && comment.anchor.startOffset <= offsets.endOffset) {
        target = node;
        break;
      }
    }
    if (!target) {
      onLocateResult?.(activeCommentId, 'not-found');
      return;
    }
    target.scrollIntoView?.({ block: 'center' });
    target.classList.add('md-annotation-locate');
    const node = target;
    const timer = setTimeout(() => node.classList.remove('md-annotation-locate'), 2000);
    onLocateResult?.(activeCommentId, 'located');
    return () => {
      clearTimeout(timer);
      node.classList.remove('md-annotation-locate');
    };
    // commentsRef 故意不入依赖：仅 activeCommentId 变化时定位一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controlled, activeCommentId, source, lineOffsets]);

  const confirm = useCallback(() => {
    onConfirm?.({
      target: { source: 'markdown', ...(filePath ? { filePath } : {}) },
      comments: localComments,
      ...(summary.trim() !== '' ? { summary: summary.trim() } : {}),
    });
    // A2：确认回传后清空批注状态
    setLocalComments([]);
    setSummary('');
  }, [filePath, localComments, onConfirm, summary]);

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
            className={`rounded-sm px-2 py-1 text-xs ${annotate ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            onClick={() => setAnnotate((value) => !value)}
            data-testid="md-annotate-toggle"
          >
            批注模式
          </button>
          {annotate && (
            <button
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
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
        className="min-w-0 flex-1 overflow-auto p-2"
        onMouseUp={handleMouseUp}
        data-testid="md-content"
      >
        <MarkdownContent content={source} annotate={sourceposEnabled} />
      </div>
      {!controlled && annotate && (
        <div className="relative border-t border-border p-2">
          {pending && (
            <AnnotationPopup
              anchorLabel={pending.text.length > 40 ? `${pending.text.slice(0, 40)}…` : pending.text}
              onConfirm={addComment}
              onCancel={() => setPending(null)}
            />
          )}
          <AnnotationList comments={localComments} onRemove={(id) => setLocalComments((prev) => prev.filter((c) => c.id !== id))} />
          <div className="mt-2">
            <input
              className="w-full rounded-sm border border-input bg-background px-2 py-1 text-xs"
              placeholder="总体意见（可选）"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              data-testid="md-summary"
            />
          </div>
        </div>
      )}
      {controlled && pending && selectionEnabled && (
        <div className="relative border-t border-border p-2">
          <AnnotationPopup
            anchorLabel={pending.text.length > 40 ? `${pending.text.slice(0, 40)}…` : pending.text}
            onConfirm={addComment}
            onCancel={() => setPending(null)}
          />
        </div>
      )}
    </div>
  );
}
