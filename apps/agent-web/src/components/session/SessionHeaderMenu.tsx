import { Fragment, type ReactNode } from 'react';
import { MoreHorizontalIcon } from 'lucide-react';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuPopup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import type {
  HeaderActionId,
  HeaderMenuGroup,
  HeaderMenuGroupId,
} from '../../lib/session-header-actions';

export interface SessionHeaderMenuProps {
  menu: HeaderMenuGroup[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  renderEntry: (id: HeaderActionId) => ReactNode;
}

const GROUP_LABELS: Partial<Record<HeaderMenuGroupId, string>> = {
  meta: '元信息',
  auxiliary: '辅助操作',
  split: '分屏与实况',
  session: '会话操作',
};

/**
 * 中/窄档统一「更多操作」分组菜单（Issue #945）。
 * 分组由 session-header-actions 纯模型输出；空分组/空分隔线不渲染。
 */
export default function SessionHeaderMenu({
  menu,
  open,
  onOpenChange,
  renderEntry,
}: SessionHeaderMenuProps) {
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label="更多操作"
            data-testid="session-header-overflow"
          />
        }
      >
        <MoreHorizontalIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuPopup data-testid="session-header-overflow-menu" className="w-72 max-w-[calc(100vw-1rem)]">
        {menu.map((group, groupIndex) => {
          const label = GROUP_LABELS[group.id];
          if (group.entries.length === 0) return null;
          return (
            <div key={group.id} data-testid={`overflow-group-${group.id}`} role="presentation">
              {groupIndex > 0 && <DropdownMenuSeparator />}
              {label && (
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                  {label}
                </div>
              )}
              {group.entries.map((entry) => (
                <Fragment key={entry.id}>
                  {group.id === 'session' && entry.id === 'delete' && group.entries.length > 1 && (
                    <DropdownMenuSeparator />
                  )}
                  {renderEntry(entry.id)}
                </Fragment>
              ))}
            </div>
          );
        })}
      </DropdownMenuPopup>
    </DropdownMenu>
  );
}
