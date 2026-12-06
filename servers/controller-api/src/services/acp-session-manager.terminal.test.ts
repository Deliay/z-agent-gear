import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: {
    findByIdAndUpdate: vi.fn(),
    findOneAndUpdate: vi.fn(),
    findByIdAndDelete: vi.fn(),
    find: vi.fn(),
    findById: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
  },
}));

vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    create: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteMany: vi.fn(),
    find: vi.fn(() => ({ sort: vi.fn(() => ({ lean: vi.fn(async () => []) })) })),
  },
}));

vi.mock('../models/session-terminal.js', () => ({
  SessionTerminal: {
    exists: vi.fn(),
    findOne: vi.fn(() => ({ lean: vi.fn(async () => null) })),
  },
}));

vi.mock('./acp-persistence.js', () => ({
  acpPersistenceService: {
    findToolCallIdForTerminal: vi.fn(async () => null),
    upsertTerminalPatch: vi.fn(async () => null),
    appendTerminalOutput: vi.fn(async () => undefined),
    markTerminalCancelPending: vi.fn(async () => true),
    finishTerminalCancel: vi.fn(async () => null),
  },
  toTerminalEventSnapshot: vi.fn(),
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(() => ({
    set: vi.fn(async () => 'OK'),
  })),
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(async () => 1),
}));

import { ACPSessionManager } from './acp-session-manager.js';
import { HarnessLoginRegistry } from './harness-login-registry.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { acpPersistenceService } from './acp-persistence.js';
import { createTestLogger } from '../observability/testing.js';

function createManager() {
  return new ACPSessionManager(
    new HarnessLoginRegistry(),
    createTestLogger('acp-session-manager-terminal').logger,
  );
}

function attachSession(manager: ACPSessionManager, sessionId: string, controllerId = 'ctrl-owner') {
  const controllerSocket = { emit: vi.fn() };
  (manager as unknown as { sessions: Map<string, unknown> }).sessions.set(sessionId, {
    sessionId,
    controllerId,
    controllerSocket,
  });
  return controllerSocket;
}

const SESSION_ID = 'sess-1';

