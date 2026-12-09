import { ServiceError, MIN_NODE_MAJOR } from '../errors.js';
import type { CommandRunner, ProbeResult, RemoteOs, ParsedTarget } from '../types.js';
import { sshExec, type SshExecResult } from './transport.js';

export const POSIX_PROBE_COMMAND = ['uname', '-s', ';', 'node', '--version', ';', 'npm', '--version'];
export const CMD_PROBE_COMMAND = ['cmd', '/c', 'ver & node --version & npm --version'];
export const POWERSHELL_PROBE_COMMAND = [
  'powershell',
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  'node --version; npm --version; Write-Output ZAG_PS_OK',
];

const NODE_VERSION_PATTERN = /v(\d+)\.(\d+)\.(\d+)/;
const NPM_VERSION_PATTERN = /\b(\d+\.\d+\.\d+)\b/;

export interface ProbeRemoteOptions {
  target: ParsedTarget;
  port?: number;
  identity?: string;
  runner: CommandRunner;
  timeoutMs?: number;
}

/** 从 shell 探针输出提取 Node/npm（导出便于单测）。 */
export function parseNodeInfo(stdout: string): { nodeVersion?: string; nodeMissing: boolean; nodeVersionTooLow: boolean; npmAvailable: boolean } {
  const nodeMatch = NODE_VERSION_PATTERN.exec(stdout);
  const nodeVersion = nodeMatch ? `v${nodeMatch[1]}.${nodeMatch[2]}.${nodeMatch[3]}` : undefined;
  const nodeMissing = !nodeVersion;
  const nodeVersionTooLow = nodeVersion ? Number.parseInt(nodeVersion.slice(1).split('.')[0] ?? '0', 10) < MIN_NODE_MAJOR : false;
  // npm 版本为独立的三段数字（排除 node 版本行）
  const withoutNode = nodeVersion ? stdout.replace(nodeMatch![0], '') : stdout;
  const npmAvailable = NPM_VERSION_PATTERN.test(withoutNode) && !/command not found|not recognized|ZAG_NPM_MISSING/i.test(withoutNode);
  return { nodeVersion, nodeMissing, nodeVersionTooLow, npmAvailable };
}

/** 判别 POSIX 形态（`uname -s` 输出 Linux/Darwin）。 */
export function parsePosixProbe(stdout: string): { os: RemoteOs; node: ReturnType<typeof parseNodeInfo> } | null {
  const firstLine = stdout.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? '';
  const os: RemoteOs | null = firstLine.startsWith('Linux') ? 'linux' : firstLine.startsWith('Darwin') ? 'macos' : null;
  if (!os) return null;
  return { os, node: parseNodeInfo(stdout) };
}

function isWindowsOutput(stdout: string): boolean {
  return /Microsoft Windows|Windows \[Version/i.test(stdout);
}

/** SSH 连接/认证类失败特征（与「远端 OS/Shell 不支持」区分）。 */
const SSH_CONNECTION_FAILURE_PATTERN =
  /permission denied|authentication failed|could not resolve|connection refused|connection timed out|operation timed out|host key verification|no route to host|connection closed|kex_exchange_identification|network is unreachable/i;

/**
 * 探针全部失败时的分类：
 * - 任一输出命中连接/认证错误，或所有调用均为 ssh 通用失败码 255 → `SSH_CONNECT_FAILED`（5）；
 * - 其余（远端 shell 无法判别）→ `REMOTE_OS_UNSUPPORTED`（5）。
 */
export function classifyProbeFailure(results: Array<{ code: number; stderr: string; stdout: string }>): ServiceError {
  const text = results.map((r) => `${r.stderr}\n${r.stdout}`).join('\n');
  if (SSH_CONNECTION_FAILURE_PATTERN.test(text) || results.every((r) => r.code === 255)) {
    return new ServiceError(
      'SSH_CONNECT_FAILED',
      'SSH connection/authentication failed while probing the remote host.',
      'Check host reachability, SSH keys/agent, known_hosts and that OpenSSH Server is enabled.',
    );
  }
  return new ServiceError(
    'REMOTE_OS_UNSUPPORTED',
    'Unable to detect a supported remote OS/shell (POSIX / CMD / PowerShell probes all failed).',
    'Ensure the target host is Linux/macOS/Windows with OpenSSH Server enabled and a usable default shell.',
  );
}

/**
 * P1 多形态探针（契约 §3.2，D7）。
 *
 * 逐层独立 `ssh -T` 调用：POSIX `uname -s` → CMD `cmd /c ver` →
 * PowerShell `-NoProfile -NonInteractive` 单表达式。全部失败 → `REMOTE_OS_UNSUPPORTED`。
 */
export async function probeRemote(options: ProbeRemoteOptions): Promise<ProbeResult> {
  const base = {
    target: options.target,
    ...(options.port !== undefined ? { port: options.port } : {}),
    ...(options.identity ? { identity: options.identity } : {}),
    runner: options.runner,
    timeoutMs: options.timeoutMs ?? 60_000,
  };

  // 1) POSIX
  const posix: SshExecResult = await sshExec({ ...base, remoteCommand: POSIX_PROBE_COMMAND });
  const posixParsed = parsePosixProbe(posix.stdout);
  // Shell 判别只看 stdout 的 OS 行：探针尾部 node/npm 缺失会把退出码抬到 127，
  // 但 stdout 已证明默认 shell 是 POSIX——此时应继续按 parseNodeInfo 报 NODE_MISSING。
  if (posixParsed) {
    return {
      os: posixParsed.os,
      shell: 'POSIX',
      ...(posixParsed.node.nodeVersion ? { nodeVersion: posixParsed.node.nodeVersion } : {}),
      nodeMissing: posixParsed.node.nodeMissing,
      nodeVersionTooLow: posixParsed.node.nodeVersionTooLow,
      npmAvailable: posixParsed.node.npmAvailable,
      raw: { os: posix.stdout, node: posix.stdout, npm: posix.stdout },
    };
  }

  // 2) CMD
  const cmd = await sshExec({ ...base, remoteCommand: CMD_PROBE_COMMAND });
  // 同理：`ver` 成功但 node/npm 缺失会使退出码非 0；Windows 版本行出现即认定 CMD。
  if (isWindowsOutput(cmd.stdout)) {
    const node = parseNodeInfo(cmd.stdout);
    return {
      os: 'windows',
      shell: 'CMD',
      ...(node.nodeVersion ? { nodeVersion: node.nodeVersion } : {}),
      nodeMissing: node.nodeMissing,
      nodeVersionTooLow: node.nodeVersionTooLow,
      npmAvailable: node.npmAvailable,
      raw: { os: cmd.stdout, node: cmd.stdout, npm: cmd.stdout },
    };
  }

  // 3) PowerShell
  const powershell = await sshExec({ ...base, remoteCommand: POWERSHELL_PROBE_COMMAND });
  if (powershell.stdout.includes('ZAG_PS_OK') || isWindowsOutput(powershell.stdout)) {
    const node = parseNodeInfo(powershell.stdout);
    return {
      os: 'windows',
      shell: 'PowerShell',
      ...(node.nodeVersion ? { nodeVersion: node.nodeVersion } : {}),
      nodeMissing: node.nodeMissing,
      nodeVersionTooLow: node.nodeVersionTooLow,
      npmAvailable: node.npmAvailable,
      raw: { os: powershell.stdout, node: powershell.stdout, npm: powershell.stdout },
    };
  }

  throw classifyProbeFailure([posix, cmd, powershell]);
}
