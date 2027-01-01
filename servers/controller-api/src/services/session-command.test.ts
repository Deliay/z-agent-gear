import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('./resource-scope-relay.js', () => ({
  resourceScopeRelayService: {
    handleCommand: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../models/controller.js', () => ({
  Controller: {
    findById: vi.fn(),
  },
}));

vi.mock('./session.js', () => ({
  sessionService: {
    getSocketId: vi.fn(),
  },
}));

vi.mock('./acp-session-manager.js', () => ({
  acpSessionManager: {
    setMode: vi.fn(),
    setModel: vi.fn(),
    startSession: vi.fn().mockResolvedValue({ success: true }),
    resumeSession: vi.fn().mockResolvedValue({ success: true }),
    forkSession: vi.fn().mockResolvedValue({ success: true }),
    rebuildSession: vi.fn().mockResolvedValue({ success: true }),
    setSessionTitle: vi.fn().mockResolvedValue(true),
    cancelGeneration: vi.fn(),
    stopSession: vi.fn(),
    setConfigOption: vi.fn(),
    forwardToController: vi.fn(),
    syncProviders: vi.fn().mockResolvedValue({ success: true, providerAccessMode: 'protocol' }),
    markProvidersFallback: vi.fn().mockResolvedValue(undefined),
    cancelSessionTerminal: vi.fn(),
  },
}));

vi.mock('./session-status-seq.js', () => ({
  nextStatusSeq: vi.fn().mockResolvedValue(1),
}));

vi.mock('./acp-capability-detector.js', () => ({
  acpCapabilityDetector: {
    detectCapabilities: vi.fn(),
    invalidateCache: vi.fn(),
  },
}));

vi.mock('./acp-session-sync.js', () => ({
  acpSessionSyncService: {
    listSessions: vi.fn(),
    cacheListResult: vi.fn(),
    loadSession: vi.fn(),
    cacheLoadResult: vi.fn(),
    deleteHistorySession: vi.fn(),
    cacheDeleteResult: vi.fn(),
  },
}));

vi.mock('./folder-browser.js', () => ({
  folderBrowserService: {
    browse: vi.fn(),
    getHomeDirectory: vi.fn(),
  },
}));

vi.mock('./worktree-service.js', () => ({
  worktreeService: {
    handleAdd: vi.fn(),
    handleCoAuthor: vi.fn(),
    handleRemove: vi.fn(),
    handleStatus: vi.fn(),
    handleCommit: vi.fn(),
    handleDiff: vi.fn(),
    handleStage: vi.fn(),
    handlePush: vi.fn(),
    handlePr: vi.fn(),
  },
}));

vi.mock('./github-tracker-service.js', () => ({
  githubTrackerRelayService: {
    handleTracker: vi.fn(),
  },
}));

vi.mock('./fs-mkdir-service.js', () => ({
  fsMkdirService: {
    handleMkdir: vi.fn(),
  },
}));

vi.mock('./fs-read-file-service.js', () => ({
  fsReadFileService: {
    handleReadFile: vi.fn(),
    handleReadFileResult: vi.fn(),
  },
}));

vi.mock('./workflow-templates-service.js', () => ({
  workflowTemplatesService: {
    handleScan: vi.fn(),
    handleScanResult: vi.fn(),
  },
}));

vi.mock('./acp-auth-service.js', () => ({
  acpAuthService: {
    handleAuthenticate: vi.fn(),
    handleLogout: vi.fn(),
  },
}));

vi.mock('./knowledge-bases-service.js', () => ({
  knowledgeBasesService: {
    handleScan: vi.fn(),
    handleScanResult: vi.fn(),
  },
}));

import { SessionCommandService } from './session-command.js';
import { getRedisClient } from '../middleware/redis.js';
import { acpSessionManager } from './acp-session-manager.js';
import { acpCapabilityDetector } from './acp-capability-detector.js';
import { acpSessionSyncService } from './acp-session-sync.js';
import { Controller } from '../models/controller.js';
import { worktreeService} from './worktree-service.js';
import { fsMkdirService } from './fs-mkdir-service.js';
import { fsReadFileService } from './fs-read-file-service.js';
import { workflowTemplatesService } from './workflow-templates-service.js';
import { knowledgeBasesService } from './knowledge-bases-service.js';
import { acpAuthService } from './acp-auth-service.js';
import { createTestLogger } from '../observability/testing.js';
import { resourceScopeRelayService } from './resource-scope-relay.js';
import { githubTrackerRelayService } from './github-tracker-service.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/resource-scope-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  scopeId: string;
  commands: Record<string, Record<string, unknown>>;
  acp: Record<string, Record<string, unknown>>;
};

function createMockRedis() {
  const messageHandlers: ((channel: string, message: string) => void)[] = [];
  return {
    duplicate: vi.fn().mockReturnThis(),
    subscribe: vi.fn(),
    publish: vi.fn(),
    on: vi.fn((event: string, handler: (channel: string, message: string) => void) => {
      if (event === 'message') {
        messageHandlers.push(handler);
      }
    }),
    _emitMessage: (channel: string, message: string) => {
      messageHandlers.forEach((h) => { h(channel, message); });
    },
  };
}

