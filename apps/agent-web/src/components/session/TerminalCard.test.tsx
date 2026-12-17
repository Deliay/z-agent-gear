import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  it('渲染命令/运行目录/运行中状态，并可从快照还原输出', async () => {
    render(<TerminalCard terminal={terminal()} onCancel={() => undefined} />);

    expect(screen.getByTestId('terminal-command').textContent).toBe('pnpm test');
    expect(screen.getByTestId('terminal-cwd').textContent).toBe('/workspace/project');
    expect(screen.getByText('运行目录')).toBeTruthy();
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

  it('T-TSW5 默认贴底跟随 / 上滚暂停 / 点击回到底部恢复', async () => {
    render(<TerminalCard terminal={terminal({ output: base64('line-1\nline-2\nline-3\n') })} />);
    const output = screen.getByTestId('terminal-stream-output') as HTMLDivElement;

    let scrollTop = 400;
    Object.defineProperty(output, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(output, 'clientHeight', { configurable: true, value: 200 });
    Object.defineProperty(output, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });

    // 默认跟随：画面渲染后滚动位置贴在底部
    expect(await screen.findByText('line-3')).toBeDefined();
    await waitFor(() => expect(scrollTop).toBe(output.scrollHeight));
    expect(screen.queryByTestId('terminal-scroll-to-bottom')).toBeNull();

    // 用户上滚超过阈值：暂停跟随并展示「回到底部」
    scrollTop = 100;
    fireEvent.scroll(output);
    const backToBottom = await screen.findByTestId('terminal-scroll-to-bottom');

    fireEvent.click(backToBottom);
    expect(scrollTop).toBe(output.scrollHeight);
    await waitFor(() => expect(screen.queryByTestId('terminal-scroll-to-bottom')).toBeNull());
  });

  it('T-TSW5b 输出区可键盘聚焦（role=log）', async () => {
    render(<TerminalCard terminal={terminal()} />);
    const output = (await screen.findByTestId('terminal-stream-output')) as HTMLDivElement;
    expect(output.getAttribute('tabindex')).toBe('0');
    expect(output.getAttribute('role')).toBe('log');
    expect(output.getAttribute('aria-live')).toBe('off');
    output.focus();
    expect(document.activeElement).toBe(output);
  });

  it('cancelState=FAILED 且无本地失败回执时给出兜底原因与重试入口（刷新后场景）', () => {
    render(<TerminalCard terminal={terminal({ cancelState: 'FAILED' })} onCancel={() => undefined} />);
    expect(screen.getByTestId('terminal-cancel-error').textContent).toContain('中止未成功');
    expect(screen.getByTestId('terminal-stop-button').textContent).toBe('重试停止');
  });
});
