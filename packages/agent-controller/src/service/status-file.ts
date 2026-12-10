import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { platform } from 'node:os';
import { ensureDir, resolvePaths } from './paths.js';
import { daemonStatusLogger } from './logger.js';

export const DAEMON_STATUS_SCHEMA_VERSION = 1;

export type DaemonState = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface DaemonStatus {
  schemaVersion: 1;
  state: DaemonState;
  errorCode?: string;
  endpoint?: string;
  platform?: string;
  pid?: number;
  connectedAt?: string;
  lastHeartbeatAt?: string;
  updatedAt?: string;
}

/** 连接生命周期回调载荷（`connectToServer` 的 `onConnectionStatus`）。 */
export interface DaemonConnectionStatus {
  state: DaemonState;
  errorCode?: string;
  endpoint?: string;
}

export interface StatusFileOptions {
  filePath?: string;
  now?: () => Date;
  pid?: number;
  platformName?: string;
}

/**
 * 读取 `daemon-status.json`。缺失或损坏一律返回 `null`（视为未连接，不抛错）。
 */
export function readDaemonStatus(filePath: string = resolvePaths().statusFile): DaemonStatus | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as Partial<DaemonStatus>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.state !== 'string') return null;
    return parsed as DaemonStatus;
  } catch {
    return null;
  }
}

/** 原子写（同目录临时文件 + rename）；目录按需创建。 */
export function writeDaemonStatus(status: DaemonStatus, filePath: string = resolvePaths().statusFile): void {
  const dir = dirname(filePath);
  // 只创建目标文件所在目录（自定义路径不得误建默认 ~/.zag/run）。
  ensureDir(dir);
  const tempPath = join(dir, `.daemon-status.${process.pid}.${Date.now()}.tmp`);
  const fd = openSync(tempPath, 'w', 0o600);
  try {
    writeSync(fd, `${JSON.stringify(status, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tempPath, filePath);
}

export interface CreateStatusRecorderOptions extends StatusFileOptions {
  /** 覆盖初始 endpoint（守护实例启动时已知）。 */
  endpoint?: string;
}

/**
 * 生成连接生命周期 → 状态文件的写入器。
 *
 * 状态机（契约 §4.1）：
 * - `connecting`：每次 connect 重置（含从 `error` 恢复）；
 * - `connected`：写入 `connectedAt` / `lastHeartbeatAt`；
 * - `error`：终态 + `errorCode`，随后的 `disconnected` **不得覆盖**（防 install 读取竞态）；
 * - `disconnected`：仅在非 `error` 时写入。
 */
export function createDaemonStatusRecorder(
  options: CreateStatusRecorderOptions = {},
): (status: DaemonConnectionStatus) => void {
  const filePath = options.filePath ?? resolvePaths().statusFile;
  const now = options.now ?? (() => new Date());
  const pid = options.pid ?? process.pid;
  const platformName = options.platformName ?? platform();
  const endpoint = options.endpoint;

  return (update: DaemonConnectionStatus): void => {
    const previous = readDaemonStatus(filePath);
    if (update.state === 'disconnected' && previous?.state === 'error') return;

    const timestamp = now().toISOString();
    const next: DaemonStatus = {
      schemaVersion: DAEMON_STATUS_SCHEMA_VERSION,
      state: update.state,
      platform: platformName,
      pid,
      updatedAt: timestamp,
    };
    const resolvedEndpoint = update.endpoint ?? endpoint ?? previous?.endpoint;
    if (resolvedEndpoint) next.endpoint = resolvedEndpoint;
    if (update.errorCode) next.errorCode = update.errorCode;

    switch (update.state) {
      case 'connected':
        next.connectedAt = timestamp;
        next.lastHeartbeatAt = timestamp;
        break;
      case 'connecting':
        // 新一次连接：清理上一轮终态与时间点。
        break;
      case 'error':
        next.connectedAt = previous?.connectedAt;
        next.lastHeartbeatAt = previous?.lastHeartbeatAt;
        if (next.connectedAt === undefined) delete next.connectedAt;
        if (next.lastHeartbeatAt === undefined) delete next.lastHeartbeatAt;
        break;
      case 'disconnected':
        next.connectedAt = previous?.connectedAt;
        next.lastHeartbeatAt = previous?.lastHeartbeatAt;
        if (next.connectedAt === undefined) delete next.connectedAt;
        if (next.lastHeartbeatAt === undefined) delete next.lastHeartbeatAt;
        break;
    }

    writeDaemonStatus(next, filePath);
    daemonStatusLogger.debug(
      { event: 'daemon_status', state: next.state, ...(next.errorCode ? { errorCode: next.errorCode } : {}) },
      'daemon status updated',
    );
  };
}
