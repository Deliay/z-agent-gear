import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { SECRET_ENV_KEYS } from './workload-executor.js';
import type { ObservationLogger } from './observability/logger.js';
import { logger as rootLogger } from './observability/logger.js';

/** 单会话并发上限（提案 §7.1 冻结值）。 */
export const PTY_MAX_PER_SESSION = 2;
/** 单控制器并发上限。 */
export const PTY_MAX_PER_CONTROLLER = 8;
/** 无输入空闲回收时长。 */
export const PTY_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
/** 空闲检查周期。 */
export const PTY_IDLE_SWEEP_INTERVAL_MS = 30 * 1000;
/** resize 钳制范围（与契约一致）。 */
export const PTY_MIN_COLS = 5;
export const PTY_MAX_COLS = 500;
export const PTY_MIN_ROWS = 5;
export const PTY_MAX_ROWS = 300;

export interface PtyProcess {
  pid: number;
  onData(callback: (data: string) => void): void;
  onExit(callback: (event: { exitCode: number; signal?: number | string }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtySpawnOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface PtyModule {
  spawn(file: string, args: string[], options: PtySpawnOptions): PtyProcess;
}

export interface PtyOpenInput {
  ptyId: string;
  sessionId: string;
  cwd: string;
  cols?: number;
  rows?: number;
  /** 资源进程域 ID：入域并注入域环境（缺失/不可用按普通 PTY 启动语义处理）。 */
  resourceScopeId?: string;
}

export interface PtyScopeHooks {
  resolveScopeEnv?: (scopeId: string, baseEnv: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  wrapCommand?: (
    scopeId: string,
    file: string,
    args: string[],
  ) => { file: string; args: string[] };
}

export interface PtySink {
  started(payload: { ptyId: string; shell: string; cwd: string; cols: number; rows: number }): void;
  data(payload: { ptyId: string; data: string }): void;
  exit(payload: {
    ptyId: string;
    exitCode: number | null;
    signal: number | string | null;
    reason?: string;
  }): void;
  error(payload: { ptyId: string; code: string; message: string }): void;
}

export interface KillProcessTreeDeps {
  platform?: NodeJS.Platform;
  processKill?: (pid: number, signal?: NodeJS.Signals | 0) => void;
  taskkill?: (pid: number) => void;
  isProcessAlive?: (pid: number) => boolean;
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
}

export interface PtyManagerOptions {
  loadPty?: () => Promise<PtyModule | null>;
  platform?: NodeJS.Platform;
  shell?: { file: string; args: string[] };
  logger?: ObservationLogger;
  maxPerSession?: number;
  maxPerController?: number;
  idleTimeoutMs?: number;
  idleSweepIntervalMs?: number;
  cwdExists?: (cwd: string) => Promise<boolean>;
  killTree?: (pid: number) => void;
  /** 资源进程域环境注入（测试/连接注入）。 */
  resolveScopeEnv?: (scopeId: string, baseEnv: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  /** 资源进程域启动命令包装（先入 cgroup 后 exec）。 */
  wrapCommand?: (scopeId: string, file: string, args: string[]) => { file: string; args: string[] };
}

interface PtyEntry {
  ptyId: string;
  sessionId: string;
  cwd: string;
  process: PtyProcess;
  sink: PtySink;
  lastInputAt: number;
  closed: boolean;
  idleTimer: ReturnType<typeof setInterval> | null;
}

function defaultProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function defaultTaskkill(pid: number): void {
  execFile('taskkill', ['/PID', String(pid), '/T', '/F'], (err) => {
    if (err) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* process already gone */
      }
    }
  });
}

/**
 * 统一进程树清理出口：
 * - POSIX：`detached` 进程组 `SIGTERM` → 5s 存活探测 → `SIGKILL`；
 * - Windows：node-pty `kill()` 只杀根进程，复用 `taskkill /PID <pid> /T /F`，失败 `process.kill` 兜底。
 */
export function killProcessTree(pid: number, deps: KillProcessTreeDeps = {}): void {
  const platform = deps.platform ?? process.platform;
  const processKill = deps.processKill ?? ((target: number, signal?: NodeJS.Signals | 0) => process.kill(target, signal));
  if (platform === 'win32') {
    try {
      (deps.taskkill ?? defaultTaskkill)(pid);
    } catch {
      try {
        processKill(pid, 'SIGKILL');
      } catch {
        /* process already gone */
      }
    }
    return;
  }
  const isAlive = deps.isProcessAlive ?? defaultProcessAlive;
  const setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  try {
    processKill(-pid, 'SIGTERM');
  } catch {
    try {
      processKill(pid, 'SIGTERM');
    } catch {
      /* process already gone */
    }
  }
  setTimer(() => {
    if (!isAlive(pid)) return;
    try {
      processKill(-pid, 'SIGKILL');
    } catch {
      /* process already gone */
    }
  }, 5000);
}

export function clampPtySize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  const parsedCols = typeof cols === 'number' && Number.isFinite(cols) ? Math.floor(cols) : 80;
  const parsedRows = typeof rows === 'number' && Number.isFinite(rows) ? Math.floor(rows) : 24;
  return {
    cols: Math.min(PTY_MAX_COLS, Math.max(PTY_MIN_COLS, parsedCols)),
    rows: Math.min(PTY_MAX_ROWS, Math.max(PTY_MIN_ROWS, parsedRows)),
  };
}

async function defaultLoadPty(): Promise<PtyModule | null> {
  try {
    // 动态说明符：node-pty 为 optionalDependencies，缺失时不应影响 TypeScript 编译。
    const specifier = 'node-pty';
    const mod = (await import(specifier)) as unknown as PtyModule & { default?: PtyModule };
    const candidate = mod.default ?? mod;
    if (typeof candidate?.spawn !== 'function') return null;
    return candidate;
  } catch {
    return null;
  }
}

/** 交互式 Shell 的环境变量：剔除控制器凭据，避免终端用户越权读取（SECRET_ENV_KEYS 单一来源）。 */
export function buildPtyEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...source };
  for (const key of SECRET_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

async function defaultCwdExists(cwd: string): Promise<boolean> {
  try {
    const info = await stat(cwd);
    return info.isDirectory();
  } catch {
    return false;
  }
}

/**
 * 交互式 PTY 执行侧（Issue #725）：
 * node-pty 动态探测（optionalDependencies 缺失降级）、登录 Shell 拉起、配额（2/会话、8/控制器）、
 * 空闲 30 分钟回收、进程组清理、有界输出缓冲（高水位溢出 OUTPUT_DROPPED）。
 */
export class PtyManager {
  private readonly loadPty: () => Promise<PtyModule | null>;
  private readonly platform: NodeJS.Platform;
  private readonly shell: { file: string; args: string[] };
  private readonly log: ObservationLogger;
  private readonly maxPerSession: number;
  private readonly maxPerController: number;
  private readonly idleTimeoutMs: number;
  private readonly idleSweepIntervalMs: number;
  private readonly cwdExists: (cwd: string) => Promise<boolean>;
  private readonly killTree: (pid: number) => void;
  private readonly resolveScopeEnvOption?: PtyScopeHooks['resolveScopeEnv'];
  private readonly wrapCommandOption?: PtyScopeHooks['wrapCommand'];
  private scopeHooks: PtyScopeHooks | null = null;
  private readonly entries = new Map<string, PtyEntry>();
  private probeResult: boolean | null = null;
  private probing: Promise<boolean> | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: PtyManagerOptions = {}) {
    this.loadPty = options.loadPty ?? defaultLoadPty;
    this.platform = options.platform ?? process.platform;
    this.shell =
      options.shell ??
      (this.platform === 'win32'
        ? { file: process.env.POWERSHELL_PATH ?? 'powershell.exe', args: ['-NoLogo'] }
        : { file: process.env.SHELL ?? '/bin/bash', args: ['-l'] });
    this.log = options.logger ?? rootLogger.child({ component: 'pty-manager' });
    this.maxPerSession = options.maxPerSession ?? PTY_MAX_PER_SESSION;
    this.maxPerController = options.maxPerController ?? PTY_MAX_PER_CONTROLLER;
    this.idleTimeoutMs = options.idleTimeoutMs ?? PTY_IDLE_TIMEOUT_MS;
    this.idleSweepIntervalMs = options.idleSweepIntervalMs ?? PTY_IDLE_SWEEP_INTERVAL_MS;
    this.cwdExists = options.cwdExists ?? defaultCwdExists;
    this.killTree = options.killTree ?? ((pid) => killProcessTree(pid, { platform: this.platform }));
    this.resolveScopeEnvOption = options.resolveScopeEnv;
    this.wrapCommandOption = options.wrapCommand;
  }

  /** 连接层绑定资源进程域解析钩子（仅注入 ScopeManager 的标准连接调用）。 */
  setScopeHooks(hooks: PtyScopeHooks | null): void {
    this.scopeHooks = hooks;
  }

  /** 动态 import 探测一次并缓存；失败/异常不阻塞启动。 */
  async probeAvailability(): Promise<boolean> {
    if (this.probeResult !== null) return this.probeResult;
    if (!this.probing) {
      this.probing = (async () => {
        try {
          const mod = await this.loadPty();
          this.probeResult = Boolean(mod && typeof mod.spawn === 'function');
        } catch (err) {
          this.log.warn({ event: 'pty_probe_failed', err }, 'node-pty unavailable');
          this.probeResult = false;
        }
        return this.probeResult;
      })();
    }
    return this.probing;
  }

  isAvailable(): boolean {
    return this.probeResult === true;
  }

  get size(): number {
    return this.entries.size;
  }

  async open(input: PtyOpenInput, sink: PtySink): Promise<boolean> {
    const available = this.probeResult === null ? await this.probeAvailability() : this.isAvailable();
    if (!available) {
      sink.error({ ptyId: input.ptyId, code: 'PTY_UNAVAILABLE', message: 'PTY_UNAVAILABLE' });
      return false;
    }
    if (this.entries.has(input.ptyId)) {
      sink.error({ ptyId: input.ptyId, code: 'SPAWN_FAILED', message: 'pty already exists' });
      return false;
    }
    const sessionCount = [...this.entries.values()].filter(
      (entry) => entry.sessionId === input.sessionId,
    ).length;
    if (sessionCount >= this.maxPerSession) {
      sink.error({ ptyId: input.ptyId, code: 'PTY_LIMIT_SESSION', message: 'PTY_LIMIT_SESSION' });
      return false;
    }
    if (this.entries.size >= this.maxPerController) {
      sink.error({ ptyId: input.ptyId, code: 'PTY_LIMIT_CONTROLLER', message: 'PTY_LIMIT_CONTROLLER' });
      return false;
    }
    if (!(await this.cwdExists(input.cwd))) {
      sink.error({ ptyId: input.ptyId, code: 'SPAWN_FAILED', message: 'cwd not found' });
      return false;
    }

    const { cols, rows } = clampPtySize(input.cols, input.rows);
    let shellFile = this.shell.file;
    let shellArgs = this.shell.args;
    let env = buildPtyEnv();
    if (input.resourceScopeId) {
      const resolveScopeEnv = this.scopeHooks?.resolveScopeEnv ?? this.resolveScopeEnvOption;
      const wrapCommand = this.scopeHooks?.wrapCommand ?? this.wrapCommandOption;
      try {
        if (resolveScopeEnv) env = resolveScopeEnv(input.resourceScopeId, env);
        if (wrapCommand) {
          const wrapped = wrapCommand(input.resourceScopeId, shellFile, shellArgs);
          shellFile = wrapped.file;
          shellArgs = wrapped.args;
        }
      } catch (err) {
        this.log.error(
          {
            event: 'pty_scope_resolve_failed',
            ptyId: input.ptyId,
            resourceScopeId: input.resourceScopeId,
            err: err instanceof Error ? err : new Error(String(err)),
          },
          'failed to resolve resource scope for pty',
        );
        sink.error({ ptyId: input.ptyId, code: 'SPAWN_FAILED', message: 'SPAWN_FAILED' });
        return false;
      }
    }
    let ptyProcess: PtyProcess;
    try {
      const mod = await this.loadPty();
      if (!mod) throw new Error('node-pty unavailable');
      ptyProcess = mod.spawn(shellFile, shellArgs, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: input.cwd,
        env,
      });
    } catch (err) {
      this.log.error({ event: 'pty_spawn_failed', ptyId: input.ptyId, err }, 'failed to spawn pty');
      sink.error({ ptyId: input.ptyId, code: 'SPAWN_FAILED', message: 'SPAWN_FAILED' });
      return false;
    }

    const entry: PtyEntry = {
      ptyId: input.ptyId,
      sessionId: input.sessionId,
      cwd: input.cwd,
      process: ptyProcess,
      sink,
      lastInputAt: Date.now(),
      closed: false,
      idleTimer: null,
    };
    this.entries.set(input.ptyId, entry);

    ptyProcess.onData((data) => this.handleOutput(entry, data));
    ptyProcess.onExit((event) => {
      if (entry.closed) return;
      entry.closed = true;
      this.entries.delete(entry.ptyId);
      this.stopIdleTimerIfEmpty();
      sink.exit({
        ptyId: entry.ptyId,
        exitCode: event.exitCode ?? null,
        signal: event.signal ?? null,
      });
    });

    sink.started({
      ptyId: entry.ptyId,
      shell: shellFile,
      cwd: entry.cwd,
      cols,
      rows,
    });
    this.ensureIdleTimer();
    return true;
  }

