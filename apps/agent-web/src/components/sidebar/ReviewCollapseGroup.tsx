import { useEffect, useId, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, ClipboardCheck } from 'lucide-react';
import { GET_SIDEBAR_SESSION_REVIEWS } from '@/graphql/preview';
import type { SidebarSessionReviewItem, SidebarSessionReviewsData } from '@/graphql/preview';
import type { SessionReviewSummaryData } from '@/graphql/types';
import {
  REVIEW_STATUS_CLASSES,
  REVIEW_STATUS_DOT_CLASSES,
  reviewCancelReasonLabel,
  reviewStatusLabel,
} from '@/components/session/preview/review-status';
import { subscribeSessionReviewRefresh } from './review-refresh';

export interface ReviewCollapseGroupProps {
  /**
   * 可见性数据源（`HOME_OVERVIEW.sessionReviews`，零新增请求）：
   * 存在 PENDING 才渲染收纳行；待审查清零（含仅剩已审查历史）整体不渲染。
   */
  sessionReviews?: SessionReviewSummaryData[];
}

/**
 * 会话侧边栏 Review 收纳行（Issue #649 / 契约冻结后的前端实现）：
 * - 与「已归档」同款形态：`ClipboardCheck` +「Review」+ 展开箭头，默认收起、展示待审数量徽标（服务端上限 20，达到上限显示 20+）；
 * - 仅有待审查时渲染，清零即隐藏、来单即出现（SSE → HOME_OVERVIEW refetch 驱动）；
 *   挂载由父级 `ContextPanelFooter` 条件渲染负责，清零即卸载 → 展开态与查询/订阅自然复位；
 * - 展开后才按需查询 `GET_SIDEBAR_SESSION_REVIEWS`（`skip: !open || !hasPending`），
 *   分区「待审查」与内层折叠「已审查」（状态色 + 中文状态词双通道）；
 * - 条目点击深链 `/sessions/:id?review=:reviewId` 直达评审界面。
 */
