import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MessageList from '../MessageList';
import type { AcpMessage } from '../group-messages';
import { TerminalStreamContext, type TerminalStreamContextValue } from '../terminal-stream-context';
import type { SessionInteractionData, SessionTerminalData } from '../../../graphql/types';

vi.mock('@apollo/client/react', () => ({
  useMutation: vi.fn(() => [vi.fn().mockResolvedValue({})]),
}));

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

function makeMessage(
  id: string,
  direction: 'input' | 'output',
  content: Record<string, unknown>,
  overrides: Partial<AcpMessage> = {},
): AcpMessage {
  return {
    id,
    sessionId: 'session-1',
    direction,
    type: 'text',
    content,
    metadata: null,
    createdAt: '2026-12-08T10:00:00.000Z',
    ...overrides,
  };
}

const userText = (text: string) => ({ sessionUpdate: 'user_message', content: { type: 'text', text } });
const agentText = (text: string) => ({ sessionUpdate: 'agent_message', content: { type: 'text', text } });
const notice = (title: string) => ({ sessionUpdate: 'notice', severity: 'info', title });

describe('MessageList 已回滚消息折叠（#721）', () => {
  it('T-CKW2 连续 reverted 消息折叠为「已回滚 N 条消息」，含目标轮次 input', () => {
    const messages = [
      makeMessage('u-1', 'input', userText('第一轮需求'), {
        checkpointId: 'ck-1',
        reverted: true,
        createdAt: '2026-12-08T10:00:00.000Z',
      }),
      makeMessage('a-1', 'output', agentText('第一轮回复'), {
        reverted: true,
        createdAt: '2026-12-08T10:00:01.000Z',
      }),
      makeMessage('n-1', 'output', notice('已回滚到第 1 轮'), {
        createdAt: '2026-12-08T10:00:02.000Z',
      }),
      makeMessage('u-2', 'input', userText('第二轮需求'), {
        createdAt: '2026-12-08T10:00:03.000Z',
      }),
    ];

    render(<MessageList messages={messages} onRevertTurn={vi.fn()} />);

    const block = screen.getByTestId('reverted-block');
    expect(block.getAttribute('data-count')).toBe('2');
    expect(block.textContent).toContain('已回滚 2 条消息');
    // 折叠态不渲染被回滚正文；未回滚的留痕与新消息正常展示
    expect(screen.queryByText('第一轮需求')).toBeNull();
    expect(screen.queryByText('第一轮回复')).toBeNull();
    expect(screen.getByText('已回滚到第 1 轮')).toBeDefined();
    expect(screen.getByText('第二轮需求')).toBeDefined();
  });

  it('T-CKW2 展开后可见被回滚的目标轮次 input，并可发起回滚入口', () => {
    const onRevertTurn = vi.fn();
    const messages = [
      makeMessage('u-1', 'input', userText('第一轮需求'), {
        checkpointId: 'ck-1',
        reverted: true,
      }),
      makeMessage('a-1', 'output', agentText('第一轮回复'), { reverted: true }),
    ];

    render(<MessageList messages={messages} onRevertTurn={onRevertTurn} />);

    fireEvent.click(screen.getByRole('button', { name: /已回滚 2 条消息/ }));

    expect(screen.getByTestId('reverted-block-content')).toBeDefined();
    expect(screen.getByText('第一轮需求')).toBeDefined();
    expect(screen.getByText('第一轮回复')).toBeDefined();

    fireEvent.click(screen.getByTestId('message-revert-turn'));
    expect(onRevertTurn).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'u-1', checkpointId: 'ck-1' }),
    );
  });

  it('T-CKW2 回滚区间内的交互卡一并折叠，展开后可见', () => {
    const messages = [
      makeMessage('u-1', 'input', userText('第一轮需求'), { reverted: true }),
      makeMessage('a-1', 'output', agentText('第一轮回复'), {
        reverted: true,
        createdAt: '2026-12-08T10:00:03.000Z',
      }),
    ];
    const interaction = makeInteraction('mid', '2026-12-08T10:00:01.000Z');

    render(<MessageList messages={messages} interactions={[interaction]} />);

    expect(screen.getByTestId('reverted-block').getAttribute('data-count')).toBe('2');
    expect(screen.queryByTestId('interaction-card-mid')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /已回滚 2 条消息/ }));
    expect(screen.getByTestId('interaction-card-mid')).toBeDefined();
  });

  it('T-CKW2 回滚区间内的独立终端一并折叠，展开后可见', () => {
    const messages = [
      makeMessage('u-1', 'input', userText('第一轮需求'), { reverted: true }),
      makeMessage('a-1', 'output', agentText('第一轮回复'), {
        reverted: true,
        createdAt: '2026-12-08T10:00:03.000Z',
      }),
    ];
    const terminal = makeTerminal('t-1', '2026-12-08T10:00:01.000Z');
    const value: TerminalStreamContextValue = {
      terminals: { 't-1': terminal },
      getBuffer: () => undefined,
      canceling: {},
      cancelErrors: {},
    };

    render(
      <TerminalStreamContext.Provider value={value}>
        <MessageList messages={messages} />
      </TerminalStreamContext.Provider>,
    );

    expect(screen.queryByTestId('terminal-card')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /已回滚 2 条消息/ }));
    expect(screen.getByTestId('terminal-card')).toBeDefined();
  });

  it('T-CKW2 notice 之后的新交互不被误折叠', () => {
    const messages = [
      makeMessage('u-1', 'input', userText('第一轮需求'), { reverted: true }),
      makeMessage('n-1', 'output', notice('已回滚到第 1 轮'), {
        createdAt: '2026-12-08T10:00:01.000Z',
      }),
    ];
    const interaction = makeInteraction('after', '2026-12-08T10:00:02.000Z');

    render(<MessageList messages={messages} interactions={[interaction]} />);

    // 非 reverted 的 notice 已结束折叠区间：其后的交互正常展示
    expect(screen.getByTestId('interaction-card-after')).toBeDefined();
    expect(screen.getByTestId('reverted-block').getAttribute('data-count')).toBe('1');
  });
});

function makeInteraction(interactionId: string, createdAt: string): SessionInteractionData {
  return {
    id: `i-${interactionId}`,
    sessionId: 'session-1',
    interactionId,
    kind: 'ELICITATION',
    status: 'PENDING',
    mode: 'form',
    message: `interaction-${interactionId}`,
    requestedSchema: { type: 'object', properties: {} },
    url: null,
    elicitationId: null,
    toolCallId: null,
    toolCall: null,
    options: null,
    response: null,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    createdAt,
    respondedAt: null,
    resolvedAt: null,
    history: [],
  };
}

function makeTerminal(terminalId: string, createdAt: string): SessionTerminalData {
  return {
    id: `term-${terminalId}`,
    sessionId: 'session-1',
    terminalId,
    toolCallId: null,
    command: 'npm test',
    cwd: '/repo',
    cols: 80,
    rows: 24,
    status: 'RUNNING',
    exitCode: null,
    signal: null,
    cancelState: 'NONE',
    cancelable: false,
    output: '',
    outputTruncated: false,
    outputBytes: 0,
    seq: 0,
    createdAt,
    updatedAt: createdAt,
  };
}
