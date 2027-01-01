import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockNewSession, mockResumeSession, mockInitialize, mockClientSideConnection, mockSetSessionConfigOption } = vi.hoisted(() => {
  const mockNewSession = vi.fn().mockResolvedValue({ sessionId: 'acp-sess-abc' });
  const mockResumeSession = vi.fn().mockResolvedValue({});
  const mockInitialize = vi.fn().mockResolvedValue({ protocolVersion: 1 });
  const mockSetSessionConfigOption = vi.fn().mockResolvedValue({});
  const mockClientSideConnection = vi.fn(function () {
    return {
      initialize: mockInitialize,
      newSession: mockNewSession,
      resumeSession: mockResumeSession,
      prompt: vi.fn().mockResolvedValue({ stopReason: 'end_turn' }),
      cancel: vi.fn().mockResolvedValue(undefined),
      closeSession: vi.fn().mockResolvedValue({}),
      setSessionMode: vi.fn().mockResolvedValue({}),
      setSessionConfigOption: mockSetSessionConfigOption,
    };
  });
  return { mockNewSession, mockResumeSession, mockInitialize, mockClientSideConnection, mockSetSessionConfigOption };
});

vi.mock('@agentclientprotocol/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@agentclientprotocol/sdk')>();
  return {
    ...actual,
    ndJsonStream: vi.fn(() => ({})),
    client: vi.fn(() => ({
      onNotification() { return this; },
      onRequest() { return this; },
      connect: vi.fn(() => {
        const conn = mockClientSideConnection();
        return {
          agent: {
            request: (method: string, params: unknown) => {
              switch (method) {
                case actual.methods.agent.initialize: return conn.initialize(params);
                case actual.methods.agent.session.new: return conn.newSession(params);
                case actual.methods.agent.session.resume: return conn.resumeSession(params);
                case actual.methods.agent.session.prompt: return conn.prompt(params);
                case actual.methods.agent.session.close: return conn.closeSession(params);
                case actual.methods.agent.session.setMode: return conn.setSessionMode(params);
                case actual.methods.agent.session.setConfigOption: return conn.setSessionConfigOption(params);
                default: return Promise.resolve({});
              }
            },
            notify: (method: string, params: unknown) => {
              if (method === actual.methods.agent.session.cancel) return conn.cancel(params);
              return Promise.resolve();
            },
          },
          close: vi.fn(),
          closed: Promise.resolve(),
          signal: new AbortController().signal,
        };
      }),
    })),
    CreateElicitationRequest: {
      isForm: vi.fn((params: { mode?: string }) => params?.mode === 'form'),
      isUrl: vi.fn((params: { mode?: string }) => params?.mode === 'url'),
    },
  };
});

import { AcpSessionBridge } from './bridge.js';
import { CLIENT_CAPABILITIES, FEATURE_IDS } from './capabilities.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';
import type { ObservationLogger } from '../observability/logger.js';

/** 每个用例独立的内存日志 sink（断言结构化 records，不再 spy console）。 */
let testLog: TestLogger;

class MockAcpSpawner {
  start = vi.fn();
  stop = vi.fn();
  isRunning = vi.fn().mockReturnValue(true);
  _stdin = new WritableStream();
  _stdout = new ReadableStream();
  /** 可控进程退出：默认不退出，测试显式 triggerExit() */
  private resolveClosed!: () => void;
  private closedPromise = new Promise<void>((resolve) => { this.resolveClosed = resolve; });
  triggerExit(): void { this.resolveClosed(); }
  get stdin() { return this._stdin; }
  get stdout() { return this._stdout; }
  get closed() { return this.closedPromise; }
}

function createMockSocket() {
  return { emit: vi.fn(), on: vi.fn(), off: vi.fn() };
}

describe('AcpSessionBridge - requestPermission', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge() {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-1', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should emit acp:permission and wait for response', async () => {
    const bridge = createBridge();
    const options = [
      { optionId: 'opt-1', name: 'Allow', kind: 'allow_once' as const },
      { optionId: 'opt-2', name: 'Reject', kind: 'reject_once' as const },
    ];

    const promise = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options,
    } as never);

    expect(mockSocket.emit).toHaveBeenCalledWith('acp:permission', expect.objectContaining({
      sessionId: 'sess-1',
      toolCall: { toolCallId: 'tc-1' },
      options,
    }));

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:permission');
    const requestId = (emitCall![1] as { requestId: string }).requestId;
    expect(requestId).toMatch(/^perm_\d+_/);

    bridge.handlePermissionResponse(requestId, { outcome: 'selected', optionId: 'opt-1' });

    const result = await promise;
    expect(result).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-1' } });
  });

  it('T-SAGB1: requestPermission / acp:message 透传 scopeSessionId；文本 chunk 按 scope 分流', async () => {
    const bridge = createBridge();
    const permissionPromise = bridge.requestPermission(
      { toolCall: { toolCallId: 'tc-sub' }, options: [] } as never,
      { scopeSessionId: 'sub-1' },
    );
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:permission', expect.objectContaining({
      sessionId: 'sess-1',
      scopeSessionId: 'sub-1',
    }));
    const permissionCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:permission');
    bridge.handlePermissionResponse(
      (permissionCall![1] as { requestId: string }).requestId,
      { outcome: { outcome: 'cancelled' } } as never,
    );
    await permissionPromise;

    await bridge.sessionUpdate({
      sessionId: 'external',
      update: { sessionUpdate: 'agent_message', messageId: 'm-sub', content: [{ type: 'text', text: 'hi' }] },
    } as never, { scopeSessionId: 'sub-1' });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:message', expect.objectContaining({
      sessionId: 'sess-1',
      scopeSessionId: 'sub-1',
      message: expect.objectContaining({ messageId: 'm-sub' }),
    }));

    // 无 messageId 的 v1 文本 chunk：主/子 scope 切换时不得合并到同一条消息
    await bridge.sessionUpdate({
      sessionId: 'external',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'main' } },
    } as never);
    await bridge.sessionUpdate({
      sessionId: 'external',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'sub' } },
    } as never, { scopeSessionId: 'sub-1' });
    await bridge.sessionUpdate({
      sessionId: 'external',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'main2' } },
    } as never);
    await vi.advanceTimersByTimeAsync(60);

    const messageCalls = mockSocket.emit.mock.calls.filter((c: unknown[]) => c[0] === 'acp:message');
    expect(messageCalls).toEqual(expect.arrayContaining([
      expect.arrayContaining([expect.objectContaining({ scopeSessionId: 'sub-1' })]),
      expect.arrayContaining([expect.objectContaining({ message: expect.objectContaining({
        content: { type: 'text', text: 'main' },
      }) })]),
    ]));
  });

  it('should resolve with cancelled after 905s timeout', async () => {
    const bridge = createBridge();

    const promise = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
    } as never);

    await vi.advanceTimersByTimeAsync(905_000);

    const result = await promise;
    expect(result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('should not resolve with cancelled if response arrives before timeout', async () => {
    const bridge = createBridge();

    const promise = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
    } as never);

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:permission');
    const requestId = (emitCall![1] as { requestId: string }).requestId;

    await vi.advanceTimersByTimeAsync(30_000);
    bridge.handlePermissionResponse(requestId, { outcome: 'selected', optionId: 'opt-1' });

    const result = await promise;
    expect(result).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-1' } });

    await vi.advanceTimersByTimeAsync(905_000);
  });

  it('should warn and ignore invalid requestId in handlePermissionResponse', () => {
    const bridge = createBridge();

    bridge.handlePermissionResponse('invalid-id', { outcome: 'selected', optionId: 'opt-1' });

    expect(testLog.records).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        msg: 'permission request not found',
        requestId: 'invalid-id',
      }),
    );
  });

  it('should handle cancelled outcome from user', async () => {
    const bridge = createBridge();

    const promise = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
    } as never);

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:permission');
    const requestId = (emitCall![1] as { requestId: string }).requestId;

    bridge.handlePermissionResponse(requestId, { outcome: 'cancelled' });

    const result = await promise;
    expect(result).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  it('should handle concurrent permission requests independently', async () => {
    const bridge = createBridge();

    const promise1 = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
    } as never);

    const promise2 = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-2' },
      options: [{ optionId: 'opt-2', name: 'Reject', kind: 'reject_once' }],
    } as never);

    const calls = mockSocket.emit.mock.calls.filter((c: unknown[]) => c[0] === 'acp:permission');
    expect(calls).toHaveLength(2);

    const requestId1 = (calls[0][1] as { requestId: string }).requestId;
    const requestId2 = (calls[1][1] as { requestId: string }).requestId;
    expect(requestId1).not.toBe(requestId2);

    bridge.handlePermissionResponse(requestId2, { outcome: 'selected', optionId: 'opt-2' });
    bridge.handlePermissionResponse(requestId1, { outcome: 'selected', optionId: 'opt-1' });

    const [result1, result2] = await Promise.all([promise1, promise2]);
    expect(result1).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-1' } });
    expect(result2).toEqual({ outcome: { outcome: 'selected', optionId: 'opt-2' } });
  });

  it('should clean up pending entry after timeout', async () => {
    const bridge = createBridge();

    const promise = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
    } as never);

    await vi.advanceTimersByTimeAsync(905_000);
    await promise;

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:permission');
    const requestId = (emitCall![1] as { requestId: string }).requestId;

    bridge.handlePermissionResponse(requestId, { outcome: 'selected', optionId: 'opt-1' });
    expect(testLog.records).toContainEqual(
      expect.objectContaining({ level: 'warn', msg: 'permission request not found', requestId }),
    );
  });
});

