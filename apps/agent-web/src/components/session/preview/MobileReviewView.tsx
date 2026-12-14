import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { ArrowLeft } from 'lucide-react';
import MarkdownContent from '../MarkdownContent';
import { useSessionFileContent } from './useSessionFileContent';
import {
  GET_SESSION_REVIEW,
  SUBMIT_SESSION_REVIEW,
  CANCEL_SESSION_REVIEW,
  type SessionReviewData,
} from '../../../graphql/preview';
import {
  REVIEW_STATUS_BADGE_CLASSES,
  reviewCancelReasonLabel,
  reviewStatusLabel,
} from './review-status';
import { subscribeSessionReviewRefresh } from '../../sidebar/review-refresh';
import { ConfirmDialog } from '../../ui/confirm-dialog';

/**
 * 移动端单屏精简评审（#759 功能点 3）：
 * - 顶部返回会话 + 状态 / 评审背景；文件下拉切换、只读阅读；
 * - 逐行批注与元素拾取为桌面端能力，这里明确提示但不阻断阅读与结论；
 * - 底部总体意见 + 通过 / 驳回 / 仅评论 + 取消评审（二次确认）；
 * - 空意见时驳回 / 仅评论禁用；通过始终可用；提交后展示终态。
 */
export interface MobileReviewViewProps {
  reviewId: string;
  sessionId: string;
  onBack: () => void;
}

function componentKind(filePath: string): 'markdown' | 'html' | 'code' {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  return 'code';
}

