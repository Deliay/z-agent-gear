/**
 * API-CLI 集成测试基建（#727）。
 *
 * 被测「API」= `agent-gear` CLI 命令面 + 既有 controller-api register/heartbeat +
 * 本机守护/文件系统副作用。本文件提供：临时 HOME、fake bin（systemctl/loginctl/
 * journalctl/npm/ssh）、CLI spawn、GraphQL 数据准备与等待/清理工具。
 *
 * 纪律：任何日志/断言证据不得输出 Key 原文（只允许 `keyPrefix`）。
 */
import { spawn, execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrontUser } from '../../support/front-users.js';

export const REPO_ROOT = fileURLToPath(new URL('../../../../..', import.meta.url));
export const CLI_ENTRY = join(REPO_ROOT, 'packages', 'agent-controller', 'dist', 'index.js');
export const CLI_PKG_DIR = join(REPO_ROOT, 'packages', 'agent-controller');

export const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  signal: NodeJS.Signals | null;
  durationMs: number;
}

export interface CliRunOptions {
  home: string;
  fakeBin?: string;
  input?: string;
  timeoutMs?: number;
  extraEnv?: Record<string, string | undefined>;
}

export function assertCliBuilt(): void {
  if (!existsSync(CLI_ENTRY)) {
    throw new Error(
      `agent-gear dist 入口不存在：${CLI_ENTRY}\n请先执行 "pnpm --dir packages/agent-controller run build"。`,
    );
  }
}

/** 每个用例独立的临时 HOME（不读宿主 ~/.zag）。 */
export function createTempHome(): string {
  return mkdtempSync(join(tmpdir(), 'agent-gear-cli-'));
}

export function cleanupTempHome(home: string): void {
  rmSync(home, { recursive: true, force: true });
}

function cliEnv(home: string, fakeBin?: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOG_LEVEL: 'error',
  };
  delete env.ZAG_CONTROLLER_KEY;
  delete env.ZAG_SERVER_ENDPOINT;
  delete env.ZAG_HOST_KEY;
  delete env.ZAG_HOST_ENDPOINT;
  if (fakeBin) {
    env.PATH = `${fakeBin}${delimiter}${env.PATH ?? ''}`;
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

/** 执行 `node dist/index.js ...`，可选写入 stdin。 */
export async function runCli(args: string[], options: CliRunOptions): Promise<CliResult> {
  assertCliBuilt();
  const started = Date.now();
  const env = cliEnv(options.home, options.fakeBin, options.extraEnv);
  return new Promise<CliResult>((resolveResult) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd: REPO_ROOT,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    if (options.input !== undefined) {
      child.stdin?.write(options.input);
    }
    child.stdin?.end();
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, options.timeoutMs ?? 120_000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolveResult({
        code: code ?? 1,
        stdout,
        stderr,
        signal,
        durationMs: Date.now() - started,
      });
    });
  });
}

/** `service install --key-stdin` 的 Key 夹具：写 stdin 后关闭。 */
export function runWithKeyStdin(
  args: string[],
  key: string,
  options: CliRunOptions,
): Promise<CliResult> {
  return runCli(args, { ...options, input: `${key}\n` });
}

export interface FakeBin {
  dir: string;
  stateDir: string;
  logFile: string;
  sshLogFile: string;
  npmRoot: string;
  /** 只含 uname 的 PATH（剥离 node/npm），用于验证真实探针 127 路径。 */
  noNodeBin: string;
}

/** 写入 fake bin（systemctl / loginctl / journalctl / npm / ssh）。 */
export function createFakeBin(): FakeBin {
  const dir = mkdtempSync(join(tmpdir(), 'agent-gear-bin-'));
  const stateDir = join(dir, 'state');
  const logFile = join(dir, 'calls.log');
  const sshLogFile = join(dir, 'ssh-calls.jsonl');
  const npmRoot = join(dir, 'npm-global', 'lib', 'node_modules');
  const noNodeBin = join(dir, 'no-node-bin');
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(npmRoot, { recursive: true });
  mkdirSync(noNodeBin, { recursive: true });
  try {
    symlinkSync(CLI_PKG_DIR, join(npmRoot, 'agent-gear'), 'dir');
  } catch {
    // 已存在
  }
  try {
    // 只有 uname：模拟「远端有 POSIX shell 但无 node/npm」的真实 PATH。
    symlinkSync(existsSync('/bin/uname') ? '/bin/uname' : '/usr/bin/uname', join(noNodeBin, 'uname'));
  } catch {
    // 已存在
  }

  writeExecutable(join(dir, 'systemctl'), SYSTEMCTL_SHIM);
  writeExecutable(join(dir, 'loginctl'), LOGINCTL_SHIM);
  writeExecutable(join(dir, 'journalctl'), JOURNALCTL_SHIM);
  writeExecutable(join(dir, 'npm'), NPM_SHIM);
  writeExecutable(join(dir, 'ssh'), SSH_SHIM);

  return { dir, stateDir, logFile, sshLogFile, npmRoot, noNodeBin };
}

