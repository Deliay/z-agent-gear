import { chmodSync } from 'node:fs';
import { userInfo } from 'node:os';
import { ServiceError } from './errors.js';
import type { CommandRunner } from './types.js';

/** POSIX 配置文件权限：仅属主可读写。 */
export const CONFIG_FILE_MODE = 0o600;
/** `~/.zag` / `run` / `logs` 目录权限。 */
export const RUNTIME_DIR_MODE = 0o700;

/**
 * Windows ACL 参数（纯函数，便于逐字断言）：
 * `icacls <path> /inheritance:r /grant:r <user>:F`
 *
 * `/inheritance:r` 移除继承，`/grant:r` 仅授予当前用户完全控制。
 */
export function buildIcaclsArgs(filePath: string, user: string): string[] {
  return [filePath, '/inheritance:r', '/grant:r', `${user}:F`];
}

/** 同步收紧 POSIX 文件权限（失败不阻断，调用方记录 warn）。 */
export function enforcePosixMode(filePath: string, mode: number = CONFIG_FILE_MODE): boolean {
  try {
    chmodSync(filePath, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * Windows 下移除继承并仅授权当前用户（命令 `execFile` 直传，可注入 runner）。
 * 与 `config.toml` / `launch-hidden.vbs` 同级保护。
 */
export async function enforceWindowsAcl(
  filePath: string,
  runner: CommandRunner,
  user: string = userInfo().username,
): Promise<void> {
  const result = await runner('icacls', buildIcaclsArgs(filePath, user));
  if (result.code !== 0) {
    // 契约 §1.3：权限收紧失败 → CONFIG_WRITE_FAILED（退出码 3），不得静默成功。
    throw new ServiceError(
      'CONFIG_WRITE_FAILED',
      `Failed to tighten Windows ACL for ${filePath} (icacls exit ${result.code}): ${(result.stderr || result.stdout).trim()}`,
      'Run agent-gear with a user allowed to change file ACLs, then retry.',
    );
  }
}

/**
 * 配置写入后的权限收紧入口（`writeConfig` 同步调用）。
 *
 * POSIX 直接 `chmod 0600`；非 POSIX 平台由 `service install` 编排层再调用
 * `enforceWindowsAcl`（异步、可注入），此处不阻断配置写入。
 */
export function enforceConfigPermissions(filePath: string): void {
  if (process.platform === 'win32') return;
  enforcePosixMode(filePath, CONFIG_FILE_MODE);
}
