import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SubagentDrilldownPanel from '../SubagentDrilldownPanel';
import type { SubagentNodeData } from '../../../graphql/types';

const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));

vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => ({ query: queryMock }),
}));

vi.mock('../MessageList', () => ({
  default: ({
    messages,
    currentSubagentId,
  }: {
    messages: Array<{ id: string }>;
    currentSubagentId?: string | null;
  }) => (
    <div
      data-testid="message-list"
      data-current={currentSubagentId ?? 'main'}
      data-count={messages.length}
    />
  ),
}));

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

const nodes = [
  node({ subagentId: 'sub-1', title: '代码审查' }),
  node({
    subagentId: 'sub-2',
    parentSubagentId: 'sub-1',
    path: ['sub-1', 'sub-2'],
    title: '嵌套排查',
    state: 'idle',
    stopReason: 'cancelled',
  }),
];

describe('SubagentDrilldownPanel（T-SAGW8~10）', () => {
  beforeEach(() => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({
      data: {
        sessionMessages: [
          {
            id: 'msg-1',
            sessionId: 'sess-1',
            direction: 'output',
            type: 'text',
            content: '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hi"}}',
            metadata: null,
            subagentId: 'sub-1',
            subagentPath: ['sub-1'],
            createdAt: '2026-12-06T10:00:01.000Z',
          },
        ],
      },
    });
  });

  it('打开即按 subagentId 拉取只读消息流，渲染面包屑/树导航/只读视图', async () => {
    render(
      <SubagentDrilldownPanel
        sessionId="sess-1"
        nodes={nodes}
        open
        onOpenChange={vi.fn()}
        activeSubagentId="sub-1"
        onActiveChange={vi.fn()}
      />,
    );

    expect(screen.getByTestId('subagent-drilldown-panel')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-breadcrumb-sub-1')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-tree-node-sub-2')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-current-summary').textContent).toContain('执行中');

    await waitFor(() => {
      expect(queryMock).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: { sessionId: 'sess-1', subagentId: 'sub-1', limit: 25 },
        }),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('message-list').getAttribute('data-count')).toBe('1');
    });
    // 只读视图不提供发送输入
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('树导航可逐层钻取并刷新面包屑路径', () => {
    const onActiveChange = vi.fn();
    const { rerender } = render(
      <SubagentDrilldownPanel
        sessionId="sess-1"
        nodes={nodes}
        open
        onOpenChange={vi.fn()}
        activeSubagentId="sub-1"
        onActiveChange={onActiveChange}
      />,
    );

    fireEvent.click(screen.getByTestId('subagent-tree-node-sub-2'));
    expect(onActiveChange).toHaveBeenCalledWith('sub-2');

    rerender(
      <SubagentDrilldownPanel
        sessionId="sess-1"
        nodes={nodes}
        open
        onOpenChange={vi.fn()}
        activeSubagentId="sub-2"
        onActiveChange={onActiveChange}
      />,
    );
    expect(screen.getByTestId('subagent-breadcrumb-sub-1')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-breadcrumb-sub-2')).toBeInTheDocument();
    expect(screen.getByTestId('subagent-current-summary').textContent).toContain('已取消');
  });

  it('实时 SSE 子会话消息与历史消息按 id 去重合并', async () => {
    render(
      <SubagentDrilldownPanel
        sessionId="sess-1"
        nodes={nodes}
        open
        onOpenChange={vi.fn()}
        activeSubagentId="sub-1"
        onActiveChange={vi.fn()}
        liveMessages={{
          'sub-1': [
            {
              id: 'msg-1',
              sessionId: 'sess-1',
              direction: 'output',
              type: 'text',
              content: 'live-1',
              metadata: null,
              subagentId: 'sub-1',
              createdAt: '2026-12-06T10:00:01.000Z',
            },
            {
              id: 'msg-2',
              sessionId: 'sess-1',
              direction: 'output',
              type: 'text',
              content: 'live-2',
              metadata: null,
              subagentId: 'sub-1',
              createdAt: '2026-12-06T10:00:02.000Z',
            },
          ],
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('message-list').getAttribute('data-count')).toBe('2');
    });
  });
});
