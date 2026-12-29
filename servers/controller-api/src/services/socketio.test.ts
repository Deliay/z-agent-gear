import { describe, it, expect, vi, beforeEach } from 'vitest';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('./resource-scope-relay.js', () => ({
  resourceScopeRelayService: {
    registerControllerSocket: vi.fn(),
    unregisterControllerSocket: vi.fn(),
    handleControllerEvent: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('./gateway-relay.js', () => ({
  gatewayRelayService: {
    registerControllerSocket: vi.fn(),
    unregisterControllerSocket: vi.fn(),
    handleTunnelCreated: vi.fn(),
    handleTunnelData: vi.fn().mockResolvedValue(undefined),
    handleTunnelClose: vi.fn(),
    handleTunnelError: vi.fn(),
    handleHttpResponse: vi.fn().mockResolvedValue(undefined),
    handleWsOpened: vi.fn().mockResolvedValue(undefined),
    handleWsData: vi.fn().mockResolvedValue(undefined),
    handleWsClose: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('./github-tracker-service.js', () => ({
  githubTrackerRelayService: {
    handleTrackerResult: vi.fn(),
  },
}));

const mockRedis = {
  publish: vi.fn().mockResolvedValue(1),
  lrange: vi.fn().mockResolvedValue([]),
  del: vi.fn().mockResolvedValue(1),
};

vi.mock('./key-cache.js', () => ({
  lookupKey: vi.fn(),
}));

vi.mock('../models/controller-key.js', () => ({
  ControllerKey: {
    findById: vi.fn(),
    findOne: vi.fn(),
    updateOne: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock('../models/controller.js', () => ({
  Controller: {
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock('../models/session.js', () => ({
  Session: {
    find: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
  },
}));

vi.mock('./session.js', () => ({
  sessionService: {
    takeoverSession: vi.fn(),
    releaseSession: vi.fn(),
    getSocketId: vi.fn(),
    storeResumeToken: vi.fn().mockResolvedValue('test-resume-token'),
    refreshSession: vi.fn(),
    updateHeartbeat: vi.fn(),
    cleanupKey: vi.fn(),
    removeSession: vi.fn(),
  },
}));

vi.mock('./acp-auth-service.js', () => ({
  acpAuthService: {
    handleAuthRequired: vi.fn(),
    handleAuthenticateResult: vi.fn(),
    handleLogoutResult: vi.fn(),
  },
}));

vi.mock('bcryptjs', () => ({
  default: {
    compare: vi.fn(),
  },
}));

import { createSocketIOServer } from './socketio.js';
import { ControllerKey } from '../models/controller-key.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';
import { lookupKey } from './key-cache.js';
import { permissionManager } from './permission-manager.js';
import { acpAuthService } from './acp-auth-service.js';
import { getRedisClient } from '../middleware/redis.js';
import bcrypt from 'bcryptjs';
import { createTestLogger } from '../observability/testing.js';
import { resourceScopeRelayService } from './resource-scope-relay.js';
import { gatewayRelayService } from './gateway-relay.js';
import { githubTrackerRelayService } from './github-tracker-service.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/resource-scope-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  controllerId: string;
  scopeId: string;
  requestIds: Record<string, string>;
  register: Record<string, Record<string, unknown>>;
  events: Record<string, Record<string, unknown>>;
};

function createMockSocket() {
  const handlers: Record<string, (...args: unknown[]) => void> = {};
  return {
    id: 'socket-123',
    handshake: {
      address: '127.0.0.1',
      headers: { 'user-agent': 'vitest' },
      query: { transport: 'websocket' },
      auth: {},
    },
    nsp: { name: '/' },
    data: {} as Record<string, unknown>,
    join: vi.fn(),
    emit: vi.fn(),
    disconnect: vi.fn(),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers[event] = handler;
    }),
    _trigger: (event: string, ...args: unknown[]) => handlers[event]?.(...args),
    _handlers: handlers,
  };
}

function createMockIO() {
  const connectionHandler = vi.fn();
  const sockets = new Map<string, unknown>();
  return {
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      if (event === 'connection') connectionHandler(handler);
    }),
    sockets: { sockets },
    _connectionHandler: connectionHandler,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  vi.mocked(ControllerKey.findById).mockReturnValue({
    select: () => ({ lean: async () => ({ tenantId: 'user1', workspaceId: null }) }),
  } as never);
});

describe('SocketIO Service', () => {
  describe('register', () => {
    it('should register successfully with valid key', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      // 注册成功后下发重连对账事件（activeSessionIds/pendingKillSessionIds）
      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('acp:reconcile', {
          activeSessionIds: [],
          pendingKillSessionIds: [],
          _meta: {},
        });
      });
    });

    it('should persist homeDir/platform on register with extended payload (T-S1)', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);
      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', {
        key: 'zag_k_1_abc123',
        hostname: 'dev-machine',
        version: '2.0.0',
        homeDir: '/home/user',
        platform: 'linux',
      });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      const upsertCall = vi.mocked(Controller.findOneAndUpdate).mock.calls[0]!;
      expect(upsertCall[1]).toMatchObject({ homeDir: '/home/user', platform: 'linux' });
    });

    it('should handle old payload without homeDir/platform without error (T-S2)', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);
      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      const upsertCall = vi.mocked(Controller.findOneAndUpdate).mock.calls[0]!;
      const updateArg = upsertCall[1] as Record<string, unknown>;
      expect(updateArg.homeDir).toBeUndefined();
      expect(updateArg.platform).toBeUndefined();
    });

    it('should reject with INVALID_KEY when key not found', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue(null);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'invalid-key', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('error', { code: 'INVALID_KEY', message: 'Key not found', _meta: {} });
        expect(mockSocket.disconnect).toHaveBeenCalledWith(true);
      });
    });

    it('should reject with INVALID_KEY when key hash mismatch', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(false as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'wrong-key', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('error', { code: 'INVALID_KEY', message: 'Invalid key', _meta: {} });
        expect(mockSocket.disconnect).toHaveBeenCalledWith(true);
      });
    });

    it('should reject with VERSION_MISMATCH when major version is 1', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '1.5.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('error', { code: 'VERSION_MISMATCH', message: 'Version mismatch', _meta: {} });
        expect(mockSocket.disconnect).toHaveBeenCalledWith(true);
      });
    });

    it('should accept register when major version is 2', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });
      expect(mockSocket.emit).not.toHaveBeenCalledWith('error', { code: 'VERSION_MISMATCH', message: 'Version mismatch', _meta: {} });
    });

    it('T-ST5: takes over an existing session and notifies the previous socket', async () => {
      const mockSocket = createMockSocket();
      const previousSocket = {
        id: 'socket-old',
        data: { hostname: 'old-host', version: '2.0.0' },
        emit: vi.fn(),
        disconnect: vi.fn(),
      };
      const mockIO = createMockIO();
      mockIO.sockets.sockets.set('socket-old', previousSocket);

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue('socket-old');
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'new-host', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      expect(sessionService.takeoverSession).toHaveBeenCalledWith('key123', 'socket-123');
      expect(previousSocket.emit).toHaveBeenCalledWith('error', {
        code: 'SESSION_REPLACED',
        message: 'Key has been logged in from another connection',
        _meta: {},
      });
      expect(previousSocket.disconnect).toHaveBeenCalledWith(true);
      expect(mockSocket.disconnect).not.toHaveBeenCalled();
    });

    it('T-ST5b: does not kick itself when the same socket registers again', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue('socket-123');
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });
      expect(mockSocket.emit).not.toHaveBeenCalledWith('error', expect.objectContaining({ code: 'SESSION_REPLACED' }));
      expect(mockSocket.disconnect).not.toHaveBeenCalled();
    });

    it('T-ST8a: invalid key does not take over an existing session', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue(null);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'invalid-key', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('error', { code: 'INVALID_KEY', message: 'Key not found', _meta: {} });
      });
      expect(sessionService.takeoverSession).not.toHaveBeenCalled();
    });

    it('T-ST8b: bcrypt failure does not take over an existing session', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(false as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('error', { code: 'INVALID_KEY', message: 'Invalid key', _meta: {} });
      });
      expect(sessionService.takeoverSession).not.toHaveBeenCalled();
    });

    it('T-ST8c: version mismatch does not take over an existing session', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '1.5.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('error', { code: 'VERSION_MISMATCH', message: 'Version mismatch', _meta: {} });
      });
      expect(sessionService.takeoverSession).not.toHaveBeenCalled();
    });
  });

  describe('heartbeat', () => {
    it('should refresh session and update heartbeat when authenticated', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);
      vi.mocked(Controller.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      mockSocket._trigger('heartbeat');

      await vi.waitFor(() => {
        expect(sessionService.refreshSession).toHaveBeenCalledWith('key123');
        expect(sessionService.updateHeartbeat).toHaveBeenCalledWith('key123');
        expect(Controller.updateOne).toHaveBeenCalledWith(
          { keyId: 'key123' },
          { lastHeartbeatAt: expect.any(Date), lastIp: '127.0.0.1' },
        );
      });
    });

    it('should ignore heartbeat when not authenticated', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('heartbeat');

      expect(sessionService.refreshSession).not.toHaveBeenCalled();
    });
  });

  describe('unregister', () => {
    it('should delete key and controller when authenticated', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);
      vi.mocked(Controller.deleteOne).mockResolvedValue({} as never);
      vi.mocked(ControllerKey.deleteOne).mockResolvedValue({} as never);
      vi.mocked(sessionService.cleanupKey).mockResolvedValue();

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      mockSocket._trigger('unregister', { reason: 'user_detach' });

      await vi.waitFor(() => {
        expect(Controller.deleteOne).toHaveBeenCalledWith({ keyId: 'key123' });
        expect(ControllerKey.deleteOne).toHaveBeenCalledWith({ _id: 'key123' });
        expect(sessionService.cleanupKey).toHaveBeenCalledWith('key123');
        expect(mockSocket.emit).toHaveBeenCalledWith('unregistered', { _meta: {} });
        expect(mockSocket.disconnect).toHaveBeenCalledWith(true);
      });
    });

    it('T-ST7: a superseded socket cannot unregister the new connection', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);
      vi.mocked(Controller.deleteOne).mockResolvedValue({} as never);
      vi.mocked(ControllerKey.deleteOne).mockResolvedValue({} as never);
      vi.mocked(sessionService.cleanupKey).mockResolvedValue();
      vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-new');

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      mockSocket._trigger('unregister', { reason: 'user_detach' });

      await vi.waitFor(() => {
        expect(sessionService.getSocketId).toHaveBeenCalledWith('key123');
        expect(mockSocket.disconnect).toHaveBeenCalledWith(true);
      });
      expect(Controller.deleteOne).not.toHaveBeenCalled();
      expect(ControllerKey.deleteOne).not.toHaveBeenCalled();
      expect(sessionService.cleanupKey).not.toHaveBeenCalled();
      expect(mockSocket.emit).not.toHaveBeenCalledWith('unregistered', expect.anything());
    });

    it('should ignore unregister when not authenticated', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('unregister', { reason: 'user_detach' });

      expect(Controller.deleteOne).not.toHaveBeenCalled();
    });
  });

  describe('disconnect', () => {
    it('T-PM4: disconnect 接线 permissionManager.clearForSocket', async () => {
      const clearSpy = vi.spyOn(permissionManager, 'clearForSocket').mockImplementation(() => {});
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      createSocketIOServer(mockIO as never);
      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('disconnect', 'transport close');

      await vi.waitFor(() => {
        expect(clearSpy).toHaveBeenCalledWith('socket-123');
      });
      clearSpy.mockRestore();
    });

    it('logs connection handshake so anonymous sources can be traced', async () => {
      const testLog = createTestLogger('socketio');
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      createSocketIOServer(mockIO as never, testLog.logger);
      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      expect(testLog.records).toContainEqual(expect.objectContaining({
        component: 'socketio',
        event: 'connected',
        socketId: 'socket-123',
        address: '127.0.0.1',
      }));

      mockSocket._trigger('disconnect', 'transport close');

      await vi.waitFor(() => {
        expect(testLog.records).toContainEqual(expect.objectContaining({
          component: 'socketio',
          event: 'disconnected',
          socketId: 'socket-123',
          reason: 'transport close',
          authenticated: false,
        }));
      });
    });

    it('does not print undefined for anonymous disconnect', async () => {
      const testLog = createTestLogger('socketio');
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      createSocketIOServer(mockIO as never, testLog.logger);
      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('disconnect', 'client namespace disconnect');

      await vi.waitFor(() => {
        expect(testLog.records.some((r) => r.event === 'disconnected')).toBe(true);
        expect(JSON.stringify(testLog.records)).not.toContain('undefined');
      });
    });

    it('T-ST6: releases the owned session and marks the controller offline', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);
      vi.mocked(Controller.updateOne).mockResolvedValue({} as never);
      vi.mocked(sessionService.releaseSession).mockResolvedValue(true);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      mockSocket._trigger('disconnect');

      await vi.waitFor(() => {
        expect(sessionService.releaseSession).toHaveBeenCalledWith('key123', 'socket-123');
        expect(Controller.updateOne).toHaveBeenCalledWith(
          { keyId: 'key123', status: { $ne: 'unbound' } },
          { status: 'offline' },
        );
      });
      expect(sessionService.removeSession).not.toHaveBeenCalled();
    });

    it('T-ST6b: a superseded socket disconnect does not offline the new connection', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);
      vi.mocked(Controller.updateOne).mockResolvedValue({} as never);
      vi.mocked(sessionService.releaseSession).mockResolvedValue(false);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', { controllerId: 'ctrl123', resumeToken: 'test-resume-token', _meta: {} });
      });

      mockSocket._trigger('disconnect');

      await vi.waitFor(() => {
        expect(sessionService.releaseSession).toHaveBeenCalledWith('key123', 'socket-123');
      });
      expect(Controller.updateOne).not.toHaveBeenCalled();
    });

    it('should not release session when not authenticated', async () => {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('disconnect');

      expect(sessionService.releaseSession).not.toHaveBeenCalled();
    });
  });

  describe('acp:protocol-version-mismatch', () => {
    function setupAuthenticated() {
      const mockSocket = createMockSocket();
      const mockIO = createMockIO();

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);

      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);

      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });
      return mockSocket;
    }

    it('should publish protocol version mismatch to session:status channel', async () => {
      vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
      const mockSocket = setupAuthenticated();

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', expect.anything());
      });

      mockSocket._trigger('acp:protocol-version-mismatch', {
        sessionId: 'sess-1',
        expectedVersion: 1,
        agentVersion: 2,
      });

      await vi.waitFor(() => {
        expect(mockRedis.publish).toHaveBeenCalled();
        const call = vi.mocked(mockRedis.publish).mock.calls.at(-1)! as [string, string];
        expect(call[0]).toBe('session:status');
        const body = JSON.parse(call[1]) as Record<string, unknown>;
        expect(body).toMatchObject({
          sessionId: 'sess-1',
          protocolVersionMismatch: { expectedVersion: 1, agentVersion: 2 },
        });
        expect(body).toHaveProperty('_meta');
      });
    });
  });

  describe('acp:session:state', () => {
    it('forwards acp:session:state to acpSessionManager.handleSessionState', async () => {
      const { acpSessionManager } = await import('./acp-session-manager.js');
      const spy = vi.spyOn(acpSessionManager, 'handleSessionState').mockResolvedValue(undefined);

      const mockSocket = createMockSocket();
      const mockIO = createMockIO();
      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key123',
        keyHash: 'hashed-key',
        userId: 'user1',
        status: 'active',
        type: 'local',
      });
      vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
      vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
      vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
        _id: { toString: () => 'ctrl123' },
      } as never);
      vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

      createSocketIOServer(mockIO as never);
      const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
      connectionHandler(mockSocket);
      mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });

      await vi.waitFor(() => {
        expect(mockSocket.emit).toHaveBeenCalledWith('registered', expect.anything());
      });

      const payload = {
        sessionId: 'sess-1',
        state: 'requires_action' as const,
        stopReason: null,
        protocolVersion: 2 as const,
      };
      mockSocket._trigger('acp:session:state', payload);

      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledWith('sess-1', payload);
      });
      spy.mockRestore();
    });
  });
});

