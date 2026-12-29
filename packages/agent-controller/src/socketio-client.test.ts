import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const nativeTuiFixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));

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

// 用可控 fake bridge 验证 reconcile / disconnect 的生命周期接线（不启动真实 ACP 进程）
const fakeBridges = vi.hoisted(() => ({ instances: [] as Array<Record<string, unknown>> }));
vi.mock('./acp/bridge.js', async () => {
  const { EventEmitter } = await import('events');
  class FakeAcpSessionBridge extends EventEmitter {
    start = vi.fn().mockResolvedValue(undefined);
    resume = vi.fn().mockResolvedValue(undefined);
    forkSession = vi.fn().mockResolvedValue(undefined);
    setSessionTitle = vi.fn().mockResolvedValue(null);
    stop = vi.fn().mockResolvedValue(undefined);
    settlePendingOnDisconnect = vi.fn();
    syncProviders = vi.fn().mockResolvedValue(['zag']);
    fallbackToFiles = vi.fn().mockResolvedValue(undefined);
    cancelTerminal = vi.fn().mockResolvedValue(undefined);
    constructor() {
      super();
      fakeBridges.instances.push(this as unknown as Record<string, unknown>);
    }
  }
  return { AcpSessionBridge: FakeAcpSessionBridge };
});

vi.mock('./acp/spawner.js', () => ({
  AcpSpawner: class {
    pid = undefined as number | undefined;
    start = vi.fn();
    stop = vi.fn();
    closed = Promise.resolve();
    stdin = {};
    stdout = {};
  },
}));

import { buildAcpInitResult, cloudHostReconnectDelay, connectToServer } from './socketio-client.js';
import { processRegistry } from './acp/process-registry.js';
import { ptyManager } from './pty-manager.js';
import { McpRelay } from './mcp/relay.js';
import { clearConfigKey, clearResumeTokenFromConfig } from './config.js';

function errorHandler(): (payload: { code: string; message: string }) => void {
  const handler = fake.handlers.get('error');
  if (!handler) throw new Error('error handler not registered');
  return handler as (payload: { code: string; message: string }) => void;
}

function shutdownHandler(): (payload: { reason: string }) => void {
  const handler = fake.handlers.get('shutdown');
  if (!handler) throw new Error('shutdown handler not registered');
  return handler as (payload: { reason: string }) => void;
}

function setup(
  withShutdown = true,
  logger?: { debug: (...args: unknown[]) => void; info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void; error: (...args: unknown[]) => void },
) {
  const onShutdown = vi.fn();
  connectToServer('http://localhost:4001', 'controller-key', {
    serverName: 'test-controller',
    handshakeToken: 'controller-key',
    skipLocalMcpStart: true,
    handleWorkload: false,
    persistConfig: false,
    ...(withShutdown ? { onShutdown } : {}),
    ...(logger ? { logger: logger as never } : {}),
  });
  return { onShutdown };
}

describe('cloud-host reconnect backoff (C-3)', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.on.mockClear();
    fake.socket.emit.mockClear();
    fake.socket.disconnect.mockClear();
    fake.socket.connect.mockClear();
    fake.socket.close.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('backs off exponentially from 1s and caps at 30s', () => {
    expect(cloudHostReconnectDelay(0)).toBe(1000);
    expect(cloudHostReconnectDelay(1)).toBe(2000);
    expect(cloudHostReconnectDelay(2)).toBe(4000);
    expect(cloudHostReconnectDelay(4)).toBe(16000);
    expect(cloudHostReconnectDelay(5)).toBe(30000);
    expect(cloudHostReconnectDelay(10)).toBe(30000);
  });

  it('KEY_ALREADY_ONLINE reconnects in cloud-host mode after 1s then 2s', () => {
    const { onShutdown } = setup(true);
    const handler = errorHandler();

    handler({ code: 'KEY_ALREADY_ONLINE', message: 'Key already has an active session' });

    expect(fake.socket.disconnect).toHaveBeenCalledTimes(1);
    expect(onShutdown).not.toHaveBeenCalled();
    expect(fake.socket.connect).not.toHaveBeenCalled();

    vi.advanceTimersByTime(999);
    expect(fake.socket.connect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fake.socket.connect).toHaveBeenCalledTimes(1);

    // 再次冲突：退避翻倍到 2s
    handler({ code: 'KEY_ALREADY_ONLINE', message: 'Key already has an active session' });
    vi.advanceTimersByTime(1999);
    expect(fake.socket.connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fake.socket.connect).toHaveBeenCalledTimes(2);
  });

  it('escalates backoff across real connect→error cycles (R2-6)', () => {
    setup(true);
    const handler = errorHandler();

    // 第一次冲突：1s
    handler({ code: 'KEY_ALREADY_ONLINE', message: 'busy' });
    vi.advanceTimersByTime(1000);
    expect(fake.socket.connect).toHaveBeenCalledTimes(1);

    // 真实时序：先 connect，再收到 KEY_ALREADY_ONLINE；不得因 connect 归零
    fake.handlers.get('connect')?.();
    handler({ code: 'KEY_ALREADY_ONLINE', message: 'busy' });
    vi.advanceTimersByTime(1999);
    expect(fake.socket.connect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fake.socket.connect).toHaveBeenCalledTimes(2);

    // 注册成功（registered）才重置：下一轮恢复 1s
    fake.handlers.get('registered')?.({ controllerId: 'c-1' });
    handler({ code: 'KEY_ALREADY_ONLINE', message: 'busy' });
    vi.advanceTimersByTime(999);
    expect(fake.socket.connect).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(fake.socket.connect).toHaveBeenCalledTimes(3);
  });

  it('does not reconnect after a normal shutdown (timer is cleared)', () => {
    const { onShutdown } = setup(true);
    errorHandler()({ code: 'KEY_ALREADY_ONLINE', message: 'busy' });

    shutdownHandler()({ reason: 'server requested shutdown' });

    expect(onShutdown).toHaveBeenCalledWith({ reason: 'server requested shutdown' });
    vi.advanceTimersByTime(60_000);
    expect(fake.socket.connect).not.toHaveBeenCalled();
  });

  it('keeps legacy behaviour outside cloud-host mode (no manual reconnect)', () => {
    setup(false);
    errorHandler()({ code: 'KEY_ALREADY_ONLINE', message: 'busy' });

    expect(fake.socket.disconnect).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(fake.socket.connect).not.toHaveBeenCalled();
  });

  it('forwards error paths with failure-prefixed reasons for exit-code classification', () => {
    const { onShutdown } = setup(true);

    errorHandler()({ code: 'VERSION_MISMATCH', message: 'too old' });
    expect(onShutdown).toHaveBeenCalledWith({ reason: 'version_mismatch: too old' });

    const second = setup(true);
    errorHandler()({ code: 'REGISTER_FAILED', message: 'boom' });
    expect(second.onShutdown).toHaveBeenCalledWith({ reason: 'error: REGISTER_FAILED' });
  });
});

