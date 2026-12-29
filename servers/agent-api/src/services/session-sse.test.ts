import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../services/session.js', () => ({
  sessionService: {
    findById: vi.fn(),
    getMessages: vi.fn(),
    getSubagents: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('./notification/presence-service.js', () => ({
  presenceService: {
    markSseActive: vi.fn(),
    renewSse: vi.fn(),
    clearSse: vi.fn(),
    touchActivity: vi.fn(),
    isWebActive: vi.fn(),
  },
}));

import { sessionSSEService } from './session-sse.js';
import { sessionService } from './session.js';
import { getRedisClient } from '../middleware/redis.js';
import { presenceService } from './notification/presence-service.js';

function createMockResponse() {
  const written: string[] = [];
  const closeHandlers: (() => void)[] = [];
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    writeHead: vi.fn(),
    write: vi.fn((data: string) => { written.push(data); }),
    end: vi.fn(),
    on: vi.fn((event: string, handler: () => void) => {
      if (event === 'close') closeHandlers.push(handler);
    }),
    _written: written,
    _closeHandlers: closeHandlers,
    _triggerClose() { closeHandlers.forEach((h) => { h(); }); },
  };
}

function createMockRedis() {
  const messageHandlers: ((channel: string, message: string) => void)[] = [];
  const subscriber = {
    subscribe: vi.fn(),
    on: vi.fn((event: string, handler: (channel: string, message: string) => void) => {
      if (event === 'message') messageHandlers.push(handler);
    }),
    unsubscribe: vi.fn(),
    quit: vi.fn(),
  };
  return {
    duplicate: vi.fn().mockReturnValue(subscriber),
    _emitMessage: (channel: string, message: string) => {
      messageHandlers.forEach((h) => { h(channel, message); });
    },
    _subscriber: subscriber,
  };
}

