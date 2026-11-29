import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { Users } from 'lucide-react';
import { GET_WORKGROUPS, type GetWorkgroupsQuery, type WorkgroupData } from '@/graphql/workgroup';
import { workgroupStatusVisual } from '@/lib/status-matrix';
import { cn } from '@/lib/utils';

/** 列表排序：createdAt 倒序 + id tie-break（防轮询跳动） */
function sortWorkgroups(items: WorkgroupData[]): WorkgroupData[] {
  return [...items].sort((a, b) => {
    const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    if (diff !== 0 && Number.isFinite(diff)) return diff;
    return a.id.localeCompare(b.id);
  });
}

/**
 * 工作组领域专视图（侧边栏第五领域）：
 * 独立 `workgroups` 查询（不并入 HOME_OVERVIEW，知识库树先例 D11），
 * 自有轮询与就地错误重试；条目点击进入 `/workgroups/:id`。
 */
export default function WorkgroupsPanel() {
  const { data, loading, error, refetch } = useQuery<GetWorkgroupsQuery>(GET_WORKGROUPS, {
    fetchPolicy: 'cache-and-network',
    pollInterval: 15000,
    notifyOnNetworkStatusChange: false,
  });

  const workgroups = useMemo(() => sortWorkgroups(data?.workgroups ?? []), [data]);

  return (
    <div
      data-testid="context-panel-domain-workgroups"
      className="min-h-0 flex-1 overflow-y-auto p-2"
    >
      {loading && !data ? (
        <p className="px-2.5 py-1.5 text-xs text-muted-foreground">加载中…</p>
      ) : error ? (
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
      ) : workgroups.length === 0 ? (
        <p data-testid="workgroups-empty" className="px-2.5 py-1.5 text-xs text-muted-foreground">
          暂无工作组
        </p>
      ) : (
        <ul className="space-y-0.5">
          {workgroups.map((workgroup) => {
            const statusVisual = workgroupStatusVisual(workgroup.status);
            return (
              <li key={workgroup.id}>
                <NavLink
                  to={`/workgroups/${workgroup.id}`}
                  data-testid={`workgroup-link-${workgroup.id}`}
                  className={({ isActive }) =>
                    cn(
                      'flex min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      isActive
                        ? 'bg-sidebar-accent text-sidebar-foreground'
                        : 'text-sidebar-foreground hover:bg-sidebar-accent/70',
                    )
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Users className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate font-medium">{workgroup.name}</span>
                    <span
                      className={cn(
                        'ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium',
                        statusVisual.badge,
                      )}
                    >
                      {statusVisual.label}
                    </span>
                  </span>
                  <span className="pl-5 text-xs tabular-nums text-muted-foreground">
                    {workgroup.members.length} 名成员
                  </span>
                </NavLink>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
