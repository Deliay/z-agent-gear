import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { Archive, ChevronDown, ChevronRight, Loader2, RefreshCw } from 'lucide-react';
import {
  GET_WORKFLOW_INSTANCES,
  type GetWorkflowInstancesQuery,
  type WorkflowInstanceSummaryData,
} from '@/graphql/workflow';
import WorkflowInstanceCard from '../workflow/WorkflowInstanceCard';
import { sortByUpdatedAtDesc } from '@/lib/sidebar-prefs';

/** 已归档分组单页大小（与契约缺省一致） */
const ARCHIVED_PAGE_SIZE = 20;

export interface WorkflowsPanelProps {
  workflowInstances: WorkflowInstanceSummaryData[];
  filterQuery: string;
  onClearFilter: () => void;
}

/** 按 id 去重并按服务端返回顺序追加 */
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

/** 已归档工作流：常驻折叠、无计数、首次点击展开按页懒加载 */
function ArchivedWorkflowGroup() {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const { data, loading, error, fetchMore, refetch } = useQuery<GetWorkflowInstancesQuery>(
    GET_WORKFLOW_INSTANCES,
    {
      variables: { archived: true, first: ARCHIVED_PAGE_SIZE },
      skip: !archivedOpen,
      fetchPolicy: 'cache-and-network',
    },
  );
  const firstPage = data?.workflowInstances;
  const [instances, setInstances] = useState<WorkflowInstanceSummaryData[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasNextPage, setHasNextPage] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  /** 首页连接变化（首次展开 / 收起后再展开刷新）时重建，已加载的追加页不重复堆叠 */
  const firstPageRef = useRef<GetWorkflowInstancesQuery['workflowInstances'] | null>(null);

  useEffect(() => {
    if (!firstPage || firstPage === firstPageRef.current) return;
    firstPageRef.current = firstPage;
    setInstances(firstPage.items);
    setNextCursor(firstPage.nextCursor);
    setHasNextPage(firstPage.hasNextPage);
    setLoadMoreError(null);
  }, [firstPage]);

  const handleLoadMore = async () => {
    if (loadingMore || !hasNextPage || !nextCursor) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    try {
      const result = await fetchMore({
        variables: { archived: true, first: ARCHIVED_PAGE_SIZE, after: nextCursor },
      });
      const next = (result.data as GetWorkflowInstancesQuery | undefined)?.workflowInstances;
      if (!next) throw new Error('empty page');
      setInstances((prev) => appendUniqueInstances(prev, next.items));
      setNextCursor(next.nextCursor);
      setHasNextPage(next.hasNextPage);
    } catch {
      // 加载更多失败保留已加载内容，仅提示可重试
      setLoadMoreError('加载更多失败');
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="shrink-0 border-t border-sidebar-border px-2 py-1.5">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setArchivedOpen((prev) => !prev)}
        aria-expanded={archivedOpen}
      >
        {archivedOpen ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
        <Archive className="size-3.5 shrink-0" />
        <span>已归档</span>
      </button>
      {archivedOpen && (
        <div className="mt-1 max-h-48 overflow-y-auto pl-2">
          {loading && instances.length === 0 ? (
            <p className="px-2.5 py-1.5 text-xs text-muted-foreground">加载中…</p>
          ) : error && instances.length === 0 ? (
            <div className="px-2.5 py-1.5 text-xs text-muted-foreground">
              加载失败
              <button
                type="button"
                className="ml-2 underline hover:text-foreground"
                onClick={() => void refetch()}
              >
                重试
              </button>
            </div>
          ) : instances.length === 0 ? (
            <p className="px-2.5 py-1.5 text-xs text-muted-foreground">暂无归档</p>
          ) : (
            <div className="space-y-1" data-testid="sidebar-archived-workflow-list">
              <ul className="space-y-0.5">
                {instances.map((instance) => (
                  <WorkflowInstanceCard key={instance.id} instance={instance} />
                ))}
              </ul>
              {loadMoreError && (
                <p
                  data-testid="sidebar-archived-load-more-error"
                  className="px-2.5 text-xs text-destructive-text"
                  role="alert"
                >
                  {loadMoreError}
                </p>
              )}
              {hasNextPage && nextCursor && (
                <button
                  type="button"
                  data-testid="sidebar-archived-load-more"
                  className="flex w-full items-center justify-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground"
                  onClick={() => void handleLoadMore()}
                  disabled={loadingMore}
                >
                  {loadingMore && <Loader2 className="size-3 animate-spin" />}
                  {!loadingMore && loadMoreError && <RefreshCw className="size-3" />}
                  {loadingMore ? '加载中…' : loadMoreError ? '重试加载更多' : '加载更多'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 工作流领域专视图：本地筛选后的活跃工作流实例列表 + 底部按需归档 */
export default function WorkflowsPanel({
  workflowInstances,
  filterQuery,
  onClearFilter,
}: WorkflowsPanelProps) {
  const sortedWorkflows = useMemo(
    () => sortByUpdatedAtDesc(workflowInstances),
    [workflowInstances],
  );

  const normalizedQuery = filterQuery.trim().toLowerCase();
  const filteredWorkflows = useMemo(() => {
    if (!normalizedQuery) return sortedWorkflows;
    return sortedWorkflows.filter((instance) => {
      const name = instance.name.toLowerCase();
      const wsName = (instance.workspace?.name ?? '').toLowerCase();
      return name.includes(normalizedQuery) || wsName.includes(normalizedQuery);
    });
  }, [sortedWorkflows, normalizedQuery]);

  return (
    <div
      data-testid="context-panel-domain-workflows"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {filteredWorkflows.length === 0 && normalizedQuery ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            <p>未找到匹配的工作流</p>
            <button
              type="button"
              onClick={onClearFilter}
              className="mt-2 text-primary hover:underline"
            >
              清空筛选
            </button>
          </div>
        ) : filteredWorkflows.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">暂无活跃工作流实例</p>
        ) : (
          <ul className="space-y-0.5" data-testid="sidebar-workflow-list">
            {filteredWorkflows.map((instance) => (
              <WorkflowInstanceCard key={instance.id} instance={instance} />
            ))}
          </ul>
        )}
      </div>

      <ArchivedWorkflowGroup />
    </div>
  );
}