export function fakeBinEnv(bin: FakeBin, extra: Record<string, string> = {}): Record<string, string> {
  return {
    AGENT_GEAR_FAKE_STATE: bin.stateDir,
    AGENT_GEAR_FAKE_LOG: bin.logFile,
    AGENT_GEAR_FAKE_SSH_LOG: bin.sshLogFile,
    AGENT_GEAR_FAKE_NPM_ROOT: bin.npmRoot,
    AGENT_GEAR_FAKE_NO_NODE_PATH: bin.noNodeBin,
    ...extra,
  };
}

export function cleanupFakeBin(bin: FakeBin): void {
  rmSync(bin.dir, { recursive: true, force: true });
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, 'utf-8');
  chmodSync(path, 0o755);
}

export interface SshCallRecord {
  argv: string[];
  input: string;
}

export function readSshCalls(bin: FakeBin): SshCallRecord[] {
  if (!existsSync(bin.sshLogFile)) return [];
  return readFileSync(bin.sshLogFile, 'utf-8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SshCallRecord);
}

/** 读 `~/.zag/config.toml`（不存在返回 null）。 */
export function readConfigToml(home: string): string | null {
  const file = join(home, '.zag', 'config.toml');
  return existsSync(file) ? readFileSync(file, 'utf-8') : null;
}

export function readDaemonStatus(home: string): Record<string, unknown> | null {
  const file = join(home, '.zag', 'run', 'daemon-status.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function readPid(home: string): number | null {
  const file = join(home, '.zag', 'run', 'agent-gear.pid');
  if (!existsSync(file)) return null;
  const pid = Number.parseInt(readFileSync(file, 'utf-8').trim(), 10);
  return Number.isNaN(pid) ? null : pid;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 30_000,
  intervalMs = 200,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timeout after ${timeoutMs}ms`);
}

/** 停掉临时 HOME 下遗留的守护进程（用例清理，防跨用例污染）。 */
export function killDaemonFromHome(home: string): void {
  const pid = readPid(home);
  if (pid && isProcessAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 已退出
    }
  }
  const statePid = join(home, '.agent-gear-fake-daemon.pid');
  if (existsSync(statePid)) {
    try {
      process.kill(Number.parseInt(readFileSync(statePid, 'utf-8'), 10), 'SIGKILL');
    } catch {
      // ignore
    }
  }
}

export interface ControllerKeyFixture {
  keyId: string;
  rawKey: string;
  token: string;
  userId: string;
  username: string;
}

export function keyPrefix(rawKey: string): string {
  return `${rawKey.slice(0, 8)}…(${rawKey.length})`;
}

async function gql<T>(query: string, variables: Record<string, unknown>, token: string): Promise<T> {
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await response.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
  if (!body.data) throw new Error('GraphQL returned no data');
  return body.data;
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) {
      key { id name }
      rawKey
    }
  }
`;

/** 前台用户 + 本地 Key（每用例独立，防状态互污）。 */
export async function createControllerKeyFixture(name = `cli-${Date.now()}`): Promise<ControllerKeyFixture> {
  const user = await createFrontUser();
  const data = await gql<{ createControllerKey: { key: { id: string }; rawKey: string } }>(
    CREATE_KEY,
    { input: { name, type: 'local' } },
    user.token,
  );
  return {
    keyId: data.createControllerKey.key.id,
    rawKey: data.createControllerKey.rawKey,
    token: user.token,
    userId: user.userId,
    username: user.username,
  };
}

export interface ControllerRow {
  id: string;
  keyId: string | null;
  status: string;
  hostname: string;
  lastHeartbeatAt?: string | null;
}

const CONTROLLERS = `
  query Controllers {
    controllers {
      id
      keyId
      status
      hostname
      lastHeartbeatAt
    }
  }
`;

export async function listControllers(token: string): Promise<ControllerRow[]> {
  const data = await gql<{ controllers: ControllerRow[] }>(CONTROLLERS, {}, token);
  return data.controllers;
}

/** 是否需要 Aspire 服务（缺 env 时显式失败，避免假绿）。 */
export function requireServices(): void {
  if (!process.env.INTERNAL_API_TOKEN) {
    throw new Error('API-CLI 测试需要 INTERNAL_API_TOKEN（Aspire 注入；aspire describe agent-api）。');
  }
}

/** Linux-only（服务管理器 shim 基于 POSIX shell）；非 Linux 整组 skip 且输出原因。 */
export const IS_LINUX = process.platform === 'linux';
export const NON_LINUX_REASON = `API-CLI 组仅在 Linux runner 执行（当前 ${process.platform}）：服务管理器 shim 基于 POSIX shell；macOS/Windows 由模板单测 + 真机验收覆盖。`;

const SYSTEMCTL_SHIM = `#!/bin/sh
printf 'systemctl %s\\n' "$*" >> "$AGENT_GEAR_FAKE_LOG"
STATE="$AGENT_GEAR_FAKE_STATE"
mkdir -p "$STATE"
if [ "$1" = "--user" ]; then shift; fi
cmd="$1"
case "$cmd" in
  daemon-reload) exit 0 ;;
  enable)
    UNIT="$HOME/.config/systemd/user/agent-gear.service"
    [ -f "$UNIT" ] || exit 1
    touch "$STATE/enabled"
    exit 0 ;;
  disable)
    if [ -f "$HOME/.zag/run/agent-gear.pid" ]; then
      PID=$(cat "$HOME/.zag/run/agent-gear.pid")
      pkill -P "$PID" 2>/dev/null
      kill -TERM "$PID" 2>/dev/null
      sleep 0.4
      kill -KILL "$PID" 2>/dev/null
    fi
    rm -f "$STATE/running" "$STATE/enabled"
    exit 0 ;;
  is-active)
    if [ -f "$STATE/running" ]; then echo active; exit 0; fi
    echo inactive; exit 3 ;;
  start)
    UNIT="$HOME/.config/systemd/user/agent-gear.service"
    [ -f "$UNIT" ] || exit 1
    EXEC=$(sed -n 's/^ExecStart=//p' "$UNIT")
    UNIT_PATH=$(sed -n 's/^Environment="PATH=//p' "$UNIT" | sed 's/"$//')
    [ -n "$UNIT_PATH" ] && PATH="$UNIT_PATH:$PATH" && export PATH
    mkdir -p "$HOME/.zag/logs"
    # 模拟真实服务管理器：shell 为进程组组长，node 与其派生的 sleep 子进程同组。
    setsid sh -c "$EXEC & NODE_PID=\\$!; sleep 300 & echo \\$! > \\"$STATE/tree-child.pid\\"; wait \\$NODE_PID" >> "$HOME/.zag/logs/agent-gear.log" 2>&1 &
    echo $! > "$STATE/daemon.pid"
    touch "$STATE/running"
    exit 0 ;;
  stop) rm -f "$STATE/running"; exit 0 ;;
  *) exit 0 ;;
esac
`;

const LOGINCTL_SHIM = `#!/bin/sh
printf 'loginctl %s\\n' "$*" >> "$AGENT_GEAR_FAKE_LOG"
echo "Linger=no"
exit 0
`;

const JOURNALCTL_SHIM = `#!/bin/sh
printf 'journalctl %s\\n' "$*" >> "$AGENT_GEAR_FAKE_LOG"
if [ -n "$AGENT_GEAR_FAKE_JOURNALCTL_MISSING" ]; then exit 1; fi
if [ "$1" = "--version" ]; then echo "systemd 255"; exit 0; fi
echo "fake-journalctl-line"
if [ "$4" = "-f" ] || [ "$3" = "-f" ]; then
  while true; do sleep 1; done
fi
exit 0
`;

const NPM_SHIM = `#!/bin/sh
printf 'npm %s\\n' "$*" >> "$AGENT_GEAR_FAKE_LOG"
case "$1" in
  --version|-v) echo "10.2.4"; exit 0 ;;
  root)
    if [ -n "$AGENT_GEAR_FAKE_NPM_ROOT" ]; then echo "$AGENT_GEAR_FAKE_NPM_ROOT"; exit 0; fi
    echo "/usr/local/lib/node_modules"; exit 0 ;;
  i|install) exit 0 ;;
  *) exit 0 ;;
esac
`;

const SSH_SHIM = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const argv = process.argv.slice(2);
let input = '';
try { input = fs.readFileSync(0, 'utf8'); } catch { input = ''; }
if (process.env.AGENT_GEAR_FAKE_SSH_LOG) {
  fs.appendFileSync(process.env.AGENT_GEAR_FAKE_SSH_LOG, JSON.stringify({ argv, input }) + '\\n');
}

const separator = argv.indexOf('--');
const rest = separator >= 0 ? argv.slice(separator + 2) : argv;
const command = rest.join(' ');
const mode = process.env.AGENT_GEAR_FAKE_SSH_MODE || 'passthrough';
const stateDir = process.env.AGENT_GEAR_FAKE_STATE || require('node:os').tmpdir();
try { fs.mkdirSync(stateDir, { recursive: true }); } catch {}

const write = (text) => process.stdout.write(text);
const entryLine = 'ZAG_ENTRY={"node":"/usr/bin/node","entry":"/tmp/agent-gear-dist/index.js"}\\n';

if (mode.startsWith('error:')) {
  const code = Number(mode.split(':')[1] || '255');
  process.stderr.write('fake ssh error\\n');
  process.exit(Number.isFinite(code) ? code : 255);
}

if (mode.startsWith('canned:')) {
  const flavor = mode.split(':')[1];
  const isServiceInstall = command.includes('service') && command.includes('install');
  const isProbe = command.includes('uname -s') || command.includes('cmd /c ver') || command.includes('ZAG_PS_OK');
  const isInstallScript = !isServiceInstall && !isProbe;
  const markerFile = require('node:path').join(stateDir, 'node-installed');

  if (isServiceInstall) {
    if (flavor === 'invalid-key') process.exit(7);
    if (flavor === 'health-timeout') process.exit(6);
    if (flavor === 'start-fail') { process.stderr.write('[SERVICE_START_FAILED] failed\\n'); process.exit(3); }
    if (flavor === 'config-fail') { process.stderr.write('[CONFIG_WRITE_FAILED] failed\\n'); process.exit(3); }
    process.exit(0);
  }
  if (isInstallScript) {
    if (flavor === 'fail-install') {
      process.stderr.write('npm ERR! install failed\\n');
      process.exit(5);
    }
    try { fs.writeFileSync(markerFile, '1'); } catch {}
    write(entryLine);
    process.exit(0);
  }

  // P1 探针：按 shape 精确应答，让 POSIX→CMD→PowerShell 的逐层判别只命中目标形态。
  const looksPosix = command.includes('uname -s');
  const looksCmd = command.includes('cmd /c ver');
  const looksPowerShell = command.includes('ZAG_PS_OK');
  if (flavor === 'cmd') {
    if (!looksCmd) process.exit(255);
    write('Microsoft Windows [Version 10.0.19045.3803]\\r\\nv20.11.1\\r\\n10.2.4\\r\\n');
    process.exit(0);
  }
  if (flavor === 'powershell') {
    if (!looksPowerShell) process.exit(255);
    write('v20.11.1\\n10.2.4\\nZAG_PS_OK\\n');
    process.exit(0);
  }
  if (!looksPosix) process.exit(255);
  // 保真：真实 POSIX 探针在缺 node/npm 时最后一条命令退出码为 127，即使 stdout 已输出 Linux。
  if (flavor === 'posix-low') { write('Linux\\nv18.19.0\\n10.2.4\\n'); process.exit(0); }
  if (flavor === 'posix-nonode') {
    if (!fs.existsSync(markerFile)) {
      write('Linux\\nnode: command not found\\nnpm: command not found\\n');
      process.exit(127);
    }
    write('Linux\\nv20.11.1\\n10.2.4\\n'); process.exit(0);
  }
  write('Linux\\nv20.11.1\\n10.2.4\\n'); process.exit(0);
}

const noNodePath = process.env.AGENT_GEAR_FAKE_NO_NODE_PATH;
const spawnEnv = mode === 'passthrough-nonode' && noNodePath
  ? { ...process.env, PATH: noNodePath }
  : process.env;
const result = spawnSync('/bin/sh', ['-c', command], {
  input,
  env: spawnEnv,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
});
process.stdout.write(result.stdout || '');
process.stderr.write(result.stderr || '');
process.exit(result.status === null ? 1 : result.status);
`;
