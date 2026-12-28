import { describe, it, expect, vi } from 'vitest';
import { PtyManager, type PtyModule, type PtyProcess, type PtySink } from './pty-manager.js';
import { createTestLogger } from './observability/testing.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));

function fakePty(pid = 2000): PtyProcess & { emitExit(code: number): void; emitData(d: string): void } {
  const exitListeners: Array<(e: { exitCode: number; signal?: number | string }) => void> = [];
  const dataListeners: Array<(d: string) => void> = [];
  return {
    pid,
    onData: (cb) => { dataListeners.push(cb); },
    onExit: (cb) => { exitListeners.push(cb); },
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    emitExit(code) { for (const cb of exitListeners) cb({ exitCode: code }); },
    emitData(d) { for (const cb of dataListeners) cb(d); },
  };
}
function sink(): PtySink & { [k: string]: any } {
  return { started: vi.fn(), data: vi.fn(), exit: vi.fn(), error: vi.fn() };
}

describe('PtyManager 原生 TUI 双轨', () => {
  it('TUI_ATTACH 走新建受控 spawn（非 shell / 非 attach）；配额 TUI<=1 且与 SHELL/PTY_CLI 独立', async () => {
    const procs: Array<ReturnType<typeof fakePty>> = [];
    const module: PtyModule = { spawn: vi.fn((_file, _args) => { const p = fakePty(3000 + procs.length); procs.push(p); return p; }) };
    const manager = new PtyManager({ loadPty: async () => module, killTree: vi.fn(), cwdExists: async () => true, logger: createTestLogger().logger });
    await manager.probeAvailability();
    const s = sink();
    await expect(manager.open({ ptyId: 's:t1', sessionId: 's', cwd: '/repo', launchMode: 'TUI_ATTACH', command: ['my-cli', '--resume=x'] }, s)).resolves.toBe(true);
    expect(module.spawn).toHaveBeenCalledWith('my-cli', ['--resume=x'], expect.objectContaining({ cwd: '/repo' }));
    expect(vi.mocked(module.spawn).mock.calls[0]![1]).not.toContain('-c');
    await expect(manager.open({ ptyId: 's:t2', sessionId: 's', cwd: '/repo', launchMode: 'TUI_ATTACH', command: ['my-cli'] }, s)).resolves.toBe(false);
    expect(s.error).toHaveBeenLastCalledWith(expect.objectContaining({ code: 'PTY_LIMIT_SESSION' }));
    await expect(manager.open({ ptyId: 's:t3', sessionId: 's', cwd: '/repo', launchMode: 'TUI_ATTACH', command: [] }, s)).resolves.toBe(false);
  });

  it('PTY_CLI 持久进程：浏览器断开不杀、重附着回放先于实时流；并发 startCliSession 复用同一个 in-flight', async () => {
    const proc = fakePty(4000);
    const module: PtyModule = { spawn: vi.fn(() => proc) };
    const unbind = vi.fn();
    const manager = new PtyManager({
      loadPty: async () => module, killTree: vi.fn(), cwdExists: async () => true,
      logger: createTestLogger().logger,
      hookServer: { bindSession: async () => ({ ZAG_HOOK_ENDPOINT: 'http://127.0.0.1:1/x', ZAG_HOOK_TOKEN: 'tok' }), unbindSession: unbind },
    });
    await manager.probeAvailability();
    const s1 = sink();
    const cliStart = { ...fixture.cliStart.command, sessionId: 's' };
    const [r1, r2] = await Promise.all([
      manager.startCliSession({ sessionId: cliStart.sessionId, cwd: cliStart.cwd, command: cliStart.command, hookEnvName: cliStart.hookEnvName }, s1),
      manager.startCliSession({ sessionId: cliStart.sessionId, cwd: cliStart.cwd, command: cliStart.command, hookEnvName: cliStart.hookEnvName }, s1),
    ]);
    expect(r1).toEqual(r2);
    expect(module.spawn).toHaveBeenCalledTimes(1);
    const spawnEnv = vi.mocked(module.spawn).mock.calls[0]![2].env;
    expect(spawnEnv.ZAG_HOOK_ENDPOINT).toBeTruthy();
    expect(spawnEnv[cliStart.hookEnvName!]).toBe('http://127.0.0.1:1/x');
    expect(spawnEnv.ZAG_HOOK_TOKEN).toBe('tok');
    proc.emitData('history\r\n');
    const s2 = sink();
    await expect(manager.open({ ptyId: r1.ptyId!, sessionId: 's', cwd: '/repo', launchMode: 'PTY_CLI', attach: true }, s2)).resolves.toBe(true);
    expect(s2.started).toHaveBeenCalledWith(expect.objectContaining({ attached: true, launchMode: 'PTY_CLI', replayBytes: expect.any(Number) }));
    expect(s2.data).toHaveBeenCalledWith(expect.objectContaining({ ptyId: r1.ptyId! }));
    proc.emitData('live\r\n');
    expect(s2.data).toHaveBeenCalledWith({ ptyId: r1.ptyId!, data: Buffer.from('live\r\n').toString('base64') });
    // 异步 close：未确认退出前不得 emit pty:exit，确认后才 emit
    const closePromise = manager.close(r1.ptyId!);
    expect(s2.exit).not.toHaveBeenCalled();
    proc.emitExit(0);
    await expect(closePromise).resolves.toBe(true);
    expect(s2.exit).toHaveBeenCalledWith(expect.objectContaining({ ptyId: r1.ptyId!, launchMode: 'PTY_CLI' }));
    expect(unbind).toHaveBeenCalled();
  });

  it('TUI_ATTACH 无运行条目 ackIfMissing 由 socket 层确认（此层 close 异步等待进程退出）', async () => {
    const proc = fakePty(5000);
    const module: PtyModule = { spawn: vi.fn(() => proc) };
    const kill = vi.fn();
    const manager = new PtyManager({ loadPty: async () => module, killTree: kill, cwdExists: async () => true, logger: createTestLogger().logger });
    await manager.probeAvailability();
    const s = sink();
    await manager.open({ ptyId: 's:t', sessionId: 's', cwd: '/repo', launchMode: 'TUI_ATTACH', command: ['cli'] }, s);
    const closing = manager.close('s:t');
    expect(kill).toHaveBeenCalledWith(proc.pid);
    expect(s.exit).not.toHaveBeenCalled();
    proc.emitExit(143);
    await closing;
    expect(s.exit).toHaveBeenCalledWith(expect.objectContaining({ exitCode: 143, launchMode: 'TUI_ATTACH' }));
  });
});
