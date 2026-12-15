import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PtyRelay,
  PTY_MAX_CHUNK_BYTES,
  type PtyTokenClaims,
} from './pty-relay.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/resource-scope-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  pty: {
    tokenClaimsLegacy: Record<string, unknown>;
    tokenClaimsWithScope: Record<string, unknown>;
    openLegacy: Record<string, unknown>;
    openWithScope: Record<string, unknown>;
  };
};

const CLAIMS: PtyTokenClaims = {
  userId: 'user-1',
  tenantId: 'tenant-1',
  workspaceId: 'workspace-1',
  sessionId: 'session-1',
  controllerId: 'controller-1',
  cwd: '/repo/.worktrees/feat',
  ptyId: 'session-1:pty-1',
};

function createFakeSocket(id = 'browser-1', token?: string) {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const conn = { transport: { socket: { _socket: { writableLength: 0 } } } };
  return {
    id,
    conn,
    handshake: { auth: token ? { token } : {} },
    data: {} as Record<string, unknown>,
    emit: vi.fn(),
    disconnect: vi.fn(),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler);
    }),
    _trigger: (event: string, payload?: unknown) => handlers.get(event)?.(payload),
    _setWriteBuffer(bytes: number) {
      conn.transport.socket._socket.writableLength = bytes;
    },
  };
}

function createFakeControllerSocket(id = 'controller-socket-1') {
  return {
    id,
    data: {} as Record<string, unknown>,
    emit: vi.fn(),
    disconnect: vi.fn(),
  };
}

function createHarness() {
  let connectionHandler: ((socket: unknown) => void) | undefined;
  const middleware: Array<(socket: unknown, next: (err?: Error) => void) => void> = [];
  const nsp = {
    name: '/pty',
    use: vi.fn((fn: (socket: unknown, next: (err?: Error) => void) => void) => {
      middleware.push(fn);
    }),
    on: vi.fn((event: string, handler: (socket: unknown) => void) => {
      if (event === 'connection') connectionHandler = handler;
    }),
  };
  const io = { of: vi.fn(() => nsp) };
  const redis = { getdel: vi.fn() };
  const testLog = createTestLogger('pty');
  const relay = new PtyRelay(io as never, {
    redis: redis as never,
    logger: testLog.logger,
    now: () => 1_000_000,
  });
  relay.setupNamespace();
  const controllerSocket = createFakeControllerSocket();
  relay.registerControllerSocket(CLAIMS.controllerId, controllerSocket as never);

  const authenticate = (socket: ReturnType<typeof createFakeSocket>) =>
    new Promise<Error | undefined>((resolve) => {
      middleware[0](socket, (err?: Error) => resolve(err));
    });
  const connect = (socket: ReturnType<typeof createFakeSocket>) => {
    connectionHandler?.(socket);
  };
  return { relay, redis, testLog, controllerSocket, authenticate, connect };
}