describe('SESSION_REPLACED (session takeover)', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.on.mockClear();
    fake.socket.emit.mockClear();
    fake.socket.disconnect.mockClear();
    fake.socket.connect.mockClear();
    fake.socket.close.mockClear();
    vi.mocked(clearConfigKey).mockClear();
    vi.mocked(clearResumeTokenFromConfig).mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T-ST10a: local mode does not reconnect, keeps the key, and exits 42', () => {
    setup(false);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);

    expect(() => errorHandler()({ code: 'SESSION_REPLACED', message: 'replaced' })).toThrow('exit:42');

    expect(fake.socket.disconnect).toHaveBeenCalledTimes(1);
    expect(clearConfigKey).not.toHaveBeenCalled();
    expect(clearResumeTokenFromConfig).not.toHaveBeenCalled();

    vi.advanceTimersByTime(60_000);
    expect(fake.socket.connect).not.toHaveBeenCalled();
  });

  it('T-ST10b: cloud-host mode notifies the supervisor with session_replaced and never reconnects', () => {
    const { onShutdown } = setup(true);

    errorHandler()({ code: 'SESSION_REPLACED', message: 'replaced' });

    expect(onShutdown).toHaveBeenCalledWith({ reason: 'session_replaced' });
    expect(fake.socket.disconnect).toHaveBeenCalledTimes(1);
    expect(clearConfigKey).not.toHaveBeenCalled();
    expect(clearResumeTokenFromConfig).not.toHaveBeenCalled();

    vi.advanceTimersByTime(60_000);
    expect(fake.socket.connect).not.toHaveBeenCalled();
  });
});

describe('idle-path exit codes (contract §3.7)', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.on.mockClear();
    fake.socket.emit.mockClear();
    fake.socket.disconnect.mockClear();
    fake.socket.close.mockClear();
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('unregistered exits 42 (server termination)', () => {
    setup(false);
    expect(() => fake.handlers.get('unregistered')?.()).toThrow('exit:42');
  });

  it('server shutdown exits 42, failure shutdown exits 1', () => {
    setup(false);
    expect(() => shutdownHandler()({ reason: 'server requested shutdown' })).toThrow('exit:42');

    fake.handlers.clear();
    setup(false);
    expect(() => shutdownHandler()({ reason: 'error: REGISTER_FAILED' })).toThrow('exit:1');
  });

  it('error INVALID_TOKEN exits 42 instead of the generic failure code', () => {
    setup(false);
    expect(() => errorHandler()({ code: 'INVALID_TOKEN', message: 'token expired' })).toThrow('exit:42');
  });

  it('connect_error INVALID_TOKEN exits 42', () => {
    setup(false);
    const error = Object.assign(new Error('INVALID_TOKEN'), { data: { code: 'INVALID_TOKEN' } });
    expect(() => fake.handlers.get('connect_error')?.(error)).toThrow('exit:42');
  });
});

describe('buildAcpInitResult', () => {
  it('T-SC1: payload 带 capabilities 时透传，既有字段一个不少', () => {
    const capabilities = {
      protocolVersion: 1,
      agentInfo: { name: 'OpenCode', version: '2.0.31' },
      features: [{ id: 'session.load', status: 'supported', detail: null }],
      raw: { agentCapabilities: {}, authMethods: [], clientCapabilities: {} },
    };
    const payload = {
      sessionId: 'sess-1',
      acpSessionId: 'acp-1',
      modes: [{ id: 'build', name: 'Build' }],
      currentModeId: 'build',
      currentModel: { id: 'm1', name: 'M1' },
      availableModels: [{ id: 'm1', name: 'M1' }],
      currentModelId: 'm1',
      configOptions: [{ id: 'model', type: 'select' }],
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      agentInfo: { name: 'OpenCode', version: '2.0.31' },
      authMethods: [{ id: 'login', kind: 'agent' }],
      supportsAdditionalDirectories: true,
      capabilities,
    };

    const result = buildAcpInitResult(payload);

    expect(result.capabilities).toEqual(capabilities);
    expect(result.modes).toEqual(payload.modes);
    expect(result.currentModeId).toBe('build');
    expect(result.currentModel).toEqual(payload.currentModel);
    expect(result.availableModels).toEqual(payload.availableModels);
    expect(result.currentModelId).toBe('m1');
    expect(result.configOptions).toEqual(payload.configOptions);
    expect(result.promptCapabilities).toEqual(payload.promptCapabilities);
    expect(result.agentInfo).toEqual(payload.agentInfo);
    expect(result.authMethods).toEqual(payload.authMethods);
    expect(result.supportsAdditionalDirectories).toBe(true);
    // requestId/sessionId/success 由调用处补充，纯函数不负责
    expect(result).not.toHaveProperty('requestId');
  });

  it('T-SC2: 旧 payload 不带 capabilities 时结果不含该键（零退化）', () => {
    const result = buildAcpInitResult({
      modes: [],
      availableModels: [],
      configOptions: [],
    });

    expect(result).not.toHaveProperty('capabilities');
    expect(result.modes).toEqual([]);
    expect(result.availableModels).toEqual([]);
    expect(result.configOptions).toEqual([]);
    expect(result).not.toHaveProperty('currentModeId');
    expect(result).not.toHaveProperty('agentInfo');
    expect(result).not.toHaveProperty('contextDelivery');
  });

  it('T-HOFB2: contextDelivery 仅存在时透传（additive；非交接启动不携带）', () => {
    expect(buildAcpInitResult({ contextDelivery: 'first_message' })).toMatchObject({
      contextDelivery: 'first_message',
    });
    expect(buildAcpInitResult({ contextDelivery: 'failed' })).toMatchObject({
      contextDelivery: 'failed',
    });
    expect(buildAcpInitResult({})).not.toHaveProperty('contextDelivery');
  });
});