describe('AcpSessionBridge - mcpEndpoint injection', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge(mcpEndpoint?: { token: string; serverNames: string[] }) {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-1', cwd: '/home/user', mcpEndpoint, mcpPort: 47291, logger: testLog.logger },
      mockSpawner as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should pass http mcpServers to newSession when mcpEndpoint provided', async () => {
    const bridge = createBridge({
      token: 'tok-1',
      serverNames: ['github-mcp', 'fs-mcp'],
    });

    await bridge.start();

    expect(mockNewSession).toHaveBeenCalledWith(expect.objectContaining({
      mcpServers: [
        { type: 'http', name: 'github-mcp', url: 'http://127.0.0.1:47291/mcp/sess-1/github-mcp', headers: [{ name: 'Authorization', value: 'Bearer tok-1' }] },
        { type: 'http', name: 'fs-mcp', url: 'http://127.0.0.1:47291/mcp/sess-1/fs-mcp', headers: [{ name: 'Authorization', value: 'Bearer tok-1' }] },
      ],
    }));
  });

  it('should not set mcpServers when mcpEndpoint absent', async () => {
    const bridge = createBridge();
    await bridge.start();

    expect(mockNewSession).toHaveBeenCalledWith(expect.objectContaining({
      mcpServers: [],
    }));
  });

  it('should pass http mcpServers to resumeSession when mcpEndpoint provided', async () => {
    const bridge = createBridge({
      token: 'tok-1',
      serverNames: ['github-mcp'],
    });

    await bridge.resume('ext-123');

    expect(mockResumeSession).toHaveBeenCalledWith(expect.objectContaining({
      mcpServers: [
        { type: 'http', name: 'github-mcp', url: 'http://127.0.0.1:47291/mcp/sess-1/github-mcp', headers: [{ name: 'Authorization', value: 'Bearer tok-1' }] },
      ],
    }));
  });

  it('should fail with a diagnosable error when mcpEndpoint.serverNames is missing', async () => {
    const bridge = createBridge({
      token: 'tok-1',
      // simulate an upstream payload that drifts from the contract
      serverNames: undefined as never,
    });

    await bridge.start();

    expect(mockNewSession).not.toHaveBeenCalled();
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:stopped', expect.objectContaining({
      sessionId: 'sess-1',
      reason: 'error',
      error: expect.stringContaining('serverNames'),
    }));
    // the failure must be visible in local logs, not only via socket events
    expect(testLog.records).toContainEqual(
      expect.objectContaining({
        level: 'error',
        msg: 'acp session failed',
        err: expect.objectContaining({ message: expect.stringContaining('serverNames') }),
      }),
    );
    expect(mockSpawner.stop).toHaveBeenCalled();
  });

  it('should fail with a diagnosable error when mcpEndpoint.serverNames is empty', async () => {
    const bridge = createBridge({
      token: 'tok-1',
      serverNames: [],
    });

    await bridge.start();

    expect(mockNewSession).not.toHaveBeenCalled();
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:stopped', expect.objectContaining({
      sessionId: 'sess-1',
      reason: 'error',
      error: expect.stringContaining('serverNames'),
    }));
  });

  it('should log the MCP servers passed to session/new without leaking the token', async () => {
    const bridge = createBridge({
      token: 'secret-token',
      serverNames: ['fluentui-mcp'],
    });

    await bridge.start();

    const mcpLog = testLog.records.find((r) => r.event === 'mcp_servers_passed');
    expect(mcpLog).toBeDefined();
    expect(mcpLog).toEqual(expect.objectContaining({ component: 'acp-bridge', method: 'session/new' }));
    expect(String(mcpLog?.servers)).toContain('fluentui-mcp(type=http, url=http://127.0.0.1:47291/mcp/sess-1/fluentui-mcp');
    expect(JSON.stringify(mcpLog)).not.toContain('secret-token');
  });

  it('should warn when passing http MCP servers to an agent without http MCP capability', async () => {
    mockInitialize.mockResolvedValueOnce({
      protocolVersion: 1,
      agentCapabilities: { mcpCapabilities: { http: false, sse: true } },
    });
    const bridge = createBridge({
      token: 'tok-1',
      serverNames: ['fluentui-mcp'],
    });

    await bridge.start();

    expect(testLog.records).toContainEqual(
      expect.objectContaining({ level: 'warn', msg: expect.stringContaining('mcpCapabilities.http') }),
    );
    // still passes the servers through — the agent decides
    expect(mockNewSession).toHaveBeenCalledWith(expect.objectContaining({
      mcpServers: [expect.objectContaining({ type: 'http', name: 'fluentui-mcp' })],
    }));
  });

  it('T-C11 generates only loopback URLs with Bearer headers and no public address', async () => {
    const bridge = createBridge({
      token: 'tok-1',
      serverNames: ['github-mcp', 'fs-mcp'],
    });

    await bridge.start();

    const servers = mockNewSession.mock.calls[0][0].mcpServers as Array<{ url: string; headers: Array<{ name: string; value: string }> }>;
    expect(servers).toHaveLength(2);
    const urls = servers.map((s) => s.url);
    expect(urls).toEqual([
      'http://127.0.0.1:47291/mcp/sess-1/github-mcp',
      'http://127.0.0.1:47291/mcp/sess-1/fs-mcp',
    ]);
    for (const url of urls) {
      expect(url.startsWith('http://127.0.0.1:')).toBe(true);
    }
    expect(JSON.stringify(urls)).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/);
    for (const s of servers) {
      expect(s.headers).toEqual([{ name: 'Authorization', value: 'Bearer tok-1' }]);
    }
  });
});

