import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/resource-scope-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  scopeId: string;
  acp: Record<string, Record<string, unknown>>;
};

vi.mock('../models/session.js', () => ({
  Session: {
    findByIdAndUpdate: vi.fn(),
    findOneAndUpdate: vi.fn(),
    findByIdAndDelete: vi.fn(),
    find: vi.fn(),
    findById: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    }),
  },
}));

vi.mock('../models/session-plan.js', () => ({
  SessionPlan: {
    findOneAndUpdate: vi.fn(),
    findOneAndDelete: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    create: vi.fn(),
    findOne: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    findOneAndUpdate: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../models/subagent-node.js', () => ({
  SubagentNode: {
    findOne: vi.fn(),
    countDocuments: vi.fn(),
    create: vi.fn(),
    updateOne: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { ACPSessionManager } from './acp-session-manager.js';
import { HarnessLoginRegistry } from './harness-login-registry.js';
import { Session } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionPlan } from '../models/session-plan.js';
import { getRedisClient } from '../middleware/redis.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';

const mockRedis = {
  publish: vi.fn(),
  set: vi.fn(),
  get: vi.fn(),
  lpush: vi.fn(),
  expire: vi.fn(),
  lrange: vi.fn(),
  del: vi.fn(),
};

function createMockSocket() {
  const handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
  return {
    id: 'socket-123',
    emit: vi.fn(),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      if (!handlers[event]) handlers[event] = [];
      handlers[event].push(handler);
    }),
    // 与真实 EventEmitter 一致：once 监听器首次触发后即移除
    once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      if (!handlers[event]) handlers[event] = [];
      const wrapped = (...args: unknown[]) => {
        handlers[event] = handlers[event].filter((h) => h !== wrapped);
        handler(...args);
      };
      handlers[event].push(wrapped);
    }),
    off: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      if (handlers[event]) {
        handlers[event] = handlers[event].filter((h) => h !== handler);
      }
    }),
    _handlers: handlers,
    _trigger(event: string, ...args: unknown[]) {
      for (const handler of handlers[event] ?? []) {
        handler(...args);
      }
    },
  };
}

function mockAcpMessageDoc() {
  return {
    _id: { toString: () => 'msg-1' },
    sessionId: { toString: () => 'sess-1' },
    direction: 'input',
    type: 'text',
    content: 'Hello',
    metadata: null,
    createdAt: new Date('2026-01-01'),
    toObject() { return { ...this }; },
  };
}

