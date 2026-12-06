import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(() => ({ set: vi.fn(async () => 'OK') })),
}));

vi.mock('./acp-persistence.js', () => ({
  acpPersistenceService: {
    appendTerminalOutput: vi.fn(async () => undefined),
    flushTerminalOutput: vi.fn(async () => undefined),
    upsertTerminalPatch: vi.fn(async () => null),
  },
}));

import { AcpSessionSyncService } from './acp-session-sync.js';
import { acpPersistenceService } from './acp-persistence.js';

function createSocket() {
  return { id: 'socket-1', emit: vi.fn() };
}

function requestIdOf(socket: ReturnType<typeof createSocket>): string {
  const call = socket.emit.mock.calls.find((item) => item[0] === 'acp:load-session');
  return (call?.[1] as { requestId: string }).requestId;
}

describe('AcpSessionSyncService 历史回放终端（D11 / T-TSSP1~2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('回放 terminal_update/chunk 在 complete 后落 SessionTerminal，chunk 合并进快照', async () => {
    const service = new AcpSessionSyncService();
    const socket = createSocket();
    const loadPromise = service.loadSession(
      socket as never,
      'opencode',
      'acp-hist-1',
      '/workspace/project',
      'sess-platform-1',
      'ctrl-owner',
    );
    const requestId = requestIdOf(socket);
    expect(socket.emit).toHaveBeenCalledWith('acp:load-session', expect.objectContaining({
      platformSessionId: 'sess-platform-1',
    }));

    service.handleLoadResultTerminalUpdate(requestId, {
      terminalId: 'term-1',
      command: 'cargo test',
      capabilities: { cancel: {} },
    }, 'ctrl-owner');
    service.handleLoadResultTerminalOutput(requestId, 'term-1', Buffer.from('old-').toString('base64'), 'ctrl-owner');
    service.handleLoadResultTerminalOutput(requestId, 'term-1', Buffer.from('chunks').toString('base64'), 'ctrl-owner');
    service.handleLoadResultTerminalUpdate(requestId, {
      terminalId: 'term-1',
      exitStatus: { exitCode: 0, signal: null },
    }, 'ctrl-owner');
    service.handleLoadResult(requestId, {
      success: true,
      sessionId: 'acp-hist-1',
      title: 'History',
    });
    await service.finalizeAndCacheLoadResult(requestId);
    await loadPromise;

    expect(acpPersistenceService.upsertTerminalPatch).toHaveBeenNthCalledWith(
      1,
      'sess-platform-1',
      expect.objectContaining({ terminalId: 'term-1', command: 'cargo test' }),
    );
    expect(acpPersistenceService.appendTerminalOutput).toHaveBeenCalledTimes(1);
    const [sessionId, payload] = vi.mocked(acpPersistenceService.appendTerminalOutput).mock.calls[0];
    expect(sessionId).toBe('sess-platform-1');
    expect(payload).toMatchObject({ terminalId: 'term-1', seq: 0 });
    expect(Buffer.from(payload.chunks[0], 'base64').toString()).toBe('old-chunks');
    expect(acpPersistenceService.flushTerminalOutput).toHaveBeenCalledWith('sess-platform-1', 'term-1');
    expect(acpPersistenceService.upsertTerminalPatch).toHaveBeenLastCalledWith(
      'sess-platform-1',
      expect.objectContaining({ terminalId: 'term-1', exitStatus: { exitCode: 0, signal: null } }),
    );
  });

  it('回放终端事件必须来自发起 load-session 的 controller 且具备 platformSessionId', async () => {
    const service = new AcpSessionSyncService();
    const socket = createSocket();
    const loadPromise = service.loadSession(
      socket as never,
      'opencode',
      'acp-hist-3',
      '/w',
      'sess-platform-3',
      'ctrl-owner',
    );
    const requestId = requestIdOf(socket);

    expect(service.handleLoadResultTerminalUpdate(
      requestId,
      { terminalId: 'term-1', command: 'ls' },
      'ctrl-evil',
    )).toBe(false);
    expect(service.handleLoadResultTerminalUpdate(
      requestId,
      { terminalId: 'term-1', command: 'ls' },
      'ctrl-owner',
      'sess-platform-other',
    )).toBe(false);

    // 无 platformSessionId：上游无法定位导入会话，不暂存。
    const socketNoPlatform = createSocket();
    const noPlatformPromise = service.loadSession(
      socketNoPlatform as never,
      'opencode',
      'acp-hist-4',
      '/w',
      undefined,
      'ctrl-owner',
    );
    const noPlatformRequestId = requestIdOf(socketNoPlatform);
    expect(service.handleLoadResultTerminalUpdate(
      noPlatformRequestId,
      { terminalId: 'term-1', command: 'ls' },
      'ctrl-owner',
    )).toBe(false);

    service.handleLoadResult(requestId, { success: true, sessionId: 'acp-hist-3' });
    service.handleLoadResult(noPlatformRequestId, { success: true, sessionId: 'acp-hist-4' });
    await service.finalizeAndCacheLoadResult(requestId);
    await service.finalizeAndCacheLoadResult(noPlatformRequestId);
    await Promise.all([loadPromise, noPlatformPromise]);

    expect(acpPersistenceService.upsertTerminalPatch).not.toHaveBeenCalled();
  });

  it('回放终端 ingress 钳制：非法 terminalId / 超长 command 与超限 chunk 不落库', async () => {
    const service = new AcpSessionSyncService();
    const socket = createSocket();
    const loadPromise = service.loadSession(
      socket as never,
      'opencode',
      'acp-hist-5',
      '/w',
      'sess-platform-5',
      'ctrl-owner',
    );
    const requestId = requestIdOf(socket);

    expect(service.handleLoadResultTerminalUpdate(
      requestId,
      { terminalId: 'x'.repeat(201), command: 'ls' },
      'ctrl-owner',
    )).toBe(false);
    expect(service.handleLoadResultTerminalUpdate(
      requestId,
      { terminalId: 'term-1', command: 'x'.repeat(3000), cwd: `/${'y'.repeat(3000)}` },
      'ctrl-owner',
    )).toBe(true);
    expect(service.handleLoadResultTerminalOutput(
      requestId,
      'term-1',
      Buffer.alloc(300 * 1024, 0x61).toString('base64'),
      'ctrl-owner',
    )).toBe(false);

    service.handleLoadResult(requestId, { success: true, sessionId: 'acp-hist-5' });
    await service.finalizeAndCacheLoadResult(requestId);
    await loadPromise;

    expect(acpPersistenceService.appendTerminalOutput).not.toHaveBeenCalled();
    expect(acpPersistenceService.upsertTerminalPatch).toHaveBeenCalledWith(
      'sess-platform-5',
      expect.objectContaining({
        terminalId: 'term-1',
        command: 'x'.repeat(2000),
        cwd: `/${'y'.repeat(2047)}`,
      }),
    );
  });

  it('回放 chunk 按解码后字节拆批（单批 ≤64KiB），限制内存峰值', async () => {
    const service = new AcpSessionSyncService();
    const socket = createSocket();
    const loadPromise = service.loadSession(
      socket as never,
      'opencode',
      'acp-hist-6',
      '/w',
      'sess-platform-6',
      'ctrl-owner',
    );
    const requestId = requestIdOf(socket);
    expect(service.handleLoadResultTerminalOutput(
      requestId,
      'term-1',
      Buffer.alloc(100 * 1024, 0x62).toString('base64'),
      'ctrl-owner',
    )).toBe(true);

    service.handleLoadResult(requestId, { success: true, sessionId: 'acp-hist-6' });
    await service.finalizeAndCacheLoadResult(requestId);
    await loadPromise;

    const [, payload] = vi.mocked(acpPersistenceService.appendTerminalOutput).mock.calls[0];
    const batches = payload.chunks.map((chunk) => Buffer.from(chunk, 'base64'));
    expect(batches.every((batch) => batch.length <= 64 * 1024)).toBe(true);
    expect(batches.reduce((sum, batch) => sum + batch.length, 0)).toBe(100 * 1024);
  });

  it('回放 terminal_update.output 快照优先，丢弃其之前暂存 chunk', async () => {
    const service = new AcpSessionSyncService();
    const socket = createSocket();
    const loadPromise = service.loadSession(
      socket as never,
      'opencode',
      'acp-hist-2',
      '/w',
      'sess-platform-2',
      'ctrl-owner',
    );
    const requestId = requestIdOf(socket);

    service.handleLoadResultTerminalOutput(requestId, 'term-1', Buffer.from('stale').toString('base64'), 'ctrl-owner');
    service.handleLoadResultTerminalUpdate(requestId, {
      terminalId: 'term-1',
      output: { data: Buffer.from('snapshot').toString('base64') },
    }, 'ctrl-owner');
    service.handleLoadResult(requestId, {
      success: true,
      sessionId: 'acp-hist-2',
    });
    await service.finalizeAndCacheLoadResult(requestId);
    await loadPromise;

    expect(acpPersistenceService.appendTerminalOutput).not.toHaveBeenCalled();
    expect(acpPersistenceService.upsertTerminalPatch).toHaveBeenCalledWith(
      'sess-platform-2',
      expect.objectContaining({ terminalId: 'term-1', output: expect.any(Object) }),
    );
  });
});