function createMockIO() {
  return {
    to: vi.fn().mockReturnThis(),
    emit: vi.fn(),
    sockets: {
      sockets: new Map(),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('SessionCommandService', () => {
  describe('acp:start command', () => {
    beforeEach(() => {
      const mockController = {
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
        userId: { toString: () => 'user-1' },
      };
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockController),
      } as never);
    });

    it('should pass mcpEndpoint through to acpSessionManager.startSession', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);

      const service = new SessionCommandService();
      service.start(io as never);

      const mcpEndpoint = { token: 'tok', serverNames: ['github-mcp'] };
      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:start',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        serverType: 'opencode',
        cwd: '/home/user',
        mcpEndpoint,
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.startSession).toHaveBeenCalledWith(
          socket,
          'sess-1',
          'ctrl-1',
          'user-1',
          'opencode',
          '/home/user',
          mcpEndpoint,
          undefined,
          undefined,
          undefined,
          undefined,
        );
      });
    });

    it('should pass modeId/modelId through to acpSessionManager.startSession', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:start',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        serverType: 'opencode',
        cwd: '/home/user',
        modeId: 'code',
        modelId: 'gpt-5',
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.startSession).toHaveBeenCalledWith(
          socket,
          'sess-1',
          'ctrl-1',
          'user-1',
          'opencode',
          '/home/user',
          undefined,
          { modeId: 'code', modelId: 'gpt-5' },
          undefined,
          undefined,
          undefined,
        );
      });
    });

    it('should call startSession without mcpEndpoint when absent', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:start',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        serverType: 'opencode',
        cwd: '/home/user',
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.startSession).toHaveBeenCalledWith(
          socket,
          'sess-1',
          'ctrl-1',
          'user-1',
          'opencode',
          '/home/user',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
        );
      });
    });

    it('T-HOFC2: acp:start 透传 requestId 与 context.handoffPack（交接链路第 11 参）', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:start',
        requestId: 'hof-1',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        serverType: 'claude_code',
        cwd: '/home/user',
        context: { handoffPack: '## 1. 交接说明与任务目标\n包' },
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.startSession).toHaveBeenCalledWith(
          socket,
          'sess-1',
          'ctrl-1',
          'user-1',
          'claude_code',
          '/home/user',
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          {
            requestId: 'hof-1',
            context: { handoffPack: '## 1. 交接说明与任务目标\n包' },
          },
        );
      });
    });
  });

  describe('acp:start / acp:stop 同会话串行化', () => {
    beforeEach(() => {
      const mockController = {
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
        userId: { toString: () => 'user-1' },
      };
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockController),
      } as never);
    });

    it('acp:stop 必须等待同会话在途的 acp:start 处理完成后才调用 stopSession', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);

      // start 挂起，模拟 harness 慢启动
      let resolveStart!: (value: { success: boolean }) => void;
      vi.mocked(acpSessionManager.startSession).mockReturnValue(
        new Promise((resolve) => { resolveStart = resolve; }),
      );

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:start',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        serverType: 'opencode',
        cwd: '/home/user',
      }));
      await vi.waitFor(() => {
        expect(acpSessionManager.startSession).toHaveBeenCalled();
      });

      // start 未结算时 stop 到达：不得立即调用 stopSession
      // （否则 manager 内 sessions Map 未命中，stop 被吞，进程泄漏）
      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:stop',
        sessionId: 'sess-1',
        reason: 'user_delete',
      }));
      await new Promise((r) => setTimeout(r, 50));
      expect(acpSessionManager.stopSession).not.toHaveBeenCalled();

      // start 结算后，stop 按序执行
      resolveStart({ success: true });
      await vi.waitFor(() => {
        expect(acpSessionManager.stopSession).toHaveBeenCalledWith('sess-1', 'user_delete');
      });
    });
  });

  describe('acp:resume command', () => {
    beforeEach(() => {
      const mockController = {
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
        userId: { toString: () => 'user-1' },
      };
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockController),
      } as never);
    });

    it('should pass modeId/modelId through to acpSessionManager.resumeSession', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:resume',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        externalSessionId: 'ext-1',
        cwd: '/home/user',
        modeId: 'code',
        modelId: 'gpt-5',
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.resumeSession).toHaveBeenCalledWith(
          socket,
          'sess-1',
          'ext-1',
          'ctrl-1',
          'user-1',
          '/home/user',
          undefined,
          { modeId: 'code', modelId: 'gpt-5' },
          undefined,
          undefined,
        );
      });
    });

    it('T-NTC1b: CONTROLLER_OFFLINE ended 载荷携带 statusSeq', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:resume',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        externalSessionId: 'ext-1',
      }));

      await vi.waitFor(() => {
        expect(mockRedis.publish).toHaveBeenCalledWith(
          'session:status',
          expect.stringContaining('"status":"ended"'),
        );
      });
      const payload = mockRedis.publish.mock.calls.find(
        (call) => call[0] === 'session:status' && String(call[1]).includes('"status":"ended"'),
      );
      expect(String(payload?.[1])).toContain('"statusSeq":1');
      expect(String(payload?.[1])).toContain('"error":"CONTROLLER_OFFLINE"');
    });
  });

  describe('acp:list-sessions command', () => {
    beforeEach(() => {
      const mockController = {
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
        userId: { toString: () => 'user-1' },
      };
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockController),
      } as never);
    });

    it('should pass serverType from Redis command to acpSessionSyncService', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(acpSessionSyncService.listSessions).mockResolvedValue({ success: true, sessions: [] });
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      io.sockets.sockets.set('socket-1', { id: 'socket-1', emit: vi.fn() } as never);

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:list-sessions',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        serverType: 'claude_code',
        cwd: '/home/user',
      }));

      await vi.waitFor(() => {
        expect(acpSessionSyncService.listSessions).toHaveBeenCalledWith(
          expect.anything(),
          'claude_code',
          '/home/user',
          undefined,
        );
      });
    });

    it('should default to opencode when serverType not provided', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(acpSessionSyncService.listSessions).mockResolvedValue({ success: true, sessions: [] });
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      io.sockets.sockets.set('socket-1', { id: 'socket-1', emit: vi.fn() } as never);

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:list-sessions',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        cwd: '/home/user',
      }));

      await vi.waitFor(() => {
        expect(acpSessionSyncService.listSessions).toHaveBeenCalledWith(
          expect.anything(),
          'opencode',
          '/home/user',
          undefined,
        );
      });
    });
  });

  describe('acp:delete-history-session command', () => {
    beforeEach(() => {
      const mockController = {
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
        userId: { toString: () => 'user-1' },
      };
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue(mockController),
      } as never);
    });

    it('should forward delete-history-session command to acpSessionSyncService', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(acpSessionSyncService.deleteHistorySession).mockResolvedValue({ success: true, supported: true });
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const io = createMockIO();
      io.sockets.sockets.set('socket-1', { id: 'socket-1', emit: vi.fn() } as never);

      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:delete-history-session',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        sessionId: 'db-id-1',
        externalSessionId: 'ext-1',
        serverType: 'claude_code',
        cwd: '/home/user',
      }));

      await vi.waitFor(() => {
        expect(acpSessionSyncService.deleteHistorySession).toHaveBeenCalledWith(
          expect.anything(),
          'claude_code',
          'db-id-1',
          'ext-1',
          '/home/user',
        );
        expect(acpSessionSyncService.cacheDeleteResult).toHaveBeenCalledWith('req-1', { success: true, supported: true });
      });
    });

    it('should cache failure result when controller not found', async () => {
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:delete-history-session',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        sessionId: 'db-id-1',
        externalSessionId: 'ext-1',
        cwd: '/home/user',
      }));

      await vi.waitFor(() => {
        expect(acpSessionSyncService.cacheDeleteResult).toHaveBeenCalledWith('req-1', {
          success: false,
          supported: false,
          error: 'Controller not found',
        });
      });
      expect(acpSessionSyncService.deleteHistorySession).not.toHaveBeenCalled();
    });

    it('should cache failure result when controller offline', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue(null);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:delete-history-session',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        sessionId: 'db-id-1',
        externalSessionId: 'ext-1',
        cwd: '/home/user',
      }));

      await vi.waitFor(() => {
        expect(acpSessionSyncService.cacheDeleteResult).toHaveBeenCalledWith('req-1', {
          success: false,
          supported: false,
          error: 'Controller offline',
        });
      });
      expect(acpSessionSyncService.deleteHistorySession).not.toHaveBeenCalled();
    });

    it('should cache failure result when controller socket missing', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:delete-history-session',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        sessionId: 'db-id-1',
        externalSessionId: 'ext-1',
        cwd: '/home/user',
      }));

      await vi.waitFor(() => {
        expect(acpSessionSyncService.cacheDeleteResult).toHaveBeenCalledWith('req-1', {
          success: false,
          supported: false,
          error: 'Controller socket not found',
        });
      });
      expect(acpSessionSyncService.deleteHistorySession).not.toHaveBeenCalled();
    });
  });

  describe('acp:cache:invalidate command', () => {
    it('should call acpCapabilityDetector.invalidateCache', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:cache:invalidate',
        controllerId: 'ctrl-1',
      }));

      await vi.waitFor(() => {
        expect(acpCapabilityDetector.invalidateCache).toHaveBeenCalledWith('ctrl-1');
      });
    });

    it('should not call invalidateCache without controllerId', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:cache:invalidate',
      }));

      // allow async handlers to run
      await new Promise((r) => setTimeout(r, 50));
      expect(acpCapabilityDetector.invalidateCache).not.toHaveBeenCalled();
    });
  });

  describe('acp:set-model command', () => {
    it('should route acp:set-model to acpSessionManager.setModel', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(acpSessionManager.setModel).mockResolvedValue(true);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:set-model',
        sessionId: 'sess-1',
        modelId: 'model-2',
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.setModel).toHaveBeenCalledWith('sess-1', 'model-2');
      });
    });

    it('should log error when session not found', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(acpSessionManager.setModel).mockResolvedValue(false);

      const testLog = createTestLogger();
      const service = new SessionCommandService(testLog.logger);
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:set-model',
        sessionId: 'sess-1',
        modelId: 'model-2',
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.setModel).toHaveBeenCalledWith('sess-1', 'model-2');
        expect(testLog.records).toContainEqual(expect.objectContaining({
          level: 'error',
          sessionId: 'sess-1',
          msg: 'ACP set-model failed',
        }));
      });
    });
  });

  describe('fs:mkdir command', () => {
    it('should route fs:mkdir to fsMkdirService.handleMkdir', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'fs:mkdir',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        parentPath: '/home/user',
        folderName: 'new-folder',
      }));

      await vi.waitFor(() => {
        expect(fsMkdirService.handleMkdir).toHaveBeenCalledWith('req-1', 'ctrl-1', '/home/user', 'new-folder');
      });
    });
  });

  describe('git:worktree:add command', () => {
    it('should route git:worktree:add to worktreeService.handleAdd', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:add',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/branch',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleAdd).toHaveBeenCalledWith(
          'req-1',
          'ctrl-1',
          '/repo',
          '/wt',
          'feat/branch',
          undefined,
        );
      });
    });

    it('should pass committer through to worktreeService.handleAdd', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      const committer = { name: 'Deliay', email: 'admin@remiliascarlet.com' };
      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:add',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/branch',
        committer,
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleAdd).toHaveBeenCalledWith(
          'req-1',
          'ctrl-1',
          '/repo',
          '/wt',
          'feat/branch',
          committer,
        );
      });
    });

    it('T-CB-C1: should pass committer co-author fields through to worktreeService.handleAdd', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      const committer = {
        name: 'Deliay',
        email: 'admin@remiliascarlet.com',
        coAuthorName: 'zag-bot[bot]',
        coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
      };
      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:add',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/branch',
        committer,
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleAdd).toHaveBeenCalledWith(
          'req-1',
          'ctrl-1',
          '/repo',
          '/wt',
          'feat/branch',
          committer,
        );
      });
    });

    it('T-CB-C3: should pass existing-worktree co-author sync through to worktreeService.handleCoAuthor', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      const coAuthor = {
        name: 'zag-bot[bot]',
        email: '123456+zag-bot[bot]@users.noreply.github.com',
      };
      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:coauthor',
        requestId: 'req-2',
        controllerId: 'ctrl-1',
        worktreePath: '/wt',
        coAuthor,
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleCoAuthor).toHaveBeenCalledWith(
          'req-2',
          'ctrl-1',
          '/wt',
          coAuthor,
        );
      });
    });

    it('T-CB-C4: co-author sync without coAuthor means clear (worker removes managed config)', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:coauthor',
        requestId: 'req-3',
        controllerId: 'ctrl-1',
        worktreePath: '/wt',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleCoAuthor).toHaveBeenCalledWith(
          'req-3',
          'ctrl-1',
          '/wt',
          undefined,
        );
      });
    });

    it('should not invent a committer channel: unknown extra fields are not forwarded', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:add',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/branch',
        command: 'rm -rf /',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleAdd).toHaveBeenCalled();
      });
      expect(worktreeService.handleAdd).toHaveBeenCalledWith(
        'req-1',
        'ctrl-1',
        '/repo',
        '/wt',
        'feat/branch',
        undefined,
      );
      expect(worktreeService.handleCommit).not.toHaveBeenCalled();
    });

    it('native-tui handleCommand validation does not swallow non-native commands with same-named extra fields', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const service = new SessionCommandService();
      service.start(createMockIO() as never);
      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:add',
        requestId: 'req-extra-1',
        controllerId: 'ctrl-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/extra',
        command: 'rm -rf /',
        specs: [null],
        cols: 1.5,
        rows: -1,
        launchMode: 'BAD',
        hookEnvName: 42,
        ackRequired: 'true',
        ackIfMissing: 'true',
        resourceScopeId: { bad: true },
      }));
      await vi.waitFor(() => {
        expect(worktreeService.handleAdd).toHaveBeenCalledWith(
          'req-extra-1', 'ctrl-1', '/repo', '/wt', 'feat/extra', undefined,
        );
      });
    });
  });

  describe('git:worktree:remove command', () => {
    it('should route git:worktree:remove to worktreeService.handleRemove', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:worktree:remove',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        repoPath: '/repo',
        worktreePath: '/wt',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleRemove).toHaveBeenCalledWith('req-1', 'ctrl-1', '/repo', '/wt', false);
      });
    });
  });

  describe('git:status command', () => {
    it('should route git:status to worktreeService.handleStatus', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:status',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        path: '/wt',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleStatus).toHaveBeenCalledWith('req-1', 'ctrl-1', '/wt', undefined);
      });
    });

    it('透传 baseBranch（additive 增强）', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:status',
        requestId: 'req-2',
        controllerId: 'ctrl-1',
        path: '/wt',
        baseBranch: 'main',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleStatus).toHaveBeenCalledWith('req-2', 'ctrl-1', '/wt', 'main');
      });
    });
  });

  describe('git:commit command', () => {
    it('should route git:commit to worktreeService.handleCommit', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:commit',
        requestId: 'req-1',
        controllerId: 'ctrl-1',
        path: '/wt',
        message: 'chore: stash',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleCommit).toHaveBeenCalledWith(
          'req-1',
          'ctrl-1',
          '/wt',
          'chore: stash',
          { stageAll: undefined, committer: undefined },
        );
      });
    });

    it('透传 stageAll 与 committer 白名单形状', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:commit',
        requestId: 'req-2',
        controllerId: 'ctrl-1',
        path: '/wt',
        message: 'feat: x',
        stageAll: false,
        committer: {
          name: 'Alice',
          email: 'alice@example.com',
          coAuthorName: 'bot',
          coAuthorEmail: 'bot@example.com',
        },
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleCommit).toHaveBeenCalledWith('req-2', 'ctrl-1', '/wt', 'feat: x', {
          stageAll: false,
          committer: {
            name: 'Alice',
            email: 'alice@example.com',
            coAuthorName: 'bot',
            coAuthorEmail: 'bot@example.com',
          },
        });
      });
    });
  });

  describe('git:diff / git:stage / git:push / git:pr commands', () => {
    it('git:diff 四字段透传', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:diff',
        requestId: 'req-d',
        controllerId: 'ctrl-1',
        path: '/wt',
        scope: 'CHECKPOINT_RANGE',
        filePath: 'a.ts',
        staged: true,
        fromRef: 'sha1',
        toRef: 'sha2',
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleDiff).toHaveBeenCalledWith('req-d', 'ctrl-1', {
          path: '/wt',
          scope: 'CHECKPOINT_RANGE',
          filePath: 'a.ts',
          staged: true,
          fromRef: 'sha1',
          toRef: 'sha2',
        });
      });
    });

    it('git:stage 透传 paths 与 staged', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:stage',
        requestId: 'req-s',
        controllerId: 'ctrl-1',
        path: '/wt',
        paths: ['a.ts', 'b.ts'],
        staged: false,
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handleStage).toHaveBeenCalledWith('req-s', 'ctrl-1', {
          path: '/wt',
          paths: ['a.ts', 'b.ts'],
          staged: false,
        });
      });
    });

    it('git:push 透传 remote/branch/setUpstream（无 force 字段）', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:push',
        requestId: 'req-p',
        controllerId: 'ctrl-1',
        path: '/wt',
        remote: 'origin',
        branch: 'feat/x',
        setUpstream: true,
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handlePush).toHaveBeenCalledWith('req-p', 'ctrl-1', {
          path: '/wt',
          remote: 'origin',
          branch: 'feat/x',
          setUpstream: true,
        });
      });
      const payload = vi.mocked(worktreeService.handlePush).mock.calls.at(-1)![2] as Record<string, unknown>;
      expect(payload).not.toHaveProperty('force');
    });

    it('github:tracker 路由到 GitHubTrackerRelayService 并仅透传白名单字段', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'github:tracker',
        requestId: 'ght-1',
        controllerId: 'ctrl-1',
        path: '/home/fake/project',
        action: 'issue_list',
        repoFullName: 'owner/repo',
        state: 'open',
        labels: ['bug'],
        page: 1,
        perPage: 20,
        token: 'must-not-pass',
      }));

      await vi.waitFor(() => {
        expect(githubTrackerRelayService.handleTracker).toHaveBeenCalledWith(
          'ght-1',
          'ctrl-1',
          {
            action: 'issue_list',
            path: '/home/fake/project',
            repoFullName: 'owner/repo',
            state: 'open',
            labels: ['bug'],
            page: 1,
            perPage: 20,
          },
        );
      });
      const payload = vi.mocked(githubTrackerRelayService.handleTracker).mock.calls.at(-1)![2] as Record<string, unknown>;
      expect(payload).not.toHaveProperty('token');
    });

    it('github:tracker label_list 仅透传白名单字段且不额外发送未提供字段', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'github:tracker',
        requestId: 'ght-label-1',
        controllerId: 'ctrl-1',
        path: '/home/fake/project',
        action: 'label_list',
        repoFullName: 'owner/repo',
        token: 'must-not-pass',
      }));

      await vi.waitFor(() => {
        expect(githubTrackerRelayService.handleTracker).toHaveBeenCalledWith(
          'ght-label-1',
          'ctrl-1',
          {
            action: 'label_list',
            path: '/home/fake/project',
            repoFullName: 'owner/repo',
          },
        );
      });
      const payload = vi.mocked(githubTrackerRelayService.handleTracker).mock.calls.at(-1)![2] as Record<string, unknown>;
      expect(payload).not.toHaveProperty('token');
      expect(payload).not.toHaveProperty('number');
      expect(payload).not.toHaveProperty('state');
      expect(payload).not.toHaveProperty('page');
      expect(payload).not.toHaveProperty('perPage');
    });

    it('git:pr 透传 action/title/body/baseBranch/draft', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const service = new SessionCommandService();
      service.start(createMockIO() as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'git:pr',
        requestId: 'req-r',
        controllerId: 'ctrl-1',
        path: '/wt',
        action: 'create',
        title: 'feat: x',
        body: 'body',
        baseBranch: 'main',
        draft: true,
      }));

      await vi.waitFor(() => {
        expect(worktreeService.handlePr).toHaveBeenCalledWith('req-r', 'ctrl-1', {
          path: '/wt',
          action: 'create',
          title: 'feat: x',
          body: 'body',
          baseBranch: 'main',
          draft: true,
        });
      });
    });
  });

  describe('acp:set-config-option command', () => {
    it('B4: 配置值明文不入日志，只记类型/长度', async () => {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(acpSessionManager.setConfigOption).mockResolvedValue(true);

      const testLog = createTestLogger();
      const service = new SessionCommandService(testLog.logger);
      service.start(createMockIO() as never);

      const secret = 'sk-super-secret-value';
      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:set-config-option',
        sessionId: 'sess-1',
        configId: 'model.apiKey',
        value: secret,
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.setConfigOption).toHaveBeenCalledWith('sess-1', 'model.apiKey', secret);
      });

      // 配置值明文零泄漏（参照 harness-login-manager 的 urlLength 口径：只记类型/长度）
      expect(JSON.stringify(testLog.records)).not.toContain(secret);
      const rec = testLog.records.find((r) => r.msg === 'setting config option');
      expect(rec).toMatchObject({
        level: 'info',
        sessionId: 'sess-1',
        configId: 'model.apiKey',
        valueType: 'string',
        valueLength: secret.length,
      });
      expect(rec).not.toHaveProperty('value');

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:set-config-option',
        sessionId: 'sess-1',
        configId: 'thoughtLevel.enabled',
        value: true,
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.setConfigOption).toHaveBeenCalledWith('sess-1', 'thoughtLevel.enabled', true);
      });
      const boolRec = testLog.records.find((r) => r.msg === 'setting config option' && r.configId === 'thoughtLevel.enabled');
      expect(boolRec).toMatchObject({ valueType: 'boolean' });
      expect(boolRec).not.toHaveProperty('value');
      expect(JSON.stringify(testLog.records)).not.toContain('"value"');
    });
  });
});

