import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const terminalMock = vi.hoisted(() => ({
  onExit: null as null | ((event: { exitCode: number | null; signal: string | null; reason: string | null }) => void),
  onErrorCode: null as null | ((code: string) => void),
}));

vi.mock('../InteractiveTerminalPanel', () => ({
  InteractiveTerminalPanel: (props: {
    launchMode?: string;
    attach?: boolean;
    onExit?: (event: { exitCode: number | null; signal: string | null; reason: string | null }) => void;
    onErrorCode?: (code: string) => void;
  }) => {
    terminalMock.onExit = props.onExit ?? null;
    terminalMock.onErrorCode = props.onErrorCode ?? null;
    return (
      <div data-testid="mock-takeover-terminal" data-launch-mode={props.launchMode} data-attach={String(props.attach)}>
        <button type="button" data-testid="mock-terminal-exit" onClick={() => props.onExit?.({ exitCode: 0, signal: null, reason: 'user_close' })}>exit</button>
        <button type="button" data-testid="mock-terminal-error" onClick={() => props.onErrorCode?.('TAKEOVER_NOT_ACTIVE')}>error</button>
      </div>
    );
  },
}));

import { TerminalTakeoverView } from '../TerminalTakeoverView';

const token = {
  token: 'tk-1',
  endpoint: 'http://controller.local',
  ptyId: 's1:p1',
  sessionId: 's1',
  controllerId: 'c1',
  cwd: '/ws',
  expiresAt: '2026-12-28T00:01:00Z',
  launchMode: 'TUI_ATTACH' as const,
  attach: false,
};

describe('TerminalTakeoverView 轨道 A 接管主视图', () => {
  beforeEach(() => {
    terminalMock.onExit = null;
    terminalMock.onErrorCode = null;
  });

  it('展示固定接管横幅与返回 Chat，透传 TUI_ATTACH 令牌', () => {
    render(<TerminalTakeoverView sessionId="s1" ptyToken={token} onEnd={vi.fn()} />);
    expect(screen.getByTestId('terminal-takeover-banner')).toHaveTextContent('正在终端接管中');
    expect(screen.getByTestId('takeover-return-chat')).toHaveTextContent('返回 Chat');
    const terminal = screen.getByTestId('mock-takeover-terminal');
    expect(terminal).toHaveAttribute('data-launch-mode', 'TUI_ATTACH');
    expect(terminal).toHaveAttribute('data-attach', 'false');
  });

  it('点击返回 Chat 调用结束接管；进行中禁用并展示加载态', async () => {
    let resolveEnd: () => void = () => undefined;
    const onEnd = vi.fn(() => new Promise<void>((resolve) => { resolveEnd = resolve; }));
    render(<TerminalTakeoverView sessionId="s1" ptyToken={token} onEnd={onEnd} />);
    fireEvent.click(screen.getByTestId('takeover-return-chat'));
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('takeover-return-chat')).toBeDisabled();
    expect(screen.getByTestId('takeover-return-chat')).toHaveTextContent('正在返回');
    resolveEnd();
    await waitFor(() => expect(screen.getByTestId('takeover-return-chat')).not.toBeDisabled());
  });

  it('结束失败展示错误与重试入口（含清理超时文案）', () => {
    const onRetryEnd = vi.fn();
    render(
      <TerminalTakeoverView
        sessionId="s1"
        ptyToken={token}
        onEnd={vi.fn()}
        endError="终端清理超时，请稍后重试返回 Chat"
        onRetryEnd={onRetryEnd}
      />,
    );
    expect(screen.getByTestId('takeover-end-error')).toHaveTextContent('终端清理超时');
    fireEvent.click(screen.getByTestId('takeover-retry-end'));
    expect(onRetryEnd).toHaveBeenCalledTimes(1);
  });

  it('重试未注入时再次调用 onEnd；组件内捕获异常展示错误', async () => {
    const onEnd = vi.fn().mockRejectedValueOnce(new Error('TAKEOVER_CLEANUP_TIMEOUT'));
    render(<TerminalTakeoverView sessionId="s1" ptyToken={token} onEnd={onEnd} />);
    fireEvent.click(screen.getByTestId('takeover-return-chat'));
    await waitFor(() => expect(screen.getByTestId('takeover-end-error')).toHaveTextContent('终端清理超时'));
    fireEvent.click(screen.getByTestId('takeover-retry-end'));
    expect(onEnd).toHaveBeenCalledTimes(2);
  });

  it('透传终端退出与错误码事件给父层', () => {
    const onTerminalExit = vi.fn();
    const onTerminalError = vi.fn();
    render(
      <TerminalTakeoverView
        sessionId="s1"
        ptyToken={token}
        onEnd={vi.fn()}
        onTerminalExit={onTerminalExit}
        onTerminalError={onTerminalError}
      />,
    );
    fireEvent.click(screen.getByTestId('mock-terminal-exit'));
    expect(onTerminalExit).toHaveBeenCalledWith({ exitCode: 0, signal: null, reason: 'user_close' });
    fireEvent.click(screen.getByTestId('mock-terminal-error'));
    expect(onTerminalError).toHaveBeenCalledWith('TAKEOVER_NOT_ACTIVE');
  });
});