describe('ACP bridge lifecycle wiring (reconcile / disconnect)', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fakeBridges.instances.length = 0;
    fake.socket.emit.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function startBridge(sessionId: string) {
    setup(true);
    fake.handlers.get('acp:start')?.({
      requestId: `req-${sessionId}`,
      sessionId,
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => {
      expect(fakeBridges.instances.length).toBe(1);
    });
    return fakeBridges.instances[0] as unknown as {
      stop: ReturnType<typeof vi.fn>;
      settlePendingOnDisconnect: ReturnType<typeof vi.fn>;
      cancelTerminal: ReturnType<typeof vi.fn>;
    };
  }

  it('T-TSS1 acp:terminal:cancel 路由到对应 bridge', async () => {
    const bridge = await startBridge('sess-terminal-cancel');
    await vi.waitFor(() => {
      fake.handlers.get('acp:terminal:cancel')?.({
        sessionId: 'sess-terminal-cancel',
        terminalId: 'term-1',
        requestId: 'terminalcancel_1',
      });
      expect(bridge.cancelTerminal).toHaveBeenCalledWith({
        sessionId: 'sess-terminal-cancel',
        terminalId: 'term-1',
        requestId: 'terminalcancel_1',
      });
    });
  });

  it('T-TSS2 bridge 缺失时直接回 TERMINAL_NOT_FOUND', async () => {
    setup(true);
    fake.socket.emit.mockClear();
    fake.handlers.get('acp:terminal:cancel')?.({
      sessionId: 'sess-missing',
      terminalId: 'term-1',
      requestId: 'terminalcancel_missing',
    });

    expect(fake.socket.emit).toHaveBeenCalledWith('acp:terminal:cancel:result', expect.objectContaining({
      requestId: 'terminalcancel_missing',
      sessionId: 'sess-missing',
      terminalId: 'term-1',
      success: false,
      error: { code: 'TERMINAL_NOT_FOUND', message: expect.any(String) },
    }));
  });

  /** 由 acp:resume 创建旧 bridge：其内联/onStopped 监听器属于 resume 路径（R8a） */
  async function startBridgeViaResume(sessionId: string) {
    setup(true);
    fake.handlers.get('acp:resume')?.({
      requestId: `resume-${sessionId}`,
      sessionId,
      serverType: 'opencode',
      cwd: '/tmp',
      externalSessionId: 'ext-r8',
    });
    await vi.waitFor(() => {
      expect(fakeBridges.instances.length).toBe(1);
    });
    return fakeBridges.instances[0] as unknown as {
      stop: ReturnType<typeof vi.fn>;
      settlePendingOnDisconnect: ReturnType<typeof vi.fn>;
      emit: (event: string, payload: unknown) => void;
    };
  }

  it('N3-reconcile: 对账杀会话调用 bridge.stop()（收敛 pending，不再迟发 timeout）', async () => {
    const bridge = await startBridge('sess-reconcile');
    processRegistry.register('sess-reconcile', { pid: 999999, cwd: '/tmp', acpServerType: 'opencode' });

    fake.handlers.get('acp:reconcile')?.({
      activeSessionIds: [],
      pendingKillSessionIds: ['sess-reconcile'],
    });
    await vi.waitFor(() => {
      expect(bridge.stop).toHaveBeenCalledWith({ silent: true });
    });
    expect(bridge.settlePendingOnDisconnect).toHaveBeenCalled();

    processRegistry.deregister('sess-reconcile');
    expect(fake.socket.emit).not.toHaveBeenCalledWith('acp:elicitation:resolved', expect.anything());
    expect(fake.socket.emit).not.toHaveBeenCalledWith('acp:stopped', expect.anything());
  });

  it('R1: 同 sessionId 重建后旧 bridge 的迟到 stopped 不影响新会话', async () => {
    const unregisterSpy = vi.spyOn(McpRelay.prototype, 'unregisterSession');
    const oldBridge = await startBridge('sess-replace');
    // 同 sessionId 再次 acp:start：旧 bridge 被 silent 停掉并新建
    fake.handlers.get('acp:start')?.({
      requestId: 'req-new',
      sessionId: 'sess-replace',
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => {
      expect(fakeBridges.instances.length).toBe(2);
    });
    processRegistry.register('sess-replace', { pid: 123456, cwd: '/tmp', acpServerType: 'opencode' });
    fake.socket.emit.mockClear();

    // 旧 bridge 迟到 stopped（例如 5s race 后 emitStopped）：内联监听器与 onStopped 的
    // 持有权守卫都必须拦住，不得注销新会话的 process registry / MCP relay 注册。
    (oldBridge as unknown as { emit: (event: string, payload: unknown) => void })
      .emit('acp:stopped', { sessionId: 'sess-replace', reason: 'user_close' });

    expect(processRegistry.get('sess-replace')).toBeDefined();
    expect(unregisterSpy).not.toHaveBeenCalledWith('sess-replace');
    expect(fake.socket.emit).not.toHaveBeenCalledWith('acp:start:result', expect.anything());
    processRegistry.deregister('sess-replace');
  });

  it('R6a-空档: 替换 delete→set 窗口（current===undefined）旧 stopped 不注销注册/relay', async () => {
    const unregisterSpy = vi.spyOn(McpRelay.prototype, 'unregisterSession');
    const oldBridge = await startBridge('sess-gap');
    processRegistry.register('sess-gap', { pid: 654321, cwd: '/tmp', acpServerType: 'opencode' });

    let releaseStop!: () => void;
    (oldBridge as unknown as { stop: ReturnType<typeof vi.fn> }).stop.mockReturnValueOnce(
      new Promise<void>((resolve) => { releaseStop = resolve; }),
    );
    // 替换路径：delete 后 await 旧 stop，此时 acpBridges 处于「无当前 bridge」空档
    const restartPromise = (fake.handlers.get('acp:start') as unknown as (
      payload: Record<string, unknown>,
    ) => Promise<void>)({
      requestId: 'req-gap',
      sessionId: 'sess-gap',
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => {
      expect((oldBridge as unknown as { stop: ReturnType<typeof vi.fn> }).stop).toHaveBeenCalledWith({ silent: true });
    });

    (oldBridge as unknown as { emit: (event: string, payload: unknown) => void })
      .emit('acp:stopped', { sessionId: 'sess-gap', reason: 'user_close' });

    expect(processRegistry.get('sess-gap')).toBeDefined();
    expect(unregisterSpy).not.toHaveBeenCalledWith('sess-gap');
    releaseStop();
    await restartPromise;
    processRegistry.deregister('sess-gap');
  });

  it('R6a-resume: resume 替换同 sessionId 后旧 stopped 不注销新会话注册/relay', async () => {
    const unregisterSpy = vi.spyOn(McpRelay.prototype, 'unregisterSession');
    const oldBridge = await startBridge('sess-resume-replace');
    processRegistry.register('sess-resume-replace', { pid: 777777, cwd: '/tmp', acpServerType: 'opencode' });

    (fake.handlers.get('acp:resume') as unknown as (payload: Record<string, unknown>) => Promise<void>)({
      requestId: 'req-resume',
      sessionId: 'sess-resume-replace',
      serverType: 'opencode',
      cwd: '/tmp',
      externalSessionId: 'ext-1',
    });
    await vi.waitFor(() => expect(fakeBridges.instances.length).toBe(2));
    fake.socket.emit.mockClear();

    (oldBridge as unknown as { emit: (event: string, payload: unknown) => void })
      .emit('acp:stopped', { sessionId: 'sess-resume-replace', reason: 'error' });

    expect(processRegistry.get('sess-resume-replace')).toBeDefined();
    expect(unregisterSpy).not.toHaveBeenCalledWith('sess-resume-replace');
    expect(fake.socket.emit).not.toHaveBeenCalledWith('acp:resume:result', expect.anything());
    processRegistry.deregister('sess-resume-replace');
  });

  it('R8a: resume 创建的旧 bridge 在替换空档迟到 stopped 不注销 registry/relay、不发 resume result', async () => {
    const unregisterSpy = vi.spyOn(McpRelay.prototype, 'unregisterSession');
    const oldBridge = await startBridgeViaResume('sess-r8');
    processRegistry.register('sess-r8', { pid: 888888, cwd: '/tmp', acpServerType: 'opencode' });

    let releaseStop!: () => void;
    oldBridge.stop.mockReturnValueOnce(new Promise<void>((resolve) => { releaseStop = resolve; }));
    const restartPromise = (fake.handlers.get('acp:start') as unknown as (
      payload: Record<string, unknown>,
    ) => Promise<void>)({
      requestId: 'req-r8',
      sessionId: 'sess-r8',
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => {
      expect(oldBridge.stop).toHaveBeenCalledWith({ silent: true });
    });

    // 替换 delete→set 空档：resume 路径的内联 + onStopped 监听器都会被触达
    oldBridge.emit('acp:stopped', { sessionId: 'sess-r8', reason: 'error' });

    expect(processRegistry.get('sess-r8')).toBeDefined();
    expect(unregisterSpy).not.toHaveBeenCalledWith('sess-r8');
    expect(fake.socket.emit).not.toHaveBeenCalledWith('acp:resume:result', expect.anything());

    releaseStop();
    await restartPromise;
    processRegistry.deregister('sess-r8');
  });

  it('R6c: acp:stop 在途时同 sessionId 被替换，迟到 ack 不得发 acp:stopped', async () => {
    const oldBridge = await startBridge('sess-stop-replace');
    let releaseStop!: () => void;
    (oldBridge as unknown as { stop: ReturnType<typeof vi.fn> }).stop.mockReturnValueOnce(
      new Promise<void>((resolve) => { releaseStop = resolve; }),
    );

    const stopHandler = fake.handlers.get('acp:stop') as unknown as (
      payload: { sessionId: string; ackRequired: boolean },
    ) => Promise<void>;
    const stopPromise = stopHandler({ sessionId: 'sess-stop-replace', ackRequired: true });

    // 替换路径：同 sessionId 重新 acp:start（旧 bridge.stop 第二次调用走 mockResolvedValue）
    fake.handlers.get('acp:start')?.({
      requestId: 'req-shift',
      sessionId: 'sess-stop-replace',
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => expect(fakeBridges.instances.length).toBe(2));

    releaseStop();
    await stopPromise;

    expect(fake.socket.emit).not.toHaveBeenCalledWith('acp:stopped', expect.anything());
  });

  it('N3-disconnect: 断线时对每个 bridge 调用 settlePendingOnDisconnect（socket.io 不缓存迟到 timeout）', async () => {
    const bridge = await startBridge('sess-disconnect');

    fake.handlers.get('disconnect')?.('transport close');

    expect(bridge.settlePendingOnDisconnect).toHaveBeenCalledTimes(1);
  });
});

describe('fs:read-file 事件（T-RF8）', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.emit.mockClear();
    setup();
  });

  it('fs:read-file → fs:read-file:result 回包 requestId 与结果透传', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const { fsHandler } = await import('./fs-handler.js');

    const dir = mkdtempSync(join(tmpdir(), 'sio-read-'));
    writeFileSync(join(dir, 'a.txt'), 'content');
    fsHandler.registerAllowedPath(dir);
    try {
      const handler = fake.handlers.get('fs:read-file') as (payload: unknown) => Promise<void>;
      expect(handler).toBeDefined();

      await handler({ requestId: 'r1', path: join(dir, 'a.txt') });
      expect(fake.socket.emit).toHaveBeenCalledWith('fs:read-file:result', {
        requestId: 'r1',
        success: true,
        content: 'content',
        truncated: false,
        sizeBytes: 7,
      });

      await handler({ requestId: 'r2', path: '/etc/passwd' });
      expect(fake.socket.emit).toHaveBeenCalledWith('fs:read-file:result', {
        requestId: 'r2',
        success: false,
        error: 'not found',
      });
    } finally {
      fsHandler.unregisterAllowedPath(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('workflow-templates:scan 事件注册（契约 §3.27/§3.28）', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.emit.mockClear();
  });

  it('T-WT9 收到 workflow-templates:scan → 回 workflow-templates:scan:result（requestId + 扫描结果）', async () => {
    setup(true);
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');

    const dir = mkdtempSync(join(tmpdir(), 'sio-wt-'));
    mkdirSync(join(dir, '.zag', 'workflow', 'templates'), { recursive: true });
    writeFileSync(join(dir, '.zag', 'workflow', 'templates', 'a.json'), '{"name":"a"}');
    try {
      const handler = fake.handlers.get('workflow-templates:scan') as (payload: unknown) => Promise<void>;
      expect(handler).toBeDefined();

      await handler({ requestId: 'r-wt', path: dir });

      expect(fake.socket.emit).toHaveBeenCalledWith('workflow-templates:scan:result', {
        requestId: 'r-wt',
        success: true,
        templates: [{ fileName: 'a.json', content: '{"name":"a"}' }],
        truncated: false,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('knowledge-bases:scan 事件注册（契约 §3.29/§3.30）', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.emit.mockClear();
  });

  it('T-RKB-SCAN9 收到 knowledge-bases:scan → 回 knowledge-bases:scan:result（requestId + 扫描结果）', async () => {
    const scanLogger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    setup(true, scanLogger);
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');

    const dir = mkdtempSync(join(tmpdir(), 'sio-rkb-'));
    const kbDir = join(dir, '.zag', 'knowledges', 'team-rules');
    mkdirSync(join(kbDir, 'guides'), { recursive: true });
    writeFileSync(join(kbDir, 'knowledge-base.json'), '{"name":"团队规范"}');
    writeFileSync(join(kbDir, 'guides', 'git.md'), '---\ntitle: Git\n---\n# Git');
    try {
      const handler = fake.handlers.get('knowledge-bases:scan') as (
        payload: unknown,
      ) => Promise<void>;
      expect(handler).toBeDefined();

      await handler({ requestId: 'r-rkb', path: dir });

      expect(fake.socket.emit).toHaveBeenCalledWith('knowledge-bases:scan:result', {
        requestId: 'r-rkb',
        success: true,
        sources: [
          {
            source: 'zag',
            knowledgeBases: [
              {
                folder: 'team-rules',
                schema: '{"name":"团队规范"}',
                documents: [{ path: 'guides/git.md', content: '---\ntitle: Git\n---\n# Git' }],
                truncated: false,
              },
            ],
            truncated: false,
          },
          { source: 'docs', knowledgeBases: [], truncated: false },
          { source: 'docs-root', knowledgeBases: [], truncated: false },
          { source: 'zag-bots', knowledgeBases: [], truncated: false },
        ],
        truncated: false,
      });

      // T-RKB-SCAN10 日志不含文档内容/schema 内容
      const scanLog = scanLogger.info.mock.calls.find(
        ([payload]) => (payload as { event?: string })?.event === 'knowledge_bases_scan',
      );
      expect(scanLog).toBeDefined();
      const serializedLogs = JSON.stringify(scanLogger.info.mock.calls);
      expect(serializedLogs).not.toContain('团队规范');
      expect(serializedLogs).not.toContain('# Git');
      expect(serializedLogs).not.toContain('guides/git.md');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('acp:providers:sync 动态同步（T-PRVS1）', () => {
  const SPEC = {
    version: 1,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    gateway: { baseUrl: 'http://gw/v1', dialect: 'openai-completions' },
    token: { type: 'api_key', value: 'zag_sk_dynamic' },
    entries: [{ id: 'zag', name: 'Agent Gear', api: 'openai-completions', url: 'http://gw/v1' }],
  };

  beforeEach(() => {
    fake.handlers.clear();
    fakeBridges.instances.length = 0;
    fake.socket.emit.mockClear();
    delete process.env.ZAG_ACP_PROVIDERS_SYNC;
  });

  afterEach(() => {
    delete process.env.ZAG_ACP_PROVIDERS_SYNC;
    vi.restoreAllMocks();
  });

  async function bridgeFor(sessionId: string) {
    setup(true);
    fake.handlers.get('acp:start')?.({
      requestId: `req-${sessionId}`,
      sessionId,
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => {
      expect(fakeBridges.instances.length).toBe(1);
    });
    return fakeBridges.instances[0] as unknown as {
      syncProviders: ReturnType<typeof vi.fn>;
      fallbackToFiles: ReturnType<typeof vi.fn>;
    };
  }

  function lastResult(): Record<string, unknown> {
    const call = fake.socket.emit.mock.calls.find(
      ([event]) => event === 'acp:providers:sync:result',
    ) as [string, Record<string, unknown>] | undefined;
    return call?.[1] ?? {};
  }

  function syncHandler(): (payload: unknown) => Promise<void> {
    return fake.handlers.get('acp:providers:sync') as (payload: unknown) => Promise<void>;
  }

  it('主机灰度关闭：回 file-sync 空应答，不调用注入', async () => {
    const bridge = await bridgeFor('sess-ps-off');
    await syncHandler()({ requestId: 'r-off', sessionId: 'sess-ps-off', spec: SPEC });

    expect(lastResult()).toMatchObject({
      requestId: 'r-off',
      sessionId: 'sess-ps-off',
      success: true,
      injected: false,
      providerAccessMode: 'file-sync',
      appliedProviderIds: [],
    });
    expect(bridge.syncProviders).not.toHaveBeenCalled();
  });

  it('主机灰度开启 + 注入成功：protocol 且回传 appliedProviderIds', async () => {
    process.env.ZAG_ACP_PROVIDERS_SYNC = 'on';
    const bridge = await bridgeFor('sess-ps-ok');
    await syncHandler()({ requestId: 'r-ok', sessionId: 'sess-ps-ok', spec: SPEC });

    expect(bridge.syncProviders).toHaveBeenCalledWith(SPEC);
    expect(lastResult()).toMatchObject({
      requestId: 'r-ok',
      success: true,
      injected: true,
      providerAccessMode: 'protocol',
      appliedProviderIds: ['zag'],
    });
  });

  it('注入失败：回退反投影重写文件并回错误码（含脱敏）', async () => {
    process.env.ZAG_ACP_PROVIDERS_SYNC = 'on';
    const bridge = await bridgeFor('sess-ps-fail');
    const err = Object.assign(new Error('providers rejected zag_sk_dynamic'), { code: 'INJECT_REJECTED' });
    bridge.syncProviders.mockRejectedValueOnce(err);

    await syncHandler()({ requestId: 'r-fail', sessionId: 'sess-ps-fail', spec: SPEC });

    expect(bridge.fallbackToFiles).toHaveBeenCalledWith(SPEC);
    const result = lastResult();
    expect(result).toMatchObject({
      requestId: 'r-fail',
      success: false,
      injected: false,
      providerAccessMode: 'fallback',
      error: { code: 'INJECT_REJECTED' },
    });
    expect(JSON.stringify(result)).not.toContain('zag_sk_dynamic');
  });

  it('非法 spec：INJECT_REJECTED 且不触发注入/回退', async () => {
    process.env.ZAG_ACP_PROVIDERS_SYNC = 'on';
    const bridge = await bridgeFor('sess-ps-bad');
    await syncHandler()({ requestId: 'r-bad', sessionId: 'sess-ps-bad', spec: { version: 1 } });

    expect(bridge.syncProviders).not.toHaveBeenCalled();
    expect(bridge.fallbackToFiles).not.toHaveBeenCalled();
    expect(lastResult()).toMatchObject({
      success: false,
      providerAccessMode: 'fallback',
      error: { code: 'INJECT_REJECTED' },
    });
  });

  it('未知会话：AGENT_UNAVAILABLE', async () => {
    setup(true);
    await syncHandler()({ requestId: 'r-miss', sessionId: 'sess-missing', spec: SPEC });

    expect(lastResult()).toMatchObject({
      requestId: 'r-miss',
      success: false,
      error: { code: 'AGENT_UNAVAILABLE' },
    });
  });
});

describe('harness:models 运行期模型下发（T-AG-MP4）', () => {
  const PROVIDER_ID = '65f0a1b2c3d4e5f60718293a';
  const PROVISION = {
    providers: [
      {
        vendorId: 'zag',
        displayName: 'Agent Gear',
        models: [{ id: 'model-a', contextLength: 128000 }],
      },
      { vendorId: PROVIDER_ID, displayName: '我的 OpenAI', models: [{ id: 'gpt-5.1' }] },
    ],
  };

  const dirs: string[] = [];
  const savedEnv = {
    baseUrl: process.env.ZAG_MODEL_BASE_URL,
    apiKey: process.env.ZAG_MODEL_API_KEY,
    types: process.env.ZAG_HARNESS_TYPES,
  };

  function setupWorker(paths: { configDir: string; dshHome: string; statePath: string }) {
    connectToServer('http://localhost:4001', 'controller-key', {
      serverName: 'test-controller',
      handshakeToken: 'controller-key',
      skipLocalMcpStart: true,
      handleWorkload: true,
      persistConfig: false,
      onShutdown: vi.fn(),
      harnessModelPaths: paths,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
  }

  async function makePaths() {
    const { mkdtempSync } = await import('fs');
    const { join } = await import('path');
    const { tmpdir } = await import('os');
    const dir = mkdtempSync(join(tmpdir(), 'sio-hm-'));
    dirs.push(dir);
    return {
      configDir: join(dir, 'config'),
      dshHome: join(dir, 'dsh'),
      statePath: join(dir, 'state.json'),
    };
  }

  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.emit.mockClear();
    process.env.ZAG_MODEL_BASE_URL = 'http://admin-api:8002/v1';
    process.env.ZAG_MODEL_API_KEY = 'zag_sk_super_secret';
    process.env.ZAG_HARNESS_TYPES = 'opencode';
  });

  afterEach(async () => {
    const { rmSync } = await import('fs');
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    if (savedEnv.baseUrl === undefined) delete process.env.ZAG_MODEL_BASE_URL;
    else process.env.ZAG_MODEL_BASE_URL = savedEnv.baseUrl;
    if (savedEnv.apiKey === undefined) delete process.env.ZAG_MODEL_API_KEY;
    else process.env.ZAG_MODEL_API_KEY = savedEnv.apiKey;
    if (savedEnv.types === undefined) delete process.env.ZAG_HARNESS_TYPES;
    else process.env.ZAG_HARNESS_TYPES = savedEnv.types;
  });

  it('T-AG-MP4: applies every vendor and replies success with appliedTypes', async () => {
    const paths = await makePaths();
    setupWorker(paths);
    const handler = fake.handlers.get('harness:models') as (
      payload: unknown,
    ) => Promise<void>;
    expect(handler).toBeDefined();

    await handler({ requestId: 'r-hm1', provision: PROVISION });

    expect(fake.socket.emit).toHaveBeenCalledWith('harness:models:result', {
      requestId: 'r-hm1',
      success: true,
      appliedTypes: ['opencode'],
    });

    const { readFile } = await import('fs/promises');
    const { parse } = await import('jsonc-parser');
    const { join } = await import('path');
    const config = parse(await readFile(join(paths.configDir, 'opencode.jsonc'), 'utf-8'));
    expect(config.providers.zag.name).toBe('Agent Gear');
    expect(config.providers[PROVIDER_ID].name).toBe('我的 OpenAI');
  });

  it('T-PRVM1: 服务端下发 minimal=true 时 harness:models 进入精简模式（仅 zag 基线）', async () => {
    const paths = await makePaths();
    setupWorker(paths);
    const handler = fake.handlers.get('harness:models') as (payload: unknown) => Promise<void>;

    await handler({ requestId: 'r-min', provision: PROVISION, minimal: true });

    expect(fake.socket.emit).toHaveBeenCalledWith('harness:models:result', {
      requestId: 'r-min',
      success: true,
      appliedTypes: ['opencode'],
    });
    const { readFile } = await import('fs/promises');
    const { parse } = await import('jsonc-parser');
    const { join } = await import('path');
    const config = parse(await readFile(join(paths.configDir, 'opencode.jsonc'), 'utf-8'));
    expect(config.providers.zag.name).toBe('Agent Gear');
    expect(config.providers[PROVIDER_ID]).toBeUndefined();
  });

  it('T-PRVM1: 主机门开启但服务端未下发 minimal（平台关闭/回退）时仍保持全量', async () => {
    process.env.ZAG_ACP_PROVIDERS_SYNC = 'on';
    try {
      const paths = await makePaths();
      setupWorker(paths);
      const handler = fake.handlers.get('harness:models') as (payload: unknown) => Promise<void>;

      // 旧服务端/平台关闭场景：主机环境变量不能自行决定精简
      await handler({ requestId: 'r-full', provision: PROVISION });

      const { readFile } = await import('fs/promises');
      const { parse } = await import('jsonc-parser');
      const { join } = await import('path');
      const config = parse(await readFile(join(paths.configDir, 'opencode.jsonc'), 'utf-8'));
      expect(config.providers[PROVIDER_ID].name).toBe('我的 OpenAI');
    } finally {
      delete process.env.ZAG_ACP_PROVIDERS_SYNC;
    }
  });

  it('T-AG-MP4: an invalid payload still replies success:false (no empty wait)', async () => {
    const paths = await makePaths();
    setupWorker(paths);
    const handler = fake.handlers.get('harness:models') as (
      payload: unknown,
    ) => Promise<void>;

    await handler({ requestId: 'r-bad', provision: { providers: [{ vendorId: '' }] } });

    expect(fake.socket.emit).toHaveBeenCalledWith(
      'harness:models:result',
      expect.objectContaining({
        requestId: 'r-bad',
        success: false,
        appliedTypes: [],
        error: expect.stringContaining('providers[0].vendorId'),
      }),
    );
    expect(JSON.stringify(fake.socket.emit.mock.calls)).not.toContain('zag_sk_super_secret');
  });

  it('T-AG-MP4: a failing type keeps the other type applied; error is redacted', async () => {
    const { mkdirSync, writeFileSync } = await import('fs');
    const { join } = await import('path');
    const paths = await makePaths();
    mkdirSync(join(paths.dshHome, 'profiles', 'acp'), { recursive: true });
    writeFileSync(join(paths.dshHome, 'profiles', 'acp', 'cordis.patch.yml'), '- broken: [\n');
    process.env.ZAG_HARNESS_TYPES = 'opencode,deepseek_harness';
    setupWorker(paths);
    const handler = fake.handlers.get('harness:models') as (
      payload: unknown,
    ) => Promise<void>;

    await handler({ requestId: 'r-partial', provision: PROVISION });

    const call = fake.socket.emit.mock.calls.find(
      ([event]) => event === 'harness:models:result',
    ) as [string, { success: boolean; appliedTypes: string[]; error?: string }];
    expect(call[1].success).toBe(false);
    expect(call[1].appliedTypes).toEqual(['opencode']);
    expect(call[1].error).toContain('deepseek_harness');
    expect(call[1].error).not.toContain('zag_sk_super_secret');
  });

  it('T-AG-MP4: the standard (controller-api) connection never responds', async () => {
    const paths = await makePaths();
    connectToServer('http://localhost:4001', 'controller-key', {
      serverName: 'test-controller',
      handshakeToken: 'controller-key',
      skipLocalMcpStart: true,
      handleWorkload: false,
      persistConfig: false,
      harnessModelPaths: paths,
    });
    const handler = fake.handlers.get('harness:models') as (
      payload: unknown,
    ) => Promise<void>;

    await handler({ requestId: 'r-std', provision: PROVISION });

    expect(fake.socket.emit).not.toHaveBeenCalled();
  });
});

describe('会话体验增强接线（T-SXPSIO1~2）', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fakeBridges.instances.length = 0;
    fake.socket.emit.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function forkBridge(sessionId: string) {
    setup(true);
    fakeBridges.instances.length = 0;
    fake.handlers.get('acp:fork')?.({
      requestId: `fork-${sessionId}`,
      sessionId,
      sourceSessionId: 'source-platform-id',
      forkFromExternalSessionId: 'ext-source',
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => {
      expect(fakeBridges.instances.length).toBe(1);
    });
    return fakeBridges.instances[0] as unknown as {
      forkSession: ReturnType<typeof vi.fn>;
      emit: (event: string, payload: unknown) => void;
    };
  }

  it('T-SXPSIO1: acp:fork 调用 forkSession 并以 acp:fork:result 组包（成功/失败）', async () => {
    const bridge = await forkBridge('sess-fork');
    expect(bridge.forkSession).toHaveBeenCalledWith('ext-source');

    bridge.emit('acp:initialized', {
      sessionId: 'sess-fork',
      acpSessionId: 'ext-forked',
      modes: [],
      availableModels: [],
      configOptions: [],
      capabilities: { features: [] },
      providerAccessMode: 'protocol',
    });
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'acp:fork:result',
      expect.objectContaining({
        requestId: 'fork-sess-fork',
        sessionId: 'sess-fork',
        success: true,
        externalSessionId: 'ext-forked',
      }),
    );

    // 失败路径：acp:stopped 在初始化前到达 → success:false
    fake.socket.emit.mockClear();
    const second = await forkBridge('sess-fork-2');
    second.emit('acp:stopped', { sessionId: 'sess-fork-2', reason: 'agent_exit', error: 'fork failed' });
    expect(fake.socket.emit).toHaveBeenCalledWith(
      'acp:fork:result',
      expect.objectContaining({ sessionId: 'sess-fork-2', success: false, error: 'fork failed' }),
    );
  });

  it('T-SXPSIO2: acp:set-title 回执归一化标题；bridge 缺失返回失败', async () => {
    setup(true);
    fake.handlers.get('acp:start')?.({
      requestId: 'req-title',
      sessionId: 'sess-title',
      serverType: 'opencode',
      cwd: '/tmp',
    });
    await vi.waitFor(() => expect(fakeBridges.instances.length).toBe(1));
    const bridge = fakeBridges.instances[0] as unknown as {
      setSessionTitle: ReturnType<typeof vi.fn>;
      emit: (event: string, payload: unknown) => void;
    };
    bridge.setSessionTitle.mockResolvedValueOnce('Agent 标题');

    fake.handlers.get('acp:set-title')?.({ sessionId: 'sess-title', title: '新标题' });
    await vi.waitFor(() => {
      expect(fake.socket.emit).toHaveBeenCalledWith('acp:set-title:result', {
        sessionId: 'sess-title',
        success: true,
        title: 'Agent 标题',
      });
    });
    expect(bridge.setSessionTitle).toHaveBeenCalledWith('新标题');

    fake.socket.emit.mockClear();
    fake.handlers.get('acp:set-title')?.({ sessionId: 'sess-missing', title: 'x' });
    expect(fake.socket.emit).toHaveBeenCalledWith('acp:set-title:result', {
      sessionId: 'sess-missing',
      success: false,
      error: 'ACP bridge not found for session',
    });
  });
});

describe('交互式 PTY 命令族（T-PTYB）', () => {
  beforeEach(() => {
    fake.handlers.clear();
    fake.socket.emit.mockClear();
    fake.socket.on.mockClear();
    vi.spyOn(ptyManager, 'probeAvailability').mockResolvedValue(true);
    vi.spyOn(ptyManager, 'isAvailable').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('T-PTYB1: register 上报 ptyAvailable 探测值', async () => {
    setup();
    fake.handlers.get('connect')?.();
    await vi.waitFor(() => {
      expect(fake.socket.emit).toHaveBeenCalledWith(
        'register',
        expect.objectContaining({
          ptyAvailable: nativeTuiFixture.register.withPtyFeatures.ptyAvailable,
          ptyFeatures: nativeTuiFixture.register.withPtyFeatures.ptyFeatures,
        }),
      );
    });
  });

  it('T-PTYB2: pty:open/data/resize/close 分发到 PtyManager（cwd 用下行锁定值）', async () => {
    const openSpy = vi.spyOn(ptyManager, 'open').mockResolvedValue(true);
    const writeSpy = vi.spyOn(ptyManager, 'write').mockImplementation(() => undefined);
    const resizeSpy = vi.spyOn(ptyManager, 'resize').mockImplementation(() => undefined);
    const closeSpy = vi.spyOn(ptyManager, 'close').mockImplementation(async () => true);
    setup();

    await fake.handlers.get('pty:open')?.({
      ptyId: 'sess-1:pty-1',
      sessionId: 'sess-1',
      cwd: '/repo/.worktrees/feat',
      cols: 120,
      rows: 40,
    });
    expect(openSpy).toHaveBeenCalledWith(
      {
        ptyId: 'sess-1:pty-1',
        sessionId: 'sess-1',
        cwd: '/repo/.worktrees/feat',
        cols: 120,
        rows: 40,
      },
      expect.objectContaining({
        started: expect.any(Function),
        data: expect.any(Function),
        exit: expect.any(Function),
        error: expect.any(Function),
      }),
    );

    fake.handlers.get('pty:data')?.({ ptyId: 'sess-1:pty-1', data: 'eA==' });
    expect(writeSpy).toHaveBeenCalledWith('sess-1:pty-1', 'eA==');

    fake.handlers.get('pty:resize')?.({ ptyId: 'sess-1:pty-1', cols: 5000, rows: 0 });
    expect(resizeSpy).toHaveBeenCalledWith('sess-1:pty-1', 5000, 0);

    fake.handlers.get('pty:close')?.({ ptyId: 'sess-1:pty-1' });
    expect(closeSpy).toHaveBeenCalledWith('sess-1:pty-1');
  });

  it('T-PTYB3: disconnect / shutdown / reconcile 三链全量回收', async () => {
    const closeAllSpy = vi.spyOn(ptyManager, 'closeAll').mockImplementation(async () => undefined);

    setup(false);
    fake.handlers.get('disconnect')?.('transport close');
    await vi.waitFor(() => expect(closeAllSpy).toHaveBeenCalledWith('socket_disconnected'));

    fake.handlers.get('acp:reconcile')?.({ activeSessionIds: [], pendingKillSessionIds: [] });
    await vi.waitFor(() => expect(closeAllSpy).toHaveBeenCalledTimes(2));
    expect(closeAllSpy).toHaveBeenLastCalledWith('socket_disconnected');

    setup(true);
    fake.handlers.get('shutdown')?.({ reason: 'server_shutdown' });
    expect(closeAllSpy).toHaveBeenCalledWith('shutdown');
  });
});

describe('harness:specs 运行规格收敛（T-AG-HS）', () => {
  const SPEC = {
    key: 'my_agent',
    displayName: 'My Agent',
    protocolMode: 'ACP' as const,
    command: 'my-agent',
    args: ['--acp'],
    probeCommand: null,
    tuiAttachCommand: [],
    ptyCliCommand: [],
    hookEnvName: null,
  };

  it('T-AG-HS1: 原子替换动态注册表并回执 applied/count', async () => {
    const { dynamicHarnessRegistry } = await import('./acp/specs.js');
    dynamicHarnessRegistry.replace([]);
    fake.handlers.clear();
    fake.socket.emit.mockClear();
    connectToServer('http://localhost:4001', 'controller-key', {
      serverName: 'test-controller',
      handshakeToken: 'controller-key',
      skipLocalMcpStart: true,
      handleWorkload: true,
      persistConfig: false,
      onShutdown: vi.fn(),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    const handler = fake.handlers.get('harness:specs') as (payload: unknown) => void;
    expect(handler).toBeDefined();

    handler({ requestId: 'r-hs1', harnessTypes: ['my_agent'], specs: [SPEC] });

    expect(dynamicHarnessRegistry.get('my_agent')).toMatchObject({ command: 'my-agent' });
    expect(fake.socket.emit).toHaveBeenCalledWith('harness:specs:result', {
      requestId: 'r-hs1',
      applied: true,
      count: 1,
    });
  });

  it('T-AG-HS2: 非法 payload 回 applied:false 且不污染注册表', async () => {
    const { dynamicHarnessRegistry } = await import('./acp/specs.js');
    fake.handlers.clear();
    fake.socket.emit.mockClear();
    connectToServer('http://localhost:4001', 'controller-key', {
      serverName: 'test-controller',
      handshakeToken: 'controller-key',
      skipLocalMcpStart: true,
      handleWorkload: true,
      persistConfig: false,
      onShutdown: vi.fn(),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    dynamicHarnessRegistry.replace([SPEC]);
    const handler = fake.handlers.get('harness:specs') as (payload: unknown) => void;

    handler({ requestId: 'r-hs2', specs: [{ ...SPEC, key: 'Bad_Key' }] });

    expect(dynamicHarnessRegistry.get('my_agent')).toBeUndefined();
    expect(fake.socket.emit).toHaveBeenCalledWith('harness:specs:result', {
      requestId: 'r-hs2',
      applied: true,
      count: 0,
      skipped: [{ key: 'Bad_Key', reason: 'invalid_spec' }],
    });
    fake.socket.emit.mockClear();
    handler({ requestId: 'r-hs2', specs: 'not-an-array' });
    expect(fake.socket.emit).toHaveBeenCalledWith('harness:specs:result', {
      requestId: 'r-hs2',
      applied: false,
      count: 0,
      error: 'invalid harness:specs payload',
    });
  });
});
