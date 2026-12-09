// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';

const harness = vi.hoisted(() => {
  interface FakeSocket {
    connected: boolean;
    on: (event: string, handler: (...args: unknown[]) => void) => FakeSocket;
    emit: (event: string, payload?: unknown) => FakeSocket;
    removeAllListeners: () => FakeSocket;
    disconnect: ReturnType<typeof vi.fn>;
    fire: (event: string, payload?: unknown) => void;
    lastEmit: (event: string) => unknown;
    emitted: Array<{ event: string; payload?: unknown }>;
    handlers: Map<string, Set<(...args: unknown[]) => void>>;
  }

  function createFakeSocket(): FakeSocket {
    const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    const emitted: Array<{ event: string; payload?: unknown }> = [];
    const socket: FakeSocket = {
      connected: false,
      handlers,
      emitted,
      on(event, handler) {
        const bucket = handlers.get(event) ?? new Set();
        bucket.add(handler);
        handlers.set(event, bucket);
        return socket;
      },
      emit(event, payload) {
        emitted.push({ event, payload });
        return socket;
      },
      removeAllListeners() {
        handlers.clear();
        return socket;
      },
      disconnect: vi.fn(() => {
        socket.connected = false;
        return socket;
      }),
      fire(event, payload) {
        if (event === 'connect') socket.connected = true;
        if (event === 'disconnect') socket.connected = false;
        handlers.get(event)?.forEach((handler) => handler(payload));
      },
      lastEmit(event) {
        return [...emitted].reverse().find((item) => item.event === event)?.payload;
      },
    };
    return socket;
  }

  const ioInstances: Array<{ url: string; opts: Record<string, unknown>; socket: FakeSocket }> = [];
  const io = vi.fn((url: string, opts: Record<string, unknown>) => {
    const socket = createFakeSocket();
    ioInstances.push({ url, opts, socket });
    return socket;
  });

  const terminals: Array<{
    cols: number;
    rows: number;
    options: Record<string, unknown>;
    writes: unknown[];
    open: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
    paste: ReturnType<typeof vi.fn>;
    getSelection: () => string;
    write: ReturnType<typeof vi.fn>;
    onData: ReturnType<typeof vi.fn>;
    onResize: ReturnType<typeof vi.fn>;
    loadAddon: ReturnType<typeof vi.fn>;
    attachCustomKeyEventHandler: ReturnType<typeof vi.fn>;
  }> = [];

  class Terminal {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    writes: unknown[] = [];
    open = vi.fn();
    dispose = vi.fn();
    reset = vi.fn();
    paste = vi.fn();
    getSelection = vi.fn(() => 'selection');
    write = vi.fn((data: unknown) => {
      this.writes.push(data);
    });
    onData = vi.fn(() => ({ dispose: vi.fn() }));
    onResize = vi.fn(() => ({ dispose: vi.fn() }));
    loadAddon = vi.fn();
    attachCustomKeyEventHandler = vi.fn();

    constructor(options: Record<string, unknown>) {
      this.options = options;
      terminals.push(this as unknown as (typeof terminals)[number]);
    }
  }

  const fits: Array<{ fit: ReturnType<typeof vi.fn> }> = [];
  class FitAddon {
    fit = vi.fn();
    constructor() {
      fits.push(this);
    }
  }

  return { io, ioInstances, Terminal, terminals, FitAddon, fits };
});

vi.mock('@xterm/xterm', () => ({ Terminal: harness.Terminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: harness.FitAddon }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class WebLinksAddon {} }));
vi.mock('socket.io-client', () => ({ io: harness.io }));

import { InteractiveTerminalPanel } from './InteractiveTerminalPanel';
import { base64ToBytes } from '../../lib/pty-base64';

const TOKEN_2 = {
  token: 'tk-2',
  endpoint: 'http://ctrl',
  ptyId: 's1:p2',
  sessionId: 's1',
  controllerId: 'c1',
  cwd: '/ws/project',
  expiresAt: '2026-12-09T00:01:00Z',
};

function setup(overrides: Partial<{ onRequestToken: () => Promise<typeof TOKEN_2 | null> }> = {}) {
  const onRequestToken = overrides.onRequestToken ?? vi.fn().mockResolvedValue(TOKEN_2);
  const view = render(
    <InteractiveTerminalPanel
      sessionId="s1"
      ptyId="s1:p1"
      token="tk-1"
      endpoint="http://ctrl"
      cwd="/ws/project"
      onRequestToken={onRequestToken}
    />,
  );
  const socket = harness.ioInstances[0].socket;
  const terminal = harness.terminals[0];
  return { view, socket, terminal, onRequestToken };
}