describe('ACPSessionManager', () => {
  let manager: ACPSessionManager;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue({
      select: () => ({ lean: async () => null }),
      lean: async () => null,
    } as never);
    testLog = createTestLogger();
    manager = new ACPSessionManager(undefined, testLog.logger);
  });

  describe('startSession', () => {
    it('should update status to connecting and emit acp:start', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({
          sessionId: 'sess-1',
          serverType: 'opencode',
          cwd: '/tmp',
        }));
      });

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { status: 'connecting' });
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"connecting"'));

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-123',
      });

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(result.externalSessionId).toBe('ext-123');
    });

    it('T-NTC1a: session:status 信封携带会话内单调 statusSeq（源头分配）', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ statusSeq: 7 } as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const connecting = mockRedis.publish.mock.calls.find(
        (call) => call[0] === 'session:status' && String(call[1]).includes('"status":"connecting"'),
      );
      expect(String(connecting?.[1])).toContain('"statusSeq":7');
      // statusSeq 必须由 Session.$inc 原子自增分配
      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1' },
        { $inc: { statusSeq: 1 } },
        { new: true, projection: { statusSeq: 1 } },
      );

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-123',
      });
      await resultPromise;
      // 避免 mockResolvedValue 泄漏到后续用例（clearAllMocks 不清实现）
      vi.mocked(Session.findOneAndUpdate).mockReset();
    });

    it('T-HOFC2: 交接链路透传 requestId/context 并写 acp:start:{requestId} 结果键（EX 60）', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never,
        'sess-1',
        'ctrl-1',
        'user-1',
        'claude_code',
        '/tmp',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { requestId: 'hof-1', context: { handoffPack: '## 包' } },
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({
          requestId: 'hof-1',
          sessionId: 'sess-1',
          context: { handoffPack: '## 包' },
        }));
      });

      socket._trigger('acp:start:result', {
        requestId: 'hof-1',
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-1',
        contextDelivery: 'first_message',
      });

      const result = await resultPromise;
      expect(result.success).toBe(true);
      expect(mockRedis.set).toHaveBeenCalledWith(
        'acp:start:hof-1',
        expect.stringContaining('"contextDelivery":"first_message"'),
        'EX',
        60,
      );
      expect(mockRedis.set).toHaveBeenCalledWith(
        'acp:start:hof-1',
        expect.stringContaining('"success":true'),
        'EX',
        60,
      );
    });

    it('T-HOFC2: success=false 时写失败结果键（contextDelivery=null）', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never,
        'sess-1',
        'ctrl-1',
        'user-1',
        'opencode',
        '/tmp',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { requestId: 'hof-2' },
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      socket._trigger('acp:start:result', {
        requestId: 'hof-2',
        sessionId: 'sess-1',
        success: false,
        error: 'boom',
      });

      const result = await resultPromise;
      expect(result.success).toBe(false);
      const written = mockRedis.set.mock.calls.find((call) => call[0] === 'acp:start:hof-2');
      expect(written).toBeDefined();
      const payload = JSON.parse(String(written?.[1]));
      expect(payload).toMatchObject({ success: false, contextDelivery: null, error: 'boom' });
      expect(written?.[2]).toBe('EX');
      expect(written?.[3]).toBe(60);
    });

    it('T-CAU2: start result 带 authMethods 时与上行同口径落库（authRequired=true + authMethods）', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      const authMethods = [{ id: 'env', kind: 'env_var', description: 'api key' }];

      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-1',
        authMethods,
      });
      await resultPromise;

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { authRequired: true, authMethods });
      // 能力缓存同源写入（供 auth:required 重发与 agent-api 读取）
      expect(mockRedis.set).toHaveBeenCalledWith('session:sess-1:authMethods', JSON.stringify(authMethods), 'EX', 86400);
      expect(mockRedis.set).toHaveBeenCalledWith('session:sess-1:authRequired', 'true', 'EX', 86400);
    });

    it('T-CAU2b: start result 无 authMethods 时 authRequired=false 且不覆盖历史 authMethods', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-1',
      });
      await resultPromise;

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { authRequired: false });
      const authMethodWrites = vi.mocked(Session.findByIdAndUpdate).mock.calls.filter(
        ([, update]) => update && Object.prototype.hasOwnProperty.call(update, 'authMethods'),
      );
      expect(authMethodWrites).toHaveLength(0);
    });

    it('should include mcpEndpoint in acp:start payload when provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const mcpEndpoint = { token: 'tok', serverNames: ['github-mcp'] };
      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp', mcpEndpoint,
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({
          sessionId: 'sess-1',
          mcpEndpoint,
        }));
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-123',
      });
      await resultPromise;
    });

    it('should include modeId/modelId in acp:start payload when provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp', undefined,
        { modeId: 'code', modelId: 'gpt-5' },
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({
          sessionId: 'sess-1',
          modeId: 'code',
          modelId: 'gpt-5',
        }));
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-123',
      });
      await resultPromise;
    });

    it('should omit modeId/modelId from acp:start payload when not provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({ sessionId: 'sess-1' }));
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const payload = emitArgs?.[1] as Record<string, unknown>;
      expect(payload.modeId).toBeUndefined();
      expect(payload.modelId).toBeUndefined();

      const requestId = payload?.requestId as string;
      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-123',
      });
      await resultPromise;
    });

    it('should omit mcpEndpoint from acp:start payload when not provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({ sessionId: 'sess-1' }));
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const payload = emitArgs?.[1] as Record<string, unknown>;
      expect(payload.mcpEndpoint).toBeUndefined();

      const requestId = payload?.requestId as string;
      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        externalSessionId: 'ext-123',
      });
      await resultPromise;
    });

    it('should delete session on controller start failure for creating session', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue({} as never);
      vi.mocked(Session.findByIdAndDelete).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: false,
        error: 'OpenCode not found',
      });

      const result = await resultPromise;
      expect(result.success).toBe(false);
      // Controller explicitly reported failure — session kept with 'ended' status
      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { status: 'ended', endedAt: expect.any(Date) });
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"ended"'));
    });

    it('should delete session on timeout for connecting session', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'connecting' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue({} as never);
      vi.mocked(Session.findByIdAndDelete).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      }, 1000);

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.error).toBe('ACP start timeout');
      expect(AcpMessage.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-1' });
      expect(Session.findByIdAndDelete).toHaveBeenCalledWith('sess-1');
    }, 35000);

    it('should mark as ended (not delete) when session was already running', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'running' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: false,
        error: 'error',
      });

      await resultPromise;
      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', expect.objectContaining({ status: 'ended' }));
      expect(Session.findByIdAndDelete).not.toHaveBeenCalled();
    });

    it('should return timeout error when controller does not respond', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue({} as never);
      vi.mocked(Session.findByIdAndDelete).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      }, 1000);

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.error).toBe('ACP start timeout');
    }, 35000);
  });

  describe('forwardToController 排队补发（start/resume 竞态）', () => {
    async function startAndGetRequestId(socket: ReturnType<typeof createMockSocket>, sessionId = 'sess-1') {
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      const resultPromise = manager.startSession(
        socket as never, sessionId, 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      return { resultPromise, requestId };
    }

    it('start 完成前到达的输入消息排队，start:result 后按序补发', async () => {
      const socket = createMockSocket();
      const { resultPromise, requestId } = await startAndGetRequestId(socket);

      // 会话尚未注册（acp:start:result 未回），消息到达 → 排队，不直接 emit
      expect(manager.forwardToController('sess-1', { type: 'text', content: '第一条 prompt' })).toBe(true);
      expect(manager.forwardToController('sess-1', { type: 'text', content: '第二条 prompt' })).toBe(true);
      expect(socket.emit).not.toHaveBeenCalledWith('acp:message', expect.anything());

      socket.emit.mockClear();
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await resultPromise;

      const messages = socket.emit.mock.calls
        .filter((c) => c[0] === 'acp:message')
        .map((c) => (c[1] as { message: { content: string } }).message.content);
      expect(messages).toEqual(['第一条 prompt', '第二条 prompt']);
    });

    it('start：补发排队输入必须发生在状态落库 idling 之后（否则 prompt:start 的 idling→running 更新未命中，状态停留「空闲」）', async () => {
      const socket = createMockSocket();
      const { resultPromise, requestId } = await startAndGetRequestId(socket);

      manager.forwardToController('sess-1', { type: 'text', content: '首条 prompt' });
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await resultPromise;

      // 状态落库 idling 必须先于 acp:message 补发：handlePromptStart 以 status='idling' 为条件转 running
      const updateCalls = vi.mocked(Session.findByIdAndUpdate).mock.calls;
      const idlingIdx = updateCalls.findIndex((c) => (c[1] as Record<string, unknown>).status === 'idling');
      expect(idlingIdx).toBeGreaterThanOrEqual(0);
      const idlingOrder = vi.mocked(Session.findByIdAndUpdate).mock.invocationCallOrder[idlingIdx];
      const msgIdx = socket.emit.mock.calls.findIndex((c) => c[0] === 'acp:message');
      expect(msgIdx).toBeGreaterThanOrEqual(0);
      const msgOrder = socket.emit.mock.invocationCallOrder[msgIdx];
      expect(idlingOrder).toBeLessThan(msgOrder);
    });

    it('resume：补发排队输入必须发生在状态落库 idling 之后', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'ended', acpServerType: 'opencode' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-2', 'ext-1', 'ctrl-1', 'user-1', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      manager.forwardToController('sess-2', { type: 'text', content: '返工提示词' });
      socket._trigger('acp:resume:result', { requestId, sessionId: 'sess-2', success: true });
      await resultPromise;

      const updateCalls = vi.mocked(Session.findByIdAndUpdate).mock.calls;
      const idlingIdx = updateCalls.findIndex((c) => (c[1] as Record<string, unknown>).status === 'idling');
      expect(idlingIdx).toBeGreaterThanOrEqual(0);
      const idlingOrder = vi.mocked(Session.findByIdAndUpdate).mock.invocationCallOrder[idlingIdx];
      const msgIdx = socket.emit.mock.calls.findIndex((c) => c[0] === 'acp:message');
      expect(msgIdx).toBeGreaterThanOrEqual(0);
      const msgOrder = socket.emit.mock.invocationCallOrder[msgIdx];
      expect(idlingOrder).toBeLessThan(msgOrder);
    });

    it('resume 完成前到达的输入消息排队，resume:result 后补发', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'ended', acpServerType: 'opencode' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-2', 'ext-1', 'ctrl-1', 'user-1', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      expect(manager.forwardToController('sess-2', { type: 'text', content: '返工提示词' })).toBe(true);
      expect(socket.emit).not.toHaveBeenCalledWith('acp:message', expect.anything());

      socket.emit.mockClear();
      socket._trigger('acp:resume:result', { requestId, sessionId: 'sess-2', success: true });
      await resultPromise;

      expect(socket.emit).toHaveBeenCalledWith('acp:message', expect.objectContaining({
        sessionId: 'sess-2',
        message: { type: 'text', content: '返工提示词' },
      }));
    });

    it('resumeSession 携带 initial mode/model 时随 acp:resume payload 下发', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'ended', acpServerType: 'opencode' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-2', 'ext-1', 'ctrl-1', 'user-1', '/tmp', undefined,
        { modeId: 'code', modelId: 'gpt-5' },
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const payload = emitArgs?.[1] as Record<string, unknown>;
      // 工作流节点 rework：初始 mode/model 随 acp:resume 带内下发，
      // bridge 在 acp:initialized（→ resume:result → prompt 补发）之前应用
      expect(payload.modeId).toBe('code');
      expect(payload.modelId).toBe('gpt-5');

      socket._trigger('acp:resume:result', { requestId: payload.requestId, sessionId: 'sess-2', success: true });
      await resultPromise;
    });

    it('start 失败后队列被清空，不再补发', async () => {
      const socket = createMockSocket();
      const { resultPromise, requestId } = await startAndGetRequestId(socket);

      manager.forwardToController('sess-1', { type: 'text', content: '第一条 prompt' });

      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: false, error: 'spawn failed' });
      const result = await resultPromise;
      expect(result.success).toBe(false);

      expect(socket.emit).not.toHaveBeenCalledWith('acp:message', expect.anything());
    });
  });

  describe('sendMessage', () => {
    it('should create message, publish, and forward to controller', async () => {
      const socket = createMockSocket();
      vi.mocked(AcpMessage.create).mockResolvedValue(mockAcpMessageDoc() as never);
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const startPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await startPromise;

      socket.emit.mockClear();
      mockRedis.publish.mockClear();

      const result = await manager.sendMessage('sess-1', { type: 'text', content: 'Hello' });

      expect(result).toBe(true);
      expect(AcpMessage.create).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'sess-1', direction: 'input', type: 'text',
        content: expect.objectContaining({ sessionUpdate: 'user_message_chunk' }),
      }));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:message', expect.stringContaining('"direction":"input"'));
      expect(socket.emit).toHaveBeenCalledWith('acp:message', expect.objectContaining({
        sessionId: 'sess-1',
        message: { type: 'text', content: 'Hello' },
      }));
    });

    it('should return false when session not found', async () => {
      const result = await manager.sendMessage('nonexistent', { type: 'text', content: 'Hi' });
      expect(result).toBe(false);
    });
  });

  describe('handleControllerMessage', () => {
    it('should save output message and publish to Redis', async () => {
      vi.mocked(AcpMessage.create).mockResolvedValue(mockAcpMessageDoc() as never);

      const rawUpdate = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Response' } };
      await manager.handleControllerMessage('sess-1', rawUpdate as never);

      expect(AcpMessage.create).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'sess-1', direction: 'output', type: 'text',
        content: expect.objectContaining({ sessionUpdate: 'agent_message_chunk' }),
      }));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:message', expect.stringContaining('"direction":"output"'));
    });

    it('should persist and publish messageId when present in update', async () => {
      vi.mocked(AcpMessage.create).mockResolvedValue(mockAcpMessageDoc() as never);

      const rawUpdate = {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Response' },
        messageId: 'msg-abc-123',
      };
      await manager.handleControllerMessage('sess-1', rawUpdate as never);

      expect(AcpMessage.create).toHaveBeenCalledWith(expect.objectContaining({
        sessionId: 'sess-1', direction: 'output', type: 'text',
        messageId: 'msg-abc-123',
      }));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:message', expect.stringContaining('"messageId":"msg-abc-123"'));
    });

    it('should omit messageId when not present in update', async () => {
      vi.mocked(AcpMessage.create).mockResolvedValue(mockAcpMessageDoc() as never);

      const rawUpdate = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Response' } };
      await manager.handleControllerMessage('sess-1', rawUpdate as never);

      const createCall = vi.mocked(AcpMessage.create).mock.calls[0]?.[0] as Record<string, unknown>;
      expect(createCall.messageId).toBeUndefined();
    });

    it('should publish messages in arrival order even when persistence completes out of order', async () => {
      const docWithId = (id: string) => ({ ...mockAcpMessageDoc(), _id: { toString: () => id } });
      vi.mocked(AcpMessage.create).mockImplementation((async (input: { content: { content: { text: string } } }) => {
        const text = input.content.content.text;
        // 模拟 MongoDB 写入完成乱序：先到达的消息落库更慢
        await new Promise((resolve) => setTimeout(resolve, text === 'one' ? 30 : 0));
        return docWithId(text === 'one' ? 'msg-1' : 'msg-2');
      }) as never);

      const chunk = (text: string) => ({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      });
      await Promise.all([
        manager.handleControllerMessage('sess-1', chunk('one') as never),
        manager.handleControllerMessage('sess-1', chunk('two') as never),
      ]);

      const published = mockRedis.publish.mock.calls
        .filter((call) => call[0] === 'session:message')
        .map((call) => JSON.parse(call[1] as string) as { message: { id: string } });
      expect(published.map((payload) => payload.message.id)).toEqual(['msg-1', 'msg-2']);
    });

    it('should not serialize messages across different sessions', async () => {
      const resolvers: Array<(doc: unknown) => void> = [];
      vi.mocked(AcpMessage.create).mockImplementation(
        (() => new Promise((resolve) => { resolvers.push(resolve); })) as never,
      );

      const chunk = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } };
      const p1 = manager.handleControllerMessage('sess-1', chunk as never);
      const p2 = manager.handleControllerMessage('sess-2', chunk as never);

      // 两个 session 的落库应并发开始，互不阻塞
      await vi.waitFor(() => expect(resolvers).toHaveLength(2));
      resolvers[0]!(mockAcpMessageDoc());
      resolvers[1]!(mockAcpMessageDoc());
      await Promise.all([p1, p2]);
    });

    it('should continue processing later messages when an earlier one fails', async () => {
      vi.mocked(AcpMessage.create)
        .mockRejectedValueOnce(new Error('db down'))
        .mockResolvedValueOnce(mockAcpMessageDoc() as never);

      const chunk = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } };
      const p1 = manager.handleControllerMessage('sess-1', chunk as never);
      const p2 = manager.handleControllerMessage('sess-1', chunk as never);

      await expect(p1).rejects.toThrow('db down');
      await p2;
      expect(mockRedis.publish).toHaveBeenCalledWith('session:message', expect.stringContaining('"direction":"output"'));
    });

    it('upserts non-chunk v2 snapshot messages (agent_message/agent_thought/user_message) by messageId without duplicating', async () => {
      vi.mocked(AcpMessage.findOneAndUpdate).mockResolvedValue(mockAcpMessageDoc() as never);

      for (const sessionUpdate of ['agent_message', 'agent_thought', 'user_message'] as const) {
        const snapshot = {
          sessionUpdate,
          messageId: 'msg-v2-1',
          content: { type: 'text', text: 'Full snapshot' },
        };
        await manager.handleControllerMessage('sess-1', snapshot as never);

        expect(AcpMessage.findOneAndUpdate).toHaveBeenCalledWith(
          {
            sessionId: 'sess-1',
            subagentId: null,
            messageId: 'msg-v2-1',
            direction: 'output',
            'content.sessionUpdate': sessionUpdate,
          },
          {
            $set: {
              type: 'text',
              content: snapshot,
              messageId: 'msg-v2-1',
              subagentId: null,
              subagentPath: [],
            },
          },
          { upsert: true, new: true },
        );
      }

      expect(AcpMessage.create).not.toHaveBeenCalled();
      expect(mockRedis.publish).toHaveBeenCalledWith('session:message', expect.stringContaining('"messageId":"msg-v2-1"'));
    });

    it('keeps v1 incremental chunks and tool_call_update append-only via AcpMessage.create', async () => {
      vi.mocked(AcpMessage.create).mockResolvedValue(mockAcpMessageDoc() as never);

      await manager.handleControllerMessage('sess-1', {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg-chunk-1',
        content: { type: 'text', text: 'part 1' },
      } as never);
      await manager.handleControllerMessage('sess-1', {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-1',
        status: 'completed',
      } as never);

      expect(AcpMessage.create).toHaveBeenCalledTimes(2);
      expect(AcpMessage.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('stopSession', () => {
    it('should send acp:stop with ackRequired, clean up mapping, and update status', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const startPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await startPromise;

      socket.emit.mockClear();
      mockRedis.publish.mockClear();

      // Simulate ack response to avoid timeout
      const stopPromise = manager.stopSession('sess-1', 'user_close');
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:stop', { sessionId: 'sess-1', ackRequired: true, _meta: {} });
      });
      // Trigger the ack
      socket._trigger('acp:stopped', { sessionId: 'sess-1', reason: 'user_close' });
      await stopPromise;

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', expect.objectContaining({ status: 'ended' }));
    }, 15000);

    it('同 socket 其他 session 的 acp:stopped 不应消耗本 session 的 ack 监听', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const startPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await startPromise;

      socket.emit.mockClear();

      const stopPromise = manager.stopSession('sess-1', 'user_close');
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:stop', { sessionId: 'sess-1', ackRequired: true, _meta: {} });
      });
      // 同 socket 上另一个 session 的 acp:stopped 先到 —— 不得结算/消耗 sess-1 的 ack 等待
      socket._trigger('acp:stopped', { sessionId: 'sess-other', reason: 'user_close' });
      // 本 session 的 ack 随后到达，应正常结算
      socket._trigger('acp:stopped', { sessionId: 'sess-1', reason: 'user_close' });
      await stopPromise;

      // ack 已收到，不应进入 pending 列表
      expect(mockRedis.lpush).not.toHaveBeenCalled();
    }, 15000);

    it('should handle stop for nonexistent session', async () => {
      await expect(manager.stopSession('nonexistent', 'user_close')).resolves.toBeUndefined();
    });

    it('start 在途时收到 stop：等待 start 结算后再停，不得走离线 pending', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating', controllerId: 'ctrl-1' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      // start 开始但不立即结算（模拟 harness 慢启动）
      const startPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      // start 在途期间收到 stop：此时 sessions Map 未命中
      const stopPromise = manager.stopSession('sess-1', 'user_delete');
      await new Promise((r) => setTimeout(r, 50));
      // 不得立即发 acp:stop（bridge 尚未就绪），也不得误入离线 pending
      expect(socket.emit).not.toHaveBeenCalledWith('acp:stop', expect.anything());
      expect(mockRedis.lpush).not.toHaveBeenCalled();

      // start 结算成功 → stop 应继续走正常流程
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await startPromise;
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:stop', { sessionId: 'sess-1', ackRequired: true, _meta: {} });
      });
      socket._trigger('acp:stopped', { sessionId: 'sess-1', reason: 'user_delete' });
      await stopPromise;

      expect(mockRedis.lpush).not.toHaveBeenCalled();
      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', expect.objectContaining({ status: 'ended' }));
    }, 15000);
  });

  describe('迟到的 start/resume result（unknown requestId）孤儿收割', () => {
    async function startAndSettle(socket: ReturnType<typeof createMockSocket>) {
      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await resultPromise;
    }

    it('超时后迟到的 success result 且会话无活跃映射/在途启动 → emit acp:stop 收割孤儿进程', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      // 先正常 start 一个会话以安装 socket dispatcher
      await startAndSettle(socket);
      socket.emit.mockClear();

      // 另一个会话的 start 超时后，controller 仍拉起成功，result 迟到（requestId 未知）
      socket._trigger('acp:start:result', { requestId: 'req-stale', sessionId: 'sess-ghost', success: true });

      // 孤儿收割：通知 controller 停掉该进程
      expect(socket.emit).toHaveBeenCalledWith('acp:stop', { sessionId: 'sess-ghost', _meta: {} });
    });

    it('迟到的 failure result → 不收割（进程未拉起）', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      await startAndSettle(socket);
      socket.emit.mockClear();

      socket._trigger('acp:start:result', { requestId: 'req-stale', sessionId: 'sess-ghost', success: false, error: 'spawn failed' });

      expect(socket.emit).not.toHaveBeenCalledWith('acp:stop', expect.anything());
    });

    it('迟到的 success result 但该会话已有新的在途 start/resume → 不收割（避免误停新 bridge）', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      await startAndSettle(socket);
      socket.emit.mockClear();

      // 同一 session 新的 start 在途（requestId2 未结算）
      const startPromise2 = manager.startSession(socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp');
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({ sessionId: 'sess-1' }));
      });
      const emitArgs2 = socket.emit.mock.calls.filter((c) => c[0] === 'acp:start');
      const requestId2 = (emitArgs2[0]?.[1] as Record<string, unknown>)?.requestId as string;
      socket.emit.mockClear();

      // 旧 start 的迟到 success result（requestId 未知）
      socket._trigger('acp:start:result', { requestId: 'req-stale', sessionId: 'sess-1', success: true });

      expect(socket.emit).not.toHaveBeenCalledWith('acp:stop', expect.anything());

      // 收尾：让第二个 start 结算，避免悬挂
      socket._trigger('acp:start:result', { requestId: requestId2, sessionId: 'sess-1', success: true });
      await startPromise2;
    });
  });

  describe('handleControllerStopped', () => {
    it('should clean up and update status', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handleControllerStopped('sess-1', 'agent_exit', 0);

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: { $ne: 'connecting' } },
        expect.objectContaining({ status: 'ended' }),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"ended"'));
    });

    it('受控关闭原因透传到 session:status ended 信封', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handleControllerStopped('sess-1', 'resource_scope_release', 0);

      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"reason":"resource_scope_release"'),
      );
    });

    it('会话处于 connecting（start/resume 进行中）时不落 ended，避免 stop 后立即 resume 的状态抖动', async () => {
      // 状态为 connecting 时条件更新不命中
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(null);

      await manager.handleControllerStopped('sess-1', 'user_close');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: { $ne: 'connecting' } },
        expect.objectContaining({ status: 'ended' }),
      );
      expect(mockRedis.publish).not.toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"ended"'));
      // ack 标记仍写入，agent-api 的 waitForStopAck 不受影响（TTL 60s）
      expect(mockRedis.set).toHaveBeenCalledWith(
        'acp:stop:ack:sess-1',
        expect.any(String),
        'EX',
        60,
      );
    });
  });

  describe('stopSessionWithAck 离线 pending', () => {
    it('session 不在活跃映射（controller 离线）时写入 pending 列表', async () => {
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ controllerId: 'ctrl-1' }) } as never);

      await manager.stopSession('sess-offline', 'user_close');

      expect(mockRedis.lpush).toHaveBeenCalledWith('acp:stop:pending:ctrl-1', 'sess-offline');
      expect(mockRedis.expire).toHaveBeenCalledWith('acp:stop:pending:ctrl-1', 86400);
    });

    it('DB 中也不存在会话记录时不写 pending', async () => {
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);

      await manager.stopSession('ghost', 'user_close');

      expect(mockRedis.lpush).not.toHaveBeenCalled();
    });
  });

  describe('reconcileOnRegister（acp:reconcile 下发）', () => {
    it('离线删除 → 重连 reconcile 补做：pending 写入后随 reconcile 下发并清除', async () => {
      // 离线期间删除：sessions Map 未命中，但 DB 会话记录尚在 → 写 pending
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ controllerId: 'ctrl-1' }) } as never);
      await manager.stopSession('sess-1', 'user_close');
      expect(mockRedis.lpush).toHaveBeenCalledWith('acp:stop:pending:ctrl-1', 'sess-1');

      // controller 重连注册：读取活跃会话 + pending 列表，emit acp:reconcile
      const socket = createMockSocket();
      vi.mocked(Session.find).mockReturnValue({ lean: vi.fn().mockResolvedValue([{ _id: 'sess-2' }]) } as never);
      mockRedis.lrange.mockResolvedValue(['sess-1']);

      await manager.reconcileOnRegister(socket as never, 'ctrl-1');

      expect(socket.emit).toHaveBeenCalledWith('acp:reconcile', {
        activeSessionIds: ['sess-2'],
        pendingKillSessionIds: ['sess-1'],
        _meta: {},
      });
      expect(mockRedis.del).toHaveBeenCalledWith('acp:stop:pending:ctrl-1');
    });

    it('活跃会话取内存映射与 DB 未 ended 会话的并集，pending 去重', async () => {
      const socket = createMockSocket();
      // 内存中一个活跃会话（属于 ctrl-1）
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      const startPromise = manager.startSession(
        socket as never, 'sess-mem', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-mem', success: true });
      await startPromise;

      vi.mocked(Session.find).mockReturnValue({ lean: vi.fn().mockResolvedValue([{ _id: 'sess-db' }]) } as never);
      mockRedis.lrange.mockResolvedValue(['sess-kill', 'sess-kill']);

      await manager.reconcileOnRegister(socket as never, 'ctrl-1');

      expect(socket.emit).toHaveBeenCalledWith('acp:reconcile', {
        activeSessionIds: expect.arrayContaining(['sess-mem', 'sess-db']),
        pendingKillSessionIds: ['sess-kill'],
        _meta: {},
      });
    });

    it('pending 为空时不删 key，仍下发空 pendingKillSessionIds', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.find).mockReturnValue({ lean: vi.fn().mockResolvedValue([]) } as never);
      mockRedis.lrange.mockResolvedValue([]);

      await manager.reconcileOnRegister(socket as never, 'ctrl-1');

      expect(socket.emit).toHaveBeenCalledWith('acp:reconcile', {
        activeSessionIds: [],
        pendingKillSessionIds: [],
        _meta: {},
      });
      expect(mockRedis.del).not.toHaveBeenCalled();
    });
  });

  describe('handlePromptStart', () => {
    it('should set status to running and publish when session is idling', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handlePromptStart('sess-1');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: 'idling' },
        { status: 'running' },
      );
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"running"'));
    });

    it('should not publish when session is not idling', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(null);

      await manager.handlePromptStart('sess-1');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: 'idling' },
        { status: 'running' },
      );
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });
  });

  describe('handlePromptComplete', () => {
    it('should set status to idling and publish when session is running', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handlePromptComplete('sess-1', 'end_turn');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: 'running' },
        { status: 'idling', requiresAction: false },
      );
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"idling"'));
    });

    it('published idling carries promptCompleted marker（区分 start 落 idling 与 turn 结束落 idling）', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handlePromptComplete('sess-1', 'cancelled');

      // 工作流节点会话停滞检测依赖该标记：turn 结束且节点未推进 = 停滞
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"promptCompleted":true'),
      );
    });

    it('should not publish when session is not running (crash race)', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(null);

      await manager.handlePromptComplete('sess-1', 'end_turn');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: 'running' },
        { status: 'idling', requiresAction: false },
      );
      expect(mockRedis.publish).not.toHaveBeenCalled();
    });
  });

  describe('handleSessionState', () => {
    it('transitions idling -> running with requiresAction: false on state=running', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handleSessionState('sess-1', {
        sessionId: 'sess-1',
        state: 'running',
        protocolVersion: 2,
      });

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: 'sess-1',
          $or: [
            { status: 'idling' },
            { status: 'running', requiresAction: true },
          ],
        },
        { status: 'running', requiresAction: false },
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"status":"running"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"requiresAction":false'),
      );
    });

    it('keeps SessionStatus backward-compatible (running) with requiresAction: true on state=requires_action', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handleSessionState('sess-1', {
        sessionId: 'sess-1',
        state: 'requires_action',
        protocolVersion: 2,
      });

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: 'sess-1',
          $or: [
            { status: 'idling' },
            { status: 'running', requiresAction: { $ne: true } },
          ],
        },
        { status: 'running', requiresAction: true },
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"status":"running"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"requiresAction":true'),
      );
    });

    it('transitions running -> idling with promptCompleted: true and requiresAction: false on state=idle', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      await manager.handleSessionState('sess-1', {
        sessionId: 'sess-1',
        state: 'idle',
        stopReason: 'end_turn',
        protocolVersion: 2,
      });

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: 'running' },
        { status: 'idling', requiresAction: false },
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"status":"idling"'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"promptCompleted":true'),
      );
      expect(mockRedis.publish).toHaveBeenCalledWith(
        'session:status',
        expect.stringContaining('"requiresAction":false'),
      );
    });

    it('is idempotent on repeated idle state without firing duplicate promptCompleted', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(null);

      await manager.handleSessionState('sess-1', {
        sessionId: 'sess-1',
        state: 'idle',
        protocolVersion: 2,
      });

      expect(mockRedis.publish).not.toHaveBeenCalled();
    });

    it('clears requiresAction: false when idle arrives after handlePromptComplete without duplicate promptCompleted', async () => {
      vi.mocked(Session.findOneAndUpdate)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ _id: 'sess-1' } as never);

      await manager.handleSessionState('sess-1', {
        sessionId: 'sess-1',
        state: 'idle',
        protocolVersion: 2,
      });

      expect(mockRedis.publish).toHaveBeenCalledTimes(1);
      const published = JSON.parse(mockRedis.publish.mock.calls[0]![1] as string) as Record<string, unknown>;
      expect(published.status).toBe('idling');
      expect(published.requiresAction).toBe(false);
      expect(published.promptCompleted).toBeUndefined();
    });

    it('is idempotent on repeated running state', async () => {
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue(null);

      await manager.handleSessionState('sess-1', {
        sessionId: 'sess-1',
        state: 'running',
        protocolVersion: 2,
      });

      expect(mockRedis.publish).not.toHaveBeenCalled();
    });
  });

  describe('resumeSession', () => {
    it('should update status to connecting and emit acp:resume', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-1', 'ext-123', 'ctrl-1', 'user-1', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.objectContaining({
          sessionId: 'sess-1',
          externalSessionId: 'ext-123',
          serverType: 'opencode',
          cwd: '/tmp',
        }));
      });

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { status: 'connecting' });
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"connecting"'));

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:resume:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
      });

      const result = await resultPromise;
      expect(result.success).toBe(true);
    });

    it('should include mcpEndpoint in acp:resume payload when provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const mcpEndpoint = { token: 'tok', serverNames: ['github-mcp'] };
      const resultPromise = manager.resumeSession(
        socket as never, 'sess-1', 'ext-123', 'ctrl-1', 'user-1', '/tmp', mcpEndpoint,
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.objectContaining({ mcpEndpoint }));
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:resume:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
      });
      await resultPromise;
    });

    it('should set status to idling on success', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-1', 'ext-123', 'ctrl-1', 'user-1', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:resume:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
      });

      await resultPromise;
      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { status: 'idling', modes: [], availableModels: [] });
      // 认证状态写口径同源（D4）：authRequired 由 applySessionAuthState 单独落库
      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { authRequired: false });
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"idling"'));
    });

    it('should set status to ended with error on failure', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-1', 'ext-123', 'ctrl-1', 'user-1', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:resume:result', {
        requestId,
        sessionId: 'sess-1',
        success: false,
        error: 'ACP_SESSION_EXPIRED',
      });

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.error).toBe('ACP_SESSION_EXPIRED');
      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', expect.objectContaining({ status: 'ended' }));
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"error":"ACP_SESSION_EXPIRED"'));
    });

    it('should return timeout error when controller does not respond', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-1', 'ext-123', 'ctrl-1', 'user-1', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
      }, 1000);

      const result = await resultPromise;
      expect(result.success).toBe(false);
      expect(result.error).toBe('ACP resume timeout');
    }, 35000);

    it('should set authRequired true when authMethods provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.resumeSession(
        socket as never, 'sess-1', 'ext-123', 'ctrl-1', 'user-1', '/tmp',
      );

      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
      });

      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

      socket._trigger('acp:resume:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        authMethods: [{ id: 'oauth', kind: 'agent' }],
      });

      await resultPromise;
      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', expect.objectContaining({ authRequired: true }));
    });
  });

  describe('handleSocketDisconnect', () => {
    it('should set active sessions to disconnected status', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(Session.findOneAndUpdate).mockResolvedValue({ _id: 'sess-1' } as never);

      const startPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await startPromise;

      mockRedis.publish.mockClear();

      await manager.handleSocketDisconnect('socket-123');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: { $in: ['idling', 'running'] } },
        { status: 'disconnected', disconnectedAt: expect.any(Date) },
      );
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"disconnected"'));
    });

    it('should set non-active sessions to ended status', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      // First call returns null (session not idling/running), second call succeeds
      vi.mocked(Session.findOneAndUpdate)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ _id: 'sess-1' } as never);

      const startPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', { requestId, sessionId: 'sess-1', success: true });
      await startPromise;

      mockRedis.publish.mockClear();
      // startSession 的 publishStatus 也会经 nextStatusSeq 调用 findOneAndUpdate，
      // 这里清掉 Once 队列后按「CAS 失败 → CAS 成功 → seq」顺序重新排布
      vi.mocked(Session.findOneAndUpdate).mockReset();
      vi.mocked(Session.findOneAndUpdate)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ _id: 'sess-1' } as never)
        .mockResolvedValue({ statusSeq: 3 } as never);

      await manager.handleSocketDisconnect('socket-123');

      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: { $in: ['idling', 'running'] } },
        { status: 'disconnected', disconnectedAt: expect.any(Date) },
      );
      expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'sess-1', status: { $nin: ['ended', 'disconnected'] } },
        { status: 'ended', endedAt: expect.any(Date) },
      );
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"ended"'));
    });

    it('should handle disconnect for unknown socket', async () => {
      await expect(manager.handleSocketDisconnect('unknown')).resolves.toBeUndefined();
    });
  });

  describe('startSession authRequired', () => {
    it('should set authRequired true when authMethods provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        authMethods: [{ id: 'oauth', kind: 'agent' }],
      });
      await resultPromise;

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', expect.objectContaining({ authRequired: true }));
    });

    it('should reset authRequired to false when no authMethods provided', async () => {
      const socket = createMockSocket();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      const resultPromise = manager.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      );
      await vi.waitFor(() => {
        expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
      });
      const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
      const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;
      socket._trigger('acp:start:result', {
        requestId,
        sessionId: 'sess-1',
        success: true,
        authMethods: [],
      });
      await resultPromise;

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', expect.objectContaining({ authRequired: false }));
    });
  });

  describe('config option status publishing', () => {
    it('should publish current session status for config_option_update (running)', async () => {
      vi.mocked(AcpMessage.create).mockResolvedValue(mockAcpMessageDoc() as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'running' }) } as never);

      const rawUpdate = {
        sessionUpdate: 'config_option_update',
        configOptions: [{ id: 'model', category: 'model', currentValue: 'model-2' }],
      };
      await manager.handleControllerMessage('sess-1', rawUpdate as never);

      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"running"'));
      expect(mockRedis.publish).not.toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"idling"'));
    });

    it('should fall back to idling for config_option_update when session not found', async () => {
      vi.mocked(AcpMessage.create).mockResolvedValue(mockAcpMessageDoc() as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);

      const rawUpdate = {
        sessionUpdate: 'config_option_update',
        configOptions: [{ id: 'mode', category: 'mode', currentValue: 'code' }],
      };
      await manager.handleControllerMessage('sess-1', rawUpdate as never);

      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"idling"'));
    });

    it('should publish current session status for publishConfigOptions (running)', async () => {
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'running' }) } as never);

      await manager.publishConfigOptions('sess-1', [{ id: 'model', category: 'model', currentValue: 'model-2' }]);

      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"running"'));
      expect(mockRedis.publish).not.toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"idling"'));
    });

    it('should fall back to idling for publishConfigOptions when session not found', async () => {
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);

      await manager.publishConfigOptions('sess-1', [{ id: 'model', category: 'model', currentValue: 'model-2' }]);

      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"idling"'));
    });
  });
});

