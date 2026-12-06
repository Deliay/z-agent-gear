import { describe, expect, it, vi } from 'vitest';
import type { SessionTerminalData } from '../../graphql/types';
import { TerminalStreamBuffer } from '../../lib/terminal-stream-buffer';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';
import TerminalCard from './TerminalCard';

const LONG_UNBREAKABLE = 'x'.repeat(240);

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

describe('终端卡片真实浏览器交互与布局（T-TSWB）', () => {
  it('T-TSWB1 停止按钮态机与「已取消」派生态展示', async () => {
    const onCancel = vi.fn();
    const running = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <TerminalCard terminal={terminal()} onCancel={onCancel} />
      </div>,
      { withToaster: false },
    );

    await expect.element(running.getByTestId('terminal-status-badge')).toHaveTextContent('运行中');
    await running.getByTestId('terminal-stop-button').click();
    expect(onCancel).toHaveBeenCalledWith('term-1');
  });

  it('T-TSWB1b 「已取消」为派生态并展示退出信息、隐藏停止入口', async () => {
    const canceled = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <TerminalCard
          terminal={terminal({
            status: 'EXITED',
            cancelState: 'ACCEPTED',
            signal: 'SIGTERM',
          })}
        />
      </div>,
      { withToaster: false },
    );
    await expect.element(canceled.getByTestId('terminal-status-badge')).toHaveTextContent('已取消');
    await expect.element(canceled.getByTestId('terminal-exit-info')).toHaveTextContent('信号 SIGTERM');
    expect(canceled.container.querySelector('[data-testid="terminal-stop-button"]')).toBeNull();
  });

  it('T-TSWB2 超长命令/工作目录在 320px 窄视口不产生横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <div data-testid="terminal-wrap" className="w-full min-w-0">
          <TerminalCard
            terminal={terminal({
              command: `pnpm exec ${LONG_UNBREAKABLE}`,
              cwd: `/workspace/${LONG_UNBREAKABLE}`,
            })}
          />
        </div>
      </div>,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('terminal-card')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(screen.getByTestId('terminal-wrap').element() as HTMLElement);
  });

  it('T-TSWB3 高频大输出渲染不冻结且截断提示可见', async () => {
    const buffer = new TerminalStreamBuffer({ maxBytes: 2000 });
    const startedAt = performance.now();
    for (let index = 1; index <= 80; index += 1) {
      await buffer.appendBatch({
        seq: index,
        chunks: [base64(`line-${index}-${'z'.repeat(20)}\n`)],
      });
    }
    const elapsed = performance.now() - startedAt;
    expect(elapsed).toBeLessThan(10000);
    expect(buffer.isTruncated).toBe(true);

    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <TerminalCard terminal={terminal({ output: '', seq: 80 })} buffer={buffer} />
      </div>,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('terminal-notices')).toBeVisible();
    await expect.element(screen.getByTestId('terminal-stream-output')).toBeVisible();
    await expect.element(screen.getByText(/line-80-/)).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    buffer.dispose();
  }, 40000);
});
