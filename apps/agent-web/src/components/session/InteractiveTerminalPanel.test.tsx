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
    dataHandler: ((data: string) => void) | null;
    resizeHandler: ((size: { cols: number; rows: number }) => void) | null;
    keyHandler: ((event: Record<string, unknown>) => boolean) | null;
    fireData: (data: string) => void;
    fireResize: (cols: number, rows: number) => void;
    fireKey: (event: Record<string, unknown>) => boolean;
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
    dataHandler: ((data: string) => void) | null = null;
    resizeHandler: ((size: { cols: number; rows: number }) => void) | null = null;
    keyHandler: ((event: Record<string, unknown>) => boolean) | null = null;
    onData = vi.fn((handler: (data: string) => void) => {
      this.dataHandler = handler;
      return { dispose: vi.fn() };
    });
    onResize = vi.fn((handler: (size: { cols: number; rows: number }) => void) => {
      this.resizeHandler = handler;
      return { dispose: vi.fn() };
    });
    loadAddon = vi.fn();
    attachCustomKeyEventHandler = vi.fn((handler: (event: Record<string, unknown>) => boolean) => {
      this.keyHandler = handler;
    });

    constructor(options: Record<string, unknown>) {
      this.options = options;
      terminals.push(this as unknown as (typeof terminals)[number]);
    }

    fireData(data: string): void {
      this.dataHandler?.(data);
    }

    fireResize(cols: number, rows: number): void {
      this.resizeHandler?.({ cols, rows });
    }

    fireKey(event: Record<string, unknown>): boolean {
      return this.keyHandler?.(event) ?? true;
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
  launchMode: 'SHELL' as const,
  attach: false,
};

