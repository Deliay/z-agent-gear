import { optionDomId, type CommandAction } from '../../lib/command-palette';

/**
 * 快捷动作分区（提案 §5.2 / 实现方案 F16）。
 * 项目当前使用统一命令面板展示动作，本模块保留独立分区组件与降级说明。
 */
export interface QuickJumpActionPanelProps {
  actions: readonly CommandAction[];
  selectedId: string | null;
  onSelect: (action: CommandAction) => void;
  onHover: (id: string) => void;
  disabledReasonOf: (action: CommandAction) => string | null;
}

export function QuickJumpActionPanel({
  actions,
  selectedId,
  onSelect,
  onHover,
  disabledReasonOf,
}: QuickJumpActionPanelProps) {
  if (actions.length === 0) return null;
  return (
    <ul className="space-y-0.5" role="group" aria-label="快捷动作" data-testid="command-action-panel">
      {actions.map((action) => {
        const key = `action-${action.id}`;
        const selected = selectedId === key;
        const disabledReason = disabledReasonOf(action);
        const disabled = Boolean(disabledReason);
        return (
          <li
            key={action.id}
            role="option"
            aria-selected={selected}
            aria-disabled={disabled || undefined}
            id={optionDomId(key)}
          >
            <button
              type="button"
              data-testid={`command-action-${action.id}`}
              aria-disabled={disabled || undefined}
              onMouseEnter={() => onHover(key)}
              onFocus={() => onHover(key)}
              onClick={() => onSelect(action)}
              className={`flex min-h-11 w-full min-w-0 items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                disabled
                  ? 'cursor-not-allowed text-muted-foreground opacity-70'
                  : selected
                    ? 'bg-accent text-foreground'
                    : 'text-foreground hover:bg-accent/60'
              }`}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{action.label}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {disabledReason ?? action.description}
                </span>
              </span>
              {disabled && (
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">不可用</span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