describe('AcpSessionBridge - initial mode/model', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function modeConfigOption(currentValue: string) {
    return {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue,
      options: [{ value: 'build', name: 'Build' }, { value: 'code', name: 'Code' }],
    };
  }

  function modelConfigOption(currentValue: string) {
    return {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue,
      options: [{ value: 'gpt-4', name: 'GPT-4' }, { value: 'gpt-5', name: 'GPT-5' }],
    };
  }

  function createBridge(opts: { modeId?: string; modelId?: string } = {}) {
    const options: { sessionId: string; cwd: string; initialModeId?: string; initialModelId?: string; logger?: ObservationLogger } = {
      sessionId: 'sess-1',
      cwd: '/home/user',
      logger: testLog.logger,
    };
    if (opts.modeId) options.initialModeId = opts.modeId;
    if (opts.modelId) options.initialModelId = opts.modelId;
    return new AcpSessionBridge(mockSocket as never, options, mockSpawner as never);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockSetSessionConfigOption.mockReset().mockResolvedValue({});
    vi.useFakeTimers();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete process.env.INITIAL_CONFIG_PENDING_TIMEOUT_MS;
  });

  it('should apply initial mode via setSessionMode after session/new', async () => {
    const bridge = createBridge({ modeId: 'code' });

    await bridge.start();

    expect(mockNewSession).toHaveBeenCalled();
    const conn = mockClientSideConnection.mock.results.at(-1)!.value;
    expect(conn.setSessionMode).toHaveBeenCalledWith({
      sessionId: 'acp-sess-abc',
      modeId: 'code',
    });
    // 旧 session/setMode 通道无协议级回读：不抛错即视为 applied
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', {
      sessionId: 'sess-1',
      modeId: 'code',
      modeStatus: 'applied',
    });
  });

  it('should apply initial mode via setSessionConfigOption when agent exposes mode config option', async () => {
    mockNewSession.mockResolvedValueOnce({
      sessionId: 'acp-sess-abc',
      configOptions: [modeConfigOption('build')],
    });
    // set_config_option 响应快照确认生效值
    mockSetSessionConfigOption.mockResolvedValueOnce({ configOptions: [modeConfigOption('code')] });
    const bridge = createBridge({ modeId: 'code' });

    await bridge.start();

    expect(mockSetSessionConfigOption).toHaveBeenCalledWith({
      sessionId: 'acp-sess-abc',
      configId: 'mode',
      value: 'code',
    });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', {
      sessionId: 'sess-1',
      modeId: 'code',
      modeStatus: 'applied',
    });
  });

  it('should apply initial model via setSessionConfigOption when agent exposes model config option', async () => {
    mockNewSession.mockResolvedValueOnce({
      sessionId: 'acp-sess-abc',
      configOptions: [modelConfigOption('gpt-4')],
    });
    mockSetSessionConfigOption.mockResolvedValueOnce({ configOptions: [modelConfigOption('gpt-5')] });
    const bridge = createBridge({ modelId: 'gpt-5' });

    await bridge.start();

    expect(mockSetSessionConfigOption).toHaveBeenCalledWith({
      sessionId: 'acp-sess-abc',
      configId: 'model',
      value: 'gpt-5',
    });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', {
      sessionId: 'sess-1',
      modelId: 'gpt-5',
      modelStatus: 'applied',
    });
  });

  it('initialized payload 携带 config-option 通道生效的 currentModeId/currentModelId（非 harness 默认值）', async () => {
    mockNewSession.mockResolvedValueOnce({
      sessionId: 'acp-sess-abc',
      configOptions: [modeConfigOption('build'), modelConfigOption('gpt-4')],
    });
    // 模拟有状态 Agent：set_config_option 应答的全量快照保留此前已生效的类目值
    const state = { mode: 'build', model: 'gpt-4' };
    mockSetSessionConfigOption.mockImplementation((req: { configId: string; value: string }) => {
      if (req.configId === 'mode') state.mode = req.value;
      if (req.configId === 'model') state.model = req.value;
      return Promise.resolve({
        configOptions: [modeConfigOption(state.mode), modelConfigOption(state.model)],
      });
    });
    const bridge = createBridge({ modeId: 'code', modelId: 'gpt-5' });
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    expect(initialized).toHaveBeenCalledWith(expect.objectContaining({
      currentModeId: 'code',
      currentModelId: 'gpt-5',
    }));
    // 应用成功须以响应快照刷新本地 configOptions 并回发 acp:config-options
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:config-options', expect.objectContaining({
      sessionId: 'sess-1',
    }));
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', {
      sessionId: 'sess-1',
      modeId: 'code',
      modeStatus: 'applied',
      modelId: 'gpt-5',
      modelStatus: 'applied',
    });
  });

  it('响应快照 currentValue 与请求值不一致 → 重试一次 → 仍不符 → emit failed', async () => {
    mockNewSession.mockResolvedValueOnce({
      sessionId: 'acp-sess-abc',
      configOptions: [modeConfigOption('build')],
    });
    // Agent 应答快照始终停留在旧值：回读确认不通过
    mockSetSessionConfigOption.mockResolvedValue({ configOptions: [modeConfigOption('build')] });
    const bridge = createBridge({ modeId: 'code' });

    const startPromise = bridge.start();
    await vi.runAllTimersAsync();
    await startPromise;

    expect(mockSetSessionConfigOption).toHaveBeenCalledTimes(2);
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', expect.objectContaining({
      sessionId: 'sess-1',
      modeId: 'code',
      modeStatus: 'failed',
      error: expect.stringContaining('code'),
    }));
    expect(testLog.records).toContainEqual(
      expect.objectContaining({ level: 'warn', kind: 'mode', requested: 'code' }),
    );
  });

  it('session/new 无 configOptions：config_option_update 到达后补应用 + 回读确认 + emit applied', async () => {
    mockSetSessionConfigOption.mockResolvedValue({ configOptions: [modelConfigOption('gpt-5')] });
    const bridge = createBridge({ modelId: 'gpt-5' });
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    // 缺少应用通道时不判失败：initialized 照常发出，结果事件挂起等待
    expect(initialized).toHaveBeenCalled();
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:initial-config:result', expect.anything());

    await bridge.sessionUpdate({
      sessionId: 'acp-sess-abc',
      update: {
        sessionUpdate: 'config_option_update',
        configOptions: [modelConfigOption('gpt-4')],
      },
    } as never);

    expect(mockSetSessionConfigOption).toHaveBeenCalledWith({
      sessionId: 'acp-sess-abc',
      configId: 'model',
      value: 'gpt-5',
    });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', {
      sessionId: 'sess-1',
      modelId: 'gpt-5',
      modelStatus: 'applied',
    });

    // 已收敛：挂起 timer 已清理，超时后不再补发第二次结果
    mockSocket.emit.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:initial-config:result', expect.anything());
  });

  it('agent 不暴露 model config-option：挂起超时后 warn 并 emit failed（不阻断会话）', async () => {
    const bridge = createBridge({ modelId: 'gpt-5' });
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    // 挂起不阻断：会话照常初始化
    expect(initialized).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: 'sess-1',
    }));
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:initial-config:result', expect.anything());

    await vi.advanceTimersByTimeAsync(10_000);

    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', expect.objectContaining({
      sessionId: 'sess-1',
      modelId: 'gpt-5',
      modelStatus: 'failed',
      error: expect.any(String),
    }));
    expect(testLog.records).toContainEqual(
      expect.objectContaining({ level: 'warn', event: 'initial_config_timeout', kind: 'model', requested: 'gpt-5' }),
    );
  });

  it('INITIAL_CONFIG_PENDING_TIMEOUT_MS 覆盖默认挂起等待上限', async () => {
    process.env.INITIAL_CONFIG_PENDING_TIMEOUT_MS = '1500';
    const bridge = createBridge({ modelId: 'gpt-5' });

    await bridge.start();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:initial-config:result', expect.anything());

    await vi.advanceTimersByTimeAsync(1);
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', expect.objectContaining({
      modelStatus: 'failed',
    }));
  });

  it('apply 抛错（agent 拒绝 model 切换）→ 重试一次仍失败 → warn 并 emit failed', async () => {
    mockNewSession.mockResolvedValueOnce({
      sessionId: 'acp-sess-abc',
      configOptions: [modelConfigOption('gpt-4')],
    });
    mockSetSessionConfigOption.mockRejectedValue(new Error('model switching is not supported'));
    const bridge = createBridge({ modelId: 'gpt-5' });
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    const startPromise = bridge.start();
    await vi.runAllTimersAsync();
    await startPromise;

    expect(mockSetSessionConfigOption).toHaveBeenCalledTimes(2);
    // 失败不阻断会话，但必须上报确认结果
    expect(initialized).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-1' }));
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:initial-config:result', expect.objectContaining({
      sessionId: 'sess-1',
      modelId: 'gpt-5',
      modelStatus: 'failed',
      error: expect.stringContaining('model switching is not supported'),
    }));
    expect(testLog.records).toContainEqual(
      expect.objectContaining({ level: 'warn', kind: 'model', requested: 'gpt-5' }),
    );
  });

  it('should not apply mode/model when not provided', async () => {
    const bridge = createBridge();

    await bridge.start();

    const conn = mockClientSideConnection.mock.results[0].value;
    expect(conn.setSessionMode).not.toHaveBeenCalled();
    expect(conn.setSessionConfigOption).not.toHaveBeenCalled();
    // 未携带 modeId/modelId 时不发送确认结果事件
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:initial-config:result', expect.anything());
  });

  it('start() 中 acp:initialized 在初始 mode/model 应用之后发出', async () => {
    mockNewSession.mockResolvedValueOnce({
      sessionId: 'acp-sess-abc',
      configOptions: [modeConfigOption('build')],
    });
    mockSetSessionConfigOption.mockResolvedValueOnce({ configOptions: [modeConfigOption('code')] });
    const bridge = createBridge({ modeId: 'code' });
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    expect(mockSetSessionConfigOption).toHaveBeenCalled();
    expect(mockSetSessionConfigOption.mock.invocationCallOrder[0]).toBeLessThan(
      initialized.mock.invocationCallOrder[0],
    );
  });

  it('resume: should apply initial mode before acp:initialized (rework 时序受控)', async () => {
    const bridge = createBridge({ modeId: 'code' });
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.resume('ext-123');

    // 初始 mode 必须在 acp:initialized 之前应用（initialized → resume:result → prompt 补发）
    const conn = mockClientSideConnection.mock.results.at(-1)!.value;
    expect(conn.setSessionMode).toHaveBeenCalledWith({
      sessionId: 'ext-123',
      modeId: 'code',
    });
    const setModeOrder = conn.setSessionMode.mock.invocationCallOrder[0];
    expect(setModeOrder).toBeLessThan(initialized.mock.invocationCallOrder[0]);
  });

  it('resume fallback (newSession): should apply initial mode/model before acp:initialized', async () => {
    mockResumeSession.mockRejectedValueOnce(new Error('resume not supported'));
    const bridge = createBridge({ modeId: 'code', modelId: 'gpt-5' });
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.resume('ext-123');

    const conn = mockClientSideConnection.mock.results.at(-1)!.value;
    // fallback newSession 产生新 acpSessionId，初始 mode/model 仍须先应用
    expect(mockNewSession).toHaveBeenCalled();
    expect(conn.setSessionMode).toHaveBeenCalledWith({
      sessionId: 'acp-sess-abc',
      modeId: 'code',
    });
    expect(conn.setSessionMode.mock.invocationCallOrder[0]).toBeLessThan(
      initialized.mock.invocationCallOrder[0],
    );
  });
});

