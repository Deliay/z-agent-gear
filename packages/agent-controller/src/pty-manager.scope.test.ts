import { describe, it, expect, vi } from 'vitest';
import { PtyManager, type PtyModule, type PtySink } from './pty-manager.js';
import { ScopeError } from './scope/errors.js';

const SCOPE = 'a'.repeat(24);

function createSink() {
  return {
    started: vi.fn(),
    data: vi.fn(),
    exit: vi.fn(),
    error: vi.fn(),
  } satisfies PtySink;
}

describe('PtyManager resource scope (T-WFRS-GEAR6)', () => {
  it('injects scope env and wrapped command when resourceScopeId is provided', async () => {
    const fakeProcess = {
      pid: 1234,
      onData: vi.fn(),
      onExit: vi.fn(),
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
    };
    const module: PtyModule = { spawn: vi.fn(() => fakeProcess) };
    const resolveScopeEnv = vi.fn((_scopeId: string, baseEnv: NodeJS.ProcessEnv) => ({
      ...baseEnv,
      TMPDIR: '/scopes/tmp',
      COMPOSE_PROJECT_NAME: `zag-scope-${SCOPE}`,
      DOCKER_HOST: 'unix:///scopes/docker.sock',
    }));
    const wrapCommand = vi.fn((_scopeId: string, file: string, args: string[]) => ({
      file: '/bin/sh',
      args: ['-c', 'write-cgroup; exec "$0" "$@"', file, ...args],
    }));
    const manager = new PtyManager({
      loadPty: vi.fn(async () => module),
      resolveScopeEnv,
      wrapCommand,
      cwdExists: vi.fn(async () => true),
      killTree: vi.fn(),
    });
    await manager.probeAvailability();
    const sink = createSink();
    const ok = await manager.open(
      { ptyId: 'p1', sessionId: 's1', cwd: '/repo', resourceScopeId: SCOPE },
      sink,
    );
    expect(ok).toBe(true);
    expect(resolveScopeEnv).toHaveBeenCalledWith(SCOPE, expect.any(Object));
    expect(wrapCommand).toHaveBeenCalledWith(SCOPE, manager['shell'].file, manager['shell'].args);
    expect(module.spawn).toHaveBeenCalledWith(
      '/bin/sh',
      expect.arrayContaining(['-c', expect.stringContaining('write-cgroup')]),
      expect.objectContaining({
        env: expect.objectContaining({
          TMPDIR: '/scopes/tmp',
          COMPOSE_PROJECT_NAME: `zag-scope-${SCOPE}`,
          DOCKER_HOST: 'unix:///scopes/docker.sock',
        }),
      }),
    );
    expect(sink.error).not.toHaveBeenCalled();
  });

  it('returns SPAWN_FAILED when scope resolution fails', async () => {
    const manager = new PtyManager({
      loadPty: vi.fn(async () => ({ spawn: vi.fn() })),
      resolveScopeEnv: () => {
        throw new ScopeError('SCOPE_NOT_FOUND', 'missing');
      },
      cwdExists: vi.fn(async () => true),
      killTree: vi.fn(),
    });
    await manager.probeAvailability();
    const sink = createSink();
    const ok = await manager.open(
      { ptyId: 'p1', sessionId: 's1', cwd: '/repo', resourceScopeId: SCOPE },
      sink,
    );
    expect(ok).toBe(false);
    expect(sink.error).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: 'p1', code: 'SPAWN_FAILED' }),
    );
  });
});
