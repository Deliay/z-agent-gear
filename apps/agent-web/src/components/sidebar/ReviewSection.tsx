import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { HOME_OVERVIEW } from '../../graphql/home';
import type { SessionReviewSummaryData } from '../../graphql/types';

/**
 * 侧边栏 Review 分区（提案 §5.2 实现点 11）：「待审查」（PENDING，含会话标题与
 * 文件数）默认展开、「已审查」（终态）默认折叠；数据源 `HOME_OVERVIEW.sessionReviews`
 * （`session_review_*` 用户级 SSE 触发上层 refetch），点击深链
 * `/sessions/{sessionId}?review={id}`；空分区整体不渲染。
 */

interface ReviewSectionProps {
  /** 外部注入数据（MainLayout HOME_OVERVIEW 同源）；缺省自查缓存 */
  sessionReviews?: SessionReviewSummaryData[];
}

function ReviewRow({ review }: { review: SessionReviewSummaryData }) {
  const navigate = useNavigate();
  const isPending = review.status === 'PENDING';
  const dotColor =
    review.status === 'PENDING'
      ? 'bg-warning'
      : review.status === 'APPROVED'
        ? 'bg-success'
        : review.status === 'REJECTED'
          ? 'bg-destructive'
          : 'bg-muted-foreground/50';

  return (
    <button
      type="button"
      className={
        isPending
          ? 'flex w-full items-start gap-2 rounded-lg border border-warning/30 bg-warning/8 px-2.5 py-2 text-left transition-colors hover:bg-warning/12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          : 'flex w-full items-center gap-2 rounded-lg border border-border/60 bg-card/40 px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      }
      onClick={() => navigate(`/sessions/${review.sessionId}?review=${review.id}`)}
      data-testid="review-section-item"
      data-review-status={review.status}
    >
      <span className={`mt-1 size-2 shrink-0 rounded-full ${dotColor}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-medium text-foreground">
          {review.sessionTitle || review.sessionId.slice(-8)}
        </div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground">
          等待审查 · {review.files.length} 个文件
        </div>
      </div>
    </button>
  );
}

export default function ReviewSection({ sessionReviews }: ReviewSectionProps) {
  const { data } = useQuery<{ homeOverview: { sessionReviews: SessionReviewSummaryData[] } }>(HOME_OVERVIEW, {
    fetchPolicy: 'cache-and-network',
    skip: sessionReviews !== undefined,
  });
  const reviews = sessionReviews ?? data?.homeOverview?.sessionReviews ?? [];
  const [pendingExpanded, setPendingExpanded] = useState(true);
  const [resolvedExpanded, setResolvedExpanded] = useState(false);

  const pending = reviews.filter((review) => review.status === 'PENDING');
  const resolved = reviews.filter((review) => review.status !== 'PENDING');
  if (reviews.length === 0) return null;

  return (
    <div className="mb-2 space-y-1.5" data-testid="review-section">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => setPendingExpanded((value) => !value)}
        data-testid="review-section-pending-toggle"
      >
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
          <span>待审查</span>
        </span>
        <span className="rounded-full bg-warning/15 px-1.5 py-0.5 text-xs font-semibold tabular-nums text-warning-text">
          {pending.length} 项等待
        </span>
      </button>
      {pendingExpanded && (
        <div className="space-y-1">
          {pending.length === 0 && (
            <div className="px-2 py-1 text-xs text-muted-foreground/60">暂无待审查</div>
          )}
          {pending.map((review) => (
            <ReviewRow key={review.id} review={review} />
          ))}
        </div>
      )}
      {resolved.length > 0 && (
        <div className="pt-0.5">
          <button
            type="button"
            className="flex w-full items-center gap-1 px-1.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setResolvedExpanded((value) => !value)}
            data-testid="review-section-resolved-toggle"
          >
            {resolvedExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            已审查（{resolved.length}）
          </button>
          {resolvedExpanded && (
            <div className="mt-1 space-y-1">
              {resolved.map((review) => (
                <ReviewRow key={review.id} review={review} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
