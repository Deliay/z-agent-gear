import { describe, it, expect, vi } from 'vitest';
import { setViewport, expectNoHorizontalOverflow, renderWithProviders } from '@/test/browser';

const socketHarness = vi.hoisted(() => {
  interface FakeSocket {
    connected: boolean;
    on: (event: string, handler: (...args: unknown[]) => void) => FakeSocket;
    emit: (event: string, payload?: unknown) => FakeSocket;
    removeAllListeners: () => FakeSocket;
    disconnect: () => FakeSocket;
    fire: (event: string, payload?: unknown) => void;
    lastEmit: (event: string) => unknown;
    emitted: Array<{ event: string; payload?: unknown }>;
  }

  function createFakeSocket(): FakeSocket {
    const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    const emitted: Array<{ event: string; payload?: unknown }> = [];
    const socket: FakeSocket = {
      connected: false,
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
      disconnect() {
        socket.connected = false;
        return socket;
      },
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

  const instances: Array<{ url: string; socket: FakeSocket }> = [];
  const io = vi.fn((url: string) => {
    const socket = createFakeSocket();
    instances.push({ url, socket });
    return socket;
  });
  return { io, instances };
});

vi.mock('socket.io-client', () => ({ io: socketHarness.io }));

import { InteractiveTerminalPanel } from './InteractiveTerminalPanel';

function renderPanel() {
  return renderWithProviders(
    <div className="min-h-dvh w-full bg-background p-3">
      <div className="h-96 w-full min-w-0">
        <InteractiveTerminalPanel
          sessionId="s1"
          ptyId="s1:pty-1"
          token="tk-1"
          endpoint="http://controller.local"
          cwd="/workspace/project"
        />
      </div>
    </div>,
    { withToaster: false },
  );
}

async function waitForXterm(): Promise<void> {
  await vi.waitFor(() => {
    expect(document.querySelector('.xterm')).not.toBeNull();
  });
}

describe('交互式终端真实浏览器布局（T-PTYWB）', () => {
  it('T-PTYWB1 真实 xterm 挂载 + fit/ResizeObserver 自适应，窄视口无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const screen = await renderPanel();
    await waitForXterm();

    const socket = socketHarness.instances[0].socket;
    socket.fire('connect');
    socket.fire('pty:started', {
      ptyId: 's1:pty-1',
      shell: '/bin/bash',
      cwd: '/workspace/project',
      cols: 40,
      rows: 20,
    });
    await expect.element(screen.getByTestId('terminal-status-label')).toHaveTextContent('已就绪');
    expectNoHorizontalOverflow(document.documentElement);

    // 视口放大触发 ResizeObserver → fit → pty:resize（真实自适应）
    await setViewport('DESKTOP');
    await vi.waitFor(() => {
      const resize = socket.lastEmit('pty:resize') as { cols?: number; rows?: number } | undefined;
      expect(resize?.cols ?? 0).toBeGreaterThan(0);
      expect(resize?.rows ?? 0).toBeGreaterThan(0);
    });
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-PTYWB2 明暗双态切换渲染稳定且无横向溢出', async () => {
    await setViewport('DESKTOP');
    const screen = await renderPanel();
    await waitForXterm();

    const root = screen.getByTestId('interactive-terminal-panel');
    await vi.waitFor(() => expect(root.element().getAttribute('data-theme')).toBe('light'));

    document.documentElement.classList.add('dark');
    await vi.waitFor(() => expect(root.element().getAttribute('data-theme')).toBe('dark'));
    document.documentElement.classList.remove('dark');

    expectNoHorizontalOverflow(document.documentElement);
  });
});