describe('AcpSessionBridge - capability snapshot', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge() {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-1', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T-B1: start() 后 acp:initialized 含 capabilities', async () => {
    const bridge = createBridge();
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    const payload = initialized.mock.calls[0][0] as { capabilities?: { features?: unknown[]; raw?: { clientCapabilities?: { elicitation?: unknown } } } };
    expect(payload.capabilities).toBeDefined();
    expect(payload.capabilities?.features).toHaveLength(FEATURE_IDS.length);
    // 不引用被测常量自身（否则常量改成 {} 仍恒绿）：显式断言 elicitation 能力实际随 initialize 上送
    expect(payload.capabilities?.raw?.clientCapabilities).toEqual({
      plan: {},
      session: { configOptions: { boolean: {} }, notices: {}, compaction: {} },
      elicitation: { form: {}, url: {} },
      subagents: {},
    });
  });

  it('T-SXPADP7b: systemPrompt 双栈门控（未声明不携带；v1/v2 声明即透传）', () => {
    const bridge = createBridge() as unknown as {
      systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> };
      agentCapabilitiesRaw: unknown;
      adapter: { protocolVersion: number } | null;
      resolveSystemPrompt: () => { mode: 'append'; content: Array<{ type: 'text'; text: string }> } | undefined;
    };
    const prompt = { mode: 'append' as const, content: [{ type: 'text' as const, text: '角色设定' }] };
    bridge.systemPrompt = prompt;

    bridge.adapter = { protocolVersion: 1 };
    bridge.agentCapabilitiesRaw = { sessionCapabilities: {} };
    expect(bridge.resolveSystemPrompt()).toBeUndefined();

    bridge.agentCapabilitiesRaw = { sessionCapabilities: { systemPrompt: {} } };
    expect(bridge.resolveSystemPrompt()).toEqual(prompt);

    bridge.adapter = { protocolVersion: 2 };
    bridge.agentCapabilitiesRaw = { session: {} };
    expect(bridge.resolveSystemPrompt()).toBeUndefined();
    bridge.agentCapabilitiesRaw = { session: { systemPrompt: {} } };
    expect(bridge.resolveSystemPrompt()).toEqual(prompt);
  });

  it('T-B2: resume() 后同样携带 capabilities', async () => {
    const bridge = createBridge();
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.resume('ext-123');

    const payload = initialized.mock.calls[0][0] as { capabilities?: { features?: unknown[] } };
    expect(payload.capabilities?.features).toHaveLength(FEATURE_IDS.length);
  });

  it('T-B6: raw.authMethods 保留 initialize 原文（穿过 start/buildInitializedPayload 调用点）', async () => {
    // 原文含 name/link 等归一化会丢弃的字段，且 type 未重命名为 kind
    const rawAuthMethods = [
      { type: 'env_var', id: 'login', name: 'Login', description: 'sign in', link: 'https://example.com/auth' },
      { id: 'legacy-agent' },
    ];
    mockInitialize.mockResolvedValueOnce({ protocolVersion: 1, authMethods: rawAuthMethods });

    const bridge = createBridge();
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    const payload = initialized.mock.calls[0][0] as {
      authMethods: unknown;
      capabilities: { raw: { authMethods: unknown } };
    };
    // 下发/展示用归一化产物
    expect(payload.authMethods).toEqual([
      { id: 'login', kind: 'env_var', description: 'sign in', url: null },
      { id: 'legacy-agent', kind: 'agent', description: null, url: null },
    ]);
    // 快照 raw 必须是原文，不能是转换后产物
    expect(payload.capabilities.raw.authMethods).toEqual(rawAuthMethods);
    expect(payload.capabilities.raw.authMethods).not.toEqual(payload.authMethods);
  });
});

