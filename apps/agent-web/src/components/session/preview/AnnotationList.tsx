import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Pencil, Trash2 } from 'lucide-react';
import type { ReviewComment } from '../../../lib/preview/types';
import { annotationAnchorLabel, annotationAnchorTitle } from '../../../lib/preview/annotation-label';

/**
 * 批注列表（实现计划 FE-11 / #766 T-MIA-WEB18）：
 * 限高内部滚动、可折叠计数、就地编辑（快捷键/空内容禁用）、删除、点击定位与
 * 「位置已变化」失败提示；与评审态 ReviewCommentList 共享锚点摘要形态。
 * 传入 `onActivate` 时点击正文/锚点回调 `onActivate(comment)`（CodePreview 行内面板），
 * 否则传入 `onLocate` 时回调 `onLocate(id)`（预览模式定位）。
 */
export interface AnnotationListProps {
  comments: ReviewComment[];
  onRemove: (id: string) => void;
  onUpdate?: (id: string, body: string) => void;
  onLocate?: (id: string) => void;
  onActivate?: (comment: ReviewComment) => void;
  locateFailedIds?: ReadonlySet<string>;
  collapsible?: boolean;
  emptyText?: string;
  /** 应用预览元素批注扩展位（截图预览/降级徽标/单条取消附图） */
  renderItemExtra?: (comment: ReviewComment) => ReactNode;
}

export function AnnotationList({
  comments,
  onRemove,
  onUpdate,
  onLocate,
  onActivate,
  locateFailedIds,
  collapsible = true,
  emptyText = '暂无批注',
  renderItemExtra,
}: AnnotationListProps) {
  const [expanded, setExpanded] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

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
    const nextBody = draft.trim();
    if (nextBody === '') return;
    onUpdate?.(editingId, nextBody);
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

  const remove = (id: string): void => {
    if (editingId === id) cancelEditing();
    onRemove(id);
  };

  return (
    <section className="flex min-h-0 min-w-0 flex-col" data-testid="annotation-list-section">
      <div className="flex shrink-0 items-center gap-1.5 px-1 py-1">
        {collapsible ? (
          <button
            type="button"
            className="flex shrink-0 items-center gap-1 rounded-sm text-left text-xs font-medium text-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            data-testid="annotation-list-toggle"
          >
            {expanded ? (
              <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            )}
            批注列表
          </button>
        ) : (
          <span className="text-xs font-medium">批注列表</span>
        )}
        <span
          className="rounded-sm bg-muted px-1 text-xs tabular-nums text-muted-foreground"
          data-testid="annotation-count"
        >
          {comments.length}
        </span>
      </div>

      {expanded && (
        <div className="max-h-48 min-h-0 overflow-y-auto px-1 pb-1" data-testid="annotation-list-scroll">
          {comments.length === 0 ? (
            <div className="py-1 text-xs text-muted-foreground" data-testid="annotation-empty">
              {emptyText}
            </div>
          ) : (
            <ul className="space-y-1" data-testid="annotation-list">
              {comments.map((comment) => {
                const editing = editingId === comment.id;
                const locateFailed = locateFailedIds?.has(comment.id) ?? false;
                const clickable = Boolean(onActivate || onLocate);
                const content = (
                  <>
                    <span
                      className="mr-1 inline-block max-w-full truncate align-bottom rounded-sm bg-muted px-1 font-mono"
                      title={comment.anchor.kind === 'app' ? comment.anchor.selector : annotationAnchorTitle(comment.anchor)}
                    >
                      {annotationAnchorLabel(comment.anchor)}
                    </span>
                    {locateFailed && (
                      <span className="mr-1 text-xs text-warning-text" data-testid="annotation-locate-failed">
                        位置已变化
                      </span>
                    )}
                    <span className="break-words">{comment.body}</span>
                  </>
                );
                const activate = (): void => {
                  if (onActivate) onActivate(comment);
                  else onLocate?.(comment.id);
                };
                return (
                  <li
                    key={comment.id}
                    className="flex min-w-0 flex-col gap-1 rounded-sm border border-border px-2 py-1 text-xs"
                    data-testid="annotation-item"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-2">
                    {editing ? (
                      <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <textarea
                          className="min-h-12 w-full rounded-sm border border-input bg-background p-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          aria-label="编辑批注正文"
                          value={draft}
                          onChange={(event) => setDraft(event.target.value)}
                          onKeyDown={handleEditKeyDown}
                          data-testid="annotation-edit-input"
                        />
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            className="rounded-sm border border-input px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={cancelEditing}
                            data-testid="annotation-edit-cancel"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="rounded-sm bg-primary px-2 py-0.5 text-xs text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={save}
                            disabled={draft.trim() === ''}
                            data-testid="annotation-save"
                          >
                            保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {clickable ? (
                          <button
                            type="button"
                            className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={activate}
                            title={onActivate ? undefined : '定位到原文'}
                            data-testid={onActivate ? 'annotation-activate' : 'annotation-locate'}
                          >
                            {content}
                          </button>
                        ) : (
                          <div className="min-w-0 flex-1" data-testid="annotation-content">
                            {content}
                          </div>
                        )}
                        <div className="flex shrink-0 items-center gap-1">
                          {onUpdate && (
                            <button
                              type="button"
                              aria-label="编辑批注"
                              className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              onClick={() => startEditing(comment)}
                              data-testid="annotation-edit"
                            >
                              <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden />
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label="删除批注"
                            className="rounded-sm p-0.5 text-muted-foreground hover:text-destructive-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => remove(comment.id)}
                            data-testid="annotation-remove"
                          >
                            <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden />
                          </button>
                        </div>
                      </>
                    )}
                    </div>
                    {!editing && renderItemExtra?.(comment)}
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