describe('ACPSessionManager - capability snapshot 落库', () => {
  let manager: ACPSessionManager;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue({
      select: () => ({ lean: async () => null }),
      lean: async () => null,
    } as never);
    testLog = createTestLogger();
    manager = new ACPSessionManager(undefined, testLog.logger);
  });

  const capabilities = {
    protocolVersion: 1,
    agentInfo: { name: 'OpenCode', version: '2.0.31' },
    features: [{ id: 'session.load', status: 'supported', detail: null }],
    raw: { agentCapabilities: {}, authMethods: [], clientCapabilities: {} },
  };

  it('T-S1: acp:start:result 带 capabilities 时写入 Session.agentCapabilities', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const resultPromise = manager.startSession(
      socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
    });
    const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
    const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

    socket._trigger('acp:start:result', {
      requestId,
      sessionId: 'sess-1',
      success: true,
      externalSessionId: 'ext-1',
      capabilities,
    });
    await resultPromise;

    const updateData = vi.mocked(Session.findByIdAndUpdate).mock.calls
      .map((c) => c[1] as Record<string, unknown>)
      .find((data) => data.status === 'idling');
    expect(updateData?.agentCapabilities).toEqual(capabilities);
  });

  it('T-S1b: 超限快照落库前截断 raw，保留 features（体积防护）', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const resultPromise = manager.startSession(
      socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
    });
    const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
    const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

    socket._trigger('acp:start:result', {
      requestId,
      sessionId: 'sess-1',
      success: true,
      externalSessionId: 'ext-1',
      capabilities: {
        ...capabilities,
        raw: { huge: 'x'.repeat(200 * 1024) },
      },
    });
    await resultPromise;

    const updateData = vi.mocked(Session.findByIdAndUpdate).mock.calls
      .map((c) => c[1] as Record<string, unknown>)
      .find((data) => data.status === 'idling');
    const stored = updateData?.agentCapabilities as {
      features?: unknown[];
      raw?: { truncated?: boolean; originalBytes?: number };
    };
    expect(stored.features).toEqual(capabilities.features);
    expect(stored.raw).toMatchObject({ truncated: true });
    expect(stored.raw?.originalBytes).toBeGreaterThan(64 * 1024);
    expect(testLog.records).toContainEqual(expect.objectContaining({
      level: 'warn',
      msg: expect.stringContaining('agentCapabilities snapshot too large'),
      bytes: expect.any(Number),
      maxBytes: expect.any(Number),
    }));
  });

  it('T-S2: 旧 payload 不带 capabilities 时不写 agentCapabilities（零退化）', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const resultPromise = manager.startSession(
      socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
    });
    const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
    const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

    socket._trigger('acp:start:result', {
      requestId,
      sessionId: 'sess-1',
      success: true,
      externalSessionId: 'ext-1',
    });
    await resultPromise;

    const updateData = vi.mocked(Session.findByIdAndUpdate).mock.calls
      .map((c) => c[1] as Record<string, unknown>)
      .find((data) => data.status === 'idling');
    expect(updateData).not.toHaveProperty('agentCapabilities');
  });

  it('T-S3: acp:resume:result 带 capabilities 时写入 Session.agentCapabilities', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'ended', acpServerType: 'opencode' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const resultPromise = manager.resumeSession(
      socket as never, 'sess-2', 'ext-1', 'ctrl-1', 'user-1', '/tmp',
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.anything());
    });
    const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:resume');
    const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

    socket._trigger('acp:resume:result', { requestId, sessionId: 'sess-2', success: true, capabilities });
    await resultPromise;

    const updateData = vi.mocked(Session.findByIdAndUpdate).mock.calls
      .map((c) => c[1] as Record<string, unknown>)
      .find((data) => data.status === 'idling');
    expect(updateData?.agentCapabilities).toEqual(capabilities);
  });

  it('T-S4: success:false 时不写 agentCapabilities', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const resultPromise = manager.startSession(
      socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());
    });
    const emitArgs = socket.emit.mock.calls.find((c) => c[0] === 'acp:start');
    const requestId = (emitArgs?.[1] as Record<string, unknown>)?.requestId as string;

    socket._trigger('acp:start:result', {
      requestId,
      sessionId: 'sess-1',
      success: false,
      error: 'boom',
      capabilities,
    });
    const result = await resultPromise;
    expect(result.success).toBe(false);

    const wroteCapabilities = vi.mocked(Session.findByIdAndUpdate).mock.calls
      .some((c) => (c[1] as Record<string, unknown>).agentCapabilities !== undefined);
    expect(wroteCapabilities).toBe(false);
  });
});

