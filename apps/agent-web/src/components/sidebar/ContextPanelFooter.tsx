import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { Archive, ChevronDown, ChevronRight } from 'lucide-react';
import { GET_ARCHIVED_SESSIONS } from '@/graphql/queries';
import type { GetArchivedSessionsQuery, SessionData, SessionReviewSummaryData } from '@/graphql/types';
import { sortByUpdatedAtDesc, type ContextDomainKey } from '@/lib/sidebar-prefs';
import { SessionListEntry } from './SessionsPanel';
import ReviewCollapseGroup from './ReviewCollapseGroup';

export interface ContextPanelFooterProps {
  /** 当前激活领域 */
  activeDomain?: ContextDomainKey;
  /** 控制器列表（用于已归档会话标题与副行信息） */
  controllers?: Array<{ id: string; name: string; hostname: string }>;
  /** 解析会话所属工作区名称 */
  resolveWorkingDirectoryName?: (session: SessionData) => string;
  /** Review 可见性数据源（`HOME_OVERVIEW.sessionReviews`） */
  sessionReviews?: SessionReviewSummaryData[];
}

/**
 * 上下文列表栏精简底栏：
 * - Review 收纳行常驻「已归档」行上方（同款形态与交互）：待审查存在才挂载，清零即卸载复位
 * - 1px 顶部分割线 + 「已归档」折叠入口（Archive 图标 + 文案 + 右侧箭头，无计数徽标）
 * - 用户头像 / 待办铃铛 / 主题切换已统一迁入左侧 ActivityRail 底部工具栈
 */
export default function ContextPanelFooter({
  activeDomain = 'sessions',
  controllers = [],
  resolveWorkingDirectoryName = () => '',
  sessionReviews = [],
}: ContextPanelFooterProps) {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const { data, loading, error, refetch } = useQuery<GetArchivedSessionsQuery>(GET_ARCHIVED_SESSIONS, {
    skip: activeDomain !== 'sessions' || !archivedOpen,
    fetchPolicy: 'cache-and-network',
  });

  if (activeDomain !== 'sessions') {
    return null;
  }

  const sessions = sortByUpdatedAtDesc(
    (data?.sessions ?? []).map((session) => ({ ...session, updatedAt: session.updatedAt ?? '' })),
  );

  return (
    <div data-testid="context-panel-footer" className="shrink-0 border-t border-sidebar-border px-2 py-1.5">
      {sessionReviews.some((review) => review.status === 'PENDING') && (
        <ReviewCollapseGroup sessionReviews={sessionReviews} />
      )}
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setArchivedOpen((prev) => !prev)}
        aria-expanded={archivedOpen}
      >
        <span className="flex items-center gap-2">
          <Archive className="size-3.5 shrink-0" strokeWidth={1.75} />
          <span>已归档</span>
        </span>
        {archivedOpen ? (
          <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} />
        )}
      </button>
      {archivedOpen && (
        <div className="mt-1 max-h-48 overflow-y-auto">
          {loading && sessions.length === 0 ? (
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
          ) : sessions.length === 0 ? (
            <p className="px-2.5 py-1.5 text-xs text-muted-foreground">暂无归档</p>
          ) : (
            <ul className="space-y-0.5" data-testid="sidebar-archived-session-list">
              {sessions.map((session) => {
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
                  />
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