describe('fs:read-file 与 parts 透传（#461）', () => {
  it('T-FSR1 白名单分发：session:command fs:read-file → handleReadFile', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'fs:read-file',
      requestId: 'req-1',
      controllerId: 'ctrl-1',
      path: '/home/user/a.txt',
      maxBytes: 4096,
    }));

    await vi.waitFor(() => {
      expect(fsReadFileService.handleReadFile).toHaveBeenCalledWith('req-1', 'ctrl-1', '/home/user/a.txt', 4096);
    });
  });

  it('T-FSR4 非法 command（缺 path）忽略不分发', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'fs:read-file',
      requestId: 'req-2',
      controllerId: 'ctrl-1',
    }));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fsReadFileService.handleReadFile).not.toHaveBeenCalled();
  });

  it('T-WTS1 白名单分发：字段齐备才分发 workflow-templates:scan', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'workflow-templates:scan',
      requestId: 'req-scan-1',
      controllerId: 'ctrl-1',
      path: '/home/worker/workspace/project',
    }));

    await vi.waitFor(() => {
      expect(workflowTemplatesService.handleScan).toHaveBeenCalledWith(
        'req-scan-1',
        'ctrl-1',
        '/home/worker/workspace/project',
      );
    });
  });

  it('T-WTS1b 白名单字段缺失（缺 requestId/controllerId/path）忽略不分发', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    for (const payload of [
      { type: 'workflow-templates:scan', controllerId: 'ctrl-1', path: '/a' },
      { type: 'workflow-templates:scan', requestId: 'r', path: '/a' },
      { type: 'workflow-templates:scan', requestId: 'r', controllerId: 'ctrl-1' },
    ]) {
      mockRedis._emitMessage('session:command', JSON.stringify(payload));
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(workflowTemplatesService.handleScan).not.toHaveBeenCalled();
  });

  it('T-RKB-RELAY1 白名单分发：字段齐备才分发 knowledge-bases:scan', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'knowledge-bases:scan',
      requestId: 'req-rkb-1',
      controllerId: 'ctrl-1',
      path: '/home/worker/workspace/project',
    }));

    await vi.waitFor(() => {
      expect(knowledgeBasesService.handleScan).toHaveBeenCalledWith(
        'req-rkb-1',
        'ctrl-1',
        '/home/worker/workspace/project',
      );
    });
  });

  it('T-RKB-RELAY1b 白名单字段缺失（缺 requestId/controllerId/path）忽略不分发', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    for (const payload of [
      { type: 'knowledge-bases:scan', controllerId: 'ctrl-1', path: '/a' },
      { type: 'knowledge-bases:scan', requestId: 'r', path: '/a' },
      { type: 'knowledge-bases:scan', requestId: 'r', controllerId: 'ctrl-1' },
    ]) {
      mockRedis._emitMessage('session:command', JSON.stringify(payload));
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(knowledgeBasesService.handleScan).not.toHaveBeenCalled();
  });

  it('T-SCMD1 input 消息带 parts：acp:message 透传 parts 原文', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    const parts = [
      { type: 'text', text: 'a' },
      { type: 'image', data: 'BASE64', mimeType: 'image/png' },
    ];
    mockRedis._emitMessage('session:message', JSON.stringify({
      sessionId: 'sess-1',
      message: { id: 'm1', direction: 'input', type: 'text', content: 'a', parts },
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.forwardToController).toHaveBeenCalledWith('sess-1', {
        type: 'text',
        content: 'a',
        parts,
      });
    });
  });

  it('T-SCMD1b 不带 parts 旧形状不变', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:message', JSON.stringify({
      sessionId: 'sess-2',
      message: { id: 'm2', direction: 'input', type: 'text', content: 'plain' },
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.forwardToController).toHaveBeenCalledWith('sess-2', {
        type: 'text',
        content: 'plain',
      });
    });
  });

  describe('T-ADIR/T-CUR 透传（additionalDirectories / cursor）', () => {
    function seedControllerAndSocket() {
      const mockRedis = createMockRedis();
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      vi.mocked(Controller.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          keyId: { toString: () => 'key-1' },
          userId: { toString: () => 'user-1' },
        }),
      } as never);
      return mockRedis;
    }

    it('T-ADIR1 acp:start 的 additionalDirectories 透传到 startSession', async () => {
      const mockRedis = seedControllerAndSocket();
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');
      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);
      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:start',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        serverType: 'opencode',
        cwd: '/home/user',
        additionalDirectories: ['/tmp/extra'],
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.startSession).toHaveBeenCalledWith(
          socket, 'sess-1', 'ctrl-1', 'user-1', 'opencode', '/home/user', undefined, undefined, ['/tmp/extra'], undefined, undefined,
        );
      });
    });

    it('T-ADIR2 acp:resume 的 additionalDirectories 透传到 resumeSession', async () => {
      const mockRedis = seedControllerAndSocket();
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');
      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);
      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:resume',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        externalSessionId: 'ext-1',
        cwd: '/home/user',
        additionalDirectories: ['/tmp/extra'],
      }));

      await vi.waitFor(() => {
        expect(acpSessionManager.resumeSession).toHaveBeenCalledWith(
          socket, 'sess-1', 'ext-1', 'ctrl-1', 'user-1', '/home/user', undefined, undefined, ['/tmp/extra'], undefined,
        );
      });
    });

    it('T-CUR2 acp:list-sessions 的 cursor 透传到 listSessions', async () => {
      const mockRedis = seedControllerAndSocket();
      const { sessionService } = await import('./session.js');
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');
      const { acpSessionSyncService } = await import('./acp-session-sync.js');
      vi.mocked(acpSessionSyncService.listSessions).mockResolvedValue({ success: true, sessions: [], nextCursor: null });
      const io = createMockIO();
      const socket = { id: 'socket-1', emit: vi.fn() };
      io.sockets.sockets.set('socket-1', socket as never);
      const service = new SessionCommandService();
      service.start(io as never);

      mockRedis._emitMessage('session:command', JSON.stringify({
        type: 'acp:list-sessions',
        requestId: 'req-list-1',
        controllerId: 'ctrl-1',
        serverType: 'opencode',
        cwd: '/home/user',
        cursor: 'page-2',
      }));

      await vi.waitFor(() => {
        expect(acpSessionSyncService.listSessions).toHaveBeenCalledWith(socket, 'opencode', '/home/user', 'page-2');
      });
    });
  });
});