export default function ReviewCollapseGroup({ sessionReviews = [] }: ReviewCollapseGroupProps) {
  const navigate = useNavigate();
  const panelId = useId();
  const historyToggleId = useId();
  const historyListId = useId();
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const pendingReviews = sessionReviews.filter((review) => review.status === 'PENDING');
  const hasPending = pendingReviews.length > 0;
  // 服务端 homeOverview.sessionReviews 上限 20：达到上限展示「20+」，避免误报真实总数
  const pendingBadge = pendingReviews.length >= 20 ? '20+' : String(pendingReviews.length);

  // 防御性复位：即使调用方无条件渲染（不卸载），待审查清零也会收起收纳行与内层「已审查」
  useEffect(() => {
    if (!hasPending) {
      setOpen(false);
      setHistoryOpen(false);
    }
  }, [hasPending]);

  const { data, loading, error, refetch } = useQuery<SidebarSessionReviewsData>(GET_SIDEBAR_SESSION_REVIEWS, {
    // 清零后不再发起查询（与父级卸载互为双保险），再次出现时默认收起 → skip 保持 true
    skip: !open || !hasPending,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  });

  // SSE `session_review_*` 到达：仅「可见且展开」的面板就地刷新（收起/隐藏态由 HOME_OVERVIEW 聚合驱动）
  useEffect(() => {
    if (!open || !hasPending) return;
    return subscribeSessionReviewRefresh(() => {
      void refetch();
    });
  }, [open, hasPending, refetch]);

  if (!hasPending) return null;

  const pending = data?.pending ?? [];
  const history = data?.history ?? [];
  const showLoading = loading && !data;
  const showError = Boolean(error) && !data;

  return (
    <div className="mb-1" data-testid="review-collapse-group">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-testid="review-collapse-row"
        className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="flex items-center gap-2">
          <ClipboardCheck className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span>Review</span>
          <span
            className="rounded-full bg-warning/20 px-1.5 text-xs font-medium tabular-nums text-warning-text"
            aria-label={`待审查 ${pendingBadge} 条（最多展示 20 条）`}
            data-testid="review-pending-badge"
          >
            {pendingBadge}
          </span>
        </span>
        {open ? (
          <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} />
        )}
      </button>

      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="Review 列表"
          className="mt-1 max-h-64 overflow-y-auto"
          data-testid="review-collapse-panel"
        >
          {showLoading ? (
            <p className="px-2.5 py-1.5 text-xs text-muted-foreground" data-testid="review-collapse-loading">
              加载中…
            </p>
          ) : showError ? (
            <div className="px-2.5 py-1.5 text-xs text-muted-foreground" data-testid="review-collapse-error">
              加载失败
              <button
                type="button"
                className="ml-2 underline hover:text-foreground"
                data-testid="review-collapse-retry"
                onClick={() => void refetch()}
              >
                重试
              </button>
            </div>
          ) : (
            <>
              <div data-testid="review-pending-list">
                <div className="px-2.5 py-1 text-xs font-medium text-muted-foreground">待审查</div>
                {pending.length === 0 ? (
                  <p className="px-2.5 py-1 text-xs text-muted-foreground">暂无待审查</p>
                ) : (
                  <ul className="space-y-0.5">
                    {pending.map((review) => (
                      <ReviewItem
                        key={review.id}
                        review={review}
                        onOpen={() => navigate(`/sessions/${review.sessionId}?review=${review.id}`)}
                      />
                    ))}
                  </ul>
                )}
              </div>

              {history.length > 0 && (
                <div className="mt-1 border-t border-border/60 pt-1">
                  <button
                    type="button"
                    id={historyToggleId}
                    aria-expanded={historyOpen}
                    aria-controls={historyOpen ? historyListId : undefined}
                    data-testid="review-history-toggle"
                    className="flex w-full items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setHistoryOpen((prev) => !prev)}
                  >
                    {historyOpen ? (
                      <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} />
                    ) : (
                      <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} />
                    )}
                    <span>已审查</span>
                  </button>
                  {historyOpen && (
                    <ul
                      id={historyListId}
                      role="group"
                      aria-labelledby={historyToggleId}
                      className="mt-0.5 space-y-0.5"
                      data-testid="review-history-list"
                    >
                      {history.map((review) => (
                        <ReviewItem
                          key={review.id}
                          review={review}
                          showStatus
                          onOpen={() => navigate(`/sessions/${review.sessionId}?review=${review.id}`)}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function ReviewItem({
  review,
  showStatus = false,
  onOpen,
}: {
  review: SidebarSessionReviewItem;
  /** 已审查条目展示中文状态词（颜色之外的第二通道） */
  showStatus?: boolean;
  onOpen: () => void;
}) {
  // 待审查条目未选择 cancelReason（仅 history 组查询），显式判空后再映射
  const cancelReason =
    review.status === 'CANCELLED' ? reviewCancelReasonLabel(review.cancelReason ?? null) : null;
  return (
    <li>
      <button
        type="button"
        data-testid={`review-collapse-item-${review.id}`}
        data-review-status={review.status}
        onClick={onOpen}
        className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          review.status === 'PENDING'
            ? 'border-warning/30 bg-warning/8 hover:bg-warning/12'
            : `border-border/60 bg-card/40 hover:bg-muted/60 ${REVIEW_STATUS_CLASSES[review.status]}`
        }`}
      >
        <span
          className={`mt-1 size-2 shrink-0 rounded-full ${REVIEW_STATUS_DOT_CLASSES[review.status]}`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-foreground">
            {review.sessionTitle || review.sessionId.slice(-8)}
          </span>
          <span className="mt-0.5 block truncate text-muted-foreground">
            {showStatus ? reviewStatusLabel(review.status) : reviewStatusLabel('PENDING')} ·{' '}
            <span className="tabular-nums">{review.files.length}</span> 个文件
            {cancelReason ? `（${cancelReason}）` : ''}
          </span>
        </span>
      </button>
    </li>
  );
}
