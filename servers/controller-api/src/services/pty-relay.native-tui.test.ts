import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({
  session: { findById: vi.fn() },
  onTerminated: vi.fn(),
  onControllerOffline: vi.fn(),
  redis: { getdel: vi.fn(), get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));
vi.mock('../models/session.js', () => ({ Session: h.session }));
vi.mock('./cli-hook-status-service.js', () => ({ cliHookStatusService: { onPtyTerminated: h.onTerminated, onCliStartFailed: vi.fn(), onCliStartSuccess: vi.fn(), onCliStopped: vi.fn(), onControllerOffline: h.onControllerOffline } }));
vi.mock('../middleware/redis.js', () => ({ getRedisClient: () => h.redis }));
vi.mock('../middleware/publish.js', () => ({ publish: vi.fn(async () => 1) }));
vi.mock('../observability/logger.js', () => ({ logger: { child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) } }));
import { PtyRelay } from './pty-relay.js';


function lean(v: unknown) {
  const p: any = Promise.resolve(v);
  p.select = () => ({ lean: async () => v });
  p.lean = async () => v;
  return p;
}
function makeRelay(now: () => number = () => 1_000_000) {
  let connectionHandler: ((socket: any) => void) | undefined;
  const middleware: any[] = [];
  const nsp = { name: '/pty', use: vi.fn((fn: any) => middleware.push(fn)), on: vi.fn((e: string, handler: any) => { if (e === 'connection') connectionHandler = handler; }) };
  const relay = new PtyRelay({ of: vi.fn(() => nsp) } as never, { redis: h.redis as never, logger: { info() {}, warn() {}, error() {}, debug() {} } as never, now });
  relay.setupNamespace();
  return { relay, middleware, connect: (s: any) => connectionHandler?.(s) };
}
function fakeSocket(id = 'b1', token?: string) {
  const handlers = new Map<string, Function>();
  return {
    id, conn: { transport: { socket: { _socket: { writableLength: 0 } } } },
    handshake: { auth: token ? { token } : {} }, data: {} as Record<string, unknown>,
    emit: vi.fn(), disconnect: vi.fn(), on: vi.fn((e: string, cb: Function) => handlers.set(e, cb)),
    trigger: (e: string, p?: unknown) => handlers.get(e)?.(p),
  };
}

