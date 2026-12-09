/**
 * API-CLI10~17：SSH 三段远端引导（独立 spec §4.2）。
 *
 * fake `ssh` 两种形态：
 * - `passthrough`：解析 `--` 后 target 与命令，在本机以同一临时 HOME/PATH 执行（P2b 真正走 service install）；
 * - `canned:*`：返回预置探针/入口/错误或指定退出码（CMD/PowerShell/失败分支）。
 * 两种模式都完整记录 argv/stdin，**Key 断言以记录为准**（Key 零 argv/脚本正文）。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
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
  killDaemonFromHome,
  readConfigToml,
  readDaemonStatus,
  readPid,
  readSshCalls,
  requireServices,
  runCli,
  runWithKeyStdin,
  type FakeBin,
} from './support/agent-gear-cli.js';

const cleanups: Array<() => void> = [];

interface Context {
  home: string;
  bin: FakeBin;
}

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

function env(ctx: Context, extra: Record<string, string> = {}): Record<string, string> {
  return fakeBinEnv(ctx.bin, extra);
}

describe.skipIf(!IS_LINUX)(`API-CLI10~17 SSH 三段引导 ${IS_LINUX ? '' : `（跳过：${NON_LINUX_REASON}）`}`, () => {
  it('API-CLI10 黄金路径（POSIX passthrough）：恰 3 次 ssh、P2a 零 Key、P2b 纯 Key、远端上线', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('ssh-golden');
    const result = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'ssh-host'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx), timeoutMs: 150_000 },
    );
    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('已上线');

    const calls = readSshCalls(ctx.bin);
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.argv).toContain('-T');
      const sep = call.argv.indexOf('--');
      expect(sep).toBeGreaterThanOrEqual(0);
      expect(call.argv[sep + 1]).toBe('user@localhost');
    }
    // P1 输出 OS/Shell/Node 隐含在 stdout 阶段信息中
    // P2a：脚本经 stdin，正文零 Key
    expect(calls[1]?.input).toContain('npm i -g agent-gear@latest');
    expect(calls[1]?.input).not.toContain(fixture.rawKey);
    expect(calls[1]?.argv.join(' ')).not.toContain(fixture.rawKey);
    // P2b：stdin 恰为纯 Key（允许末尾换行）
    expect(calls[2]?.input.trim()).toBe(fixture.rawKey);
    expect(calls[2]?.argv.join(' ')).not.toContain(fixture.rawKey);

    const config = readConfigToml(ctx.home) ?? '';
    expect(config).toContain(fixture.rawKey);
    if (process.platform !== 'win32') {
      expect(statSync(join(ctx.home, '.zag', 'config.toml')).mode & 0o777).toBe(0o600);
    }
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service'))).toBe(true);
    expect(readDaemonStatus(ctx.home)?.state).toBe('connected');
  }, 180_000);

  it('API-CLI11 目标白名单与选项注入：非法零 ssh 调用；合法进入三段', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('ssh-target');
    const invalid = [
      '-oProxyCommand=touch /tmp/x',
      'user;id',
      'user@host;id',
      'user@host $(id)',
      ' user@host',
      'user@',
      '@host',
    ];
    for (const target of invalid) {
      const result = await runWithKeyStdin(
        ['ssh-bootstrap', target, '--server', CONTROLLER_API_URL, '--key-stdin'],
        fixture.rawKey,
        { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx) },
      );
      expect(result.code, target).toBe(5);
      expect(result.stderr).toContain('SSH_TARGET_INVALID');
    }
    expect(readSshCalls(ctx.bin)).toHaveLength(0);

    for (const target of ['my-dev-box', 'user@127.0.0.1', 'user@[2001:db8::1]']) {
      const result = await runWithKeyStdin(
        ['ssh-bootstrap', target, '--server', CONTROLLER_API_URL, '--key-stdin'],
        fixture.rawKey,
        { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: 'canned:posix' }) },
      );
      expect(result.code, `${target}: ${result.stderr}`).toBe(0);
    }
    const calls = readSshCalls(ctx.bin);
    expect(calls.length).toBe(9);
    for (const call of calls) {
      const sep = call.argv.indexOf('--');
      expect(call.argv[sep + 1]).toMatch(/^(my-dev-box|user@127\.0\.0\.1|user@\[2001:db8::1\])$/);
      expect(call.argv.some((arg) => arg.startsWith('-o'))).toBe(false);
    }
  }, 120_000);

  it('API-CLI12 三形态 shell 装配：CMD/PowerShell/POSIX 各自启动命令正确', async () => {
    // P1 逐层探针：POSIX 命中 1 次、CMD 命中前失败 1 次、PowerShell 命中前失败 2 次；
    // 之后各 1 次 P2a + 1 次 P2b。
    const cases: Array<{ mode: string; expectArgv: string[]; expectInput?: string; probeCalls: number }> = [
      { mode: 'canned:posix', expectArgv: ['sh', '-s'], expectInput: 'npm i -g agent-gear@latest', probeCalls: 1 },
      {
        mode: 'canned:powershell',
        expectArgv: ['powershell', '-NoProfile', '-NonInteractive', '-Command', '-'],
        expectInput: 'ConvertTo-Json',
        probeCalls: 3,
      },
      { mode: 'canned:cmd', expectArgv: ['cmd', '/c'], probeCalls: 2 },
    ];
    for (const spec of cases) {
      const ctx = makeContext();
      const fixture = await createControllerKeyFixture(`ssh-${spec.mode.split(':')[1]}`);
      const result = await runWithKeyStdin(
        ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin'],
        fixture.rawKey,
        { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: spec.mode }) },
      );
      expect(result.code, `${spec.mode}: ${result.stderr}`).toBe(0);
      const calls = readSshCalls(ctx.bin);
      expect(calls).toHaveLength(spec.probeCalls + 2);
      const p2a = calls[spec.probeCalls];
      const p2b = calls[calls.length - 1];
      for (const part of spec.expectArgv) {
        expect(p2a?.argv).toContain(part);
      }
      if (spec.expectInput) expect(p2a?.input).toContain(spec.expectInput);
      if (spec.mode === 'canned:cmd') {
        expect(p2a?.input ?? '').toBe('');
        expect(p2a?.argv.join(' ')).not.toContain('\n');
      }
      // 三形态均只走 P2b stdin 传 Key
      expect(p2b?.input.trim()).toBe(fixture.rawKey);
      expect(p2b?.argv.join(' ')).not.toContain(fixture.rawKey);
    }
  }, 120_000);

  it('API-CLI13 远端 Node 缺失/过低 → 2；--install-node 时 P2a 含安装分支并续跑', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('ssh-nonode');

    const missing = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: 'canned:posix-nonode' }) },
    );
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('NODE_MISSING');
    expect(readSshCalls(ctx.bin)).toHaveLength(1);

    const low = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: 'canned:posix-low' }) },
    );
    expect(low.code).toBe(2);
    expect(low.stderr).toContain('NODE_VERSION_TOO_LOW');

    rmSync(ctx.bin.sshLogFile, { force: true });
    rmSync(join(ctx.bin.stateDir, 'ssh-call-count'), { force: true });
    const installed = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin', '--install-node'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: 'canned:posix-nonode' }) },
    );
    expect(installed.code, installed.stderr).toBe(0);
    const calls = readSshCalls(ctx.bin);
    expect(calls.length).toBe(4);
    expect(calls[1]?.input).toContain('setup_20.x');

    // 真实探针路径：远端有 POSIX shell、PATH 中剥离 node/npm → 退出码 127 + stdout Linux
    const realCtx = makeContext();
    const real = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      {
        home: realCtx.home,
        fakeBin: realCtx.bin.dir,
        extraEnv: env(realCtx, { AGENT_GEAR_FAKE_SSH_MODE: 'passthrough-nonode' }),
      },
    );
    expect(real.code, real.stderr).toBe(2);
    expect(real.stderr).toContain('NODE_MISSING');
    expect(readSshCalls(realCtx.bin)).toHaveLength(1);
  }, 150_000);

  it('API-CLI14 远端安装失败 → 5 REMOTE_INSTALL_FAILED，不进入 P2b', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('ssh-install-fail');
    const result = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: 'canned:fail-install' }) },
    );
    expect(result.code).toBe(5);
    expect(result.stderr).toContain('REMOTE_INSTALL_FAILED');
    expect(result.stdout).not.toContain('已上线');
    const calls = readSshCalls(ctx.bin);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.input).not.toContain(fixture.rawKey);
  }, 90_000);

  it.each([
    ['canned:config-fail', 3, 'CONFIG_WRITE_FAILED'],
    ['canned:start-fail', 3, 'SERVICE_START_FAILED'],
    ['canned:health-timeout', 6, 'HEALTH_CHECK_TIMEOUT'],
    ['canned:invalid-key', 7, 'INVALID_KEY'],
  ])('API-CLI15 远端错误传播：%s → exit %s', async (mode, expectedCode, marker) => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('ssh-error');
    const result = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin'],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: mode }) },
    );
    expect(result.code).toBe(expectedCode);
    expect(result.stderr).toContain(marker);
    expect(result.stdout).not.toContain('已上线');
    // INVALID_KEY 不空等超时
    if (expectedCode === 7) expect(result.durationMs).toBeLessThan(20_000);
  }, 90_000);

  it('API-CLI16 重复执行幂等：远端 unit 恰一份、配置更新、第二次 0', async () => {
    const ctx = makeContext();
    const first = await createControllerKeyFixture('ssh-repeat-1');
    const second = await createControllerKeyFixture('ssh-repeat-2');

    const r1 = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'first'],
      first.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx), timeoutMs: 150_000 },
    );
    expect(r1.code, r1.stderr).toBe(0);

    const r2 = await runWithKeyStdin(
      ['ssh-bootstrap', 'user@localhost', '--server', CONTROLLER_API_URL, '--key-stdin', '--name', 'second'],
      second.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx), timeoutMs: 150_000 },
    );
    expect(r2.code, r2.stderr).toBe(0);

    const config = readConfigToml(ctx.home) ?? '';
    expect(config).toContain(second.rawKey);
    expect(config).toContain('second');
    expect(existsSync(join(ctx.home, '.config', 'systemd', 'user', 'agent-gear.service'))).toBe(true);
    expect(readPid(ctx.home)).not.toBeNull();
    const calls = readSshCalls(ctx.bin);
    expect(calls.length).toBe(6);
  }, 240_000);

  it('API-CLI17 转义/端口/identity：argv 直传、name/server 安全、无本地副作用', async () => {
    const ctx = makeContext();
    const fixture = await createControllerKeyFixture('ssh-escape');
    const pwn = '/tmp/zag-pwn-test';
    rmSync(pwn, { force: true });

    const result = await runWithKeyStdin(
      [
        'ssh-bootstrap', 'user@localhost',
        '--port', '2222',
        '--identity', join(ctx.home, '.ssh', 'id_test'),
        '--server', 'https://example.com/path?a=1&b=2',
        '--name', `a'b"c$(touch ${pwn})`,
        '--key-stdin',
      ],
      fixture.rawKey,
      { home: ctx.home, fakeBin: ctx.bin.dir, extraEnv: env(ctx, { AGENT_GEAR_FAKE_SSH_MODE: 'canned:cmd' }) },
    );
    expect(result.code, result.stderr).toBe(0);
    const calls = readSshCalls(ctx.bin);
    for (const call of calls) {
      expect(call.argv).toContain('-p');
      expect(call.argv).toContain('2222');
      expect(call.argv).toContain('-i');
      expect(call.argv).toContain(join(ctx.home, '.ssh', 'id_test'));
    }
    const p2b = calls[calls.length - 1]?.argv.join(' ') ?? '';
    expect(p2b).toContain('service install');
    expect(p2b).toContain('https://example.com/path?a=1&b=2');
    // name 以字面值到达远端 argv（双引号按 cmd 规则双写），且无本地命令执行副作用
    expect(p2b).toContain(`a'b""c$(touch ${pwn})`);
    expect(existsSync(pwn)).toBe(false);
    expect(calls[calls.length - 1]?.input.trim()).toBe(fixture.rawKey);
  }, 90_000);
});
