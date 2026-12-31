import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AcpSessionBridge } from './bridge.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';

class MockAcpSpawner {
  pid = 123;
  start = vi.fn();
  stop = vi.fn();
  isRunning = vi.fn().mockReturnValue(true);
  _stdin = new WritableStream();
  _stdout = new ReadableStream();
  get stdin() { return this._stdin; }
  get stdout() { return this._stdout; }
  get closed() { return Promise.resolve(); }
}

interface FakeAdapter {
  protocolVersion: 1 | 2;
  prompt: ReturnType<typeof vi.fn>;
  cancelSession: ReturnType<typeof vi.fn>;
  closeSession: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

interface BridgeInternals {
  adapter: FakeAdapter | null;
  acpSessionId: string | null;
  activeDispatch: {
    dispatchId: number;
    message: { content: string };
    rpcSettled: boolean;
    stateProgressObserved: boolean;
    noStateGraceTimer: ReturnType<typeof setTimeout> | null;
  } | null;
  dispatchSeq: number;
  inputQueue: unknown[];
  configGateExpired: boolean;
  configGateTimer: ReturnType<typeof setTimeout> | null;
  handleStateUpdate: (update: { state: 'idle' | 'running' | 'requires_action'; stopReason?: string | null }) => void;
  tryStartDispatch: (options?: { ignoreConfigGate?: boolean }) => void;
  trackConfigApply: <T>(fn: () => Promise<T>) => Promise<T>;
  processPrompt: (token: unknown) => Promise<void>;
}

function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('AcpSessionBridge - 单派发所有权与 v2 无状态宽限（Issue #946）', () => {
  let testLog: TestLogger;
  let socket: { emit: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn>; off: ReturnType<typeof vi.fn> };
  let spawner: MockAcpSpawner;
  let bridge: AcpSessionBridge;
  let internal: BridgeInternals;
  let adapter: FakeAdapter;
  let events: string[];

  function createBridge(protocolVersion: 1 | 2 = 2) {
    events = [];
    socket = {
      emit: vi.fn((event: string, payload?: Record<string, unknown>) => {
        events.push(`${event}:${String(payload?.state ?? payload?.stopReason ?? '')}`);
        return true;
      }),
      on: vi.fn(),
      off: vi.fn(),
    };
    spawner = new MockAcpSpawner();
    bridge = new AcpSessionBridge(
      socket as never,
      { sessionId: 'sess-dsp', cwd: '/tmp', logger: testLog.logger },
      spawner as never,
    );
    adapter = {
      protocolVersion,
      prompt: vi.fn().mockResolvedValue(protocolVersion === 2 ? { messageId: 'm-1' } : { stopReason: 'end_turn' }),
      cancelSession: vi.fn().mockResolvedValue(undefined),
      closeSession: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    internal = bridge as unknown as BridgeInternals;
    internal.adapter = adapter;
    internal.acpSessionId = 'acp-1';
    return bridge;
  }

  async function flush() {
    await vi.advanceTimersByTimeAsync(0);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    testLog = createTestLogger('acp-bridge-dispatch');
    createBridge(2);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T-DSP1: captureCheckpoint 挂起期间背靠背输入严格 FIFO 排队，不并发 adapter.prompt', async () => {
    const capture = deferred<void>();
    const checkpointHandler = { capture: vi.fn(() => capture.promise) } as never;
    bridge = new AcpSessionBridge(
      socket as never,
      { sessionId: 'sess-dsp', cwd: '/tmp', logger: testLog.logger, checkpointHandler },
      spawner as never,
    );
    internal = bridge as unknown as BridgeInternals;
    internal.adapter = adapter;
    internal.acpSessionId = 'acp-1';

    bridge.sendInput({ type: 'text', content: 'first' });
    bridge.sendInput({ type: 'text', content: 'second' });
    await flush();

    expect(internal.activeDispatch).not.toBeNull();
    expect(adapter.prompt).not.toHaveBeenCalled();
    expect(internal.inputQueue).toHaveLength(1);

    capture.resolve();
    await flush();

    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(adapter.prompt.mock.calls[0][0].prompt).toEqual([{ type: 'text', text: 'first' }]);

    // v2 状态边沿完成第一轮后才派发第二条
    internal.handleStateUpdate({ state: 'running' });
    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });
    await flush();

    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt.mock.calls[1][0].prompt).toEqual([{ type: 'text', text: 'second' }]);
  });

  it('T-DSP2: v2 RPC 成功但宽限 1.5s 无状态跃迁 → 释放并 drain，不合成外部状态事件', async () => {
    bridge.sendInput({ type: 'text', content: 'compact' });
    bridge.sendInput({ type: 'text', content: 'follow-up' });
    await flush();

    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt.mock.calls[1][0].prompt).toEqual([{ type: 'text', text: 'follow-up' }]);
    expect(events.filter((e) => e.startsWith('acp:session:state:'))).toEqual([]);
    expect(events.filter((e) => e.startsWith('acp:prompt:'))).toEqual([]);
    expect(testLog.records).toContainEqual(
      expect.objectContaining({
        event: 'acp_v2_prompt_completed_without_state_transition',
        sessionId: 'sess-dsp',
        graceMs: 1500,
      }),
    );
  });

  it('T-DSP3: 宽限内到达 running 取消定时器，长任务超过宽限不被释放', async () => {
    bridge.sendInput({ type: 'text', content: 'long' });
    bridge.sendInput({ type: 'text', content: 'next' });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(internal.activeDispatch?.noStateGraceTimer).not.toBeNull();

    await vi.advanceTimersByTimeAsync(500);
    internal.handleStateUpdate({ state: 'running' });
    expect(internal.activeDispatch?.noStateGraceTimer).toBeNull();
    expect(internal.activeDispatch).not.toBeNull();

    // 宽限窗口已越过：已观察到 running 的长任务不得被释放
    await vi.advanceTimersByTimeAsync(5_000);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(internal.activeDispatch).not.toBeNull();

    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
  });

  it('T-DSP4: running/requires_action 边沿不释放所有权；(running|requires_action)→idle 先发事件再 drain', async () => {
    adapter.prompt.mockReturnValue(new Promise(() => {}));
    bridge.sendInput({ type: 'text', content: 'one' });
    bridge.sendInput({ type: 'text', content: 'two' });
    await flush();

    internal.handleStateUpdate({ state: 'running' });
    expect(events).toEqual(['acp:session:state:running', 'acp:prompt:start:']);
    expect(internal.activeDispatch).not.toBeNull();

    internal.handleStateUpdate({ state: 'requires_action' });
    expect(events).toEqual([
      'acp:session:state:running',
      'acp:prompt:start:',
      'acp:session:state:requires_action',
    ]);
    expect(internal.activeDispatch).not.toBeNull();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);

    // 第二条在队列中，idle 边沿必须先把状态/完成事件发出，再 drain 下一条
    adapter.prompt.mockImplementationOnce(() => {
      events.push('adapter.prompt:two');
      return new Promise(() => {});
    });
    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });
    await flush();

    const idleStateIdx = events.indexOf('acp:session:state:idle');
    const completeIdx = events.indexOf('acp:prompt:complete:end_turn');
    const secondPromptIdx = events.indexOf('adapter.prompt:two');
    expect(idleStateIdx).toBeGreaterThanOrEqual(0);
    expect(completeIdx).toBeGreaterThan(idleStateIdx);
    expect(secondPromptIdx).toBeGreaterThan(completeIdx);
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
  });

  it('T-DSP5: 同态状态快照幂等忽略（idle→idle / running→running）', async () => {
    adapter.prompt.mockReturnValue(new Promise(() => {}));
    bridge.sendInput({ type: 'text', content: 'one' });
    await flush();
    internal.handleStateUpdate({ state: 'idle' });
    internal.handleStateUpdate({ state: 'running' });
    const countAfterFirst = socket.emit.mock.calls.length;

    internal.handleStateUpdate({ state: 'running' });
    internal.handleStateUpdate({ state: 'idle' });
    // idle 完成一轮会发 state idle + prompt complete
    internal.handleStateUpdate({ state: 'idle' });
    expect(socket.emit.mock.calls.length).toBe(countAfterFirst + 2);
  });

  it('T-DSP6: 旧令牌迟到 RPC resolve/reject 不释放新周期/不误 drain，记录 stale 日志', async () => {
    const firstRpc = deferred<{ messageId: string }>();
    adapter.prompt.mockReturnValueOnce(firstRpc.promise);
    bridge.sendInput({ type: 'text', content: 'first' });
    bridge.sendInput({ type: 'text', content: 'second' });
    await flush();

    const secondRpc = deferred<{ messageId: string }>();
    adapter.prompt.mockReturnValueOnce(secondRpc.promise);
    internal.handleStateUpdate({ state: 'running' });
    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(internal.activeDispatch?.message.content).toBe('second');

    // 推进到第三条并保持其活跃（默认 mockResolvedValue 会启动宽限，未到 1500ms 仍活跃）
    bridge.sendInput({ type: 'text', content: 'third' });
    internal.handleStateUpdate({ state: 'running' });
    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(3);
    const thirdToken = internal.activeDispatch;
    expect(thirdToken?.message.content).toBe('third');

    // 旧 RPC 迟到 resolve/reject：不得释放当前令牌、不得 drain 或再次发事件
    const emitCountBefore = socket.emit.mock.calls.length;
    firstRpc.resolve({ messageId: 'm-old' });
    secondRpc.reject(new Error('late failure'));
    await flush();
    expect(internal.activeDispatch).toBe(thirdToken);
    expect(adapter.prompt).toHaveBeenCalledTimes(3);
    expect(socket.emit.mock.calls.length).toBe(emitCountBefore);
    expect(testLog.records).toContainEqual(
      expect.objectContaining({ event: 'acp_dispatch_stale_completion_ignored' }),
    );
  });

  it('T-DSP7: v1 RPC 同步完成/异常均释放并 drain 下一条', async () => {
    createBridge(1);
    const first = deferred<{ stopReason: string }>();
    adapter.prompt.mockReturnValueOnce(first.promise);
    bridge.sendInput({ type: 'text', content: 'v1-first' });
    bridge.sendInput({ type: 'text', content: 'v1-second' });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);

    const second = deferred<{ stopReason: string }>();
    adapter.prompt.mockReturnValueOnce(second.promise);
    first.resolve({ stopReason: 'end_turn' });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt.mock.calls[1][0].prompt).toEqual([{ type: 'text', text: 'v1-second' }]);

    adapter.prompt.mockReturnValueOnce(new Promise(() => {}));
    bridge.sendInput({ type: 'text', content: 'v1-third' });
    second.reject(new Error('v1 failure'));
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(3);
    expect(adapter.prompt.mock.calls[2][0].prompt).toEqual([{ type: 'text', text: 'v1-third' }]);
    expect(internal.activeDispatch?.message.content).toBe('v1-third');
  });

  it('T-DSP8a: v2 RPC 失败（idle）→ 合成 prompt:start/complete(error) 后 drain', async () => {
    const first = deferred<{ messageId: string }>();
    adapter.prompt.mockReturnValueOnce(first.promise);
    bridge.sendInput({ type: 'text', content: 'fail-idle' });
    bridge.sendInput({ type: 'text', content: 'after-fail' });
    await flush();

    adapter.prompt.mockImplementationOnce(() => new Promise(() => {}));
    first.reject(new Error('rpc failed'));
    await flush();

    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(events).toEqual([
      'acp:prompt:start:',
      'acp:prompt:complete:error',
    ]);
    expect(events).toHaveLength(2);
  });

  it('T-DSP8b: v2 RPC 失败（running）→ 走 handleStateUpdate(idle, error) 并 drain，不重复 drain', async () => {
    const first = deferred<{ messageId: string }>();
    adapter.prompt.mockReturnValueOnce(first.promise);
    bridge.sendInput({ type: 'text', content: 'fail-running' });
    bridge.sendInput({ type: 'text', content: 'after-fail' });
    await flush();

    adapter.prompt.mockImplementationOnce(() => new Promise(() => {}));
    internal.handleStateUpdate({ state: 'running' });
    events.length = 0;
    first.reject(new Error('rpc failed'));
    await flush();

    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    const idleIdx = events.indexOf('acp:session:state:idle');
    const completeIdx = events.indexOf('acp:prompt:complete:error');
    expect(idleIdx).toBeGreaterThanOrEqual(0);
    expect(completeIdx).toBeGreaterThan(idleIdx);
    expect(events).toEqual(['acp:session:state:idle', 'acp:prompt:complete:error']);
  });

  it('T-DSP9a: 配置应用门 5s 超时仅豁免 configApplyInFlight===0，仍保持单所有权且周期内后续输入继续放行', async () => {
    const apply = deferred<void>();
    void internal.trackConfigApply(() => apply.promise).catch(() => {});
    adapter.prompt.mockReturnValue(new Promise(() => {}));
    bridge.sendInput({ type: 'text', content: 'first-after-gate' });
    bridge.sendInput({ type: 'text', content: 'second-after-gate' });
    await flush();

    expect(adapter.prompt).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(adapter.prompt).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(adapter.prompt.mock.calls[0][0].prompt).toEqual([{ type: 'text', text: 'first-after-gate' }]);
    expect(internal.configGateExpired).toBe(true);
    expect(internal.activeDispatch).not.toBeNull();

    // 配置请求仍挂起、当前轮进行中：第二条继续排队，说明单所有权未被绕过
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    internal.handleStateUpdate({ state: 'running' });
    internal.handleStateUpdate({ state: 'idle', stopReason: 'end_turn' });
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(adapter.prompt.mock.calls[1][0].prompt).toEqual([{ type: 'text', text: 'second-after-gate' }]);

    // 配置链收敛归零后清除过期豁免
    apply.resolve();
    await flush();
    expect(internal.configGateExpired).toBe(false);
    expect(internal.configGateTimer).toBeNull();
  });

  it('T-DSP9b: 配置链失败不阻断后续输入，归零后清除放行标记', async () => {
    const apply = deferred<void>();
    const tracked = internal.trackConfigApply(() => apply.promise);
    adapter.prompt.mockResolvedValueOnce({ messageId: 'm-ok' });
    bridge.sendInput({ type: 'text', content: 'after-config-failure' });
    await flush();
    expect(adapter.prompt).not.toHaveBeenCalled();

    apply.reject(new Error('config failed'));
    await expect(tracked).rejects.toThrow('config failed');
    await flush();
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(adapter.prompt.mock.calls[0][0].prompt).toEqual([
      { type: 'text', text: 'after-config-failure' },
    ]);
    expect(internal.configGateExpired).toBe(false);
  });

  it('T-DSP10a: stop() 清空队列/取消宽限与配置门定时器/令牌失效，迟到状态回调无副作用', async () => {
    const apply = deferred<void>();
    void internal.trackConfigApply(() => apply.promise).catch(() => {});
    adapter.prompt.mockResolvedValueOnce({ messageId: 'm-grace' });
    bridge.sendInput({ type: 'text', content: 'first' });
    bridge.sendInput({ type: 'text', content: 'second' });
    await flush();
    expect(adapter.prompt).not.toHaveBeenCalled();

    // 配置门超时放行首条 → 进入 v2 无状态宽限窗口
    await vi.advanceTimersByTimeAsync(5_000);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(internal.activeDispatch?.noStateGraceTimer).not.toBeNull();

    await bridge.stop();
    expect(internal.activeDispatch).toBeNull();
    expect(internal.inputQueue).toEqual([]);
    expect(internal.configGateTimer).toBeNull();
    expect(internal.configGateExpired).toBe(false);

    const emitCount = socket.emit.mock.calls.length;
    internal.handleStateUpdate({ state: 'running' });
    internal.handleStateUpdate({ state: 'idle' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(socket.emit.mock.calls.length).toBe(emitCount);
  });

  it('T-DSP10b: suspend() 取消在途对话并清理队列/令牌，迟到 RPC 无副作用', async () => {
    const first = deferred<{ messageId: string }>();
    adapter.prompt.mockReturnValueOnce(first.promise);
    bridge.sendInput({ type: 'text', content: 'first' });
    bridge.sendInput({ type: 'text', content: 'second' });
    await flush();

    await bridge.suspend();
    expect(adapter.cancelSession).toHaveBeenCalledWith('acp-1');
    expect(internal.activeDispatch).toBeNull();
    expect(internal.inputQueue).toEqual([]);

    first.resolve({ messageId: 'late' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    expect(events.filter((e) => e.startsWith('acp:prompt:'))).toEqual([]);
  });

  it('T-DSP11: ACP_V2_NO_STATE_GRACE_MS 自定义值生效，非法/缺省回落 1500ms', async () => {
    vi.stubEnv('ACP_V2_NO_STATE_GRACE_MS', '300');
    bridge.sendInput({ type: 'text', content: 'custom-1' });
    bridge.sendInput({ type: 'text', content: 'custom-2' });
    await flush();
    await vi.advanceTimersByTimeAsync(299);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
    expect(testLog.records).toContainEqual(
      expect.objectContaining({
        event: 'acp_v2_prompt_completed_without_state_transition',
        graceMs: 300,
      }),
    );

    // 非法值回落 1500ms
    createBridge(2);
    vi.stubEnv('ACP_V2_NO_STATE_GRACE_MS', 'not-a-number');
    bridge.sendInput({ type: 'text', content: 'invalid-1' });
    bridge.sendInput({ type: 'text', content: 'invalid-2' });
    await flush();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(adapter.prompt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(adapter.prompt).toHaveBeenCalledTimes(2);
  });
});