describe('SocketIO Service - elicitation resolved', () => {
  it('T-S7: 未认证 socket 发送 acp:elicitation:resolved 时零发布', async () => {
    const mockSocket = createMockSocket();
    const mockIO = createMockIO();

    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(mockSocket);

    mockSocket._trigger('acp:elicitation:resolved', {
      sessionId: 'sess-1',
      reason: 'timeout',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockRedis.publish).not.toHaveBeenCalledWith('elicitation:resolved', expect.anything());
  });
});

describe('SocketIO Service - initial-config result', () => {
  it('未认证 socket 发送 acp:initial-config:result 时零落库零发布', async () => {
    const mockSocket = createMockSocket();
    const mockIO = createMockIO();

    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(mockSocket);

    mockSocket._trigger('acp:initial-config:result', {
      sessionId: 'sess-1',
      modeStatus: 'failed',
      error: 'boom',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockRedis.publish).not.toHaveBeenCalledWith('session:status', expect.anything());
  });
});

describe('SocketIO Service - transport_error 日志（B1）', () => {
  it('错误对象进 err 字段（不把 err.message 压平进 detail 丢 Error 结构）', () => {
    const testLog = createTestLogger('socketio');
    const engineHandlers: Record<string, (...args: unknown[]) => void> = {};
    const mockIO = {
      on: vi.fn(),
      engine: {
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          engineHandlers[event] = handler;
        }),
      },
    };

    createSocketIOServer(mockIO as never, testLog.logger);

    expect(engineHandlers.error).toBeDefined();
    engineHandlers.error!(new Error('transport boom'));

    const rec = testLog.records.find((r) => r.event === 'transport_error');
    expect(rec?.level).toBe('error');
    expect(rec?.msg).toBe('transport error');
    const err = rec?.err as { type?: string; message?: string; stack?: string };
    expect(err?.type).toBe('Error');
    expect(err?.message).toBe('transport boom');
    expect(typeof err?.stack).toBe('string');
    expect(rec).not.toHaveProperty('detail');
  });
});

