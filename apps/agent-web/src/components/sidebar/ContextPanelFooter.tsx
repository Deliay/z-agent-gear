import { TodoListPanel } from '../TodoListPanel';
import ThemeToggle from '../ThemeToggle';

export interface ContextPanelFooterProps {
  /** 当前用户展示名 */
  name: string;
  /** 移动端保留字段（v2 已由 4-Tab 底栏统一承担设置等入口，不再重复渲染费用/设置链接） */
  mobile?: boolean;
}

/**
 * 上下文列表栏精简底栏：
 * - 单行展示「用户名 + 待办提醒 + 主题切换」，移除移动端重复费用/设置链接
 */
export default function ContextPanelFooter({ name }: ContextPanelFooterProps) {
  return (
    <div data-testid="context-panel-footer" className="shrink-0">
      <div className="border-t border-sidebar-border px-3 py-2.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/12 text-xs font-medium text-primary"
            >
              {name ? name.slice(0, 1).toUpperCase() : '?'}
            </span>
            <span className="truncate text-sm font-medium text-sidebar-foreground">{name}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <TodoListPanel />
            <ThemeToggle />
          </div>
        </div>
      </div>
    </div>
  );
}
