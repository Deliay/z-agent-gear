import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { SECRET_ENV_KEYS } from './workload-executor.js';
import type { ObservationLogger } from './observability/logger.js';
import { logger as rootLogger } from './observability/logger.js';
import { validateControlledArgv } from './command-template.js';

export const PTY_MAX_PER_SESSION = 2;
export const PTY_MAX_PER_CONTROLLER = 8;
export const PTY_TUI_ATTACH_MAX_PER_SESSION = 1;
export const PTY_CLI_MAX_PER_SESSION = 1;
export const PTY_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const PTY_IDLE_SWEEP_INTERVAL_MS = 30 * 1000;
export const PTY_OUTPUT_REPLAY_MAX_BYTES = 65536;
export const PTY_MIN_COLS = 5;
export const PTY_MAX_COLS = 500;
export const PTY_MIN_ROWS = 5;
export const PTY_MAX_ROWS = 300;

export type PtyLaunchMode = 'SHELL' | 'TUI_ATTACH' | 'PTY_CLI';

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
  resourceScopeId?: string;
  launchMode?: PtyLaunchMode;
  command?: string[];
  hookEnvName?: string | null;
  attach?: boolean;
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
  started(payload: {
    ptyId: string;
    shell: string;
    cwd: string;
    cols: number;
    rows: number;
    launchMode?: PtyLaunchMode;
    attached?: boolean;
    replayBytes?: number;
  }): void;
  data(payload: { ptyId: string; data: string }): void;
  exit(payload: {
    ptyId: string;
    exitCode: number | null;
    signal: number | string | null;
    reason?: string;
    launchMode?: PtyLaunchMode;
  }): void;
  error(payload: { ptyId: string; code: string; message: string }): void;
}

export interface PtyHookBinder {
  bindSession(input: { sessionId: string; ptyId: string }): Promise<{
    ZAG_HOOK_ENDPOINT: string;
    ZAG_HOOK_TOKEN: string;
  }>;
  unbindSession(sessionId: string, ptyId?: string): void | Promise<void>;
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
  resolveScopeEnv?: (scopeId: string, baseEnv: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  wrapCommand?: (scopeId: string, file: string, args: string[]) => { file: string; args: string[] };
  hookServer?: PtyHookBinder;
  closeTimeoutMs?: number;
  replayMaxBytes?: number;
}

interface PtyEntry {
  ptyId: string;
  sessionId: string;
  cwd: string;
  launchMode: PtyLaunchMode;
  process: PtyProcess;
  sink: PtySink;
  lastInputAt: number;
  closed: boolean;
  idleTimer: ReturnType<typeof setInterval> | null;
  replayBuffer: Buffer;
  cmdLabel: string;
  exitWaiters: Array<(event: { exitCode: number; signal?: number | string }) => void>;
  exitResult: { exitCode: number; signal?: number | string } | null;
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
    const specifier = 'node-pty';
    const mod = (await import(specifier)) as unknown as PtyModule & { default?: PtyModule };
    const candidate = mod.default ?? mod;
    if (typeof candidate?.spawn !== 'function') return null;
    return candidate;
  } catch {
    return null;
  }
}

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

