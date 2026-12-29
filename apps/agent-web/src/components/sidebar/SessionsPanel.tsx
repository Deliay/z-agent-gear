import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import { Bot as BotIcon, ShieldAlert } from 'lucide-react';
import type {
  HomeOverviewControllerData,
  SessionData,
  TodoItemData,
} from '@/graphql/types';
import { sessionListVisual } from '@/lib/status-matrix';
import { getStatusDotColor } from '../session/status-colors';
import { sortByUpdatedAtDesc } from '@/lib/sidebar-prefs';
import { formatRelativeTime } from '@/lib/format';
import { countPendingApprovals, pendingApprovalSessionIds } from './session-approvals';

export interface SessionsPanelProps {
  sessions: SessionData[];
  controllers: HomeOverviewControllerData[];
  filterQuery: string;
  onClearFilter: () => void;
  resolveWorkingDirectoryName: (session: SessionData) => string;
  /** 首页聚合待办（D-01/D-05 待介入徽标 + D-12 移动端待审批横幅同源数据） */
  todos?: TodoItemData[];
  /** 移动端布局（仅移动端展示置顶审批横幅） */
  mobile?: boolean;
  /** `/sessions?workingDirectoryId=` 生效时的目录名筛选标签 */
  workingDirectoryFilterLabel?: string | null;
  onClearWorkingDirectoryFilter?: () => void;
}

/** 将 ISO 时间戳格式化为侧边栏紧凑相对时间（单一来源：lib/format） */
function relativeTimeOf(isoDate?: string | null): string {
  return formatRelativeTime(isoDate) ?? '';
}

