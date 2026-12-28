import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';

const h = vi.hoisted(() => ({
  session: { findById: vi.fn() },
  onTerminated: vi.fn(),
  redis: { getdel: vi.fn(), get: vi.fn(), set: vi.fn(), del: vi.fn() },
}));
vi.mock('../models/session.js', () => ({ Session: h.session }));
vi.mock('./cli-hook-status-service.js', () => ({ cliHookStatusService: { onPtyTerminated: h.onTerminated, onCliStartFailed: vi.fn(), onCliStartSuccess: vi.fn(), onCliStopped: vi.fn() } }));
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
function makeRelay() {
  let connectionHandler: ((socket: any) => void) | undefined;
  const middleware: any[] = [];
  const nsp = { name: '/pty', use: vi.fn((fn: any) => middleware.push(fn)), on: vi.fn((e: string, handler: any) => { if (e === 'connection') connectionHandler = handler; }) };
  const relay = new PtyRelay({ of: vi.fn(() => nsp) } as never, { redis: h.redis as never, logger: { info() {}, warn() {}, error() {}, debug() {} } as never, now: () => 1_000_000 });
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
});
