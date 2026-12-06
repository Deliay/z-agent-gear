import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SubagentTreeNav from '../SubagentTreeNav';
import type { SubagentNodeData } from '../../../graphql/types';

function node(overrides: Partial<SubagentNodeData> = {}): SubagentNodeData {
  return {
    id: 'row-1',
    sessionId: 'sess-1',
    subagentId: 'sub-1',
    parentSubagentId: null,
    path: ['sub-1'],
    title: null,
    description: null,
    state: 'idle',
    stopReason: 'end_turn',
    cancelSupported: false,
    toolCallId: null,
    startedAt: '2026-12-06T10:00:00.000Z',
    endedAt: '2026-12-06T10:00:02.000Z',
    updatedAt: '2026-12-06T10:00:02.000Z',
    ...overrides,
  };
}

describe('SubagentTreeNav（T-SAGW3/W8）', () => {
  it('按 path 排序展示完整树、层级缩进、状态徽标与兜底名称', () => {
    const nodes = [
      node({ subagentId: 'child', parentSubagentId: 'root', path: ['root', 'child'], title: '子任务', state: 'running', endedAt: null }),
      node({ subagentId: 'root', path: ['root'], title: '主任务' }),
    ];
    render(<SubagentTreeNav nodes={nodes} currentSubagentId="child" onSelect={vi.fn()} />);
    const root = screen.getByTestId('subagent-tree-node-root');
    const child = screen.getByTestId('subagent-tree-node-child');
    expect(root.getAttribute('data-depth')).toBe('0');
    expect(child.getAttribute('data-depth')).toBe('1');
    expect(child.getAttribute('aria-current')).toBe('true');
    expect(root.textContent).toContain('主任务');
    expect(child.textContent).toContain('执行中');
    // 子节点执行中 → 祖先展示「下级执行中」脉络
    expect(screen.getByTestId('subagent-tree-lineage-root').textContent).toContain('下级执行中');
  });

  it('无 title 节点兜底「子会话 #n」并可点击切换任意层级', () => {
    const onSelect = vi.fn();
    const nodes = [
      node({ subagentId: 'a', path: ['a'] }),
      node({ subagentId: 'b', parentSubagentId: 'a', path: ['a', 'b'], state: 'idle', stopReason: 'cancelled' }),
    ];
    render(<SubagentTreeNav nodes={nodes} currentSubagentId="a" onSelect={onSelect} />);
    expect(screen.getByTestId('subagent-tree-node-a').textContent).toContain('子会话 #1');
    expect(screen.getByTestId('subagent-tree-node-b').textContent).toContain('子会话 #2');
    expect(screen.getByTestId('subagent-tree-node-b').textContent).toContain('已取消');
    fireEvent.click(screen.getByTestId('subagent-tree-node-b'));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('空树展示空态', () => {
    render(<SubagentTreeNav nodes={[]} currentSubagentId={null} onSelect={vi.fn()} />);
    expect(screen.getByTestId('subagent-tree-empty')).toBeInTheDocument();
  });
});
