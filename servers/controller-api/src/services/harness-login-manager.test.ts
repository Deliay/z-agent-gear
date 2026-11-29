import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

const controllerMock = vi.hoisted(() => ({ findById: vi.fn() }));
vi.mock('../models/controller.js', () => ({
  Controller: {
    findById: (...args: unknown[]) => controllerMock.findById(...args),
  },
}));

const sessionMock = vi.hoisted(() => ({ getSocketId: vi.fn() }));
vi.mock('./session.js', () => ({
  sessionService: {
    getSocketId: (...args: unknown[]) => sessionMock.getSocketId(...args),
  },
}));

import { HarnessLoginManager } from './harness-login-manager.js';
import { HarnessLoginRegistry } from './harness-login-registry.js';
import { getRedisClient } from '../middleware/redis.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';

const mockRedis = {
  publish: vi.fn(),
  subscribe: vi.fn(),
  on: vi.fn(),
  duplicate: vi.fn(),
  disconnect: vi.fn(),
  del: vi.fn(),
  set: vi.fn(),
};

function createMockSocket(id = 'socket-123') {
  return {
    id,
    data: { userId: 'user-1', controllerId: 'ctrl-1' },
    emit: vi.fn(),
  };
}

const VALID_REQUIRED = {
  requestId: 'req-1',
  serverType: 'kimi_code',
  trigger: 'probe-options',
  url: 'https://kimi.example.com/device?code=abc',
  userCode: 'ABCD-1234',
  expiresInSeconds: 1800,
};

