import type { SubagentNodeData } from '../../graphql/types';

/**
 * 原生 Subagent 子会话的展示状态（PRD 3.4 五态词表，唯一事实源）。
 *
 * 契约 `SubagentState` 只有三态（running / requires_action / idle），
 * 「已取消 / 失败」由 `stopReason` 派生（技术方案 D8）。
 */
export type SubagentDisplayState =
  | 'running'
  | 'requires_action'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface SubagentStateMeta {
  label: string;
  /** 语义状态徽标样式（warning/success/muted/destructive/info 语义 token） */
  badgeClassName: string;
  /** AcpCard 语义配色键 */
  cardColor: 'active' | 'warning' | 'completed' | 'muted' | 'failed';
  /** 状态圆点 */
  dotClassName: string;
}

export const SUBAGENT_STATE_META: Record<SubagentDisplayState, SubagentStateMeta> = {
  running: {
    label: '执行中',
    badgeClassName: 'border-info/40 bg-info/10 text-info-text',
    cardColor: 'active',
    dotClassName: 'bg-info',
  },
  requires_action: {
    label: '需交互',
    badgeClassName: 'border-warning/40 bg-warning/10 text-warning-text',
    cardColor: 'warning',
    dotClassName: 'bg-warning',
  },
  completed: {
    label: '已完成',
    badgeClassName: 'border-success/40 bg-success/10 text-success-text',
    cardColor: 'completed',
    dotClassName: 'bg-success',
  },
  cancelled: {
    label: '已取消',
    badgeClassName: 'border-border bg-muted text-muted-foreground',
    cardColor: 'muted',
    dotClassName: 'bg-muted-foreground',
  },
  failed: {
    label: '失败',
    badgeClassName: 'border-destructive/40 bg-destructive/10 text-destructive-text',
    cardColor: 'failed',
    dotClassName: 'bg-destructive',
  },
};

const CANCELLED_STOP_REASONS = new Set(['cancelled', 'canceled', 'cancel']);
const FAILED_STOP_REASONS = new Set(['error', 'failed', 'failure', 'refusal', 'max_tokens', 'max_turn_requests']);

/** 状态五态派生：idle 时按 stopReason 细分已取消 / 失败 / 已完成 */
export function getSubagentDisplayState(
  node: Pick<SubagentNodeData, 'state' | 'stopReason'>,
): SubagentDisplayState {
  if (node.state === 'requires_action') return 'requires_action';
  if (node.state === 'running') return 'running';
  if (node.state === 'idle') {
    const reason = node.stopReason?.trim().toLowerCase();
    if (reason && CANCELLED_STOP_REASONS.has(reason)) return 'cancelled';
    if (reason && FAILED_STOP_REASONS.has(reason)) return 'failed';
    return 'completed';
  }
  // 占位节点（state 为空）表示已收到消息、尚未收到 announce 快照：按执行中呈现，避免空白卡片。
  return 'running';
}

/** 非终态判定（含占位节点），用于祖先链「执行中」脉络派生 */
export function isSubagentActive(node: Pick<SubagentNodeData, 'state'>): boolean {
  return node.state === null || node.state === 'running' || node.state === 'requires_action';
}

function compareSiblings(a: SubagentNodeData, b: SubagentNodeData): number {
  const byStart = Date.parse(a.startedAt) - Date.parse(b.startedAt);
  if (Number.isFinite(byStart) && byStart !== 0) return byStart;
  return a.subagentId < b.subagentId ? -1 : a.subagentId > b.subagentId ? 1 : 0;
}

/**
 * 树序排列（根→叶、父→子）：先确定父子关系，再对同层兄弟按 startedAt（实际派发顺序）
 * 排序，最后深度优先展开。不能直接按 path 字典序比较——那会让后派发的根节点插到
 * 前一个根节点的子树之间，导致「子会话 #n」编号与实际派发顺序错位。
 *
 * 父子关系优先取 `parentSubagentId`；缺失时回退 `path` 的倒数第二项。
 * 找不到父节点的孤儿节点按根节点处理；循环引用由 visited 兜底，剩余节点追加在末尾。
 */