describe('ACPSessionManager 登录超时守卫 (T-HLM8)', () => {
  it('登录进行中 30s 超时不结算，绝对上限后强制结算', async () => {
    vi.useFakeTimers();
    try {
      vi.clearAllMocks();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
      vi.mocked(AcpMessage.deleteMany).mockResolvedValue({} as never);
      vi.mocked(Session.findByIdAndDelete).mockResolvedValue({} as never);

      const registry = new HarnessLoginRegistry();
      registry.mark('ctrl-1', 'login-1', Date.now() + 65_000);
      const guarded = new ACPSessionManager(registry);
      const socket = createMockSocket();
      (socket as unknown as { data: Record<string, unknown> }).data = { controllerId: 'ctrl-1' };

      let settled = false;
      const promise = guarded.startSession(
        socket as never, 'sess-1', 'ctrl-1', 'user-1', 'kimi_code', '/tmp',
      );
      promise.then(() => { settled = true; });

      await vi.advanceTimersByTimeAsync(0);
      expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.anything());

      await vi.advanceTimersByTimeAsync(30_000);
      expect(settled).toBe(false);
      expect(Session.findByIdAndDelete).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(30_000);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(5_000);
      const result = await promise;
      expect(result.success).toBe(false);
      expect(result.error).toBe('ACP start timeout');
      expect(Session.findByIdAndDelete).toHaveBeenCalledWith('sess-1');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ACPSessionManager.handleInitialConfigResult (acp:initial-config:result)', () => {
  let manager: ACPSessionManager;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue({
      select: () => ({ lean: async () => null }),
      lean: async () => null,
    } as never);
    testLog = createTestLogger();
    manager = new ACPSessionManager(undefined, testLog.logger);
  });

  it('任一 status 为 failed：写 initialConfigError 并随 session:status extra 下发', async () => {
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);

    await manager.handleInitialConfigResult({
      sessionId: 'sess-1',
      modeId: 'plan',
      modelId: 'gpt-5',
      modeStatus: 'failed',
      modelStatus: 'applied',
      error: 'model not supported',
    });

    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', {
      initialConfigError: {
        modeId: 'plan',
        modelId: 'gpt-5',
        error: 'model not supported',
        at: expect.any(Date),
      },
    });
    const statusCall = mockRedis.publish.mock.calls.find((c) => c[0] === 'session:status');
    expect(statusCall).toBeDefined();
    const payload = JSON.parse(statusCall![1]);
    expect(payload.sessionId).toBe('sess-1');
    expect(payload.status).toBe('idling');
    expect(payload.initialConfigError.modeId).toBe('plan');
    expect(payload.initialConfigError.modelId).toBe('gpt-5');
    expect(payload.initialConfigError.error).toBe('model not supported');
    expect(payload.initialConfigError.at).toBeDefined();
  });

  it('仅 modelStatus failed 时也落库并下发（任一 failed 即生效）', async () => {
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'running' }) } as never);

    await manager.handleInitialConfigResult({
      sessionId: 'sess-1',
      modelId: 'gpt-5',
      modelStatus: 'failed',
      error: 'timeout',
    });

    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', {
      initialConfigError: {
        modelId: 'gpt-5',
        error: 'timeout',
        at: expect.any(Date),
      },
    });
    const payload = JSON.parse(
      mockRedis.publish.mock.calls.find((c) => c[0] === 'session:status')![1],
    );
    expect(payload.status).toBe('running');
    expect(payload.initialConfigError.error).toBe('timeout');
  });

  it('全部 applied：$unset initialConfigError，不发布 session:status', async () => {
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    await manager.handleInitialConfigResult({
      sessionId: 'sess-1',
      modeId: 'plan',
      modelId: 'gpt-5',
      modeStatus: 'applied',
      modelStatus: 'applied',
    });

    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', {
      $unset: { initialConfigError: '' },
    });
    expect(mockRedis.publish).not.toHaveBeenCalledWith('session:status', expect.anything());
  });

  it('缺失/空 sessionId：丢弃并 console.warn，不触库不发布', async () => {
    await manager.handleInitialConfigResult({ modeStatus: 'failed' } as never);
    await manager.handleInitialConfigResult({ sessionId: '', modeStatus: 'failed' });

    expect(testLog.records).toContainEqual(expect.objectContaining({
      level: 'warn',
      msg: expect.stringContaining('invalid sessionId'),
    }));
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('status 为契约外取值：丢弃并 console.warn，不触库不发布', async () => {
    await manager.handleInitialConfigResult({
      sessionId: 'sess-1',
      modeStatus: 'pending' as never,
    });
    await manager.handleInitialConfigResult({
      sessionId: 'sess-1',
      modelStatus: 'ok' as never,
    });

    const invalidStatusWarns = testLog.records.filter(
      (r) => r.level === 'warn' && String(r.msg).includes('invalid status'),
    );
    expect(invalidStatusWarns).toHaveLength(2);
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('error 超长时截断到 200 字符后落库', async () => {
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);

    await manager.handleInitialConfigResult({
      sessionId: 'sess-1',
      modeId: 'plan',
      modeStatus: 'failed',
      error: 'e'.repeat(500),
    });

    const updateData = vi.mocked(Session.findByIdAndUpdate).mock.calls[0][1] as {
      initialConfigError: { error: string };
    };
    expect(updateData.initialConfigError.error).toHaveLength(200);
  });

  it('非字符串 modeId/modelId/error 不进入落库字段（白名单重建）', async () => {
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);

    await manager.handleInitialConfigResult({
      sessionId: 'sess-1',
      modeId: { evil: 'x'.repeat(10_000) } as never,
      modeStatus: 'failed',
      error: 42 as never,
    });

    const updateData = vi.mocked(Session.findByIdAndUpdate).mock.calls[0][1] as {
      initialConfigError: Record<string, unknown>;
    };
    expect(Object.keys(updateData.initialConfigError).sort()).toEqual(['at']);
  });

  describe('acp:set-config-option:result 回执（T-CFG6~7）', () => {
    function seedSession(sessionId = 'sess-1') {
      const socket = createMockSocket();
      (manager as unknown as { sessions: Map<string, unknown> })
        .sessions.set(sessionId, { controllerSocket: socket, sessionId, controllerId: 'ctrl-1', userId: 'user-1' });
      return socket;
    }

    function configErrorPublishes() {
      return mockRedis.publish.mock.calls
        .filter((call) => call[0] === 'session:status')
        .map((call) => JSON.parse(call[1] as string) as Record<string, unknown>)
        .filter((payload) => payload.configOptionError);
    }

    it('T-CFG6 成功：清 pending，不推送失败', async () => {
      const socket = seedSession();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);

      await manager.setConfigOption('sess-1', 'flag', true);
      expect(socket.emit).toHaveBeenCalledWith('acp:set-config-option', expect.anything());
      mockRedis.publish.mockClear();

      await manager.handleSetConfigOptionResult({ sessionId: 'sess-1', configId: 'flag', success: true });

      expect(configErrorPublishes()).toHaveLength(0);
    });

    it('T-CFG6 失败：推送 configOptionError（含 configId 与文案，截断 200）', async () => {
      seedSession();
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);

      await manager.setConfigOption('sess-1', 'flag', false);
      mockRedis.publish.mockClear();

      await manager.handleSetConfigOptionResult({
        sessionId: 'sess-1',
        configId: 'flag',
        success: false,
        error: 'e'.repeat(500),
      });

      const publishes = configErrorPublishes();
      expect(publishes).toHaveLength(1);
      expect(publishes[0].configOptionError).toEqual({ configId: 'flag', error: 'e'.repeat(200) });
    });

    it('T-CFG6 非法回执：整包丢弃且不推送', async () => {
      seedSession();
      await manager.handleSetConfigOptionResult({ sessionId: '', configId: 'flag', success: false } as never);
      await manager.handleSetConfigOptionResult({ sessionId: 'sess-1', configId: 'flag', success: 'yes' } as never);
      await manager.handleSetConfigOptionResult({ sessionId: 's'.repeat(201), configId: 'flag', success: false } as never);
      await manager.handleSetConfigOptionResult({ sessionId: 'sess-1', configId: 'c'.repeat(201), success: false } as never);
      expect(configErrorPublishes()).toHaveLength(0);
    });

    it('T-CFG7 无回执超时：按失败推送（旧版 agent-gear 防悬挂）', async () => {
      const shortManager = new ACPSessionManager(undefined, testLog.logger, 5);
      const socket = createMockSocket();
      (shortManager as unknown as { sessions: Map<string, unknown> })
        .sessions.set('sess-1', { controllerSocket: socket, sessionId: 'sess-1', controllerId: 'ctrl-1', userId: 'user-1' });
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);

      await shortManager.setConfigOption('sess-1', 'flag', true);
      await new Promise((resolve) => setTimeout(resolve, 30));

      const publishes = mockRedis.publish.mock.calls
        .filter((call) => call[0] === 'session:status')
        .map((call) => JSON.parse(call[1] as string) as Record<string, unknown>)
        .filter((payload) => payload.configOptionError);
      expect(publishes).toHaveLength(1);
      expect(publishes[0].configOptionError).toEqual({
        configId: 'flag',
        error: 'ACP set-config-option timeout',
      });
    });
  });

  describe('session_info_update 元信息（T-TITLE1）', () => {
    it('更新 Session.title 并经 session:status 推送 title，且不落 AcpMessage', async () => {
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ title: 'old', status: 'idling' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      await manager.handleControllerMessage('sess-1', { sessionUpdate: 'session_info_update', title: '新标题' } as never);

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { title: '新标题' });
      expect(AcpMessage.create).not.toHaveBeenCalled();
      expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"title":"新标题"'));
    });

    it('无 title 不误改；同值幂等不重复写库/推送', async () => {
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ title: 'same', status: 'idling' }) } as never);

      await manager.handleControllerMessage('sess-1', { sessionUpdate: 'session_info_update' } as never);
      await manager.handleControllerMessage('sess-1', { sessionUpdate: 'session_info_update', title: 'same' } as never);

      expect(Session.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(AcpMessage.create).not.toHaveBeenCalled();
      expect(mockRedis.publish).not.toHaveBeenCalledWith('session:status', expect.stringContaining('"title"'));
    });

    it('超长 title 截断到 200 字符后落库/推送', async () => {
      vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ title: 'old', status: 'idling' }) } as never);
      vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

      await manager.handleControllerMessage('sess-1', {
        sessionUpdate: 'session_info_update',
        title: 't'.repeat(500),
      } as never);

      expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { title: 't'.repeat(200) });
    });
  });
});