describe('ACPSessionManager 终端入口（T-TSM1~3）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(acpPersistenceService.markTerminalCancelPending).mockResolvedValue(true);
  });

  it('T-TSM1 拒绝非归属 controller 的 terminal_update / terminal_output', async () => {
    const manager = createManager();
    attachSession(manager, SESSION_ID, 'ctrl-owner');

    await expect(manager.handleControllerTerminalUpdate(SESSION_ID, 'ctrl-evil', {
      terminalId: 'term-1',
      command: 'ls',
    })).resolves.toBe(false);
    await expect(manager.handleControllerTerminalOutput(SESSION_ID, 'ctrl-evil', {
      terminalId: 'term-1',
      seq: 1,
      chunks: [Buffer.from('x').toString('base64')],
    })).resolves.toBe(false);

    expect(acpPersistenceService.upsertTerminalPatch).not.toHaveBeenCalled();
    expect(acpPersistenceService.appendTerminalOutput).not.toHaveBeenCalled();
  });

  it('T-TSM2 ingress 钳制：command/cwd/signal 截断，200KiB 快照保留（不误丢）', async () => {
    const manager = createManager();
    attachSession(manager, SESSION_ID);
    const snapshot = Buffer.alloc(200 * 1024, 0x61);

    await manager.handleControllerTerminalUpdate(SESSION_ID, 'ctrl-owner', {
      terminalId: 'term-1',
      command: 'x'.repeat(3000),
      cwd: '/' + 'y'.repeat(2100),
      capabilities: { cancel: {} },
      exitStatus: { exitCode: 0, signal: 'S'.repeat(80) },
      output: { data: snapshot.toString('base64') },
    });

    expect(acpPersistenceService.upsertTerminalPatch).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({
        command: 'x'.repeat(2000),
        cwd: '/' + 'y'.repeat(2047),
        exitStatus: expect.objectContaining({ signal: 'S'.repeat(64) }),
        output: expect.objectContaining({ data: expect.any(String) }),
      }),
    );
    const patch = vi.mocked(acpPersistenceService.upsertTerminalPatch).mock.calls[0][1] as {
      output: { data: string; bytes?: number; truncated?: boolean };
    };
    expect(Buffer.from(patch.output.data, 'base64')).toHaveLength(200 * 1024);
    expect(patch.output.bytes).toBe(200 * 1024);
    expect(patch.output.truncated).toBe(false);
  });

  it('T-TSM2c 300KiB/500KiB 快照保留 256KiB 尾部窗口，并携带原始字节与截断标记', async () => {
    const manager = createManager();
    attachSession(manager, SESSION_ID);

    for (const size of [300 * 1024, 500 * 1024]) {
      vi.mocked(acpPersistenceService.upsertTerminalPatch).mockClear();
      const snapshot = Buffer.alloc(size, 0x61);
      snapshot[size - 1] = 0x7a;

      await manager.handleControllerTerminalUpdate(SESSION_ID, 'ctrl-owner', {
        terminalId: 'term-1',
        output: { data: snapshot.toString('base64') },
      });

      const patch = vi.mocked(acpPersistenceService.upsertTerminalPatch).mock.calls[0][1] as {
        output: { data: string; bytes?: number; truncated?: boolean };
      };
      const tail = Buffer.from(patch.output.data, 'base64');
      expect(tail).toHaveLength(256 * 1024);
      expect(tail[tail.length - 1]).toBe(0x7a);
      expect(patch.output.bytes).toBe(size);
      expect(patch.output.truncated).toBe(true);
    }
  });

  it('T-TSM2b 输出 chunk 按解码后字节判断，>256KiB 丢弃并记录', async () => {
    const manager = createManager();
    attachSession(manager, SESSION_ID);
    const oversize = Buffer.alloc(300 * 1024, 0x62).toString('base64');

    await manager.handleControllerTerminalOutput(SESSION_ID, 'ctrl-owner', {
      terminalId: 'term-1',
      seq: 1,
      chunks: [oversize],
    });

    expect(acpPersistenceService.appendTerminalOutput).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ chunks: [] }),
    );
  });

  it('T-TSM3 取消结果必须匹配在途 requestId + controller 归属', async () => {
    const manager = createManager();
    const socket = attachSession(manager, SESSION_ID, 'ctrl-owner');
    vi.mocked(SessionTerminal.exists).mockResolvedValue({ _id: 't1' } as never);
    vi.mocked(SessionTerminal.findOne).mockReturnValue({
      lean: vi.fn(async () => ({ status: 'running', cancelable: true, cancelState: 'pending' })),
    } as never);

    await manager.cancelSessionTerminal({
      requestId: 'terminalcancel_owner',
      sessionId: SESSION_ID,
      terminalId: 'term-1',
    });
    expect(socket.emit).toHaveBeenCalledWith('acp:terminal:cancel', expect.objectContaining({
      sessionId: SESSION_ID,
      terminalId: 'term-1',
      requestId: 'terminalcancel_owner',
    }));

    // 伪造 controller / 伪造 requestId 均拒绝，且不落 cancelState。
    await expect(manager.handleTerminalCancelResult({
      requestId: 'terminalcancel_owner',
      sessionId: SESSION_ID,
      terminalId: 'term-1',
      success: true,
    }, 'ctrl-evil')).resolves.toBe(false);
    await expect(manager.handleTerminalCancelResult({
      requestId: 'terminalcancel_forged',
      sessionId: SESSION_ID,
      terminalId: 'term-1',
      success: true,
    }, 'ctrl-owner')).resolves.toBe(false);
    expect(acpPersistenceService.finishTerminalCancel).not.toHaveBeenCalled();

    await expect(manager.handleTerminalCancelResult({
      requestId: 'terminalcancel_owner',
      sessionId: SESSION_ID,
      terminalId: 'term-1',
      success: true,
    }, 'ctrl-owner')).resolves.toBe(true);
    expect(acpPersistenceService.finishTerminalCancel).toHaveBeenCalledWith(
      SESSION_ID,
      'term-1',
      true,
      undefined,
      undefined,
    );
  });

  it('T-TSM3b 迟到重复回执被丢弃（requestId 一次性）', async () => {
    const manager = createManager();
    attachSession(manager, SESSION_ID, 'ctrl-owner');
    vi.mocked(SessionTerminal.exists).mockResolvedValue({ _id: 't1' } as never);
    vi.mocked(SessionTerminal.findOne).mockReturnValue({
      lean: vi.fn(async () => ({ status: 'running', cancelable: true, cancelState: 'pending' })),
    } as never);

    await manager.cancelSessionTerminal({
      requestId: 'terminalcancel_once',
      sessionId: SESSION_ID,
      terminalId: 'term-1',
    });
    await manager.handleTerminalCancelResult({
      requestId: 'terminalcancel_once',
      sessionId: SESSION_ID,
      terminalId: 'term-1',
      success: true,
    }, 'ctrl-owner');
    await expect(manager.handleTerminalCancelResult({
      requestId: 'terminalcancel_once',
      sessionId: SESSION_ID,
      terminalId: 'term-1',
      success: false,
    }, 'ctrl-owner')).resolves.toBe(false);
    expect(acpPersistenceService.finishTerminalCancel).toHaveBeenCalledTimes(1);
  });
});
