import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { ensurePidDirs, resolvePaths } from './service/paths.js';

/**
 * 守护进程 PID 文件。
 *
 * 契约 §4.2：
 * - `~/.zag/run/agent-gear.pid` 是**唯一判活来源**；
 * - 旧 `tmpdir()/agent-gear.pid` **只做 unlink 清理**，绝不读取/判活/发信号
 *   （旧路径可能残留无关存活进程 PID，回退判活会导致新守护误判「已运行」）。
 */

export function getPidFilePath(): string {
  return resolvePaths().pidFile;
}

export function getLegacyPidFilePath(): string {
  return resolvePaths().legacyPidFile;
}

/** 清理旧 `/tmp` PID 残留：仅 unlink，不解析、不判活、不发信号。 */
export function cleanupLegacyPidFile(): void {
  const legacy = resolvePaths().legacyPidFile;
  if (existsSync(legacy)) {
    try {
      unlinkSync(legacy);
    } catch {
      // 已被并发清理：忽略
    }
  }
}

export function writePid(): void {
  const paths = ensurePidDirs(resolvePaths());
  cleanupLegacyPidFile();
  writeFileSync(paths.pidFile, process.pid.toString(), 'utf-8');
}

export function readPid(): number | null {
  const pidFile = resolvePaths().pidFile;
  if (!existsSync(pidFile)) return null;
  const content = readFileSync(pidFile, 'utf-8').trim();
  const pid = parseInt(content, 10);
  return isNaN(pid) ? null : pid;
}

export function removePid(): void {
  const pidFile = resolvePaths().pidFile;
  if (existsSync(pidFile)) {
    unlinkSync(pidFile);
  }
  cleanupLegacyPidFile();
}

export function isRunning(): boolean {
  const pid = readPid();
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
