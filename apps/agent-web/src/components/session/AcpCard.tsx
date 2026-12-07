import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

interface AcpCardProps {
  title: string;
  summary: string;
  defaultCollapsed?: boolean;
  // purple/yellow/gray/blue 为历史配色（仅 purple 高亮）；
  // active/completed/failed 为工具调用恒高亮配色：info 同色系按状态区分强度；
  // pending 为等待态弱化样式（虚线弱化，不脉冲）。
  color?: 'purple' | 'yellow' | 'gray' | 'blue' | 'active' | 'completed' | 'failed' | 'pending' | 'warning' | 'muted';
  children: React.ReactNode;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** 标题前置图标（工具类型图标） */
  icon?: React.ReactNode;
}

const colorClasses = {
  purple: {
    container: 'bg-info/10 border border-info motion-safe:animate-pulse',
    header: 'text-info-text',
    summary: 'text-info-text',
    chevron: 'text-info-text hover:opacity-70',
  },
  yellow: {
    container: 'bg-card border border-border shadow-xs',
    header: 'text-foreground',
    summary: 'text-muted-foreground',
    chevron: 'text-muted-foreground hover:text-foreground',
  },
  gray: {
    container: 'bg-card border border-border shadow-xs',
    header: 'text-foreground',
    summary: 'text-muted-foreground',
    chevron: 'text-muted-foreground hover:text-foreground',
  },
  blue: {
    container: 'bg-card border border-border shadow-xs',
    header: 'text-foreground',
    summary: 'text-muted-foreground',
    chevron: 'text-muted-foreground hover:text-foreground',
  },
  // 恒高亮：进行中最强（脉冲），完成/失败使用高对比度卡片容器
  active: {
    container: 'bg-info/10 border border-info/50 motion-safe:animate-pulse',
    header: 'text-info-text',
    summary: 'text-info-text',
    chevron: 'text-info-text hover:opacity-70',
  },
  completed: {
    container: 'bg-card border border-border shadow-xs',
    header: 'text-foreground',
    summary: 'text-muted-foreground',
    chevron: 'text-muted-foreground hover:text-foreground',
  },
  failed: {
    container: 'bg-card border border-destructive/40 shadow-xs',
    header: 'text-foreground',
    summary: 'text-destructive-text',
    chevron: 'text-muted-foreground hover:text-foreground',
  },
  // 等待确认/待执行：弱化描边，不脉冲
  pending: {
    container: 'bg-muted/50 border border-dashed border-border',
    header: 'text-muted-foreground',
    summary: 'text-muted-foreground',
    chevron: 'text-muted-foreground hover:text-foreground',
  },
  // 需人机交互：琥珀语义提示，不脉冲
  warning: {
    container: 'bg-warning/10 border border-warning/40',
    header: 'text-warning-text',
    summary: 'text-warning-text',
    chevron: 'text-warning-text hover:opacity-70',
  },
  // 已取消 / 归档态：中性弱化
  muted: {
    container: 'bg-card border border-border shadow-xs',
    header: 'text-foreground',
    summary: 'text-muted-foreground',
    chevron: 'text-muted-foreground hover:text-foreground',
  },
};

export default function AcpCard({
  title,
  summary,
  defaultCollapsed = true,
  color = 'gray',
  children,
  expanded,
  onExpandedChange,
  icon,
}: AcpCardProps) {
  const isControlled = expanded !== undefined;
  const [internalCollapsed, setInternalCollapsed] = useState(defaultCollapsed);
  const collapsed = isControlled ? !expanded : internalCollapsed;
  const colors = colorClasses[color];

  const toggle = () => {
    if (isControlled) {
      onExpandedChange?.(!expanded);
    } else {
      setInternalCollapsed(!internalCollapsed);
    }
  };

  return (
    <div className={`rounded-lg overflow-hidden ${colors.container}`}>
      <button
        type="button"
        onClick={toggle}
        className={`w-full flex items-center gap-2 px-3 py-2 text-left ${colors.header} hover:opacity-80 transition-opacity`}
      >
        {collapsed ? (
          <ChevronRight className={`h-4 w-4 shrink-0 ${colors.chevron}`} />
        ) : (
          <ChevronDown className={`h-4 w-4 shrink-0 ${colors.chevron}`} />
        )}
        {icon && <span className={`shrink-0 ${colors.chevron}`} data-testid="acp-card-icon">{icon}</span>}
        <span className="min-w-0 truncate font-medium text-sm">{title}</span>
        {collapsed && (
          <span className={`ml-auto min-w-0 truncate text-xs ${colors.summary}`}>{summary}</span>
        )}
      </button>
      {!collapsed && (
        <div className="px-3 pb-3">
          {children}
        </div>
      )}
    </div>
  );
}
