/**
 * API-CLI19：默认前台链路零回归（守护标记门控）。
 *
 * 不传 `--service-managed`：
 * - 注册/心跳与既有行为一致（controller online）；
 * - 临时 HOME 下不创建 `run/daemon-status.json`、不创建守护日志文件、
 *   无启动日志轮转、无新回调副作用；
 * - 守护模板（API-CLI1 断言 + T-SVC2 单测）才是 `--service-managed` 唯一启用点。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI_ENTRY,
  CONTROLLER_API_URL,
  IS_LINUX,
  NON_LINUX_REASON,
  assertCliBuilt,
  createControllerKeyFixture,
  listControllers,
  readPid,
  requireServices,
  waitFor,
} from './support/agent-gear-cli.js';

function spawnForeground(home: string, args: string[]): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, LOG_LEVEL: 'error' };
  delete env.ZAG_CONTROLLER_KEY;
  delete env.ZAG_SERVER_ENDPOINT;
  return spawn(process.execPath, [CLI_ENTRY, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.killed) return;
  child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 50));
}

describe.skipIf(!IS_LINUX)(`API-CLI19 默认前台零副作用回归 ${IS_LINUX ? '' : `（跳过：${NON_LINUX_REASON}）`}`, () => {
  const homes: string[] = [];
  afterEach(() => {
    while (homes.length > 0) rmSync(homes.pop() as string, { recursive: true, force: true });
  });

  it('默认前台：注册/心跳正常，且不写状态文件/不轮转日志', async () => {
    requireServices();
    assertCliBuilt();
    const home = mkdtempSync(join(tmpdir(), 'agent-gear-fg-'));
    homes.push(home);
    const fixture = await createControllerKeyFixture('fg-regression');
    const child = spawnForeground(home, [
      '--server', CONTROLLER_API_URL,
      '--key', fixture.rawKey,
      '--name', 'foreground-host',
    ]);
    try {
      await waitFor(async () => {
        const rows = await listControllers(fixture.token);
        return rows.some((row) => row.keyId === fixture.keyId && row.status === 'online');
      }, 30_000);

      expect(existsSync(join(home, '.zag', 'run', 'agent-gear.pid'))).toBe(true);
      expect(readPid(home)).not.toBeNull();
      // 门控：默认前台零状态文件、零守护日志目录
      expect(existsSync(join(home, '.zag', 'run', 'daemon-status.json'))).toBe(false);
      expect(existsSync(join(home, '.zag', 'logs'))).toBe(false);
    } finally {
      await stop(child);
    }

    await waitFor(async () => {
      const rows = await listControllers(fixture.token);
      const row = rows.find((candidate) => candidate.keyId === fixture.keyId);
      return !row || row.status !== 'online';
    }, 30_000);
  }, 90_000);

  it('--help 不暴露内部隐藏参数，且 service/ssh-bootstrap 已注册', async () => {
    const { execFileSync } = await import('node:child_process');
    const home = mkdtempSync(join(tmpdir(), 'agent-gear-help-'));
    homes.push(home);
    const help = execFileSync(process.execPath, [CLI_ENTRY, '--help'], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      encoding: 'utf-8',
    });
    expect(help).toContain('service');
    expect(help).toContain('ssh-bootstrap');
    expect(help).not.toContain('--service-managed');
  }, 30_000);
});
