import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import SubagentAnchorCard from '../SubagentAnchorCard';
import type { SubagentNodeData } from '../../../graphql/types';

function node(overrides: Partial<SubagentNodeData> = {}): SubagentNodeData {
  return {
    id: 'row-1',
    sessionId: 'sess-1',
    subagentId: 'sub-1',
    parentSubagentId: null,
    path: ['sub-1'],
    title: '代码审查',
    description: '检查登录流程',
    state: 'running',
    stopReason: null,
    cancelSupported: false,
    toolCallId: 'tc-1',
    startedAt: '2026-12-06T10:00:00.000Z',
    endedAt: null,
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

describe('SubagentAnchorCard（T-SAGW1/W5）', () => {
  it('展示名称、实时状态、耗时与钻取入口', () => {
    const onDrilldown = vi.fn();
    render(
      <SubagentAnchorCard
        node={node({ endedAt: '2026-12-06T10:00:05.000Z' })}
        ordinal={2}
        onDrilldown={onDrilldown}
      />,
    );
    expect(screen.getByText('代码审查')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-anchor-status').textContent).toBe('执行中');
    expect(screen.getByTestId('subagent-anchor-duration').textContent).toContain('5 秒');
    fireEvent.click(screen.getByRole('button', { name: /查看子会话/ }));
    expect(onDrilldown).toHaveBeenCalledWith('sub-1');
  });

  it('无 title 时兜底「子会话 #n」；失败状态按 stopReason 区分', () => {
    render(
      <SubagentAnchorCard
        node={node({ title: null, state: 'idle', stopReason: 'error' })}
        ordinal={7}
      />,
    );
    expect(screen.getByText('子会话 #7')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-anchor-status').textContent).toBe('失败');
  });

  it('后代执行中时展示祖先链脉络标记', () => {
    render(<SubagentAnchorCard node={node({ state: 'idle', stopReason: 'end_turn' })} ordinal={1} lineageActive />);
    expect(screen.getByTestId('subagent-anchor-lineage').textContent).toContain('下级执行中');
  });
});