describe('SocketIO Service - ACP Auth 上行监听（T-CAU）', () => {
  async function registerSocket() {
    const mockSocket = createMockSocket();
    const mockIO = createMockIO();

    vi.mocked(lookupKey).mockResolvedValue({
      keyId: 'key123',
      keyHash: 'hashed-key',
      userId: 'user1',
      status: 'active',
      type: 'local',
    });
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
    vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
      _id: { toString: () => 'ctrl123' },
    } as never);
    vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(mockSocket);
    mockSocket._trigger('register', { key: 'zag_k_1_abc123', hostname: 'dev-machine', version: '2.0.0' });
    await vi.waitFor(() => {
      expect(mockSocket.emit).toHaveBeenCalledWith('registered', expect.objectContaining({ controllerId: 'ctrl123' }));
    });
    return mockSocket;
  }

  it('acp:auth:required 分发到 acpAuthService.handleAuthRequired', async () => {
    const mockSocket = await registerSocket();
    const authMethods = [{ id: 'env', kind: 'env_var' }];

    mockSocket._trigger('acp:auth:required', { sessionId: 'sess-1', authMethods });

    await vi.waitFor(() => {
      expect(acpAuthService.handleAuthRequired).toHaveBeenCalledWith({ sessionId: 'sess-1', authMethods });
    });
  });

  it('acp:authenticate:result / acp:logout:result 分发到对应处理器', async () => {
    const mockSocket = await registerSocket();

    mockSocket._trigger('acp:authenticate:result', { requestId: 'req-1', sessionId: 'sess-1', success: true });
    mockSocket._trigger('acp:logout:result', { requestId: 'req-2', sessionId: 'sess-1', success: false, error: 'boom' });

    await vi.waitFor(() => {
      expect(acpAuthService.handleAuthenticateResult).toHaveBeenCalledWith({ requestId: 'req-1', sessionId: 'sess-1', success: true });
      expect(acpAuthService.handleLogoutResult).toHaveBeenCalledWith({ requestId: 'req-2', sessionId: 'sess-1', success: false, error: 'boom' });
    });
  });

  it('未认证连接不处理 ACP Auth 上行事件', async () => {
    const mockSocket = createMockSocket();
    const mockIO = createMockIO();
    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(mockSocket);

    mockSocket._trigger('acp:auth:required', { sessionId: 'sess-1', authMethods: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(acpAuthService.handleAuthRequired).not.toHaveBeenCalled();
  });
});

