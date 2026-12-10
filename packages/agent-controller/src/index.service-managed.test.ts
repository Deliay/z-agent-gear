import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Server as SocketServer } from 'socket.io';

const PKG_DIR = resolve(__dirname, '..');
const ENTRY = join(PKG_DIR, 'src', 'index.ts');

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

function spawnCli(home: string, args: string[]): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, LOG_LEVEL: 'error' };
  delete env.ZAG_CONTROLLER_KEY;
  delete env.ZAG_SERVER_ENDPOINT;
  return spawn(process.execPath, ['--import', 'tsx', ENTRY, ...args], {
    cwd: PKG_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.killed) return;
  child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 100));
}

interface FakeServer {
  endpoint: string;
  close: () => Promise<void>;
}

/** 最小 Socket.IO 服务端：接受连接即可触发 CLI 的 `connect` 生命周期。 */
async function startFakeServer(): Promise<FakeServer> {
  const httpServer: HttpServer = createServer();
  const io = new SocketServer(httpServer, { transports: ['websocket'] });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  const { port } = httpServer.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    close: async () => {
      await io.close();
      await new Promise<void>((r) => httpServer.close(() => r()));
    },
  };
}

/**
 * T-SVC9 / API-CLI19：`--service-managed` 门控。
 *
 * 默认前台（无标记）不写 `daemon-status.json`、不创建守护日志文件；
 * 带标记（仅三平台模板注入）注入状态回调并执行启动前日志轮转。
 */
describe('index.ts --service-managed 门控（T-SVC9）', () => {
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  let home: string;
  let server: FakeServer;

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'zag-index-managed-'));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    server = await startFakeServer();
  });

  afterEach(async () => {
    process.env.HOME = originalHome;
    process.env.USERPROFILE = originalUserProfile;
    await server.close();
    rmSync(home, { recursive: true, force: true });
  });

  it('默认前台：不创建 daemon-status.json / logs 目录', async () => {
    const child = spawnCli(home, ['--server', server.endpoint, '--key', 'zag_k_1_test', '--name', 'fg']);
    try {
      await waitFor(() => existsSync(join(home, '.zag', 'run', 'agent-gear.pid')));
      await new Promise((r) => setTimeout(r, 1_200));
      expect(existsSync(join(home, '.zag', 'run', 'daemon-status.json'))).toBe(false);
      expect(existsSync(join(home, '.zag', 'logs'))).toBe(false);
    } finally {
      await stop(child);
    }
  }, 20_000);

  it('--service-managed：写入 daemon-status.json（connecting/connected）并创建日志文件', async () => {
    const child = spawnCli(home, [
      '--server', server.endpoint,
      '--key', 'zag_k_1_test',
      '--name', 'managed',
      '--service-managed',
    ]);
    try {
      await waitFor(() => existsSync(join(home, '.zag', 'run', 'daemon-status.json')));
      expect(existsSync(join(home, '.zag', 'run', 'daemon-status.json'))).toBe(true);
      expect(existsSync(join(home, '.zag', 'logs', 'agent-gear.log'))).toBe(true);
    } finally {
      await stop(child);
    }
  }, 20_000);

  it('--service-managed 不出现在 --help（内部隐藏参数）', async () => {
    const { execFileSync } = await import('node:child_process');
    const help = execFileSync(process.execPath, ['--import', 'tsx', ENTRY, '--help'], {
      cwd: PKG_DIR,
      env: { ...process.env, HOME: home },
      encoding: 'utf-8',
    });
    expect(help).toContain('service');
    expect(help).toContain('ssh-bootstrap');
    expect(help).not.toContain('--service-managed');
  }, 20_000);
});
