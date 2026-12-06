import type { SubagentNodeData } from '../../graphql/types';
import type { MessageGroup } from './group-messages';
import { mergeToolCallMessages } from './tool-call-state';
import { sortSubagentNodes } from './subagent-state';

export interface SubagentAnchorCandidate {
  /** 工具调用 id（父流内的锚点） */
  toolCallId: string;
  /** 消息分组键（group.messages[0].id），用于回填渲染定位 */
  groupKey: string;
  title: string | null;
  description: string | null;
  subagentType: string | null;
  /** 是否参与启发式回填：`kind=other` 且 `rawInput.subagent_type` 非空 */
  heuristicEligible: boolean;
  /** 父流内的出现顺序（越大越新） */
  order: number;
}

function readObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  if (value && typeof value === 'object') return value as Record<string, unknown>;
  return null;
}

/** 从父流消息组中收集可回填的锚点候选（工具调用组） */
export function collectSubagentAnchorCandidates(
  groups: readonly MessageGroup[],
): SubagentAnchorCandidate[] {
  const candidates: SubagentAnchorCandidate[] = [];
  groups.forEach((group, index) => {
    if (
      group.type !== 'tool_call' &&
      group.type !== 'sub_agent' &&
      group.type !== 'read' &&
      group.type !== 'fetch'
    ) {
      return;
    }
    const merged = mergeToolCallMessages(group.messages);
    const rawInput = readObject(merged.rawInput);
    const toolCallId = merged.toolCallId || group.messages[0]?.id || `group-${index}`;
    const description = typeof rawInput?.description === 'string' ? rawInput.description : null;
    const subagentType = typeof rawInput?.subagent_type === 'string' ? rawInput.subagent_type : null;
    candidates.push({
      toolCallId,
      groupKey: group.messages[0]?.id || toolCallId,
      title: merged.title ?? null,
      description,
      subagentType,
      heuristicEligible: merged.kind === 'other' && Boolean(subagentType),
      order: index,
    });
  });
  return candidates;
}

function textMatches(nodeText: string | null | undefined, candidateText: string | null): boolean {
  const left = nodeText?.trim();
  if (!left || !candidateText) return false;
  const right = candidateText.trim();
  return left === right || left.includes(right) || right.includes(left);
}

function candidateMatchesNode(
  candidate: SubagentAnchorCandidate,
  node: Pick<SubagentNodeData, 'title' | 'description'>,
): boolean {
  return (
    textMatches(node.title, candidate.description) ||
    textMatches(node.title, candidate.title) ||
    textMatches(node.description, candidate.description) ||
    textMatches(node.description, candidate.title) ||
    textMatches(node.title, candidate.subagentType)
  );
}

/**
 * 锚点关联（技术方案 5.4 / 实现裁决 D7）：
 * 1. `SubagentNode.toolCallId`（来自 `_meta.toolCallId`，Agent 显式提供）优先；
 * 2. 启发式回填：父流内最近未关联的 `kind=other` 且 `rawInput.subagent_type` 非空工具调用，title/description 匹配优先；
 * 3. 均不命中 → null（该节点走树导航列表入口）。
 */
export function resolveSubagentAnchors(
  nodes: readonly SubagentNodeData[],
  candidates: readonly SubagentAnchorCandidate[],
): Map<string, SubagentAnchorCandidate | null> {
  const orderedNodes = sortSubagentNodes(nodes);
  const byToolCallId = new Map(candidates.map((candidate) => [candidate.toolCallId, candidate]));
  const claimed = new Set<string>();
  const result = new Map<string, SubagentAnchorCandidate | null>();

  // 1) 显式锚点优先
  for (const node of orderedNodes) {
    const candidate = node.toolCallId ? byToolCallId.get(node.toolCallId) : undefined;
    if (candidate && !claimed.has(candidate.toolCallId)) {
      claimed.add(candidate.toolCallId);
      result.set(node.subagentId, candidate);
    }
  }

  // 2) 启发式回填（最近未关联优先）
  for (const node of orderedNodes) {
    if (result.has(node.subagentId)) continue;
    const available = candidates.filter(
      (candidate) => candidate.heuristicEligible && !claimed.has(candidate.toolCallId),
    );
    if (available.length === 0) {
      result.set(node.subagentId, null);
      continue;
    }
    const matched = available.find((candidate) => candidateMatchesNode(candidate, node));
    const candidate = matched ?? available[available.length - 1];
    claimed.add(candidate.toolCallId);
    result.set(node.subagentId, candidate);
  }

  return result;
}

/** 把「子会话 → 锚点」映射反转为「分组键 → 子会话」，供 MessageList 渲染替换 */
export function indexAnchorsByGroupKey(
  anchors: ReadonlyMap<string, SubagentAnchorCandidate | null>,
): Map<string, string> {
  const byGroupKey = new Map<string, string>();
  for (const [subagentId, candidate] of anchors) {
    if (candidate) byGroupKey.set(candidate.groupKey, subagentId);
  }
  return byGroupKey;
}
