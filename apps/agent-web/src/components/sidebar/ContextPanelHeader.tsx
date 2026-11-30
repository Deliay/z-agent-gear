import type React from 'react';
import { Search, X } from 'lucide-react';
import WorkspaceSwitcher from '../WorkspaceSwitcher';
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
}: ContextPanelHeaderProps) {
  const showMobileSessionSwitch =
    mobile &&
    onSelectDomain &&
    (activeDomain === 'sessions' || activeDomain === 'workgroups');

  return (
    <div
      data-testid="context-panel-header"
      className="shrink-0 space-y-2.5 border-b border-sidebar-border px-3 py-2.5"
    >
      <WorkspaceSwitcher />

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
              className="shrink-0 rounded-full bg-card px-1.5 py-0.5 text-xs font-medium tabular-nums text-foreground ring-1 ring-sidebar-border"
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
            placeholder={`筛选${title}...`}
            aria-label={`筛选${title}`}
            className="h-8 w-full rounded-md border border-input bg-card/80 pl-8 pr-12 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {filterQuery ? (
            <button
              type="button"
              aria-label="清空筛选"
              title="清空筛选"
              onClick={() => onFilterChange('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-sm border border-border bg-muted px-1 font-mono text-xs text-muted-foreground md:inline-block">
              ⌘K
            </kbd>
          )}
        </div>
      )}
    </div>
  );
}