describe('acp:terminal:cancel 白名单分发（T-TSCMD1~2）', () => {
  it('T-TSCMD1 requestId/sessionId/terminalId 齐备且 requestId 合法 → cancelSessionTerminal', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:terminal:cancel',
      requestId: 'terminalcancel_1720000000000_abc123',
      sessionId: 'sess-1',
      terminalId: 'term-1',
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.cancelSessionTerminal).toHaveBeenCalledWith({
        requestId: 'terminalcancel_1720000000000_abc123',
        sessionId: 'sess-1',
        terminalId: 'term-1',
      });
    });
  });

  it('T-TSCMD2 缺字段 / 超长 terminalId / 非法 requestId → 不分发', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    const invalidPayloads = [
      { type: 'acp:terminal:cancel', requestId: 'terminalcancel_1', sessionId: 'sess-1' },
      {
        type: 'acp:terminal:cancel',
        requestId: 'terminalcancel_1',
        sessionId: 'sess-1',
        terminalId: 'x'.repeat(201),
      },
      {
        type: 'acp:terminal:cancel',
        requestId: 'forged-request',
        sessionId: 'sess-1',
        terminalId: 'term-1',
      },
      {
        type: 'acp:terminal:cancel',
        requestId: 'terminalcancel_1',
        sessionId: '',
        terminalId: 'term-1',
      },
    ];
    for (const payload of invalidPayloads) {
      mockRedis._emitMessage('session:command', JSON.stringify(payload));
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(acpSessionManager.cancelSessionTerminal).not.toHaveBeenCalled();
  });
});