describe('SessionSSEService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.getSubagents).mockResolvedValue([]);
  });

  describe('addConnection', () => {
    it('should return 404 when session not found', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue(null);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: 'Session not found' });
    });

    it('should set SSE headers and send history', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([{ id: 'msg-1' }]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      }));
      expect(res.write).toHaveBeenCalledWith(expect.stringContaining('"type":"history"'));
      expect(mockRedis._subscriber.subscribe).toHaveBeenCalledWith('session:message', 'session:subagent');
    });

    it('T-SAGSSE1: 初态顺序 history → status → subagents（恒发，空数组语义）', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([{ id: 'msg-1' }]);
      vi.mocked(sessionService.getSubagents).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const types = res._written.map((line) => JSON.parse(line.slice('data: '.length)).type);
      expect(types.indexOf('history')).toBeLessThan(types.indexOf('status'));
      expect(types.indexOf('status')).toBeLessThan(types.indexOf('subagents'));
      const subagentsLine = res._written.find((line) => line.includes('"type":"subagents"'));
      expect(JSON.parse(subagentsLine!.slice('data: '.length)).data).toEqual([]);
    });

    it('T-SAGSSE2/3: subagent 增量转发按 sessionId 过滤；message 携带归属字段', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);
      mockRedis._emitMessage('session:subagent', JSON.stringify({
        sessionId: 'sess-1',
        subagent: { id: 'n1', subagentId: 'sub-1', state: 'running' },
      }));
      mockRedis._emitMessage('session:subagent', JSON.stringify({
        sessionId: 'other',
        subagent: { id: 'n2', subagentId: 'sub-x', state: 'running' },
      }));
      mockRedis._emitMessage('session:message', JSON.stringify({
        sessionId: 'sess-1',
        message: { id: 'm1', subagentId: 'sub-1', subagentPath: ['sub-1'] },
      }));

      const subagentLines = res._written.filter((line) => line.includes('"type":"subagent"'));
      expect(subagentLines).toHaveLength(1);
      expect(JSON.parse(subagentLines[0].slice('data: '.length)).data.subagentId).toBe('sub-1');
      const messageLine = res._written.find((line) => line.includes('"type":"message"'));
      expect(JSON.parse(messageLine!.slice('data: '.length)).data).toMatchObject({
        subagentId: 'sub-1',
        subagentPath: ['sub-1'],
      });
    });

    it('status 快照包含注册后重读的最新 title（覆盖信号早于订阅）', async () => {
      vi.mocked(sessionService.findById)
        .mockResolvedValueOnce({ id: 'sess-1', status: 'idling', title: 'New Session' })
        .mockResolvedValueOnce({ id: 'sess-1', status: 'idling', title: '实时标题-E2E' })
        .mockResolvedValueOnce({ id: 'sess-1', status: 'idling', title: '实时标题-E2E' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const statusLine = res._written.find((line) => line.includes('"type":"status"'));
      expect(statusLine).toBeTruthy();
      const payload = JSON.parse(statusLine!.slice('data: '.length));
      expect(payload.data.title).toBe('实时标题-E2E');
      // afterStatus 与快照一致：不重复补发
      expect(res._written.some((line) => line.includes('"type":"title:changed"'))).toBe(false);
    });

    it('注册窗口内（history 未返回）广播不丢', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
      let resolveHistory!: (value: unknown[]) => void;
      vi.mocked(sessionService.getMessages).mockReturnValue(
        new Promise((resolve) => { resolveHistory = resolve; }) as never,
      );
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      const pending = sessionSSEService.addConnection('sess-1', 'user-1', res as never);
      await vi.waitFor(() => expect(res.writeHead).toHaveBeenCalled());

      // getMessages 仍悬挂时，连接应已注册并可接收广播
      sessionSSEService.broadcastTitleChanged('sess-1', '注册窗口标题');
      expect(
        res._written.some((line) => line.includes('"type":"title:changed"') && line.includes('注册窗口标题')),
      ).toBe(true);

      resolveHistory([]);
      await pending;
    });

    it('afterStatus title 变化时补发一次 title:changed', async () => {
      vi.mocked(sessionService.findById)
        .mockResolvedValueOnce({ id: 'sess-1', status: 'idling', title: '旧标题' })
        .mockResolvedValueOnce({ id: 'sess-1', status: 'idling', title: '旧标题' })
        .mockResolvedValueOnce({ id: 'sess-1', status: 'idling', title: '新标题' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const titleLines = res._written.filter((line) => line.includes('"type":"title:changed"'));
      expect(titleLines).toHaveLength(1);
      expect(titleLines[0]).toContain('新标题');
    });

    it('快照阶段抛错时 cleanup：heartbeat 停止、连接移除、不再广播', async () => {
      vi.useFakeTimers();
      try {
        vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
        vi.mocked(sessionService.getMessages).mockRejectedValue(new Error('mongo down'));
        const mockRedis = createMockRedis();
        vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
        const res = createMockResponse();

        await expect(
          sessionSSEService.addConnection('sess-1', 'user-1', res as never),
        ).rejects.toThrow('mongo down');
        const writtenAfterFailure = res._written.length;

        vi.advanceTimersByTime(31_000);
        expect(res._written.length).toBe(writtenAfterFailure);

        sessionSSEService.broadcastTitleChanged('sess-1', '失败后广播');
        expect(res._written.some((line) => line.includes('失败后广播'))).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should forward Redis messages to response', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const msg = JSON.stringify({ sessionId: 'sess-1', message: { id: 'msg-1', direction: 'output', type: 'text', content: 'hello' } });
      mockRedis._emitMessage('session:message', msg);

      expect(res.write).toHaveBeenCalledWith(`data: ${JSON.stringify({ type: 'message', data: { id: 'msg-1', direction: 'output', type: 'text', content: 'hello' } })}\n\n`);
    });

    it('forwards terminal:update immediately and terminal:output after 100ms merge window', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);
      expect(mockRedis._subscriber.subscribe).toHaveBeenCalledWith('session:terminal');

      mockRedis._emitMessage('session:terminal', JSON.stringify({
        sessionId: 'sess-1',
        type: 'update',
        terminal: { id: 't1', terminalId: 'term-1', status: 'RUNNING' },
      }));
      expect(res._written.some((line) => line.includes('"type":"terminal:update"'))).toBe(true);

      mockRedis._emitMessage('session:terminal', JSON.stringify({
        sessionId: 'sess-1',
        type: 'output',
        terminalId: 'term-1',
        seq: 1,
        chunks: ['YQ=='],
      }));
      expect(res._written.some((line) => line.includes('"type":"terminal:output"'))).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const output = res._written.find((line) => line.includes('"type":"terminal:output"'));
      expect(output).toBeTruthy();
      expect(JSON.parse(output!.slice('data: '.length)).data).toMatchObject({
        sessionId: 'sess-1',
        terminalId: 'term-1',
        seq: 1,
        chunks: ['YQ=='],
      });
    });

    it('should ignore messages from other sessions', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      const msg = JSON.stringify({ sessionId: 'sess-other', message: { id: 'msg-1' } });
      mockRedis._emitMessage('session:message', msg);

      expect(res._written.length).toBe(before);
    });

    it('should clean up on connection close', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      res._triggerClose();

      expect(mockRedis._subscriber.unsubscribe).toHaveBeenCalled();
      expect(mockRedis._subscriber.quit).toHaveBeenCalled();
    });
  });

  describe('broadcastMessage', () => {
    it('should write message to matching connections', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastMessage('sess-1', { id: 'msg-2' });

      expect(res._written.length).toBe(before + 1);
      expect(res._written.at(-1)).toContain('"type":"message"');
    });

    it('should not write to connections for other sessions', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastMessage('sess-other', { id: 'msg-2' });

      expect(res._written.length).toBe(before);
    });
  });

  describe('broadcastStatus', () => {
    it('should write status to matching connections', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastStatus('sess-1', 'running');

      expect(res._written.length).toBe(before + 1);
      expect(res._written.at(-1)).toContain('"type":"status"');
      expect(res._written.at(-1)).toContain('"status":"running"');
    });

    it('should include error field when provided', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'ended', 'CONTROLLER_OFFLINE');

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"status":"ended"');
      expect(lastWrite).toContain('"error":"CONTROLLER_OFFLINE"');
    });

    it('should not include error field when absent', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'ended');

      const lastWrite = res._written.at(-1);
      expect(lastWrite).not.toContain('"error"');
    });
  });

  describe('broadcastStatus with extra fields', () => {
    it('should include modes when provided', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'idling', undefined, {
        modes: [{ id: 'mode-1', name: 'Code', description: 'Coding mode' }],
        currentModeId: 'mode-1',
      });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"modes"');
      expect(lastWrite).toContain('"currentModeId":"mode-1"');
    });

    it('should include currentModel when provided', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'running', undefined, {
        currentModel: { id: 'model-1', name: 'GPT-4' },
      });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"currentModel"');
      expect(lastWrite).toContain('"name":"GPT-4"');
    });
  });

  describe('broadcastProtocolVersionMismatch', () => {
    it('should write mismatch event to matching connections', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastProtocolVersionMismatch('sess-1', 1, 2);

      expect(res._written.length).toBe(before + 1);
      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"protocol-version-mismatch"');
      expect(lastWrite).toContain('"expectedVersion":1');
      expect(lastWrite).toContain('"agentVersion":2');
    });

    it('should not write to connections for other sessions', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastProtocolVersionMismatch('sess-other', 1, 2);

      expect(res._written.length).toBe(before);
    });
  });

  describe('broadcastStatus with model fields', () => {
    it('should include availableModels and currentModelId when provided', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'idling', undefined, {
        availableModels: [{ id: 'model-1', name: 'GPT-4' }],
        currentModelId: 'model-1',
      });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"availableModels"');
      expect(lastWrite).toContain('"currentModelId":"model-1"');
    });
  });

  describe('broadcastStatus with configOptions', () => {
    it('should include configOptions when provided', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'idling', undefined, {
        configOptions: [{ id: 'temperature', type: 'number', currentValue: '0.7' }],
      });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"configOptions"');
      expect(lastWrite).toContain('"currentValue":"0.7"');
    });

    it('should omit configOptions when empty array', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'idling', undefined, { configOptions: [] });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).not.toContain('"configOptions"');
    });
  });

  describe('global status subscriber forwards configOptions', () => {
    it('should forward configOptions from session:status Redis message to SSE', async () => {
      vi.resetModules();
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      const { sessionSSEService: freshService } = await import('./session-sse.js');
      await freshService.addConnection('sess-1', 'user-1', res as never);

      mockRedis._emitMessage('session:status', JSON.stringify({
        sessionId: 'sess-1',
        status: 'idling',
        configOptions: [{ id: 'autosave', type: 'boolean', currentValue: 'false' }],
      }));

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"configOptions"');
    });
  });

  describe('broadcastStatus with initialConfigError', () => {
    it('should include initialConfigError when provided', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'idling', undefined, {
        initialConfigError: { modeId: 'plan', modelId: 'gpt-5', error: 'set model failed', at: '2026-10-26T00:00:00Z' },
      });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"initialConfigError"');
      expect(lastWrite).toContain('"set model failed"');
    });

    it('should omit initialConfigError when absent', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastStatus('sess-1', 'idling', undefined, { currentModeId: 'code' });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).not.toContain('"initialConfigError"');
    });
  });

  describe('global status subscriber forwards initialConfigError', () => {
    it('should forward initialConfigError from session:status Redis message to SSE', async () => {
      vi.resetModules();
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      const { sessionSSEService: freshService } = await import('./session-sse.js');
      await freshService.addConnection('sess-1', 'user-1', res as never);

      mockRedis._emitMessage('session:status', JSON.stringify({
        sessionId: 'sess-1',
        status: 'idling',
        initialConfigError: { modeId: 'plan', error: 'mode not supported', at: '2026-10-26T00:00:00Z' },
      }));

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"initialConfigError"');
      expect(lastWrite).toContain('"mode not supported"');
    });

    it('should forward requiresAction boolean from session:status Redis message to SSE', async () => {
      vi.resetModules();
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      const { sessionSSEService: freshService } = await import('./session-sse.js');
      await freshService.addConnection('sess-1', 'user-1', res as never);

      mockRedis._emitMessage('session:status', JSON.stringify({
        sessionId: 'sess-1',
        status: 'running',
        requiresAction: true,
      }));

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"status":"running"');
      expect(lastWrite).toContain('"requiresAction":true');
    });

    it('should forward PTY_CLI protocolMode/cliAttention/cliAttentionEdge/prompt fields from session:status to SSE', async () => {
      vi.resetModules();
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      const { sessionSSEService: freshService } = await import('./session-sse.js');
      await freshService.addConnection('sess-1', 'user-1', res as never);

      mockRedis._emitMessage('session:status', JSON.stringify({
        sessionId: 'sess-1',
        status: 'running',
        requiresAction: true,
        protocolMode: 'PTY_CLI',
        cliAttention: { seq: 2, message: '请确认是否继续' },
        cliAttentionEdge: 'entered',
        promptStarted: true,
      }));

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"status"');
      expect(lastWrite).toContain('"protocolMode":"PTY_CLI"');
      expect(lastWrite).toContain('"cliAttention":{"seq":2,"message":"请确认是否继续"}');
      expect(lastWrite).toContain('"cliAttentionEdge":"entered"');
      expect(lastWrite).toContain('"promptStarted":true');

      mockRedis._emitMessage('session:status', JSON.stringify({
        sessionId: 'sess-1',
        status: 'idling',
        requiresAction: false,
        protocolMode: 'PTY_CLI',
        cliAttention: null,
        cliAttentionEdge: 'left',
        promptCompleted: true,
      }));

      const nextWrite = res._written.at(-1);
      expect(nextWrite).toContain('"cliAttention":null');
      expect(nextWrite).toContain('"cliAttentionEdge":"left"');
      expect(nextWrite).toContain('"promptCompleted":true');
    });
  });

  describe('broadcastModeChanged', () => {
    it('should write mode:changed event to matching connections', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastModeChanged('sess-1', { currentModeId: 'mode-2' });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"mode:changed"');
      expect(lastWrite).toContain('"modeId":"mode-2"');
    });

    it('should not write when payload has no currentModeId', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastModeChanged('sess-1', {});

      expect(res._written.length).toBe(before);
    });

    it('should not write to connections for other sessions', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastModeChanged('sess-other', { currentModeId: 'mode-3' });

      expect(res._written.length).toBe(before);
    });
  });

  describe('broadcastModelChanged', () => {
    it('should write model:changed event to matching connections', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.broadcastModelChanged('sess-1', { currentModelId: 'model-2' });

      const lastWrite = res._written.at(-1);
      expect(lastWrite).toContain('"type":"model:changed"');
      expect(lastWrite).toContain('"modelId":"model-2"');
    });

    it('should not write when payload has no currentModelId', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastModelChanged('sess-1', {});

      expect(res._written.length).toBe(before);
    });

    it('should not write to connections for other sessions', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      const before = res._written.length;
      sessionSSEService.broadcastModelChanged('sess-other', { currentModelId: 'model-3' });

      expect(res._written.length).toBe(before);
    });
  });

  describe('ACP 认证事件（T-SSE1 / T-SSE2）', () => {
    it('T-SSE1: broadcastAuthRequired 只推目标会话连接', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const resTarget = createMockResponse();
      const resOther = createMockResponse();

      await sessionSSEService.addConnection('sess-auth-1', 'user-1', resTarget as never);
      await sessionSSEService.addConnection('sess-auth-2', 'user-1', resOther as never);

      const targetBefore = resTarget._written.length;
      const otherBefore = resOther._written.length;
      sessionSSEService.broadcastAuthRequired('sess-auth-1', [{ id: 'env', kind: 'env_var' }]);

      expect(resTarget._written.length).toBe(targetBefore + 1);
      expect(resOther._written.length).toBe(otherBefore);
    });

    it('T-SSE2: auth:required 事件形态 {sessionId, authMethods}', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-auth-shape', 'user-1', res as never);
      sessionSSEService.broadcastAuthRequired('sess-auth-shape', [
        { id: 'env', kind: 'env_var', description: 'Sign in with GitHub' },
      ]);

      const event = JSON.parse(res._written.at(-1)!.replace(/^data: /, ''));
      expect(event).toEqual({
        type: 'auth:required',
        data: {
          sessionId: 'sess-auth-shape',
          authMethods: [{ id: 'env', kind: 'env_var', description: 'Sign in with GitHub' }],
        },
      });
    });

    it('T-SSE2: auth:changed 事件形态 {sessionId, authRequired, error?}', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-auth-changed', 'user-1', res as never);

      sessionSSEService.broadcastAuthChanged('sess-auth-changed', false);
      const success = JSON.parse(res._written.at(-1)!.replace(/^data: /, ''));
      expect(success).toEqual({
        type: 'auth:changed',
        data: { sessionId: 'sess-auth-changed', authRequired: false },
      });

      sessionSSEService.broadcastAuthChanged('sess-auth-changed', true, 'bad credentials');
      const failure = JSON.parse(res._written.at(-1)!.replace(/^data: /, ''));
      expect(failure).toEqual({
        type: 'auth:changed',
        data: { sessionId: 'sess-auth-changed', authRequired: true, error: 'bad credentials' },
      });
    });

    it('T-SSE3: 连接初态不推送认证事件（由 GraphQL Session.authRequired/authMethods 兜底）', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({
        id: 'sess-auth-initial',
        status: 'idling',
        authRequired: true,
        authMethods: [{ id: 'env', kind: 'env_var' }],
      });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-auth-initial', 'user-1', res as never);

      const authEvents = res._written.filter((line) => line.includes('auth:required') || line.includes('auth:changed'));
      expect(authEvents).toHaveLength(0);
    });
  });

  describe('removeConnections', () => {
    it('should end connections and clear heartbeat', async () => {
      vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1' });
      vi.mocked(sessionService.getMessages).mockResolvedValue([]);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const res = createMockResponse();

      await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

      sessionSSEService.removeConnections('sess-1');

      expect(res.end).toHaveBeenCalled();
    });
  });

  describe('user-level connections', () => {
    it('T-HS1: 建立连接立即推送 ready 与心跳', () => {
      vi.useFakeTimers();
      const res = createMockResponse();

      sessionSSEService.addUserConnection('user-u1', res as never);

      expect(res.writeHead).toHaveBeenCalledWith(200, expect.objectContaining({
        'Content-Type': 'text/event-stream',
      }));
      expect(res._written[0]).toBe(`data: ${JSON.stringify({ type: 'ready' })}\n\n`);

      vi.advanceTimersByTime(30_000);
      expect(res._written.at(-1)).toBe(`data: ${JSON.stringify({ type: 'heartbeat' })}\n\n`);

      res._triggerClose();
      vi.useRealTimers();
    });

    it('T-HS1b: pushToUser 同时写用户级连接，且仅同用户', () => {
      const resA = createMockResponse();
      const resB = createMockResponse();
      sessionSSEService.addUserConnection('user-a', resA as never);
      sessionSSEService.addUserConnection('user-b', resB as never);

      const beforeB = resB._written.length;
      sessionSSEService.pushToUser('user-a', { type: 'harness_login_required', data: { requestId: 'hl-1' } });

      expect(resA._written.at(-1)).toContain('harness_login_required');
      expect(resB._written.length).toBe(beforeB);

      resA._triggerClose();
      resB._triggerClose();
    });

    it('T-HS1c: 连接关闭后清理（不再推送）', () => {
      const res = createMockResponse();
      sessionSSEService.addUserConnection('user-c', res as never);

      res._triggerClose();
      const before = res._written.length;
      sessionSSEService.pushToUser('user-c', { type: 'harness_login_resolved', data: { requestId: 'hl-1' } });

      expect(res._written.length).toBe(before);
    });
  });
});