describe('AcpSessionBridge - elicitation observability', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge() {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-1', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T-B3: 未知 elicitation 模式返回 cancel 并发出 resolved(unsupported_mode)', async () => {
    const bridge = createBridge();

    const result = await bridge.unstable_createElicitation({ mode: 'custom' } as never);

    expect(result).toEqual({ action: 'cancel' });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation:resolved', expect.objectContaining({
      requestId: expect.stringMatching(/^elic_\d+_/),
      sessionId: 'sess-1',
      reason: 'unsupported_mode',
      detail: 'custom',
    }));
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:elicitation', expect.anything());
    expect(testLog.records.filter((r) => r.level === 'warn')).toHaveLength(1);
    expect(testLog.records).toContainEqual(
      expect.objectContaining({ level: 'warn', event: 'elicitation_unsupported_mode', mode: 'custom' }),
    );
  });

  it('T-B3b: unsupported_mode 的 detail 截断 Agent 可控字符串', async () => {
    const bridge = createBridge();

    await bridge.unstable_createElicitation({ mode: 'x'.repeat(500) } as never);

    const resolved = mockSocket.emit.mock.calls.find(
      (c: unknown[]) => c[0] === 'acp:elicitation:resolved',
    );
    expect((resolved![1] as { detail: string }).detail).toHaveLength(100);
  });

  it('T-B4: 1805s 超时返回 cancel 并发出 resolved(timeout)，不残留 pending', async () => {
    const bridge = createBridge();

    const promise = bridge.unstable_createElicitation({
      mode: 'form',
      message: 'Need input',
      requestedSchema: { type: 'object', properties: {} },
    } as never);

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:elicitation');
    const requestId = (emitCall![1] as { requestId: string }).requestId;

    await vi.advanceTimersByTimeAsync(1_805_000);

    expect(await promise).toEqual({ action: 'cancel' });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation:resolved', expect.objectContaining({
      requestId,
      reason: 'timeout',
      detail: 'bridge timeout (1805s)',
    }));
    expect(testLog.records).toContainEqual(
      expect.objectContaining({ level: 'warn', event: 'elicitation_timeout', requestId }),
    );

    bridge.handleElicitationResponse(requestId, 'accept', { answer: 'x' });
    expect(testLog.records).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        msg: 'elicitation request not found',
        elicitationId: requestId,
      }),
    );
  });

  it('T-B5: 正常 form 模式只发 acp:elicitation，响应后 1805s 内不发 resolved（clearTimeout 生效）', async () => {
    const bridge = createBridge();

    const promise = bridge.unstable_createElicitation({
      mode: 'form',
      message: 'Need input',
      requestedSchema: { type: 'object', properties: {} },
    } as never);

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:elicitation');
    const requestId = (emitCall![1] as { requestId: string }).requestId;

    bridge.handleElicitationResponse(requestId, 'accept', { answer: 'x' });

    expect(await promise).toEqual({ action: 'accept', content: { answer: 'x' } });

    // 推进 1805s：已响应的请求不得再发 timeout resolved
    await vi.advanceTimersByTimeAsync(1_805_000);
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:elicitation:resolved', expect.anything());
  });

  it('T-SAGB2: elicitation 请求透传请求级 scopeSessionId', async () => {
    const bridge = createBridge();
    const promise = bridge.unstable_createElicitation(
      {
        mode: 'form',
        message: 'Need input',
        requestedSchema: { type: 'object', properties: {} },
      } as never,
      { scopeSessionId: 'sub-1' },
    );

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:elicitation');
    expect(emitCall?.[1]).toEqual(expect.objectContaining({ scopeSessionId: 'sub-1' }));
    bridge.handleElicitationResponse(
      (emitCall![1] as { requestId: string }).requestId,
      'cancel',
    );
    expect((await promise).action).toBe('cancel');
  });

  it('T-B5b: url 模式 payload 携带 elicitationId/url 且不带 requestedSchema', async () => {
    const bridge = createBridge();

    const promise = bridge.unstable_createElicitation({
      mode: 'url',
      message: 'Authorize',
      elicitationId: 'gh-oauth-1',
      url: 'https://github.com/login/oauth/authorize?x=1',
    } as never);

    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation', {
      requestId: expect.stringMatching(/^elic_\d+_/),
      sessionId: 'sess-1',
      mode: 'url',
      message: 'Authorize',
      elicitationId: 'gh-oauth-1',
      url: 'https://github.com/login/oauth/authorize?x=1',
    });

    const emitCall = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:elicitation');
    bridge.handleElicitationResponse((emitCall![1] as { requestId: string }).requestId, 'cancel');
    expect(await promise).toEqual({ action: 'cancel' });
  });

  it('T-B5c: stop() 就地收敛 pending 问询为 cancelled，1805s 后不再发 timeout', async () => {
    const bridge = createBridge();

    const promise = bridge.unstable_createElicitation({
      mode: 'form',
      message: 'Need input',
      requestedSchema: { type: 'object', properties: {} },
    } as never);
    const requestId = (mockSocket.emit.mock.calls.find(
      (c: unknown[]) => c[0] === 'acp:elicitation',
    )![1] as { requestId: string }).requestId;

    await bridge.stop();

    expect(await promise).toEqual({ action: 'cancel' });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation:resolved', expect.objectContaining({
      requestId,
      reason: 'cancelled',
    }));

    mockSocket.emit.mockClear();
    await vi.advanceTimersByTimeAsync(1_805_000);
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:elicitation:resolved', expect.anything());
  });

  it('T-B5d: stop() 同时收敛 pending 授权为 cancelled 并发出 settled', async () => {
    const bridge = createBridge();
    const settled = vi.fn();
    bridge.on('permission:settled', settled);

    const promise = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
    } as never);

    await bridge.stop();

    expect(await promise).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(settled).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(905_000);
    // timer 已清理：905s 后不会再有新的 permission 事件，且不会二次 settled
    expect(mockSocket.emit.mock.calls.filter((c: unknown[]) => c[0] === 'acp:permission')).toHaveLength(1);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('R1: stop({silent:true}) 不发 acp:stopped（替换/对账旧 bridge 不误删新会话）', async () => {
    const bridge = createBridge();
    const stopped = vi.fn();
    bridge.on('acp:stopped', stopped);
    await bridge.start();

    await bridge.stop({ silent: true });

    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:stopped', expect.anything());
    expect(stopped).not.toHaveBeenCalled();
  });

  it('R6a: 非 silent stop 在途被 silent stop 覆盖后，迟到 emitStopped 不发 stopped（服务端+本地）', async () => {
    const bridge = createBridge();
    const localStopped = vi.fn();
    bridge.on('acp:stopped', localStopped);
    await bridge.start();
    const adapter = (bridge as unknown as {
      adapter: { cancelSession: ReturnType<typeof vi.fn> };
    }).adapter;
    adapter.cancelSession = vi.fn(() => new Promise(() => {}));
    mockSocket.emit.mockClear();

    const first = bridge.stop();
    const second = bridge.stop({ silent: true });
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([first, second]);

    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:stopped', expect.anything());
    expect(localStopped).not.toHaveBeenCalled();
  });

  it('R6b: stop 5s race 在途（stopped 尚未置位）时 handleError 仍被 silentStop 抑制（服务端+本地）', async () => {
    const bridge = createBridge();
    const localStopped = vi.fn();
    bridge.on('acp:stopped', localStopped);
    await bridge.start();
    const adapter = (bridge as unknown as {
      adapter: { cancelSession: ReturnType<typeof vi.fn> };
    }).adapter;
    adapter.cancelSession = vi.fn(() => new Promise(() => {}));
    mockSocket.emit.mockClear();

    const first = bridge.stop();
    const second = bridge.stop({ silent: true });
    // 此时 stopped 仍为 false（emitStopped 尚未执行），只能靠 silentStop 早退
    (bridge as unknown as { handleError: (error: unknown) => void })
      .handleError(new Error('late init failure in stop race window'));

    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:stopped', expect.anything());
    expect(localStopped).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([first, second]);
    expect(localStopped).not.toHaveBeenCalled();
  });

  it('R5a: silent stop 后迟到的 handleError 不再向服务端/本地发 acp:stopped', async () => {
    const bridge = createBridge();
    const stopped = vi.fn();
    bridge.on('acp:stopped', stopped);
    await bridge.start();
    await bridge.stop({ silent: true });
    mockSocket.emit.mockClear();

    (bridge as unknown as { handleError: (error: unknown) => void })
      .handleError(new Error('late init failure after replacement'));

    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:stopped', expect.anything());
    expect(stopped).not.toHaveBeenCalled();
  });

  it('R3: stop() 在 cancel/closeSession 的 5s race 之前同步收敛 pending', async () => {
    const bridge = createBridge();
    await bridge.start();

    const promise = bridge.unstable_createElicitation({
      mode: 'form',
      message: 'Need input',
      requestedSchema: { type: 'object', properties: {} },
    } as never);

    // 模拟 cancel 永久挂起：若 settle 在 5s race 之后，下面的 await 会超时
    const adapter = (bridge as unknown as {
      adapter: { cancelSession: ReturnType<typeof vi.fn> };
    }).adapter;
    adapter.cancelSession = vi.fn(() => new Promise(() => {}));

    const stopPromise = bridge.stop();
    expect(await promise).toEqual({ action: 'cancel' });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation:resolved', expect.objectContaining({
      reason: 'cancelled',
    }));

    await vi.advanceTimersByTimeAsync(5000);
    await stopPromise;
  });

  it('T-B11: 进程退出（spawner.closed）收敛 pending 并发 cancelled，1805s 后不再发 timeout', async () => {
    const bridge = createBridge();
    await bridge.start();

    const promise = bridge.unstable_createElicitation({
      mode: 'form',
      message: 'Need input',
      requestedSchema: { type: 'object', properties: {} },
    } as never);
    const requestId = (mockSocket.emit.mock.calls.find(
      (c: unknown[]) => c[0] === 'acp:elicitation',
    )![1] as { requestId: string }).requestId;

    mockSpawner.triggerExit();
    await Promise.resolve();
    await Promise.resolve();

    expect(await promise).toEqual({ action: 'cancel' });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation:resolved', expect.objectContaining({
      requestId,
      reason: 'cancelled',
      detail: 'process exited',
    }));

    // 真实时钟推进 1805s：timer 已清理，不得再发 timeout
    const resolvedReasons = mockSocket.emit.mock.calls
      .filter((c: unknown[]) => c[0] === 'acp:elicitation:resolved')
      .map((c: unknown[]) => (c[1] as { reason: string }).reason);
    await vi.advanceTimersByTimeAsync(1_805_000);
    const afterReasons = mockSocket.emit.mock.calls
      .filter((c: unknown[]) => c[0] === 'acp:elicitation:resolved')
      .map((c: unknown[]) => (c[1] as { reason: string }).reason);
    expect(afterReasons).toEqual(resolvedReasons);
    expect(afterReasons).not.toContain('timeout');
  });

  it('T-B11b: 连接断开（settlePendingOnDisconnect）收敛 pending 且不发 timeout', async () => {
    const bridge = createBridge();
    await bridge.start();

    const promise = bridge.unstable_createElicitation({
      mode: 'form',
      message: 'Need input',
      requestedSchema: { type: 'object', properties: {} },
    } as never);

    bridge.settlePendingOnDisconnect();

    expect(await promise).toEqual({ action: 'cancel' });
    await vi.advanceTimersByTimeAsync(1_805_000);
    const reasons = mockSocket.emit.mock.calls
      .filter((c: unknown[]) => c[0] === 'acp:elicitation:resolved')
      .map((c: unknown[]) => (c[1] as { reason: string }).reason);
    expect(reasons).toEqual(['cancelled']);
  });

  it('T-B11c: 收敛时发出 settled 事件（供请求级 Map 清理），响应/超时同样触发', async () => {
    const bridge = createBridge();
    const elicitationSettled = vi.fn();
    const permissionSettled = vi.fn();
    bridge.on('elicitation:settled', elicitationSettled);
    bridge.on('permission:settled', permissionSettled);

    const elicitationPromise = bridge.unstable_createElicitation({
      mode: 'form',
      message: 'Need input',
      requestedSchema: { type: 'object', properties: {} },
    } as never);
    const elicitationId = (mockSocket.emit.mock.calls.find(
      (c: unknown[]) => c[0] === 'acp:elicitation',
    )![1] as { requestId: string }).requestId;
    bridge.handleElicitationResponse(elicitationId, 'decline');
    await elicitationPromise;
    expect(elicitationSettled).toHaveBeenCalledWith(elicitationId);

    const permissionPromise = bridge.requestPermission({
      toolCall: { toolCallId: 'tc-1' },
      options: [{ optionId: 'opt-1', name: 'Allow', kind: 'allow_once' }],
    } as never);
    const permissionId = (mockSocket.emit.mock.calls.find(
      (c: unknown[]) => c[0] === 'acp:permission',
    )![1] as { requestId: string }).requestId;
    await vi.advanceTimersByTimeAsync(905_000);
    await permissionPromise;
    expect(permissionSettled).toHaveBeenCalledWith(permissionId);
  });

  it('T-B5e: Agent 自发 complete 时收敛 pending 并发 resolved(cancelled)', async () => {
    const bridge = createBridge();

    const promise = bridge.unstable_createElicitation({
      mode: 'url',
      message: 'Authorize',
      elicitationId: 'gh-oauth-2',
      url: 'https://example.com/auth',
    } as never);

    const requestId = (mockSocket.emit.mock.calls.find(
      (c: unknown[]) => c[0] === 'acp:elicitation',
    )![1] as { requestId: string }).requestId;

    await bridge.unstable_completeElicitation({ elicitationId: 'gh-oauth-2' } as never);

    expect(await promise).toEqual({ action: 'cancel' });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation:complete', {
      sessionId: 'sess-1',
      elicitationId: 'gh-oauth-2',
    });
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:elicitation:resolved', expect.objectContaining({
      requestId,
      reason: 'cancelled',
      detail: 'agent completed elicitation',
    }));

    mockSocket.emit.mockClear();
    await vi.advanceTimersByTimeAsync(1_805_000);
    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:elicitation:resolved', expect.anything());
  });
});