describe('acp:authenticate / acp:logout 白名单分发（T-CAD1）', () => {
  it('字段齐备分发到 acp-auth-service（含 optional input）', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:authenticate',
      requestId: 'req-auth-1',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      methodId: 'env',
      input: { API_KEY: 'sk-secret' },
    }));

    await vi.waitFor(() => {
      expect(acpAuthService.handleAuthenticate).toHaveBeenCalledWith({
        requestId: 'req-auth-1',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
        methodId: 'env',
        input: { API_KEY: 'sk-secret' },
      });
    });
  });

  it('acp:logout 字段齐备分发', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:logout',
      requestId: 'req-logout-1',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
    }));

    await vi.waitFor(() => {
      expect(acpAuthService.handleLogout).toHaveBeenCalledWith({
        requestId: 'req-logout-1',
        sessionId: 'sess-1',
        controllerId: 'ctrl-1',
      });
    });
  });

  it('缺任一必填字段（methodId / requestId）忽略不分发', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:authenticate',
      requestId: 'req-auth-2',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
    }));
    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:logout',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
    }));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(acpAuthService.handleAuthenticate).not.toHaveBeenCalled();
    expect(acpAuthService.handleLogout).not.toHaveBeenCalled();
  });
});

describe('acp:providers:sync 分发（T-PRVCMD）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpSessionManager.syncProviders).mockResolvedValue({ success: true, providerAccessMode: 'protocol' } as never);
  });

  function seed() {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
        userId: { toString: () => 'user-1' },
      }),
    } as never);
    return mockRedis;
  }

  it('T-PRVCMD1: 白名单分发 acp:providers:sync → syncProviders(spec)', async () => {
    const mockRedis = seed();
    const { sessionService } = await import('./session.js');
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');
    const io = createMockIO();
    const socket = { id: 'socket-1', emit: vi.fn() };
    io.sockets.sockets.set('socket-1', socket as never);
    const service = new SessionCommandService();
    service.start(io as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:providers:sync',
      requestId: 'req-1',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      providersSync: { enabled: true, spec: { version: 1, entries: [{ id: 'zag' }] } },
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.syncProviders).toHaveBeenCalledWith(socket, {
        sessionId: 'sess-1',
        requestId: 'req-1',
        mode: 'replace',
        spec: { version: 1, entries: [{ id: 'zag' }] },
      });
    });
  });

  it('T-PRVCMD2: controller 离线或 spec 缺失时收敛 fallback（不静默）', async () => {
    const mockRedis = seed();
    const { sessionService } = await import('./session.js');
    vi.mocked(sessionService.getSocketId).mockResolvedValue(null);
    const io = createMockIO();
    const service = new SessionCommandService();
    service.start(io as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:providers:sync',
      requestId: 'req-2',
      sessionId: 'sess-2',
      controllerId: 'ctrl-1',
      providersSync: { enabled: true, spec: { entries: [] } },
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.markProvidersFallback).toHaveBeenCalledWith('sess-2', 'AGENT_UNAVAILABLE');
    });
  });
});

