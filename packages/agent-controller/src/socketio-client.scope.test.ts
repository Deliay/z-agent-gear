import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fake = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const socket = {
    on: vi.fn((event: string, handler: (...args: unknown[]) => unknown) => {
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

vi.mock('socket.io-client', () => ({ io: vi.fn(() => fake.socket) }));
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
  class FakeAcpSessionBridge extends EventEmitter {
    start = vi.fn().mockResolvedValue(undefined);
    resume = vi.fn().mockResolvedValue(undefined);
    forkSession = vi.fn().mockResolvedValue(undefined);
    stop = vi.fn().mockResolvedValue(undefined);
    settlePendingOnDisconnect = vi.fn();
  }
  return { AcpSessionBridge: FakeAcpSessionBridge };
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
import { ptyManager } from './pty-manager.js';
import { ScopeError } from './scope/errors.js';

const SCOPE = 'a'.repeat(24);
const CAPS = { supported: true, cgroupV2: true, dockerProxy: true, platform: 'linux' as const };

function createFakeScopeManager() {
  return {
    getCapabilities: vi.fn(async () => CAPS),
    adopt: vi.fn(async () => []),
    init: vi.fn(async () => ({
      cgroupV2: true,
      dockerProxy: true,
      tmpPath: '/tmp/scope/tmp',
      proxySocket: '/tmp/scope/docker.sock',
    })),
    release: vi.fn(async () => ({
      success: true,
      details: {
        cgroupKilled: true,
        containersRemoved: 0,
        networksRemoved: 0,
        volumesRemoved: 0,
        proxyStopped: true,
        tmpRemoved: true,
      },
    })),
    reconcile: vi.fn(async (desired: Array<{ scopeId: string; generation: number }>) =>
      desired.map((item) => ({ scopeId: item.scopeId, generation: item.generation, active: true, released: false })),
    ),
    buildScopeEnv: vi.fn((_id: string, base: NodeJS.ProcessEnv) => base),
    getCgroupPath: vi.fn(() => '/sys/fs/cgroup/zag-scope-' + SCOPE),
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('socketio-client resource scope (T-WFRS-GEAR5)', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.on.mockClear();
    fake.socket.emit.mockClear();
    vi.spyOn(ptyManager, 'probeAvailability').mockResolvedValue(true);
    vi.spyOn(ptyManager, 'isAvailable').mockReturnValue(true);
    vi.spyOn(ptyManager, 'open').mockResolvedValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports capabilities and always emits scope:adopted after registered (including empty list)', async () => {
    const scopeManager = createFakeScopeManager();
    connectToServer('http://localhost:4001', 'key', {
      serverName: 'test',
      handshakeToken: 'key',
      skipLocalMcpStart: true,
      handleWorkload: false,
      persistConfig: false,
      scopeManager: scopeManager as never,
    });
    await fake.handlers.get('connect')?.();
    const registerCall = fake.socket.emit.mock.calls.find((call) => call[0] === 'register');
    expect(registerCall?.[1]).toMatchObject({ resourceScopeCapabilities: CAPS });
    fake.socket.emit.mockClear();
    fake.handlers.get('registered')?.({ controllerId: 'controller-1' });
    await flush();
    expect(scopeManager.adopt).toHaveBeenCalledTimes(1);
    expect(fake.socket.emit).toHaveBeenCalledWith('scope:adopted', { scopes: [] });
  });

  it('handles scope:init/release/reconcile with whitelist validation and results', async () => {
    const scopeManager = createFakeScopeManager();
    connectToServer('http://localhost:4001', 'key', {
      serverName: 'test',
      handshakeToken: 'key',
      skipLocalMcpStart: true,
      handleWorkload: false,
      persistConfig: false,
      scopeManager: scopeManager as never,
    });
    await fake.handlers.get('scope:init')?.({
      requestId: 'r1',
      controllerId: 'ctl',
      scopeId: SCOPE,
      generation: 1,
      extra: 'ignored',
    });
    expect(scopeManager.init).toHaveBeenCalledWith(SCOPE, 1);
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'scope:init:result',
      expect.objectContaining({ requestId: 'r1', scopeId: SCOPE, success: true }),
    );
    await fake.handlers.get('scope:init')?.({ requestId: 'r2', scopeId: '../evil', generation: 1 });
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'scope:init:result',
      expect.objectContaining({ requestId: 'r2', success: false, error: 'INVALID_PAYLOAD' }),
    );
    scopeManager.init.mockRejectedValueOnce(new ScopeError('CGROUP_UNAVAILABLE'));
    await fake.handlers.get('scope:init')?.({ requestId: 'r3', scopeId: SCOPE, generation: 1 });
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'scope:init:result',
      expect.objectContaining({ requestId: 'r3', success: false, error: 'CGROUP_UNAVAILABLE' }),
    );
    await fake.handlers.get('scope:release')?.({ requestId: 'r4', scopeId: SCOPE, generation: 1 });
    expect(scopeManager.release).toHaveBeenCalledWith(SCOPE, 1);
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'scope:release:result',
      expect.objectContaining({ requestId: 'r4', scopeId: SCOPE, success: true }),
    );
    await fake.handlers.get('scope:reconcile')?.({
      requestId: 'r5',
      desired: [{ scopeId: SCOPE, generation: 1, action: 'KEEP', extra: true }],
    });
    expect(scopeManager.reconcile).toHaveBeenCalledWith([{ scopeId: SCOPE, generation: 1, action: 'KEEP' }]);
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'scope:reconcile:result',
      expect.objectContaining({ requestId: 'r5', scopes: [expect.objectContaining({ scopeId: SCOPE })] }),
    );
    await fake.handlers.get('scope:reconcile')?.({ requestId: 'r6', desired: [{ scopeId: 'bad' }] });
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'scope:reconcile:result',
      expect.objectContaining({ requestId: 'r6', success: false, error: 'INVALID_PAYLOAD' }),
    );
  });

  it('preserves old behavior without injected ScopeManager and forwards pty resourceScopeId', async () => {
    connectToServer('http://localhost:4001', 'key', {
      serverName: 'test',
      handshakeToken: 'key',
      skipLocalMcpStart: true,
      handleWorkload: false,
      persistConfig: false,
    });
    await fake.handlers.get('connect')?.();
    const registerCall = fake.socket.emit.mock.calls.find((call) => call[0] === 'register');
    expect(registerCall?.[1]).not.toHaveProperty('resourceScopeCapabilities');
    expect(fake.handlers.has('scope:init')).toBe(false);
    await fake.handlers.get('pty:open')?.({
      ptyId: 'p1',
      sessionId: 's1',
      cwd: '/repo',
      resourceScopeId: SCOPE,
    });
    expect(ptyManager.open).toHaveBeenCalledWith(
      expect.not.objectContaining({ resourceScopeId: SCOPE }),
      expect.any(Object),
    );
  });

  it('forwards valid pty resourceScopeId only when scope manager is injected', async () => {
    const scopeManager = createFakeScopeManager();
    connectToServer('http://localhost:4001', 'key', {
      serverName: 'test',
      handshakeToken: 'key',
      skipLocalMcpStart: true,
      handleWorkload: false,
      persistConfig: false,
      scopeManager: scopeManager as never,
    });
    await fake.handlers.get('pty:open')?.({
      ptyId: 'p1',
      sessionId: 's1',
      cwd: '/repo',
      resourceScopeId: SCOPE,
    });
    expect(ptyManager.open).toHaveBeenCalledWith(
      expect.objectContaining({ resourceScopeId: SCOPE }),
      expect.any(Object),
    );
  });
});
