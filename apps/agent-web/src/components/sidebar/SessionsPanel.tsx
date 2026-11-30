import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import type {
  HomeOverviewControllerData,
  SessionData,
  SessionReviewSummaryData,
} from '@/graphql/types';
import { getStatusDotColor } from '../session/status-colors';
import ReviewSection from './ReviewSection';
import { sortByUpdatedAtDesc } from '@/lib/sidebar-prefs';

export interface SessionsPanelProps {
  sessions: SessionData[];
  controllers: HomeOverviewControllerData[];
  sessionReviews: SessionReviewSummaryData[];
  filterQuery: string;
  onClearFilter: () => void;
  resolveWorkspaceName: (session: SessionData) => string;
}

/** 将 ISO 时间戳格式化为侧边栏紧凑相对时间 */
function formatRelativeTime(isoDate?: string | null): string {
  if (!isoDate) return '';
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return '昨天';
  if (diffDay < 30) return `${diffDay}d`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

/** 会话条目（活跃列表与已归档分组共用同一两行卡片结构） */
export function SessionListEntry({
  session,
  controllerLabel,
  title,
  resolveWorkspaceName,
}: {
  session: SessionData;
  controllerLabel?: string;
  title: string | undefined;
  resolveWorkspaceName: (session: SessionData) => string;
}) {
  const wsName = resolveWorkspaceName(session);
  const displayTitle = session.title || '未命名会话';
  const relativeTime = formatRelativeTime(session.updatedAt || session.createdAt);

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
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${getStatusDotColor(session.status)}`} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm leading-snug">{displayTitle}</span>
            {relativeTime && (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {relativeTime}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            {controllerLabel && (
              <>
                <span>{controllerLabel}</span>
                <span> · </span>
              </>
            )}
            {wsName ? (
              <span>{wsName}</span>
            ) : (
              <span className="font-sans text-muted-foreground/60">未知工作区</span>
            )}
          </div>
        </div>
      </NavLink>
    </li>
  );
}

/** 会话领域专视图：置顶 Review 提醒 + 本地筛选后的活跃会话列表 */
export default function SessionsPanel({
  sessions,
  controllers,
  sessionReviews,
  filterQuery,
  onClearFilter,
  resolveWorkspaceName,
}: SessionsPanelProps) {
  const sortedSessions = useMemo(
    () => sortByUpdatedAtDesc(sessions.map((session) => ({ ...session, updatedAt: session.updatedAt ?? '' }))),
    [sessions],
  );

  const normalizedQuery = filterQuery.trim().toLowerCase();
  const filteredSessions = useMemo(() => {
    if (!normalizedQuery) return sortedSessions;
    return sortedSessions.filter((session) => {
      const title = (session.title || '未命名会话').toLowerCase();
      const wsName = resolveWorkspaceName(session).toLowerCase();
      return title.includes(normalizedQuery) || wsName.includes(normalizedQuery);
    });
  }, [sortedSessions, normalizedQuery, resolveWorkspaceName]);

  return (
    <div
      data-testid="context-panel-domain-sessions"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <ReviewSection sessionReviews={sessionReviews} />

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
                    resolveWorkspaceName={resolveWorkspaceName}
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