describe('acp:fork / acp:set-title 白名单分发（T-SXPCMD1~2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const mockController = {
      _id: 'ctrl-1',
      keyId: { toString: () => 'key-1' },
      userId: { toString: () => 'user-1' },
    };
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue(mockController),
    } as never);
  });

  it('acp:fork 透传 sourceSessionId 与装配载荷到 forkSession', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const { sessionService } = await import('./session.js');
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');
    const io = createMockIO();
    const socket = { id: 'socket-1', emit: vi.fn() };
    io.sockets.sockets.set('socket-1', socket as never);

    const service = new SessionCommandService();
    service.start(io as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:fork',
      sessionId: 'sess-fork',
      sourceSessionId: 'sess-source',
      controllerId: 'ctrl-1',
      serverType: 'opencode',
      cwd: '/tmp/repo',
      additionalDirectories: ['/tmp/extra'],
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.forkSession).toHaveBeenCalledWith(
        socket,
        'sess-fork',
        'sess-source',
        'ctrl-1',
        'user-1',
        'opencode',
        '/tmp/repo',
        undefined,
        undefined,
        ['/tmp/extra'],
        undefined,
      );
    });
  });

  it('acp:set-title 只记 title 长度、不透传明文日志', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const testLog = createTestLogger();
    const service = new SessionCommandService(testLog.logger);
    service.start(createMockIO() as never);

    const title = '机密标题内容';
    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:set-title',
      sessionId: 'sess-1',
      title,
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.setSessionTitle).toHaveBeenCalledWith('sess-1', title);
    });
    expect(JSON.stringify(testLog.records)).not.toContain(title);
    expect(testLog.records.find((r) => r.msg === 'setting session title')).toMatchObject({
      sessionId: 'sess-1',
      titleLength: title.length,
    });
  });

  it('acp:fork 控制器离线：不调用 forkSession', async () => {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    const { sessionService } = await import('./session.js');
    vi.mocked(sessionService.getSocketId).mockResolvedValue(null);
    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:fork',
      sessionId: 'sess-fork',
      sourceSessionId: 'sess-source',
      controllerId: 'ctrl-1',
      serverType: 'opencode',
      cwd: '/tmp',
    }));

    await new Promise((r) => setTimeout(r, 50));
    expect(acpSessionManager.forkSession).not.toHaveBeenCalled();
  });
});