describe('AcpSessionBridge - processPrompt 有序 parts（2.17.0）', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge() {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-parts', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );
  }

  function connectionPrompt(): ReturnType<typeof vi.fn> {
    const last = mockClientSideConnection.mock.results.at(-1)?.value as { prompt: ReturnType<typeof vi.fn> };
    return last.prompt;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('T-BR1 parts 非空保序：[text,image,text] 精确一致且不追加 content 文本块', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();

    bridge.sendInput({
      type: 'text',
      content: '合并文本（不应进入 prompt）',
      parts: [
        { type: 'text', text: 'a' },
        { type: 'image', data: 'BASE64DATA', mimeType: 'image/png' },
        { type: 'text', text: 'b' },
      ],
    });

    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0][0].prompt).toEqual([
      { type: 'text', text: 'a' },
      { type: 'image', data: 'BASE64DATA', mimeType: 'image/png' },
      { type: 'text', text: 'b' },
    ]);
  });

  it('T-BR2 parts 为空：旧形态 [...attachments, {type:text,text:content}] 零回归', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();

    bridge.sendInput({
      type: 'text',
      content: 'hello',
      attachments: [{ type: 'image', data: 'X', mimeType: 'image/png' }],
    });

    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0][0].prompt).toEqual([
      { type: 'image', data: 'X', mimeType: 'image/png' },
      { type: 'text', text: 'hello' },
    ]);

    bridge.sendInput({ type: 'text', content: 'plain' });
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1][0].prompt).toEqual([{ type: 'text', text: 'plain' }]);
  });

  it('T-ATT1 parts 非文本映射：audio/resource/resource_link 与 text/image 保序一致', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();

    bridge.sendInput({
      type: 'text',
      content: 'x',
      parts: [
        { type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' },
        { type: 'resource_link', uri: 'https://example.com/a.txt', name: 'a.txt', size: 12 },
        { type: 'resource', uri: 'file:///tmp/b.txt', text: 'body', mimeType: 'text/plain' },
        { type: 'text', text: 'tail' },
      ],
    });

    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0][0].prompt).toEqual([
      { type: 'audio', data: 'AUDIO', mimeType: 'audio/mpeg' },
      {
        type: 'resource_link',
        uri: 'https://example.com/a.txt',
        name: 'a.txt',
        size: 12,
      },
      {
        type: 'resource',
        resource: { uri: 'file:///tmp/b.txt', text: 'body', mimeType: 'text/plain' },
      },
      { type: 'text', text: 'tail' },
    ]);
  });

  it('T-BR3 activePrompt 排队：parts 报文入队后按序消费', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();
    let resolveFirst!: (value: unknown) => void;
    prompt.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));

    bridge.sendInput({ type: 'text', content: 'one', parts: [{ type: 'text', text: 'first' }] });
    bridge.sendInput({ type: 'text', content: 'two', parts: [{ type: 'image', data: 'IMG', mimeType: 'image/jpeg' }, { type: 'text', text: 'second' }] });

    expect(prompt).toHaveBeenCalledTimes(1);
    resolveFirst({ stopReason: 'end_turn' });

    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1][0].prompt).toEqual([
      { type: 'image', data: 'IMG', mimeType: 'image/jpeg' },
      { type: 'text', text: 'second' },
    ]);
  });
});

