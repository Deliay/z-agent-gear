import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PlanCard from '../PlanCard';
import PlanFloatingCard from '../PlanFloatingCard';
import type { SessionPlanData } from '../../../graphql/types';

function itemsPlan(
  planId: string,
  entries: Array<{ content: string; status: string; priority?: string }>,
  updatedAt = '2026-01-01T00:00:00Z',
): SessionPlanData {
  return {
    planId,
    planType: 'ITEMS',
    entries: entries.map((entry) => ({ priority: 'medium', ...entry })),
    content: null,
    path: null,
    updatedAt,
  };
}

const markdownPlan: SessionPlanData = {
  planId: 'roadmap',
  planType: 'MARKDOWN',
  entries: [],
  content: '# 迁移路线\n\n1. 契约先行\n2. 实现落地',
  path: '/repo/docs/plan.md',
  updatedAt: '2026-01-02T00:00:00Z',
};

const unknownPlan: SessionPlanData = {
  planId: 'future',
  planType: 'UNKNOWN',
  entries: [],
  content: null,
  path: null,
  updatedAt: '2026-01-03T00:00:00Z',
};

describe('PlanCard（单计划卡片）', () => {
  it('T-SXPW1 完成条目删除线 + 状态文案', () => {
    render(<PlanCard defaultCollapsed={false} plan={itemsPlan('default', [
      { content: 'done task', status: 'completed' },
      { content: 'todo task', status: 'pending' },
    ])} />);

    expect(screen.getByText('done task').className).toContain('line-through');
    expect(screen.getByText('todo task').className).not.toContain('line-through');
    expect(screen.getByText('已完成')).toBeDefined();
    expect(screen.getByText('待处理')).toBeDefined();
    expect(screen.getByText('计划')).toBeDefined();
  });

  it('T-SXPW1b 全部完成摘要', () => {
    render(<PlanCard plan={itemsPlan('default', [
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'completed' },
    ])} />);

    expect(screen.getByText('全部完成')).toBeDefined();
  });

  it('T-SXPW1c 部分完成摘要 x/y', () => {
    render(<PlanCard plan={itemsPlan('default', [
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'in_progress' },
      { content: 'c', status: 'pending' },
    ])} />);

    expect(screen.getByText('1/3')).toBeDefined();
  });

  it('T-SXPW1d 未开始摘要 N 项任务', () => {
    render(<PlanCard plan={itemsPlan('default', [
      { content: 'a', status: 'pending' },
      { content: 'b', status: 'pending' },
    ])} />);

    expect(screen.getByText('2 项任务')).toBeDefined();
  });

  it('T-SXPW1e 非默认计划标题携带 planId', () => {
    render(<PlanCard defaultCollapsed={false} plan={itemsPlan('phase-2', [{ content: 'a', status: 'pending' }])} />);

    expect(screen.getByText('计划 · phase-2')).toBeDefined();
  });

  it('T-SXPW2 markdown 计划渲染正文与路径', () => {
    render(<PlanCard defaultCollapsed={false} plan={markdownPlan} />);

    expect(screen.getByTestId('plan-markdown')).toBeDefined();
    expect(screen.getByText('迁移路线')).toBeDefined();
    expect(screen.getByText('/repo/docs/plan.md')).toBeDefined();
  });

  it('T-SXPW3 unknown 计划降级展示，不输出原始数据', () => {
    render(<PlanCard defaultCollapsed={false} plan={unknownPlan} />);

    expect(screen.getByText('未知计划')).toBeDefined();
    expect(screen.getByTestId('plan-unknown')).toBeDefined();
    expect(screen.queryByText(/planType/)).toBeNull();
  });
});

describe('PlanFloatingCard（吸顶多计划摘要）', () => {
  it('T-SXPW4 单计划摘要与卡片口径一致', () => {
    render(<PlanFloatingCard plans={[itemsPlan('default', [
      { content: 'a', status: 'completed' },
      { content: 'b', status: 'pending' },
    ])]} />);

    expect(screen.getByText('1/2')).toBeDefined();

    fireEvent.click(screen.getByText('计划'));
    expect(screen.getByText('a').className).toContain('line-through');
    expect(screen.getByText('已完成')).toBeDefined();
    expect(screen.getByText('待处理')).toBeDefined();
  });

  it('T-SXPW5 多计划可在吸顶摘要切换，互不覆盖', () => {
    const plans = [
      itemsPlan('default', [
        { content: '默认计划任务', status: 'pending' },
        { content: '默认第二项', status: 'pending' },
      ], '2026-01-02T00:00:00Z'),
      itemsPlan('hotfix', [
        { content: '热修任务', status: 'completed' },
      ], '2026-01-01T00:00:00Z'),
    ];

    render(<PlanFloatingCard plans={plans} />);

    // 默认展示首个计划
    expect(screen.getByText('计划（2）')).toBeDefined();
    expect(screen.getByText(/2 项任务/)).toBeDefined();

    // 切换到 hotfix 计划：摘要与条目同步切换
    fireEvent.change(screen.getByLabelText('切换计划'), { target: { value: 'hotfix' } });
    expect(screen.getByText(/全部完成/)).toBeDefined();

    fireEvent.click(screen.getByText('计划（2）'));
    expect(screen.getByText('热修任务')).toBeDefined();
    expect(screen.queryByText('默认计划任务')).toBeNull();
  });

  it('T-SXPW6 计划移除后吸顶卡平滑收敛（无残留）', () => {
    const plans = [
      itemsPlan('default', [{ content: '保留任务', status: 'pending' }]),
      itemsPlan('removed', [{ content: '将被移除', status: 'pending' }]),
    ];
    const { rerender } = render(<PlanFloatingCard plans={plans} />);

    fireEvent.change(screen.getByLabelText('切换计划'), { target: { value: 'removed' } });
    expect(screen.getByText(/1 项任务/)).toBeDefined();

    rerender(<PlanFloatingCard plans={[plans[0]]} />);
    expect(screen.queryByLabelText('切换计划')).toBeNull();
    expect(screen.queryByText('计划（2）')).toBeNull();
    expect(screen.getByText('计划')).toBeDefined();
  });

  it('T-SXPW7 无计划时不渲染吸顶卡', () => {
    const { container } = render(<PlanFloatingCard plans={[]} />);
    expect(container.firstChild).toBeNull();
  });
});
