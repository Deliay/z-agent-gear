import { useEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { Pencil, Trash2, X } from 'lucide-react';
import type { LineRange, ReviewComment } from '../../../lib/preview/types';
import { sortIntersectingComments } from '../../../lib/preview/annotation-range';
import { MAX_ANNOTATION_BODY_LENGTH, validateAnnotationBody } from '../../../lib/preview/annotation-limits';
import { annotationAnchorTitle } from '../../../lib/preview/annotation-label';
import { formatDateTime } from '../../../lib/format';

export interface InlineAnnotationZoneProps {
  range: LineRange;
  comments: readonly ReviewComment[];
  editable: boolean;
  draft: string;
  onDraftChange: (body: string) => void;
  editingCommentId: string | null;
  editBody: string;
  onEditBodyChange: (body: string) => void;
  onStartEdit: (comment: ReviewComment) => void;
  onCancelEdit: () => void;
  onSaveEdit: (commentId: string, body: string) => void;
  onRemoveComment: (commentId: string) => void;
  onCommit: (body: string) => void;
  onCancel: () => void;
  onActivateComment?: (commentId: string) => void;
  activeCommentId?: string | null;
  onHeightChange?: (height: number) => void;
  /** 用户显式触发（打开/列表定位/确认取消恢复）时聚焦新增输入框 */
  focusSignal?: number;
}

function rangeLabel(range: LineRange): string {
  return range.startLine === range.endLine
    ? `L${range.startLine}`
    : `L${range.startLine}-L${range.endLine}`;
}

export function InlineAnnotationZone({
  range,
  comments,
  editable,
  draft,
  onDraftChange,
  editingCommentId,
  editBody,
  onEditBodyChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onRemoveComment,
  onCommit,
  onCancel,
  onActivateComment,
  activeCommentId = null,
  onHeightChange,
  focusSignal = 0,
}: InlineAnnotationZoneProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onHeightChangeRef = useRef(onHeightChange);
  useEffect(() => {
    onHeightChangeRef.current = onHeightChange;
  }, [onHeightChange]);
  const intersecting = useMemo(() => sortIntersectingComments(comments, range), [comments, range]);
  const draftValidation = useMemo(() => validateAnnotationBody(draft), [draft]);
  const editValidation = useMemo(() => validateAnnotationBody(editBody), [editBody]);

  // 打开 / 确认弹窗取消 / 退出编辑后恢复输入框焦点（只读态无输入）
  useEffect(() => {
    if (!editable || editingCommentId) return;
    const input = rootRef.current?.querySelector<HTMLTextAreaElement>('[data-inline-input="new"]');
    input?.focus();
  }, [editable, editingCommentId, focusSignal]);

  // 高度上报：必须使用 border-box 高度（含 padding 8px*2 + border 1px*2），
  // 否则 ViewZone 占位会比面板实际渲染高度少 18px，导致面板遮挡下一行代码。
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const report = (observedBorderBoxHeight?: number): void => {
      const rect = el.getBoundingClientRect?.();
      const fallback = rect && rect.height > 0 ? rect.height : el.offsetHeight || 0;
      const measured = observedBorderBoxHeight && observedBorderBoxHeight > 0
        ? observedBorderBoxHeight
        : fallback || 96;
      onHeightChangeRef.current?.(Math.max(96, Math.ceil(measured)));
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const borderBoxHeight = entry?.borderBoxSize?.[0]?.blockSize;
      report(typeof borderBoxHeight === 'number' && borderBoxHeight > 0 ? borderBoxHeight : undefined);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver !== 'undefined') return;
    const rect = el.getBoundingClientRect?.();
    const measured = rect && rect.height > 0 ? rect.height : el.offsetHeight || 96;
    onHeightChangeRef.current?.(Math.max(96, Math.ceil(measured)));
  }, [draft, editBody, editingCommentId, intersecting.length]);

  const submitDraft = (): void => {
    if (!editable || !draftValidation.ok) return;
    onCommit(draft.trim());
  };

  const saveEdit = (): void => {
    if (!editingCommentId || !editValidation.ok) return;
    onSaveEdit(editingCommentId, editBody.trim());
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // 阻断冒泡到 Monaco，但不 preventDefault，保留输入/选区默认行为
    event.stopPropagation();
    if (event.key === 'Escape') {
      if (editingCommentId) {
        onCancelEdit();
      } else {
        onCancel();
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      const composing = Boolean(event.nativeEvent.isComposing)
        || (event as unknown as { isComposing?: boolean }).isComposing === true;
      if (composing) return;
      const target = event.target as HTMLElement | null;
      const inputRole = target?.getAttribute('data-inline-input');
      if (inputRole === 'edit') {
        event.preventDefault();
        saveEdit();
      } else if (inputRole === 'new') {
        event.preventDefault();
        submitDraft();
      }
    }
  };

  const stopMouse = (event: MouseEvent<HTMLDivElement>): void => {
    event.stopPropagation();
  };
  const stopPointer = (event: PointerEvent<HTMLDivElement>): void => {
    event.stopPropagation();
  };

  const rangeText = rangeLabel(range);

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={`批注 ${rangeText}`}
      className="zag-annotation-zone flex min-h-24 w-full min-w-0 flex-col gap-2 border-y border-border bg-card px-3 py-2 text-sm text-foreground"
      data-inline-annotation-zone="true"
      data-testid="inline-annotation-zone"
      onMouseDown={stopMouse}
      onPointerDown={stopPointer}
      onKeyDown={handleKeyDown}
      onKeyUp={(event) => event.stopPropagation()}
    >
      <div className="flex shrink-0 items-center justify-between gap-2">
        <span
          className="rounded-sm bg-warning/15 px-1.5 py-0.5 font-mono text-xs font-medium tabular-nums text-warning-text"
          data-testid="inline-zone-range"
        >
          {rangeText}
        </span>
        <button
          type="button"
          className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="收起批注区"
          title="收起批注区"
          onClick={onCancel}
          data-testid="inline-annotation-close"
        >
          <X className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
      </div>

      {intersecting.length > 0 && (
        <ul className="flex min-w-0 flex-col gap-1.5" data-testid="inline-comment-list">
          {intersecting.map((comment) => {
            const editing = editingCommentId === comment.id;
            const active = activeCommentId === comment.id;
            const anchorLabel = annotationAnchorTitle(comment.anchor);
            return (
              <li
                key={comment.id}
                className={`min-w-0 rounded-md border px-2 py-1.5 ${
                  active ? 'border-warning bg-warning/10' : 'border-border bg-muted/40'
                }`}
                data-testid="inline-comment-item"
                data-comment-id={comment.id}
              >
                {editing ? (
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="rounded-sm bg-muted px-1 font-mono tabular-nums">{anchorLabel}</span>
                      <span className="tabular-nums">{formatDateTime(comment.createdAt)}</span>
                    </div>
                    <textarea
                      className="min-h-16 w-full min-w-0 resize-y rounded-sm border border-input bg-background p-2 text-sm break-words focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label="编辑批注内容"
                      value={editBody}
                      onChange={(event) => onEditBodyChange(event.target.value)}
                      data-inline-input="edit"
                      data-testid="inline-edit-input"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className={`font-mono text-xs tabular-nums ${
                          editValidation.length > MAX_ANNOTATION_BODY_LENGTH ? 'text-destructive-text' : 'text-muted-foreground'
                        }`}
                        data-testid="inline-edit-length"
                      >
                        {editValidation.length}/{MAX_ANNOTATION_BODY_LENGTH}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className="rounded-sm border border-input px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={onCancelEdit}
                          data-testid="inline-edit-cancel"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="rounded-sm bg-primary px-2 py-0.5 text-xs text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={saveEdit}
                          disabled={!editValidation.ok}
                          data-testid="inline-edit-save"
                        >
                          保存
                        </button>
                      </div>
                    </div>
                    {editValidation.length > MAX_ANNOTATION_BODY_LENGTH && (
                      <p className="text-xs text-destructive-text" data-testid="inline-edit-limit-error">
                        批注内容超出 {MAX_ANNOTATION_BODY_LENGTH} 字符上限，请精简后再保存
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    {onActivateComment ? (
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => onActivateComment(comment.id)}
                        data-testid="inline-comment-activate"
                      >
                        <span className="mr-1.5 rounded-sm bg-muted px-1 font-mono text-xs tabular-nums" title={anchorLabel}>
                          {anchorLabel}
                        </span>
                        <span className="whitespace-pre-wrap break-words text-sm">{comment.body}</span>
                        <span className="mt-1 block text-xs tabular-nums text-muted-foreground">
                          {formatDateTime(comment.createdAt)}
                        </span>
                      </button>
                    ) : (
                      <div className="min-w-0 flex-1">
                        <span className="mr-1.5 rounded-sm bg-muted px-1 font-mono text-xs tabular-nums" title={anchorLabel}>
                          {anchorLabel}
                        </span>
                        <span className="whitespace-pre-wrap break-words text-sm">{comment.body}</span>
                        <span className="mt-1 block text-xs tabular-nums text-muted-foreground">
                          {formatDateTime(comment.createdAt)}
                        </span>
                      </div>
                    )}
                    {editable && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          aria-label="编辑批注"
                          title="编辑批注"
                          className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onStartEdit(comment)}
                          data-testid="inline-comment-edit"
                        >
                          <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden />
                        </button>
                        <button
                          type="button"
                          aria-label="删除批注"
                          title="删除批注"
                          className="rounded-sm p-0.5 text-muted-foreground hover:text-destructive-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onRemoveComment(comment.id)}
                          data-testid="inline-comment-delete"
                        >
                          <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden />
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {editable && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <textarea
            className="min-h-16 w-full min-w-0 resize-y rounded-sm border border-input bg-background p-2 text-sm break-words placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="批注内容"
            placeholder="输入批注内容"
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            data-inline-input="new"
            data-testid="inline-annotation-input"
          />
          {draftValidation.length > MAX_ANNOTATION_BODY_LENGTH && (
            <p className="text-xs text-destructive-text" data-testid="inline-annotation-limit-error">
              批注内容超出 {MAX_ANNOTATION_BODY_LENGTH} 字符上限，请精简后再提交
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              <span
                className={`font-mono tabular-nums ${
                  draftValidation.length > MAX_ANNOTATION_BODY_LENGTH ? 'text-destructive-text' : ''
                }`}
                data-testid="inline-annotation-length"
              >
                {draftValidation.length}/{MAX_ANNOTATION_BODY_LENGTH}
              </span>
              <span className="ml-2">Cmd/Ctrl + Enter 提交 · Esc 取消</span>
            </span>
            <button
              type="button"
              className="rounded-sm bg-primary px-2.5 py-1 text-xs text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={submitDraft}
              disabled={!draftValidation.ok}
              data-testid="inline-annotation-submit"
            >
              提交批注
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
