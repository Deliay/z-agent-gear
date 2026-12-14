import type { WorkgroupMemberKind, WorkgroupMemberState } from '@/graphql/workgroup';

/**
 * 工作组消息依赖图纯函数层（提案 §5.2 实现点 4 / 计划 Phase 5，D10）。
 *
 * - 节点 = 每个成员（id 用 slug，orchestrator 恒为 "orchestrator"）；
 * - 边 = 消息 `sender → receivers`；`receivers` 为空数组视为全员广播，
 *   展开为「除发送者外的全部成员」各一条边；
 * - 跳过自环与未知 slug（发送者或接收者不在成员列表）；
 * - 同向（source → target 相同）边聚合为一条，`count` 为消息条数，
 *   `labels` 为去重后的消息主题（保持首次出现顺序）——避免数百消息时视觉过载。
 *
 * 本文件只做图模型推导，不做布局（布局由 UI 组件经 dagre 完成），
 * 以便独立单测与复用。
 */

export interface WorkgroupGraphMemberInput {
  slug: string;
  subject: string;
  state: WorkgroupMemberState | string;
  kind: WorkgroupMemberKind | string;
  /** 运行态（#761）：原样透传，不参与布局 */
  sessionStatus?: string | null;
  idleStalled?: boolean;
}

export interface WorkgroupGraphMessageInput {
  slug: string;
  sender: string;
  receivers: string[];
  subject: string;
}

export interface WorkgroupGraphNode {
  id: string;
  /** 展示名：角色主题（缺失回退 slug） */
  label: string;
  subject: string;
  state: WorkgroupMemberState | string;
  kind: WorkgroupMemberKind | string;
  /** 运行态（#761）：透传给节点卡片取视觉，不参与布局 */
  sessionStatus?: string | null;
  idleStalled?: boolean;
  /** 入边数量（聚合后的方向数，非消息条数） */
  incoming: number;
  /** 出边数量（聚合后的方向数，非消息条数） */
  outgoing: number;
}

export interface WorkgroupGraphEdge {
  id: string;
  source: string;
  target: string;
  /** 同向消息条数 */
  count: number;
  /** 同向消息主题（去重，首次出现顺序） */
  labels: string[];
}

export interface WorkgroupGraph {
  nodes: WorkgroupGraphNode[];
  edges: WorkgroupGraphEdge[];
}

/** source → target 的聚合中间态（Map 保证边首次出现顺序稳定） */
interface EdgeAccumulator {
  id: string;
  source: string;
  target: string;
  count: number;
  labels: string[];
}

function displayLabel(member: WorkgroupGraphMemberInput): string {
  const subject = member.subject.trim();
  return subject || member.slug;
}

export function buildWorkgroupGraph(
  members: WorkgroupGraphMemberInput[],
  messages: WorkgroupGraphMessageInput[],
): WorkgroupGraph {
  const knownSlugs = new Set(members.map((member) => member.slug));
  const edgeMap = new Map<string, EdgeAccumulator>();

  for (const message of messages) {
    const sender = message.sender;
    if (!knownSlugs.has(sender)) continue;

    const targets =
      message.receivers.length === 0
        ? members.map((member) => member.slug).filter((slug) => slug !== sender)
        : message.receivers;

    for (const target of targets) {
      if (target === sender) continue;
      if (!knownSlugs.has(target)) continue;

      const id = `${sender}->${target}`;
      const existing = edgeMap.get(id);
      if (existing) {
        existing.count += 1;
        if (!existing.labels.includes(message.subject)) existing.labels.push(message.subject);
      } else {
        edgeMap.set(id, {
          id,
          source: sender,
          target,
          count: 1,
          labels: [message.subject],
        });
      }
    }
  }

  const edges = [...edgeMap.values()];
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, number>();
  for (const edge of edges) {
    outgoing.set(edge.source, (outgoing.get(edge.source) ?? 0) + 1);
    incoming.set(edge.target, (incoming.get(edge.target) ?? 0) + 1);
  }

  const nodes: WorkgroupGraphNode[] = members.map((member) => ({
    id: member.slug,
    label: displayLabel(member),
    subject: member.subject,
    state: member.state,
    kind: member.kind,
    sessionStatus: member.sessionStatus ?? null,
    idleStalled: member.idleStalled ?? false,
    incoming: incoming.get(member.slug) ?? 0,
    outgoing: outgoing.get(member.slug) ?? 0,
  }));

  return { nodes, edges };
}

/* ------------------------------------------------------------------------- */
/* 拓扑分层布局（#765 / PRD 功能点 9 / 提案 §5.6）                            */
/* ------------------------------------------------------------------------- */

export interface WorkgroupDominantEdge {
  source: string;
  target: string;
  /** 主导方向的消息条数 */
  count: number;
  /** 该无序节点对在边集合中首次出现的下标（保持松弛顺序稳定） */
  firstIndex: number;
}

export interface WorkgroupRankResult {
  /** 压缩为连续 `0..n` 的角色层级（缺失层已被消除） */
  ranks: Map<string, number>;
  /** 按无序节点对聚合后的主导方向边（保持首次出现顺序） */
  dominantEdges: WorkgroupDominantEdge[];
}

interface PairAccumulator {
  firstSource: string;
  firstTarget: string;
  firstIndex: number;
  forward: number;
  backward: number;
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}

