import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSystemdAdapter } from './systemd.js';
import { createLaunchdAdapter } from './launchd.js';
import { createTaskSchedulerAdapter } from './task-scheduler.js';
import { resolvePaths } from '../paths.js';
import { ServiceError } from '../errors.js';
import type { CommandResult, TemplateInput } from '../types.js';

const input: TemplateInput = {
  nodePath: '/opt/node/bin/node',
  entryPath: '/home/u/app/index.js',
  pathEnv: '/opt/node/bin:/usr/bin:/bin',
  logFile: '/home/u/.zag/logs/agent-gear.log',
};

function makeRunner(handler?: (file: string, args: string[]) => Partial<CommandResult>) {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner = async (file: string, args: string[]): Promise<CommandResult> => {
    calls.push({ file, args });
    const partial = handler?.(file, args);
    return { code: partial?.code ?? 0, stdout: partial?.stdout ?? '', stderr: partial?.stderr ?? '' };
  };
  return { calls, runner };
}

describe('三平台适配器（T-SVC4）', () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'zag-adapter-'));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('systemd：register 仅 daemon-reload + enable（不启动）；start 单独执行', async () => {
    const { calls, runner } = makeRunner();
    const adapter = createSystemdAdapter({ runner, paths: makePaths(home) });
    await adapter.register(input);
    const unit = join(home, '.config', 'systemd', 'user', 'agent-gear.service');
    expect(existsSync(unit)).toBe(true);
    expect(readFileSync(unit, 'utf-8')).toContain('--service-managed');
    expect(calls.map((c) => c.args.join(' '))).toEqual([
      '--user daemon-reload',
      '--user enable agent-gear.service',
    ]);

    await adapter.start();
    expect(calls[calls.length - 1]?.args).toEqual(['--user', 'start', 'agent-gear.service']);
    expect(await adapter.isInstalled()).toBe(true);
  });

  it('systemd：注册失败 → SERVICE_INSTALL_FAILED（不得吞为超时）', async () => {
    const { runner } = makeRunner((file, args) => {
      if (file === 'systemctl' && args.includes('enable')) return { code: 1, stderr: 'enable failed' };
      return { code: 0 };
    });
    const adapter = createSystemdAdapter({ runner, paths: makePaths(home) });
    await expect(adapter.register(input)).rejects.toMatchObject({
      code: 'SERVICE_INSTALL_FAILED',
      exitCode: 3,
    });
  });

  it('systemd：启动失败 → SERVICE_START_FAILED', async () => {
    const { runner } = makeRunner((file, args) => {
      if (file === 'systemctl' && args.includes('start')) return { code: 1, stderr: 'start failed' };
      return { code: 0 };
    });
    const adapter = createSystemdAdapter({ runner, paths: makePaths(home) });
    await expect(adapter.start()).rejects.toBeInstanceOf(ServiceError);
    await expect(adapter.start()).rejects.toMatchObject({ code: 'SERVICE_START_FAILED' });
  });

  it('systemd：is-active active → 运行中；linger=no 给出提示', async () => {
    const { runner } = makeRunner((file) => {
      if (file === 'systemctl') return { code: 0, stdout: 'active\n' };
      if (file === 'loginctl') return { code: 0, stdout: 'Linger=no\n' };
      return { code: 0 };
    });
    const adapter = createSystemdAdapter({ runner, paths: makePaths(home), user: 'u' });
    expect(await adapter.isRunning()).toBe(true);
    expect(await adapter.lingerHint()).toContain('loginctl enable-linger u');
  });

  it('launchd：register 仅写 plist + bootout；start 执行 bootstrap + kickstart', async () => {
    const { calls, runner } = makeRunner();
    const adapter = createLaunchdAdapter({ runner, paths: makePaths(home), uid: 501 });
    await adapter.register(input);
    const plist = join(home, 'Library', 'LaunchAgents', 'com.zeroash.agent-gear.plist');
    expect(existsSync(plist)).toBe(true);
    expect(readFileSync(plist, 'utf-8')).toContain('KeepAlive');
    expect(calls.map((c) => c.args[0])).toEqual(['bootout']);

    await adapter.start();
    expect(calls.map((c) => c.args[0])).toEqual(['bootout', 'bootstrap', 'kickstart']);
    expect(calls[1]?.args).toEqual(['bootstrap', 'gui/501', plist]);
    expect(calls[2]?.args).toEqual(['kickstart', '-k', 'gui/501/com.zeroash.agent-gear']);
  });

  it('task-scheduler：register 写 wrapper + UTF-8 XML + /Create（不 /Run）；start 才 /Run', async () => {
    const { calls, runner } = makeRunner();
    const adapter = createTaskSchedulerAdapter({ runner, paths: makePaths(home), user: 'u' });
    await adapter.register(input);
    const wrapper = join(home, '.zag', 'run', 'launch-hidden.vbs');
    const xmlPath = join(home, '.zag', 'run', 'agent-gear-task.xml');
    expect(existsSync(wrapper)).toBe(true);
    expect(readFileSync(wrapper, 'utf-8')).toContain('--service-managed');
    const xml = readFileSync(xmlPath, 'utf-8');
    expect(xml).toContain('encoding="UTF-8"');
    expect(xml).toContain('<LogonTrigger>');
    expect(calls[0]?.args.slice(0, 5)).toEqual(['/Create', '/TN', 'AgentGearController', '/XML', xmlPath]);
    expect(calls[0]?.args).toContain('/F');
    expect(calls.some((c) => c.args.includes('/Run'))).toBe(false);

    await adapter.start();
    expect(calls[calls.length - 1]?.args).toEqual(['/Run', '/TN', 'AgentGearController']);
  });

  it('task-scheduler：/Create 失败 → SERVICE_INSTALL_FAILED', async () => {
    const { runner } = makeRunner(() => ({ code: 1, stderr: 'access denied' }));
    const adapter = createTaskSchedulerAdapter({ runner, paths: makePaths(home), user: 'u' });
    await expect(adapter.register(input)).rejects.toMatchObject({ code: 'SERVICE_INSTALL_FAILED' });
  });

  it('uninstall：注销真实失败 → SERVICE_INSTALL_FAILED 且保留本地标记', async () => {
    const { runner } = makeRunner(() => ({ code: 0 }));
    const adapter = createSystemdAdapter({ runner, paths: makePaths(home) });
    await adapter.register(input);
    const unit = join(home, '.config', 'systemd', 'user', 'agent-gear.service');

    const failing = createSystemdAdapter({
      runner: async (file, args) => {
        if (file === 'systemctl' && args.includes('disable')) return { code: 1, stdout: '', stderr: 'operation failed' };
        return { code: 0, stdout: '', stderr: '' };
      },
      paths: makePaths(home),
    });
    await expect(failing.unregister()).rejects.toMatchObject({ code: 'SERVICE_INSTALL_FAILED' });
    expect(existsSync(unit)).toBe(true);
  });

  it('未注册时 isInstalled() = false', async () => {
    const { runner } = makeRunner();
    expect(await createSystemdAdapter({ runner, paths: makePaths(home) }).isInstalled()).toBe(false);
    expect(await createLaunchdAdapter({ runner, paths: makePaths(home) }).isInstalled()).toBe(false);
    expect(await createTaskSchedulerAdapter({ runner, paths: makePaths(home) }).isInstalled()).toBe(false);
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