describe('SSE 待发队列事件（T-PQE1/T-PQE2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.getSubagents).mockResolvedValue([]);
    vi.mocked(sessionService.getMessages).mockResolvedValue([]);
    vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
  });

  it('T-PQE1: queue:changed 全量快照整体覆盖（摘要投影原样透传）', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const res = createMockResponse();

    await sessionSSEService.addConnection('sess-1', 'user-1', res as never);
    expect(mockRedis._subscriber.subscribe).toHaveBeenCalledWith('session:queue');

    const queuedPrompts = [
      {
        id: 'qp-1',
        sessionId: 'sess-1',
        content: 'hi',
        parts: [{ type: 'image', data: null, mimeType: 'image/png' }],
        mode: 'QUEUE',
        status: 'PENDING',
        error: null,
        createdAt: '2026-12-07T00:00:00.000Z',
        updatedAt: '2026-12-07T00:00:00.000Z',
      },
    ];
    mockRedis._emitMessage('session:queue', JSON.stringify({
      sessionId: 'sess-1',
      event: 'changed',
      queuedPrompts,
    }));

    const line = res._written.find((item) => item.includes('"type":"queue:changed"'));
    expect(line).toBeTruthy();
    expect(JSON.parse(line!.slice('data: '.length))).toEqual({
      type: 'queue:changed',
      data: { sessionId: 'sess-1', queuedPrompts },
    });
  });

  it('T-PQE2: queue:error 独立事件；不产生 session_error；其它会话不串线', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const res = createMockResponse();

    await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

    mockRedis._emitMessage('session:queue', JSON.stringify({
      sessionId: 'sess-1',
      event: 'error',
      error: { queuedPromptId: 'qp-1', kind: 'dispatch_failed', message: 'failed' },
    }));
    mockRedis._emitMessage('session:queue', JSON.stringify({
      sessionId: 'sess-other',
      event: 'error',
      error: { kind: 'steer_timeout', message: 'timeout' },
    }));

    const errorLines = res._written.filter((item) => item.includes('"type":"queue:error"'));
    expect(errorLines).toHaveLength(1);
    expect(JSON.parse(errorLines[0].slice('data: '.length))).toEqual({
      type: 'queue:error',
      data: { sessionId: 'sess-1', queuedPromptId: 'qp-1', kind: 'dispatch_failed', message: 'failed' },
    });
    expect(res._written.some((item) => item.includes('"type":"session_error"'))).toBe(false);

    // 连接初态序列不变（不推 queue:*）
    const initialTypes = res._written
      .slice(0, 3)
      .map((line) => JSON.parse(line.slice('data: '.length)).type);
    expect(initialTypes).toEqual(['history', 'status', 'subagents']);
  });
});

