/**
 * API-CLI1~9：本机 `service` 生命周期（独立 spec §4.1）。
 *
 * 仅在 Linux runner 执行：fake `systemctl/loginctl/journalctl/npm` 基于 POSIX shell。
 * 缺失 `INTERNAL_API_TOKEN` 或 dist 未构建时显式失败（禁止静默 skip）。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitFor } from './support/agent-gear-cli.js';
import {
  CLI_ENTRY,
  CONTROLLER_API_URL,
  IS_LINUX,
  NON_LINUX_REASON,
  assertCliBuilt,
  cleanupFakeBin,
  cleanupTempHome,
  createControllerKeyFixture,
  createFakeBin,
  createTempHome,
  fakeBinEnv,
  isProcessAlive,
  keyPrefix,
  killDaemonFromHome,
  listControllers,
  readConfigToml,
  readDaemonStatus,
  readPid,
  requireServices,
  runCli,
  runWithKeyStdin,
  type FakeBin,
} from './support/agent-gear-cli.js';

interface Context {
  home: string;
  bin: FakeBin;
}

const cleanups: Array<() => void> = [];

function makeContext(): Context {
  requireServices();
  assertCliBuilt();
  const home = createTempHome();
  const bin = createFakeBin();
  cleanups.push(() => {
    killDaemonFromHome(home);
    cleanupFakeBin(bin);
    cleanupTempHome(home);
  });
  return { home, bin };
}

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const env = (ctx: Context, extra: Record<string, string> = {}) => fakeBinEnv(ctx.bin, extra);

describe.skipIf(!IS_LINUX)(`API-CLI1~9 service 生命周期 ${IS_LINUX ? '' : `（跳过：${NON_LINUX_REASON}）`}`, () => {
  it('API-CLI1 install 黄金路径：配置/权限/unit/PID/状态/零 Key', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('cli-test');
    const result = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'cli-test'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(result.stderr).not.toContain(fixture.rawKey);
    expect(result.code, `exit=${result.code} stderr=${result.stderr}`).toBe(0);

    const config = readConfigToml(ctx.home);
    expect(config).toContain(fixture.rawKey);
    expect(config).toContain(CONTROLLER_API_URL);
    expect(config).toContain('cli-test');
    expect(statSync(join(ctx.home, '.zag', 'config.toml')).mode & 0o777).toBe(0o600);
    expect(statSync(join(ctx.home, '.zag')).mode & 0o777).toBe(0o700);
    expect(statSync(join(ctx.home, '.zag', 'run')).mode & 0o777).toBe(0o700);
    expect(statSync(join(ctx.home, '.zag', 'logs')).mode & 0o777).toBe(0o700);

    const unit = join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service');
    expect(existsSync(unit)).toBe(true);
    const unitContent = readFileSync(unit, 'utf-8');
    const execStart = unitContent.split('\n').find((line) => line.startsWith('ExecStart=')) ?? '';
    expect(execStart).toContain(process.execPath);
    expect(execStart).toMatch(/--service-managed\s*$/);
    expect(unitContent).toContain('Environment="PATH=');
    expect(unitContent).toContain('Restart=always');

    const pid = readPid(ctx.home);
    expect(pid).not.toBeNull();
    expect(isProcessAlive(pid as number)).toBe(true);

    const status = readDaemonStatus(ctx.home);
    expect(status?.state).toBe('connected');
    expect(status?.endpoint).toBe(CONTROLLER_API_URL);

    // stderr 必须是 pino 单行 JSON（用户可见文本在 stdout）
    for (const line of result.stderr.split('\n').filter((l) => l.trim().length > 0)) {
      expect(() => JSON.parse(line), `stderr non-JSON: ${line}`).not.toThrow();
    }
    const log = existsSync(join(ctx.home, '.zag', 'logs', 'agent-gear.log'))
      ? readFileSync(join(ctx.home, '.zag', 'logs', 'agent-gear.log'), 'utf-8')
      : '';
    expect(log).not.toContain(fixture.rawKey);
    expect(JSON.stringify(status)).not.toContain(fixture.rawKey);
    expect(result.stdout).not.toContain(fixture.rawKey);
    expect(result.stdout).toContain('linger');

    const controllers = await listControllers(fixture.token);
    const row = controllers.find((c) => c.keyId === fixture.keyId);
    expect(row?.hostname).toBe('cli-test');
    expect(row?.status).toBe('online');
  }, 90_000);

  it('API-CLI2 重复 install 幂等：更新配置、平滑重启、恰一份 unit', async () => {
    const ctx = makeContext();
    const first = await createControllerKeyFixture('cli-first');
    const second = await createControllerKeyFixture('cli-second');

    const r1 = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'first'],
      first.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(r1.code, r1.stderr).toBe(0);
    const firstPid = readPid(ctx.home);

    const r2 = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'second'],
      second.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(r2.code, r2.stderr).toBe(0);

    const config = readConfigToml(ctx.home) ?? '';
    expect(config).toContain(second.rawKey);
    expect(config).toContain('second');
    expect(config).not.toContain(first.rawKey);

    const units = readFileSync(join(ctx.bin.dir, 'calls.log'), 'utf-8')
      .split('\n')
      .filter((line) => line.startsWith('systemctl') && line.includes('enable agent-gear.service'));
    // 两次 install 各一次 enable，不产生重复注册文件
    expect(units.length).toBe(2);
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service.d'))).toBe(false);

    // 旧实例必须已被停止（平滑重启，不残留双实例）
    if (firstPid) expect(isProcessAlive(firstPid)).toBe(false);
    const secondPid = readPid(ctx.home);
    expect(secondPid).not.toBeNull();
    expect(isProcessAlive(secondPid as number)).toBe(true);
    if (firstPid) expect(firstPid).not.toBe(secondPid);
    expect(readDaemonStatus(ctx.home)?.state).toBe('connected');
  }, 120_000);

  it('API-CLI3 参数与 Key 通道校验', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('cli-args');

    // ① --key 与 --key-stdin 互斥 → 1，零副作用
    const both = await runCli(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key', fixture.rawKey, '--key-stdin'],
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx), input: `${fixture.rawKey}\n` },
    );
    expect(both.code).toBe(1);
    expect(both.stderr).toContain('--key');
    expect(existsSync(join(ctx.home, '.zag', 'config.toml'))).toBe(false);
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service'))).toBe(false);

    // ② 仅 --key：成功且不打印 Key
    const onlyKey = await runCli(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key', fixture.rawKey, '--name', 'only-key'],
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(onlyKey.code, onlyKey.stderr).toBe(0);
    expect(onlyKey.stdout).not.toContain(fixture.rawKey);
    expect(readConfigToml(ctx.home)).toContain(fixture.rawKey);

    await runCli(['service', 'uninstall'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });

    // ③ 无 Key 且配置无 Key → 3
    const freshHome = createTempHome();
    const freshBin = createFakeBin();
    cleanups.push(() => {
      cleanupFakeBin(freshBin);
      cleanupTempHome(freshHome);
    });
    const none = await runCli(['service', 'install', '--server', CONTROLLER_API_URL], {
      home: freshHome,
      fakeBin: freshBin.dir,
      extraEnv: fakeBinEnv(freshBin),
    });
    expect(none.code).toBe(3);
    expect(none.stderr).toContain('CONFIG_WRITE_FAILED');
  }, 120_000);

  it('API-CLI3b --no-start：仅注册，不启动、无 PID、exit 0', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('cli-no-start');
    const result = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'no-start', '--no-start'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(result.code, result.stderr).toBe(0);
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service'))).toBe(true);
    expect(existsSync(join(ctx.bin.stateDir, 'enabled'))).toBe(true);
    expect(existsSync(join(ctx.bin.stateDir, 'running'))).toBe(false);
    expect(readPid(ctx.home)).toBeNull();
    expect(readDaemonStatus(ctx.home)).toBeNull();
    expect(readConfigToml(ctx.home)).toContain(fixture.rawKey);
  }, 60_000);

  it('API-CLI4 INVALID_KEY → 7，状态 error + 错误码，不空等超时', async () => {
    const ctx = makeContext();
    const result = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin'],
      'zag_k_1_invalid_deadbeef',
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(result.code, `${result.stderr}`).toBe(7);
    expect(result.durationMs).toBeLessThan(30_000);
    expect(result.stderr).toContain('INVALID_KEY');
    const errorEvents = result.stderr
      .split('\n')
      .filter((line) => line.trim().startsWith('{'))
      .map((line) => JSON.parse(line) as { event?: string; code?: string; err?: { code?: string } });
    expect(
      errorEvents.some((event) => event.code === 'INVALID_KEY' || event.err?.code === 'INVALID_KEY'),
    ).toBe(true);
    expect(result.stdout).not.toContain('已安装并注册');
    expect(readDaemonStatus(ctx.home)?.errorCode).toBe('INVALID_KEY');
    // 配置/unit 保留可重跑
    expect(readConfigToml(ctx.home)).toContain('zag_k_1_invalid_deadbeef');
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service'))).toBe(true);
    expect(keyPrefix('zag_k_1_invalid_deadbeef').includes('zag_k_1_')).toBe(true);
  }, 90_000);

  it('API-CLI5 健康超时 → 6，PID 存活不冒充健康', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('cli-timeout');
    const result = await runWithKeyStdin(
      ['service', 'install', '--server', 'http://127.0.0.1:59999', '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(result.code, result.stderr).toBe(6);
    expect(result.stderr).toContain('HEALTH_CHECK_TIMEOUT');
    expect(result.stdout).not.toContain('已安装并注册');
    const status = readDaemonStatus(ctx.home);
    expect(status?.state).not.toBe('connected');
    expect(readConfigToml(ctx.home)).toContain(fixture.rawKey);
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service'))).toBe(true);
  }, 90_000);

  it('API-CLI6 status 矩阵：未安装/运行中/停止', async () => {
    const ctx = makeContext();
    const notInstalled = await runCli(['service', 'status'], {
      home: ctx.home,
      fakeBin: ctx.bin.dir,
      extraEnv: env(ctx),
    });
    expect(notInstalled.code).toBe(4);
    expect(notInstalled.stdout).toContain('未安装');

    const fixture = await createControllerKeyFixture('cli-status');
    const install = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'status-host'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(install.code, install.stderr).toBe(0);

    const running = await runCli(['service', 'status'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });
    expect(running.code).toBe(0);
    expect(running.stdout).toContain('running');
    expect(running.stdout).toContain('systemd');
    expect(running.stdout).toContain('connected');

    rmSync(join(ctx.bin.stateDir, 'running'), { force: true });
    const stopped = await runCli(['service', 'status'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });
    expect(stopped.code).toBe(4);
    expect(stopped.stdout).toContain('stopped');
  }, 120_000);

  it('API-CLI7 uninstall：停止进程树、清理文件、保留配置、重复幂等', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('cli-uninstall');
    const install = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(install.code, install.stderr).toBe(0);
    const pid = readPid(ctx.home);
    expect(pid).not.toBeNull();
    // 等 shim 记录守护派生的子进程（模拟 ACP sleep）
    await waitFor(() => existsSync(join(ctx.bin.stateDir, 'tree-child.pid')), 10_000);
    const childPid = Number.parseInt(readFileSync(join(ctx.bin.stateDir, 'tree-child.pid'), 'utf-8'), 10);
    expect(isProcessAlive(childPid)).toBe(true);

    const first = await runCli(['service', 'uninstall'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });
    expect(first.code).toBe(0);
    expect(isProcessAlive(pid as number)).toBe(false);
    expect(isProcessAlive(childPid)).toBe(false);
    expect(readPid(ctx.home)).toBeNull();
    expect(readDaemonStatus(ctx.home)).toBeNull();
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service'))).toBe(false);
    expect(readConfigToml(ctx.home)).toContain(fixture.rawKey);

    const second = await runCli(['service', 'uninstall'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('未安装');
  }, 120_000);

  it('API-CLI8 logs / logs -f 走 journalctl（未安装 → 4；安装后输出）', async () => {
    const ctx = makeContext();
    const notInstalled = await runCli(['service', 'logs'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });
    expect(notInstalled.code).toBe(4);
    expect(notInstalled.stdout).toContain('未安装');

    const fixture = await createControllerKeyFixture('cli-logs');
    const install = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(install.code, install.stderr).toBe(0);

    const result = await runCli(['service', 'logs'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('fake-journalctl-line');

    const follow = await runCli(['service', 'logs', '-f'], {
      home: ctx.home,
      fakeBin: ctx.bin.dir,
      extraEnv: env(ctx),
      timeoutMs: 2_500,
    });
    expect(follow.stdout).toContain('fake-journalctl-line');
    const calls = readFileSync(join(ctx.bin.dir, 'calls.log'), 'utf-8');
    expect(calls).toContain('journalctl --user -u agent-gear');
    expect(calls).toContain('journalctl --user -u agent-gear -f');

    // ② journalctl 缺失 → 文件兜底；-f 不重复整份日志，并在轮转后切新文件
    const logFile = join(ctx.home, '.zag', 'logs', 'agent-gear.log');
    mkdirSync(join(ctx.home, '.zag', 'logs'), { recursive: true });
    writeFileSync(logFile, 'old-line\n', 'utf-8');
    const fileEnv = env(ctx, { AGENT_GEAR_FAKE_JOURNALCTL_MISSING: '1' });
    const fileLogs = await runCli(['service', 'logs'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: fileEnv });
    expect(fileLogs.code).toBe(0);
    expect(fileLogs.stdout.match(/old-line/g)?.length ?? 0).toBe(1);

    const followPromise = runCli(['service', 'logs', '-f'], {
      home: ctx.home,
      fakeBin: ctx.bin.dir,
      extraEnv: fileEnv,
      timeoutMs: 4_000,
    });
    await new Promise((r) => setTimeout(r, 900));
    writeFileSync(logFile, 'new-line\n', { flag: 'a' });
    await new Promise((r) => setTimeout(r, 900));
    writeFileSync(`${logFile}.1`, readFileSync(logFile));
    writeFileSync(logFile, 'rotated-line\n');
    const followed = await followPromise;
    expect(followed.stdout).toContain('new-line');
    expect(followed.stdout).toContain('rotated-line');
    expect(followed.stdout.match(/old-line/g)?.length ?? 0).toBe(1);

    // 启动前按阈值轮转（再 install 触发 service-managed 启动）
    writeFileSync(logFile, 'x'.repeat(11 * 1024 * 1024), 'utf-8');
    const restart = await runWithKeyStdin(
      ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
    );
    expect(restart.code, restart.stderr).toBe(0);
    expect(existsSync(`${logFile}.1`)).toBe(true);
  }, 180_000);

  it('API-CLI9 PID 迁移与 name 落盘：旧 tmpdir PID 不被判活、不误杀', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('cli-named');
    const legacy = join(tmpdir(), 'agent-gear.pid');
    const dummy: ChildProcess = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    writeFileSync(legacy, String(dummy.pid), 'utf-8');

    try {
      const install = await runWithKeyStdin(
        ['service', 'install', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'named-host'],
        fixture.rawKey,
        { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
      );
      expect(install.code, install.stderr).toBe(0);
      // 旧 PID 仅清理；无关 dummy 仍存活
      expect(existsSync(legacy)).toBe(false);
      expect(isProcessAlive(dummy.pid as number)).toBe(true);

      const pid = readPid(ctx.home);
      expect(pid).not.toBe(dummy.pid);
      expect(isProcessAlive(pid as number)).toBe(true);

      const controllers = await listControllers(fixture.token);
      const row = controllers.find((c) => c.keyId === fixture.keyId);
      expect(row?.hostname).toBe('named-host');
      expect(readConfigToml(ctx.home)).toContain('named-host');

      const status = await runCli(['service', 'status'], { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) });
      expect(status.code).toBe(0);
      expect(status.stdout).toContain(String(pid));
    } finally {
      try {
        dummy.kill('SIGKILL');
      } catch {
        // ignore
      }
      rmSync(legacy, { force: true });
    }
  }, 120_000);
});
