import { describe, it, expect, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => void>();
  const socket: Record<string, any> = {};
  socket.on = (event: string, handler: (...args: any[]) => void) => {
    handlers.set(event, handler);
    return socket;
  };
  socket.emit = vi.fn(() => socket);
  socket.disconnect = vi.fn(() => socket);
  socket.connect = vi.fn(() => socket);
  socket.close = vi.fn(() => socket);
  return { handlers, socket };
});

vi.mock('socket.io-client', () => ({ io: () => fake.socket }));

const probe = vi.hoisted(() => ({ probeAcpServerOptions: vi.fn() }));
vi.mock('./acp/prober.js', () => probe);

const login = vi.hoisted(() => ({
  instances: [] as Array<{
    run: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    finish: (outcome: unknown) => void;
  }>,
  logout: vi.fn(async () => ({ success: true, usedFallback: false })),
  loggedIn: vi.fn(async () => false),
}));

vi.mock('./harness/kimi-login.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./harness/kimi-login.js')>();
  class FakeKimiLoginFlow {
    run = vi.fn((handlers: any) => {
      (this as any).handlersRef = handlers;
      return new Promise((resolve) => {
        (this as any).resolveRef = resolve;
      });
    });
    cancel = vi.fn();
    constructor() {
      login.instances.push(this as never);
    }
  }
  class FakeKimiLogoutFlow {
    run = vi.fn(() => login.logout());
  }
  return {
    ...actual,
    KimiLoginFlow: FakeKimiLoginFlow,
    KimiLogoutFlow: FakeKimiLogoutFlow,
    detectKimiLoggedIn: vi.fn(() => login.loggedIn()),
  };
});

import { connectToServer } from './socketio-client.js';
import { version as PACKAGE_VERSION } from '../package.json';

function setup() {
  fake.handlers.clear();
  fake.socket.emit.mockClear();
  login.instances.length = 0;
  login.logout.mockClear();
  login.loggedIn.mockReset().mockResolvedValue(false);
  probe.probeAcpServerOptions.mockReset().mockResolvedValue({
    modes: [],
    availableModels: [],
    currentModeId: null,
    currentModelId: null,
  });
  connectToServer('http://localhost:4001', 'key', {
    handshakeToken: 'key',
    skipLocalMcpStart: true,
    handleWorkload: false,
    persistConfig: false,
    onShutdown: vi.fn(),
  });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
function emitted(event: string) {
  return fake.socket.emit.mock.calls.filter((call: unknown[]) => call[0] === event).map((call: unknown[]) => call[1]);
}

describe('CONTROLLER_VERSION', () => {
  it('register 上报版本取自 package.json（无第二处常量）', async () => {
    setup();
    fake.handlers.get('connect')?.();
    expect(PACKAGE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    await vi.waitFor(() => {
      expect(emitted('register')[0]).toMatchObject({ version: PACKAGE_VERSION });
    });
  });
});

describe('harness 登录闸门接线（2.26.0 设置项主动发起）', () => {
  it('非 kimi_code: 零登录流程零事件，探测直接执行', async () => {
    setup();
    await fake.handlers.get('acp:probe-options')?.({
      requestId: 'r1',
      serverType: 'opencode',
    });
    expect(login.instances).toHaveLength(0);
    expect(probe.probeAcpServerOptions).toHaveBeenCalledWith('opencode');
    expect(emitted('harness:login:required')).toHaveLength(0);
  });

  it('kimi_code 未登录：只探测提示，不发起登录且不阻断动作', async () => {
    setup();
    await fake.handlers.get('acp:start')?.({
      requestId: 'r2',
      sessionId: 's2',
      serverType: 'kimi_code',
      cwd: '/tmp',
    });
    expect(login.instances).toHaveLength(0);
    expect(emitted('harness:login:required')).toHaveLength(0);
    // 未登录不产生 reason:auth（动作未被拦截），失败原因是真实启动错误
    expect(emitted('acp:start:result')[0]).not.toMatchObject({ reason: 'auth' });
  });

  it('harness:login:start 下行 → 设备码 required/succeeded 上行（requestId 回带、trigger=settings）', async () => {
    setup();
    fake.handlers.get('harness:login:start')?.({ requestId: 'req-1', serverType: 'kimi_code' });
    await tick();
    expect(login.instances).toHaveLength(1);

    (login.instances[0] as any).handlersRef.onDeviceFlow({
      url: 'https://www.kimi.com/code/authorize_device?user_code=4CQ4-0XIG',
      userCode: '4CQ4-0XIG',
      expiresInSeconds: 1800,
    });
    expect(emitted('harness:login:required')[0]).toEqual({
      requestId: 'req-1',
      serverType: 'kimi_code',
      trigger: 'settings',
      url: 'https://www.kimi.com/code/authorize_device?user_code=4CQ4-0XIG',
      userCode: '4CQ4-0XIG',
      expiresInSeconds: 1800,
    });

    (login.instances[0] as any).resolveRef({ state: 'logged-in', account: 'managed:kimi-code' });
    await tick();
    expect(emitted('harness:login:succeeded')[0]).toEqual({
      requestId: 'req-1',
      account: 'managed:kimi-code',
    });
  });

  it('harness:logout 下行 → logout:result 回执', async () => {
    setup();
    fake.handlers.get('harness:logout')?.({ requestId: 'req-out', serverType: 'kimi_code' });
    await tick();
    expect(login.logout).toHaveBeenCalledTimes(1);
    expect(emitted('harness:logout:result')[0]).toEqual({ requestId: 'req-out', success: true });
  });

  it('harness:login:status 下行 → status:result 回执', async () => {
    setup();
    login.loggedIn.mockResolvedValueOnce(true);
    fake.handlers.get('harness:login:status')?.({ requestId: 'req-status', serverType: 'kimi_code' });
    await tick();
    expect(emitted('harness:login:status:result')[0]).toEqual({
      requestId: 'req-status',
      status: 'logged_in',
    });
  });

  it('harness:login:cancel 下行：requestId 匹配才 cancel', async () => {
    setup();
    fake.handlers.get('harness:login:start')?.({ requestId: 'req-cancel', serverType: 'kimi_code' });
    await tick();
    const flow = login.instances[0];

    fake.handlers.get('harness:login:cancel')?.({ requestId: 'req-other' });
    expect(flow.cancel).not.toHaveBeenCalled();
    fake.handlers.get('harness:login:cancel')?.({ requestId: 'req-cancel' });
    expect(flow.cancel).toHaveBeenCalledTimes(1);

    (flow as any).resolveRef({ state: 'failed', reason: 'cancelled' });
    await tick();
    expect(emitted('harness:login:failed')[0]).toMatchObject({
      requestId: 'req-cancel',
      reason: 'cancelled',
    });
  });
});
