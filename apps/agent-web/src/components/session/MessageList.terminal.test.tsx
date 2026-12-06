import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SessionTerminalData } from '../../graphql/types';
import MessageList from './MessageList';
import { TerminalStreamContext, type TerminalStreamContextValue } from './terminal-stream-context';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

function terminal(overrides: Partial<SessionTerminalData> = {}): SessionTerminalData {
  return {
    id: 'row-1',
    sessionId: 'sess-1',
    terminalId: 'term-1',
    toolCallId: null,
    command: 'pnpm build',
    cwd: '/workspace/project',
    cols: 120,
    rows: 30,
    status: 'RUNNING',
    exitCode: null,
    signal: null,
    cancelState: 'NONE',
    cancelable: true,
    output: '',
    outputTruncated: false,
    outputBytes: 0,
    seq: 0,
    createdAt: '2026-12-06T10:00:02.000Z',
    updatedAt: '2026-12-06T10:00:02.000Z',
    ...overrides,
  };
}

function renderWithTerminals(
  terminalList: SessionTerminalData[],
  options: { currentSubagentId?: string | null } = {},
) {
  const terminals = Object.fromEntries(terminalList.map((item) => [item.terminalId, item]));
  const value: TerminalStreamContextValue = {
    terminals,
    version: 0,
    getBuffer: () => undefined,
    canceling: {},
    cancelErrors: {},
    onCancel: undefined,
  };
  return render(
    <TerminalStreamContext.Provider value={value}>
      <MessageList messages={[]} currentSubagentId={options.currentSubagentId ?? null} />
    </TerminalStreamContext.Provider>,
  );
}

describe('MessageList 终端时间线归并（T-TSW）', () => {
  it('无 toolCallId 的终端以独立卡片呈现（即使没有消息）', () => {
    renderWithTerminals([terminal()]);
    expect(screen.getByTestId('terminal-card')).toBeDefined();
    expect(screen.getByTestId('terminal-command').textContent).toBe('pnpm build');
  });

  it('有 toolCallId 的终端不在时间线独立成卡（内嵌工具调用卡片）', () => {
    renderWithTerminals([terminal({ toolCallId: 'tc-1' })]);
    expect(screen.queryByTestId('terminal-card')).toBeNull();
    expect(screen.getByText('暂无消息，开始一段对话吧')).toBeDefined();
  });

  it('子会话视图不混入主会话终端卡片', () => {
    renderWithTerminals([terminal()], { currentSubagentId: 'sub-1' });
    expect(screen.queryByTestId('terminal-card')).toBeNull();
  });
});
