import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { History, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  GET_AUTOMATION_RUNS,
  type GetAutomationRunsQuery,
  type GetAutomationRunsQueryVariables,
} from '@/graphql/automation';
import { automationRunStatusVisual } from '@/lib/status-matrix';
import {
  automationErrorMessage,
  automationResourceLink,
  runSourceLabel,
} from '@/lib/automation-utils';
import { formatDateTime } from '@/lib/format';

const RUN_PAGE_SIZE = 20;

export interface AutomationRunHistoryListProps {
  triggerId: string;
  /** 深链 `?runId=` 高亮定位 */
  highlightRunId?: string | null;
  /** 测试试跑 / 触发状态刷新后递增，驱动列表重新拉取 */
  refreshToken?: number;
}

/**
 * 自动化执行历史列表：按时间倒序稳定游标分页，`fetchMore` 加载更多。
 * 分页累积由 `createAgentGearCache` 的 `automationRuns` FieldPolicy（keyArgs: ['triggerId']）保障。
 */
export default function AutomationRunHistoryList({
  triggerId,
  highlightRunId,
  refreshToken = 0,
}: AutomationRunHistoryListProps) {
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [autoFetchTick, setAutoFetchTick] = useState(0);
  const lastRefreshRef = useRef(refreshToken);
  const autoFetchingRef = useRef(false);
  const attemptedCursorsRef = useRef<Set<string>>(new Set());
  const lastScrolledRunRef = useRef<string | null>(null);

  const { data, loading, error, fetchMore, refetch } = useQuery<
    GetAutomationRunsQuery,
    GetAutomationRunsQueryVariables
  >(GET_AUTOMATION_RUNS, {
    variables: { triggerId, first: RUN_PAGE_SIZE },
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  });

  const connection = data?.automationRuns;
  const runs = useMemo(() => connection?.items ?? [], [connection]);
  const nextCursor = connection?.nextCursor ?? null;
  const hasNextPage = connection?.hasNextPage ?? false;

  useEffect(() => {
    setLoadingMore(false);
    setLoadMoreError(null);
    autoFetchingRef.current = false;
    attemptedCursorsRef.current.clear();
    lastScrolledRunRef.current = null;
  }, [triggerId, highlightRunId]);

  useEffect(() => {
    if (lastRefreshRef.current === refreshToken) return;
    lastRefreshRef.current = refreshToken;
    void Promise.resolve(refetch?.()).catch(() => undefined);
  }, [refreshToken, refetch]);

  // 深链 runId 不在当前页时按游标持续补拉直到命中或分页耗尽；
  // 记录已尝试 cursor 并加 in-flight 守卫，防止 cursor 不变/并发导致死循环。
  useEffect(() => {
    if (!highlightRunId || !connection) return;
    if (runs.some((run) => run.id === highlightRunId)) return;
    if (!hasNextPage || !nextCursor) return;
    if (autoFetchingRef.current) return;
    if (attemptedCursorsRef.current.has(nextCursor)) return;
    attemptedCursorsRef.current.add(nextCursor);
    autoFetchingRef.current = true;
    void Promise.resolve(
      fetchMore({ variables: { triggerId, first: RUN_PAGE_SIZE, after: nextCursor } }),
    )
      .catch(() => undefined)
      .finally(() => {
        autoFetchingRef.current = false;
        setAutoFetchTick((tick) => tick + 1);
      });
  }, [highlightRunId, connection, runs, hasNextPage, nextCursor, fetchMore, triggerId, autoFetchTick]);

  // 命中目标 run 后滚动定位到高亮行（每个 runId 仅滚动一次）
  useEffect(() => {
    if (!highlightRunId || !connection) return;
    if (!runs.some((run) => run.id === highlightRunId)) return;
    if (lastScrolledRunRef.current === highlightRunId) return;
    lastScrolledRunRef.current = highlightRunId;
    const element = document.getElementById(`automation-run-${highlightRunId}`);
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }, [highlightRunId, connection, runs]);

  const handleLoadMore = async () => {
    if (loadingMore || !hasNextPage || !nextCursor) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      await fetchMore({
        variables: { triggerId, first: RUN_PAGE_SIZE, after: nextCursor },
      });
    } catch (loadError) {
      setLoadMoreError(automationErrorMessage(loadError, '加载更多失败，请重试'));
    } finally {
      setLoadingMore(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="min-w-0 space-y-2" data-testid="automation-runs-skeleton">
        <Skeleton variant="list-row" />
        <Skeleton variant="list-row" />
        <Skeleton variant="list-row" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div
        className="flex min-w-0 flex-col items-center gap-2 rounded-lg border border-border bg-card px-4 py-6 text-center"
        data-testid="automation-runs-error"
      >
        <p className="text-sm font-medium text-destructive-text">执行历史加载失败</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          {automationErrorMessage(error, '请检查网络或服务状态后重试')}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void refetch()}
          data-testid="automation-runs-retry"
        >
          <RefreshCw className="size-3.5" />
          重试
        </Button>
      </div>
    );
  }

  if (runs.length === 0) {
    return (
      <div
        className="flex min-w-0 flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center"
        data-testid="automation-runs-empty"
      >
        <History className="size-8 text-muted-foreground/50" aria-hidden="true" />
        <p className="text-sm font-medium text-foreground">暂无执行历史</p>
        <p className="max-w-xs text-xs text-muted-foreground">
          定时到点、Webhook 入站或手动测试触发后，执行记录会显示在这里。
        </p>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-2" data-testid="automation-run-history">
      <ul className="min-w-0 space-y-2" role="list">
        {runs.map((run) => {
          const visual = automationRunStatusVisual(run.status);
          const highlighted = Boolean(highlightRunId && run.id === highlightRunId);
          const link = automationResourceLink(run.createdResourceType, run.createdResourceId);
          return (
            <li
              key={run.id}
              id={`automation-run-${run.id}`}
              data-testid={`automation-run-${run.id}`}
              data-highlighted={highlighted ? 'true' : undefined}
              className={`min-w-0 rounded-lg border p-3 transition-colors ${
                highlighted
                  ? 'border-primary/60 bg-accent/40 ring-2 ring-primary/30'
                  : 'border-border bg-card'
              }`}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span
                  data-testid="automation-run-status"
                  data-status={run.status}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${visual.badge}`}
                >
                  <span aria-hidden="true" className={`size-1.5 rounded-full ${visual.dot}`} />
                  {visual.label}
                </span>
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  {runSourceLabel(run.source)}
                </span>
                <span data-testid="automation-run-created-at" className="min-w-0 text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(run.createdAt)}
                </span>
                {run.durationMs !== null && (
                  <span data-testid="automation-run-duration" className="text-xs text-muted-foreground tabular-nums">
                    耗时 {run.durationMs} ms
                  </span>
                )}
                {highlighted && (
                  <span className="rounded-full bg-primary/12 px-2 py-0.5 text-xs font-medium text-primary">
                    当前定位
                  </span>
                )}
              </div>

              <p
                data-testid="automation-run-source-summary"
                className="mt-1.5 min-w-0 text-sm wrap-anywhere text-foreground"
              >
                {run.sourceSummary}
              </p>

              {run.dedupeKey && (
                <p className="mt-1 min-w-0 text-xs text-muted-foreground">
                  <span className="text-muted-foreground">去重键：</span>
                  <span className="font-mono break-all">{run.dedupeKey}</span>
                </p>
              )}

              {run.error && (
                <p className="mt-1 min-w-0 wrap-anywhere text-xs text-destructive-text" role="alert">
                  {run.errorCode ? `${run.errorCode} · ` : ''}
                  {run.error}
                </p>
              )}

              {link && (
                <div className="mt-2 min-w-0">
                  <Link
                    to={link}
                    data-testid={`automation-run-resource-link-${run.id}`}
                    className="inline-flex items-center rounded-md border border-border px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    直达产出资源
                  </Link>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {hasNextPage && nextCursor && (
        <div className="flex min-w-0 flex-col items-center gap-2 pt-1">
          {loadMoreError && (
            <p className="text-xs text-destructive-text" role="alert">
              {loadMoreError}
            </p>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleLoadMore()}
            disabled={loadingMore}
            data-testid="automation-runs-load-more"
            aria-label={loadMoreError ? '重试加载更多执行历史' : '加载更多执行历史'}
          >
            {loadingMore ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {loadingMore ? '加载中…' : loadMoreError ? '重试加载更多' : '加载更多'}
          </Button>
        </div>
      )}
    </div>
  );
}