describe('AcpSessionBridge - setConfigOption 布尔归一（T-CFG1~4）', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge() {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-cfg', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge-cfg');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function startedBridge() {
    mockNewSession.mockResolvedValueOnce({
      sessionId: 'acp-sess-abc',
      configOptions: [
        { id: 'flag', name: 'Flag', type: 'boolean', currentValue: false },
        { id: 'mode', name: 'Mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
      ],
    });
    const bridge = createBridge();
    await bridge.start();
    return bridge;
  }

  it('T-CFG1 布尔值 wire 形态：{ value: bool, type: "boolean" }', async () => {
    const bridge = await startedBridge();
    mockSetSessionConfigOption.mockResolvedValueOnce({});

    await bridge.setConfigOption('flag', true);

    expect(mockSetSessionConfigOption).toHaveBeenCalledWith({
      sessionId: 'acp-sess-abc',
      configId: 'flag',
      value: true,
      type: 'boolean',
    });
  });

  it('T-CFG2 字符串二次归一：本地快照为 boolean 时 "TRUE"/"false" 均转布尔', async () => {
    const bridge = await startedBridge();
    mockSetSessionConfigOption.mockResolvedValue({});

    await bridge.setConfigOption('flag', 'TRUE');
    await bridge.setConfigOption('flag', 'false');

    expect(mockSetSessionConfigOption).toHaveBeenNthCalledWith(1, {
      sessionId: 'acp-sess-abc',
      configId: 'flag',
      value: true,
      type: 'boolean',
    });
    expect(mockSetSessionConfigOption).toHaveBeenNthCalledWith(2, {
      sessionId: 'acp-sess-abc',
      configId: 'flag',
      value: false,
      type: 'boolean',
    });
  });

  it('T-CFG3 非 boolean 配置项零回归：字符串原样、无 type 字段', async () => {
    const bridge = await startedBridge();
    mockSetSessionConfigOption.mockResolvedValue({});

    await bridge.setConfigOption('mode', 'code');
    await bridge.setConfigOption('unknown', 'true');

    expect(mockSetSessionConfigOption).toHaveBeenNthCalledWith(1, {
      sessionId: 'acp-sess-abc',
      configId: 'mode',
      value: 'code',
    });
    expect(mockSetSessionConfigOption).toHaveBeenNthCalledWith(2, {
      sessionId: 'acp-sess-abc',
      configId: 'unknown',
      value: 'true',
    });
  });

  it('T-CFG4 成功响应快照回发 acp:config-options（零回归）', async () => {
    const bridge = await startedBridge();
    mockSetSessionConfigOption.mockResolvedValueOnce({
      configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: true }],
    });

    await bridge.setConfigOption('flag', 'true');

    expect(mockSocket.emit).toHaveBeenCalledWith('acp:config-options', {
      sessionId: 'sess-cfg',
      configOptions: [expect.objectContaining({ id: 'flag', type: 'boolean', currentValue: 'true' })],
    });
  });
});

describe('AcpSessionBridge - handleStateUpdate flush order', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    testLog = createTestLogger('acp-bridge-flush');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('flushes buffered text chunks before emitting acp:session:state(idle) and acp:prompt:complete', async () => {
    const mockSocket = createMockSocket();
    const mockSpawner = new MockAcpSpawner();
    const bridge = new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-flush', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );

    const internal = bridge as unknown as {
      handleStateUpdate: (u: { state: 'idle' | 'running' | 'requires_action'; stopReason?: string | null }) => void;
    };

    internal.handleStateUpdate({ state: 'running' });

    // Un-ID'd text chunk enters the 50ms debounce buffer
    await bridge.sessionUpdate({
      sessionId: 'acp-sess-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'buffered-final' },
      },
    } as never);

    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:message', expect.anything());

    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });

    const events = mockSocket.emit.mock.calls.map((c: unknown[]) => c[0]);
    const msgIdx = events.indexOf('acp:message');
    const idleIdx = mockSocket.emit.mock.calls.findIndex(
      (c: unknown[]) => c[0] === 'acp:session:state' && (c[1] as { state: string }).state === 'idle',
    );
    const completeIdx = events.indexOf('acp:prompt:complete');

    expect(msgIdx).toBeGreaterThanOrEqual(0);
    expect(idleIdx).toBeGreaterThan(msgIdx);
    expect(completeIdx).toBeGreaterThan(idleIdx);
  });

  it('ignores v2 user_message and user_message_chunk in live sessionUpdate', async () => {
    const mockSocket = createMockSocket();
    const mockSpawner = new MockAcpSpawner();
    const bridge = new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-user-msg', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );

    await bridge.sessionUpdate({
      sessionId: 'acp-sess-1',
      update: {
        sessionUpdate: 'user_message',
        messageId: 'u1',
        content: [{ type: 'text', text: 'hello' }],
      },
    } as never);

    await bridge.sessionUpdate({
      sessionId: 'acp-sess-1',
      update: {
        sessionUpdate: 'user_message_chunk',
        messageId: 'u1',
        content: { type: 'text', text: 'hello' },
      },
    } as never);

    expect(mockSocket.emit).not.toHaveBeenCalledWith('acp:message', expect.anything());
  });
});

describe('AcpSessionBridge - terminal stream', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge() {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-term', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T-TSB1: 50ms 时间窗合并 base64 块并保持字节保真', async () => {
    const bridge = createBridge();
    const world = Buffer.from('世界', 'utf8');
    bridge.handleTerminalOutputChunk({
      terminalId: 'term-1',
      data: Buffer.concat([Buffer.from('hello '), world.subarray(0, 2)]).toString('base64'),
    });
    bridge.handleTerminalOutputChunk({
      terminalId: 'term-1',
      data: Buffer.concat([world.subarray(2), Buffer.from('\u001b[31mred\u001b[0m')]).toString('base64'),
    });

    vi.advanceTimersByTime(50);

    const call = mockSocket.emit.mock.calls.find((c: unknown[]) => c[0] === 'acp:terminal:output');
    expect(call).toBeTruthy();
    const payload = call![1] as { seq: number; chunks: string[] };
    expect(payload.seq).toBe(1);
    expect(Buffer.concat(payload.chunks.map((chunk) => Buffer.from(chunk, 'base64'))).toString('utf8'))
      .toBe('hello 世界\u001b[31mred\u001b[0m');
  });

  it('T-TSB2: 单批 ≤64KiB 超限拆批且 seq 单调', () => {
    const bridge = createBridge();
    const bytes = Buffer.alloc(130 * 1024, 0x61);
    bridge.handleTerminalOutputChunk({ terminalId: 'term-1', data: bytes.toString('base64') });

    const outputs = mockSocket.emit.mock.calls
      .filter((c: unknown[]) => c[0] === 'acp:terminal:output')
      .map((c: unknown[]) => c[1] as { seq: number; chunks: string[] });
    expect(outputs.length).toBe(3);
    expect(outputs.map((o) => o.seq)).toEqual([1, 2, 3]);
    for (const output of outputs) {
      expect(Buffer.from(output.chunks[0], 'base64').length).toBeLessThanOrEqual(64 * 1024);
    }
  });

  it('T-TSB3: 512KiB 有界缓冲丢最早字节并累计 droppedBytes', () => {
    const bridge = createBridge();
    const big = Buffer.alloc(600 * 1024, 0x62);
    bridge.handleTerminalOutputChunk({ terminalId: 'term-1', data: big.toString('base64') });

    const outputs = mockSocket.emit.mock.calls
      .filter((c: unknown[]) => c[0] === 'acp:terminal:output')
      .map((c: unknown[]) => c[1] as { droppedBytes?: number; chunks: string[] });
    const dropped = outputs.reduce((sum, o) => sum + (o.droppedBytes ?? 0), 0);
    const bytes = outputs.reduce(
      (sum, o) => sum + Buffer.from(o.chunks[0], 'base64').length,
      0,
    );
    expect(dropped).toBe(600 * 1024 - 512 * 1024);
    expect(bytes).toBe(512 * 1024);
  });

  it('T-TSB4: 状态快照/退出即刻 flush 并发出 update', async () => {
    const bridge = createBridge();
    bridge.handleTerminalOutputChunk({ terminalId: 'term-1', data: Buffer.from('a').toString('base64') });
    await bridge.handleTerminalUpdate({
      terminalId: 'term-1',
      capabilities: { cancel: {} },
      exitStatus: { exitCode: 0, signal: null },
    });

    const events = mockSocket.emit.mock.calls.map((c: unknown[]) => c[0]);
    expect(events.indexOf('acp:terminal:output')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('acp:terminal:output')).toBeLessThan(events.indexOf('acp:terminal:update'));
  });

  it('T-TSB5: cancelable=false 本地拒绝且回执错误码', async () => {
    const bridge = createBridge();
    await bridge.handleTerminalUpdate({ terminalId: 'term-1', capabilities: { cancel: {} } });
    await bridge.handleTerminalUpdate({ terminalId: 'term-1', capabilities: null });
    await bridge.cancelTerminal({ sessionId: 'sess-term', terminalId: 'term-1', requestId: 'terminalcancel_1' });

    expect(mockSocket.emit).toHaveBeenCalledWith('acp:terminal:cancel:result', expect.objectContaining({
      requestId: 'terminalcancel_1',
      success: false,
      error: { code: 'TERMINAL_NOT_CANCELLABLE', message: expect.any(String) },
    }));
  });
});

