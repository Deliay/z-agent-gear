import { describe, expect, it } from 'vitest';
import type { SubagentNodeData } from '../../../graphql/types';
import {
  deriveSubagentLineage,
  formatSubagentDuration,
  getSubagentChildren,
  getSubagentDisplayName,
  getSubagentDisplayState,
  getSubagentOrdinalMap,
  getSubagentPathNodes,
  sortSubagentNodes,
} from '../subagent-state';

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

describe('subagent-state（T-SAGW1~4）', () => {
  it('五态词表：running / requires_action / idle+stopReason 逐字映射', () => {
    expect(getSubagentDisplayState(node({ state: 'running' }))).toBe('running');
    expect(getSubagentDisplayState(node({ state: 'requires_action' }))).toBe('requires_action');
    expect(getSubagentDisplayState(node({ state: 'idle', stopReason: 'end_turn' }))).toBe('completed');
    expect(getSubagentDisplayState(node({ state: 'idle', stopReason: 'cancelled' }))).toBe('cancelled');
    expect(getSubagentDisplayState(node({ state: 'idle', stopReason: 'canceled' }))).toBe('cancelled');
    expect(getSubagentDisplayState(node({ state: 'idle', stopReason: 'error' }))).toBe('failed');
    expect(getSubagentDisplayState(node({ state: 'idle', stopReason: 'max_tokens' }))).toBe('failed');
    // 乱序占位节点（state 为空）不得渲染为空白状态
    expect(getSubagentDisplayState(node({ state: null }))).toBe('running');
  });

  it('兜底命名：title 缺失/空白时「子会话 #n」，有 title 时原样展示', () => {
    expect(getSubagentDisplayName(node({ title: null }), 3)).toBe('子会话 #3');
    expect(getSubagentDisplayName(node({ title: '   ' }), 2)).toBe('子会话 #2');
    expect(getSubagentDisplayName(node({ title: '  代码审查  ' }), 1)).toBe('代码审查');
  });

  it('耗时展示：秒 / 分秒 / 小时分，非法时间返回空串', () => {
    expect(formatSubagentDuration('2026-12-06T10:00:00.000Z', '2026-12-06T10:00:03.000Z')).toBe('3 秒');
    expect(formatSubagentDuration('2026-12-06T10:00:00.000Z', '2026-12-06T10:01:05.000Z')).toBe('1 分 5 秒');
    expect(formatSubagentDuration('2026-12-06T10:00:00.000Z', '2026-12-06T11:05:00.000Z')).toBe('1 小时 5 分');
    expect(formatSubagentDuration(null, null)).toBe('');
    expect(formatSubagentDuration('not-a-date', null)).toBe('');
  });

  it('树排序与 1-based 编号按 path：父 → 子 → 叶，兄弟稳定', () => {
    const nodes = [
      node({ subagentId: 'b-child', path: ['a', 'b-child'], parentSubagentId: 'a' }),
      node({ subagentId: 'a', path: ['a'] }),
      node({ subagentId: 'b-leaf', path: ['a', 'b-child', 'b-leaf'], parentSubagentId: 'b-child' }),
      node({ subagentId: 'z', path: ['z'] }),
    ];
    expect(sortSubagentNodes(nodes).map((item) => item.subagentId)).toEqual([
      'a',
      'b-child',
      'b-leaf',
      'z',
    ]);
    const ordinals = getSubagentOrdinalMap(nodes);
    expect(ordinals.get('a')).toBe(1);
    expect(ordinals.get('b-child')).toBe(2);
    expect(ordinals.get('b-leaf')).toBe(3);
    expect(ordinals.get('z')).toBe(4);
  });

  it('同层兄弟按 startedAt 派发顺序排序（不按 subagentId 字典序错位），并同步兜底编号', () => {
    const nodes = [
      // 字典序 a 在前，但实际后派发；应以后派发的 startedAt 决定顺序
      node({ subagentId: 'a-second', path: ['a-second'], startedAt: '2026-12-06T10:00:05.000Z' }),
      node({ subagentId: 'z-first', path: ['z-first'], startedAt: '2026-12-06T10:00:01.000Z' }),
      node({
        subagentId: 'child-b',
        parentSubagentId: 'z-first',
        path: ['z-first', 'child-b'],
        startedAt: '2026-12-06T10:00:03.000Z',
      }),
      node({
        subagentId: 'child-a',
        parentSubagentId: 'z-first',
        path: ['z-first', 'child-a'],
        startedAt: '2026-12-06T10:00:02.000Z',
      }),
    ];
    expect(sortSubagentNodes(nodes).map((item) => item.subagentId)).toEqual([
      'z-first',
      'child-a',
      'child-b',
      'a-second',
    ]);
    const ordinals = getSubagentOrdinalMap(nodes);
    expect(ordinals.get('z-first')).toBe(1);
    expect(ordinals.get('child-a')).toBe(2);
    expect(ordinals.get('child-b')).toBe(3);
    expect(ordinals.get('a-second')).toBe(4);
  });

  it('祖先链「执行中」脉络：任一后代非终态则祖先命中，终态后代不联动', () => {
    const runningTree = [
      node({ subagentId: 'a', state: 'idle', stopReason: 'end_turn', path: ['a'] }),
      node({ subagentId: 'b', parentSubagentId: 'a', state: 'running', path: ['a', 'b'] }),
      node({ subagentId: 'c', parentSubagentId: 'b', state: 'requires_action', path: ['a', 'b', 'c'] }),
    ];
    expect([...deriveSubagentLineage(runningTree)]).toEqual(expect.arrayContaining(['a', 'b']));

    const terminalTree = runningTree.map((item) =>
      item.subagentId === 'b' || item.subagentId === 'c'
        ? { ...item, state: 'idle' as const, stopReason: 'end_turn' }
        : item,
    );
    expect(deriveSubagentLineage(terminalTree).size).toBe(0);
  });

  it('直接子节点过滤与层级路径节点解析', () => {
    const nodes = [
      node({ subagentId: 'a' }),
      node({ subagentId: 'b', parentSubagentId: 'a', path: ['a', 'b'] }),
      node({ subagentId: 'c', parentSubagentId: 'a', path: ['a', 'c'] }),
    ];
    expect(getSubagentChildren(nodes, null).map((item) => item.subagentId)).toEqual(['a']);
    expect(getSubagentChildren(nodes, 'a').map((item) => item.subagentId)).toEqual(['b', 'c']);
    expect(getSubagentPathNodes(nodes, ['a', 'c', 'missing']).map((item) => item.subagentId)).toEqual([
      'a',
      'c',
    ]);
  });
});