/** 会话条目（活跃列表与已归档分组共用同一两行卡片结构） */
export function SessionListEntry({
  session,
  controllerLabel,
  title,
  resolveWorkingDirectoryName,
  pendingApproval = false,
  mobile = false,
}: {
  session: SessionData;
  controllerLabel?: string;
  title: string | undefined;
  resolveWorkingDirectoryName: (session: SessionData) => string;
  /** 存在待处理权限/问询（D-01/D-05，与桌面会话卡同源判定） */
  pendingApproval?: boolean;
  /** 移动端卡：状态文字徽标 + 时间下沉行 2；桌面保持 Stitch 02 布局 */
  mobile?: boolean;
}) {
  const wsName = resolveWorkingDirectoryName(session);
  const isHostedBot =
    Boolean(session.botId) &&
    (session.runtimeKind === 'HOSTED_TOOL_LOOP' || !session.controllerId);
  const displayTitle = session.title || '未命名会话';
  const relativeTime = relativeTimeOf(session.updatedAt || session.createdAt);
  const statusVisual = sessionListVisual(session.status, session.cliAttentionActive);

  return (
    <li>
      <NavLink
        to={`/sessions/${session.id}`}
        title={title}
        className={({ isActive }) =>
          `flex items-start gap-2 rounded-md border-l-[3px] px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            isActive
              ? 'border-l-primary bg-primary/10 font-medium text-foreground'
              : 'border-l-transparent text-sidebar-foreground hover:bg-sidebar-accent/60'
          }`
        }
      >
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${session.cliAttentionActive ? 'bg-warning' : getStatusDotColor(session.status)}`} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {session.botId && (
              <span
                data-testid="session-bot-badge"
                title="Bot 会话"
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-info/25 bg-info/12 px-1.5 py-0.5 text-xs font-medium text-info-text"
              >
                <BotIcon className="size-3" aria-hidden="true" />
                Bot
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-sm leading-snug">{displayTitle}</span>
            {pendingApproval && (
              <span
                data-testid="session-pending-badge"
                className="shrink-0 rounded-full border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning-text"
              >
                待介入
              </span>
            )}
            {session.cliAttentionActive && !mobile && (
              <span
                data-testid="session-attention-badge"
                className="shrink-0 rounded-full border border-warning/40 bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning-text"
              >
                需要关注
              </span>
            )}
            {mobile && statusVisual.label && (
              <span
                data-testid="session-card-status-badge"
                data-status={session.cliAttentionActive ? 'needs_attention' : session.status}
                className={`shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium ${statusVisual.badge}`}
              >
                {statusVisual.label}
              </span>
            )}
            {!mobile && relativeTime && (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {relativeTime}
              </span>
            )}
          </div>
          {session.cliAttentionActive && session.cliAttentionMessage && (
            <div
              data-testid="session-attention-summary"
              title={session.cliAttentionMessage}
              className="mt-0.5 truncate text-xs text-warning-text"
            >
              {session.cliAttentionMessage}
            </div>
          )}
          <div className="mt-0.5 flex min-w-0 items-center justify-between gap-2">
            {isHostedBot ? (
              <span
                data-testid="session-hosted-bot-label"
                className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
              >
                服务端托管
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
                {controllerLabel && (
                  <>
                    <span>{controllerLabel}</span>
                    <span> · </span>
                  </>
                )}
                {wsName ? (
                  <span>{wsName}</span>
                ) : (
                  <span className="font-sans text-muted-foreground/60">未知工作目录</span>
                )}
              </span>
            )}
            {mobile && relativeTime && (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {relativeTime}
              </span>
            )}
          </div>
        </div>
      </NavLink>
    </li>
  );
}

/** 移动端会话列表置顶待审批横幅（D-12，复用首页待办数据源） */
export function MobilePendingApprovalsBanner({ count }: { count: number }) {
  return (
    <div
      data-testid="mobile-pending-approvals-banner"
      role="status"
      className="mb-2 flex items-start gap-2 rounded-lg border border-warning/30 border-l-4 border-l-warning bg-warning/10 px-3 py-2.5 text-warning-text"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
          <span className="tabular-nums">{count} 项待处理审批</span>
          <span className="rounded-full bg-warning/20 px-1.5 py-0.5 text-xs">需人工裁决</span>
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          存在等待你处理的权限确认或人工审批，打开会话即可处理。
        </p>
      </div>
    </div>
  );
}

/** 会话领域专视图：本地筛选后的活跃会话列表（Review 待办已收敛至底栏收纳行） */
export default function SessionsPanel({
  sessions,
  controllers,
  filterQuery,
  onClearFilter,
  resolveWorkingDirectoryName,
  todos = [],
  mobile = false,
  workingDirectoryFilterLabel = null,
  onClearWorkingDirectoryFilter,
}: SessionsPanelProps) {
  const sortedSessions = useMemo(
    () => sortByUpdatedAtDesc(sessions.map((session) => ({ ...session, updatedAt: session.updatedAt ?? '' }))),
    [sessions],
  );

  const pendingSessionIds = useMemo(() => pendingApprovalSessionIds(todos), [todos]);
  const pendingApprovalCount = useMemo(() => countPendingApprovals(todos), [todos]);

  const normalizedQuery = filterQuery.trim().toLowerCase();
  const filteredSessions = useMemo(() => {
    if (!normalizedQuery) return sortedSessions;
    return sortedSessions.filter((session) => {
      const title = (session.title || '未命名会话').toLowerCase();
      const wsName = resolveWorkingDirectoryName(session).toLowerCase();
      return title.includes(normalizedQuery) || wsName.includes(normalizedQuery);
    });
  }, [sortedSessions, normalizedQuery, resolveWorkingDirectoryName]);

  return (
    <div
      data-testid="context-panel-domain-sessions"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {workingDirectoryFilterLabel && onClearWorkingDirectoryFilter && (
          <div
            data-testid="working-directory-filter-chip"
            className="mb-2 flex min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-primary/25 bg-primary/8 px-2 py-1.5 text-xs"
          >
            <span className="min-w-0 flex-1 break-all text-foreground">
              工作目录：<span className="font-medium">{workingDirectoryFilterLabel}</span>
            </span>
            <button
              type="button"
              data-testid="working-directory-filter-clear"
              onClick={onClearWorkingDirectoryFilter}
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md px-2 text-xs font-medium text-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              清除
            </button>
          </div>
        )}
        {mobile && pendingApprovalCount > 0 && (
          <MobilePendingApprovalsBanner count={pendingApprovalCount} />
        )}

        {filteredSessions.length === 0 && normalizedQuery ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            <p>未找到匹配的会话</p>
            <button
              type="button"
              onClick={onClearFilter}
              className="mt-2 text-primary hover:underline"
            >
              清空筛选
            </button>
          </div>
        ) : filteredSessions.length === 0 ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">暂无活跃会话</p>
        ) : (
          <>
            <div className="px-2 pb-1 pt-1 text-xs font-medium text-muted-foreground">
              最近活动
            </div>
            <ul className="space-y-0.5" data-testid="sidebar-session-list">
              {filteredSessions.map((session) => {
                const controller = controllers.find((item) => item.id === session.controllerId);
                const controllerLabel = controller?.name || controller?.hostname || session.controllerName || undefined;
                return (
                  <SessionListEntry
                    key={session.id}
                    session={session}
                    controllerLabel={controllerLabel}
                    title={
                      controllerLabel
                        ? `${session.title || '未命名会话'} · ${controllerLabel}`
                        : undefined
                    }
                    resolveWorkingDirectoryName={resolveWorkingDirectoryName}
                    pendingApproval={pendingSessionIds.has(session.id)}
                    mobile={mobile}
                  />
                );
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
