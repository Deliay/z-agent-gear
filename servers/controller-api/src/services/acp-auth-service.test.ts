import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
  applySessionAuthState: vi.fn(),
  readSessionAuthState: vi.fn(),
}));

import { publish } from '../middleware/publish.js';
import { getRedisClient } from '../middleware/redis.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';
import { applySessionAuthState, readSessionAuthState } from './acp-session-manager.js';
import {
  AcpAuthService,
  ACP_AUTH_RESULT_TTL_SECONDS,
  ACP_AUTH_PENDING_TTL_MS,
  CONTROLLER_OFFLINE_ERROR,
} from './acp-auth-service.js';

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn().mockResolvedValue(1),
}));

function createMockSocket() {
  return { emit: vi.fn() };
}

function createMockIO() {
  return {
    sockets: {
      sockets: new Map<string, ReturnType<typeof createMockSocket>>(),
    },
  };
}

const authMethods = [
  { id: 'env', kind: 'env_var', name: 'Environment', description: 'Set API key', url: null },
  { id: 'oauth', kind: 'agent', name: 'OAuth', description: null, url: 'https://example.com/auth' },
];

describe('AcpAuthService', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockIO: ReturnType<typeof createMockIO>;
  let mockRedisClient: {
    set: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockSocket = createMockSocket();
    mockIO = createMockIO();
    mockIO.sockets.sockets.set('socket-123', mockSocket);

    mockRedisClient = {
      set: vi.fn().mockResolvedValue('OK'),
      get: vi.fn().mockResolvedValue(null),
      del: vi.fn().mockResolvedValue(1),
    };
    vi.mocked(readSessionAuthState).mockResolvedValue({ authRequired: true, authMethods });
    vi.mocked(getRedisClient).mockReturnValue(mockRedisClient as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
      }),
    } as never);
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-123');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function publishedEvents(channel: string): Array<Record<string, unknown>> {
    return vi
      .mocked(publish)
      .mock.calls.filter(([ch]) => ch === channel)
      .map(([, payload]) => payload as Record<string, unknown>);
  }

  it('T-CAU1: acp:auth:required 上行落库 authRequired/authMethods 并发布 session:auth auth:required', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthRequired({ sessionId: 'sess-1', authMethods });

    expect(applySessionAuthState).toHaveBeenCalledWith('sess-1', {
      authRequired: true,
      authMethods,
    });
    const events = publishedEvents('session:auth');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      sessionId: 'sess-1',
      event: 'auth:required',
      authRequired: true,
      authMethods,
    });
  });

  it('T-CAD2: handleAuthenticate 转发 acp:authenticate 含 requestId/methodId/input', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthenticate({
      requestId: 'req-auth-1',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      methodId: 'env',
      input: { API_KEY: 'sk-secret' },
    });

    expect(sessionService.getSocketId).toHaveBeenCalledWith('key-1');
    expect(mockSocket.emit).toHaveBeenCalledWith('acp:authenticate', {
      requestId: 'req-auth-1',
      sessionId: 'sess-1',
      methodId: 'env',
      input: { API_KEY: 'sk-secret' },
      _meta: {},
    });
  });

  it('T-CAD2b: handleLogout 转发 acp:logout 含 requestId', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleLogout({ requestId: 'req-logout-1', sessionId: 'sess-1', controllerId: 'ctrl-1' });

    expect(mockSocket.emit).toHaveBeenCalledWith('acp:logout', {
      requestId: 'req-logout-1',
      sessionId: 'sess-1',
      _meta: {},
    });
  });

  it('T-CAD5: 控制器查不到/离线/socket 缺失写失败结果键不悬挂', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    // 控制器不存在
    vi.mocked(Controller.findById).mockReturnValueOnce({ lean: vi.fn().mockResolvedValue(null) } as never);
    await service.handleAuthenticate({
      requestId: 'req-a',
      sessionId: 'sess-1',
      controllerId: 'ctrl-missing',
      methodId: 'env',
    });
    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:authenticate:req-a',
      JSON.stringify({ success: false, error: CONTROLLER_OFFLINE_ERROR }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );

    // 控制器离线（无 socketId）
    vi.mocked(sessionService.getSocketId).mockResolvedValueOnce(null);
    await service.handleLogout({ requestId: 'req-b', sessionId: 'sess-1', controllerId: 'ctrl-1' });
    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:logout:req-b',
      JSON.stringify({ success: false, error: CONTROLLER_OFFLINE_ERROR }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );

    // socket 缺失
    mockIO.sockets.sockets.clear();
    await service.handleAuthenticate({
      requestId: 'req-c',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      methodId: 'env',
    });
    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:authenticate:req-c',
      JSON.stringify({ success: false, error: CONTROLLER_OFFLINE_ERROR }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );
    expect(mockSocket.emit).not.toHaveBeenCalled();
  });

  it('T-CAU3: authenticate result success → authRequired=false、写结果键、发布 auth:changed', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthenticateResult({
      requestId: 'req-auth-1',
      sessionId: 'sess-1',
      success: true,
    });

    expect(applySessionAuthState).toHaveBeenCalledWith('sess-1', { authRequired: false });
    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:authenticate:req-auth-1',
      JSON.stringify({ success: true }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );
    expect(publishedEvents('session:auth')[0]).toMatchObject({
      sessionId: 'sess-1',
      event: 'auth:changed',
      authRequired: false,
    });
  });

  it('T-CAU3b: authenticate result 失败 → 保持 authRequired=true 并带 error 发布 auth:changed', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthenticateResult({
      requestId: 'req-auth-2',
      sessionId: 'sess-1',
      success: false,
      error: 'bad credentials',
    });

    expect(applySessionAuthState).toHaveBeenCalledWith('sess-1', { authRequired: true });
    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:authenticate:req-auth-2',
      JSON.stringify({ success: false, error: 'bad credentials' }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );
    expect(publishedEvents('session:auth')[0]).toMatchObject({
      sessionId: 'sess-1',
      event: 'auth:changed',
      authRequired: true,
      error: 'bad credentials',
    });
  });

  it('T-CAU4: logout result success → authRequired=true（authMethods 保留）并发布 auth:required', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleLogoutResult({ requestId: 'req-logout-1', sessionId: 'sess-1', success: true });

    expect(applySessionAuthState).toHaveBeenCalledWith('sess-1', { authRequired: true });
    // authMethods 从未被清除（仅写 authRequired）
    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:logout:req-logout-1',
      JSON.stringify({ success: true }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );
    const events = publishedEvents('session:auth');
    expect(events[0]).toMatchObject({
      sessionId: 'sess-1',
      event: 'auth:required',
      authRequired: true,
      authMethods,
    });
  });

  it('T-CAU4b: logout result 失败 → 状态不变（当前 authRequired 原值）、发布 auth:changed 带 error', async () => {
    vi.mocked(readSessionAuthState).mockResolvedValue({ authRequired: false, authMethods });
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleLogoutResult({
      requestId: 'req-logout-2',
      sessionId: 'sess-1',
      success: false,
      error: 'logout failed',
    });

    expect(applySessionAuthState).not.toHaveBeenCalled();
    expect(publishedEvents('session:auth')[0]).toMatchObject({
      sessionId: 'sess-1',
      event: 'auth:changed',
      authRequired: false,
      error: 'logout failed',
    });
  });

  it('T-CAD4: 旧版 result 无 requestId 按 sessionId 兜底写最近 pending 键', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthenticate({
      requestId: 'req-legacy-1',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      methodId: 'env',
    });

    await service.handleAuthenticateResult({ sessionId: 'sess-1', success: true });

    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:authenticate:req-legacy-1',
      JSON.stringify({ success: true }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );
  });

  it('T-CAD4b: 旧版 result 无 requestId 且无 pending → 丢弃不写键、不发布', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthenticateResult({ sessionId: 'sess-unknown', success: true });

    expect(mockRedisClient.set).not.toHaveBeenCalled();
    expect(publishedEvents('session:auth')).toHaveLength(0);
  });

  it('T-CAD3: pending 表过期清理（60s）', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T00:00:00Z'));
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthenticate({
      requestId: 'req-expired',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      methodId: 'env',
    });

    vi.setSystemTime(new Date(Date.now() + ACP_AUTH_PENDING_TTL_MS + 1));
    await service.handleAuthenticateResult({ sessionId: 'sess-1', success: true });

    expect(mockRedisClient.set).not.toHaveBeenCalled();
  });

  it('T-CAD2c: result 回带 requestId 时不使用 pending 兜底', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthenticate({
      requestId: 'req-a',
      sessionId: 'sess-1',
      controllerId: 'ctrl-1',
      methodId: 'env',
    });
    await service.handleAuthenticateResult({ requestId: 'req-b', sessionId: 'sess-1', success: true });

    expect(mockRedisClient.set).toHaveBeenCalledWith(
      'acp:authenticate:req-b',
      JSON.stringify({ success: true }),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );
  });

  it('handleAuthRequired 忽略缺失 sessionId', async () => {
    const service = new AcpAuthService();
    service.start(mockIO as never);

    await service.handleAuthRequired({ sessionId: '', authMethods });

    expect(applySessionAuthState).not.toHaveBeenCalled();
    expect(publishedEvents('session:auth')).toHaveLength(0);
  });
});
