import { useLocation, useNavigate } from 'react-router-dom';
import {
  BookOpen,
  CircleDollarSign,
  Command,
  GitBranch,
  LayoutDashboard,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Settings,
  Users,
} from 'lucide-react';
import type { ContextDomainKey } from '@/lib/sidebar-prefs';
import { AgentGearLogo } from '@/components/brand/AgentGearLogo';
import { Tooltip } from '@/components/ui/tooltip';
import ThemeToggle from '@/components/ThemeToggle';
import { TodoListPanel } from '@/components/TodoListPanel';

export type RailKey = 'home' | ContextDomainKey | 'billing' | 'settings';

export interface ActivityRailProps {
  /** 当前唯一激活的一级导航项（保证任意时刻至多高亮 1 个） */
  activeRailKey?: RailKey;
  /** 兼容旧调用方：当前聚焦的二级面板分区 */
  activeSection?: ContextDomainKey | null;
  /** 点击一级领域入口时回调（自动展开并切换二级面板专属视图） */
  onSelectSection: (section: ContextDomainKey) => void;
  /** 二级上下文面板是否处于折叠收起状态 */
  collapsed: boolean;
  /** 切换二级上下文面板折叠状态（⌘B） */
  onToggleCollapse: () => void;
  /** 是否存在待用户处理的 Review 或待办交互 */
  hasPendingAttention?: boolean;
  /** 在线主机数量（底部状态徽标，展示型计数） */
  onlineHostCount?: number;
  /** 当前用户展示名（用于底部头像缩写） */
  userName?: string;
}

const DOMAIN_ITEMS: Array<{
  key: ContextDomainKey;
  label: string;
  icon: typeof MessageSquare;
}> = [
  { key: 'sessions', label: '会话', icon: MessageSquare },
  { key: 'workflows', label: '工作流', icon: GitBranch },
  { key: 'workgroups', label: '工作组', icon: Users },
  { key: 'knowledgeBases', label: '知识库', icon: BookOpen },
  { key: 'hosts', label: '主机与网关', icon: Server },
];

/** 当前激活领域的 3px Signal Cerulean 左侧指示条 */
function ActiveIndicator() {
  return (
    <span
      data-testid="rail-active-indicator"
      aria-hidden="true"
      className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-primary"
    />
  );
}

/** 从用户名派生 1-2 位头像缩写 */
function getUserInitials(name?: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '?';
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
  }
  const capitals = trimmed.match(/[A-Z]/g);
  if (capitals && capitals.length >= 2) {
    return `${capitals[0]}${capitals[1]}`;
  }
  return trimmed.slice(0, 2).toUpperCase();
}

/** 根据路由与显式聚焦状态派生唯一激活项（杜绝双高亮） */
function resolveActiveRailKey(
  pathname: string,
  activeRailKey?: RailKey,
  activeSection?: ContextDomainKey | null,
): RailKey {
  if (activeRailKey) return activeRailKey;
  if (activeSection) return activeSection;
  if (pathname.startsWith('/billing')) return 'billing';
  if (pathname.startsWith('/settings')) return 'settings';
  if (pathname.startsWith('/sessions')) return 'sessions';
  if (pathname.startsWith('/workflows')) return 'workflows';
  if (pathname.startsWith('/workgroups')) return 'workgroups';
  if (pathname.startsWith('/knowledge-bases')) return 'knowledgeBases';
  return 'home';
}

/**
 * 三层工作区架构之一级导航轨（Activity Rail，56px 纯图标精密轨，Surface-0 `bg-rail`）：
 * - 顶部：AgentGearLogo + 工作台概览（Home）与五大核心工作域（会话 / 工作流 / 工作组 / 知识库 / 主机）
 * - 底部：快速新建（⌘K）、在线主机绿点计数、侧边栏折叠（⌘B）、费用（$）、设置、主题切换、待办铃铛与用户头像
 */
