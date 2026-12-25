import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

const fake = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const socket = {
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler);
      return socket;
    }),
    emit: vi.fn(),
    disconnect: vi.fn(),
    connect: vi.fn(),
    close: vi.fn(),
  };
  return { handlers, socket };
});

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => fake.socket),
}));

vi.mock('./config.js', () => ({
  clearConfigKey: vi.fn(),
  saveKeyToConfig: vi.fn(),
  saveEndpointToConfig: vi.fn(),
  getResumeTokenFromConfig: vi.fn(),
  saveResumeTokenToConfig: vi.fn(),
  clearResumeTokenFromConfig: vi.fn(),
}));

vi.mock('./acp/bridge.js', async () => {
  const { EventEmitter } = await import('events');
  class FakeBridge extends EventEmitter {
    start = vi.fn().mockResolvedValue(undefined);
    resume = vi.fn().mockResolvedValue(undefined);
    forkSession = vi.fn().mockResolvedValue(undefined);
    setSessionTitle = vi.fn().mockResolvedValue(null);
    stop = vi.fn().mockResolvedValue(undefined);
    settlePendingOnDisconnect = vi.fn();
    syncProviders = vi.fn().mockResolvedValue(['zag']);
    fallbackToFiles = vi.fn().mockResolvedValue(undefined);
    cancelTerminal = vi.fn().mockResolvedValue(undefined);
  }
  return { AcpSessionBridge: FakeBridge };
});

vi.mock('./acp/spawner.js', () => ({
  AcpSpawner: class {
    pid = undefined;
    start = vi.fn();
    stop = vi.fn();
    closed = Promise.resolve();
    stdin = {};
    stdout = {};
  },
}));

import { connectToServer } from './socketio-client.js';
import { gatewayManager } from './gateway.js';

describe('socketio-client gateway negotiation and routing (Issue #891)', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.on.mockClear();
    fake.socket.emit.mockClear();
    fake.socket.disconnect.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(options: { handleWorkload?: boolean } = {}) {
    connectToServer('http://localhost:4001', 'controller-key', {
      serverName: 'test-controller',
      handshakeToken: 'controller-key',
      skipLocalMcpStart: true,
      persistConfig: false,
      ...options,
    });
    fake.handlers.get('connect')?.();
  }

  it('standard controller-api connection reports gatewayCapabilities {concurrentHttp, wsProxy}', async () => {
    setup({ handleWorkload: false });
    await vi.waitFor(() => {
      expect(fake.socket.emit).toHaveBeenCalledWith(
        'register',
        expect.objectContaining({
          gatewayCapabilities: { concurrentHttp: true, wsProxy: true },
        }),
      );
    });
  });

  it('worker (/worker) connection omits gatewayCapabilities for backward compatibility', async () => {
    setup({ handleWorkload: true });
    await vi.waitFor(() => {
      expect(fake.socket.emit).toHaveBeenCalledWith('register', expect.any(Object));
    });
    const registerCall = fake.socket.emit.mock.calls.find((call: unknown[]) => call[0] === 'register')!;
    expect(registerCall[1]).not.toHaveProperty('gatewayCapabilities');
  });

  it('routes port-forward:http:request / ws:* events to gatewayManager', () => {
    const httpSpy = vi.spyOn(gatewayManager, 'handleHttpRequest').mockImplementation(() => undefined);
    const wsOpenSpy = vi.spyOn(gatewayManager, 'handleWsOpen').mockImplementation(() => undefined);
    const wsDataSpy = vi.spyOn(gatewayManager, 'handleWsData').mockImplementation(() => undefined);
    const wsCloseSpy = vi.spyOn(gatewayManager, 'handleWsClose').mockImplementation(() => undefined);
    setup({ handleWorkload: false });

    const httpPayload = { requestId: 'r1', port: 3000, method: 'GET', path: '/', headers: {} };
    fake.handlers.get('port-forward:http:request')?.(httpPayload);
    expect(httpSpy).toHaveBeenCalledWith(httpPayload, fake.socket);

    const openPayload = { streamId: 's1', port: 3000, path: '/hmr', protocols: ['vite-hmr'] };
    fake.handlers.get('port-forward:ws:open')?.(openPayload);
    expect(wsOpenSpy).toHaveBeenCalledWith(openPayload, fake.socket);

    const dataPayload = { streamId: 's1', data: 'AA==', isBinary: true };
    fake.handlers.get('port-forward:ws:data')?.(dataPayload);
    expect(wsDataSpy).toHaveBeenCalledWith(dataPayload);

    const closePayload = { streamId: 's1', code: 1000, reason: 'bye' };
    fake.handlers.get('port-forward:ws:close')?.(closePayload);
    expect(wsCloseSpy).toHaveBeenCalledWith(closePayload);
  });

  it('disconnect triggers gatewayManager.closeAll() cleanup', () => {
    const closeAllSpy = vi.spyOn(gatewayManager, 'closeAll').mockImplementation(() => undefined);
    setup({ handleWorkload: false });
    fake.handlers.get('disconnect')?.('transport close');
    expect(closeAllSpy).toHaveBeenCalled();
  });
});
