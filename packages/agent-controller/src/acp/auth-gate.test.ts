import { describe, it, expect, vi } from 'vitest';
import { AcpAuthGate } from './auth-gate.js';
import type { KimiLoginHandlers, KimiLoginTerminal } from '../harness/kimi-login.js';
import type { KimiLoginFlowLike } from './auth-gate.js';

interface FakeFlow {
  run: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  finish: (outcome: KimiLoginTerminal) => void;
  handlers: () => KimiLoginHandlers;
}

function createFakeFlow(): FakeFlow {
  let resolve!: (outcome: KimiLoginTerminal) => void;
  let handlers: KimiLoginHandlers = {};
  const run = vi.fn((value: KimiLoginHandlers = {}) => {
    handlers = value;
    return new Promise<KimiLoginTerminal>((done) => {
      resolve = done;
    });
  });
  return {
    run,
    cancel: vi.fn(),
    finish: (outcome) => resolve(outcome),
    handlers: () => handlers,
  };
}

function setup(options: { loggedIn?: () => Promise<boolean> } = {}) {
  const flows: FakeFlow[] = [];
  const emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const logoutRun = vi.fn(async () => ({ success: true, usedFallback: false }));
  const gate = new AcpAuthGate({
    emit: (event, payload) => emitted.push({ event, payload }),
    createFlow: () => {
      const flow = createFakeFlow();
      flows.push(flow);
      return flow as unknown as KimiLoginFlowLike;
    },
    createLogoutFlow: () => ({ run: logoutRun }),
    isLoggedIn: options.loggedIn ?? (async () => false),
  });
  return { gate, flows, emitted, logoutRun };
}

const DEVICE_FLOW = { url: 'https://kimi.test/login', userCode: 'CODE-1', expiresInSeconds: 1800 };

describe('AcpAuthGate（2.26.0 设置项主动发起）', () => {
  it('T-AG1: 非 kimi_code 视为已登录，不创建流程、不发事件', async () => {
    const { gate, flows, emitted } = setup();
    await expect(gate.isLoggedIn('opencode')).resolves.toBe(true);
    await expect(gate.ensure('opencode', 'acp:start')).resolves.toBeUndefined();
    await expect(gate.logout('opencode')).resolves.toEqual({ success: true, usedFallback: false });
    expect(flows).toHaveLength(0);
    expect(emitted).toHaveLength(0);
  });

  it('T-AG2: 使用动作前只探测（未登录也不发起登录、不抛错）', async () => {
    const probe = vi.fn(async () => false);
    const { gate, flows, emitted } = setup({ loggedIn: probe });
    await expect(gate.ensure('kimi_code', 'probe-options')).resolves.toBeUndefined();
    await expect(gate.ensure('kimi_code', 'acp:start')).resolves.toBeUndefined();
    await expect(gate.ensure('kimi_code', 'acp:resume')).resolves.toBeUndefined();
    expect(probe).toHaveBeenCalledTimes(3);
    expect(flows).toHaveLength(0);
    expect(emitted).toHaveLength(0);
  });

  it('T-AG3: 探测异常保守视为未登录，不抛错', async () => {
    const { gate } = setup({
      loggedIn: async () => {
        throw new Error('stat failed');
      },
    });
    await expect(gate.isLoggedIn('kimi_code')).resolves.toBe(false);
    await expect(gate.ensure('kimi_code', 'acp:start')).resolves.toBeUndefined();
  });

  it('T-AG4: startLogin 上行 required/succeeded，requestId 由服务端回带', async () => {
    const { gate, flows, emitted } = setup();
    const pending = gate.startLogin('kimi_code', 'req-settings-1');
    await Promise.resolve();
    expect(flows).toHaveLength(1);
    flows[0].handlers().onDeviceFlow?.(DEVICE_FLOW);
    flows[0].finish({ state: 'logged-in', account: 'managed:kimi-code' });
    await expect(pending).resolves.toEqual({ state: 'logged-in', account: 'managed:kimi-code' });

    expect(emitted.map((item) => item.event)).toEqual([
      'harness:login:required',
      'harness:login:succeeded',
    ]);
    expect(emitted[0].payload).toEqual({
      requestId: 'req-settings-1',
      serverType: 'kimi_code',
      trigger: 'settings',
      ...DEVICE_FLOW,
    });
    expect(emitted[1].payload).toEqual({
      requestId: 'req-settings-1',
      account: 'managed:kimi-code',
    });
    expect(gate.pendingRequestId).toBeNull();
  });

  it('T-AG5: startLogin 失败 → 上行 failed 并返回失败终态', async () => {
    const { gate, flows, emitted } = setup();
    const pending = gate.startLogin('kimi_code', 'req-2');
    await Promise.resolve();
    flows[0].finish({ state: 'failed', reason: 'cancelled' });
    await expect(pending).resolves.toEqual({ state: 'failed', reason: 'cancelled' });
    expect(emitted.at(-1)).toEqual({
      event: 'harness:login:failed',
      payload: { requestId: 'req-2', reason: 'cancelled' },
    });
  });

  it('T-AG6: cancel 定向（其他 requestId 无效，当前生效）', async () => {
    const { gate, flows } = setup();
    const pending = gate.startLogin('kimi_code', 'req-3');
    await Promise.resolve();
    gate.cancel('req-other');
    expect(flows[0].cancel).not.toHaveBeenCalled();
    gate.cancel('req-3');
    expect(flows[0].cancel).toHaveBeenCalledTimes(1);
    flows[0].finish({ state: 'failed', reason: 'cancelled' });
    await pending;
    expect(gate.pendingRequestId).toBeNull();
  });

  it('T-AG7: logout 成功后重置进程内状态', async () => {
    const { gate, logoutRun } = setup();
    const pending = gate.startLogin('kimi_code', 'req-4');
    await Promise.resolve();
    expect(gate.pendingRequestId).toBe('req-4');
    await expect(gate.logout('kimi_code')).resolves.toEqual({ success: true, usedFallback: false });
    expect(logoutRun).toHaveBeenCalledTimes(1);
    expect(gate.pendingRequestId).toBeNull();
    // 结束挂起的登录 Promise，避免测试悬挂
    void pending.catch(() => {});
  });
});
