import { useMemo, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { Archive, ChevronDown, ChevronRight, Plus, Users } from 'lucide-react';
import {
  GET_WORKGROUP_SUMMARIES,
  type GetWorkgroupSummariesQuery,
  type GetWorkgroupSummariesVariables,
  type WorkgroupSummaryData,
} from '@/graphql/workgroup';
import CreateWorkgroupDialog from '@/components/workgroup/CreateWorkgroupDialog';
import { workgroupStatusVisual } from '@/lib/status-matrix';
import { shouldShowUnreleasedBadge } from '@/lib/resource-scope';
import { cn } from '@/lib/utils';

/**
 * 列表排序：createdAt 倒序 + id tie-break（防轮询跳动）。
 * 服务端已按同口径排序，前端保留本地稳定排序作为防御。
 */
function sortWorkgroups(items: WorkgroupSummaryData[]): WorkgroupSummaryData[] {
  return [...items].sort((a, b) => {
    const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    if (diff !== 0 && Number.isFinite(diff)) return diff;
    return a.id.localeCompare(b.id);
  });
}

interface WorkgroupEntryProps {
  workgroup: WorkgroupSummaryData;
  /** 已归档条目：置灰且不展示未读徽标 */
  dimmed?: boolean;
}

/** 工作组侧边栏条目（两行卡片：名称 + 状态徽标 / Agent 成员数） */
function WorkgroupEntry({ workgroup, dimmed = false }: WorkgroupEntryProps) {
  const statusVisual = workgroupStatusVisual(workgroup.status);

  return (
    <li>
      <NavLink
        to={`/workgroups/${workgroup.id}`}
        data-testid={`workgroup-link-${workgroup.id}`}
        className={({ isActive }) =>
          cn(
            'flex min-w-0 flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            isActive
              ? 'bg-sidebar-accent text-sidebar-foreground'
              : 'text-sidebar-foreground hover:bg-sidebar-accent/70',
            dimmed && 'opacity-60 text-muted-foreground',
          )
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Users className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate font-medium">{workgroup.name}</span>
          {!dimmed && workgroup.unreadForHuman > 0 && (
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
        <span className="flex min-w-0 items-center gap-1.5 pl-5 text-xs text-muted-foreground">
          <span className="shrink-0 tabular-nums">{workgroup.memberCount} 名成员</span>
          {shouldShowUnreleasedBadge(workgroup.resourceUnreleased) && (
            <span
              data-testid={`workgroup-resource-unreleased-${workgroup.id}`}
              className="shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-xs font-medium text-warning-text"
            >
              资源未释放
            </span>
          )}
        </span>
      </NavLink>
    </li>
  );
}

/**
 * 已归档列表查询（首次展开后才挂载）：
 * - 挂载前**不创建任何 Apollo observable**，保证「未展开归档段」不会被
 *   `refetchQueries({ include: [GET_WORKGROUP_SUMMARIES] })` 误触发请求；
 * - 首次加载后保持挂载（折叠只控制渲染），因此「展开 → 收起 → 再展开」
 *   不会重复请求，归档 mutation 的 `refetchQueries` 也能刷新已展开过的归档段。
 */
function ArchivedWorkgroupList({ open }: { open: boolean }) {
  const { data, loading, error, refetch } = useQuery<
    GetWorkgroupSummariesQuery,
    GetWorkgroupSummariesVariables
  >(GET_WORKGROUP_SUMMARIES, {
    variables: { archived: true },
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  });

  const workgroups = useMemo(
    () => sortWorkgroups(data?.workgroupSummaries ?? []),
    [data],
  );

  if (!open) return null;

  return (
    <div className="mt-1 max-h-60 overflow-y-auto pl-2">
      {loading && !data ? (
        <p className="px-2.5 py-1.5 text-xs text-muted-foreground">加载中…</p>
      ) : error && !data ? (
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
        <p className="px-2.5 py-1.5 text-xs text-muted-foreground">暂无归档</p>
      ) : (
        <ul className="space-y-0.5" data-testid="sidebar-archived-workgroup-list">
          {workgroups.map((workgroup) => (
            <WorkgroupEntry key={workgroup.id} workgroup={workgroup} dimmed />
          ))}
        </ul>
      )}
      {/* 已有数据时刷新失败：保留列表，就地提示重试（不清空） */}
      {error && data && (
        <div
          data-testid="workgroup-archived-refresh-error"
          className="px-2.5 py-1.5 text-xs text-muted-foreground"
        >
          刷新失败
          <button
            type="button"
            className="ml-2 underline hover:text-foreground"
            onClick={() => void refetch()}
          >
            重试
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 已归档工作组：常驻折叠行（默认收起、无计数、无未读徽标），
 * 首次展开才挂载查询，三态就地呈现（对齐工作流归档体验）。
 */
function ArchivedWorkgroupGroup() {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [archivedLoaded, setArchivedLoaded] = useState(false);

  const handleToggle = () => {
    const next = !archivedOpen;
    setArchivedOpen(next);
    if (next) setArchivedLoaded(true);
  };

  return (
    <div className="shrink-0 border-t border-sidebar-border px-2 py-1.5">
      <button
        type="button"
        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={handleToggle}
        aria-expanded={archivedOpen}
      >
        {archivedOpen ? (
          <ChevronDown className="size-3.5 shrink-0" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" />
        )}
        <Archive className="size-3.5 shrink-0" />
        <span>已归档</span>
      </button>
      {archivedLoaded && <ArchivedWorkgroupList open={archivedOpen} />}
    </div>
  );
}

/**
 * 工作组领域专视图（侧边栏第五领域）：
 * 两段式「活跃列表 + 底部已归档折叠区」；独立 `workgroupSummaries` 汇总查询
 * （#763；不并入 HOME_OVERVIEW，知识库树先例 D11）。响应只含列表所需信息，
 * 请求体不随成员与消息数量放大；活跃列表保持 15s 轮询与就地错误重试；
 * 条目点击进入 `/workgroups/:id`。
 */
export default function WorkgroupsPanel() {
  const [createOpen, setCreateOpen] = useState(false);
  const { data, loading, error, refetch } = useQuery<
    GetWorkgroupSummariesQuery,
    GetWorkgroupSummariesVariables
  >(GET_WORKGROUP_SUMMARIES, {
    variables: { archived: false },
    fetchPolicy: 'cache-and-network',
    pollInterval: 15000,
    notifyOnNetworkStatusChange: false,
  });

  const workgroups = useMemo(
    () => sortWorkgroups(data?.workgroupSummaries ?? []),
    [data],
  );

  return (
    <div
      data-testid="context-panel-domain-workgroups"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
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
        ) : error && !data ? (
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
            {workgroups.map((workgroup) => (
              <WorkgroupEntry key={workgroup.id} workgroup={workgroup} />
            ))}
          </ul>
        )}
        {/* 已有数据时刷新失败：保留列表，就地提示重试（不清空） */}
        {error && data && (
          <div
            data-testid="workgroup-active-refresh-error"
            className="px-2.5 py-1 text-xs text-muted-foreground"
          >
            刷新失败
            <button
              type="button"
              className="ml-2 underline hover:text-foreground"
              onClick={() => void refetch()}
            >
              重试
            </button>
          </div>
        )}
      </div>

      <ArchivedWorkgroupGroup />

      {createOpen && <CreateWorkgroupDialog onClose={() => setCreateOpen(false)} />}
    </div>
  );
}