describe('InteractiveTerminalPanel（T-PTYW1/2/4 事件编排与断线恢复）', () => {
  beforeEach(() => {
    cleanup();
    harness.io.mockClear();
    harness.ioInstances.length = 0;
    harness.terminals.length = 0;
    harness.fits.length = 0;
    vi.stubGlobal(
      'ResizeObserver',
      class ResizeObserverStub {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    document.documentElement.classList.remove('dark');
  });

  afterEach(() => {
    cleanup();
    document.documentElement.classList.remove('dark');
    vi.unstubAllGlobals();
  });

  it('T-PTYW1 握手：auth.token 不进 URL、reconnection=false、连接后 pty:open 上报尺寸', () => {
    const { socket } = setup();
    expect(harness.io).toHaveBeenCalledTimes(1);
    const [url, opts] = harness.io.mock.calls[0];
    expect(url).toBe('http://ctrl/pty');
    expect(opts).toMatchObject({ auth: { token: 'tk-1' }, transports: ['websocket'], reconnection: false });

    act(() => socket.fire('connect'));
    expect(socket.lastEmit('pty:open')).toEqual({ ptyId: 's1:p1', cols: 80, rows: 24 });
  });

  it('T-PTYW1b open→started→data→exit 全编排（base64 字节块写 xterm）', () => {
    const { socket, terminal } = setup();
    act(() => socket.fire('connect'));
    act(() =>
      socket.fire('pty:started', {
        ptyId: 's1:p1',
        shell: '/bin/bash',
        cwd: '/ws/project',
        cols: 80,
        rows: 24,
      }),
    );
    expect(screen.getByTestId('terminal-status-label')).toHaveTextContent('已就绪');

    act(() => socket.fire('pty:data', { ptyId: 's1:p1', data: btoa('hello\n') }));
    expect(terminal.write).toHaveBeenCalledTimes(1);
    expect(Array.from(terminal.write.mock.calls[0][0] as Uint8Array)).toEqual(Array.from(new TextEncoder().encode('hello\n')));

    // 异 ptyId 的迟到事件幂等忽略
    act(() => socket.fire('pty:data', { ptyId: 's1:other', data: btoa('noise') }));
    expect(terminal.write).toHaveBeenCalledTimes(1);

    act(() => socket.fire('pty:exit', { ptyId: 's1:p1', exitCode: 130, signal: null }));
    expect(screen.getByTestId('terminal-exit-notice')).toHaveTextContent('退出码 130');
    expect(screen.getByTestId('interactive-terminal-panel')).toHaveAttribute('data-status', 'exited');
  });

  it('T-PTYW1c 退出原因（idle_timeout）展示可重开提示', () => {
    const { socket } = setup();
    act(() => socket.fire('pty:exit', { ptyId: 's1:p1', exitCode: null, signal: 'SIGTERM', reason: 'idle_timeout' }));
    expect(screen.getByTestId('terminal-exit-notice')).toHaveTextContent('长时间无输入');
    expect(screen.getByTestId('terminal-reopen-exited')).toBeTruthy();
  });

  it('T-PTYW2 错误码文案映射：致命错误提示 + 非致命 OUTPUT_DROPPED 提示不中断', () => {
    const { socket } = setup();
    act(() => socket.fire('connect'));
    act(() =>
      socket.fire('pty:started', { ptyId: 's1:p1', shell: '/bin/bash', cwd: '/ws/project', cols: 80, rows: 24 }),
    );
    act(() => socket.fire('pty:error', { ptyId: 's1:p1', code: 'OUTPUT_DROPPED' }));
    expect(screen.getByTestId('terminal-warning')).toHaveTextContent('输出可能缺失');
    expect(screen.getByTestId('interactive-terminal-panel')).toHaveAttribute('data-status', 'ready');

    act(() => socket.fire('pty:error', { ptyId: 's1:p1', code: 'PTY_LIMIT_SESSION' }));
    expect(screen.getByTestId('terminal-error-notice')).toHaveTextContent('当前会话最多同时开启 2 个终端');
    expect(screen.getByTestId('interactive-terminal-panel')).toHaveAttribute('data-status', 'error');
  });

  it('T-PTYW2b 断线提示 + 重新开启（重新申请令牌建新连接）', async () => {
    const { socket, onRequestToken } = setup();
    act(() => socket.fire('connect'));
    act(() => socket.fire('disconnect'));
    expect(screen.getByTestId('terminal-disconnected-notice')).toHaveTextContent('终端连接已断开');

    fireEvent.click(screen.getByTestId('terminal-reopen'));
    await waitFor(() => expect(onRequestToken).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(harness.io).toHaveBeenCalledTimes(2));
    expect(harness.io.mock.calls[1][1]).toMatchObject({ auth: { token: 'tk-2' } });
  });

  it('T-PTYW2c 握手 TOKEN_INVALID 自动补签一次（StrictMode/令牌过期场景）', async () => {
    const { socket, onRequestToken } = setup();
    act(() => socket.fire('connect_error', new Error('TOKEN_INVALID')));
    expect(screen.getByTestId('terminal-disconnected-notice')).toHaveTextContent('终端连接凭证已失效');
    await waitFor(() => expect(onRequestToken).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(harness.io).toHaveBeenCalledTimes(2));
  });

  it('T-PTYW3 卸载回收：pty:close + 断连 + dispose 终端', () => {
    const { view, socket, terminal } = setup();
    act(() => socket.fire('connect'));
    view.unmount();
    expect(socket.emitted.some((item) => item.event === 'pty:close')).toBe(true);
    expect(socket.disconnect).toHaveBeenCalled();
    expect(terminal.dispose).toHaveBeenCalled();
  });

  it('T-PTYW4 明暗双态随 <html class="dark"> 切换（xterm ITheme 适配器）', async () => {
    const { terminal } = setup();
    expect(screen.getByTestId('interactive-terminal-panel')).toHaveAttribute('data-theme', 'light');
    expect((terminal.options.theme as { background?: string }).background).toBe('#FFFFFF');

    act(() => {
      document.documentElement.classList.add('dark');
    });
    await waitFor(() =>
      expect(screen.getByTestId('interactive-terminal-panel')).toHaveAttribute('data-theme', 'dark'),
    );
    await waitFor(() =>
      expect((terminal.options.theme as { background?: string }).background).toBe('#0D1117'),
    );
  });

  it('base64 字节块解码保真（UTF-8 多字节与块边界）', () => {
    expect(Array.from(base64ToBytes(btoa('hi')))).toEqual([104, 105]);
    // 中文 UTF-8 字节经 base64 往返不丢字节
    const bytes = new TextEncoder().encode('终端');
    expect(Array.from(base64ToBytes(btoa(String.fromCharCode(...bytes))))).toEqual(Array.from(bytes));
  });
});