describe('scope:* 命令分派与 acp resourceScopeId 透传（T-WFRS-CTL2/CTL3）', () => {
  function seed() {
    const mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
        userId: { toString: () => 'user-1' },
      }),
    } as never);
    return mockRedis;
  }

  async function seedSocket() {
    const { sessionService } = await import('./session.js');
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-1');
    const io = createMockIO();
    const socket = { id: 'socket-1', emit: vi.fn() };
    io.sockets.sockets.set('socket-1', socket as never);
    return { io, socket };
  }

  it('scope:init / scope:release / scope:reconcile 在同一 session:command 订阅回调分派到 relay', async () => {
    const mockRedis = seed();
    const service = new SessionCommandService();
    service.start(createMockIO() as never);

    mockRedis._emitMessage('session:command', JSON.stringify(fixture.commands.scopeInit));
    mockRedis._emitMessage('session:command', JSON.stringify(fixture.commands.scopeRelease));
    mockRedis._emitMessage('session:command', JSON.stringify(fixture.commands.scopeReconcile));

    await vi.waitFor(() => {
      expect(resourceScopeRelayService.handleCommand).toHaveBeenCalledTimes(3);
    });
    const calls = vi.mocked(resourceScopeRelayService.handleCommand).mock.calls.map(
      (call) => call[0] as Record<string, unknown>,
    );
    expect(calls[0]).toMatchObject(fixture.commands.scopeInit);
    expect(calls[1]).toMatchObject(fixture.commands.scopeRelease);
    expect(calls[2]).toMatchObject(fixture.commands.scopeReconcile);
  });

  it('acp:start 仅透传非空字符串 resourceScopeId（第 12 参 opts）', async () => {
    const mockRedis = seed();
    const { io, socket } = await seedSocket();
    const service = new SessionCommandService();
    service.start(io as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:start',
      ...fixture.acp.start,
      controllerId: 'ctrl-1',
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.startSession).toHaveBeenCalledWith(
        socket,
        fixture.acp.start.sessionId,
        'ctrl-1',
        'user-1',
        'opencode',
        '/home/worker/project',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { requestId: fixture.acp.start.requestId, resourceScopeId: fixture.scopeId },
      );
    });
  });

  it('acp:start 空/非字符串 resourceScopeId 不下发（旧调用形态不变）', async () => {
    const mockRedis = seed();
    const { io, socket } = await seedSocket();
    const service = new SessionCommandService();
    service.start(io as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:start',
      ...fixture.acp.start,
      controllerId: 'ctrl-1',
      resourceScopeId: '',
    }));

    await vi.waitFor(() => {
      expect(acpSessionManager.startSession).toHaveBeenCalledWith(
        socket,
        fixture.acp.start.sessionId,
        'ctrl-1',
        'user-1',
        'opencode',
        '/home/worker/project',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { requestId: fixture.acp.start.requestId },
      );
    });
  });

  it('acp:resume / acp:fork 透传 resourceScopeId 为尾部参数；rebuild 写入 payload', async () => {
    const mockRedis = seed();
    const { io, socket } = await seedSocket();
    const service = new SessionCommandService();
    service.start(io as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:resume',
      ...fixture.acp.resume,
      controllerId: 'ctrl-1',
    }));
    await vi.waitFor(() => {
      expect(acpSessionManager.resumeSession).toHaveBeenCalledWith(
        socket,
        fixture.acp.resume.sessionId,
        fixture.acp.resume.externalSessionId,
        'ctrl-1',
        'user-1',
        '/home/worker/project',
        undefined,
        undefined,
        undefined,
        undefined,
        fixture.scopeId,
      );
    });

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:fork',
      ...fixture.acp.fork,
      controllerId: 'ctrl-1',
    }));
    await vi.waitFor(() => {
      expect(acpSessionManager.forkSession).toHaveBeenCalledWith(
        socket,
        fixture.acp.fork.sessionId,
        fixture.acp.fork.sourceSessionId,
        'ctrl-1',
        'user-1',
        'opencode',
        '/home/worker/project',
        undefined,
        undefined,
        undefined,
        undefined,
        fixture.scopeId,
      );
    });

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:rebuild',
      sessionId: fixture.acp.rebuild.sessionId,
      controllerId: 'ctrl-1',
      serverType: 'opencode',
      cwd: '/home/worker/project',
      requestId: fixture.acp.rebuild.requestId,
      resourceScopeId: fixture.scopeId,
    }));
    await vi.waitFor(() => {
      expect(acpSessionManager.rebuildSession).toHaveBeenCalledWith(
        fixture.acp.rebuild.sessionId,
        expect.objectContaining({
          serverType: 'opencode',
          cwd: '/home/worker/project',
          resourceScopeId: fixture.scopeId,
        }),
        fixture.acp.rebuild.requestId,
      );
    });
  });

  it('acp:resume 空字符串 resourceScopeId 不透传', async () => {
    const mockRedis = seed();
    const { io, socket } = await seedSocket();
    const service = new SessionCommandService();
    service.start(io as never);

    mockRedis._emitMessage('session:command', JSON.stringify({
      type: 'acp:resume',
      ...fixture.acp.resume,
      controllerId: 'ctrl-1',
      resourceScopeId: '',
    }));
    await vi.waitFor(() => {
      expect(acpSessionManager.resumeSession).toHaveBeenCalledWith(
        socket,
        fixture.acp.resume.sessionId,
        fixture.acp.resume.externalSessionId,
        'ctrl-1',
        'user-1',
        '/home/worker/project',
        undefined,
        undefined,
        undefined,
        undefined,
      );
    });
  });
});
