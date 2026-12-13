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
