import { useMemo, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { Plus, Users } from 'lucide-react';
import { GET_WORKGROUPS, type GetWorkgroupsQuery, type WorkgroupData } from '@/graphql/workgroup';
import CreateWorkgroupDialog from '@/components/workgroup/CreateWorkgroupDialog';
import { workgroupStatusVisual } from '@/lib/status-matrix';
import { cn } from '@/lib/utils';

/** 成员数展示排除 @人类（D10：仅统计 Agent 成员） */
function agentMemberCount(workgroup: WorkgroupData): number {
  return workgroup.members.filter((member) => member.kind !== 'HUMAN').length;
}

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
  const [createOpen, setCreateOpen] = useState(false);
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
      <div className="mb-1 flex items-center justify-between px-1">
        <span className="text-xs font-medium text-muted-foreground">工作组</span>
        <button
          type="button"
          aria-label="新建工作组"
          title="新建工作组"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1 rounded-md border border-input bg-background px-2 py-0.5 text-xs text-card-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="size-3" />
          新建
        </button>
      </div>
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
        <div className="px-2.5 py-1.5 text-xs text-muted-foreground">
          <p data-testid="workgroups-empty">暂无工作组</p>
          <button
            type="button"
            aria-label="新建工作组"
            onClick={() => setCreateOpen(true)}
            className="mt-1 underline hover:text-foreground"
          >
            新建工作组
          </button>
        </div>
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
                    {workgroup.unreadForHuman > 0 && (
                      <span
                        data-testid={`workgroup-unread-${workgroup.id}`}
                        aria-label={`${workgroup.unreadForHuman} 条未读消息`}
                        className="shrink-0 rounded-full bg-primary px-1.5 py-0.5 text-xs font-medium tabular-nums text-primary-foreground"
                      >
                        {workgroup.unreadForHuman}
                      </span>
                    )}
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
                    {agentMemberCount(workgroup)} 名成员
                  </span>
                </NavLink>
              </li>
            );
          })}
        </ul>
      )}
      {createOpen && <CreateWorkgroupDialog onClose={() => setCreateOpen(false)} />}
    </div>
  );
}
