import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { SessionTerminalData } from '../../graphql/types';
import { useSessionTerminals } from '../useSessionTerminals';

const mockUseQuery = vi.fn();
const mockRefetch = vi.fn();
const mockCancel = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [mockCancel],
}));

let baselineData: SessionTerminalData[] | undefined;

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
    cwd: '/workspace',
    cols: 120,
    rows: 30,
    status: 'RUNNING',
    exitCode: null,
    signal: null,
    cancelState: 'NONE',
    cancelable: true,
    output: base64('hello\n'),
    outputTruncated: false,
    outputBytes: 6,
    seq: 1,
    createdAt: '2026-12-06T10:00:00.000Z',
    updatedAt: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

function setup() {
  mockUseQuery.mockImplementation(() => ({
    data: baselineData ? { sessionTerminals: baselineData } : undefined,
    refetch: mockRefetch,
  }));
  const view = renderHook(() => useSessionTerminals('sess-1'));
  return view;
}

function pushBaseline(list: SessionTerminalData[]) {
  baselineData = list;
}

beforeEach(() => {
  baselineData = undefined;
  mockUseQuery.mockReset();
  mockRefetch.mockReset();
  mockRefetch.mockImplementation(async () => ({ data: { sessionTerminals: baselineData } }));
  mockCancel.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSessionTerminals 基线/增量归并（T-TSW-H）', () => {
  it('T-TSW-H1 基线查询作为快照起点（seq 水位写入缓冲）', async () => {
    pushBaseline([terminal({ output: base64('from-baseline\n'), seq: 4, outputBytes: 14 })]);
    const { result } = setup();

    await waitFor(() => expect(result.current.terminals['term-1']).toBeDefined());
    const buffer = result.current.getBuffer('term-1');
    await waitFor(() => expect(buffer?.lastSeq).toBe(4));
    expect(buffer?.readLines().map((line) => line.spans.map((span) => span.text).join('')).join('\n'))
      .toContain('from-baseline');
  });

  it('T-TSW-H2 断线重连：同 seq 但更新的状态快照必须覆盖（静默结束不能停留在运行中）', async () => {
    pushBaseline([terminal({ status: 'RUNNING', seq: 3, updatedAt: '2026-12-06T10:00:00.000Z' })]);
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.terminals['term-1']?.status).toBe('RUNNING'));

    // 断线期间终端结束（无新输出 → seq 不变，仅 updatedAt 推进）
    pushBaseline([
      terminal({
        status: 'EXITED',
        exitCode: 0,
        seq: 3,
        updatedAt: '2026-12-06T10:05:00.000Z',
      }),
    ]);
    rerender();

    await waitFor(() => expect(result.current.terminals['term-1']?.status).toBe('EXITED'));
  });

  it('T-TSW-H3 基线慢返回不覆盖期间到达的较新实时状态（EXITED 不回退为 RUNNING）', async () => {
    pushBaseline([terminal({ status: 'RUNNING', seq: 3, updatedAt: '2026-12-06T10:00:00.000Z' })]);
    const { result, rerender } = setup();
    await waitFor(() => expect(result.current.terminals['term-1']?.status).toBe('RUNNING'));

    await act(async () => {
      await result.current.applyTerminalUpdate(
        terminal({
          status: 'EXITED',
          exitCode: 1,
          cancelState: 'ACCEPTED',
          seq: 3,
          updatedAt: '2026-12-06T10:02:00.000Z',
        }),
      );
    });
    expect(result.current.terminals['term-1']?.status).toBe('EXITED');

    // 旧基线（updatedAt 更早）迟到：不得把状态拉回运行中/取消态
    pushBaseline([
      terminal({
        status: 'RUNNING',
        cancelState: 'NONE',
        cancelable: true,
        seq: 3,
        updatedAt: '2026-12-06T10:00:00.000Z',
      }),
    ]);
    rerender();

    await waitFor(() => expect(result.current.terminals['term-1']?.status).toBe('EXITED'));
    expect(result.current.terminals['term-1']?.cancelState).toBe('ACCEPTED');
  });

  it('T-TSW-H4 旧 terminal:update（seq/updatedAt 落后）不回退本地终态', async () => {
    baselineData = undefined;
    const { result } = setup();
    await act(async () => {
      await result.current.applyTerminalUpdate(
        terminal({ status: 'EXITED', seq: 5, updatedAt: '2026-12-06T10:03:00.000Z' }),
      );
    });
    await act(async () => {
      await result.current.applyTerminalUpdate(
        terminal({ status: 'RUNNING', seq: 4, updatedAt: '2026-12-06T10:01:00.000Z' }),
      );
    });
    expect(result.current.terminals['term-1']?.status).toBe('EXITED');
  });

  it('T-TSW-H5 输出批次只推进缓冲水位（不写 terminals state），60ms 去抖后触发重绘', async () => {
    pushBaseline([terminal({ output: base64('base\n'), seq: 1, outputBytes: 5 })]);
    const { result } = setup();
    await waitFor(() => expect(result.current.terminals['term-1']).toBeDefined());

    const buffer = result.current.getBuffer('term-1')!;
    await act(async () => {
      await buffer.replaceSnapshot(base64('base\n'), 1);
    });
    const onRepaint = vi.fn();
    const unsubscribe = buffer.subscribeRepaint(onRepaint);
    const before = result.current.terminals;

    await act(async () => {
      await result.current.applyTerminalOutput({ terminalId: 'term-1', seq: 2, chunks: [base64('next\n')] });
    });

    // 同一引用：输出批次没有把 seq 写回渲染 state
    expect(result.current.terminals).toBe(before);
    expect(result.current.terminals['term-1'].seq).toBe(1);
    expect(buffer.lastSeq).toBe(2);
    expect(onRepaint).not.toHaveBeenCalled();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
    });
    expect(onRepaint).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('T-TSW-H6 缺口触发快照 refetch 且 2s 内只发一次（节流）', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.applyTerminalUpdate(terminal({ seq: 1, output: base64('a') }));
    });
    mockRefetch.mockClear();

    await act(async () => {
      await result.current.applyTerminalOutput({ terminalId: 'term-1', seq: 3, chunks: [base64('c')] });
    });
    await act(async () => {
      await result.current.applyTerminalOutput({ terminalId: 'term-1', seq: 5, chunks: [base64('e')] });
    });

    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('T-TSW-H7 取消成功：回执终态立即归并，取消态复位', async () => {
    mockCancel.mockResolvedValue({
      data: {
        cancelSessionTerminal: {
          success: true,
          errorCode: null,
          message: null,
          terminal: terminal({
            status: 'EXITED',
            cancelState: 'ACCEPTED',
            signal: 'SIGTERM',
            seq: 2,
            updatedAt: '2026-12-06T10:01:00.000Z',
          }),
        },
      },
    });
    const { result } = setup();
    await act(async () => {
      await result.current.applyTerminalUpdate(terminal());
    });

    await act(async () => {
      await result.current.cancelTerminal('term-1');
    });

    expect(result.current.canceling['term-1']).toBe(false);
    expect(result.current.cancelErrors['term-1']).toBeNull();
    expect(result.current.terminals['term-1'].status).toBe('EXITED');
    expect(result.current.terminals['term-1'].cancelState).toBe('ACCEPTED');
  });

  it('T-TSW-H8 取消失败：映射可理解文案并保留可重试状态', async () => {
    mockCancel.mockResolvedValue({
      data: {
        cancelSessionTerminal: {
          success: false,
          errorCode: 'TERMINAL_NOT_CANCELLABLE',
          message: 'not cancellable',
          terminal: null,
        },
      },
    });
    const { result } = setup();
    await act(async () => {
      await result.current.applyTerminalUpdate(terminal());
    });

    await act(async () => {
      await result.current.cancelTerminal('term-1');
    });

    expect(result.current.canceling['term-1']).toBe(false);
    expect(result.current.cancelErrors['term-1']).toBe('该终端不支持中止。');
  });

  it('T-TSW-H9 取消异常：兜底文案且状态复位', async () => {
    mockCancel.mockRejectedValue(new Error('network down'));
    const { result } = setup();
    await act(async () => {
      await result.current.applyTerminalUpdate(terminal());
    });

    await act(async () => {
      await result.current.cancelTerminal('term-1');
    });

    expect(result.current.canceling['term-1']).toBe(false);
    expect(result.current.cancelErrors['term-1']).toBe('取消失败，请稍后重试。');
  });

  it('T-TSW-H11 同 seq 但 outputBytes 变化的权威快照可自我纠错（D-4 快照重建）', async () => {
    pushBaseline([
      terminal({ output: base64('snapshot-v1\n'), outputBytes: 12, seq: 5 }),
    ]);
    const { result, rerender } = setup();
    const buffer = result.current.getBuffer('term-1')!;
    await waitFor(() => expect(buffer.lastSeq).toBe(5));

    pushBaseline([
      terminal({ output: base64('snapshot-v2-fixed\n'), outputBytes: 18, seq: 5 }),
    ]);
    rerender();

    await waitFor(() => {
      const text = buffer.readLines().map((line) => line.spans.map((span) => span.text).join('')).join('\n');
      expect(text).toContain('snapshot-v2-fixed');
    });
  });

  it('T-TSW-H10 refreshTerminals 走服务端快照重新对齐', async () => {
    const { result } = setup();
    await act(async () => {
      await result.current.refreshTerminals();
    });
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });
});
