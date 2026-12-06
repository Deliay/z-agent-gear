import type { SubagentNodeData } from '../../graphql/types';
import {
  SUBAGENT_STATE_META,
  deriveSubagentLineage,
  formatSubagentDuration,
  getSubagentDisplayName,
  getSubagentDisplayState,
  getSubagentOrdinalMap,
  sortSubagentNodes,
} from './subagent-state';

export interface SubagentTreeNavProps {
  nodes: readonly SubagentNodeData[];
  currentSubagentId: string | null;
  onSelect: (subagentId: string) => void;
  now?: number;
}

/** 子会话树形层级导航（PRD 功能点 3）：按 path 排序 + 各节点状态 + 祖先链「执行中」脉络 */
export default function SubagentTreeNav({
  nodes,
  currentSubagentId,
  onSelect,
  now,
}: SubagentTreeNavProps) {
  const ordered = sortSubagentNodes(nodes);
  const ordinals = getSubagentOrdinalMap(nodes);
  const lineage = deriveSubagentLineage(nodes);

  if (ordered.length === 0) {
    return (
      <p className="px-2 py-3 text-sm text-muted-foreground" data-testid="subagent-tree-empty">
        暂无子会话
      </p>
    );
  }

  return (
    <ul className="space-y-1" data-testid="subagent-tree-nav">
      {ordered.map((node) => {
        const state = getSubagentDisplayState(node);
        const meta = SUBAGENT_STATE_META[state];
        const name = getSubagentDisplayName(node, ordinals.get(node.subagentId) ?? 1);
        const depth = Math.max(0, (node.path?.length ?? 1) - 1);
        const current = node.subagentId === currentSubagentId;
        const duration = formatSubagentDuration(node.startedAt, node.endedAt, now);
        return (
          <li key={node.subagentId}>
            <button
              type="button"
              onClick={() => onSelect(node.subagentId)}
              aria-current={current ? 'true' : undefined}
              data-testid={`subagent-tree-node-${node.subagentId}`}
              data-depth={depth}
              data-state={state}
              className={`flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                current ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/60'
              }`}
              style={{ paddingLeft: `${8 + depth * 16}px` }}
            >
              <span className={`size-2 shrink-0 rounded-full ${meta.dotClassName}`} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
              {lineage.has(node.subagentId) && (
                <span
                  data-testid={`subagent-tree-lineage-${node.subagentId}`}
                  className="shrink-0 text-xs text-info-text"
                >
                  下级执行中
                </span>
              )}
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{duration}</span>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${meta.badgeClassName}`}
              >
                {meta.label}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
