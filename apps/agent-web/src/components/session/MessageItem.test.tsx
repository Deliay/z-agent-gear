import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import MessageItem from './MessageItem';

describe('MessageItem', () => {
  const userMessage = {
    id: '1',
    sessionId: 'sess-1',
    direction: 'input',
    type: 'text',
    content: 'Hello Agent',
    metadata: null,
    createdAt: '2026-05-19T10:00:00.000Z',
  };

  const agentMessage = {
    id: '2',
    sessionId: 'sess-1',
    direction: 'output',
    type: 'text',
    content: 'Hello User',
    metadata: null,
    createdAt: '2026-05-19T10:00:01.000Z',
  };

  it('should render user message aligned right with blue style', () => {
    render(<MessageItem message={userMessage} />);
    const msg = screen.getByText('Hello Agent');
    expect(msg).toBeDefined();
    expect(msg.closest('.flex')?.className).toContain('justify-end');
  });

  it('should break long unbroken user text instead of stretching the container', () => {
    render(<MessageItem message={{ ...userMessage, content: 'x'.repeat(500) }} />);
    const msg = screen.getByText('x'.repeat(500));
    expect(msg.className).toContain('whitespace-pre-wrap');
    expect(msg.className).toContain('break-all');
  });

  it('should render agent message aligned left with white style', () => {
    render(<MessageItem message={agentMessage} />);
    const msg = screen.getByText('Hello User');
    expect(msg).toBeDefined();
    expect(msg.closest('.flex')?.className).toContain('justify-start');
  });

  it('should show type label for tool_call messages', () => {
    const toolCall = { ...agentMessage, type: 'tool_call', content: 'search("test")' };
    render(<MessageItem message={toolCall} />);
    expect(screen.getByText('工具调用')).toBeDefined();
  });

  it('should show type label for error messages', () => {
    const error = { ...agentMessage, type: 'error', content: 'Something failed' };
    render(<MessageItem message={error} />);
    expect(screen.getByText('错误')).toBeDefined();
  });

  it('should render markdown in agent messages', () => {
    const md = { ...agentMessage, content: '**bold text** and `inline code`' };
    render(<MessageItem message={md} />);
    expect(screen.getByText('bold text')).toBeDefined();
    expect(screen.getByText('inline code')).toBeDefined();
  });

  it('should render code blocks with syntax highlighting', () => {
    const code = {
      ...agentMessage,
      content: '```javascript\nconst x = 1;\n```',
    };
    const { container } = render(<MessageItem message={code} />);
    expect(container.querySelector('pre')).toBeDefined();
  });

  it('should render plain text for user messages without markdown', () => {
    render(<MessageItem message={userMessage} />);
    expect(screen.getByText('Hello Agent')).toBeDefined();
  });

  it('should display formatted timestamp with muted-foreground contrast', () => {
    render(<MessageItem message={userMessage} />);
    const timeEl = screen.getByText(/\d{1,2}:\d{2}/);
    expect(timeEl).toBeDefined();
    expect(timeEl.className).toContain('text-muted-foreground');
    expect(timeEl.className).not.toContain('text-primary-foreground/70');
  });

  it('should show copy actions for agent messages only', () => {
    const agent = render(<MessageItem message={agentMessage} />);
    expect(screen.getByRole('button', { name: '复制 Markdown' })).toBeDefined();
    expect(screen.getByRole('button', { name: '复制纯文本' })).toBeDefined();
    agent.unmount();

    render(<MessageItem message={userMessage} />);
    expect(screen.queryByRole('button', { name: '复制 Markdown' })).toBeNull();
  });

  it('should copy plain text derived from markdown without code-block chrome (R-13)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(<MessageItem message={{ ...agentMessage, content: '```typescript\nconst a = 1;\n```' }} />);
    fireEvent.click(screen.getByRole('button', { name: '复制纯文本' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('const a = 1;'));
    expect(writeText.mock.calls[0][0]).not.toContain('typescript');
  });

  it('should not show copy actions for non-text messages (M-12)', () => {
    render(<MessageItem message={{ ...agentMessage, type: 'tool_call', content: 'search("x")' }} />);

    expect(screen.queryByRole('button', { name: '复制 Markdown' })).toBeNull();
    expect(screen.queryByRole('button', { name: '复制纯文本' })).toBeNull();
  });
});

describe('MessageItem 交接上下文（T-HOFW2）', () => {
  it('metadata.handoffContext=true 的输入消息渲染为折叠卡片，不渲染普通用户气泡', () => {
    const handoffMessage = {
      id: 'handoff-1',
      sessionId: 'sess-1',
      direction: 'input',
      type: 'text',
      content: {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: '## 1. 交接说明与任务目标\n继续完成迁移脚本' },
      },
      metadata: JSON.stringify({ handoffContext: true }),
      createdAt: '2026-12-10T00:00:00.000Z',
    };

    render(<MessageItem message={handoffMessage} />);

    expect(screen.getByTestId('handoff-context-card')).toBeInTheDocument();
    expect(screen.queryByTestId('message-bubble')).not.toBeInTheDocument();
    expect(screen.queryByText('交接说明与任务目标')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /交接上下文/ }));
    expect(screen.getByTestId('handoff-context-content')).toHaveTextContent('继续完成迁移脚本');
  });

  it('普通输入消息即使带其它 metadata 也不走交接卡片', () => {
    render(
      <MessageItem
        message={{
          id: 'normal-1',
          sessionId: 'sess-1',
          direction: 'input',
          type: 'text',
          content: '普通消息',
          metadata: JSON.stringify({ parts: [] }),
          createdAt: '2026-12-10T00:00:00.000Z',
        }}
      />,
    );

    expect(screen.queryByTestId('handoff-context-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('message-bubble')).toHaveAttribute('data-direction', 'user');
  });
});

