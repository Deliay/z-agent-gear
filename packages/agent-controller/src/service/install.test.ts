import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { runServiceInstall, runServiceLogs, runServiceStatus, runServiceUninstall, type ServiceIO } from './install.js';
import { resolvePaths } from './paths.js';
import type { HealthResult } from './health.js';
import type { ServiceAdapter, TemplateInput } from './types.js';

function memoryIO(): ServiceIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (m) => out.push(m), stderr: (m) => err.push(m) };
}

function fakeAdapter(state = { installed: false, running: false }) {
  const calls: string[] = [];
  let lastInput: TemplateInput | null = null;
  const adapter: ServiceAdapter = {
    kind: 'systemd',
    async isInstalled() {
      return state.installed;
    },
    async isRunning() {
      return state.running;
    },
    async register(input) {
      calls.push('register');
      lastInput = input;
      state.installed = true;
    },
    async unregister() {
      calls.push('unregister');
      state.installed = false;
    },
    async start() {
      calls.push('start');
      state.running = true;
    },
    async stop() {
      calls.push('stop');
      state.running = false;
    },
    // systemd linger hint 形状
    lingerHint: async () => '提示：linger',
  } as ServiceAdapter;
  return { adapter, calls, getLastInput: () => lastInput };
}

describe('service install/uninstall/status 编排（T-SVC5/T-SVC8）', () => {
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  let home: string;
  let io: ReturnType<typeof memoryIO>;
  const entry = { nodePath: '/opt/node/bin/node', entryPath: '/app/dist/index.js', pathEnv: '/opt/node/bin:/usr/bin' };

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'zag-install-'));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    io = memoryIO();
    delete process.env.ZAG_CONTROLLER_KEY;
    delete process.env.ZAG_SERVER_ENDPOINT;
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    process.env.USERPROFILE = originalUserProfile;
    rmSync(home, { recursive: true, force: true });
  });

  it('黄金路径：写配置 0600 + name、注册+启动、健康 connected → 0', async () => {
    const { adapter, calls } = fakeAdapter();
    const code = await runServiceInstall({
      platform: 'linux',
      server: 'http://localhost:35273',
      key: 'zag_k_1_raw',
      name: 'cli-test',
      entry,
      adapter,
      healthCheck: async () => ({ ok: true, status: { schemaVersion: 1, state: 'connected' } }),
      io,
    });
    expect(code).toBe(0);
    const paths = resolvePaths();
    expect(existsSync(paths.configFile)).toBe(true);
    const config = readFileSync(paths.configFile, 'utf-8');
    expect(config).toContain('zag_k_1_raw');
    expect(config).toContain('http://localhost:35273');
    expect(config).toContain('cli-test');
    if (process.platform !== 'win32') expect(statSync(paths.configFile).mode & 0o777).toBe(0o600);
    expect(calls).toEqual(['register', 'start']);
    expect(io.out.join('\n')).toContain('已安装');
    expect(io.out.join('\n')).toContain('linger');
    // Key 不进入用户输出
    expect(io.out.join('\n')).not.toContain('zag_k_1_raw');
    expect(io.err.join('\n')).not.toContain('zag_k_1_raw');
  });

  it('缺少 Key 且配置无 Key → CONFIG_WRITE_FAILED（3），零注册', async () => {
    const { adapter, calls } = fakeAdapter();
    const code = await runServiceInstall({ platform: 'linux', server: 'http://x', entry, adapter, io });
    expect(code).toBe(3);
    expect(io.err.join('\n')).toContain('CONFIG_WRITE_FAILED');
    expect(calls).toEqual([]);
  });

  it('Node < 20 → NODE_VERSION_TOO_LOW（2）', async () => {
    const { adapter } = fakeAdapter();
    const code = await runServiceInstall({
      platform: 'linux',
      server: 'http://x',
      key: 'k',
      entry,
      adapter,
      nodeVersion: 'v18.20.0',
      io,
    });
    expect(code).toBe(2);
    expect(io.err.join('\n')).toContain('NODE_VERSION_TOO_LOW');
  });

  it('INVALID_KEY 健康失败 → 7，配置与注册保留可重跑', async () => {
    const { adapter, calls } = fakeAdapter();
    const failed: HealthResult = {
      ok: false,
      code: 'INVALID_KEY',
      exitCode: 7,
      status: { schemaVersion: 1, state: 'error', errorCode: 'INVALID_KEY' },
    };
    const code = await runServiceInstall({
      platform: 'linux',
      server: 'http://x',
      key: 'k',
      entry,
      adapter,
      healthCheck: async () => failed,
      io,
    });
    expect(code).toBe(7);
    expect(calls).toContain('register');
    expect(existsSync(resolvePaths().configFile)).toBe(true);
  });

  it('重复 install：先停旧实例再覆盖注册（幂等）', async () => {
    const { adapter, calls } = fakeAdapter({ installed: true, running: true });
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 100));
    mkdirSync(resolvePaths().runDir, { recursive: true });
    writeFileSync(resolvePaths().pidFile, String(child.pid), 'utf-8');
    try {
      const code = await runServiceInstall({
        platform: 'linux',
        server: 'http://x',
        key: 'k',
        entry,
        adapter,
        healthCheck: async () => ({ ok: true, status: { schemaVersion: 1, state: 'connected' } }),
        io,
      });
      expect(code).toBe(0);
      expect(calls.slice(0, 3)).toEqual(['stop', 'register', 'start']);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('--no-start：仅注册不启动、不做健康校验', async () => {
    const { adapter, calls } = fakeAdapter();
    let healthCalled = false;
    const code = await runServiceInstall({
      platform: 'linux',
      server: 'http://x',
      key: 'k',
      entry,
      adapter,
      noStart: true,
      healthCheck: async () => {
        healthCalled = true;
        return { ok: true, status: { schemaVersion: 1, state: 'connected' } };
      },
      io,
    });
    expect(code).toBe(0);
    expect(calls).toEqual(['register']);
    expect(healthCalled).toBe(false);
  });

  it('启动前清理上次残留 daemon-status.json（防假成功）', async () => {
    const { adapter } = fakeAdapter();
    mkdirSync(resolvePaths().runDir, { recursive: true });
    writeFileSync(
      resolvePaths().statusFile,
      JSON.stringify({ schemaVersion: 1, state: 'connected', pid: 1 }),
      'utf-8',
    );
    let sawStatusAtHealth = true;
    const code = await runServiceInstall({
      platform: 'linux',
      server: 'http://x',
      key: 'k',
      entry,
      adapter,
      healthCheck: async () => {
        sawStatusAtHealth = existsSync(resolvePaths().statusFile);
        return { ok: true, status: { schemaVersion: 1, state: 'connected' } };
      },
      io,
    });
    expect(code).toBe(0);
    expect(sawStatusAtHealth).toBe(false);
  });

  it('Windows：config.toml 与 launch-hidden.vbs 均执行 icacls 收紧', async () => {
    const { adapter } = fakeAdapter();
    const icacls: string[][] = [];
    const paths = resolvePaths();
    mkdirSync(paths.runDir, { recursive: true });
    writeFileSync(paths.windowsWrapperFile, "' wrapper", 'utf-8');
    const code = await runServiceInstall({
      platform: 'win32',
      server: 'http://x',
      key: 'k',
      entry,
      adapter,
      runner: async (file, args) => {
        if (file === 'icacls') icacls.push(args);
        return { code: 0, stdout: '', stderr: '' };
      },
      healthCheck: async () => ({ ok: true, status: { schemaVersion: 1, state: 'connected' } }),
      io,
    });
    expect(code).toBe(0);
    expect(icacls).toHaveLength(2);
    expect(icacls[0]).toContain(paths.configFile);
    expect(icacls[1]).toContain(paths.windowsWrapperFile);
    for (const args of icacls) {
      expect(args).toContain('/inheritance:r');
      expect(args).toContain('/grant:r');
    }
  });

  it('Windows：icacls 失败 → CONFIG_WRITE_FAILED（3），不得输出安装成功', async () => {
    const { adapter } = fakeAdapter();
    const code = await runServiceInstall({
      platform: 'win32',
      server: 'http://x',
      key: 'k',
      entry,
      adapter,
      runner: async (file) => (file === 'icacls' ? { code: 5, stdout: '', stderr: 'access denied' } : { code: 0, stdout: '', stderr: '' }),
      healthCheck: async () => ({ ok: true, status: { schemaVersion: 1, state: 'connected' } }),
      io,
    });
    expect(code).toBe(3);
    expect(io.err.join('\n')).toContain('CONFIG_WRITE_FAILED');
    expect(io.out.join('\n')).not.toContain('已安装');
  });

  it('logs：未安装 → 4（SERVICE_NOT_INSTALLED）', async () => {
    const { adapter, calls } = fakeAdapter({ installed: false, running: false });
    const code = await runServiceLogs({ platform: 'linux', adapter, io });
    expect(code).toBe(4);
    expect(io.out.join('\n')).toContain('未安装');
    expect(calls).toEqual([]);
  });

  it('uninstall：停进程树/注销/清 PID 与状态、保留配置；未安装幂等成功', async () => {
    const { adapter, calls } = fakeAdapter({ installed: true, running: true });
    await runServiceInstall({
      platform: 'linux',
      server: 'http://x',
      key: 'k',
      entry,
      adapter,
      healthCheck: async () => ({ ok: true, status: { schemaVersion: 1, state: 'connected' } }),
      io,
    });
    mkdirSync(resolvePaths().runDir, { recursive: true });
    writeFileSync(resolvePaths().pidFile, '999999', 'utf-8');
    writeFileSync(resolvePaths().statusFile, '{}', 'utf-8');

    const code = await runServiceUninstall({ platform: 'linux', adapter, io });
    expect(code).toBe(0);
    expect(calls).toContain('unregister');
    expect(existsSync(resolvePaths().pidFile)).toBe(false);
    expect(existsSync(resolvePaths().statusFile)).toBe(false);
    expect(existsSync(resolvePaths().configFile)).toBe(true);
  });

  it('status：未安装 → 4；安装且运行 → 0；未运行 → 4', async () => {
    const notInstalled = fakeAdapter({ installed: false, running: false });
    expect(await runServiceStatus({ platform: 'linux', adapter: notInstalled.adapter, io })).toBe(4);
    expect(io.out.join('\n')).toContain('未安装');

    const running = fakeAdapter({ installed: true, running: true });
    expect(await runServiceStatus({ platform: 'linux', adapter: running.adapter, io })).toBe(0);

    const stopped = fakeAdapter({ installed: true, running: false });
    expect(await runServiceStatus({ platform: 'linux', adapter: stopped.adapter, io })).toBe(4);
  });
});