describe('ACPSessionManager - 会话体验增强归一持久化（T-SXPSM1~9）', () => {
  let manager: ACPSessionManager;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    testLog = createTestLogger();
    manager = new ACPSessionManager(undefined, testLog.logger);
    vi.mocked(SessionPlan.findOneAndUpdate).mockImplementation((async (
      _filter: { sessionId: string; planId: string },
      update: { $set?: Record<string, unknown> },
    ) => {
      const set = update.$set ?? {};
      return {
        ...set,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-02'),
        toObject() { return { ...this }; },
      };
    }) as never);
  });

  const publishPlan = () =>
    mockRedis.publish.mock.calls.filter((call) => call[0] === 'session:plan').map((call) => JSON.parse(call[1] as string));

  it('T-SXPSM1: v1 plan → planId=default 全量 upsert，不入 AcpMessage，广播 plan:upsert', async () => {
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'plan',
      entries: [
        { content: 'A', priority: 'high', status: 'pending' },
        { content: 'B', status: 'completed' },
      ],
    } as never);

    expect(AcpMessage.create).not.toHaveBeenCalled();
    expect(SessionPlan.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, options] = vi.mocked(SessionPlan.findOneAndUpdate).mock.calls[0];
    expect(filter).toMatchObject({ sessionId: 'sess-1', planId: 'default' });
    expect(options).toMatchObject({ upsert: true, new: true });
    const set = (update as { $set: Record<string, unknown> }).$set;
    expect(set.planType).toBe('items');
    expect(set.entries).toEqual([
      { content: 'A', priority: 'high', status: 'pending' },
      { content: 'B', priority: undefined, status: 'completed' },
    ]);
    expect(publishPlan()).toEqual([
      expect.objectContaining({ type: 'plan:upsert', sessionId: 'sess-1', plan: expect.objectContaining({ planId: 'default', planType: 'ITEMS' }) }),
    ]);
  });

  it('T-SXPSM2: plan_update items/markdown/unknown 归一 + 截断防御', async () => {
    const longEntry = 'x'.repeat(600);
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'plan-a',
        entries: Array.from({ length: 120 }, (_, i) => ({ content: i === 0 ? longEntry : `item-${i}`, status: 'pending' })),
      },
    } as never);
    let set = (vi.mocked(SessionPlan.findOneAndUpdate).mock.calls[0][1] as { $set: Record<string, unknown> }).$set;
    expect((set.entries as unknown[]).length).toBe(100);
    expect((set.entries as Array<{ content: string }>)[0].content).toHaveLength(500);

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'plan-b', content: '# Plan', path: '/tmp/plan.md' },
    } as never);
    set = (vi.mocked(SessionPlan.findOneAndUpdate).mock.calls[1][1] as { $set: Record<string, unknown> }).$set;
    expect(set).toMatchObject({ planType: 'markdown', content: '# Plan', path: '/tmp/plan.md' });
    expect(set.entries).toEqual([]);

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'plan_update',
      plan: { type: 'future-type', planId: 'plan-c', payload: { x: 1 } },
    } as never);
    set = (vi.mocked(SessionPlan.findOneAndUpdate).mock.calls[2][1] as { $set: Record<string, unknown> }).$set;
    expect(set.planType).toBe('unknown');
    expect(set.content).toBeNull();
    expect(set.raw).toEqual({
      sessionUpdate: 'plan_update',
      plan: { type: 'future-type', planId: 'plan-c', payload: { x: 1 } },
    });

    // markdown 超长截断 64 KiB
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'plan-d', content: 'y'.repeat(70 * 1024) },
    } as never);
    set = (vi.mocked(SessionPlan.findOneAndUpdate).mock.calls[3][1] as { $set: Record<string, unknown> }).$set;
    expect((set.content as string).length).toBe(64 * 1024);
  });

  it('T-SXPSM3: plan_removed 删除并广播；未知 planId 静默忽略', async () => {
    vi.mocked(SessionPlan.findOneAndDelete).mockResolvedValueOnce({ planId: 'plan-a' } as never);
    await manager.handleControllerMessage('sess-1', { sessionUpdate: 'plan_removed', planId: 'plan-a' } as never);
    expect(publishPlan()).toEqual([expect.objectContaining({ type: 'plan:remove', sessionId: 'sess-1', planId: 'plan-a' })]);

    mockRedis.publish.mockClear();
    vi.mocked(SessionPlan.findOneAndDelete).mockResolvedValueOnce(null as never);
    await manager.handleControllerMessage('sess-1', { sessionUpdate: 'plan_removed', planId: 'ghost' } as never);
    expect(publishPlan()).toEqual([]);
  });

  it('T-SXPSM4: compaction 稳定键 upsert + patch 三态 + chunk 有序合并', async () => {
    const db: Record<string, Record<string, unknown>> = {};
    vi.mocked(AcpMessage.findOne).mockImplementation(((filter: { messageId: string }) => ({
      lean: async () => (db[filter.messageId] ? { content: db[filter.messageId].content } : null),
    })) as never);
    vi.mocked(AcpMessage.findOneAndUpdate).mockImplementation((async (filter: { messageId: string }, update: { $set?: Record<string, unknown> }, options: { setDefaultsOnInsert?: boolean }) => {
      const key = String((filter as { messageId: string }).messageId);
      const set = (update as { $set?: Record<string, unknown> }).$set;
      if (set) db[key] = { ...(db[key] ?? {}), ...set };
      else db[key] = (options as { setDefaultsOnInsert?: boolean }) ? {} : db[key];
      return { _id: { toString: () => `doc-${key}` }, ...db[key], createdAt: new Date(), toObject() { return this; } } as never;
    }) as never);

    // 首见（status 缺省）→ in_progress
    await manager.handleControllerMessage('sess-1', { sessionUpdate: 'compaction_update', compactionId: 'c1' } as never);
    expect(db['compaction:c1']).toMatchObject({ type: 'compaction', content: { status: 'in_progress', summary: [], error: null } });

    // chunk 追加
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'c1',
      content: { type: 'text', text: 'part-1' },
    } as never);
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'c1',
      content: { type: 'text', text: 'part-2' },
    } as never);
    expect((db['compaction:c1'].content as { summary: unknown[] }).summary).toEqual([
      { type: 'text', text: 'part-1' },
      { type: 'text', text: 'part-2' },
    ]);

    // patch：summary 值替换 / error null 清空 / status 替换
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'compaction_update',
      compactionId: 'c1',
      status: 'completed',
      summary: [{ type: 'text', text: 'final' }],
      error: null,
    } as never);
    expect(db['compaction:c1'].content).toMatchObject({
      status: 'completed',
      summary: [{ type: 'text', text: 'final' }],
      error: null,
    });

    // 缺省字段保留原值；终态后仍允许 upsert
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'compaction_update',
      compactionId: 'c1',
      error: 'boom',
    } as never);
    expect(db['compaction:c1'].content).toMatchObject({ status: 'completed', error: 'boom' });

    // 广播 type=compaction + metadata
    const published = mockRedis.publish.mock.calls
      .filter((call) => call[0] === 'session:message')
      .map((call) => JSON.parse(call[1] as string).message)
      .filter((message) => message.type === 'compaction');
    expect(published.length).toBeGreaterThanOrEqual(4);
    expect(published.at(-1)).toMatchObject({
      type: 'compaction',
      messageId: 'compaction:c1',
      metadata: { compactionId: 'c1', status: 'completed' },
    });
  });

  it('T-SXPSM4b: compaction summary 超限截断保尾部、error 截断 2000', async () => {
    const db: Record<string, Record<string, unknown>> = {};
    vi.mocked(AcpMessage.findOne).mockImplementation(((filter: { messageId: string }) => ({
      lean: async () => (db[filter.messageId] ? { content: db[filter.messageId].content } : null),
    })) as never);
    vi.mocked(AcpMessage.findOneAndUpdate).mockImplementation((async (filter: { messageId: string }, update: { $set?: Record<string, unknown> }) => {
      const key = String((filter as { messageId: string }).messageId);
      const set = (update as { $set?: Record<string, unknown> }).$set;
      if (set) db[key] = { ...(db[key] ?? {}), ...set };
      return { _id: { toString: () => key }, ...db[key], createdAt: new Date(), toObject() { return this; } } as never;
    }) as never);
    const blocks = Array.from({ length: 25 }, (_, i) => ({ type: 'text', text: `block-${i}` }));
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'compaction_update',
      compactionId: 'c2',
      summary: blocks,
      error: 'e'.repeat(2500),
    } as never);
    const content = db['compaction:c2'].content as { summary: Array<{ text: string }>; error: string };
    expect(content.summary.length).toBe(20);
    expect(content.summary.at(-1)?.text).toBe('block-24');
    expect(content.error).toHaveLength(2000);
  });

  it('T-SXPSM5: notice 追加式落库（未知 severity 原样）+ 标题/说明截断 200/2000', async () => {
    vi.mocked(AcpMessage.create).mockImplementation(async (doc: Record<string, unknown>) => ({
      _id: { toString: () => 'msg-notice' },
      ...doc,
      createdAt: new Date(),
      toObject() { return this; },
    }) as never);

    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'notice',
      severity: 'weird',
      title: 't'.repeat(300),
      description: 'd'.repeat(3000),
    } as never);
    await manager.handleControllerMessage('sess-1', {
      sessionUpdate: 'notice',
      severity: 'error',
      title: 'second',
    } as never);

    expect(AcpMessage.create).toHaveBeenCalledTimes(2);
    const first = vi.mocked(AcpMessage.create).mock.calls[0][0] as Record<string, unknown>;
    expect(first.type).toBe('notice');
    expect(first.metadata).toEqual({ severity: 'weird' });
    expect(first.content).toMatchObject({
      sessionUpdate: 'notice',
      severity: 'weird',
      title: 't'.repeat(200),
      description: 'd'.repeat(2000),
    });
    expect((first.content as Record<string, unknown>).raw).toMatchObject({ severity: 'weird' });
  });

  it('T-SXPSM6: fork 编排成功收敛（写库 + 缓存 + idling）', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    vi.mocked(mockRedis.get).mockResolvedValue('ext-source');

    const promise = manager.forkSession(
      socket as never,
      'sess-fork',
      'sess-source',
      'ctrl-1',
      'user-1',
      'opencode',
      '/tmp',
    );

    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:fork', expect.objectContaining({
        sessionId: 'sess-fork',
        sourceSessionId: 'sess-source',
        forkFromExternalSessionId: 'ext-source',
        cwd: '/tmp',
      }));
    });
    const emitted = socket.emit.mock.calls.find((call) => call[0] === 'acp:fork')![1] as { requestId: string };
    socket._trigger('acp:fork:result', {
      requestId: emitted.requestId,
      sessionId: 'sess-fork',
      success: true,
      externalSessionId: 'ext-forked',
      capabilities: { features: [] },
    });
    await expect(promise).resolves.toMatchObject({ success: true, externalSessionId: 'ext-forked' });
    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-fork', expect.objectContaining({ status: 'idling', externalSessionId: 'ext-forked' }));
    expect(mockRedis.set).toHaveBeenCalledWith('session:sess-fork:acpSessionId', 'ext-forked', 'EX', 86400);
    expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"idling"'));
  });

  it('T-SXPSM7: fork 失败零残留（删 Session/AcpMessage/SessionPlan + removed）', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    vi.mocked(Session.findByIdAndDelete).mockResolvedValue({} as never);
    vi.mocked(mockRedis.get).mockResolvedValue('ext-source');

    const promise = manager.forkSession(
      socket as never, 'sess-fork-fail', 'sess-source', 'ctrl-1', 'user-1', 'opencode', '/tmp',
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:fork', expect.anything());
    });
    const emitted = socket.emit.mock.calls.find((call) => call[0] === 'acp:fork')![1] as { requestId: string };
    socket._trigger('acp:fork:result', {
      requestId: emitted.requestId,
      sessionId: 'sess-fork-fail',
      success: false,
      error: 'session/fork rejected',
    });
    await expect(promise).resolves.toMatchObject({ success: false });
    expect(Session.findByIdAndDelete).toHaveBeenCalledWith('sess-fork-fail');
    expect(AcpMessage.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-fork-fail' });
    expect(SessionPlan.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-fork-fail' });
    expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"status":"removed"'));
  });

  it('T-SXPSM9: set-title 归一化值 ≠ 当前值才写库/推送（同值幂等防环）', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling', title: '旧标题' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    // 注册会话
    manager['sessions'].set('sess-title', { controllerSocket: socket as never, sessionId: 'sess-title', controllerId: 'ctrl-1', userId: 'user-1' });

    await manager.setSessionTitle('sess-title', '新标题');
    expect(socket.emit).toHaveBeenCalledWith('acp:set-title', expect.objectContaining({ sessionId: 'sess-title', title: '新标题' }));

    mockRedis.publish.mockClear();
    vi.mocked(Session.findByIdAndUpdate).mockClear();
    await manager.handleSetTitleResult({ sessionId: 'sess-title', success: true, title: '  Agent 归一  ' });
    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-title', { title: 'Agent 归一' });
    expect(mockRedis.publish).toHaveBeenCalledWith('session:status', expect.stringContaining('"title":"Agent 归一"'));

    // 同值回执：零二次写库/推送
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling', title: 'Agent 归一' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockClear();
    mockRedis.publish.mockClear();
    await manager.handleSetTitleResult({ sessionId: 'sess-title', success: true, title: 'Agent 归一' });
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();

    // 失败：仅告警，不写库
    vi.mocked(Session.findByIdAndUpdate).mockClear();
    await manager.handleSetTitleResult({ sessionId: 'sess-title', success: false, error: 'rejected' });
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});