/**
 * 双向边定向：对每一对无序节点聚合两个方向的消息条数，只保留主导方向
 * （条数多者；平手取首次出现方向）。回向边仅渲染、不参与分层/布局依赖，
 * 避免 `dev-a ↔ dev-b` 之后出现的回向边把先出现方向的层级反转。
 */
function collectDominantEdges(graph: WorkgroupGraph): WorkgroupDominantEdge[] {
  const pairs = new Map<string, PairAccumulator>();

  graph.edges.forEach((edge, index) => {
    // 自环不参与分层（build 阶段已跳过；手工/历史图也在此兜底）
    if (edge.source === edge.target) return;
    const key = pairKey(edge.source, edge.target);
    const existing = pairs.get(key);
    if (!existing) {
      pairs.set(key, {
        firstSource: edge.source,
        firstTarget: edge.target,
        firstIndex: index,
        forward: edge.count,
        backward: 0,
      });
      return;
    }
    if (edge.source === existing.firstSource && edge.target === existing.firstTarget) {
      existing.forward += edge.count;
    } else {
      existing.backward += edge.count;
    }
  });

  return [...pairs.values()]
    .sort((a, b) => a.firstIndex - b.firstIndex)
    .map((pair) => {
      const forwardDominant = pair.forward >= pair.backward;
      return forwardDominant
        ? {
            source: pair.firstSource,
            target: pair.firstTarget,
            count: pair.forward,
            firstIndex: pair.firstIndex,
          }
        : {
            source: pair.firstTarget,
            target: pair.firstSource,
            count: pair.backward,
            firstIndex: pair.firstIndex,
          };
    });
}

function isFixedLayer(node: WorkgroupGraphNode): boolean {
  return node.kind === 'HUMAN' || node.kind === 'ORCHESTRATOR';
}

/**
 * 计算角色层级（rank）：
 * - 初始 `HUMAN = 0`、`ORCHESTRATOR = 1`、其余成员 = 2；
 * - 按主导方向边首次出现顺序单趟松弛（只增、仅抬高非人类/非编排者目标），天然有界无环；
 * - 压缩为连续 `0..n`，保证不存在空层。
 */
export function computeWorkgroupRanks(graph: WorkgroupGraph): WorkgroupRankResult {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const ranks = new Map<string, number>();
  for (const node of graph.nodes) {
    if (node.kind === 'HUMAN') ranks.set(node.id, 0);
    else if (node.kind === 'ORCHESTRATOR') ranks.set(node.id, 1);
    else ranks.set(node.id, 2);
  }

  const dominantEdges = collectDominantEdges(graph);

  for (const edge of dominantEdges) {
    const sourceRank = ranks.get(edge.source);
    const targetNode = nodeById.get(edge.target);
    if (sourceRank === undefined || !targetNode || isFixedLayer(targetNode)) continue;
    const targetRank = ranks.get(edge.target) ?? 2;
    if (sourceRank + 1 > targetRank) ranks.set(edge.target, sourceRank + 1);
  }

  // rank 压缩：去重升序映射为连续层，消除空层断锚
  const distinct = [...new Set(ranks.values())].sort((a, b) => a - b);
  const compressed = new Map(distinct.map((rank, index) => [rank, index]));
  const compressedRanks = new Map<string, number>();
  for (const node of graph.nodes) {
    compressedRanks.set(node.id, compressed.get(ranks.get(node.id) ?? 2) ?? 0);
  }

  return { ranks: compressedRanks, dominantEdges };
}

/**
 * 生成 dagre 布局依赖（`dependsOn`）：
 * - 仅取 `rank[source] < rank[target]` 的主导边（渲染仍用完整 `graph.edges`）；
 * - 无递增入边的节点锚定「最近非空更低层」的首个节点（而非固定 `rank - 1`），
 *   避免孤立成员被 dagre 当作顶层根节点一字排开；
 * - 层级最小且无更低层的节点作为根。
 * - 传入 `dominantEdges`（`computeWorkgroupRanks` 的返回值）可复用同一次聚合结果。
 */
export function buildWorkgroupLayoutEdges(
  graph: WorkgroupGraph,
  ranks: Map<string, number>,
  dominantEdges: WorkgroupDominantEdge[] = collectDominantEdges(graph),
): Map<string, string[]> {
  const dependencies = new Map<string, string[]>();
  for (const node of graph.nodes) dependencies.set(node.id, []);

  for (const edge of dominantEdges) {
    const sourceRank = ranks.get(edge.source);
    const targetRank = ranks.get(edge.target);
    if (sourceRank === undefined || targetRank === undefined) continue;
    if (sourceRank >= targetRank) continue;
    const list = dependencies.get(edge.target);
    if (list && !list.includes(edge.source)) list.push(edge.source);
  }

  for (const node of graph.nodes) {
    const list = dependencies.get(node.id);
    if (!list || list.length > 0) continue;
    const rank = ranks.get(node.id);
    if (rank === undefined || rank === 0) continue;
    // 最近非空更低层（max { r < rank }），取其首个节点作为锚点
    const lowerRanks = graph.nodes
      .map((candidate) => ranks.get(candidate.id))
      .filter((candidateRank): candidateRank is number => candidateRank !== undefined && candidateRank < rank);
    if (lowerRanks.length === 0) continue;
    const anchorRank = Math.max(...lowerRanks);
    const anchor = graph.nodes.find(
      (candidate) => candidate.id !== node.id && ranks.get(candidate.id) === anchorRank,
    );
    if (anchor) list.push(anchor.id);
  }

  return dependencies;
}