describe('register.ptyAvailable 归一化（T-PTYC6）', () => {
  async function registerWith(ptyAvailable: unknown, include = true) {
    const mockSocket = createMockSocket();
    const mockIO = createMockIO();
    vi.mocked(lookupKey).mockResolvedValue({
      keyId: 'key123',
      keyHash: 'hashed-key',
      userId: 'user1',
      status: 'active',
      type: 'local',
    } as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
    vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
      _id: { toString: () => 'ctrl123' },
    } as never);
    vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(mockSocket);
    mockSocket._trigger('register', {
      key: 'zag_k_1_abc123',
      hostname: 'dev-machine',
      version: '2.0.0',
      ...(include ? { ptyAvailable } : {}),
    });
    await vi.waitFor(() => {
      expect(Controller.findOneAndUpdate).toHaveBeenCalled();
    });
    return vi.mocked(Controller.findOneAndUpdate).mock.calls[0]![1] as Record<string, unknown>;
  }

  it('ptyAvailable === true 才落 true', async () => {
    const update = await registerWith(true);
    expect(update.ptyAvailable).toBe(true);
  });

  it('字符串 true / 缺省 / 对象统一落 false（不可信载荷）', async () => {
    expect((await registerWith('true')).ptyAvailable).toBe(false);
    expect((await registerWith({}, false)).ptyAvailable).toBe(false);
    expect((await registerWith({ enabled: true })).ptyAvailable).toBe(false);
  });
});

