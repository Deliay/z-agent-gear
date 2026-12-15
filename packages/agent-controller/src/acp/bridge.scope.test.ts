import { describe, it, expect, vi } from 'vitest';
import { AcpSessionBridge } from './bridge.js';
import { ScopeError } from '../scope/errors.js';
import { createTestLogger } from '../observability/testing.js';

const SCOPE = 'a'.repeat(24);

describe('AcpSessionBridge resource scope (T-WFRS-GEAR6)', () => {
  it('converts spawner scope failure to SPAWN_FAILED stopped event', async () => {
    const socket = { emit: vi.fn(), on: vi.fn(), off: vi.fn() };
    const stopped: Array<{ reason: string; error?: string }> = [];
    const spawner = {
      start: vi.fn(() => {
        throw new ScopeError('SCOPE_NOT_FOUND', 'scope metadata unavailable');
      }),
      stop: vi.fn(),
      isRunning: vi.fn(() => false),
      stdin: undefined,
      stdout: undefined,
      closed: Promise.resolve(),
    };
    const bridge = new AcpSessionBridge(
      socket as never,
      {
        sessionId: 'sess-scope',
        cwd: '/tmp',
        resourceScopeId: SCOPE,
        logger: createTestLogger('bridge-scope').logger,
      },
      spawner as never,
    );
    bridge.on('acp:stopped', (payload: { reason: string; error?: string }) => stopped.push(payload));
    await bridge.start();
    expect(socket.emit).toHaveBeenCalledWith(
      'acp:stopped',
      expect.objectContaining({ sessionId: 'sess-scope', reason: 'error', error: 'SPAWN_FAILED' }),
    );
    expect(stopped.some((item) => item.error === 'SPAWN_FAILED')).toBe(true);
    expect(spawner.stop).toHaveBeenCalled();
  });
});
