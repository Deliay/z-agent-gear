import { ServiceError } from '../errors.js';
import type { ParsedTarget } from '../types.js';

/** 构造 `ssh` argv：每次独立调用恒含 `-T`，目标前显式 `--` 分隔。 */
export function buildSshArgs(options: {
  target: ParsedTarget;
  port?: number;
  identity?: string;
  /** 远端命令（argv 元素会由 ssh 以空格拼接后交给远端 shell） */
  remoteCommand?: string[];
}): string[] {
  const args: string[] = ['-T'];
  if (options.port !== undefined && options.port !== 22) {
    args.push('-p', String(options.port));
  }
  if (options.identity) {
    args.push('-i', options.identity);
  }
  args.push('--', options.target.target);
  if (options.remoteCommand) args.push(...options.remoteCommand);
  return args;
}

export interface SshExecOptions {
  target: ParsedTarget;
  port?: number;
  identity?: string;
  remoteCommand?: string[];
  /** 写入本次 ssh 的 stdin（P2a 脚本或 P2b 纯 Key） */
  input?: string;
  timeoutMs?: number;
  runner: import('../types.js').CommandRunner;
}

export interface SshExecResult {
  code: number;
  stdout: string;
  stderr: string;
  argv: string[];
}

/** 单次 SSH 调用：错误统一映射 `SSH_CONNECT_FAILED`（127/255/超时）。 */
export async function sshExec(options: SshExecOptions): Promise<SshExecResult> {
  const argv = buildSshArgs(options);
  const result = await options.runner('ssh', argv, {
    input: options.input,
    timeout: options.timeoutMs ?? 120_000,
  });
  return { ...result, argv };
}

export function mapSshFailure(result: SshExecResult): ServiceError {
  return new ServiceError(
    'SSH_CONNECT_FAILED',
    `SSH command failed (exit ${result.code}) for ${result.argv.join(' ')}.`,
    'Check network connectivity, host address, SSH keys/agent and that OpenSSH Server is enabled on the target.',
  );
}

/** SSH 命令执行结果是否可视为「远端命令成功执行」。 */
export function sshSucceeded(result: SshExecResult): boolean {
  return result.code === 0;
}

/** 远端命令（`ssh` argv 尾段）按默认 shell 家族组装。 */
export function remoteCommandFor(shell: 'POSIX' | 'CMD' | 'PowerShell', parts: string[]): string[] {
  switch (shell) {
    case 'CMD':
      return ['cmd', '/c', parts.join(' ')];
    case 'PowerShell':
      return ['powershell', '-NoProfile', '-NonInteractive', '-Command', parts.join(' ')];
    case 'POSIX':
    default:
      return parts;
  }
}
