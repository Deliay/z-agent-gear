import type React from 'react';
import { Search, X } from 'lucide-react';
import WorkspaceSwitcher from '../WorkspaceSwitcher';
import { TodoListPanel } from '../TodoListPanel';
import { getUserInitials } from '../layout/user-initials';
import { SegmentedControl } from '../ui/segmented-control';
import type { ContextDomainKey } from '@/lib/sidebar-prefs';

export interface ContextPanelHeaderProps {
  activeDomain: ContextDomainKey;
  title: string;
  count?: number;
  action?: React.ReactNode;
  showFilter?: boolean;
  filterQuery?: string;
  onFilterChange?: (value: string) => void;
  mobile?: boolean;
  onSelectDomain?: (domain: ContextDomainKey) => void;
  /** 当前用户展示名（移动端顶栏头像缩写） */
  userName?: string;
}

const MOBILE_SESSION_SWITCH: Array<{ value: 'sessions' | 'workgroups'; label: string }> = [
  { value: 'sessions', label: '会话' },
  { value: 'workgroups', label: '工作组' },
];

/**
 * 上下文列表栏顶部固定区：
 * - 租户/工作区切换器
 * - 移动端「会话 / 工作组」轻量切换（废弃旧版 5 Tab `MOBILE_DOMAINS`）
 * - 领域标题 + 等宽计数徽标 + 领域主操作按钮
 * - 会话/工作流领域轻量本地关键词筛选框（含 `⌘K` 快捷键提示胶囊）
 */
export default function ContextPanelHeader({
  activeDomain,
  title,
  count,
  action,
  showFilter = false,
  filterQuery = '',
  onFilterChange,
  mobile = false,
  onSelectDomain,
  userName,
}: ContextPanelHeaderProps) {
  const showMobileSessionSwitch =
    mobile &&
    onSelectDomain &&
    (activeDomain === 'sessions' || activeDomain === 'workgroups');
  const initials = getUserInitials(userName);

  return (
    <div
      data-testid="context-panel-header"
      className="shrink-0 space-y-2.5 border-b border-sidebar-border px-3 py-2.5"
    >
      {mobile ? (
        <div data-testid="mobile-context-topbar" className="flex min-w-0 items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <WorkspaceSwitcher compact />
          </div>
          <TodoListPanel
            align="end"
            triggerClassName="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <span
            data-testid="mobile-user-avatar"
            aria-label={userName || '当前用户'}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary ring-1 ring-primary/25"
          >
            {initials}
          </span>
        </div>
      ) : (
        <WorkspaceSwitcher />
      )}

      {showMobileSessionSwitch && (
        <div data-testid="mobile-session-domain-switch">
          <SegmentedControl
            aria-label="切换会话或工作组"
            value={activeDomain === 'workgroups' ? 'workgroups' : 'sessions'}
            onValueChange={(next) => onSelectDomain(next)}
            options={MOBILE_SESSION_SWITCH}
            className="w-full"
          />
        </div>
      )}

      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="truncate text-xs font-semibold tracking-wide text-muted-foreground">
            {title}
          </h2>
          {count !== undefined && (
            <span
              data-testid="context-panel-count"
              className="shrink-0 rounded-full bg-muted/80 px-1.5 py-0.5 text-xs font-medium tabular-nums text-muted-foreground"
            >
              {count}
            </span>
          )}
        </div>
        {action && <div className="flex shrink-0 items-center gap-1">{action}</div>}
      </div>

      {showFilter && onFilterChange && (
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
          />
          <input
            type="text"
            data-testid="context-panel-filter"
            value={filterQuery}
            onChange={(event) => onFilterChange(event.target.value)}
            placeholder={`搜索${title}…`}
            aria-label={`搜索${title}`}
            className="h-8 w-full rounded-lg border border-border bg-card/60 pl-8 pr-12 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {filterQuery ? (
            <button
              type="button"
              aria-label="清空筛选"
              title="清空筛选"
              onClick={() => onFilterChange('')}
              className="absolute right-0 top-1/2 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-sm border border-border bg-muted/70 px-1 font-mono text-xs text-muted-foreground md:inline-block">
              ⌘F
            </kbd>
          )}
        </div>
      )}
    </div>
  );
}
