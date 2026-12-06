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
    );
    const requestId = requestIdOf(socket);
    expect(socket.emit).toHaveBeenCalledWith('acp:load-session', expect.objectContaining({
      platformSessionId: 'sess-platform-1',
    }));

    service.handleLoadResultTerminalUpdate(requestId, {
      terminalId: 'term-1',
      command: 'cargo test',
      capabilities: { cancel: {} },
    });
    service.handleLoadResultTerminalOutput(requestId, 'term-1', Buffer.from('old-').toString('base64'));
    service.handleLoadResultTerminalOutput(requestId, 'term-1', Buffer.from('chunks').toString('base64'));
    service.handleLoadResultTerminalUpdate(requestId, {
      terminalId: 'term-1',
      exitStatus: { exitCode: 0, signal: null },
    });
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

  it('回放 terminal_update.output 快照优先，丢弃其之前暂存 chunk', async () => {
    const service = new AcpSessionSyncService();
    const socket = createSocket();
    const loadPromise = service.loadSession(socket as never, 'opencode', 'acp-hist-2', '/w', 'sess-platform-2');
    const requestId = requestIdOf(socket);

    service.handleLoadResultTerminalOutput(requestId, 'term-1', Buffer.from('stale').toString('base64'));
    service.handleLoadResultTerminalUpdate(requestId, {
      terminalId: 'term-1',
      output: { data: Buffer.from('snapshot').toString('base64') },
    });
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