describe('HarnessLoginManager', () => {
  let manager: HarnessLoginManager;
  let registry: HarnessLoginRegistry;
  let io: { sockets: { sockets: Map<string, unknown> } };
  let socket: ReturnType<typeof createMockSocket>;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockRedis.duplicate.mockReturnValue(mockRedis);
    mockRedis.publish.mockResolvedValue(1);
    mockRedis.del.mockResolvedValue(1);

    registry = new HarnessLoginRegistry();
    socket = createMockSocket();
    io = { sockets: { sockets: new Map<string, unknown>() } };
    io.sockets.sockets.set(socket.id, socket);

    testLog = createTestLogger();
    manager = new HarnessLoginManager({ registry, loginWaitMs: 1_800_000, logger: testLog.logger });
    manager.start(io as never);
  });

  afterEach(() => {
    manager.stop();
  });

  function published(channel: string): Array<Record<string, unknown>> {
    return mockRedis.publish.mock.calls
      .filter((call) => call[0] === channel)
      .map((call) => {
        // 剥离顶层 `_meta` 传输封套（publishJson 注入），断言只针对业务载荷。
        const { _meta: _envelope, ...payload } = JSON.parse(call[1] as string) as Record<string, unknown>;
        return payload;
      });
  }

  describe('T-HLM1 入站校验', () => {
    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['requestId 为空', { ...VALID_REQUIRED, requestId: '' }],
      ['requestId 超长', { ...VALID_REQUIRED, requestId: 'x'.repeat(201) }],
      ['serverType 非 kimi_code', { ...VALID_REQUIRED, serverType: 'opencode' }],
      ['trigger 非法', { ...VALID_REQUIRED, trigger: 'unknown' }],
      ['url 非 http(s)', { ...VALID_REQUIRED, url: 'ftp://kimi.example.com/device' }],
      ['url 超长', { ...VALID_REQUIRED, url: 'https://a.com/' + 'x'.repeat(2048) }],
      ['userCode 超长', { ...VALID_REQUIRED, userCode: 'x'.repeat(65) }],
      ['expiresInSeconds 过小', { ...VALID_REQUIRED, expiresInSeconds: 30 }],
      ['expiresInSeconds 非整数', { ...VALID_REQUIRED, expiresInSeconds: 1800.5 }],
      ['account 超长', { ...VALID_REQUIRED, account: 'x'.repeat(201) }],
    ];

    for (const [name, payload] of invalidCases) {
      it(`丢弃 ${name} 且不发布 Redis`, async () => {
        await manager.handleLoginRequired(socket as never, payload as never);
        expect(mockRedis.publish).not.toHaveBeenCalled();
        expect(manager.getPendingCount()).toBe(0);
        expect(registry.pendingFor('ctrl-1')).toBeUndefined();
        expect(testLog.records.some((r) => r.level === 'warn')).toBe(true);
      });
    }

    it('缺少 socket 归属时丢弃', async () => {
      const anonymous = { id: 's2', data: {}, emit: vi.fn() };
      await manager.handleLoginRequired(anonymous as never, VALID_REQUIRED as never);
      expect(mockRedis.publish).not.toHaveBeenCalled();
      expect(testLog.records.some((r) => r.level === 'warn')).toBe(true);
    });
  });

  describe('T-HLM2 发布形状', () => {
    it('required 用 socket 注入 controllerId/userId 并带全部字段', async () => {
      await manager.handleLoginRequired(socket as never, {
        ...VALID_REQUIRED,
        account: 'managed:kimi-code',
      });

      const [event] = published('harness:login:required');
      expect(event).toMatchObject({
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        userId: 'user-1',
        serverType: 'kimi_code',
        trigger: 'probe-options',
        url: VALID_REQUIRED.url,
        userCode: 'ABCD-1234',
        expiresInSeconds: 1800,
      });
      expect(typeof event.receivedAt).toBe('string');
      expect(Number.isNaN(Date.parse(event.receivedAt as string))).toBe(false);
      // account 仅日志口径，不进入 required 载荷
      expect(event.account).toBeUndefined();
    });

    it('expiresInSeconds 缺省为 1800', async () => {
      const { expiresInSeconds: _ignored, ...rest } = VALID_REQUIRED;
      await manager.handleLoginRequired(socket as never, rest as never);
      expect(published('harness:login:required')[0].expiresInSeconds).toBe(1800);
    });
  });

  describe('T-HLM3 required 幂等', () => {
    it('同 controller 不同 requestId 只发布一次并告警', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      await manager.handleLoginRequired(socket as never, { ...VALID_REQUIRED, requestId: 'req-2' });

      expect(published('harness:login:required')).toHaveLength(1);
      expect(registry.pendingFor('ctrl-1')?.requestId).toBe('req-1');
      expect(testLog.records.some((r) => r.level === 'warn')).toBe(true);
    });
  });

  describe('T-HLM4/T-HLM5 注册表与缓存失效', () => {
    it('required 后注册表命中，succeeded 后清除并删缓存', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      expect(registry.pendingFor('ctrl-1')?.requestId).toBe('req-1');
      expect(registry.pendingFor('ctrl-1')?.deadlineMs).toBeGreaterThan(Date.now());

      await manager.handleLoginSucceeded(socket as never, { requestId: 'req-1', account: 'managed:kimi-code' });

      expect(registry.pendingFor('ctrl-1')).toBeUndefined();
      expect(manager.getPendingCount()).toBe(0);
      expect(mockRedis.del).toHaveBeenCalledWith('acp:options:ctrl-1:kimi_code');
      expect(published('harness:login:resolved')).toEqual([
        {
          requestId: 'req-1',
          controllerId: 'ctrl-1',
          userId: 'user-1',
          result: 'succeeded',
          account: 'managed:kimi-code',
        },
      ]);
    });

    it('failed(timeout) 映射为 expired 且不删缓存', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      await manager.handleLoginFailed(socket as never, { requestId: 'req-1', reason: 'timeout' });

      expect(mockRedis.del).not.toHaveBeenCalled();
      expect(registry.pendingFor('ctrl-1')).toBeUndefined();
      expect(published('harness:login:resolved')[0]).toMatchObject({ result: 'expired' });
    });

    it('failed(cancelled/error) 映射为 cancelled/failed', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      await manager.handleLoginFailed(socket as never, { requestId: 'req-1', reason: 'cancelled' });
      expect(published('harness:login:resolved')[0]).toMatchObject({ result: 'cancelled' });

      await manager.handleLoginRequired(socket as never, { ...VALID_REQUIRED, requestId: 'req-3' });
      await manager.handleLoginFailed(socket as never, { requestId: 'req-3', reason: 'error', error: 'boom' });
      expect(published('harness:login:resolved')[1]).toMatchObject({ result: 'failed', error: 'boom' });
    });

    it('非属主 socket 上报 succeeded/failed 不清理、不发布（P2-4）', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      const intruder = createMockSocket('socket-other');

      await manager.handleLoginSucceeded(intruder as never, { requestId: 'req-1' });
      await manager.handleLoginFailed(intruder as never, { requestId: 'req-1', reason: 'cancelled' });

      expect(manager.getPendingCount()).toBe(1);
      expect(registry.pendingFor('ctrl-1')?.requestId).toBe('req-1');
      expect(published('harness:login:resolved')).toEqual([]);
      expect(testLog.records.some((r) => r.level === 'warn')).toBe(true);
    });

    it('未知 requestId / 未知 reason 丢弃且不发布', async () => {
      await manager.handleLoginSucceeded(socket as never, { requestId: 'nope' });
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      await manager.handleLoginFailed(socket as never, { requestId: 'req-1', reason: 'weird' as never });

      expect(published('harness:login:resolved')).toHaveLength(0);
      expect(registry.pendingFor('ctrl-1')?.requestId).toBe('req-1');
      expect(testLog.records.some((r) => r.level === 'warn')).toBe(true);
    });
  });

  describe('T-HLM6 取消下发', () => {
    it('cancel 定向 emit 到发起 socket', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      manager.handleCancel({ requestId: 'req-1' });

      expect(socket.emit).toHaveBeenCalledWith('harness:login:cancel', { requestId: 'req-1', _meta: {} });
      // 取消不自行清注册表：等 controller 上抛 failed(cancelled) 收敛
      expect(registry.pendingFor('ctrl-1')?.requestId).toBe('req-1');
    });

    it('socket 不在时丢弃并告警', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      io.sockets.sockets.delete(socket.id);

      manager.handleCancel({ requestId: 'req-1' });
      expect(socket.emit).not.toHaveBeenCalled();
      expect(testLog.records.some((r) => r.level === 'warn')).toBe(true);
    });

    it('未知 requestId 丢弃并告警', () => {
      manager.handleCancel({ requestId: 'nope' });
      expect(testLog.records.some((r) => r.level === 'warn')).toBe(true);
    });
  });

  describe('T-HLM7 断开收敛', () => {
    it('disconnect 发布 resolved failed 并清注册表', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      manager.clearForSocket(socket.id);

      expect(registry.pendingFor('ctrl-1')).toBeUndefined();
      expect(manager.getPendingCount()).toBe(0);

      await vi.waitFor(() => {
        expect(published('harness:login:resolved')).toEqual([
          {
            requestId: 'req-1',
            controllerId: 'ctrl-1',
            userId: 'user-1',
            result: 'failed',
            error: 'controller disconnected',
          },
        ]);
      });
    });

    it('其它 socket 的登录不受影响', async () => {
      await manager.handleLoginRequired(socket as never, VALID_REQUIRED as never);
      manager.clearForSocket('other-socket');
      expect(registry.pendingFor('ctrl-1')?.requestId).toBe('req-1');
    });
  });

  describe('T-HLM/T-HLS/T-HLST 设置项主动发起三命令', () => {
    /** 结果键断言（读 mockRedis.set 调用） */
    function resultKey(key: string): Record<string, unknown> | null {
      const call = [...mockRedis.set.mock.calls].reverse().find((item) => item[0] === key);
      if (!call) return null;
      return JSON.parse(call[1] as string) as Record<string, unknown>;
    }

    beforeEach(() => {
      mockRedis.set.mockResolvedValue('OK');
      controllerMock.findById.mockReturnValue({ lean: async () => ({ keyId: 'key-1' }) });
      sessionMock.getSocketId.mockResolvedValue('socket-123');
      io.sockets.sockets.set('socket-123', socket);
    });

    it('T-HLM: login:start 定向 emit 并写 ack 结果键', async () => {
      await manager.handleLoginStart({ requestId: 'req-start', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      expect(socket.emit).toHaveBeenCalledWith(
        'harness:login:start',
        expect.objectContaining({ requestId: 'req-start', serverType: 'kimi_code' }),
      );
      expect(resultKey('harness:login:req-start')).toEqual({ dispatched: true });
    });

    it('T-HLM: 控制器离线 → 不 emit，写失败结果键（不悬挂）', async () => {
      sessionMock.getSocketId.mockResolvedValue(null);
      await manager.handleLoginStart({ requestId: 'req-off', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      expect(socket.emit).not.toHaveBeenCalled();
      expect(resultKey('harness:login:req-off')).toEqual({ success: false, error: 'controller offline' });
    });

    it('T-HLM: 登录终态复写同键（succeeded/failed）', async () => {
      await manager.handleLoginStart({ requestId: 'req-term', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      await manager.handleLoginRequired(socket as never, { ...VALID_REQUIRED, requestId: 'req-term' } as never);
      await manager.handleLoginSucceeded(socket as never, { requestId: 'req-term', account: 'kimi' });
      expect(resultKey('harness:login:req-term')).toEqual({
        success: true,
        status: 'succeeded',
        account: 'kimi',
      });

      await manager.handleLoginStart({ requestId: 'req-term2', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      await manager.handleLoginFailed(socket as never, { requestId: 'req-term2', reason: 'timeout' });
      expect(resultKey('harness:login:req-term2')).toEqual({ success: false, status: 'expired' });
    });

    it('T-HLS: logout 定向 emit；上行结果写结果键', async () => {
      await manager.handleLogoutCommand({ requestId: 'req-out', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      expect(socket.emit).toHaveBeenCalledWith(
        'harness:logout',
        expect.objectContaining({ requestId: 'req-out', serverType: 'kimi_code' }),
      );
      await manager.handleLogoutResult({ requestId: 'req-out', success: false, error: 'boom' });
      expect(resultKey('harness:logout:req-out')).toEqual({ success: false, error: 'boom' });
    });

    it('T-HLS: 控制器离线时 logout 直接写失败结果键', async () => {
      sessionMock.getSocketId.mockResolvedValue(null);
      await manager.handleLogoutCommand({ requestId: 'req-out2', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      expect(resultKey('harness:logout:req-out2')).toEqual({ success: false, error: 'controller offline' });
    });

    it('T-HLST: login:status 定向 emit；上行结果写结果键（契约外取值按 unknown）', async () => {
      await manager.handleLoginStatus({ requestId: 'req-st', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      expect(socket.emit).toHaveBeenCalledWith(
        'harness:login:status',
        expect.objectContaining({ requestId: 'req-st', serverType: 'kimi_code' }),
      );
      await manager.handleLoginStatusResult({ requestId: 'req-st', status: 'logged_in' });
      expect(resultKey('harness:login:status:req-st')).toEqual({ success: true, status: 'logged_in' });

      await manager.handleLoginStatusResult({ requestId: 'req-st2', status: 'weird' });
      expect(resultKey('harness:login:status:req-st2')).toEqual({ success: true, status: 'unknown' });
    });

    it('trigger=settings 的 required 合法（不丢弃）', async () => {
      await manager.handleLoginRequired(socket as never, { ...VALID_REQUIRED, trigger: 'settings' } as never);
      expect(published('harness:login:required')[0]).toMatchObject({ trigger: 'settings' });
    });

    it('T-HLM: 设置源无 required 直接成功 → 仍 publish resolved（释放发起方单飞行）', async () => {
      await manager.handleLoginStart({ requestId: 'req-direct', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      // 未注入 required，pending 为空
      expect(manager.getPendingCount()).toBe(0);
      await manager.handleLoginSucceeded(socket as never, { requestId: 'req-direct', account: 'kimi' });
      expect(published('harness:login:resolved')).toEqual([
        { requestId: 'req-direct', controllerId: 'ctrl-1', userId: 'user-1', result: 'succeeded', account: 'kimi' },
      ]);
      // 请求表已清理：再次上报不重复 publish
      await manager.handleLoginSucceeded(socket as never, { requestId: 'req-direct' });
      expect(published('harness:login:resolved')).toHaveLength(1);
    });

    it('T-HLM: 设置源启动失败（无设备码）→ publish resolved failed', async () => {
      await manager.handleLoginStart({ requestId: 'req-fail', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      await manager.handleLoginFailed(socket as never, { requestId: 'req-fail', reason: 'error', error: 'spawn failed' });
      expect(published('harness:login:resolved')).toEqual([
        { requestId: 'req-fail', controllerId: 'ctrl-1', userId: 'user-1', result: 'failed', error: 'spawn failed' },
      ]);
    });

    it('T-HLM: 设置源取消（无 pending）→ 定向 emit cancel 到发起 socket', async () => {
      await manager.handleLoginStart({ requestId: 'req-cxl', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      manager.handleCancel({ requestId: 'req-cxl' });
      expect(socket.emit).toHaveBeenCalledWith(
        'harness:login:cancel',
        expect.objectContaining({ requestId: 'req-cxl' }),
      );
    });

    it('T-HLM: 设置源断线 → publish resolved failed 并清请求表', async () => {
      await manager.handleLoginStart({ requestId: 'req-disc', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      manager.clearForSocket(socket.id);
      await vi.waitFor(() => {
        expect(published('harness:login:resolved')).toEqual([
          {
            requestId: 'req-disc',
            controllerId: 'ctrl-1',
            userId: 'user-1',
            result: 'failed',
            error: 'controller disconnected',
          },
        ]);
      });
    });

    it('T-HLM: 设备码产生后断线不重复 publish resolved（双表去重）', async () => {
      await manager.handleLoginStart({ requestId: 'req-both', controllerId: 'ctrl-1', serverType: 'kimi_code' });
      // 设置源也经过 required 建 pending（同一 requestId 同时出现在两张表）
      await manager.handleLoginRequired(socket as never, { ...VALID_REQUIRED, requestId: 'req-both', trigger: 'settings' } as never);
      manager.clearForSocket(socket.id);
      await vi.waitFor(() => {
        const resolvedEvents = published('harness:login:resolved').filter(
          (item) => item.requestId === 'req-both',
        );
        expect(resolvedEvents).toHaveLength(1);
      });
    });
  });
});
