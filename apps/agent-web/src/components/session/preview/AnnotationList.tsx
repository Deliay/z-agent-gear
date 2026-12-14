import type { ReviewComment } from '../../../lib/preview/types';
import { annotationAnchorLabel } from '../../../lib/preview/annotation-label';

/**
 * 批注列表（提案 §5.2 实现点 4）：锚点摘要 + 删除单条（预览模式既有行为）。
 * 评审模式的「本文件批注」列表见 `ReviewCommentList`（查看 / 编辑 / 删除 / 定位）。
 * 传入 `onActivate` 时正文/锚点可点击定位并展开对应行内面板。
 */
export interface AnnotationListProps {
  comments: ReviewComment[];
  onRemove: (id: string) => void;
  onActivate?: (comment: ReviewComment) => void;
}

export function AnnotationList({ comments, onRemove, onActivate }: AnnotationListProps) {
  if (comments.length === 0) {
    return <div className="text-xs text-muted-foreground">暂无批注</div>;
  }
  return (
    <ul className="space-y-1" data-testid="annotation-list">
      {comments.map((comment) => {
        const content = (
          <>
            <span className="mr-1 rounded-sm bg-muted px-1 font-mono tabular-nums" title={annotationAnchorLabel(comment.anchor, 400)}>
              {annotationAnchorLabel(comment.anchor)}
            </span>
            <span className="break-words">{comment.body}</span>
          </>
        );
        return (
          <li
            key={comment.id}
            className="flex items-start justify-between gap-2 rounded-sm border border-border px-2 py-1 text-xs"
          >
            {onActivate ? (
              <button
                type="button"
                className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onActivate(comment)}
                data-testid="annotation-activate"
              >
                {content}
              </button>
            ) : (
              <div className="min-w-0">{content}</div>
            )}
            <button
              type="button"
              className="shrink-0 text-muted-foreground hover:text-destructive-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onRemove(comment.id)}
              data-testid="annotation-remove"
            >
              删除
            </button>
          </li>
        );
      })}
    </ul>
  );
}
