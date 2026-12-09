/**
 * API-CLI18：Web 上线检测数据源（既有 GraphQL `controllers` 零变更）。
 *
 * 注册后按 `keyId` 命中 `status='online'`；进程退出后 `status!='online'`。
 * 字段集满足前端指示器：id / keyId / status / hostname（+ lastHeartbeatAt）。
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
  isProcessAlive,
  listControllers,
  readPid,
  requireServices,
  waitFor,
} from './support/agent-gear-cli.js';

function spawnForeground(home: string, args: string[], fakeBin?: string): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, LOG_LEVEL: 'error' };
  delete env.ZAG_CONTROLLER_KEY;
  delete env.ZAG_SERVER_ENDPOINT;
  if (fakeBin) env.PATH = `${fakeBin}:${env.PATH ?? ''}`;
  return spawn(process.execPath, [CLI_ENTRY, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.killed) return;
  child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 50));
}

describe.skipIf(!IS_LINUX)(`API-CLI18 上线检测数据源 ${IS_LINUX ? '' : `（跳过：${NON_LINUX_REASON}）`}`, () => {
  const homes: string[] = [];
  afterEach(() => {
    while (homes.length > 0) rmSync(homes.pop() as string, { recursive: true, force: true });
  });

  it('controllers 按 keyId 在线/离线，字段集满足前端指示器', async () => {
    requireServices();
    assertCliBuilt();
    const home = mkdtempSync(join(tmpdir(), 'agent-gear-online-'));
    homes.push(home);
    const fixture = await createControllerKeyFixture('web-online');
    const child = spawnForeground(home, [
      '--server', CONTROLLER_API_URL,
      '--key', fixture.rawKey,
      '--name', 'web-online-host',
    ]);
    try {
      await waitFor(async () => {
        const rows = await listControllers(fixture.token);
        return rows.some((row) => row.keyId === fixture.keyId && row.status === 'online');
      }, 30_000);

      const online = (await listControllers(fixture.token)).find((row) => row.keyId === fixture.keyId);
      expect(online).toMatchObject({ keyId: fixture.keyId, status: 'online', hostname: 'web-online-host' });
      expect(online?.id).toBeTruthy();

      const pid = readPid(home);
      expect(pid).not.toBeNull();
      expect(isProcessAlive(pid as number)).toBe(true);
    } finally {
      await stop(child);
    }

    await waitFor(async () => {
      const rows = await listControllers(fixture.token);
      const row = rows.find((candidate) => candidate.keyId === fixture.keyId);
      return !row || row.status !== 'online';
    }, 30_000);
    const offline = (await listControllers(fixture.token)).find((row) => row.keyId === fixture.keyId);
    expect(offline?.status).not.toBe('online');
    expect(existsSync(join(home, '.zag', 'run', 'daemon-status.json'))).toBe(false);
  }, 90_000);
});
