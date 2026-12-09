import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSystemdAdapter } from './systemd.js';
import { createLaunchdAdapter } from './launchd.js';
import { createTaskSchedulerAdapter } from './task-scheduler.js';
import { resolvePaths } from '../paths.js';
import type { CommandResult, TemplateInput } from '../types.js';

const input: TemplateInput = {
  nodePath: '/opt/node/bin/node',
  entryPath: '/home/u/app/index.js',
  pathEnv: '/opt/node/bin:/usr/bin:/bin',
  logFile: '/home/u/.zag/logs/agent-gear.log',
};

function makeRunner(handler?: (file: string, args: string[]) => CommandResult) {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner = async (file: string, args: string[]): Promise<CommandResult> => {
    calls.push({ file, args });
    if (handler) return handler(file, args);
    return { code: 0, stdout: '', stderr: '' };
  };
  return { calls, runner };
}

describe('三平台适配器（T-SVC4）', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'zag-adapter-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('systemd：注册幂等（daemon-reload + enable --now）+ 单元落盘 + 注销清理', async () => {
    const { calls, runner } = makeRunner();
    const adapter = createSystemdAdapter({ runner, paths: makePaths(home) });
    await adapter.register(input);
    const unit = join(home, '.config', 'systemd', 'user', 'agent-gear.service');
    expect(existsSync(unit)).toBe(true);
    expect(readFileSync(unit, 'utf-8')).toContain('--service-managed');
    expect(calls.map((c) => c.args.join(' '))).toEqual([
      '--user daemon-reload',
      '--user enable --now agent-gear.service',
    ]);
    expect(await adapter.isInstalled()).toBe(true);

    await adapter.register(input);
    expect(calls.filter((c) => c.args.includes('enable')).length).toBe(2);

    await adapter.unregister();
    expect(existsSync(unit)).toBe(false);
    expect(calls.some((c) => c.args.includes('disable'))).toBe(true);
  });

  it('systemd：is-active active → 运行中；linger=no 给出提示', async () => {
    const { runner } = makeRunner((file) => {
      if (file === 'systemctl') return { code: 0, stdout: 'active\n', stderr: '' };
      if (file === 'loginctl') return { code: 0, stdout: 'Linger=no\n', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const adapter = createSystemdAdapter({ runner, paths: makePaths(home), user: 'u' });
    expect(await adapter.isRunning()).toBe(true);
    expect(await adapter.lingerHint()).toContain('loginctl enable-linger u');
  });

  it('launchd：bootstrap 幂等（先 bootout）+ KeepAlive plist', async () => {
    const { calls, runner } = makeRunner();
    const adapter = createLaunchdAdapter({ runner, paths: makePaths(home), uid: 501 });
    await adapter.register(input);
    const plist = join(home, 'Library', 'LaunchAgents', 'com.zeroash.agent-gear.plist');
    expect(existsSync(plist)).toBe(true);
    expect(readFileSync(plist, 'utf-8')).toContain('KeepAlive');
    expect(calls.map((c) => c.args[0])).toEqual(['bootout', 'bootstrap']);
    expect(calls[1]?.args).toEqual(['bootstrap', 'gui/501', plist]);
  });

  it('task-scheduler：wrapper + XML + schtasks /Create /F 覆盖注册', async () => {
    const { calls, runner } = makeRunner();
    const adapter = createTaskSchedulerAdapter({ runner, paths: makePaths(home), user: 'u' });
    await adapter.register(input);
    expect(existsSync(join(home, '.zag', 'run', 'launch-hidden.vbs'))).toBe(true);
    expect(readFileSync(join(home, '.zag', 'run', 'launch-hidden.vbs'), 'utf-8')).toContain('--service-managed');
    expect(calls[0]?.args.slice(0, 5)).toEqual(['/Create', '/TN', 'AgentGearController', '/XML', calls[0]?.args[4]]);
    expect(calls[0]?.args).toContain('/F');
  });

  it('未注册时 isInstalled() = false', async () => {
    const { runner } = makeRunner();
    expect(await createSystemdAdapter({ runner, paths: makePaths(home) }).isInstalled()).toBe(false);
    expect(await createLaunchdAdapter({ runner, paths: makePaths(home) }).isInstalled()).toBe(false);
  });
});

function makePaths(home: string) {
  const original = resolvePaths();
  return {
    ...original,
    home,
    zagDir: join(home, '.zag'),
    configFile: join(home, '.zag', 'config.toml'),
    runDir: join(home, '.zag', 'run'),
    logsDir: join(home, '.zag', 'logs'),
    pidFile: join(home, '.zag', 'run', 'agent-gear.pid'),
    statusFile: join(home, '.zag', 'run', 'daemon-status.json'),
    windowsWrapperFile: join(home, '.zag', 'run', 'launch-hidden.vbs'),
    logFile: join(home, '.zag', 'logs', 'agent-gear.log'),
    legacyPidFile: join(home, 'legacy.pid'),
  };
}