describe('ACPSessionManager.rebuildSession（T-CKC1~2）', () => {
  let manager: ACPSessionManager;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    testLog = createTestLogger();
    manager = new ACPSessionManager(undefined, testLoggerLike(testLog));
  });

  function testLoggerLike(log: TestLogger) {
    return log.logger;
  }

  function seedActive(socket: ReturnType<typeof createMockSocket>) {
    (manager as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions.set('sess-1', {
      controllerSocket: socket,
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      userId: 'user-1',
      externalSessionId: 'ext_old',
    });
  }

  it('T-CKC1 成功：瞬态 running → idling，写回新 externalSessionId + Redis 缓存 + 结果键，不写 ended', async () => {
    const socket = createMockSocket();
    seedActive(socket);
    vi.mocked(Session.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ acpServerType: 'opencode', cwd: '/repo' }),
    } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const pending = manager.rebuildSession('sess-1', {
      serverType: 'opencode',
      cwd: '/repo',
      modeId: 'code',
      modelId: 'm1',
      providersSync: { enabled: false },
      systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'ORIGINAL' }] },
      context: {
        systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'ROLLBACK' }] },
        prependBlocks: [{ type: 'text', text: 'ROLLBACK' }],
      },
    }, 'ckrebuild_external');

    await vi.waitFor(() => {
      expect(socket.emit.mock.calls.some((call) => call[0] === 'acp:rebuild')).toBe(true);
    });
    const emitted = socket.emit.mock.calls.find((call) => call[0] === 'acp:rebuild');
    expect(emitted).toBeTruthy();
    const payload = emitted![1] as Record<string, unknown>;
    expect(payload).toMatchObject({
      requestId: 'ckrebuild_external',
      sessionId: 'sess-1',
      serverType: 'opencode',
      cwd: '/repo',
      modeId: 'code',
      modelId: 'm1',
      systemPrompt: { mode: 'append', content: [{ type: 'text', text: 'ORIGINAL' }] },
    });
    expect(payload.context).toMatchObject({
      prependBlocks: [{ type: 'text', text: 'ROLLBACK' }],
    });
    expect(Session.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'sess-1', status: 'idling' },
      { $set: { status: 'running' } },
      { new: true },
    );

    socket._trigger('acp:rebuild:result', {
      requestId: payload.requestId,
      sessionId: 'sess-1',
      success: true,
      acpSessionId: 'ext_new',
    });
    await expect(pending).resolves.toMatchObject({ success: true, acpSessionId: 'ext_new' });

    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', {
      status: 'idling',
      externalSessionId: 'ext_new',
    });
    expect(mockRedis.set).toHaveBeenCalledWith('session:sess-1:acpSessionId', 'ext_new', 'EX', expect.any(Number));
    expect(mockRedis.set).toHaveBeenCalledWith(
      'acp:rebuild:ckrebuild_external',
      expect.stringContaining('"success":true'),
      'EX',
      60,
    );
    // 全程不写 ended
    const statusCalls = (mockRedis.publish as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .filter((call) => call[0] === 'session:status')
      .map((call) => JSON.parse(call[1] as string) as { status?: string });
    expect(statusCalls.some((payload) => payload.status === 'ended')).toBe(false);
  });

  it('T-CKC2 失败：置 disconnected（不写 ended）、不覆盖旧 externalSessionId、结果键 success=false', async () => {
    const socket = createMockSocket();
    seedActive(socket);
    vi.mocked(Session.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ acpServerType: 'opencode', cwd: '/repo' }),
    } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const pending = manager.rebuildSession('sess-1', { serverType: 'opencode', cwd: '/repo' });
    await vi.waitFor(() => {
      expect(socket.emit.mock.calls.some((call) => call[0] === 'acp:rebuild')).toBe(true);
    });
    const emitted = socket.emit.mock.calls.find((call) => call[0] === 'acp:rebuild');
    const payload = emitted![1] as Record<string, unknown>;

    socket._trigger('acp:rebuild:result', {
      requestId: payload.requestId,
      sessionId: 'sess-1',
      success: false,
      error: 'spawn failed',
    });
    await expect(pending).resolves.toMatchObject({ success: false, error: 'spawn failed' });

    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('sess-1', { status: 'disconnected' });
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ status: 'ended' }),
    );
    expect(mockRedis.set).toHaveBeenCalledWith(
      expect.stringContaining('acp:rebuild:'),
      expect.stringContaining('"success":false'),
      'EX',
      60,
    );
    expect((manager as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions.get('sess-1')?.externalSessionId).toBe('ext_old');
  });

  it('T-CKC3 checkpointTurnId 全链路透传至 acp:message', () => {
    const socket = createMockSocket();
    (manager as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions.set('sess-1', {
      controllerSocket: socket,
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      userId: 'user-1',
    });
    manager.forwardToController('sess-1', {
      type: 'text',
      content: 'hello',
      checkpointTurnId: 'msg-1',
    });
    const emitted = socket.emit.mock.calls.find((call) => call[0] === 'acp:message');
    expect((emitted![1] as { message: Record<string, unknown> }).message.checkpointTurnId).toBe('msg-1');
  });

  it('T-CKC4 非活跃会话/非 idling 快速失败并写请求方 requestId 结果键', async () => {
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const inactive = await manager.rebuildSession('sess-missing', { serverType: 'opencode' }, 'ckrebuild_x1');
    expect(inactive.success).toBe(false);
    expect(mockRedis.set).toHaveBeenCalledWith(
      'acp:rebuild:ckrebuild_x1',
      expect.stringContaining('"success":false'),
      'EX',
      60,
    );

    const socket = createMockSocket();
    seedActive(socket);
    vi.mocked(Session.findOneAndUpdate).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
    const notIdle = await manager.rebuildSession('sess-1', { serverType: 'opencode' }, 'ckrebuild_x2');
    expect(notIdle.success).toBe(false);
    expect(mockRedis.set).toHaveBeenCalledWith(
      'acp:rebuild:ckrebuild_x2',
      expect.stringContaining('SESSION_NOT_IDLING'),
      'EX',
      60,
    );
  });
});