function setup(overrides: Partial<{ onRequestToken: () => Promise<typeof TOKEN_2 | null>; onPtyIdChange: (ptyId: string) => void }> = {}) {
  const onRequestToken = overrides.onRequestToken ?? vi.fn().mockResolvedValue(TOKEN_2);
  const view = render(
    <InteractiveTerminalPanel
      sessionId="s1"
      ptyId="s1:p1"
      token="tk-1"
      endpoint="http://ctrl"
      cwd="/ws/project"
      onRequestToken={onRequestToken}
      onPtyIdChange={overrides.onPtyIdChange}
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
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue(undefined),
        readText: vi.fn().mockResolvedValue('pasted-text'),
      },
    });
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

  it('T-PTYW2c 握手 TOKEN_INVALID 自动补签一次并回写新 ptyId（StrictMode/令牌过期场景）', async () => {
    const onPtyIdChange = vi.fn();
    const { socket, onRequestToken } = setup({ onPtyIdChange });
    act(() => socket.fire('connect_error', new Error('TOKEN_INVALID')));
    expect(screen.getByTestId('terminal-disconnected-notice')).toHaveTextContent('终端连接凭证已失效');
    await waitFor(() => expect(onRequestToken).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(harness.io).toHaveBeenCalledTimes(2));
    expect(onPtyIdChange).toHaveBeenCalledWith('s1:p2');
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

  it('T-PTYW1d 输入/中断：仅就绪后 onData → pty:data（UTF-8 多字节 base64 + ptyId）', () => {
    const { socket, terminal } = setup();
    act(() => socket.fire('connect'));

    // 未收到 pty:started 前不发送输入（避免退出/断线后 PTY_NOT_FOUND 噪声）
    act(() => terminal.fireData('echo 1\r'));
    expect(socket.lastEmit('pty:data')).toBeUndefined();

    act(() =>
      socket.fire('pty:started', { ptyId: 's1:p1', shell: '/bin/bash', cwd: '/ws/project', cols: 80, rows: 24 }),
    );
    act(() => terminal.fireData('中文 echo\r'));
    const payload = socket.lastEmit('pty:data') as { ptyId: string; data: string };
    expect(payload.ptyId).toBe('s1:p1');
    expect(Array.from(base64ToBytes(payload.data))).toEqual(Array.from(new TextEncoder().encode('中文 echo\r')));

    // Ctrl+C 等价于终端输入字节 \u0003
    act(() => terminal.fireData('\u0003'));
    expect(Array.from(base64ToBytes((socket.lastEmit('pty:data') as { data: string }).data))).toEqual([3]);
  });

  it('T-PTYW1e resize：就绪后 onResize → pty:resize（ptyId + 尺寸）', () => {
    const { socket, terminal } = setup();
    act(() => socket.fire('connect'));
    act(() =>
      socket.fire('pty:started', { ptyId: 's1:p1', shell: '/bin/bash', cwd: '/ws/project', cols: 80, rows: 24 }),
    );
    act(() => terminal.fireResize(120, 32));
    expect(socket.lastEmit('pty:resize')).toEqual({ ptyId: 's1:p1', cols: 120, rows: 32 });

    act(() => socket.fire('pty:exit', { ptyId: 's1:p1', exitCode: 0, signal: null }));
    act(() => terminal.fireResize(100, 30));
    expect(socket.lastEmit('pty:resize')).toEqual({ ptyId: 's1:p1', cols: 120, rows: 32 });
  });

  it('T-PTYW1f 复制粘贴：Ctrl/Cmd+Shift+C 复制选区、Ctrl/Cmd+Shift+V 读取剪贴板并粘贴', async () => {
    const { terminal } = setup();
    const clipboard = navigator.clipboard as unknown as {
      writeText: ReturnType<typeof vi.fn>;
      readText: ReturnType<typeof vi.fn>;
    };

    const copyHandled = terminal.fireKey({ type: 'keydown', ctrlKey: true, shiftKey: true, key: 'c' });
    expect(copyHandled).toBe(false);
    expect(clipboard.writeText).toHaveBeenCalledWith('selection');

    const pasteHandled = terminal.fireKey({ type: 'keydown', ctrlKey: true, shiftKey: true, key: 'v' });
    expect(pasteHandled).toBe(false);
    await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('pasted-text'));
  });

  it('T-PTYW2d SESSION_MISMATCH 与未知错误码回落通用文案', () => {
    const { socket } = setup();
    act(() => socket.fire('pty:error', { ptyId: 's1:p1', code: 'SESSION_MISMATCH' }));
    expect(screen.getByTestId('terminal-error-notice')).toHaveTextContent('终端会话不匹配');
    expect(screen.getByTestId('terminal-error-notice')).toHaveAttribute('data-error-code', 'SESSION_MISMATCH');

    // 新连接重置错误态后，未知码回落通用文案
    act(() => socket.fire('pty:error', { ptyId: 's1:p1', code: 'SOMETHING_NEW' }));
    expect(screen.getByTestId('terminal-error-notice')).toHaveTextContent('终端连接异常，请重试');
  });

  it('T-PTYW2e 背压提示在下一次正常输出后清除', () => {
    const { socket } = setup();
    act(() =>
      socket.fire('pty:started', { ptyId: 's1:p1', shell: '/bin/bash', cwd: '/ws/project', cols: 80, rows: 24 }),
    );
    act(() => socket.fire('pty:error', { ptyId: 's1:p1', code: 'OUTPUT_DROPPED' }));
    expect(screen.getByTestId('terminal-warning')).toHaveTextContent('输出可能缺失');
    act(() => socket.fire('pty:data', { ptyId: 's1:p1', data: btoa('ok') }));
    expect(screen.queryByTestId('terminal-warning')).toBeNull();
  });

  it('base64 字节块解码保真（UTF-8 多字节与块边界）', () => {
    expect(Array.from(base64ToBytes(btoa('hi')))).toEqual([104, 105]);
    // 中文 UTF-8 字节经 base64 往返不丢字节
    const bytes = new TextEncoder().encode('终端');
    expect(Array.from(base64ToBytes(btoa(String.fromCharCode(...bytes))))).toEqual(Array.from(bytes));
  });
});

