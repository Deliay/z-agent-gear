import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { SessionTerminalData } from '../../graphql/types';
import TerminalCard from './TerminalCard';

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function terminal(overrides: Partial<SessionTerminalData> = {}): SessionTerminalData {
  return {
    id: 'row-1',
    sessionId: 'sess-1',
    terminalId: 'term-1',
    toolCallId: null,
    command: 'pnpm test',
    cwd: '/workspace/project',
    cols: 120,
    rows: 30,
    status: 'RUNNING',
    exitCode: null,
    signal: null,
    cancelState: 'NONE',
    cancelable: true,
    output: base64('hello terminal\n'),
    outputTruncated: false,
    outputBytes: 15,
    seq: 1,
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

describe('TerminalCard (T-TSW)', () => {
  it('渲染命令/工作目录/运行中状态，并可从快照还原输出', async () => {
    render(<TerminalCard terminal={terminal()} onCancel={() => undefined} />);

    expect(screen.getByTestId('terminal-command').textContent).toBe('pnpm test');
    expect(screen.getByTestId('terminal-cwd').textContent).toBe('/workspace/project');
    expect(screen.getByTestId('terminal-status-badge').textContent).toBe('运行中');
    expect(await screen.findByText('hello terminal')).toBeDefined();
    expect(screen.getByTestId('terminal-stop-button').textContent).toBe('停止');
  });

  it('点击停止只回调目标 terminalId', () => {
    const onCancel = vi.fn();
    render(<TerminalCard terminal={terminal()} onCancel={onCancel} />);
    fireEvent.click(screen.getByTestId('terminal-stop-button'));
    expect(onCancel).toHaveBeenCalledWith('term-1');
  });

  it('取消请求中（PENDING）按钮禁用并展示「取消中…」', () => {
    render(<TerminalCard terminal={terminal({ cancelState: 'PENDING' })} onCancel={() => undefined} />);
    const button = screen.getByTestId('terminal-stop-button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('取消中…');
  });

  it('运行中但 Agent 未开放中止能力时不展示停止按钮', () => {
    render(<TerminalCard terminal={terminal({ cancelable: false })} onCancel={() => undefined} />);
    expect(screen.queryByTestId('terminal-stop-button')).toBeNull();
  });

  it('只读会话（无 onCancel）不展示停止按钮', async () => {
    render(<TerminalCard terminal={terminal()} />);
    expect(await screen.findByTestId('terminal-status-badge')).toBeDefined();
    expect(screen.queryByTestId('terminal-stop-button')).toBeNull();
  });

  it('已取消为 UI 派生（cancelState=ACCEPTED && status=EXITED）', () => {
    render(
      <TerminalCard
        terminal={terminal({
          status: 'EXITED',
          cancelState: 'ACCEPTED',
          exitCode: null,
          signal: 'SIGTERM',
          seq: 1,
        })}
      />,
    );
    expect(screen.getByTestId('terminal-status-badge').textContent).toBe('已取消');
    expect(screen.getByTestId('terminal-exit-info').textContent).toBe('信号 SIGTERM');
    expect(screen.queryByTestId('terminal-stop-button')).toBeNull();
  });

  it('退出码非 0 展示失败态与退出信息', () => {
    render(<TerminalCard terminal={terminal({ status: 'EXITED', exitCode: 1 })} />);
    expect(screen.getByTestId('terminal-status-badge').textContent).toBe('失败');
    expect(screen.getByTestId('terminal-exit-info').textContent).toBe('退出码 1');
  });

  it('正常退出展示已完成态', () => {
    render(<TerminalCard terminal={terminal({ status: 'EXITED', exitCode: 0 })} />);
    expect(screen.getByTestId('terminal-status-badge').textContent).toBe('已完成');
    expect(screen.getByTestId('terminal-exit-info').textContent).toBe('退出码 0');
  });

  it('取消失败展示可理解原因并提供重试入口', () => {
    render(
      <TerminalCard
        terminal={terminal({ cancelState: 'FAILED' })}
        onCancel={() => undefined}
        cancelError="该终端不支持中止。"
      />,
    );
    expect(screen.getByTestId('terminal-cancel-error').textContent).toBe('该终端不支持中止。');
    expect(screen.getByTestId('terminal-stop-button').textContent).toBe('重试停止');
  });

  it('输出被服务端截断时展示截断提示', () => {
    render(<TerminalCard terminal={terminal({ outputTruncated: true })} />);
    expect(screen.getByTestId('terminal-notices').textContent).toContain('历史输出已截断');
  });
});