export function MobileReviewView({ reviewId, sessionId, onBack }: MobileReviewViewProps) {
  const [currentFile, setCurrentFile] = useState<string | null>(null);
  const [overallComment, setOverallComment] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [pollStopped, setPollStopped] = useState(false);

  const { data, loading, refetch } = useQuery<{ sessionReview: SessionReviewData | null }>(GET_SESSION_REVIEW, {
    variables: { id: reviewId },
    fetchPolicy: 'cache-and-network',
    pollInterval: pollStopped ? 0 : 15_000,
  });
  const review = data?.sessionReview ?? null;
  const resolved = review ? review.status !== 'PENDING' : false;

  useEffect(() => {
    setPollStopped(false);
    setCurrentFile(null);
    setOverallComment('');
  }, [reviewId]);

  useEffect(() => {
    if (resolved) setPollStopped(true);
  }, [resolved]);

  useEffect(() => {
    return subscribeSessionReviewRefresh((payload) => {
      if (!payload || !payload.reviewId || payload.reviewId === reviewId) {
        void refetch();
      }
    });
  }, [refetch, reviewId]);

  const activeFile = currentFile ?? review?.files[0] ?? null;
  const { status: fileStatus, content, truncated, error, retry } = useSessionFileContent(
    sessionId,
    activeFile ?? '',
    !activeFile,
  );

  const [submitReview, { loading: submitting }] = useMutation<{ submitSessionReview: SessionReviewData }>(
    SUBMIT_SESSION_REVIEW,
    { refetchQueries: [{ query: GET_SESSION_REVIEW, variables: { id: reviewId } }] },
  );
  const [cancelReview, { loading: canceling }] = useMutation<{ cancelSessionReview: SessionReviewData }>(
    CANCEL_SESSION_REVIEW,
    { refetchQueries: [{ query: GET_SESSION_REVIEW, variables: { id: reviewId } }] },
  );

  const emptyFeedback = overallComment.trim() === '';
  const fileKind = useMemo(() => (activeFile ? componentKind(activeFile) : 'code'), [activeFile]);

  const submit = useCallback(
    async (action: 'approve' | 'reject' | 'comment') => {
      if (action !== 'approve' && emptyFeedback) return;
      try {
        await submitReview({
          variables: {
            id: reviewId,
            input: {
              fileReviews: {},
              comment: overallComment.trim() !== '' ? overallComment.trim() : null,
              status: action,
            },
          },
        });
        toast.success('评审已提交');
        void refetch();
      } catch (submitError) {
        toast.error(`评审提交失败：${(submitError as Error).message}，可重试`);
        // 评审可能已被超时/取消收敛：刷新为服务端终态，避免重复提交
        void refetch();
      }
    },
    [emptyFeedback, overallComment, refetch, reviewId, submitReview],
  );

  const handleCancel = useCallback(async () => {
    try {
      await cancelReview({ variables: { id: reviewId } });
      toast.success('评审已取消');
      setCancelOpen(false);
      void refetch();
    } catch (cancelError) {
      toast.error(`取消失败：${(cancelError as Error).message}，请重试`);
      setCancelOpen(false);
      void refetch();
    }
  }, [cancelReview, refetch, reviewId]);

  if (loading && !review) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground" data-testid="mobile-review-loading">
        加载中…
      </div>
    );
  }
  if (!review) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground" data-testid="mobile-review-not-found">
        <p>Review 不存在或已删除</p>
        <button type="button" className="rounded-md border border-input px-3 py-1.5" onClick={onBack}>
          返回会话
        </button>
      </div>
    );
  }

  const background = review.summary?.trim() ? review.summary : null;
  const badgeLabel = reviewStatusLabel(review.status);
  const cancelReason = review.status === 'CANCELLED' ? reviewCancelReasonLabel(review.cancelReason) : null;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-x-hidden" data-testid="mobile-review-view">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <button
          type="button"
          className="flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onBack}
          data-testid="mobile-review-back"
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden />
          返回会话
        </button>
        <span
          className={`ml-auto shrink-0 rounded-sm px-2 py-0.5 text-xs ${REVIEW_STATUS_BADGE_CLASSES[review.status]}`}
          data-testid="mobile-review-status"
        >
          {badgeLabel}
        </span>
      </div>

      {background && (
        <div className="border-b border-border px-3 py-2" data-testid="mobile-review-background">
          <div className="mb-1 text-xs font-medium text-muted-foreground">评审背景</div>
          <p className="whitespace-pre-wrap break-words text-xs text-foreground">{background}</p>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        <label className="mb-1 block text-xs text-muted-foreground" htmlFor="mobile-review-file-select">
          评审文件
        </label>
        <select
          id="mobile-review-file-select"
          className="mb-2 min-h-11 w-full rounded-md border border-input bg-background px-2 text-sm"
          value={activeFile ?? ''}
          onChange={(event) => setCurrentFile(event.target.value)}
          data-testid="mobile-review-file-select"
        >
          {review.files.map((file) => (
            <option key={file} value={file}>
              {file}
            </option>
          ))}
        </select>

        <p className="mb-2 text-xs text-muted-foreground" data-testid="mobile-review-annotation-hint">
          逐行批注请在桌面端进行；此处可阅读文件并给出总体结论。
        </p>

        {activeFile && fileStatus === 'loading' && (
          <div className="animate-pulse py-4 text-sm text-muted-foreground" data-testid="mobile-review-file-loading">
            加载中…
          </div>
        )}
        {activeFile && fileStatus === 'error' && (
          <div className="flex flex-col gap-2 py-2 text-sm" data-testid="mobile-review-file-error">
            <div className="text-destructive-text">加载失败：{error?.message ?? '文件内容读取失败'}</div>
            <button
              type="button"
              className="min-h-11 self-start rounded-md border border-input px-3 text-xs hover:bg-muted"
              onClick={retry}
              data-testid="mobile-review-file-retry"
            >
              重试
            </button>
          </div>
        )}
        {activeFile && fileStatus === 'ready' && (
          <div className="min-w-0" data-testid="mobile-review-file-content">
            {truncated && (
              <div
                className="mb-2 rounded-sm border border-warning/40 bg-warning/10 px-2 py-1 text-xs"
                data-testid="mobile-review-truncated"
              >
                文件过大，内容已截断展示
              </div>
            )}
            {fileKind === 'markdown' ? (
              <div className="min-w-0">
                <MarkdownContent content={content} annotate={false} />
              </div>
            ) : (
              <pre className="max-w-full overflow-x-auto whitespace-pre rounded-md border border-border bg-code p-2 text-xs">
                <code>{content}</code>
              </pre>
            )}
          </div>
        )}
      </div>

      {!resolved ? (
        <div className="border-t border-border px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <textarea
            className="mb-1 min-h-16 w-full rounded-md border border-input bg-background p-2 text-sm"
            placeholder="总体评审意见"
            aria-label="总体评审意见"
            value={overallComment}
            onChange={(event) => setOverallComment(event.target.value)}
            data-testid="mobile-review-comment"
          />
          {emptyFeedback && (
            <p className="mb-1 text-xs text-warning-text" data-testid="mobile-review-empty-hint">
              请至少填写总体评审意见
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="min-h-11 rounded-md border border-input px-3 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
              onClick={() => setCancelOpen(true)}
              disabled={submitting || canceling}
              data-testid="mobile-review-cancel"
            >
              取消评审
            </button>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="min-h-11 rounded-md bg-success px-3 text-xs text-success-foreground disabled:opacity-50"
                onClick={() => void submit('approve')}
                disabled={submitting}
                data-testid="mobile-review-approve"
              >
                通过
              </button>
              <button
                type="button"
                className="min-h-11 rounded-md bg-destructive px-3 text-xs text-destructive-foreground disabled:opacity-50"
                onClick={() => void submit('reject')}
                disabled={submitting || emptyFeedback}
                data-testid="mobile-review-reject"
              >
                驳回
              </button>
              <button
                type="button"
                className="min-h-11 rounded-md bg-muted px-3 text-xs disabled:opacity-50"
                onClick={() => void submit('comment')}
                disabled={submitting || emptyFeedback}
                data-testid="mobile-review-comment-action"
              >
                仅评论
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="border-t border-border px-3 py-2 text-xs text-muted-foreground" data-testid="mobile-review-resolved">
          评审已完成：{badgeLabel}
          {cancelReason ? `（${cancelReason}）` : ''}
          {review.comment ? ` — ${review.comment}` : ''}
        </div>
      )}

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="取消本次评审？"
        description="取消后 Agent 将收到已取消结果，本次批注不会提交。"
        confirmLabel="确认取消评审"
        loading={canceling}
        onConfirm={handleCancel}
      />
    </div>
  );
}