  write(ptyId: string, dataBase64: string): void {
    const entry = this.entries.get(ptyId);
    if (!entry || entry.closed) return;
    entry.lastInputAt = Date.now();
    try {
      entry.process.write(Buffer.from(dataBase64, 'base64').toString('utf8'));
    } catch (err) {
      this.log.error({ event: 'pty_write_failed', ptyId, err }, 'pty write failed');
    }
  }

  resize(ptyId: string, cols: unknown, rows: unknown): void {
    const entry = this.entries.get(ptyId);
    if (!entry || entry.closed) return;
    const clamped = clampPtySize(cols, rows);
    try {
      entry.process.resize(clamped.cols, clamped.rows);
    } catch (err) {
      this.log.warn({ event: 'pty_resize_failed', ptyId, err }, 'pty resize failed');
    }
  }

  close(ptyId: string, reason?: string): void {
    const entry = this.entries.get(ptyId);
    if (!entry || entry.closed) return;
    entry.closed = true;
    this.entries.delete(ptyId);
    this.stopIdleTimerIfEmpty();
    this.killTree(entry.process.pid);
    entry.sink.exit({
      ptyId,
      exitCode: null,
      signal: null,
      ...(reason ? { reason } : {}),
    });
  }

  closeSession(sessionId: string, reason?: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.sessionId === sessionId) this.close(entry.ptyId, reason);
    }
  }

  closeAll(reason?: string): void {
    for (const entry of [...this.entries.values()]) {
      this.close(entry.ptyId, reason);
    }
  }

  /**
   * 输出直接交给 socket 层；输出背压的唯一权威在 controller-api `/pty` 中继
   * （按浏览器连接真实写缓冲水位 ≤256KiB 丢弃并上报 OUTPUT_DROPPED）。
   * 执行侧不再做「微任务立即归零」的伪高水位，避免内存无界与误导性行为。
   */
  private handleOutput(entry: PtyEntry, data: string): void {
    if (entry.closed || !data) return;
    entry.sink.data({ ptyId: entry.ptyId, data: Buffer.from(data, 'utf8').toString('base64') });
  }

  private ensureIdleTimer(): void {
    if (this.idleTimer) return;
    this.idleTimer = setInterval(() => this.sweepIdle(), this.idleSweepIntervalMs);
    this.idleTimer.unref?.();
  }

  private stopIdleTimerIfEmpty(): void {
    if (this.entries.size > 0 || !this.idleTimer) return;
    clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  private sweepIdle(): void {
    const now = Date.now();
    for (const entry of [...this.entries.values()]) {
      if (now - entry.lastInputAt >= this.idleTimeoutMs) {
        this.log.info({ event: 'pty_idle_timeout', ptyId: entry.ptyId }, 'pty idle timeout');
        this.close(entry.ptyId, 'idle_timeout');
      }
    }
  }
}

/** 进程级单例（socketio-client / index 共用）。 */
export const ptyManager = new PtyManager();