describe('pty-relay 原生 TUI 返工修复', () => {
  beforeEach(() => { vi.clearAllMocks(); Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true }); });
  it('无浏览器 binding 的 PTY_CLI pty:exit 仍收敛 onPtyTerminated 并清 bind', async () => {
    h.session.findById.mockReturnValue(lean({ controllerId: 'ctrl-1', protocolMode: 'PTY_CLI', activePtyId: 'sess1:p1' }));
    const { relay } = makeRelay();
    relay.handleControllerEvent('ctrl-1', 'pty:exit', { ptyId: 'sess1:p1', exitCode: 0, reason: 'cli_exit' });
    await new Promise((r) => setTimeout(r, 0));
    expect(h.onTerminated).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess1', ptyId: 'sess1:p1', reason: 'cli_exit' }));
    expect(h.redis.del).toHaveBeenCalledWith('pty:bind:sess1:p1');
  });
  it('TUI_ATTACH 旧令牌在握手阶段被拒且不写 pty:bind', async () => {
    h.redis.getdel.mockResolvedValue(JSON.stringify({
      userId: 'u', tenantId: 't', workspaceId: 'w', sessionId: 'sess1', controllerId: 'ctrl-1', cwd: '/repo', ptyId: 'sess1:p1',
      launchMode: 'TUI_ATTACH', takeoverPtyId: 'sess1:p1',
    }));
    h.session.findById.mockReturnValue(lean({ terminalTakeoverActive: false, terminalTakeoverPtyId: null, controllerId: 'ctrl-1' }));
    const { middleware } = makeRelay();
    const socket = fakeSocket('b1', 'tok');
    const err = await new Promise<Error | undefined>((resolve) => middleware[0](socket, (e?: Error) => resolve(e)));
    expect(err?.message).toBe('TAKEOVER_NOT_ACTIVE');
    expect(h.redis.set).not.toHaveBeenCalled();
  });
  it('DB readyState=0 时 TUI_ATTACH/PTY_CLI 握手 fail-closed 且不写 bind', async () => {
    Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });
    const tui = { userId: 'u', tenantId: 't', workspaceId: 'w', sessionId: 'sess1', controllerId: 'ctrl-1', cwd: '/repo', ptyId: 'sess1:p1', launchMode: 'TUI_ATTACH', takeoverPtyId: 'sess1:p1' };
    h.redis.getdel.mockResolvedValue(JSON.stringify(tui));
    const { middleware } = makeRelay();
    const s1 = fakeSocket('b1', 'tok');
    const err1 = await new Promise<Error | undefined>((resolve) => middleware[0](s1, (e?: Error) => resolve(e)));
    expect(err1?.message).toBe('TAKEOVER_NOT_ACTIVE');
    h.redis.getdel.mockResolvedValue(JSON.stringify({ ...tui, launchMode: 'PTY_CLI', takeoverPtyId: undefined }));
    const s2 = fakeSocket('b2', 'tok');
    const err2 = await new Promise<Error | undefined>((resolve) => middleware[0](s2, (e?: Error) => resolve(e)));
    expect(err2?.message).toBe('CLI_SESSION_NOT_RUNNING');
    expect(h.redis.set).not.toHaveBeenCalled();
  });

  it('握手成功但控制器离线 pty:open 走 rejectOpen：报 SPAWN_FAILED、断开、清 bind、不下发 pty:open 且后续 data/resize 不转发', async () => {
    const { relay, middleware, connect } = makeRelay();
    h.redis.getdel.mockResolvedValue(JSON.stringify({ userId: 'u', tenantId: 't', workspaceId: 'w', sessionId: 'sess1', controllerId: 'ctrl-1', cwd: '/repo', ptyId: 'sess1:p1', launchMode: 'PTY_CLI' }));
    h.session.findById.mockReturnValue(lean({ terminalTakeoverActive: false, controllerId: 'ctrl-1', protocolMode: 'PTY_CLI', status: 'idling', activePtyId: 'sess1:p1' }));
    const socket = fakeSocket('b1', 'tok');
    const err = await new Promise<Error | undefined>((resolve) => middleware[0](socket, (e?: Error) => resolve(e)));
    expect(err).toBeUndefined();
    const ctrl = { id: 'cs1', emit: vi.fn(), disconnect: vi.fn(), data: {} };
    relay.registerControllerSocket('ctrl-1', ctrl as never);
    relay.unregisterControllerSocket('ctrl-1');
    h.redis.set.mockClear();
    connect(socket);
    socket.trigger('pty:open', { ptyId: 'sess1:p1', cols: 80, rows: 24 });
    await new Promise((r) => setTimeout(r, 10));
    expect(socket.emit).toHaveBeenCalledWith('pty:error', expect.objectContaining({ code: 'SPAWN_FAILED' }));
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(h.redis.del).toHaveBeenCalledWith('pty:bind:sess1:p1');
    expect(ctrl.emit).not.toHaveBeenCalledWith('pty:open', expect.anything());
    expect(ctrl.emit).not.toHaveBeenCalled();
    expect(h.redis.set).not.toHaveBeenCalled();
    socket.trigger('pty:data', { ptyId: 'sess1:p1', data: 'aGVsbG8=' });
    socket.trigger('pty:resize', { ptyId: 'sess1:p1', cols: 100, rows: 40 });
    await new Promise((r) => setTimeout(r, 0));
    expect(ctrl.emit).not.toHaveBeenCalledWith('pty:data', expect.anything());
    expect(ctrl.emit).not.toHaveBeenCalledWith('pty:resize', expect.anything());
  });

  it('握手后会话转 disconnected / activePtyId 不匹配时 pty:open rejectOpen 且不写 bind/不转发', async () => {
    const { relay, middleware, connect } = makeRelay();
    const claims = { userId: 'u', tenantId: 't', workspaceId: 'w', sessionId: 'sess1', controllerId: 'ctrl-1', cwd: '/repo', ptyId: 'sess1:p1', launchMode: 'PTY_CLI' };
    h.redis.getdel.mockResolvedValue(JSON.stringify(claims));
    h.session.findById.mockReturnValue(lean({ controllerId: 'ctrl-1', protocolMode: 'PTY_CLI', status: 'idling', activePtyId: 'sess1:p1' }));
    const socket = fakeSocket('b1', 'tok');
    const err = await new Promise<Error | undefined>((resolve) => middleware[0](socket, (e?: Error) => resolve(e)));
    expect(err).toBeUndefined();
    connect(socket);
    const ctrl = { id: 'cs1', emit: vi.fn(), disconnect: vi.fn(), data: {} };
    relay.registerControllerSocket('ctrl-1', ctrl as never);
    h.session.findById.mockReturnValue(lean({ controllerId: 'ctrl-1', protocolMode: 'PTY_CLI', status: 'disconnected', activePtyId: 'sess1:p1' }));
    socket.trigger('pty:open', { ptyId: 'sess1:p1', cols: 80, rows: 24 });
    await new Promise((r) => setTimeout(r, 10));
    expect(socket.emit).toHaveBeenCalledWith('pty:error', expect.objectContaining({ code: 'CLI_SESSION_NOT_RUNNING' }));
    expect(socket.disconnect).toHaveBeenCalledWith(true);
    expect(h.redis.set).toHaveBeenCalledTimes(1); // only handshake writeBind, no second write after reject
    expect(ctrl.emit).not.toHaveBeenCalledWith('pty:open', expect.anything());
    socket.trigger('pty:data', { ptyId: 'sess1:p1', data: 'eA==' });
    socket.trigger('pty:resize', { ptyId: 'sess1:p1', cols: 80, rows: 24 });
    expect(ctrl.emit).not.toHaveBeenCalledWith('pty:data', expect.anything());
    expect(ctrl.emit).not.toHaveBeenCalledWith('pty:resize', expect.anything());
    expect(h.redis.del).toHaveBeenCalledWith('pty:bind:sess1:p1');
  });

  it('共享 fixture ptyClose 服务端命令向量驱动 handleServerClose，且 PTY_CLI pendingClose 不发 session:takeover', async () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
    const publishMock = vi.mocked((await import('../middleware/publish.js')).publish);
    const { relay } = makeRelay();
    const ctrl = { id: 'cs1', emit: vi.fn(), disconnect: vi.fn(), data: {} };
    relay.registerControllerSocket(fixture.ptyClose.serverCloseCommand.controllerId, ctrl as never);
    relay.handleServerClose(fixture.ptyClose.serverCloseCommand);
    expect(ctrl.emit).toHaveBeenCalledWith('pty:close', expect.objectContaining({
      ptyId: fixture.ptyClose.serverCloseCommand.ptyId,
      launchMode: 'TUI_ATTACH',
      ackIfMissing: true,
    }));
    publishMock.mockClear();
    const cliPtyId = 'session_1:22222222-2222-4222-8222-222222222222';
    relay.handleServerClose({ ...fixture.ptyClose.serverCloseCommand, ptyId: cliPtyId, launchMode: 'PTY_CLI' });
    h.session.findById.mockReturnValue(lean({ controllerId: fixture.ptyClose.serverCloseCommand.controllerId, protocolMode: 'PTY_CLI', activePtyId: cliPtyId }));
    relay.handleControllerEvent(fixture.ptyClose.serverCloseCommand.controllerId, 'pty:exit', { ptyId: cliPtyId, exitCode: 0, reason: 'cli_exit' });
    await new Promise((r) => setTimeout(r, 0));
    expect(publishMock).not.toHaveBeenCalled();
    expect(fixture.cliStop.result.requestId).toBe(fixture.cliStop.command.requestId);
  });

  it('handleControllerOffline 对无 binding PTY_CLI 会话调用 onControllerOffline 收敛并清 bind', async () => {
    (h.session as Record<string, unknown>).find = vi.fn(() => ({ select: () => ({ lean: async () => [{ activePtyId: 's1:p1' }] }) }));
    h.onControllerOffline.mockResolvedValue(1);
    const { relay } = makeRelay();
    await relay.handleControllerOffline('ctrl-1');
    expect(h.onControllerOffline).toHaveBeenCalledWith('ctrl-1');
    expect(h.redis.del).toHaveBeenCalledWith('pty:bind:s1:p1');
  });

  it('handleControllerDisconnect 对无 binding PTY_CLI 会话同样触发 onControllerOffline 收敛', async () => {
    (h.session as Record<string, unknown>).find = vi.fn(() => ({ select: () => ({ lean: async () => [{ activePtyId: 's2:p2' }] }) }));
    h.onControllerOffline.mockResolvedValue(1);
    const { relay } = makeRelay();
    relay.handleControllerDisconnect('sock-1', 'ctrl-2');
    await new Promise((r) => setTimeout(r, 0));
    expect(h.onControllerOffline).toHaveBeenCalledWith('ctrl-2');
    expect(h.redis.del).toHaveBeenCalledWith('pty:bind:s2:p2');
  });

  it('TUI_ATTACH 浏览器断开登记 serverCloseRequest，后续无 binding pty:exit 发布 session:takeover', async () => {
    const { relay, middleware, connect } = makeRelay();
    const publishMock = vi.mocked((await import('../middleware/publish.js')).publish);
    const socket = fakeSocket('b2', 'tok');
    const claims = { userId: 'u', tenantId: 't', workspaceId: 'w', sessionId: 'sess1', controllerId: 'ctrl-1', cwd: '/repo', ptyId: 'sess1:p1', launchMode: 'TUI_ATTACH', takeoverPtyId: 'sess1:p1' };
    h.redis.getdel.mockResolvedValue(JSON.stringify(claims));
    h.session.findById.mockReturnValue(lean({ terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess1:p1', controllerId: 'ctrl-1' }));
    const err = await new Promise<Error | undefined>((resolve) => middleware[0](socket, (e?: Error) => resolve(e)));
    expect(err).toBeUndefined();
    connect(socket);
    const ctrl = { id: 'cs1', emit: vi.fn(), disconnect: vi.fn(), data: {} };
    relay.registerControllerSocket('ctrl-1', ctrl as never);
    socket.trigger('disconnect');
    expect(ctrl.emit).toHaveBeenCalledWith('pty:close', expect.objectContaining({ ptyId: 'sess1:p1', launchMode: 'TUI_ATTACH', ackIfMissing: true }));
    relay.handleControllerEvent('ctrl-1', 'pty:exit', { ptyId: 'sess1:p1', launchMode: 'TUI_ATTACH', reason: 'client_disconnected' });
    expect(publishMock).toHaveBeenCalledWith('session:takeover', expect.objectContaining({ event: 'pty_exit', ptyId: 'sess1:p1', reason: 'client_disconnected' }));
  });

  it('共享 fixture ptyBind 字段驱动握手 writeBind 载荷/TTL/字段完整', async () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
    const bind = fixture.ptyBind;
    h.redis.getdel.mockResolvedValue(JSON.stringify({
      userId: bind.userId, tenantId: bind.tenantId, workspaceId: 'w1', sessionId: bind.sessionId,
      controllerId: bind.controllerId, cwd: '/repo', ptyId: bind.ptyId, launchMode: bind.launchMode,
    }));
    h.session.findById.mockReturnValue(lean({ controllerId: bind.controllerId, protocolMode: 'PTY_CLI', status: 'idling', activePtyId: bind.ptyId }));
    const { middleware } = makeRelay(() => Date.parse(bind.updatedAt));
    const socket = fakeSocket(bind.socketId, 'tok');
    const err = await new Promise<Error | undefined>((resolve) => middleware[0](socket, (e?: Error) => resolve(e)));
    expect(err).toBeUndefined();
    expect(h.redis.set).toHaveBeenCalledWith(`pty:bind:${bind.ptyId}`, expect.any(String), 'EX', expect.any(Number));
    const written = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(written).toEqual({
      ptyId: bind.ptyId, sessionId: bind.sessionId, controllerId: bind.controllerId,
      launchMode: bind.launchMode, attach: true, userId: bind.userId, tenantId: bind.tenantId,
      socketId: bind.socketId, attachedAt: bind.attachedAt, updatedAt: bind.updatedAt,
    });
    expect(h.redis.set.mock.calls[0]![3]).toBeGreaterThan(0);
  });

  it('共享 fixture sessionTakeover ptyStarted/ptyExit/ptyError 与 cliStop.result 真实消费', async () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
    // ptyStarted: TUI_ATTACH binding 转发浏览器
    {
      const started = fixture.sessionTakeover.ptyStarted;
      const claims = { userId: 'u', tenantId: 't', workspaceId: 'w', sessionId: started.sessionId, controllerId: 'ctrl-fixture', cwd: '/repo', ptyId: started.ptyId, launchMode: 'TUI_ATTACH', takeoverPtyId: started.ptyId };
      h.redis.getdel.mockResolvedValue(JSON.stringify(claims));
      h.session.findById.mockReturnValue(lean({ controllerId: 'ctrl-fixture', terminalTakeoverActive: true, terminalTakeoverPtyId: started.ptyId }));
      const { relay, middleware, connect } = makeRelay();
      const socket = fakeSocket('b-fixture', 'tok');
      const err = await new Promise<Error | undefined>((resolve) => middleware[0](socket, (e?: Error) => resolve(e)));
      expect(err).toBeUndefined();
      connect(socket);
      relay.registerControllerSocket('ctrl-fixture', { id: 'cs', emit: vi.fn(), disconnect: vi.fn(), data: {} } as never);
      relay.handleControllerEvent('ctrl-fixture', 'pty:started', {
        ...started, shell: '/bin/bash', cwd: '/repo', cols: 120, rows: 30, attached: true, replayBytes: 8,
      });
      expect(socket.emit).toHaveBeenCalledWith('pty:started', expect.objectContaining({
        ptyId: started.ptyId, launchMode: 'TUI_ATTACH', attached: true, replayBytes: 8, cols: 120, rows: 30,
      }));
    }
    // ptyExit / ptyError / cliStop.result 无 binding PTY_CLI 收敛
    for (const [event, payload, expectedError] of [
      ['pty:exit', fixture.sessionTakeover.ptyExit, null],
      ['pty_error', fixture.sessionTakeover.ptyError, fixture.sessionTakeover.ptyError.code],
      ['pty:exit', { ...fixture.cliStop.result, sessionId: fixture.cliStop.command.sessionId }, null],
    ] as const) {
      h.onTerminated.mockClear(); h.redis.del.mockClear();
      const ptyId = (payload as any).ptyId;
      const sessionId = ptyId.slice(0, ptyId.lastIndexOf(':'));
      h.session.findById.mockReturnValue(lean({ controllerId: 'ctrl-fixture', protocolMode: 'PTY_CLI', activePtyId: ptyId }));
      const { relay } = makeRelay();
      relay.handleControllerEvent('ctrl-fixture', event, {
        ptyId, ...(payload as any), ...(event === 'pty_error' ? { code: fixture.sessionTakeover.ptyError.code, message: fixture.sessionTakeover.ptyError.message } : {}),
      });
      await new Promise((r) => setTimeout(r, 0));
      expect(h.onTerminated).toHaveBeenCalledWith(expect.objectContaining({
        sessionId, ptyId,
        reason: (payload as any).reason ?? null,
        error: expectedError,
      }));
      expect(h.redis.del).toHaveBeenCalledWith(`pty:bind:${ptyId}`);
    }
  });

  it('共享 fixture ptyClose serverCloseCommand/gearClose/missingExit：serverCloseRequests 写入、确认清理、迟到与过期语义', async () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
    const publishMock = vi.mocked((await import('../middleware/publish.js')).publish);
    let clock = 1_000_000;
    const { relay } = makeRelay(() => clock);
    const ctrl = { id: 'cs1', emit: vi.fn(), disconnect: vi.fn(), data: {} };
    relay.registerControllerSocket(fixture.ptyClose.serverCloseCommand.controllerId, ctrl as never);
    relay.handleServerClose(fixture.ptyClose.serverCloseCommand);
    expect(ctrl.emit).toHaveBeenCalledWith('pty:close', expect.objectContaining({
      ptyId: fixture.ptyClose.serverCloseCommand.ptyId,
      launchMode: fixture.ptyClose.serverCloseCommand.launchMode,
      ackIfMissing: true,
      reason: fixture.ptyClose.serverCloseCommand.reason,
    }));
    expect((relay as any).serverCloseRequests.size).toBe(1);
    relay.handleControllerEvent(fixture.ptyClose.serverCloseCommand.controllerId, 'pty:exit', {
      ...fixture.ptyClose.missingExit, sessionId: fixture.ptyClose.serverCloseCommand.sessionId,
    });
    expect(publishMock).toHaveBeenCalledWith('session:takeover', expect.objectContaining({
      sessionId: fixture.ptyClose.serverCloseCommand.sessionId,
      ptyId: fixture.ptyClose.serverCloseCommand.ptyId,
      event: 'pty_exit',
      reason: fixture.ptyClose.missingExit.reason,
      exitCode: null,
      signal: null,
    }));
    expect((relay as any).serverCloseRequests.size).toBe(0);
    publishMock.mockClear();
    relay.handleControllerEvent(fixture.ptyClose.serverCloseCommand.controllerId, 'pty:exit', {
      ...fixture.ptyClose.missingExit, sessionId: fixture.ptyClose.serverCloseCommand.sessionId,
    });
    expect(publishMock).not.toHaveBeenCalled();

    // gearClose 字段合并场景
    ctrl.emit.mockClear();
    relay.handleServerClose({ ...fixture.ptyClose.serverCloseCommand, ...fixture.ptyClose.gearClose, sessionId: fixture.ptyClose.serverCloseCommand.sessionId });
    expect(ctrl.emit).toHaveBeenCalledWith('pty:close', expect.objectContaining({
      ptyId: fixture.ptyClose.gearClose.ptyId,
      launchMode: fixture.ptyClose.gearClose.launchMode,
      ackIfMissing: fixture.ptyClose.gearClose.ackIfMissing,
    }));
    // 过期：30s 后确认事件不发布且清理条目
    publishMock.mockClear();
    clock += 30_001;
    relay.handleControllerEvent(fixture.ptyClose.serverCloseCommand.controllerId, 'pty:exit', {
      ...fixture.ptyClose.missingExit, sessionId: fixture.ptyClose.serverCloseCommand.sessionId,
    });
    expect(publishMock).not.toHaveBeenCalled();
    expect((relay as any).serverCloseRequests.size).toBe(0);
  });
});