describe('pty-relay（T-PTYC）', () => {
  let h: ReturnType<typeof createHarness>;

  beforeEach(() => {
    h = createHarness();
  });

  it('T-PTYC1: 缺失/伪造/过期/复用统一 TOKEN_INVALID，日志按 reason 分区', async () => {
    const missing = createFakeSocket('b1');
    await expect(h.authenticate(missing)).resolves.toMatchObject({ message: 'TOKEN_INVALID' });
    expect(missing.data.pty).toBeUndefined();

    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const ok = createFakeSocket('b2', 'token-ok');
    await expect(h.authenticate(ok)).resolves.toBeUndefined();
    expect(ok.data.pty).toEqual(CLAIMS);

    h.redis.getdel.mockResolvedValueOnce(null);
    const reused = createFakeSocket('b3', 'token-used');
    await expect(h.authenticate(reused)).resolves.toMatchObject({ message: 'TOKEN_INVALID' });

    const reasons = h.testLog.records
      .filter((record) => record.event === 'token_rejected')
      .map((record) => record.reason);
    expect(reasons).toEqual(['missing', 'not_found_or_consumed']);
  });

  it('T-PTYC1b: 损坏 claims 统一 TOKEN_INVALID', async () => {
    h.redis.getdel.mockResolvedValueOnce('{not-json');
    const socket = createFakeSocket('b1', 'bad');
    await expect(h.authenticate(socket)).resolves.toMatchObject({ message: 'TOKEN_INVALID' });
    expect(h.testLog.records.some((record) => record.reason === 'invalid_claims')).toBe(true);
  });

  it('T-PTYC1c: 篡改 sessionId 与 ptyId 不自洽统一 TOKEN_INVALID', async () => {
    h.redis.getdel.mockResolvedValueOnce(
      JSON.stringify({ ...CLAIMS, sessionId: 'other-session' }),
    );
    const socket = createFakeSocket('b1', 'tampered');
    await expect(h.authenticate(socket)).resolves.toMatchObject({ message: 'TOKEN_INVALID' });
    expect(socket.data.pty).toBeUndefined();
  });

  it('T-PTYC2: pty:open 异 ptyId 拒绝 SESSION_MISMATCH 并断开，控制器零收到', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);

    socket._trigger('pty:open', { ptyId: 'session-1:other', cols: 120, rows: 40 });

    expect(socket.emit).toHaveBeenCalledWith('pty:error', {
      ptyId: CLAIMS.ptyId,
      code: 'SESSION_MISMATCH',
      message: 'SESSION_MISMATCH',
    });
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(h.controllerSocket.emit).not.toHaveBeenCalled();
  });

  it('T-PTYC2b: 连接内异 ptyId 事件幂等 PTY_NOT_FOUND 且不断连', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);

    socket._trigger('pty:data', { ptyId: 'session-1:other', data: Buffer.from('x').toString('base64') });

    expect(socket.emit).toHaveBeenCalledWith('pty:error', {
      ptyId: CLAIMS.ptyId,
      code: 'PTY_NOT_FOUND',
      message: 'PTY_NOT_FOUND',
    });
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('T-PTYC3: open→started→data 中继保真，cwd 使用令牌锁定值', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);

    socket._trigger('pty:open', { ptyId: CLAIMS.ptyId, cols: 120, rows: 40 });
    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:open', {
      ptyId: CLAIMS.ptyId,
      sessionId: CLAIMS.sessionId,
      cwd: CLAIMS.cwd,
      cols: 120,
      rows: 40,
    });

    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:started', {
      ptyId: CLAIMS.ptyId,
      shell: '/bin/bash',
      cwd: CLAIMS.cwd,
      cols: 120,
      rows: 40,
    });
    expect(socket.emit).toHaveBeenCalledWith('pty:started', {
      ptyId: CLAIMS.ptyId,
      shell: '/bin/bash',
      cwd: CLAIMS.cwd,
      cols: 120,
      rows: 40,
    });

    const chunk = Buffer.from('你好 ANSI \u001b[31m', 'utf8').toString('base64');
    socket._trigger('pty:data', { ptyId: CLAIMS.ptyId, data: chunk });
    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:data', {
      ptyId: CLAIMS.ptyId,
      data: chunk,
    });
  });

  it('T-PTYC3b: resize 越界钳制 5..500 / 5..300', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);

    socket._trigger('pty:resize', { ptyId: CLAIMS.ptyId, cols: 5000, rows: 0 });
    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:resize', {
      ptyId: CLAIMS.ptyId,
      cols: 500,
      rows: 5,
    });
    socket._trigger('pty:resize', { ptyId: CLAIMS.ptyId, cols: 3, rows: 400 });
    expect(h.controllerSocket.emit).toHaveBeenLastCalledWith('pty:resize', {
      ptyId: CLAIMS.ptyId,
      cols: 5,
      rows: 300,
    });
  });

  it('T-PTYC4: 输入超速与单块超限 RATE_LIMITED 且不透传', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);

    const oversized = Buffer.alloc(PTY_MAX_CHUNK_BYTES + 1).toString('base64');
    socket._trigger('pty:data', { ptyId: CLAIMS.ptyId, data: oversized });
    expect(socket.emit).toHaveBeenCalledWith('pty:error', {
      ptyId: CLAIMS.ptyId,
      code: 'RATE_LIMITED',
      message: 'RATE_LIMITED',
    });
    expect(h.controllerSocket.emit).not.toHaveBeenCalledWith('pty:data', expect.anything());
  });

  it('T-PTYC4b: 输出写缓冲 >256KiB 丢弃并只提示一次 OUTPUT_DROPPED，低水位恢复且连接不断', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);
    socket._trigger('pty:open', { ptyId: CLAIMS.ptyId, cols: 120, rows: 40 });
    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:started', {
      ptyId: CLAIMS.ptyId,
      shell: '/bin/bash',
      cwd: CLAIMS.cwd,
      cols: 120,
      rows: 40,
    });
    const dataCalls = () =>
      socket.emit.mock.calls.filter((call: unknown[]) => call[0] === 'pty:data');
    const errorCalls = (code: string) =>
      socket.emit.mock.calls.filter(
        (call: unknown[]) => call[0] === 'pty:error' && (call[1] as { code?: string }).code === code,
      );

    const chunk = Buffer.alloc(1024, 0x61).toString('base64');
    socket._setWriteBuffer(260 * 1024);
    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:data', { ptyId: CLAIMS.ptyId, data: chunk });
    expect(errorCalls('OUTPUT_DROPPED')).toHaveLength(1);
    expect(dataCalls()).toHaveLength(0);

    // 仍处高水位：只提示一次、持续丢弃
    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:data', { ptyId: CLAIMS.ptyId, data: chunk });
    expect(errorCalls('OUTPUT_DROPPED')).toHaveLength(1);
    expect(dataCalls()).toHaveLength(0);

    // 低水位恢复：重新转发；再次升高时重新提示
    socket._setWriteBuffer(64 * 1024);
    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:data', { ptyId: CLAIMS.ptyId, data: chunk });
    expect(dataCalls()).toHaveLength(1);
    socket._setWriteBuffer(260 * 1024);
    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:data', { ptyId: CLAIMS.ptyId, data: chunk });
    expect(errorCalls('OUTPUT_DROPPED')).toHaveLength(2);
    expect(socket.disconnect).not.toHaveBeenCalled();
  });

  it('T-PTYC5: close/会话 ended/控制器断连清理 + 审计零击键零令牌', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token-secret-value');
    await h.authenticate(socket);
    h.connect(socket);
    socket._trigger('pty:open', { ptyId: CLAIMS.ptyId, cols: 120, rows: 40 });
    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:started', {
      ptyId: CLAIMS.ptyId,
      shell: '/bin/bash',
      cwd: CLAIMS.cwd,
      cols: 120,
      rows: 40,
    });

    const secretKeystroke = Buffer.from('rm -rf /tmp/secret').toString('base64');
    socket._trigger('pty:data', { ptyId: CLAIMS.ptyId, data: secretKeystroke });
    socket._trigger('pty:close', { ptyId: CLAIMS.ptyId });
    h.relay.handleControllerEvent(CLAIMS.controllerId, 'pty:exit', {
      ptyId: CLAIMS.ptyId,
      exitCode: 0,
      signal: null,
    });

    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:close', { ptyId: CLAIMS.ptyId });
    const audits = h.testLog.records.filter((record) => record.component === 'audit');
    expect(audits.map((record) => record.action)).toEqual(['pty.opened', 'pty.closed']);
    expect(audits[1].durationMs).toBe(0);
    const serialized = JSON.stringify(h.testLog.records);
    expect(serialized).not.toContain('token-secret-value');
    expect(serialized).not.toContain('rm -rf /tmp/secret');
    expect(serialized).not.toContain(secretKeystroke);
  });

  it('T-PTYC5b: 会话 ended 批量发 pty:exit(reason=session_ended) 并断开', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);
    socket._trigger('pty:open', { ptyId: CLAIMS.ptyId, cols: 120, rows: 40 });

    h.relay.handleSessionEnded(CLAIMS.sessionId);

    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:close', { ptyId: CLAIMS.ptyId });
    expect(socket.emit).toHaveBeenCalledWith('pty:exit', {
      ptyId: CLAIMS.ptyId,
      exitCode: null,
      signal: null,
      reason: 'session_ended',
    });
    expect(socket.disconnect).toHaveBeenCalledWith(true);
  });

  it('T-PTYC5c: 控制器断连全部绑定收 exit(reason=controller_disconnected)', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    const socket = createFakeSocket('b1', 'token');
    await h.authenticate(socket);
    h.connect(socket);
    socket._trigger('pty:open', { ptyId: CLAIMS.ptyId, cols: 120, rows: 40 });

    h.relay.handleControllerDisconnect(h.controllerSocket.id);

    expect(socket.emit).toHaveBeenCalledWith('pty:exit', {
      ptyId: CLAIMS.ptyId,
      exitCode: null,
      signal: null,
      reason: 'controller_disconnected',
    });
  });
});