describe('InteractiveTerminalPanel 原生 TUI 双轨扩展（attach 回放 / 新错误码 / 退出与连接句柄）', () => {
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
  });

  it('pty:started(attached=true) 清屏并提示已重新附着，回放数据经 pty:data 写入', () => {
    const view = render(
      <InteractiveTerminalPanel
        sessionId="s1"
        ptyId="s1:p1"
        token="tk-1"
        endpoint="http://ctrl"
        cwd="/ws/project"
        launchMode="PTY_CLI"
        attach
      />,
    );
    const socket = harness.ioInstances[0].socket;
    const terminal = harness.terminals[0];
    act(() => socket.fire('connect'));
    act(() =>
      socket.fire('pty:started', {
        ptyId: 's1:p1',
        shell: '/bin/zsh',
        cwd: '/ws/project',
        cols: 80,
        rows: 24,
        attached: true,
        replayBytes: 16,
        launchMode: 'PTY_CLI',
      }),
    );
    expect(terminal.reset).toHaveBeenCalled();
    expect(screen.getByTestId('terminal-status-label')).toHaveTextContent('已重新附着到运行中的 CLI 进程');
    act(() => socket.fire('pty:data', { ptyId: 's1:p1', data: btoa('replay') }));
    expect(terminal.write).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('onExit / onErrorCode 回调；ATTACH_REPLACED 展示错误且不显示重开按钮、不自动重连', () => {
    const onExit = vi.fn();
    const onErrorCode = vi.fn();
    const onRequestToken = vi.fn().mockResolvedValue(TOKEN_2);
    render(
      <InteractiveTerminalPanel
        sessionId="s1"
        ptyId="s1:p1"
        token="tk-1"
        endpoint="http://ctrl"
        cwd="/ws/project"
        launchMode="PTY_CLI"
        attach
        onExit={onExit}
        onErrorCode={onErrorCode}
        onRequestToken={onRequestToken}
      />,
    );
    const socket = harness.ioInstances[0].socket;
    act(() => socket.fire('connect'));
    act(() => socket.fire('pty:exit', { ptyId: 's1:p1', exitCode: 0, signal: null, reason: 'cli_exit' }));
    expect(onExit).toHaveBeenCalledWith({ exitCode: 0, signal: null, reason: 'cli_exit' });
    expect(screen.getByTestId('terminal-exit-notice')).toHaveTextContent('终端 CLI 已退出');

    act(() => socket.fire('pty:error', { ptyId: 's1:p1', code: 'ATTACH_REPLACED' }));
    expect(onErrorCode).toHaveBeenCalledWith('ATTACH_REPLACED');
    expect(screen.getByTestId('terminal-error-notice')).toHaveTextContent('已在其他页面打开终端');
    expect(screen.queryByTestId('terminal-reopen-error')).toBeNull();
    expect(onRequestToken).not.toHaveBeenCalled();

    act(() => socket.fire('pty:error', { ptyId: 's1:p1', code: 'TAKEOVER_NOT_ACTIVE' }));
    expect(onErrorCode).toHaveBeenLastCalledWith('TAKEOVER_NOT_ACTIVE');
    expect(screen.getByTestId('terminal-error-notice')).toHaveTextContent('接管已结束');
  });

  it('onConnectionReady 提供 sendInput 写入终端 base64 数据，断开后 connected=false', () => {
    const onConnectionReady = vi.fn();
    render(
      <InteractiveTerminalPanel
        sessionId="s1"
        ptyId="s1:p1"
        token="tk-1"
        endpoint="http://ctrl"
        cwd="/ws/project"
        launchMode="PTY_CLI"
        attach
        onConnectionReady={onConnectionReady}
      />,
    );
    const socket = harness.ioInstances[0].socket;
    act(() => socket.fire('connect'));
    act(() =>
      socket.fire('pty:started', { ptyId: 's1:p1', shell: '/bin/zsh', cwd: '/ws/project', cols: 80, rows: 24, attached: true }),
    );
    const last = onConnectionReady.mock.calls.at(-1)?.[0] as { connected: boolean; sendInput: (text: string) => void };
    expect(last.connected).toBe(true);
    last.sendInput('hello\r');
    const payload = socket.lastEmit('pty:data') as { ptyId: string; data: string };
    expect(payload.ptyId).toBe('s1:p1');
    expect(Array.from(base64ToBytes(payload.data))).toEqual(Array.from(new TextEncoder().encode('hello\r')));
  });

  it('PTY_CLI 令牌失效自动补签 attach=true 并保留 activePtyId', async () => {
    const onPtyIdChange = vi.fn();
    const onRequestToken = vi.fn().mockResolvedValue({ ...TOKEN_2, ptyId: 's1:p1', launchMode: 'PTY_CLI', attach: true });
    render(
      <InteractiveTerminalPanel
        sessionId="s1"
        ptyId="s1:p1"
        token="tk-1"
        endpoint="http://ctrl"
        cwd="/ws/project"
        launchMode="PTY_CLI"
        attach
        onRequestToken={onRequestToken}
        onPtyIdChange={onPtyIdChange}
      />,
    );
    const socket = harness.ioInstances[0].socket;
    act(() => socket.fire('connect_error', new Error('TOKEN_INVALID')));
    await waitFor(() => expect(onRequestToken).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(harness.io).toHaveBeenCalledTimes(2));
    expect(harness.io.mock.calls[1][1]).toMatchObject({ auth: { token: 'tk-2' } });
    expect(onPtyIdChange).toHaveBeenCalledWith('s1:p1');
  });

  it('PTY_CLI exited 不再展示「重新开启」，保留退出提示与输出', () => {
    render(
      <InteractiveTerminalPanel
        sessionId="s1"
        ptyId="s1:p1"
        token="tk-1"
        endpoint="http://ctrl"
        cwd="/ws/project"
        launchMode="PTY_CLI"
        attach
        onRequestToken={vi.fn().mockResolvedValue(null)}
      />,
    );
    const socket = harness.ioInstances[0].socket;
    act(() => socket.fire('connect'));
    act(() =>
      socket.fire('pty:started', { ptyId: 's1:p1', shell: '/bin/zsh', cwd: '/ws/project', cols: 80, rows: 24, attached: true }),
    );
    act(() => socket.fire('pty:data', { ptyId: 's1:p1', data: btoa('last-output') }));
    act(() => socket.fire('pty:exit', { ptyId: 's1:p1', exitCode: 0, signal: null, reason: 'cli_exit' }));
    expect(screen.getByTestId('terminal-exit-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-reopen-exited')).toBeNull();
  });

  it('令牌补签失败时呈现可读错误（本地 null 与父层 tokenRequestError 均可）', async () => {
    const onRequestToken = vi.fn().mockResolvedValue(null);
    const { rerender } = render(
      <InteractiveTerminalPanel
        sessionId="s1"
        ptyId="s1:p1"
        token="tk-1"
        endpoint="http://ctrl"
        cwd="/ws/project"
        launchMode="PTY_CLI"
        attach
        onRequestToken={onRequestToken}
      />,
    );
    const socket = harness.ioInstances[0].socket;
    act(() => socket.fire('connect'));
    act(() => socket.fire('disconnect'));
    fireEvent.click(screen.getByTestId('terminal-reopen'));
    await waitFor(() => expect(screen.getByTestId('terminal-token-error')).toHaveTextContent('重新获取终端令牌失败'));
    rerender(
      <InteractiveTerminalPanel
        sessionId="s1"
        ptyId="s1:p1"
        token="tk-1"
        endpoint="http://ctrl"
        cwd="/ws/project"
        launchMode="PTY_CLI"
        attach
        onRequestToken={onRequestToken}
        tokenRequestError="当前控制器不支持终端 CLI 托管，请升级控制器"
      />,
    );
    expect(screen.getByTestId('terminal-token-error')).toHaveTextContent('当前控制器不支持终端 CLI 托管');
  });
});