describe('ACPSessionManager resourceScopeId 透传（T-WFRS-CTL3）', () => {
  let manager: ACPSessionManager;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockRedis.set.mockResolvedValue('OK');
    mockRedis.get.mockResolvedValue(null);
    testLog = createTestLogger();
    manager = new ACPSessionManager(undefined, testLog.logger);
  });

  it('startSession 仅非空字符串 resourceScopeId 透传到 acp:start（与 fixture 同形）', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const start = fixture.acp.start;
    const resultPromise = manager.startSession(
      socket as never,
      'sess-1',
      'ctrl-1',
      'user-1',
      'opencode',
      '/home/worker/project',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { requestId: start.requestId as string, resourceScopeId: start.resourceScopeId as string },
    );

    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({
        requestId: start.requestId,
        sessionId: 'sess-1',
        serverType: 'opencode',
        cwd: '/home/worker/project',
        resourceScopeId: fixture.scopeId,
      }));
    });
    socket._trigger('acp:start:result', {
      requestId: start.requestId,
      sessionId: 'sess-1',
      success: true,
      externalSessionId: 'ext-1',
    });
    await expect(resultPromise).resolves.toMatchObject({ success: true });
  });

  it('startSession resourceScopeId 为空字符串时不进入 payload', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'creating' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const resultPromise = manager.startSession(
      socket as never, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/tmp',
      undefined, undefined, undefined, undefined, undefined,
      { requestId: 'req-no-scope', resourceScopeId: '' },
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:start', expect.objectContaining({ requestId: 'req-no-scope' }));
    });
    const [, emitted] = socket.emit.mock.calls.find((call) => call[0] === 'acp:start')! as [string, Record<string, unknown>];
    expect(emitted).not.toHaveProperty('resourceScopeId');
    socket._trigger('acp:start:result', {
      requestId: 'req-no-scope',
      sessionId: 'sess-1',
      success: true,
    });
    await resultPromise;
  });

  it('resumeSession 非空字符串 resourceScopeId 透传到 acp:resume，缺失时旧行为不变', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const resume = fixture.acp.resume;
    const resultPromise = manager.resumeSession(
      socket as never,
      'sess-1',
      resume.externalSessionId as string,
      'ctrl-1',
      'user-1',
      '/home/worker/project',
      undefined,
      undefined,
      undefined,
      undefined,
      resume.resourceScopeId as string,
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:resume', expect.objectContaining({
        sessionId: 'sess-1',
        externalSessionId: resume.externalSessionId,
        serverType: 'opencode',
        cwd: '/home/worker/project',
        resourceScopeId: fixture.scopeId,
      }));
    });
    const [, emitted] = socket.emit.mock.calls.find((call) => call[0] === 'acp:resume')! as [string, Record<string, unknown>];
    socket._trigger('acp:resume:result', {
      requestId: emitted.requestId as string,
      sessionId: 'sess-1',
      success: true,
    });
    await expect(resultPromise).resolves.toMatchObject({ success: true });

    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
    const secondPromise = manager.resumeSession(
      socket as never, 'sess-2', 'ext-2', 'ctrl-1', 'user-1', '/tmp',
      undefined, undefined, undefined, undefined, '',
    );
    await vi.waitFor(() => {
      expect(socket.emit.mock.calls.some((call) => call[0] === 'acp:resume' && (call[1] as Record<string, unknown>).sessionId === 'sess-2')).toBe(true);
    });
    const second = socket.emit.mock.calls.find((call) => call[0] === 'acp:resume' && (call[1] as Record<string, unknown>).sessionId === 'sess-2')![1] as Record<string, unknown>;
    expect(second).not.toHaveProperty('resourceScopeId');
    socket._trigger('acp:resume:result', {
      requestId: second.requestId as string,
      sessionId: 'sess-2',
      success: true,
    });
    await secondPromise;
  });

  it('forkSession 非空字符串 resourceScopeId 透传到 acp:fork（与 fixture 同形）', async () => {
    const socket = createMockSocket();
    vi.mocked(Session.findById).mockReturnValue({ lean: vi.fn().mockResolvedValue({ status: 'idling' }) } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    mockRedis.get.mockResolvedValue('ext-source');

    const fork = fixture.acp.fork;
    const resultPromise = manager.forkSession(
      socket as never,
      'sess-fork',
      fork.sourceSessionId as string,
      'ctrl-1',
      'user-1',
      'opencode',
      '/home/worker/project',
      undefined,
      undefined,
      undefined,
      undefined,
      fork.resourceScopeId as string,
    );
    await vi.waitFor(() => {
      expect(socket.emit).toHaveBeenCalledWith('acp:fork', expect.objectContaining({
        sessionId: 'sess-fork',
        sourceSessionId: fork.sourceSessionId,
        forkFromExternalSessionId: 'ext-source',
        serverType: 'opencode',
        cwd: '/home/worker/project',
        resourceScopeId: fixture.scopeId,
      }));
    });
    const [, emitted] = socket.emit.mock.calls.find((call) => call[0] === 'acp:fork')! as [string, Record<string, unknown>];
    socket._trigger('acp:fork:result', {
      requestId: emitted.requestId as string,
      sessionId: 'sess-fork',
      success: true,
      externalSessionId: 'ext-forked',
    });
    await expect(resultPromise).resolves.toMatchObject({ success: true });
  });

  it('rebuildSession payload.resourceScopeId 透传到 acp:rebuild，空字符串省略', async () => {
    const socket = createMockSocket();
    (manager as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions.set('sess-1', {
      controllerSocket: socket,
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      userId: 'user-1',
      externalSessionId: 'ext_old',
    });
    vi.mocked(Session.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ acpServerType: 'opencode', cwd: '/home/worker/project' }),
    } as never);
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);

    const pending = manager.rebuildSession('sess-1', {
      serverType: 'opencode',
      cwd: '/home/worker/project',
      resourceScopeId: fixture.scopeId,
    }, 'req-rebuild-scope');

    await vi.waitFor(() => {
      expect(socket.emit.mock.calls.some((call) => call[0] === 'acp:rebuild')).toBe(true);
    });
    const payload = (socket.emit.mock.calls.find((call) => call[0] === 'acp:rebuild')![1]) as Record<string, unknown>;
    expect(payload).toMatchObject({
      requestId: 'req-rebuild-scope',
      sessionId: 'sess-1',
      serverType: 'opencode',
      cwd: '/home/worker/project',
      resourceScopeId: fixture.scopeId,
    });
    socket._trigger('acp:rebuild:result', {
      requestId: 'req-rebuild-scope',
      sessionId: 'sess-1',
      success: true,
      acpSessionId: 'ext_new',
    });
    await expect(pending).resolves.toMatchObject({ success: true });

    vi.mocked(Session.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ acpServerType: 'opencode', cwd: '/repo' }),
    } as never);
    const pendingNoScope = manager.rebuildSession('sess-1', {
      serverType: 'opencode',
      cwd: '/repo',
      resourceScopeId: '',
    }, 'req-rebuild-no-scope');
    await vi.waitFor(() => {
      expect(socket.emit.mock.calls.some((call) => call[0] === 'acp:rebuild' && (call[1] as Record<string, unknown>).requestId === 'req-rebuild-no-scope')).toBe(true);
    });
    const payloadNoScope = socket.emit.mock.calls.find(
      (call) => call[0] === 'acp:rebuild' && (call[1] as Record<string, unknown>).requestId === 'req-rebuild-no-scope',
    )![1] as Record<string, unknown>;
    expect(payloadNoScope).not.toHaveProperty('resourceScopeId');
    socket._trigger('acp:rebuild:result', {
      requestId: 'req-rebuild-no-scope',
      sessionId: 'sess-1',
      success: true,
    });
    await pendingNoScope;
  });
});