describe('pty-relay resourceScopeId claims 与透传（T-WFRS-CTL4）', () => {
  let h: ReturnType<typeof createHarness>;

  beforeEach(() => {
    h = createHarness();
  });

  it('旧格式 claims 无 resourceScopeId 可解析，pty:open 不带 resourceScopeId（兼容旧客户端）', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(fixture.pty.tokenClaimsLegacy));
    const socket = createFakeSocket('b1', 'token');
    await expect(h.authenticate(socket)).resolves.toBeUndefined();
    expect(socket.data.pty).toEqual(fixture.pty.tokenClaimsLegacy);

    h.connect(socket);
    socket._trigger('pty:open', { ptyId: 'session-1:pty-1', cols: 120, rows: 40 });
    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:open', fixture.pty.openLegacy);
  });

  it('新格式 claims 带 string resourceScopeId 透传到 pty:open', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(fixture.pty.tokenClaimsWithScope));
    const socket = createFakeSocket('b1', 'token');
    await expect(h.authenticate(socket)).resolves.toBeUndefined();
    expect(socket.data.pty).toEqual(fixture.pty.tokenClaimsWithScope);

    h.connect(socket);
    socket._trigger('pty:open', { ptyId: 'session-1:pty-1', cols: 120, rows: 40 });
    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:open', fixture.pty.openWithScope);
  });

  it('claims.resourceScopeId 存在但非 string 视为非法 claims（统一 TOKEN_INVALID）', async () => {
    for (const invalid of [123, null, { id: fixture.pty.tokenClaimsWithScope.resourceScopeId }, true]) {
      h.redis.getdel.mockResolvedValueOnce(JSON.stringify({
        ...fixture.pty.tokenClaimsLegacy,
        resourceScopeId: invalid,
      }));
      const socket = createFakeSocket('b1', 'token');
      await expect(h.authenticate(socket)).resolves.toMatchObject({ message: 'TOKEN_INVALID' });
      expect(socket.data.pty).toBeUndefined();
    }
  });

  it('claims.resourceScopeId 为空字符串时解析成功但 pty:open 不携带', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify({
      ...fixture.pty.tokenClaimsLegacy,
      resourceScopeId: '',
    }));
    const socket = createFakeSocket('b1', 'token');
    await expect(h.authenticate(socket)).resolves.toBeUndefined();
    h.connect(socket);
    socket._trigger('pty:open', { ptyId: 'session-1:pty-1', cols: 120, rows: 40 });
    expect(h.controllerSocket.emit).toHaveBeenCalledWith('pty:open', fixture.pty.openLegacy);
  });
});
