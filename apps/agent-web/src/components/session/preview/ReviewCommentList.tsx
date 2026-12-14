import { useEffect, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronRight, Pencil, Trash2 } from 'lucide-react';
import type { ReviewComment } from '../../../lib/preview/types';
import { annotationAnchorLabel, annotationAnchorTitle } from '../../../lib/preview/annotation-label';

/**
 * 评审面板「本文件批注」列表（#757 提案 D3 / 实现计划 FE-10）。
 *
 * - 展示锚点摘要 + 正文，点击整行定位（面板下发 `activeCommentId`）；
 * - `editable` 时支持就地编辑（保存 / 取消）与删除，即时写回草稿；
 * - `locateFailedIds` 命中时展示「位置已变化」，但不阻断编辑 / 删除 / 提交；
 * - 纯文本渲染（禁 `dangerouslySetInnerHTML`），列表可折叠（默认展开）且限高内部滚动。
 */
export interface ReviewCommentListProps {
  comments: ReviewComment[];
  editable: boolean;
  onUpdate?: (commentId: string, body: string) => void;
  onRemove?: (commentId: string) => void;
  onActivate?: (commentId: string) => void;
  /** 锚点无法定位的批注 id（位置已变化提示） */
  locateFailedIds?: ReadonlySet<string>;
  /** 是否允许折叠（终态保护态下也保留折叠能力） */
  collapsible?: boolean;
  /** 空态文案（终态无任何历史批注时展示「无批注内容」） */
  emptyText?: string;
}

export function ReviewCommentList({
  comments,
  editable,
  onUpdate,
  onRemove,
  onActivate,
  locateFailedIds,
  collapsible = true,
  emptyText = '本文件暂无批注',
}: ReviewCommentListProps) {
  const [expanded, setExpanded] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  // 列表内容变化时退出编辑（避免编辑已删除的批注）
  useEffect(() => {
    if (!editingId) return;
    if (!comments.some((comment) => comment.id === editingId)) {
      setEditingId(null);
      setDraft('');
    }
  }, [comments, editingId]);

  const startEditing = (comment: ReviewComment): void => {
    setEditingId(comment.id);
    setDraft(comment.body);
  };

  const cancelEditing = (): void => {
    setEditingId(null);
    setDraft('');
  };

  const save = (): void => {
    if (!editingId) return;
    const body = draft.trim();
    if (body === '') return;
    onUpdate?.(editingId, body);
    setEditingId(null);
    setDraft('');
  };

  const handleEditKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelEditing();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      save();
    }
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-col border-t border-border" data-testid="review-comment-list">
      <div className="flex shrink-0 items-center justify-between gap-2 px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {collapsible ? (
            <button
              type="button"
              className="flex shrink-0 items-center gap-1 rounded-sm text-left text-xs font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-expanded={expanded}
              data-testid="review-comment-toggle"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? (
                <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              ) : (
                <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              )}
              本文件批注
            </button>
          ) : (
            <span className="text-xs font-medium">本文件批注</span>
          )}
          <span className="rounded-sm bg-muted px-1 text-xs tabular-nums text-muted-foreground" data-testid="review-comment-count">
            {comments.length}
          </span>
        </div>
        {!editable && <span className="shrink-0 text-xs text-muted-foreground">只读</span>}
      </div>

      {expanded && (
        <div className="max-h-48 min-h-0 overflow-y-auto px-2 pb-2" data-testid="review-comment-scroll">
          {comments.length === 0 ? (
            <div className="py-1 text-xs text-muted-foreground" data-testid="review-comment-empty">
              {emptyText}
            </div>
          ) : (
            <ul className="space-y-1">
              {comments.map((comment) => {
                const locateFailed = locateFailedIds?.has(comment.id) ?? false;
                const editing = editingId === comment.id;
                return (
                  <li
                    key={comment.id}
                    className="rounded-sm border border-border px-2 py-1 text-xs"
                    data-testid="review-comment-item"
                  >
                    {editing ? (
                      <div className="flex flex-col gap-1">
                        <textarea
                          className="min-h-12 w-full rounded-sm border border-input bg-background p-1 text-xs"
                          aria-label="编辑批注正文"
                          value={draft}
                          onChange={(event) => setDraft(event.target.value)}
                          onKeyDown={handleEditKeyDown}
                          data-testid="review-comment-input"
                        />
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            className="rounded-sm border border-input px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted"
                            onClick={cancelEditing}
                            data-testid="review-comment-cancel"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="rounded-sm bg-primary px-2 py-0.5 text-xs text-primary-foreground disabled:opacity-50"
                            onClick={save}
                            disabled={draft.trim() === ''}
                            data-testid="review-comment-save"
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => onActivate?.(comment.id)}
                          data-testid="review-comment-locate"
                          title="定位到原文"
                        >
                          <span
                            className="mr-1 rounded-sm bg-muted px-1 font-mono"
                            title={annotationAnchorTitle(comment.anchor)}
                          >
                            {annotationAnchorLabel(comment.anchor)}
                          </span>
                          {locateFailed && (
                            <span className="mr-1 text-xs text-warning-text" data-testid="review-comment-locate-failed">
                              位置已变化
                            </span>
                          )}
                          <span className="break-words">{comment.body}</span>
                        </button>
                        {editable && (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              aria-label="编辑批注"
                              className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                              onClick={() => startEditing(comment)}
                              data-testid="review-comment-edit"
                            >
                              <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden />
                            </button>
                            <button
                              type="button"
                              aria-label="删除批注"
                              className="rounded-sm p-0.5 text-muted-foreground hover:text-destructive-text"
                              onClick={() => onRemove?.(comment.id)}
                              data-testid="review-comment-delete"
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
        </div>
      )}
    </section>
  );
}