describe('MessageItem 实时元信息与多模态片段', () => {
  const agentMessage = {
    id: '2',
    sessionId: 'sess-1',
    direction: 'output',
    type: 'text',
    content: 'Hello User',
    metadata: null,
    createdAt: '2026-05-19T10:00:01.000Z',
  };

  it('T-TITLE3 历史遗留 session_info_update 优雅降级，不渲染原始 JSON', () => {
    const { container } = render(
      <MessageItem
        message={{
          ...agentMessage,
          content: JSON.stringify({ sessionUpdate: 'session_info_update', title: '新标题' }),
        }}
      />,
    );
    expect(screen.getByTestId('session-info-update')).toBeDefined();
    expect(container.textContent).not.toContain('sessionUpdate');
    expect(container.textContent).not.toContain('新标题');
  });

  it('T-CHUNK1 segments 渲染非文本内容块并保留文本片段', () => {
    const { container } = render(
      <MessageItem
        message={agentMessage}
        segments={[
          { type: 'text', text: 'caption' },
          { type: 'content', block: { type: 'image', data: 'IMG', mimeType: 'image/png' } },
        ]}
      />,
    );
    expect(screen.getByText('caption')).toBeDefined();
    expect(container.querySelector('img')).not.toBeNull();
  });
});

describe('MessageItem 纯非文本内容块', () => {
  it('T-CHUNK1 无文本片段时不渲染复制操作条', () => {
    render(
      <MessageItem
        message={{
          id: '3',
          sessionId: 'sess-1',
          direction: 'output',
          type: 'text',
          content: '',
          metadata: null,
          createdAt: '2026-05-19T10:00:02.000Z',
        }}
        segments={[{ type: 'content', block: { type: 'image', data: 'IMG', mimeType: 'image/png' } }]}
      />,
    );
    expect(screen.queryByRole('button', { name: '复制 Markdown' })).toBeNull();
    expect(screen.queryByRole('button', { name: '复制纯文本' })).toBeNull();
  });
});

describe('MessageItem 轮次快照回滚入口（#721）', () => {
  const userMessage = {
    id: 'u-1',
    sessionId: 'sess-1',
    direction: 'input',
    type: 'text',
    content: '把按钮改成蓝色',
    metadata: null,
    createdAt: '2026-12-08T10:00:00.000Z',
  };

  it('T-CKW1 用户消息带 checkpointId 时展示「回滚到此轮次」入口', () => {
    const onRevertTurn = vi.fn();
    render(
      <MessageItem
        message={{ ...userMessage, checkpointId: 'ck-1' }}
        onRevertTurn={onRevertTurn}
      />,
    );

    fireEvent.click(screen.getByTestId('message-revert-turn'));
    expect(onRevertTurn).toHaveBeenCalledWith(expect.objectContaining({ id: 'u-1', checkpointId: 'ck-1' }));
  });

  it('T-CKW1 无快照的历史消息与助手消息零入口', () => {
    const onRevertTurn = vi.fn();
    const { rerender } = render(<MessageItem message={userMessage} onRevertTurn={onRevertTurn} />);
    expect(screen.queryByTestId('message-revert-turn')).toBeNull();

    rerender(
      <MessageItem
        message={{ ...userMessage, id: 'a-1', direction: 'output', checkpointId: 'ck-1' }}
        onRevertTurn={onRevertTurn}
      />,
    );
    expect(screen.queryByTestId('message-revert-turn')).toBeNull();
  });
});
