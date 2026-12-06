import { useEffect, useState } from 'react';
import { ArrowUpRight, GitBranch } from 'lucide-react';
import AcpCard from './AcpCard';
import type { SubagentNodeData } from '../../graphql/types';
import {
  SUBAGENT_STATE_META,
  formatSubagentDuration,
  getSubagentDisplayName,
  getSubagentDisplayState,
} from './subagent-state';

export interface SubagentAnchorCardProps {
  node: SubagentNodeData;
  /** 兜底名称序号（按 path 排序的 1-based） */
  ordinal: number;
  /** 是否有后代仍处于非终态（祖先链「执行中」脉络） */
  lineageActive?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onDrilldown?: (subagentId: string) => void;
  /** 用于耗时展示的当前时间（测试可注入） */
  now?: number;
}

/** 主对话流 / 父会话流内的原生子会话锚点卡片（PRD 功能点 1） */
export default function SubagentAnchorCard({
  node,
  ordinal,
  lineageActive = false,
  expanded,
  onExpandedChange,
  onDrilldown,
  now,
}: SubagentAnchorCardProps) {
  const state = getSubagentDisplayState(node);
  const meta = SUBAGENT_STATE_META[state];
  const name = getSubagentDisplayName(node, ordinal);
  // 运行中的子会话耗时按秒推进（终态/测试注入 now 时停止）
  const [clock, setClock] = useState(() => now ?? Date.now());
  useEffect(() => {
    if (now !== undefined || node.endedAt) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [node.endedAt, now]);
  const duration = formatSubagentDuration(node.startedAt, node.endedAt, now ?? clock);
  const summary = [meta.label, duration].filter(Boolean).join(' · ');
  const description = node.description?.trim();

  return (
    <div data-testid={`subagent-anchor-${node.subagentId}`}>
      <AcpCard
        title={name}
        summary={summary}
        color={meta.cardColor}
        defaultCollapsed={false}
        expanded={expanded}
        onExpandedChange={onExpandedChange}
        icon={<GitBranch className="size-4" aria-hidden="true" />}
      >
        <div className="space-y-3">
          {description && (
            <p className="text-sm text-muted-foreground wrap-anywhere">{description}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="subagent-anchor-status"
              className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${meta.badgeClassName}`}
            >
              {meta.label}
            </span>
            {duration && (
              <span
                data-testid="subagent-anchor-duration"
                className="text-xs text-muted-foreground tabular-nums"
              >
                耗时 {duration}
              </span>
            )}
            {lineageActive && (
              <span
                data-testid="subagent-anchor-lineage"
                className="inline-flex items-center gap-1 text-xs text-info-text"
              >
                <span className="size-1.5 rounded-full bg-info motion-safe:animate-pulse" />
                下级执行中
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => onDrilldown?.(node.subagentId)}
            className="inline-flex items-center gap-1 rounded-md border border-input px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-accent"
          >
            查看子会话
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </AcpCard>
    </div>
  );
}
