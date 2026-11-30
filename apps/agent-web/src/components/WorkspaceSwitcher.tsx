import { NavLink } from 'react-router-dom';
import { useApolloClient } from '@apollo/client/react';
import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check, Settings2, Users } from 'lucide-react';
import {
  buildWorkspaceGroups,
  selectWorkspace,
  shouldShowWorkspaceSwitcher,
  useWorkspaceStore,
} from '../stores/workspace';
import {
  Select,
  SelectIcon,
  SelectItem,
  SelectItemText,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from './ui/select';

/**
 * 工作区切换器（多租户二期 — Base UI Select）。
 * - 按租户分组、按角色过滤（数据源 myWorkspaces 已由服务端按角色展开）。
 * - 未加入任何 team（仅个人租户）时不渲染。
 * - 切换后清空 Apollo 缓存并重拉活跃查询（HOME_OVERVIEW 等单一数据源）。
 */
export interface WorkspaceSwitcherProps {
  /** 移动端顶部栏紧凑触发器（隐藏管理入口、收缩为单行） */
  compact?: boolean;
}

export default function WorkspaceSwitcher({ compact = false }: WorkspaceSwitcherProps) {
  const { current, myWorkspaces, myTenants, initialized } = useWorkspaceStore();
  const client = useApolloClient();

  const currentLabel = current
    ? `${current.name}${current.type === 'global' ? '（全局）' : ''}`
    : '选择工作区';
  const initial = (current?.name?.trim().slice(0, 1) || 'Z').toUpperCase();

  const canSwitch =
    initialized &&
    shouldShowWorkspaceSwitcher({ current, myWorkspaces, myTenants, userId: null, initialized });
  const groups = canSwitch ? buildWorkspaceGroups(myWorkspaces, myTenants) : [];

  if (!canSwitch || groups.length === 0) {
    // 移动端顶栏需常驻当前工作区标识；仅个人租户无可切换目标时降级为静态紧凑胶囊
    if (compact && initialized && current) {
      return (
        <div className="min-w-0" data-testid="workspace-switcher" data-compact="true">
          <span className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border bg-card/60 px-2.5 text-sm text-sidebar-foreground">
            <span
              aria-hidden="true"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-primary/15 text-xs font-semibold text-primary"
            >
              {initial}
            </span>
            <span className="truncate font-medium">{currentLabel}</span>
          </span>
        </div>
      );
    }
    return null;
  }

  const isTeamAdmin = current?.tenant.type === 'team' && current.myRole === 'admin';

  const handleChange = async (workspaceId: string | null) => {
    if (!workspaceId || workspaceId === current?.id) return;
    if (!selectWorkspace(workspaceId)) return;
    await client.resetStore().catch(() => undefined);
  };

  return (
    <div
      className={
        compact
          ? 'min-w-0'
          : 'space-y-1.5 border-b border-sidebar-border pb-2.5'
      }
      data-testid="workspace-switcher"
      data-compact={compact ? 'true' : undefined}
    >
      <Select
        value={current?.id ?? ''}
        onValueChange={(value) => {
          void handleChange(value);
        }}
      >
        <SelectTrigger
          aria-label="切换工作区"
          className="h-9 w-full min-w-0 rounded-lg border border-border bg-card/60 px-2.5 text-sm text-sidebar-foreground"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-primary/15 text-xs font-semibold text-primary"
            >
              {initial}
            </span>
            <SelectValue className="truncate font-medium">{currentLabel}</SelectValue>
          </span>
          <SelectIcon />
        </SelectTrigger>
        <SelectPopup>
          {groups.map((group) => (
            <SelectPrimitive.Group key={group.tenant.id} className="py-1">
              <SelectPrimitive.GroupLabel className="px-2 py-1 text-xs font-medium text-muted-foreground">
                {group.tenant.name}（{group.role === 'admin' ? '管理员' : '开发'}）
              </SelectPrimitive.GroupLabel>
              {group.workspaces.map((workspace) => {
                const label = `${workspace.name}${workspace.type === 'global' ? '（全局）' : ''}`;
                return (
                  <SelectItem key={workspace.id} value={workspace.id}>
                    <SelectItemText className="truncate">{label}</SelectItemText>
                    <SelectPrimitive.ItemIndicator className="ml-2 text-primary">
                      <Check className="size-3.5" />
                    </SelectPrimitive.ItemIndicator>
                  </SelectItem>
                );
              })}
            </SelectPrimitive.Group>
          ))}
        </SelectPopup>
      </Select>
      {isTeamAdmin && !compact && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5 pt-0.5">
          <NavLink
            to="/workspaces"
            aria-label="工作区管理"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-sidebar-foreground"
          >
            <Settings2 className="size-3.5" strokeWidth={1.75} />
            工作区管理
          </NavLink>
          {current?.tenant.id && (
            <NavLink
              to={`/tenants/${current.tenant.id}/members`}
              aria-label="租户成员"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-sidebar-foreground"
            >
              <Users className="size-3.5" strokeWidth={1.75} />
              租户成员
            </NavLink>
          )}
        </div>
      )}
    </div>
  );
}