describe('register.resourceScopeCapabilities 归一化与 scope 中继接线（T-WFRS-CTL1/CTL2）', () => {
  async function registerWithCapabilities(capabilities: unknown, include = true) {
    const mockSocket = createMockSocket();
    const mockIO = createMockIO();
    vi.mocked(lookupKey).mockResolvedValue({
      keyId: 'key123',
      keyHash: 'hashed-key',
      userId: 'user1',
      status: 'active',
      type: 'local',
    } as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
    vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
      _id: { toString: () => 'ctrl123' },
    } as never);
    vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(mockSocket);
    mockSocket._trigger('register', {
      key: 'zag_k_1_abc123',
      hostname: 'dev-machine',
      version: '2.0.0',
      ...(include ? { resourceScopeCapabilities: capabilities } : {}),
    });
    await vi.waitFor(() => {
      expect(Controller.findOneAndUpdate).toHaveBeenCalled();
    });
    const update = vi.mocked(Controller.findOneAndUpdate).mock.calls[0]![1] as Record<string, unknown>;
    return { update, mockSocket };
  }

  it('合法能力按白名单归一写入 controllers 镜像字段', async () => {
    const { update, mockSocket } = await registerWithCapabilities(fixture.register.capabilities);
    expect(update.resourceScopeCapabilities).toEqual(fixture.register.capabilities);
    await vi.waitFor(() => {
      expect(resourceScopeRelayService.registerControllerSocket).toHaveBeenCalledWith('ctrl123', mockSocket);
    });
  });

  it('非法/畸形能力整体归一 null，缺省/旧版为 null；不破坏注册握手', async () => {
    const invalid = await registerWithCapabilities({
      supported: 'true',
      cgroupV2: 1,
      dockerProxy: true,
      platform: 'evil-platform-too-long',
    });
    expect(invalid.update.resourceScopeCapabilities).toBeNull();
    expect(invalid.mockSocket.emit).toHaveBeenCalledWith('registered', expect.objectContaining({ controllerId: 'ctrl123' }));

    const missing = await registerWithCapabilities(undefined, false);
    expect(missing.update.resourceScopeCapabilities).toBeNull();
  });

  it('scope:adopted / scope:*:result 上行认证后转发 relay；未认证忽略', async () => {
    const { mockSocket } = await registerWithCapabilities(fixture.register.capabilities);
    await vi.waitFor(() => {
      expect(resourceScopeRelayService.registerControllerSocket).toHaveBeenCalled();
    });

    mockSocket._trigger('scope:adopted', fixture.events.scopeAdopted);
    mockSocket._trigger('scope:init:result', fixture.events.scopeInitResult);
    mockSocket._trigger('scope:release:result', fixture.events.scopeReleaseResult);
    mockSocket._trigger('scope:reconcile:result', fixture.events.scopeReconcileResult);

    await vi.waitFor(() => {
      expect(resourceScopeRelayService.handleControllerEvent).toHaveBeenCalledWith('ctrl123', 'scope:adopted', fixture.events.scopeAdopted);
      expect(resourceScopeRelayService.handleControllerEvent).toHaveBeenCalledWith('ctrl123', 'scope:init:result', fixture.events.scopeInitResult);
      expect(resourceScopeRelayService.handleControllerEvent).toHaveBeenCalledWith('ctrl123', 'scope:release:result', fixture.events.scopeReleaseResult);
      expect(resourceScopeRelayService.handleControllerEvent).toHaveBeenCalledWith('ctrl123', 'scope:reconcile:result', fixture.events.scopeReconcileResult);
    });

    vi.mocked(resourceScopeRelayService.handleControllerEvent).mockClear();
    const anonymous = createMockSocket();
    const mockIO = createMockIO();
    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(anonymous);
    anonymous._trigger('scope:adopted', fixture.events.scopeAdopted);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(resourceScopeRelayService.handleControllerEvent).not.toHaveBeenCalled();
  });

  it('断连时注销 relay 控制器 socket（带 socket 所有权判定）', async () => {
    const { mockSocket } = await registerWithCapabilities(fixture.register.capabilities);
    await vi.waitFor(() => {
      expect(resourceScopeRelayService.registerControllerSocket).toHaveBeenCalled();
    });
    mockSocket._trigger('disconnect', 'transport close');
    await vi.waitFor(() => {
      expect(resourceScopeRelayService.unregisterControllerSocket).toHaveBeenCalledWith('ctrl123', mockSocket);
    });
  });
});