export function sortSubagentNodes(nodes: readonly SubagentNodeData[]): SubagentNodeData[] {
  const byId = new Map(nodes.map((node) => [node.subagentId, node]));
  const childrenByParent = new Map<string | null, SubagentNodeData[]>();
  for (const node of nodes) {
    const pathParent = node.path.length > 1 ? node.path[node.path.length - 2] : null;
    const declaredParent = node.parentSubagentId ?? pathParent;
    const parentId = declaredParent && byId.has(declaredParent) ? declaredParent : null;
    const siblings = childrenByParent.get(parentId) ?? [];
    siblings.push(node);
    childrenByParent.set(parentId, siblings);
  }

  const ordered: SubagentNodeData[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null) => {
    const siblings = [...(childrenByParent.get(parentId) ?? [])].sort(compareSiblings);
    for (const node of siblings) {
      if (visited.has(node.subagentId)) continue;
      visited.add(node.subagentId);
      ordered.push(node);
      walk(node.subagentId);
    }
  };
  walk(null);

  // 循环引用/异常数据：保证不丢节点，按 startedAt 稳定追加
  const remaining = nodes.filter((node) => !visited.has(node.subagentId)).sort(compareSiblings);
  ordered.push(...remaining);
  return ordered;
}

/** 兜底编号：按树序（根→叶、同层 startedAt）排列后的 1-based 序号（主对话流与树导航共用同一口径） */
export function getSubagentOrdinalMap(nodes: readonly SubagentNodeData[]): Map<string, number> {
  const map = new Map<string, number>();
  sortSubagentNodes(nodes).forEach((node, index) => map.set(node.subagentId, index + 1));
  return map;
}

/** 子会话展示名：title 优先，缺失时兜底「子会话 #n」 */
export function getSubagentDisplayName(
  node: Pick<SubagentNodeData, 'title'>,
  ordinal: number,
): string {
  const title = node.title?.trim();
  return title ? title : `子会话 #${ordinal}`;
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** 耗时展示：秒级以下按 0 秒，分钟/小时按中文可读口径；数字由 UI 附加 tabular-nums */
export function formatSubagentDuration(
  startedAt: string | null | undefined,
  endedAt: string | null | undefined,
  now: number = Date.now(),
): string {
  const start = parseTime(startedAt);
  if (start === null) return '';
  const end = parseTime(endedAt) ?? now;
  const totalSeconds = Math.max(0, Math.floor((end - start) / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes} 分 ${seconds} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

/** 任一后代处于非终态 → 该节点的祖先链标记「执行中」脉络 */
export function deriveSubagentLineage(nodes: readonly SubagentNodeData[]): Set<string> {
  const byId = new Map(nodes.map((node) => [node.subagentId, node]));
  const lineage = new Set<string>();
  for (const node of nodes) {
    if (!isSubagentActive(node)) continue;
    const ancestry = Array.isArray(node.path) ? node.path.slice(0, -1) : [];
    for (const ancestorId of ancestry) {
      if (!byId.has(ancestorId)) continue;
      lineage.add(ancestorId);
    }
  }
  return lineage;
}

/** 直接子节点（父级 = 指定子会话 id；null 表示主会话直接子节点） */
export function getSubagentChildren(
  nodes: readonly SubagentNodeData[],
  parentSubagentId: string | null,
): SubagentNodeData[] {
  return sortSubagentNodes(
    nodes.filter((node) => (node.parentSubagentId ?? null) === parentSubagentId),
  );
}

/** 层级路径上的节点（按 path 顺序，缺失节点跳过） */
export function getSubagentPathNodes(
  nodes: readonly SubagentNodeData[],
  path: readonly string[],
): SubagentNodeData[] {
  const byId = new Map(nodes.map((node) => [node.subagentId, node]));
  return path
    .map((subagentId) => byId.get(subagentId))
    .filter((node): node is SubagentNodeData => Boolean(node));
}
