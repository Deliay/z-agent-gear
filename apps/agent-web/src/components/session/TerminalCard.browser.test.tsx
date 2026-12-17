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

  it('T-TSWB2 超长命令/运行目录在 320px 窄视口不产生横向溢出', async () => {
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
    await expect.element(screen.getByText('运行目录')).toBeVisible();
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

  it('T-TSWB4 持续大输出（接近 scrollback 上限）只读尾部窗口，真实滚动下不冻结', async () => {
    /** 单次读画面预算：只读尾部窗口后应稳定低于 60ms 帧预算（旧全量遍历 scrollback ≈ 130ms） */
    const READ_BUDGET_MS = 30;
    /** 单次追加+重绘循环预算（含 2000 行 DOM 提交） */
    const REPAINT_BUDGET_MS = 40;
    const TOTAL_LINES = 4500;
    const LINES_PER_BATCH = 50;

    const buffer = new TerminalStreamBuffer();
    let seq = 0;
    for (let batchIndex = 0; batchIndex < TOTAL_LINES / LINES_PER_BATCH; batchIndex += 1) {
      seq += 1;
      const text = Array.from(
        { length: LINES_PER_BATCH },
        (_unused, lineIndex) => `line-${batchIndex * LINES_PER_BATCH + lineIndex}-${'x'.repeat(40)}\n`,
      ).join('');
      await buffer.appendBatch({ seq, chunks: [base64(text)] });
    }

    // 1) 读取只遍历尾部窗口：即便 scrollback 达 4500 行，单次读取仍远低于 60ms 帧预算
    const readSamples: number[] = [];
    for (let index = 0; index < 10; index += 1) {
      const startedAt = performance.now();
      buffer.readLines();
      readSamples.push(performance.now() - startedAt);
    }
    const averageRead = readSamples.reduce((sum, value) => sum + value, 0) / readSamples.length;
    expect(averageRead).toBeLessThan(READ_BUDGET_MS);

    const lines = buffer.readLines();
    expect(lines.length).toBeLessThanOrEqual(2000);
    expect(lines[lines.length - 1].spans.map((span) => span.text).join('')).toContain('line-4499-');

    // 2) 挂载卡片后持续追加 + 触发重绘，测量真实提交耗时
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <TerminalCard terminal={terminal({ output: '', seq })} buffer={buffer} />
      </div>,
      { withToaster: false },
    );
    const output = screen.getByTestId('terminal-stream-output').element() as HTMLElement;
    await expect.element(screen.getByText(/line-4499-/)).toBeVisible();
    expect(output.querySelectorAll('[data-testid="terminal-stream-line"]').length).toBeLessThanOrEqual(2000);

    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const loopStartedAt = performance.now();
    const LOOP_CYCLES = 20;
    for (let cycle = 0; cycle < LOOP_CYCLES; cycle += 1) {
      seq += 1;
      await buffer.appendBatch({
        seq,
        chunks: [base64(`live-${cycle}-${'y'.repeat(40)}\n`)],
      });
      buffer.requestRepaint();
      await frame();
    }
    const averageCycle = (performance.now() - loopStartedAt) / LOOP_CYCLES;
    expect(averageCycle).toBeLessThan(REPAINT_BUDGET_MS);

    // 3) 真实滚动：上滚暂停跟随，追加输出不抢滚动位置；点击恢复贴底
    output.scrollTop = 0;
    output.dispatchEvent(new Event('scroll', { bubbles: true }));
    await expect.element(screen.getByTestId('terminal-scroll-to-bottom')).toBeVisible();

    const pausedTop = output.scrollTop;
    seq += 1;
    await buffer.appendBatch({ seq, chunks: [base64(`paused-${'z'.repeat(40)}\n`)] });
    buffer.requestRepaint();
    await frame();
    expect(output.scrollTop).toBe(pausedTop);

    await screen.getByTestId('terminal-scroll-to-bottom').click();
    await expect.element(screen.getByText(/paused-/)).toBeVisible();
    expect(output.scrollHeight - output.scrollTop - output.clientHeight).toBeLessThanOrEqual(24);

    buffer.dispose();
  }, 60000);
});