describe('AcpSessionBridge - 跨 Harness 会话接力注入裁决（T-HOFB1，Issue #726）', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function createBridge(handoffPack?: string, systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> }, maxProtocolVersion?: 1 | 2) {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-1', cwd: '/home/user', logger: testLog.logger, handoffPack, systemPrompt, maxProtocolVersion },
      mockSpawner as never,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('能力命中（v1 sessionCapabilities.systemPrompt）→ 随 session/new 注入并回执 system_prompt', async () => {
    mockInitialize.mockResolvedValueOnce({
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
    });
    const bridge = createBridge('## 1. 交接说明与任务目标\n接力包');
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    const newSessionArgs = mockNewSession.mock.calls[0][0] as {
      systemPrompt?: { content: Array<{ text: string }> };
    };
    expect(newSessionArgs.systemPrompt?.content.map((block) => block.text).join('\n')).toContain('接力包');
    const payload = initialized.mock.calls[0][0] as { contextDelivery?: string };
    expect(payload.contextDelivery).toBe('system_prompt');
  });

  it('能力命中（v2 session.systemPrompt）→ 裁决注入并置 system_prompt', () => {
    const bridge = createBridge('接力包 v2') as unknown as {
      agentCapabilitiesRaw: unknown;
      adapter: { protocolVersion: number } | null;
      contextDelivery?: string;
      resolveStartSystemPrompt: () => { content: Array<{ text: string }> } | undefined;
    };
    bridge.agentCapabilitiesRaw = { session: { systemPrompt: {} } };
    bridge.adapter = { protocolVersion: 2 };

    const prompt = bridge.resolveStartSystemPrompt();
    expect(prompt?.content.map((block) => block.text).join('\n')).toContain('接力包 v2');
    expect(bridge.contextDelivery).toBe('system_prompt');
  });

  it('能力未命中 → 交接包入 inputQueue 作为首条 prompt 并回执 first_message（不随 session/new 注入）', async () => {
    mockInitialize.mockResolvedValueOnce({ protocolVersion: 1, agentCapabilities: {} });
    const bridge = createBridge('## 1. 交接说明与任务目标\n降级包');
    const initialized = vi.fn();
    const processPrompt = vi.fn().mockResolvedValue(undefined);
    (bridge as unknown as { processPrompt: typeof processPrompt }).processPrompt = processPrompt;
    bridge.on('acp:initialized', initialized);

    await bridge.start();

    const newSessionArgs = mockNewSession.mock.calls[0][0] as { systemPrompt?: unknown };
    expect(newSessionArgs.systemPrompt).toBeUndefined();
    expect(processPrompt).toHaveBeenCalledTimes(1);
    expect(processPrompt.mock.calls[0][0]).toMatchObject({
      message: { type: 'text', content: '## 1. 交接说明与任务目标\n降级包' },
    });
    expect((initialized.mock.calls[0][0] as { contextDelivery?: string }).contextDelivery).toBe('first_message');
  });

  it('非交接启动不输出 contextDelivery', async () => {
    const bridge = createBridge();
    const initialized = vi.fn();
    bridge.on('acp:initialized', initialized);
    await bridge.start();
    expect((initialized.mock.calls[0][0] as Record<string, unknown>).contextDelivery).toBeUndefined();
  });
});

describe('AcpSessionBridge - 运行期配置应用门（T-AGCFG1~5，#762）', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockSpawner: MockAcpSpawner;

  function modelConfigOption(currentValue: string) {
    return {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue,
      options: [
        { value: 'gpt-4', name: 'GPT-4' },
        { value: 'gpt-5', name: 'GPT-5' },
      ],
    };
  }

  function createBridge() {
    return new AcpSessionBridge(
      mockSocket as never,
      { sessionId: 'sess-gate', cwd: '/home/user', logger: testLog.logger },
      mockSpawner as never,
    );
  }

  function connectionPrompt(): ReturnType<typeof vi.fn> {
    const last = mockClientSideConnection.mock.results.at(-1)?.value as {
      prompt: ReturnType<typeof vi.fn>;
    };
    return last.prompt;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockNewSession.mockResolvedValue({
      sessionId: 'acp-sess-abc',
      configOptions: [modelConfigOption('gpt-4')],
    });
    mockSetSessionConfigOption.mockReset().mockResolvedValue({
      configOptions: [modelConfigOption('gpt-5')],
    });
    mockSocket = createMockSocket();
    mockSpawner = new MockAcpSpawner();
    testLog = createTestLogger('acp-bridge-gate');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mockNewSession.mockResolvedValue({ sessionId: 'acp-sess-abc' });
  });

  it('T-AGCFG1: setModel 在途时同会话 prompt 排队，配置应用后才投递', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();

    let resolveApply!: (value: unknown) => void;
    mockSetSessionConfigOption.mockImplementationOnce(
      () => new Promise((resolve) => { resolveApply = resolve; }),
    );

    const applying = bridge.setModel('gpt-5');
    bridge.sendInput({ type: 'text', content: 'continue' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(prompt).not.toHaveBeenCalled();

    resolveApply({ configOptions: [modelConfigOption('gpt-5')] });
    await applying;
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0][0].prompt).toEqual([{ type: 'text', text: 'continue' }]);
  });

  it('T-AGCFG2: 配置应用失败不阻断投递（失败只上抛给调用方，门照常放行）', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();
    mockSetSessionConfigOption.mockRejectedValueOnce(new Error('model apply failed'));

    const applying = bridge.setModel('gpt-5').catch((err: unknown) => err);
    bridge.sendInput({ type: 'text', content: 'after-failure' });

    await expect(applying).resolves.toBeInstanceOf(Error);
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0][0].prompt).toEqual([{ type: 'text', text: 'after-failure' }]);
  });

  it('T-AGCFG3: 配置永不收敛时 5s 超时后照常投递并记录告警', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();
    vi.useFakeTimers();
    mockSetSessionConfigOption.mockImplementationOnce(() => new Promise(() => {}));

    void bridge.setModel('gpt-5');
    bridge.sendInput({ type: 'text', content: 'timeout-delivery' });
    expect(prompt).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(prompt.mock.calls[0][0].prompt).toEqual([{ type: 'text', text: 'timeout-delivery' }]);
    expect(
      testLog.records.some((record) => record.msg === 'acp config apply gate timeout'),
    ).toBe(true);
  });

  it('T-AGCFG4: running 期间行为不变（排队，回合结束补发，不触发配置门）', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();
    const internal = bridge as unknown as {
      handleStateUpdate: (update: { state: 'running' | 'idle'; stopReason?: string }) => void;
    };

    internal.handleStateUpdate({ state: 'running' });
    bridge.sendInput({ type: 'text', content: 'queued-while-running' });
    expect(prompt).not.toHaveBeenCalled();

    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    expect(prompt.mock.calls[0][0].prompt).toEqual([
      { type: 'text', text: 'queued-while-running' },
    ]);
  });

  it('T-AGCFG5: stop() 清理配置门与待补发队列，不再投递、无定时器残留', async () => {
    const bridge = createBridge();
    await bridge.start();
    const prompt = connectionPrompt();
    vi.useFakeTimers();
    mockSetSessionConfigOption.mockImplementationOnce(() => new Promise(() => {}));

    void bridge.setModel('gpt-5');
    bridge.sendInput({ type: 'text', content: 'dropped-on-stop' });
    expect(prompt).not.toHaveBeenCalled();

    await bridge.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(prompt).not.toHaveBeenCalled();
    const internal = bridge as unknown as { configGateTimer: unknown; inputQueue: unknown[] };
    expect(internal.configGateTimer).toBeNull();
    expect(internal.inputQueue).toEqual([]);
  });
});
