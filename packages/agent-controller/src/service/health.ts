import { existsSync, readFileSync } from 'node:fs';
import type { ServiceErrorCode } from './errors.js';
import { exitCodeFor } from './errors.js';
import { readDaemonStatus, type DaemonStatus } from './status-file.js';
import { resolvePaths } from './paths.js';

/** 健康校验常量（契约 §5，零运行期 env）。 */
export const HEALTH_TIMEOUT_MS = 30_000;
export const HEALTH_POLL_INTERVAL_MS = 1_000;
/** 启动宽限：PID 文件尚未写入（慢启动）时先等待，不立即判失败。 */
export const HEALTH_STARTUP_GRACE_MS = 5_000;

export type HealthFailureCode = Extract<
  ServiceErrorCode,
  'INVALID_KEY' | 'NODE_VERSION_TOO_LOW' | 'HEALTH_CHECK_TIMEOUT' | 'SERVICE_START_FAILED'
>;

export type HealthResult =
  | { ok: true; status: DaemonStatus }
  | { ok: false; code: HealthFailureCode; exitCode: number; status: DaemonStatus | null };

export interface HealthCheckOptions {
  /** 状态文件路径 */
  statusFile?: string;
  /** PID 文件路径（启动前置快检 + 状态归属校验） */
  pidFile?: string;
  timeoutMs?: number;
  intervalMs?: number;
  /** 启动宽限：该窗口内 PID 缺失视为慢启动，继续轮询 */
  startupGraceMs?: number;
  /** 可注入的判活（测试用） */
  isPidAlive?: (pid: number) => boolean;
  /** 可注入时钟/睡眠（测试用） */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readPidValue(pidFile: string): number | null {
  if (!existsSync(pidFile)) return null;
  try {
    const pid = parseInt(readFileSync(pidFile, 'utf-8').trim(), 10);
    return Number.isNaN(pid) ? null : pid;
  } catch {
    return null;
  }
}

/**
 * 健康校验状态机（契约 §5）。
 *
 * - `connected` → 成功（0），但必须归属当前守护：`status.pid` 与 PID 文件一致且存活，
 *   否则视为**上一次残留状态**继续等待（防重复 install/异常退出假成功，R5）；
 * - `error + INVALID_KEY` → 7（先于超时返回，不空等）；
 * - `error + VERSION_MISMATCH` → 2；
 * - 启动宽限（默认 5s）后仍无 PID / PID 不存活 → `SERVICE_START_FAILED`（3）；
 * - 超时 → 6。
 *
 * PID 存活仅作启动前置快检，**不**作为健康判据。
 */
export async function waitForHealthy(options: HealthCheckOptions = {}): Promise<HealthResult> {
  const paths = resolvePaths();
  const statusFile = options.statusFile ?? paths.statusFile;
  const pidFile = options.pidFile ?? paths.pidFile;
  const timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? HEALTH_POLL_INTERVAL_MS;
  const startupGraceMs = options.startupGraceMs ?? Math.min(HEALTH_STARTUP_GRACE_MS, timeoutMs);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;

  const startedAt = now();

  for (;;) {
    const status = readDaemonStatus(statusFile);
    const pid = readPidValue(pidFile);

    if (status?.state === 'connected' && statusBelongsToPid(status, pid, isPidAlive)) {
      return { ok: true, status };
    }
    if (status?.state === 'error' && status.errorCode) {
      if (status.errorCode === 'INVALID_KEY') {
        return { ok: false, code: 'INVALID_KEY', exitCode: exitCodeFor('INVALID_KEY'), status };
      }
      if (status.errorCode === 'VERSION_MISMATCH') {
        return {
          ok: false,
          code: 'NODE_VERSION_TOO_LOW',
          exitCode: exitCodeFor('NODE_VERSION_TOO_LOW'),
          status,
        };
      }
    }

    const elapsed = now() - startedAt;
    if (elapsed >= timeoutMs) {
      return {
        ok: false,
        code: 'HEALTH_CHECK_TIMEOUT',
        exitCode: exitCodeFor('HEALTH_CHECK_TIMEOUT'),
        status: readDaemonStatus(statusFile),
      };
    }

    // 启动宽限后才把「无 PID / PID 不存活」判为启动失败，避免慢启动误报。
    if (elapsed >= startupGraceMs && (pid === null || !isPidAlive(pid))) {
      return {
        ok: false,
        code: 'SERVICE_START_FAILED',
        exitCode: exitCodeFor('SERVICE_START_FAILED'),
        status: readDaemonStatus(statusFile),
      };
    }

    await sleep(intervalMs);
  }
}

/** `connected` 状态必须归属当前 PID 文件指向的存活进程（旧状态拒绝冒充健康）。 */
function statusBelongsToPid(
  status: DaemonStatus,
  pid: number | null,
  isPidAlive: (pid: number) => boolean,
): boolean {
  if (pid === null || !isPidAlive(pid)) return false;
  if (status.pid === undefined) return true; // 旧版本状态文件无 pid：以 PID 文件存活为准
  return status.pid === pid;
}
