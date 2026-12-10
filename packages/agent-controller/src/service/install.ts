import { existsSync, rmSync } from 'node:fs';
import { platform as osPlatform } from 'node:os';
import { dirname } from 'node:path';
import { execFile } from 'node:child_process';
import {
  getEndpointFromConfig,
  readConfig,
  resolveEndpoint,
  resolveKey,
  writeConfig,
} from '../config.js';
import { ServiceError, isServiceError } from './errors.js';
import { createServiceAdapter, normalizePlatform } from './adapters/index.js';
import { type SystemdAdapter } from './adapters/systemd.js';
import { resolveStableEntry, type StableEntry } from './entry.js';
import { waitForHealthy, type HealthResult } from './health.js';
import { readLogTailWithOffset, followLogFile } from './log-file.js';
import { serviceLogger } from './logger.js';
import { cleanupLegacyPidFile, readPid, removePid } from '../daemon.js';
import { ensureRuntimeDirs, resolvePaths } from './paths.js';
import { enforceWindowsAcl } from './permissions.js';
import { stopProcessTree } from './process-tree.js';
import { MIN_NODE_MAJOR } from './errors.js';
import { readDaemonStatus } from './status-file.js';
import type { CommandRunner, ServiceAdapter, TemplateInput } from './types.js';

export interface ServiceIO {
  stdout: (message: string) => void;
  stderr: (message: string) => void;
}

export const defaultServiceIO: ServiceIO = {
  stdout: (message) => process.stdout.write(`${message}\n`),
  stderr: (message) => process.stderr.write(`${message}\n`),
};

export interface InstallOptions {
  server?: string;
  /** 已解析的 Key（`--key` 或 stdin 读取结果） */
  key?: string;
  name?: string;
  noStart?: boolean;
  platform?: string;
  runner?: CommandRunner;
  adapter?: ServiceAdapter;
  /** 覆盖稳定入口解析（测试） */
  entry?: StableEntry;
  /** 覆盖健康校验（测试） */
  healthCheck?: () => Promise<HealthResult>;
  nodeVersion?: string;
  io?: ServiceIO;
}

export interface UninstallOptions {
  platform?: string;
  runner?: CommandRunner;
  adapter?: ServiceAdapter;
  io?: ServiceIO;
}

export interface StatusOptions {
  platform?: string;
  runner?: CommandRunner;
  adapter?: ServiceAdapter;
  io?: ServiceIO;
}

export interface LogsOptions {
  follow?: boolean;
  platform?: string;
  runner?: CommandRunner;
  adapter?: ServiceAdapter;
  io?: ServiceIO;
  /** 覆盖日志文件路径（测试） */
  logFile?: string;
  /** 注入 spawn（测试） */
  spawnJournalctl?: (args: string[]) => Promise<number>;
  /** 注入文件跟踪（测试） */
  followFile?: (filePath: string, write: (chunk: string) => void) => Promise<void>;
}

function assertNodeVersion(version: string): void {
  const major = Number.parseInt(version.replace(/^v/, '').split('.')[0] ?? '', 10);
  if (!Number.isFinite(major)) return;
  if (major < MIN_NODE_MAJOR) {
    throw new ServiceError(
      'NODE_VERSION_TOO_LOW',
      `Node.js ${version} is not supported; agent-gear requires Node >= ${MIN_NODE_MAJOR}.`,
      `Upgrade Node.js to ${MIN_NODE_MAJOR}+ and retry.`,
    );
  }
}

function reportError(error: unknown, io: ServiceIO): number {
  const code = isServiceError(error) ? error.code : 'SERVICE_INSTALL_FAILED';
  const exitCode = isServiceError(error) ? error.exitCode : 3;
  const message = isServiceError(error) ? error.message : error instanceof Error ? error.message : String(error);
  // 契约 §1.3：错误码输出于 stderr 结构化日志的 err.code（Key/凭据由脱敏名单兜底）。
  serviceLogger.error(
    { event: 'service_command_failed', code, ...(isServiceError(error) && error.hint ? { hint: error.hint } : {}), err: error },
    `[${code}] ${message}`,
  );
  // 非默认 IO（单测内存 IO）保留人读行；生产默认仅结构化 JSON。
  if (io !== defaultServiceIO) {
    io.stderr(`[${code}] ${message}`);
    if (isServiceError(error) && error.hint) io.stderr(error.hint);
  }
  return exitCode;
}

function buildTemplateInput(entry: StableEntry, logFile: string): TemplateInput {
  return {
    nodePath: entry.nodePath,
    entryPath: entry.entryPath,
    pathEnv: entry.pathEnv,
    workingDirectory: dirname(entry.entryPath),
    logFile,
  };
}

