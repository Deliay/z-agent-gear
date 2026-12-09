import { existsSync, readFileSync } from 'node:fs';
import type { ServiceErrorCode } from './errors.js';
import { exitCodeFor } from './errors.js';
import { readDaemonStatus, type DaemonStatus } from './status-file.js';
import { resolvePaths } from './paths.js';

/** 健康校验常量（契约 §5，零运行期 env）。 */
export const HEALTH_TIMEOUT_MS = 30_000;
export const HEALTH_POLL_INTERVAL_MS = 1_000;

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
  /** PID 文件路径（仅启动前置快检） */
  pidFile?: string;
  timeoutMs?: number;
  intervalMs?: number;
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
 * - `connected` → 成功（0）
 * - `error + INVALID_KEY` → 7（先于超时返回，不空等）
 * - `error + VERSION_MISMATCH` → 2
 * - 超时 → 6
 *
 * PID 存活仅用于「启动即死」前置快检：状态文件缺失且守护 PID 未存活时
 * 以 `SERVICE_START_FAILED`（3）快速失败；PID 存活**不**作为健康判据。
 */
export async function waitForHealthy(options: HealthCheckOptions = {}): Promise<HealthResult> {
  const paths = resolvePaths();
  const statusFile = options.statusFile ?? paths.statusFile;
  const pidFile = options.pidFile ?? paths.pidFile;
  const timeoutMs = options.timeoutMs ?? HEALTH_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? HEALTH_POLL_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;

  const startedAt = now();
  let firstIteration = true;

  for (;;) {
    const status = readDaemonStatus(statusFile);
    if (status?.state === 'connected') {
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

    const pid = readPidValue(pidFile);
    // 启动前置快检：等待一个轮询间隔后仍无状态且 PID 已死 → 启动失败（不冒充超时）。
    if (firstIteration && (pid === null || !isPidAlive(pid))) {
      await sleep(intervalMs);
      firstIteration = false;
      const retry = readDaemonStatus(statusFile);
      if (retry?.state === 'connected') return { ok: true, status: retry };
      if (retry?.state === 'error' && retry.errorCode === 'INVALID_KEY') {
        return { ok: false, code: 'INVALID_KEY', exitCode: exitCodeFor('INVALID_KEY'), status: retry };
      }
      if (retry?.state === 'error' && retry.errorCode === 'VERSION_MISMATCH') {
        return {
          ok: false,
          code: 'NODE_VERSION_TOO_LOW',
          exitCode: exitCodeFor('NODE_VERSION_TOO_LOW'),
          status: retry,
        };
      }
      if (!readPidValue(pidFile) || !isPidAlive(readPidValue(pidFile) as number)) {
        return {
          ok: false,
          code: 'SERVICE_START_FAILED',
          exitCode: exitCodeFor('SERVICE_START_FAILED'),
          status: retry,
        };
      }
    }
    firstIteration = false;

    if (now() - startedAt >= timeoutMs) {
      return {
        ok: false,
        code: 'HEALTH_CHECK_TIMEOUT',
        exitCode: exitCodeFor('HEALTH_CHECK_TIMEOUT'),
        status: readDaemonStatus(statusFile),
      };
    }
    await sleep(intervalMs);
  }
}