describe('register.gatewayCapabilities 归一化与端口网关中继接线（Issue #891）', () => {
  async function registerWithGateway(payloadExtra: Record<string, unknown>) {
    const mockSocket = createMockSocket();
    const mockIO = createMockIO();
    vi.mocked(lookupKey).mockResolvedValue({
      keyId: 'key123',
      keyHash: 'hashed-key',
      userId: 'user1',
      status: 'active',
      type: 'local',
    } as never);
    vi.mocked(bcrypt.compare).mockResolvedValue(true as never);
    vi.mocked(sessionService.takeoverSession).mockResolvedValue(null);
    vi.mocked(Controller.findOneAndUpdate).mockResolvedValue({
      _id: { toString: () => 'ctrl123' },
    } as never);
    vi.mocked(ControllerKey.updateOne).mockResolvedValue({} as never);

    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(mockSocket);
    mockSocket._trigger('register', {
      key: 'zag_k_1_abc123',
      hostname: 'dev-machine',
      version: '2.0.0',
      ...payloadExtra,
    });
    await vi.waitFor(() => {
      expect(gatewayRelayService.registerControllerSocket).toHaveBeenCalled();
    });
    return mockSocket;
  }

  it('新版上报 gatewayCapabilities 归一化后注册到连接内存表', async () => {
    const socket = await registerWithGateway({
      gatewayCapabilities: { concurrentHttp: true, wsProxy: true },
    });
    expect(gatewayRelayService.registerControllerSocket).toHaveBeenCalledWith(
      'ctrl123',
      socket,
      { concurrentHttp: true, wsProxy: true },
    );
  });

  it('旧版缺省/非法 gatewayCapabilities 归一为双 false', async () => {
    const legacy = await registerWithGateway({});
    expect(gatewayRelayService.registerControllerSocket).toHaveBeenCalledWith(
      'ctrl123',
      legacy,
      { concurrentHttp: false, wsProxy: false },
    );
    vi.mocked(gatewayRelayService.registerControllerSocket).mockClear();
    const invalid = await registerWithGateway({
      gatewayCapabilities: { concurrentHttp: 'true', wsProxy: 1 },
    });
    expect(gatewayRelayService.registerControllerSocket).toHaveBeenCalledWith(
      'ctrl123',
      invalid,
      { concurrentHttp: false, wsProxy: false },
    );
  });

  it('port-forward:http:response / ws:* 上行事件转发到 relay；未认证忽略', async () => {
    const socket = await registerWithGateway({});
    socket._trigger('port-forward:http:response', {
      requestId: 'req-1', statusCode: 200, headers: {}, body: 'ok',
    });
    socket._trigger('port-forward:ws:opened', {
      streamId: 's1', accepted: true, headers: { 'sec-websocket-protocol': 'vite-hmr' },
    });
    socket._trigger('port-forward:ws:data', { streamId: 's1', data: 'AA==', isBinary: true });
    socket._trigger('port-forward:ws:close', { streamId: 's1', code: 1000, reason: 'bye' });
    await vi.waitFor(() => {
      expect(gatewayRelayService.handleHttpResponse).toHaveBeenCalledWith(
        'ctrl123',
        socket,
        expect.objectContaining({ requestId: 'req-1' }),
      );
      expect(gatewayRelayService.handleWsOpened).toHaveBeenCalledWith(
        'ctrl123',
        socket,
        expect.objectContaining({ streamId: 's1', accepted: true }),
      );
      expect(gatewayRelayService.handleWsData).toHaveBeenCalledWith(
        'ctrl123',
        socket,
        expect.objectContaining({ streamId: 's1', isBinary: true }),
      );
      expect(gatewayRelayService.handleWsClose).toHaveBeenCalledWith(
        'ctrl123',
        socket,
        expect.objectContaining({ streamId: 's1', code: 1000 }),
      );
    });

    vi.clearAllMocks();
    const anon = createMockSocket();
    const mockIO = createMockIO();
    createSocketIOServer(mockIO as never);
    const connectionHandler = mockIO._connectionHandler.mock.calls[0][0];
    connectionHandler(anon);
    anon._trigger('port-forward:http:response', { requestId: 'req-2' });
    anon._trigger('port-forward:ws:opened', { streamId: 's2' });
    anon._trigger('port-forward:ws:data', { streamId: 's2' });
    anon._trigger('port-forward:ws:close', { streamId: 's2' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gatewayRelayService.handleHttpResponse).not.toHaveBeenCalled();
    expect(gatewayRelayService.handleWsOpened).not.toHaveBeenCalled();
    expect(gatewayRelayService.handleWsData).not.toHaveBeenCalled();
    expect(gatewayRelayService.handleWsClose).not.toHaveBeenCalled();
  });

  it('disconnect 注销 gateway relay 控制器 socket（带 socket 所有权判定）', async () => {
    const socket = await registerWithGateway({});
    socket._trigger('disconnect', 'transport close');
    await vi.waitFor(() => {
      expect(gatewayRelayService.unregisterControllerSocket).toHaveBeenCalledWith('ctrl123', socket);
    });
  });
});