/** `service install` 编排（契约 §2.1）。 */
export async function runServiceInstall(options: InstallOptions = {}): Promise<number> {
  const io = options.io ?? defaultServiceIO;
  try {
    const platformName = options.platform ?? osPlatform();
    normalizePlatform(platformName);
    assertNodeVersion(options.nodeVersion ?? process.versions.node);

    // 与提案「CLI > env > file」一致：显式入参 > ZAG_CONTROLLER_KEY > 配置文件。
    const key = options.key ?? resolveKey();
    if (!key) {
      throw new ServiceError(
        'CONFIG_WRITE_FAILED',
        'No controller key available to write into config.toml.',
        'Pass --key or --key-stdin (or configure a key first).',
      );
    }
    const endpoint = options.server ? options.server : resolveEndpoint(undefined) ?? getEndpointFromConfig();
    if (!endpoint) {
      throw new ServiceError(
        'CONFIG_WRITE_FAILED',
        'No server endpoint available to write into config.toml.',
        'Pass --server <url> and retry.',
      );
    }

    const paths = ensureRuntimeDirs(resolvePaths());

    // 1) 稳定入口落定
    const entry = options.entry ?? (await resolveStableEntry({ runner: options.runner }));

    // 2) 配置写入 + 权限收紧
    const config = readConfig();
    config.key = { value: key };
    config.server = { endpoint };
    if (options.name) config.controller = { name: options.name };
    writeConfig(config);
    if (platformName === 'win32') {
      const { execFileRunner } = await import('./runner.js');
      await enforceWindowsAcl(paths.configFile, options.runner ?? execFileRunner);
    }

    // 3) 旧 PID 仅清理（不判活、不发信号）
    cleanupLegacyPidFile();

    const adapter = options.adapter ?? createServiceAdapter(platformName, { runner: options.runner });
    const templateInput = buildTemplateInput(entry, paths.logFile);

    // 4) 已注册/运行则先停旧实例（进程树级），再覆盖注册
    const previousPid = readPid();
    if (previousPid && isAlive(previousPid)) {
      await stopProcessTree(previousPid, { platform: platformName as NodeJS.Platform, ...(options.runner ? { runner: options.runner } : {}) });
    }
    if (await adapter.isInstalled()) {
      await adapter.stop().catch(() => undefined);
    }
    await adapter.register(templateInput);

    // Windows 隐藏包装与 config.toml 同级保护（移除继承、仅当前用户）。
    if (platformName === 'win32' && existsSync(paths.windowsWrapperFile)) {
      const { execFileRunner } = await import('./runner.js');
      await enforceWindowsAcl(paths.windowsWrapperFile, options.runner ?? execFileRunner);
    }

    // 启动前清理上一次状态文件：防止残留 connected 被新守护误判为健康（R5）。
    if (existsSync(paths.statusFile)) rmSync(paths.statusFile, { force: true });

    // 5) 启动 + 健康校验（`--no-start` 仅注册，不启动/不校验）
    if (options.noStart !== true) {
      await adapter.start();
      const health = options.healthCheck
        ? await options.healthCheck()
        : await waitForHealthy({ statusFile: paths.statusFile, pidFile: paths.pidFile });
      if (!health.ok) {
        throw new ServiceError(
          health.code,
          `Daemon health check failed: ${health.code}${health.status?.errorCode ? ` (${health.status.errorCode})` : ''}.`,
          health.code === 'HEALTH_CHECK_TIMEOUT'
            ? 'Daemon is still retrying; check network/endpoint, then run "service status" / "service logs".'
            : 'Fix the reported error, then rerun "service install" (idempotent).',
        );
      }
    }

    // 6) 平台提示
    if (adapter.kind === 'systemd') {
      const hint = await (adapter as SystemdAdapter).lingerHint?.();
      if (hint) io.stdout(hint);
    }
    if (platformName === 'win32') {
      io.stdout('提示：注销后保活需管理员配置「不管用户是否登录都运行」或开机自启（本工具不自动提权）。');
    }

    serviceLogger.info(
      { event: 'service_install', result: 'success', mechanism: adapter.kind, started: options.noStart !== true },
      'service install succeeded',
    );
    io.stdout(
      `已安装并注册守护进程（${adapter.kind}），入口：${entry.entryPath}${options.name ? `，名称：${options.name}` : ''}。`,
    );
    return 0;
  } catch (error) {
    return reportError(error, io);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `service uninstall` 编排（契约 §2.2）。 */
export async function runServiceUninstall(options: UninstallOptions = {}): Promise<number> {
  const io = options.io ?? defaultServiceIO;
  try {
    const platformName = options.platform ?? osPlatform();
    normalizePlatform(platformName);
    const paths = resolvePaths();
    const adapter = options.adapter ?? createServiceAdapter(platformName, { runner: options.runner });

    const installed = await adapter.isInstalled();
    const pid = readPid();
    const running = installed ? await adapter.isRunning().catch(() => false) : false;
    if (!installed && !running && !pid) {
      io.stdout('未安装：未发现已注册的 agent-gear 守护进程。');
      cleanupLegacyPidFile();
      return 0;
    }

    if (pid) {
      await stopProcessTree(pid, { platform: platformName as NodeJS.Platform, ...(options.runner ? { runner: options.runner } : {}) });
    }
    await adapter.stop().catch(() => undefined);
    // 注销失败不得静默吞错：保留本地标记并返回 SERVICE_INSTALL_FAILED（契约 §2.2）。
    await adapter.unregister();
    removePid();
    cleanupLegacyPidFile();
    if (existsSync(paths.statusFile)) rmSync(paths.statusFile, { force: true });

    io.stdout('已卸载 agent-gear 守护进程；配置文件（config.toml）已保留。');
    return 0;
  } catch (error) {
    return reportError(error, io);
  }
}

/** `service status` 编排（契约 §2.3）。 */
export async function runServiceStatus(options: StatusOptions = {}): Promise<number> {
  const io = options.io ?? defaultServiceIO;
  try {
    const platformName = options.platform ?? osPlatform();
    normalizePlatform(platformName);
    const adapter = options.adapter ?? createServiceAdapter(platformName, { runner: options.runner });
    const paths = resolvePaths();

    const installed = await adapter.isInstalled();
    if (!installed) {
      io.stdout('未安装：未发现已注册的 agent-gear 守护进程。');
      return 4;
    }
    const running = await adapter.isRunning().catch(() => false);
    const pid = readPid();
    const status = readDaemonStatus(paths.statusFile);

    io.stdout(`安装态：已注册（${adapter.kind}）`);
    io.stdout(`运行态：${running ? 'running' : 'stopped'}`);
    io.stdout(`PID：${pid ?? '未知'}`);
    if (status?.state) {
      const timestamp = status.connectedAt ?? status.updatedAt ?? '';
      io.stdout(`最近连接：${status.state}${status.errorCode ? `（${status.errorCode}）` : ''}${timestamp ? ` @ ${timestamp}` : ''}`);
    } else {
      io.stdout('最近连接：未知（无状态文件）');
    }
    return running ? 0 : 4;
  } catch (error) {
    return reportError(error, io);
  }
}

/** `service logs [-f]` 编排（契约 §2.4）。 */
export async function runServiceLogs(options: LogsOptions = {}): Promise<number> {
  const io = options.io ?? defaultServiceIO;
  try {
    const platformName = options.platform ?? osPlatform();
    const paths = resolvePaths();
    const logFile = options.logFile ?? paths.logFile;

    // 契约 §2.4：未安装时 logs 返回 SERVICE_NOT_INSTALLED（退出码 4）。
    const adapter = options.adapter ?? createServiceAdapter(platformName, { runner: options.runner });
    if (!(await adapter.isInstalled())) {
      io.stdout('未安装：未发现已注册的 agent-gear 守护进程。');
      return 4;
    }

    if (platformName === 'linux') {
      const { execFileRunner } = await import('./runner.js');
      const runner = options.runner ?? execFileRunner;
      const available = await runner('journalctl', ['--version']).then((r) => r.code === 0).catch(() => false);
      if (available) {
        const stream = options.spawnJournalctl ?? spawnJournalctlDefault;
        return await stream(options.follow ? ['--user', '-u', 'agent-gear', '-f'] : ['--user', '-u', 'agent-gear']);
      }
      // journalctl 缺失：文件兜底
    }

    // 先输出末尾 N 行，再从该偏移继续增量跟踪（避免 -f 重复输出整份日志）。
    const tail = readLogTailWithOffset(logFile);
    if (tail.text) io.stdout(tail.text.replace(/\n$/, ''));
    if (options.follow) {
      const follow =
        options.followFile ??
        ((file, write) => followLogFile(file, { write, startOffset: tail.offset }));
      await follow(logFile, (chunk) => process.stdout.write(chunk));
    }
    return 0;
  } catch (error) {
    return reportError(error, io);
  }
}

async function spawnJournalctlDefault(args: string[]): Promise<number> {
  return new Promise<number>((resolve) => {
    const child = execFile('journalctl', args, { maxBuffer: 8 * 1024 * 1024 });
    child.stdout?.pipe(process.stdout);
    child.stderr?.pipe(process.stderr);
    child.on('error', () => resolve(0));
    child.on('close', (code) => {
      // journalctl 无匹配日志/权限提示时也会非 0；logs 属诊断命令，不把其退出码当失败。
      if (code && code !== 0) process.stderr.write(`journalctl exited with code ${code}\n`);
      resolve(0);
    });
  });
}