export default function ActivityRail({
  activeRailKey,
  activeSection,
  onSelectSection,
  collapsed,
  onToggleCollapse,
  hasPendingAttention = false,
  onlineHostCount = 0,
  userName,
}: ActivityRailProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const resolvedActive = resolveActiveRailKey(location.pathname, activeRailKey, activeSection);

  const isHome = resolvedActive === 'home';
  const isBilling = resolvedActive === 'billing';
  const isSettings = resolvedActive === 'settings';
  const initials = getUserInitials(userName);

  const buttonClass = (selected: boolean) =>
    `relative flex h-10 w-10 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
      selected
        ? 'bg-primary/12 text-primary'
        : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground'
    }`;

  const handleOpenQuickCreate = () => {
    window.dispatchEvent(new CustomEvent('agent-web:open-quick-create'));
  };

  return (
    <aside
      data-testid="activity-rail"
      aria-label="一级导航轨"
      className="flex h-screen w-14 shrink-0 flex-col items-center justify-between border-r border-sidebar-border bg-rail py-3 text-sidebar-foreground select-none"
    >
      <div className="flex w-full flex-col items-center gap-1.5 px-2">
        <Tooltip content="Agent Gear 首页" side="right">
          <button
            type="button"
            data-testid="rail-brand-logo"
            aria-label="Agent Gear 首页"
            onClick={() => navigate('/')}
            className="mb-1 flex h-10 w-10 items-center justify-center rounded-lg text-foreground transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <AgentGearLogo size={22} />
          </button>
        </Tooltip>

        <Tooltip content="工作台概览" side="right">
          <button
            type="button"
            data-testid="rail-item-home"
            aria-label="工作台概览"
            aria-current={isHome ? 'page' : undefined}
            onClick={() => navigate('/')}
            className={buttonClass(isHome)}
          >
            {isHome && <ActiveIndicator />}
            <LayoutDashboard className="size-[18px] shrink-0" strokeWidth={isHome ? 2 : 1.75} />
          </button>
        </Tooltip>

        <div className="my-0.5 h-px w-6 bg-sidebar-border" />

        {DOMAIN_ITEMS.map(({ key, label, icon: Icon }) => {
          const isSelected = resolvedActive === key;
          const showDot = key === 'sessions' && hasPendingAttention;

          return (
            <Tooltip key={key} content={label} side="right">
              <button
                type="button"
                data-testid={`rail-item-${key}`}
                aria-label={`聚焦${label}分区`}
                aria-pressed={isSelected}
                onClick={() => onSelectSection(key)}
                className={buttonClass(isSelected)}
              >
                {isSelected && <ActiveIndicator />}
                <Icon className="size-[18px] shrink-0" strokeWidth={isSelected ? 2 : 1.75} />
                {showDot && (
                  <span
                    data-testid="rail-attention-dot"
                    aria-label="存在待处理的评审或交互"
                    className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-warning motion-safe:animate-pulse"
                  />
                )}
              </button>
            </Tooltip>
          );
        })}
      </div>

      <div className="flex w-full flex-col items-center gap-1 border-t border-sidebar-border px-2 pt-2.5">
        <Tooltip content="快速新建" shortcut="⌘K" side="right">
          <button
            type="button"
            data-testid="rail-quick-create"
            aria-label="快速新建"
            onClick={handleOpenQuickCreate}
            className="flex h-9 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Command className="size-[18px]" strokeWidth={1.75} />
          </button>
        </Tooltip>

        {onlineHostCount > 0 && (
          <Tooltip content={`${onlineHostCount} 台控制器在线`} side="right">
            <span
              data-testid="rail-online-count"
              tabIndex={0}
              className="inline-flex h-6 min-w-8 items-center justify-center gap-1 rounded-full bg-success/12 px-1.5 text-xs font-medium tabular-nums text-success-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />
              {onlineHostCount}
            </span>
          </Tooltip>
        )}

        <Tooltip content={collapsed ? '展开列表栏' : '收起列表栏'} shortcut="⌘B" side="right">
          <button
            type="button"
            data-testid="rail-toggle-sidebar"
            aria-label={collapsed ? '展开列表栏' : '收起列表栏'}
            aria-expanded={!collapsed}
            onClick={onToggleCollapse}
            className="flex h-9 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {collapsed ? (
              <PanelLeftOpen className="size-[18px]" strokeWidth={1.75} />
            ) : (
              <PanelLeftClose className="size-[18px]" strokeWidth={1.75} />
            )}
          </button>
        </Tooltip>

        <Tooltip content="我的费用" side="right">
          <button
            type="button"
            data-testid="rail-item-billing"
            aria-label="我的费用"
            aria-current={isBilling ? 'page' : undefined}
            onClick={() => navigate('/billing')}
            className={buttonClass(isBilling)}
          >
            {isBilling && <ActiveIndicator />}
            <CircleDollarSign className="size-[18px] shrink-0" strokeWidth={isBilling ? 2 : 1.75} />
          </button>
        </Tooltip>

        <Tooltip content="设置中心" side="right">
          <button
            type="button"
            data-testid="rail-item-settings"
            aria-label="设置中心"
            aria-current={isSettings ? 'page' : undefined}
            onClick={() => navigate('/settings')}
            className={buttonClass(isSettings)}
          >
            {isSettings && <ActiveIndicator />}
            <Settings className="size-[18px] shrink-0" strokeWidth={isSettings ? 2 : 1.75} />
          </button>
        </Tooltip>

        <ThemeToggle />

        <TodoListPanel
          align="start"
          triggerClassName="relative flex h-9 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />

        <Tooltip content={userName || '当前用户'} side="right">
          <span
            data-testid="rail-user-avatar"
            aria-label={userName || '当前用户'}
            className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary ring-1 ring-primary/25"
          >
            {initials}
          </span>
        </Tooltip>
      </div>
    </aside>
  );
}
