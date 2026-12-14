import { useEffect } from 'react';
import { useQuery } from '@apollo/client/react';
import { Loader2, MessageSquare } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import {
  GET_SESSION_REVIEW_RECORDS,
  type SessionReviewRecordItem,
  type SessionReviewRecordsData,
} from '../../graphql/preview';
import {
  REVIEW_STATUS_BADGE_CLASSES,
  reviewCancelReasonLabel,
  reviewCancelReasonTitle,
  reviewStatusLabel,
} from './preview/review-status';
import { subscribeSessionReviewRefresh } from '../sidebar/review-refresh';
import { formatDateTime } from '../../lib/format';

/**
 * 会话「评审记录」弹层（#757 提案 D7 / 实现计划 FE-12）。
 *
 * - 会话维度别名双查询（待审 `statuses: [PENDING]` + 历史四终态），`skip: !open` 懒加载；
 * - `cache-and-network` + `notifyOnNetworkStatusChange: false`：重开即展示缓存并后台刷新；
 * - 打开期间订阅 `session-review` SSE，仅本会话（或无 sessionId 的兼容载荷）触发 refetch；
 * - 点击记录回传 `reviewId` 并关闭；分区空态 / 加载失败就地重试。
 */
export interface ReviewRecordsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  onOpenReview: (reviewId: string) => void;
}

function RecordRow({
  review,
  onOpen,
}: {
  review: SessionReviewRecordItem;
  onOpen: (reviewId: string) => void;
}) {
  const cancelReason = review.status === 'CANCELLED' ? reviewCancelReasonLabel(review.cancelReason) : null;
  const cancelTitle = review.status === 'CANCELLED' ? reviewCancelReasonTitle(review.cancelReason) : null;
  return (
    <li>
      <button
        type="button"
        className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onOpen(review.id)}
        data-testid="review-records-item"
        data-review-id={review.id}
      >
        <span
          className={`shrink-0 rounded-sm px-1.5 py-0.5 text-xs ${REVIEW_STATUS_BADGE_CLASSES[review.status]}`}
        >
          {reviewStatusLabel(review.status)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 truncate text-xs text-foreground">
            {review.sessionTitle || '会话评审'}
          </span>
          <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            <span className="tabular-nums">{review.files.length} 个文件</span>
            <span className="tabular-nums" title={review.createdAt}>
              发起 {formatDateTime(review.createdAt)}
            </span>
            {review.resolvedAt && (
              <span className="tabular-nums" title={review.resolvedAt}>
                结束 {formatDateTime(review.resolvedAt)}
              </span>
            )}
            {cancelReason && (
              <span title={cancelTitle ?? undefined} data-testid="review-records-cancel-reason">
                {cancelReason}
              </span>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

function Section({
  title,
  reviews,
  emptyText,
  testId,
  onOpen,
}: {
  title: string;
  reviews: SessionReviewRecordItem[];
  emptyText: string;
  testId: string;
  onOpen: (reviewId: string) => void;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <h3 className="px-2 text-xs font-medium text-muted-foreground">{title}</h3>
      {reviews.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground" data-testid={`${testId}-empty`}>
          {emptyText}
        </p>
      ) : (
        <ul className="flex flex-col">
          {reviews.map((review) => (
            <RecordRow key={review.id} review={review} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </section>
  );
}

export default function ReviewRecordsDialog({
  open,
  onOpenChange,
  sessionId,
  onOpenReview,
}: ReviewRecordsDialogProps) {
  const { data, loading, error, refetch } = useQuery<SessionReviewRecordsData>(GET_SESSION_REVIEW_RECORDS, {
    variables: { sessionId },
    skip: !open,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  });

  useEffect(() => {
    if (!open) return;
    return subscribeSessionReviewRefresh((payload) => {
      if (!payload || !payload.reviewId || payload.sessionId === sessionId || !payload.sessionId) {
        void refetch();
      }
    });
  }, [open, refetch, sessionId]);

  const pending = data?.pending ?? [];
  const history = data?.history ?? [];

  const handleOpen = (reviewId: string): void => {
    onOpenReview(reviewId);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="review-records-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
            评审记录
          </DialogTitle>
          <DialogDescription>查看本会话的待审查与历史评审，点击记录打开对应评审。</DialogDescription>
        </DialogHeader>

        {loading && !data ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground" data-testid="review-records-loading">
            <Loader2 className="size-3.5 animate-spin" strokeWidth={1.75} aria-hidden />
            加载中…
          </div>
        ) : error ? (
          <div className="flex flex-col gap-2 px-2 py-2 text-xs" data-testid="review-records-error">
            <span className="text-destructive-text">加载失败：{error.message || '评审记录读取失败'}</span>
            <button
              type="button"
              className="self-start rounded-sm border border-input px-2 py-1 text-xs hover:bg-muted"
              onClick={() => void refetch()}
              data-testid="review-records-retry"
            >
              重试
            </button>
          </div>
        ) : (
          <div className="flex max-h-80 flex-col gap-3 overflow-y-auto">
            <Section
              title="待审查"
              reviews={pending}
              emptyText="暂无待审查评审"
              testId="review-records-pending"
              onOpen={handleOpen}
            />
            <Section
              title="历史"
              reviews={history}
              emptyText="暂无历史评审"
              testId="review-records-history"
              onOpen={handleOpen}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
