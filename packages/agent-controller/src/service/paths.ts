import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `~/.zag` 运行期路径的**唯一解析点**。
 *
 * 路径按**调用时** `homedir()` / `tmpdir()` 计算（不在模块 import 时求值），
 * 便于测试注入临时 HOME，也避免长期驻留进程缓存过期路径。
 */
export interface RuntimePaths {
  /** 用户主目录 */
  home: string;
  /** `~/.zag` */
  zagDir: string;
  /** `~/.zag/config.toml` */
  configFile: string;
  /** `~/.zag/run` */
  runDir: string;
  /** `~/.zag/logs` */
  logsDir: string;
  /** `~/.zag/run/agent-gear.pid`（唯一判活来源） */
  pidFile: string;
  /** 旧路径 `tmpdir()/agent-gear.pid`（仅 unlink 清理，不判活） */
  legacyPidFile: string;
  /** `~/.zag/run/daemon-status.json` */
  statusFile: string;
  /** `~/.zag/run/launch-hidden.vbs`（Windows） */
  windowsWrapperFile: string;
  /** `~/.zag/logs/agent-gear.log` */
  logFile: string;
}

export interface ResolvePathsOptions {
  home?: string;
  tempDir?: string;
}

export function resolvePaths(options: ResolvePathsOptions = {}): RuntimePaths {
  const home = options.home ?? homedir();
  const tempDir = options.tempDir ?? tmpdir();
  const zagDir = join(home, '.zag');
  const runDir = join(zagDir, 'run');
  const logsDir = join(zagDir, 'logs');
  return {
    home,
    zagDir,
    configFile: join(zagDir, 'config.toml'),
    runDir,
    logsDir,
    pidFile: join(runDir, 'agent-gear.pid'),
    legacyPidFile: join(tempDir, 'agent-gear.pid'),
    statusFile: join(runDir, 'daemon-status.json'),
    windowsWrapperFile: join(runDir, 'launch-hidden.vbs'),
    logFile: join(logsDir, 'agent-gear.log'),
  };
}

/** 幂等创建单个目录（`0700`）；已存在但权限宽松时也收紧（契约 §2.1）。 */
export function ensureDir(dir: string, mode = 0o700): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode });
  }
  try {
    chmodSync(dir, mode);
  } catch {
    // 非 POSIX/文件系统不支持：不阻断（Windows 由 icacls 负责）
  }
}

/** 幂等创建 `~/.zag` / `run` / `logs`，目录权限 `0700`。 */
export function ensureRuntimeDirs(paths: RuntimePaths = resolvePaths()): RuntimePaths {
  for (const dir of [paths.zagDir, paths.runDir, paths.logsDir]) {
    ensureDir(dir);
  }
  return paths;
}

/** 幂等创建 `~/.zag` / `run`（默认前台只落 PID，不创建日志目录）。 */
export function ensurePidDirs(paths: RuntimePaths = resolvePaths()): RuntimePaths {
  ensureDir(paths.zagDir);
  ensureDir(paths.runDir);
  return paths;
}
