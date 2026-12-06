import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import MessageList from '../MessageList';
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

function subAgentToolMessage() {
  return {
    id: 'msg-tc',
    sessionId: 'sess-1',
    direction: 'output',
    type: 'tool_call',
    content: JSON.stringify({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      kind: 'other',
      title: '子代理：代码审查',
      rawInput: {
        subagent_type: 'review',
        description: '检查登录流程',
        prompt: '请审查登录流程',
      },
    }),
    metadata: null,
    createdAt: '2026-12-06T10:00:00.000Z',
  };
}

/** kind=other 但无 subagent_type：group-messages 判定为 tool_call，仍可能带 _meta.toolCallId 显式锚点 */
function derivedToolMessage() {
  return {
    id: 'msg-derived-tc',
    sessionId: 'sess-1',
    direction: 'output',
    type: 'tool_call',
    content: JSON.stringify({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-derived',
      kind: 'other',
      title: '派生工具调用',
      rawInput: { args: 'no-subagent-type' },
    }),
    metadata: null,
    createdAt: '2026-12-06T10:00:00.000Z',
  };
}

/** kind=read 分组同样可能承载显式锚点 */
function derivedReadMessage() {
  return {
    id: 'msg-derived-read',
    sessionId: 'sess-1',
    direction: 'output',
    type: 'tool_call',
    content: JSON.stringify({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-read',
      kind: 'read',
      title: '读取文件',
      rawInput: { path: '/tmp/a.ts' },
    }),
    metadata: null,
    createdAt: '2026-12-06T10:00:02.000Z',
  };
}

function textMessage() {
  return {
    id: 'msg-text',
    sessionId: 'sess-1',
    direction: 'output',
    type: 'text',
    content: JSON.stringify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '主对话消息' },
    }),
    metadata: null,
    createdAt: '2026-12-06T10:00:01.000Z',
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe('MessageList 原生子会话路由（T-SAGW5~7）', () => {
  it('有原生节点且锚点命中：以 SubagentAnchorCard 替换启发式 SubAgentCard', () => {
    const onDrilldown = vi.fn();
    render(
      <MessageList
        messages={[subAgentToolMessage()]}
        subagentNodes={[node()]}
        onSubagentDrilldown={onDrilldown}
      />,
    );
    expect(screen.getByTestId('subagent-anchor-sub-1')).toBeInTheDocument();
    expect(screen.queryByText(/子 Agent：/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /查看子会话/ }));
    expect(onDrilldown).toHaveBeenCalledWith('sub-1');
  });

  it('显式锚点命中 tool_call / read 分组时仍渲染锚点卡片，不因分组类型丢失子会话', () => {
    const onOpenTree = vi.fn();
    render(
      <MessageList
        messages={[derivedToolMessage(), derivedReadMessage()]}
        subagentNodes={[
          node({ subagentId: 'sub-derived', toolCallId: 'tc-derived', title: '派生工具子会话' }),
          node({ subagentId: 'sub-read', toolCallId: 'tc-read', title: '读取子会话' }),
        ]}
        onOpenSubagentTree={onOpenTree}
      />,
    );
    // 两种非 sub_agent 分组都必须被锚点卡片替换
    expect(screen.getByTestId('subagent-anchor-sub-derived')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-anchor-sub-read')).toBeInTheDocument();
    // 两个节点都真正渲染了锚点 → 不应再出现树入口兜底
    expect(screen.queryByTestId('subagent-tree-entry')).toBeNull();
  });

  it('有原生节点但无锚点：不混用启发式卡片，展示树面板入口', () => {
    const onOpenTree = vi.fn();
    render(
      <MessageList
        messages={[textMessage()]}
        subagentNodes={[node({ toolCallId: null, title: '无法定位锚点的子会话' })]}
        onOpenSubagentTree={onOpenTree}
      />,
    );
    expect(screen.queryByText(/子 Agent：/)).toBeNull();
    fireEvent.click(screen.getByTestId('subagent-tree-entry').querySelector('button')!);
    expect(onOpenTree).toHaveBeenCalled();
  });

  it('无原生节点：启发式 SubAgentCard 逐字降级（文案零回归）', () => {
    render(<MessageList messages={[subAgentToolMessage()]} />);
    expect(screen.getByText('提示词')).toBeInTheDocument();
    expect(screen.getByText('请审查登录流程')).toBeInTheDocument();
    expect(screen.getByTestId('raw-section-输入')).toBeInTheDocument();
    expect(screen.queryByTestId('subagent-anchor-sub-1')).toBeNull();
  });
});