function appendReplay(entry: PtyEntry, data: string, maxBytes: number): void {
  entry.replayBuffer = Buffer.concat([entry.replayBuffer, Buffer.from(data, 'utf8')]);
  if (entry.replayBuffer.length <= maxBytes) return;
  let start = entry.replayBuffer.length - maxBytes;
  // 安全边界：尽量从换行或 ESC 序列起点恢复，避免回放半截控制序列
  const slice = entry.replayBuffer.subarray(start);
  const newline = slice.indexOf(0x0a);
  const esc = slice.indexOf(0x1b);
  const candidates = [newline, esc].filter((idx) => idx >= 0 && idx < Math.min(slice.length - 1, 4096));
  if (candidates.length > 0) {
    start += Math.min(...candidates) + 1;
  }
  entry.replayBuffer = entry.replayBuffer.subarray(start);
}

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
  private readonly closeTimeoutMs: number;
  private readonly replayMaxBytes: number;
  private scopeHooks: PtyScopeHooks | null = null;
  private hookServer: PtyHookBinder | null = null;
  private readonly entries = new Map<string, PtyEntry>();
  private probeResult: boolean | null = null;
  private probing: Promise<boolean> | null = null;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private readonly pendingCliStarts = new Map<string, Promise<{ success: boolean; ptyId?: string; error?: string }>>();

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
    this.hookServer = options.hookServer ?? null;
    this.closeTimeoutMs = options.closeTimeoutMs ?? 6500;
    this.replayMaxBytes = options.replayMaxBytes ?? PTY_OUTPUT_REPLAY_MAX_BYTES;
  }

  setScopeHooks(hooks: PtyScopeHooks | null): void {
    this.scopeHooks = hooks;
  }

  setHookServer(hookServer: PtyHookBinder | null): void {
    this.hookServer = hookServer;
  }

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

  hasEntry(ptyId: string): boolean {
    const entry = this.entries.get(ptyId);
    return Boolean(entry && !entry.closed);
  }

  hasSessionCli(sessionId: string): string | null {
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId && entry.launchMode === 'PTY_CLI' && !entry.closed) {
        return entry.ptyId;
      }
    }
    return null;
  }

  async open(input: PtyOpenInput, sink: PtySink): Promise<boolean> {
    const launchMode: PtyLaunchMode = input.launchMode ?? 'SHELL';
    if (launchMode === 'PTY_CLI') {
      return this.attachCli(input, sink);
    }
    const available = this.probeResult === null ? await this.probeAvailability() : this.isAvailable();
    if (!available) {
      sink.error({ ptyId: input.ptyId, code: 'PTY_UNAVAILABLE', message: 'PTY_UNAVAILABLE' });
      return false;
    }
    if (this.entries.has(input.ptyId)) {
      sink.error({ ptyId: input.ptyId, code: 'SPAWN_FAILED', message: 'pty already exists' });
      return false;
    }
    const sameSession = [...this.entries.values()].filter((entry) => entry.sessionId === input.sessionId && !entry.closed);
    if (launchMode === 'TUI_ATTACH') {
      if (sameSession.filter((entry) => entry.launchMode === 'TUI_ATTACH').length >= PTY_TUI_ATTACH_MAX_PER_SESSION) {
        sink.error({ ptyId: input.ptyId, code: 'PTY_LIMIT_SESSION', message: 'PTY_LIMIT_SESSION' });
        return false;
      }
    } else if (sameSession.filter((entry) => entry.launchMode === 'SHELL').length >= this.maxPerSession) {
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
    if (launchMode === 'TUI_ATTACH') {
      let command: string[];
      try {
        command = validateControlledArgv(input.command, 'tui_attach');
      } catch {
        sink.error({ ptyId: input.ptyId, code: 'COMMAND_INVALID', message: 'COMMAND_INVALID' });
        return false;
      }
      shellFile = command[0]!;
      shellArgs = command.slice(1);
    }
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
      launchMode,
      process: ptyProcess,
      sink,
      lastInputAt: Date.now(),
      closed: false,
      idleTimer: null,
      replayBuffer: Buffer.alloc(0),
      cmdLabel: basename(shellFile),
      exitWaiters: [],
      exitResult: null,
    };
    this.entries.set(input.ptyId, entry);
    this.wireProcess(entry, ptyProcess);

    const started: Parameters<PtySink['started']>[0] = {
      ptyId: entry.ptyId,
      shell: shellFile,
      cwd: entry.cwd,
      cols,
      rows,
    };
    if (launchMode === 'TUI_ATTACH') {
      started.launchMode = 'TUI_ATTACH';
      started.attached = false;
    }
    sink.started(started);
    this.ensureIdleTimer();
    return true;
  }

  private wireProcess(entry: PtyEntry, ptyProcess: PtyProcess): void {
    ptyProcess.onData((data) => this.handleOutput(entry, data));
    ptyProcess.onExit((event) => {
      entry.exitResult = event;
      const waiters = entry.exitWaiters.splice(0);
      for (const resolve of waiters) resolve(event);
      if (entry.closed) return;
      entry.closed = true;
      this.entries.delete(entry.ptyId);
      this.stopIdleTimerIfEmpty();
      if (entry.launchMode === 'PTY_CLI') {
        void Promise.resolve(this.hookServer?.unbindSession(entry.sessionId, entry.ptyId)).catch(() => undefined);
      }
      entry.sink.exit({
        ptyId: entry.ptyId,
        exitCode: event.exitCode ?? null,
        signal: event.signal ?? null,
        ...(entry.launchMode !== 'SHELL'
          ? { launchMode: entry.launchMode, reason: entry.launchMode === 'PTY_CLI' ? 'cli_exit' : undefined }
          : {}),
      });
    });
  }

  private attachCli(input: PtyOpenInput, sink: PtySink): boolean {
    const available = this.isAvailable();
    if (!available) {
      sink.error({ ptyId: input.ptyId, code: 'PTY_UNAVAILABLE', message: 'PTY_UNAVAILABLE' });
      return false;
    }
    const entry = this.entries.get(input.ptyId);
    if (!entry || entry.closed || entry.launchMode !== 'PTY_CLI') {
      sink.error({ ptyId: input.ptyId, code: 'CLI_SESSION_NOT_RUNNING', message: 'CLI_SESSION_NOT_RUNNING' });
      return false;
    }
    entry.sink = sink;
    const { cols, rows } = clampPtySize(input.cols, input.rows);
    try {
      entry.process.resize(cols, rows);
    } catch {
      // ignore
    }
    entry.lastInputAt = Date.now();
    sink.started({
      ptyId: entry.ptyId,
      shell: entry.cmdLabel,
      cwd: entry.cwd,
      cols,
      rows,
      launchMode: 'PTY_CLI',
      attached: true,
      replayBytes: entry.replayBuffer.length,
    });
    if (entry.replayBuffer.length > 0) {
      const buffer = entry.replayBuffer;
      const chunkSize = 16 * 1024;
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        sink.data({
          ptyId: entry.ptyId,
          data: buffer.subarray(offset, offset + chunkSize).toString('base64'),
        });
      }
    }
    return true;
  }

  async startCliSession(
    input: {
      sessionId: string;
      cwd: string;
      command: string[];
      hookEnvName?: string | null;
      resourceScopeId?: string;
      cols?: number;
      rows?: number;
      ptyId?: string;
    },
    sink: PtySink,
  ): Promise<{ success: boolean; ptyId?: string; error?: string }> {
    const existingPending = this.pendingCliStarts.get(input.sessionId);
    if (existingPending) return existingPending;
    const pending = this.startCliSessionLocked(input, sink).finally(() => {
      if (this.pendingCliStarts.get(input.sessionId) === pending) {
        this.pendingCliStarts.delete(input.sessionId);
      }
    });
    this.pendingCliStarts.set(input.sessionId, pending);
    return pending;
  }

  private async startCliSessionLocked(
    input: {
      sessionId: string;
      cwd: string;
      command: string[];
      hookEnvName?: string | null;
      resourceScopeId?: string;
      cols?: number;
      rows?: number;
      ptyId?: string;
    },
    sink: PtySink,
  ): Promise<{ success: boolean; ptyId?: string; error?: string }> {
    const available = this.probeResult === null ? await this.probeAvailability() : this.isAvailable();
    const ptyId = input.ptyId ?? `${input.sessionId}:${randomUUID()}`;
    if (!available) {
      sink.error({ ptyId, code: 'PTY_UNAVAILABLE', message: 'PTY_UNAVAILABLE' });
      return { success: false, error: 'PTY_UNAVAILABLE' };
    }
    const existing = this.hasSessionCli(input.sessionId);
    if (existing) {
      return { success: true, ptyId: existing };
    }
    const sameSession = [...this.entries.values()].filter((entry) => entry.sessionId === input.sessionId && !entry.closed);
    if (sameSession.filter((entry) => entry.launchMode === 'PTY_CLI').length >= PTY_CLI_MAX_PER_SESSION) {
      sink.error({ ptyId, code: 'PTY_LIMIT_SESSION', message: 'pty limit exceeded' });
      return { success: false, error: 'pty limit exceeded' };
    }
    if (sameSession.filter((entry) => entry.launchMode === 'TUI_ATTACH').length >= 1) {
      sink.error({ ptyId, code: 'PTY_LIMIT_SESSION', message: 'pty limit exceeded' });
      return { success: false, error: 'pty limit exceeded' };
    }
    if (this.entries.size >= this.maxPerController) {
      sink.error({ ptyId, code: 'PTY_LIMIT_CONTROLLER', message: 'pty limit exceeded' });
      return { success: false, error: 'pty limit exceeded' };
    }
    if (!(await this.cwdExists(input.cwd))) {
      sink.error({ ptyId, code: 'SPAWN_FAILED', message: 'cwd not found' });
      return { success: false, error: 'cwd not found' };
    }
    let command: string[];
    try {
      command = validateControlledArgv(input.command, 'pty_cli');
    } catch {
      sink.error({ ptyId, code: 'COMMAND_INVALID', message: 'COMMAND_INVALID' });
      return { success: false, error: 'COMMAND_INVALID' };
    }
    if (!this.hookServer) {
      sink.error({ ptyId, code: 'HOOK_UNAVAILABLE', message: 'HOOK_UNAVAILABLE' });
      return { success: false, error: 'HOOK_UNAVAILABLE' };
    }
    let hookEnv: { ZAG_HOOK_ENDPOINT: string; ZAG_HOOK_TOKEN: string };
    try {
      hookEnv = await this.hookServer.bindSession({ sessionId: input.sessionId, ptyId });
    } catch {
      sink.error({ ptyId, code: 'HOOK_UNAVAILABLE', message: 'HOOK_UNAVAILABLE' });
      return { success: false, error: 'HOOK_UNAVAILABLE' };
    }
    const { cols, rows } = clampPtySize(input.cols, input.rows);
    let file = command[0]!;
    let args = command.slice(1);
    let env: NodeJS.ProcessEnv = {
      ...buildPtyEnv(),
      TERM: 'xterm-256color',
      ZAG_HOOK_ENDPOINT: hookEnv.ZAG_HOOK_ENDPOINT,
      ZAG_HOOK_TOKEN: hookEnv.ZAG_HOOK_TOKEN,
    };
    if (input.hookEnvName) env[input.hookEnvName] = hookEnv.ZAG_HOOK_ENDPOINT;
    if (input.resourceScopeId) {
      const resolveScopeEnv = this.scopeHooks?.resolveScopeEnv ?? this.resolveScopeEnvOption;
      const wrapCommand = this.scopeHooks?.wrapCommand ?? this.wrapCommandOption;
      try {
        if (resolveScopeEnv) env = resolveScopeEnv(input.resourceScopeId, env);
        if (wrapCommand) {
          const wrapped = wrapCommand(input.resourceScopeId, file, args);
          file = wrapped.file;
          args = wrapped.args;
        }
      } catch {
        await Promise.resolve(this.hookServer.unbindSession(input.sessionId, ptyId)).catch(() => undefined);
        sink.error({ ptyId, code: 'SPAWN_FAILED', message: 'SPAWN_FAILED' });
        return { success: false, error: 'SPAWN_FAILED' };
      }
    }
    let ptyProcess: PtyProcess;
    try {
      const mod = await this.loadPty();
      if (!mod) throw new Error('node-pty unavailable');
      ptyProcess = mod.spawn(file, args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: input.cwd,
        env,
      });
    } catch {
      await Promise.resolve(this.hookServer.unbindSession(input.sessionId, ptyId)).catch(() => undefined);
      sink.error({ ptyId, code: 'SPAWN_FAILED', message: 'SPAWN_FAILED' });
      return { success: false, error: 'SPAWN_FAILED' };
    }
    const entry: PtyEntry = {
      ptyId,
      sessionId: input.sessionId,
      cwd: input.cwd,
      launchMode: 'PTY_CLI',
      process: ptyProcess,
      sink,
      lastInputAt: Date.now(),
      closed: false,
      idleTimer: null,
      replayBuffer: Buffer.alloc(0),
      cmdLabel: basename(command[0]!),
      exitWaiters: [],
      exitResult: null,
    };
    this.entries.set(ptyId, entry);
    this.wireProcess(entry, ptyProcess);
    sink.started({
      ptyId,
      shell: entry.cmdLabel,
      cwd: entry.cwd,
      cols,
      rows,
      launchMode: 'PTY_CLI',
      attached: false,
    });
    return { success: true, ptyId };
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

  private waitForExit(entry: PtyEntry): Promise<{ exitCode: number; signal?: number | string } | null> {
    if (entry.exitResult) return Promise.resolve(entry.exitResult);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve(null);
      }, this.closeTimeoutMs);
      timer.unref?.();
      entry.exitWaiters.push((event) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(event);
      });
    });
  }

  async close(ptyId: string, reason?: string): Promise<boolean> {
    const entry = this.entries.get(ptyId);
    if (!entry || entry.closed) return true;
    entry.closed = true;
    this.entries.delete(ptyId);
    this.stopIdleTimerIfEmpty();
    if (entry.launchMode === 'PTY_CLI') {
      void Promise.resolve(this.hookServer?.unbindSession(entry.sessionId, entry.ptyId)).catch(() => undefined);
    }
    const waitPromise = this.waitForExit(entry);
    this.killTree(entry.process.pid);
    const exit = await waitPromise;
    if (!exit) {
      this.log.warn({ event: 'pty_close_exit_timeout', ptyId, timeoutMs: this.closeTimeoutMs }, 'pty process did not confirm exit in time');
      return false;
    }
    entry.sink.exit({
      ptyId,
      exitCode: exit.exitCode ?? null,
      signal: exit.signal ?? null,
      ...(reason ? { reason } : {}),
      ...(entry.launchMode !== 'SHELL' ? { launchMode: entry.launchMode } : {}),
    });
    return true;
  }

  async stopCliSession(sessionId: string): Promise<{
    killed: boolean;
    exitCode?: number | null;
    signal?: number | string | null;
    reason?: string;
  }> {
    const ptyId = this.hasSessionCli(sessionId);
    if (!ptyId) return { killed: false };
    const entry = this.entries.get(ptyId);
    const closed = await this.close(ptyId, 'cli_stop');
    void Promise.resolve(this.hookServer?.unbindSession(sessionId, ptyId)).catch(() => undefined);
    return {
      killed: closed,
      exitCode: entry?.exitResult?.exitCode ?? null,
      signal: entry?.exitResult?.signal ?? null,
      reason: 'cli_stop',
    };
  }

  async closeSession(sessionId: string, reason?: string): Promise<void> {
    await Promise.all(
      [...this.entries.values()]
        .filter((entry) => entry.sessionId === sessionId)
        .map((entry) => this.close(entry.ptyId, reason)),
    );
  }

  async closeAll(reason?: string): Promise<void> {
    await Promise.all(
      [...this.entries.values()].map((entry) => this.close(entry.ptyId, reason)),
    );
  }

  private handleOutput(entry: PtyEntry, data: string): void {
    if (entry.closed || !data) return;
    if (entry.launchMode === 'PTY_CLI') {
      appendReplay(entry, data, this.replayMaxBytes);
    }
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
      if (entry.launchMode === 'PTY_CLI') continue;
      if (now - entry.lastInputAt >= this.idleTimeoutMs) {
        this.log.info({ event: 'pty_idle_timeout', ptyId: entry.ptyId }, 'pty idle timeout');
        void this.close(entry.ptyId, 'idle_timeout');
      }
    }
  }
}

export const ptyManager = new PtyManager();
