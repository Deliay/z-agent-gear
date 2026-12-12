import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { GitBranch, Loader2, Plus, RefreshCw } from 'lucide-react';
import { useIsMobile } from '../hooks/useIsMobile';
import { useAuth } from '../stores/auth';
import { useHomeOverview } from '../stores/homeOverview';
import Sidebar from '../components/Sidebar';
import { EmptyState } from '../components/ui/empty-state';
import { Button } from '../components/ui/button';
import { SegmentedControl } from '../components/ui/segmented-control';
import { Skeleton } from '../components/ui/skeleton';
import InstantiateWorkflowDialog from '../components/workflow/InstantiateWorkflowDialog';
import {
  nodeStatusLabel,
  nodeStatusVisual,
  resolveLastNodeSemanticType,
} from '../components/workflow/WorkflowNodeTreeConstants';
import {
  GET_WORKFLOW_INSTANCES,
  type GetWorkflowInstancesQuery,
  type WorkflowInstanceSummaryData,
  type WorkflowInstanceUnavailableReason,
} from '../graphql/workflow';
import { formatDateTime, formatRelativeTime } from '../lib/format';
import {
  WORKFLOW_INSTANCE_FILTERS,
  instanceFilterBucket,
  type WorkflowInstanceFilterKey,
} from '../lib/workflow-instance-filter';

const NO_ONLINE_CONTROLLER_HINT = '暂无在线控制器，请先在主机页确认环境在线';
/** 实例列表单页大小（与契约缺省一致，服务端上限 100） */
const INSTANCE_PAGE_SIZE = 20;

function unavailableReasonLabel(reason: WorkflowInstanceUnavailableReason | undefined): string {
  return reason === 'CONTROLLER_DELETED' ? '控制器已删除' : '控制器离线';
}

/** 按 id 去重并按服务端返回顺序追加（不客户端重排，保持与游标顺序一致） */
function appendUniqueInstances(
  current: WorkflowInstanceSummaryData[],
  incoming: WorkflowInstanceSummaryData[],
): WorkflowInstanceSummaryData[] {
  if (incoming.length === 0) return current;
  const seen = new Set(current.map((instance) => instance.id));
  const merged = [...current];
  for (const instance of incoming) {
    if (seen.has(instance.id)) continue;
    seen.add(instance.id);
    merged.push(instance);
  }
  return merged;
}

