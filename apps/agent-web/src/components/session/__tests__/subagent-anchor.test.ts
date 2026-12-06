import { describe, expect, it } from 'vitest';
import type { SubagentNodeData } from '../../../graphql/types';
import { groupMessages } from '../group-messages';
import {
  collectSubagentAnchorCandidates,
  indexAnchorsByGroupKey,
  resolveSubagentAnchors,
} from '../subagent-anchor';

function node(overrides: Partial<SubagentNodeData> = {}): SubagentNodeData {
  return {
    id: `row-${overrides.subagentId ?? 'sub-1'}`,
    sessionId: 'sess-1',
    subagentId: 'sub-1',
    parentSubagentId: null,
    path: ['sub-1'],
    title: null,
    description: null,
    state: 'running',
    stopReason: null,
    cancelSupported: false,
    toolCallId: null,
    startedAt: '2026-12-06T10:00:00.000Z',
    endedAt: null,
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

function toolCallMessage(
  id: string,
  toolCallId: string,
  rawInput: Record<string, unknown>,
  overrides: { kind?: string; title?: string } = {},
) {
  return {
    id,
    sessionId: 'sess-1',
    direction: 'output',
    type: 'tool_call',
    content: JSON.stringify({
      sessionUpdate: 'tool_call',
      toolCallId,
      kind: overrides.kind ?? 'other',
      title: overrides.title,
      rawInput,
    }),
    metadata: null,
    createdAt: '2026-12-06T10:00:00.000Z',
  };
}

describe('subagent-anchor（T-SAGW5~7）', () => {
  it('收集候选：仅 kind=other 且有 subagent_type 的工具调用参与启发式回填', () => {
    const groups = groupMessages([
      toolCallMessage('m-1', 'tc-1', { subagent_type: 'explore', description: '探索代码' }),
      toolCallMessage('m-2', 'tc-2', { command: 'ls' }, { kind: 'execute' }),
    ]);
    const candidates = collectSubagentAnchorCandidates(groups);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({
      toolCallId: 'tc-1',
      groupKey: 'm-1',
      description: '探索代码',
      subagentType: 'explore',
      heuristicEligible: true,
    });
    expect(candidates[1].heuristicEligible).toBe(false);
  });

  it('一级：SubagentNode.toolCallId（_meta 显式锚点）优先，不受启发式匹配影响', () => {
    const groups = groupMessages([
      toolCallMessage('m-1', 'tc-1', { subagent_type: 'explore', description: '探索代码' }),
      toolCallMessage('m-2', 'tc-2', { subagent_type: 'review', description: '代码审查' }),
    ]);
    const nodes = [
      node({ subagentId: 'sub-1', title: '探索代码', toolCallId: 'tc-2' }),
      node({ subagentId: 'sub-2', title: '代码审查' }),
    ];
    const anchors = resolveSubagentAnchors(nodes, collectSubagentAnchorCandidates(groups));
    expect(anchors.get('sub-1')?.toolCallId).toBe('tc-2');
    // 已被显式锚点占用的 tc-2 不再回填给第二个节点
    expect(anchors.get('sub-2')?.toolCallId).toBe('tc-1');
    const byGroup = indexAnchorsByGroupKey(anchors);
    expect(byGroup.get('m-2')).toBe('sub-1');
    expect(byGroup.get('m-1')).toBe('sub-2');
  });

  it('二级：启发式回填 title/description 匹配优先，其次最近未关联', () => {
    const groups = groupMessages([
      toolCallMessage('m-1', 'tc-1', { subagent_type: 'explore', description: '很早的探索' }),
      toolCallMessage('m-2', 'tc-2', { subagent_type: 'review', description: '代码审查' }),
      toolCallMessage('m-3', 'tc-3', { subagent_type: 'review', description: '离线排查' }),
    ]);
    const nodes = [
      node({ subagentId: 'sub-1', title: '代码审查' }),
      node({ subagentId: 'sub-2', title: '完全未知任务' }),
    ];
    const anchors = resolveSubagentAnchors(nodes, collectSubagentAnchorCandidates(groups));
    // title 命中 tc-2，而不是按顺序拿 tc-1
    expect(anchors.get('sub-1')?.toolCallId).toBe('tc-2');
    // 无匹配取最近未关联（tc-3）
    expect(anchors.get('sub-2')?.toolCallId).toBe('tc-3');
  });

  it('三级：无可用锚点时为 null（走树导航入口），不伪造关联', () => {
    const groups = groupMessages([
      toolCallMessage('m-1', 'tc-1', { command: 'ls' }, { kind: 'execute' }),
    ]);
    const nodes = [node({ subagentId: 'sub-1', title: '探索代码' })];
    const anchors = resolveSubagentAnchors(nodes, collectSubagentAnchorCandidates(groups));
    expect(anchors.get('sub-1')).toBeNull();
    expect(indexAnchorsByGroupKey(anchors).size).toBe(0);
  });
});