describe('SessionSSEService checkpoint:changed（T-CKE1~2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.getSubagents).mockResolvedValue([]);
    vi.mocked(sessionService.getMessages).mockResolvedValue([]);
  });

  it('T-CKE2 订阅 session:checkpoint；连接初态不推 checkpoint:changed', async () => {
    vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const res = createMockResponse();

    await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

    expect(mockRedis._subscriber.subscribe).toHaveBeenCalledWith('session:checkpoint');
    expect(res._written.join('')).not.toContain('checkpoint:changed');
  });

  it('T-CKE1 created 仅转发含 checkpoint.id 的已落库信封（原始 ingest 事件不透传）', async () => {
    vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const res = createMockResponse();
    await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

    mockRedis._emitMessage(
      'session:checkpoint',
      JSON.stringify({ sessionId: 'sess-1', event: 'created', checkpoint: { turnSeq: 1, commitSha: 'c' } }),
    );
    expect(res._written.join('')).not.toContain('checkpoint:changed');

    mockRedis._emitMessage(
      'session:checkpoint',
      JSON.stringify({ sessionId: 'sess-1', event: 'created', checkpoint: { id: 'cp-1', turnSeq: 1 } }),
    );
    expect(res._written.join('')).toContain('"type":"checkpoint:changed"');
    expect(res._written.join('')).toContain('"event":"created"');

    // 其他会话事件不透传
    mockRedis._emitMessage(
      'session:checkpoint',
      JSON.stringify({ sessionId: 'sess-2', event: 'created', checkpoint: { id: 'cp-2' } }),
    );
    expect(res._written.join('').match(/"type":"checkpoint:changed"/g)).toHaveLength(1);
  });

  it('T-CKE1b reverted / undone / rebuild-failed 四形态载荷', async () => {
    vi.mocked(sessionService.findById).mockResolvedValue({ id: 'sess-1', status: 'idling' });
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const res = createMockResponse();
    await sessionSSEService.addConnection('sess-1', 'user-1', res as never);

    mockRedis._emitMessage(
      'session:checkpoint',
      JSON.stringify({
        sessionId: 'sess-1',
        event: 'reverted',
        preRevertCheckpointId: 'pre-1',
        revertedMessageIds: ['m1', 'm2'],
      }),
    );
    mockRedis._emitMessage(
      'session:checkpoint',
      JSON.stringify({ sessionId: 'sess-1', event: 'undone', preRevertCheckpointId: 'pre-1' }),
    );
    mockRedis._emitMessage(
      'session:checkpoint',
      JSON.stringify({ sessionId: 'sess-1', event: 'rebuild-failed', error: 'boom' }),
    );

    const output = res._written.join('');
    expect(output).toContain('"event":"reverted"');
    expect(output).toContain('"revertedMessageIds":["m1","m2"]');
    expect(output).toContain('"event":"undone"');
    expect(output).toContain('"event":"rebuild-failed"');
    expect(output).toContain('"error":"boom"');
  });

  it('用户级 SSE 建连写 notification:sse 键，最后断开清理（T-NTE2）', () => {
    const res = createMockResponse() as never;
    sessionSSEService.addUserConnection('user-1', res);
    expect(presenceService.markSseActive).toHaveBeenCalledWith('user-1');

    (res as unknown as { _triggerClose: () => void })._triggerClose();
    expect(presenceService.clearSse).toHaveBeenCalledWith('user-1');
  });
});
