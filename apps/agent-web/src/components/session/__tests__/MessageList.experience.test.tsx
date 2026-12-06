import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import MessageList from '../MessageList';
import { groupMessages, type AcpMessage } from '../group-messages';
import type { SessionPlanData } from '../../../graphql/types';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

function message(id: string, content: Record<string, unknown>, createdAt = '2026-01-01T00:00:00Z'): AcpMessage {
  return {
    id,
    sessionId: 'session-1',
    direction: 'output',
    type: 'text',
    content,
    metadata: null,
    createdAt,
  };
}

const defaultPlan: SessionPlanData = {
  planId: 'default',
  planType: 'ITEMS',
  entries: [
    { content: '刷新直读计划任务', priority: 'high', status: 'in_progress' },
  ],
  content: null,
  path: null,
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('groupMessages - 计划/压缩/通知分派', () => {
  it('T-SXPW-GRP1 历史 plan 消息不进入分组（零迁移零渲染）', () => {
    const groups = groupMessages([
      message('1', { sessionUpdate: 'plan', entries: [{ content: '历史计划', status: 'pending', priority: 'medium' }] }),
      message('2', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '回复' }, messageId: 'm-1' }),
    ]);

    expect(groups.map((group) => group.type)).toEqual(['agent_message']);
  });

  it('T-SXPW-GRP2 compaction 按稳定键归并为一张卡', () => {
    const groups = groupMessages([
      message('1', { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'in_progress', messageId: 'compaction:cmp-1' }),
      message('2', { sessionUpdate: 'compaction_summary_chunk', compactionId: 'cmp-1', messageId: 'compaction:cmp-1' }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].type).toBe('compaction');
    expect(groups[0].messages).toHaveLength(2);
  });

  it('T-SXPW-GRP3 通知追加式一条一卡，不合并', () => {
    const groups = groupMessages([
      message('1', { sessionUpdate: 'notice', severity: 'info', title: '通知一' }),
      message('2', { sessionUpdate: 'notice', severity: 'warning', title: '通知二' }),
    ]);

    expect(groups.map((group) => group.type)).toEqual(['notice', 'notice']);
    expect(groups).toHaveLength(2);
  });
});

describe('MessageList - 计划区与系统事件卡片', () => {
  it('T-SXPW-ML1 计划区由 Session.plans 驱动，刷新后无历史消息也直接显示', () => {
    render(<MessageList messages={[]} plans={[defaultPlan]} />);

    expect(screen.getByTestId('session-plan-area')).toBeDefined();
    expect(screen.getAllByText('刷新直读计划任务').length).toBeGreaterThan(0);
  });

  it('T-SXPW-ML2 历史 plan 消息不渲染（即使没有 Session.plans）', () => {
    render(
      <MessageList
        messages={[message('1', { sessionUpdate: 'plan', entries: [{ content: '历史计划条目', status: 'pending', priority: 'medium' }] })]}
        plans={[]}
      />,
    );

    expect(screen.queryByText('历史计划条目')).toBeNull();
    expect(screen.queryByTestId('session-plan-area')).toBeNull();
  });

  it('T-SXPW-ML3 压缩与通知按消息流位置渲染专属卡片', () => {
    render(
      <MessageList
        messages={[
          message('1', {
            sessionUpdate: 'compaction_update',
            compactionId: 'cmp-1',
            status: 'completed',
            summary: [{ type: 'text', text: '压缩摘要正文' }],
            messageId: 'compaction:cmp-1',
          }),
          message('2', { sessionUpdate: 'notice', severity: 'warning', title: '配额提醒', description: '即将用尽' }),
        ]}
      />,
    );

    expect(screen.getByTestId('compaction-card').getAttribute('data-status')).toBe('completed');
    expect(screen.getByTestId('notice-card').getAttribute('data-level')).toBe('warning');
    expect(screen.getByText('配额提醒')).toBeDefined();
  });
});
