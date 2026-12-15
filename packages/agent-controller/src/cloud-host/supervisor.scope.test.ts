import { describe, it, expect, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { startCloudHostSupervisor } from './supervisor.js';
import type { ConnectToServerOptions } from '../socketio-client.js';
import { createTestLogger } from '../observability/testing.js';

const BASE_ENV: NodeJS.ProcessEnv = {
  ZAG_HOST_ENDPOINT: 'wss://controller.example.com',
  ZAG_HOST_KEY: 'zag_k_1_host_key',
  ZAG_CONTROLLER_KEY: 'controller-token',
  ZAG_SERVER_ENDPOINT: 'wss://cloud-controller.example.com/worker',
  ZAG_HOST_NAME: 'my-cloud-host',
  ZAG_DEFAULT_WORKSPACE: '/tmp/opencode/ws-scope-test',
};

describe('cloud host supervisor scope injection (T-WFRS-GEAR5)', () => {
  it('injects ScopeManager only into controller-api standard connection, never /worker', async () => {
    const worker = { disconnect: vi.fn(), emit: vi.fn() };
    const controller = { disconnect: vi.fn(), emit: vi.fn() };
    const connect = vi.fn((_endpoint: string, _key: string, _options?: ConnectToServerOptions) =>
      (connect.mock.calls.length === 1 ? worker : controller) as unknown as Socket,
    );
    const scopeManager = {
      shutdown: vi.fn(async () => undefined),
      release: vi.fn(),
    };
    const credentialManager = { start: vi.fn(), stop: vi.fn(), refreshNow: vi.fn() };
    const commitIdentityManager = { start: vi.fn(), stop: vi.fn(), refreshNow: vi.fn() };
    const handle = await startCloudHostSupervisor({
      env: { ...BASE_ENV },
      connect: connect as never,
      makeDir: async () => undefined,
      exit: vi.fn(),
      log: createTestLogger('supervisor-scope').logger,
      installSignalHandlers: false,
      credentialManager,
      commitIdentityManager,
      scopeManager: scopeManager as never,
    });
    expect(connect).toHaveBeenCalledTimes(1);
    const workerOptions = connect.mock.calls[0][2] as ConnectToServerOptions;
    expect(workerOptions.scopeManager).toBeUndefined();
    workerOptions.onRegistered?.({ controllerId: 'cloud-1', initializing: false });
    expect(connect).toHaveBeenCalledTimes(2);
    const controllerOptions = connect.mock.calls[1][2] as ConnectToServerOptions;
    expect(controllerOptions.scopeManager).toBe(scopeManager);
    handle.shutdown('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(scopeManager.release).not.toHaveBeenCalled();
    expect(scopeManager.shutdown).toHaveBeenCalled();
  });
});