function IndexStatusBadge({ instance }: { instance: WorkflowInstanceSummaryData }) {
  const status = instance.currentNodeNames.length > 0
    ? 'RUNNING'
    : (instance.lastNodeStatus ?? 'INITIALIZING');
  const type = instance.currentNodeNames.length > 0
    ? null
    : resolveLastNodeSemanticType(instance);
  return (
    <span
      data-testid="workflow-index-status"
      data-status={status}
      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${nodeStatusVisual(status, type).badge}`}
    >
      {nodeStatusLabel(status, type)}
    </span>
  );
}

export default function WorkflowsIndexPage() {
  const isMobile = useIsMobile();
  const { user } = useAuth();
  const {
    data: homeData,
    loading: homeLoading,
    error: homeError,
    refetch: refetchHome,
  } = useHomeOverview();
  const {
    data: listData,
    loading: listLoading,
    error: listError,
    fetchMore,
    refetch: refetchList,
  } = useQuery<GetWorkflowInstancesQuery>(GET_WORKFLOW_INSTANCES, {
    variables: { first: INSTANCE_PAGE_SIZE },
    skip: isMobile,
    fetchPolicy: 'cache-and-network',
  });
  const navigate = useNavigate();
  const [showInstantiateDialog, setShowInstantiateDialog] = useState<string | null>(null);
  const [filter, setFilter] = useState<WorkflowInstanceFilterKey>('all');

  const connection = listData?.workflowInstances;
  const [instances, setInstances] = useState<WorkflowInstanceSummaryData[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  /** 已消费的首页连接：仅在首页/刷新结果变化时重建，fetchMore 不改写首页 */
  const firstPageRef = useRef<GetWorkflowInstancesQuery['workflowInstances'] | null>(null);

  useEffect(() => {
    if (!connection || connection === firstPageRef.current) return;
    firstPageRef.current = connection;
    setInstances(connection.items);
    setNextCursor(connection.nextCursor);
    setHasNextPage(connection.hasNextPage);
    setLoadMoreError(null);
  }, [connection]);

  const handleLoadMore = async () => {
    if (loadingMore || !hasNextPage || !nextCursor) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const result = await fetchMore({
        variables: { first: INSTANCE_PAGE_SIZE, after: nextCursor },
      });
      const next = (result.data as GetWorkflowInstancesQuery | undefined)?.workflowInstances;
      if (!next) throw new Error('empty page');
      setInstances((prev) => appendUniqueInstances(prev, next.items));
      setNextCursor(next.nextCursor);
      setHasNextPage(next.hasNextPage);
    } catch {
      // 加载更多失败保留已加载内容，仅提示可重试
      setLoadMoreError('加载更多失败，请重试');
    } finally {
      setLoadingMore(false);
    }
  };

  if (isMobile) {
    return <Sidebar name={user?.name ?? ''} mobile activeDomain="workflows" />;
  }

  const controllers = homeData?.controllers ?? [];
  // 门禁：仅在线控制器可实例化，禁止离线兜底（领域不变量：离线实例化会立即不可用）
  const onlineControllers = controllers.filter((c) => c.status === 'online');
  const defaultController = onlineControllers[0] ?? null;
  const canInstantiate = defaultController != null;

  const filteredInstances = filter === 'all'
    ? instances
    : instances.filter((instance) => instanceFilterBucket(instance) === filter);

  const firstPageLoading =
    instances.length === 0 && ((listLoading && !listData) || (homeLoading && !homeData));
  const firstPageError =
    instances.length === 0 && (Boolean(listError) || Boolean(homeError) || (!listLoading && !listData && !homeData));

  const instantiateButton = (size: 'sm' = 'sm') => (
    <Button
      size={size}
      onClick={() => defaultController && setShowInstantiateDialog(defaultController.id)}
      disabled={!canInstantiate}
      title={canInstantiate ? undefined : NO_ONLINE_CONTROLLER_HINT}
      aria-label={canInstantiate ? '实例化工作流' : `实例化工作流（${NO_ONLINE_CONTROLLER_HINT}）`}
    >
      <Plus className="size-4" strokeWidth={1.75} />
      <span>实例化工作流</span>
    </Button>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-8" data-testid="workflows-index-page">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">工作流实例</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            编排、追踪与审批多节点 Agent 工作流
          </p>
        </div>
        <div className="flex min-w-0 flex-col items-end gap-1">
          {instantiateButton()}
          {!canInstantiate && (
            <p className="text-xs text-muted-foreground" data-testid="workflows-no-online-controller">
              {NO_ONLINE_CONTROLLER_HINT}
            </p>
          )}
        </div>
      </div>

      {firstPageLoading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="workflows-index-skeleton">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : firstPageError ? (
        <div
          className="flex flex-col items-center justify-center gap-3 py-12 text-center"
          data-testid="workflows-index-error"
        >
          <p className="text-sm font-medium text-destructive-text">工作流实例加载失败</p>
          <p className="max-w-xs text-xs text-muted-foreground">
            请检查网络或服务状态后重试；本次失败不会被视为暂无实例。
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void refetchList();
              void refetchHome();
            }}
          >
            <RefreshCw className="size-3.5" />
            重试
          </Button>
        </div>
      ) : instances.length === 0 ? (
        <EmptyState
          icon={GitBranch}
          title="暂无活跃工作流实例"
          description="从已配置的工作流或模板创建一个新实例开始编排"
          action={instantiateButton()}
        />
      ) : (
        <div className="space-y-3">
          <SegmentedControl<WorkflowInstanceFilterKey>
            aria-label="状态筛选"
            size="sm"
            value={filter}
            onValueChange={setFilter}
            options={WORKFLOW_INSTANCE_FILTERS.map((option) => ({
              value: option.key,
              label: option.label,
              ariaLabel: option.description,
            }))}
          />

          {filteredInstances.length === 0 ? (
            <EmptyState
              icon={GitBranch}
              title="当前筛选下暂无实例"
              description="调整或清除筛选条件后查看其他实例"
              action={
                <Button size="sm" variant="outline" onClick={() => setFilter('all')}>
                  清除筛选
                </Button>
              }
            />
          ) : (
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
              {filteredInstances.map((wf) => {
                const relativeUpdatedAt = formatRelativeTime(wf.updatedAt);
                const unavailable = Boolean(wf.unavailableReason);
                return (
                  <button
                    key={wf.id}
                    type="button"
                    onClick={() => navigate(`/workflows/${wf.id}`)}
                    className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-sm font-medium text-foreground">
                        {wf.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {unavailable && (
                          <span
                            data-testid="workflow-index-unavailable"
                            data-reason={wf.unavailableReason ?? undefined}
                            className="rounded-full bg-destructive/15 px-2 py-0.5 text-xs font-medium text-destructive-text"
                          >
                            {unavailableReasonLabel(wf.unavailableReason)}
                          </span>
                        )}
                        <IndexStatusBadge instance={wf} />
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="min-w-0 truncate">
                        {wf.controller?.name || '未知控制器'} ·{' '}
                        {wf.currentNodeNames[0] ?? wf.lastNodeName ?? '未开始'}
                      </span>
                      {relativeUpdatedAt && (
                        <span
                          className="shrink-0 tabular-nums"
                          title={formatDateTime(wf.updatedAt)}
                        >
                          {relativeUpdatedAt}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {hasNextPage && nextCursor && (
            <div className="flex flex-col items-center gap-2 pt-1">
              {loadMoreError && (
                <p
                  data-testid="workflows-load-more-error"
                  className="text-xs text-destructive-text"
                  role="alert"
                >
                  {loadMoreError}
                </p>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleLoadMore()}
                disabled={loadingMore}
                aria-label={loadMoreError ? '重试加载更多' : '加载更多'}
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
      )}

      {showInstantiateDialog && (
        <InstantiateWorkflowDialog
          open={true}
          onOpenChange={() => setShowInstantiateDialog(null)}
          controllerId={showInstantiateDialog}
        />
      )}
    </div>
  );
}
