import { exec } from 'child_process';
import { promisify } from 'util';
import { logger as rootLogger } from '../observability/logger.js';
import { validateCommandTemplate, validateHookEnvName } from '../command-template.js';

const execAsync = promisify(exec);
const specLogger = rootLogger.child({ component: 'acp-specs' });

/** 单条 Harness 运行规格（cloud-controller `harness:specs` / `ZAG_HARNESS_SPECS`）。 */
export type HarnessProtocolMode = 'ACP' | 'PTY_CLI';

export interface HarnessSpec {
  key: string;
  displayName: string;
  protocolMode: HarnessProtocolMode;
  command: string;
  args: string[];
  probeCommand: string | null;
  tuiAttachCommand: string[];
  ptyCliCommand: string[];
  hookEnvName: string | null;
}

export const HARNESS_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const MAX_ACP_ARGS = 20;
export const MAX_ACP_ARG_LENGTH = 128;
export const MAX_PROBE_COMMAND_LENGTH = 512;
/** 单条探测命令超时上限（契约 §7.1：5000ms）。 */
export const HARNESS_PROBE_TIMEOUT_MS = 5_000;

function normalizeSpec(raw: unknown): HarnessSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const key = typeof record.key === 'string' ? record.key : '';
  if (!HARNESS_KEY_PATTERN.test(key)) return null;
  const protocolMode: HarnessProtocolMode =
    record.protocolMode === undefined || record.protocolMode === null
      ? 'ACP'
      : record.protocolMode === 'ACP' || record.protocolMode === 'PTY_CLI'
        ? record.protocolMode
        : (null as never);
  if (!protocolMode) return null;
  const command = typeof record.command === 'string' ? record.command.trim() : '';
  const args = Array.isArray(record.args) ? record.args : [];
  if (
    args.length > MAX_ACP_ARGS ||
    args.some((arg) => typeof arg !== 'string' || arg.length > MAX_ACP_ARG_LENGTH)
  ) {
    return null;
  }
  const probe = record.probeCommand;
  if (probe !== undefined && probe !== null) {
    if (typeof probe !== 'string' || probe.length > MAX_PROBE_COMMAND_LENGTH) return null;
  }
  let tuiAttachCommand: string[] = [];
  if (record.tuiAttachCommand !== undefined && record.tuiAttachCommand !== null) {
    if (!Array.isArray(record.tuiAttachCommand)) return null;
    if (record.tuiAttachCommand.length > 0) {
      try {
        tuiAttachCommand = validateCommandTemplate(record.tuiAttachCommand, 'tui_attach');
      } catch {
        return null;
      }
    }
  }
  let ptyCliCommand: string[] = [];
  if (record.ptyCliCommand !== undefined && record.ptyCliCommand !== null) {
    if (!Array.isArray(record.ptyCliCommand)) return null;
    if (record.ptyCliCommand.length > 0) {
      try {
        ptyCliCommand = validateCommandTemplate(record.ptyCliCommand, 'pty_cli');
      } catch {
        return null;
      }
    }
  }
  let hookEnvName: string | null = null;
  try {
    hookEnvName = validateHookEnvName(record.hookEnvName ?? null);
  } catch {
    return null;
  }
  if (protocolMode === 'ACP') {
    if (!command || ptyCliCommand.length > 0 || hookEnvName !== null) return null;
  } else {
    if (tuiAttachCommand.length > 0 || ptyCliCommand.length === 0) return null;
  }
  return {
    key,
    displayName:
      typeof record.displayName === 'string' && record.displayName.trim()
        ? record.displayName.trim()
        : key,
    protocolMode,
    command,
    args: (args as unknown[]).map(String),
    probeCommand: typeof probe === 'string' && probe.trim() ? probe.trim() : null,
    tuiAttachCommand: protocolMode === 'ACP' ? tuiAttachCommand : [],
    ptyCliCommand: protocolMode === 'PTY_CLI' ? ptyCliCommand : [],
    hookEnvName: protocolMode === 'PTY_CLI' ? hookEnvName : null,
  };
}

/**
 * 解析 `ZAG_HARNESS_SPECS`（创建期引导快照）：
 * - 必须是 JSON 数组；任一项非法 → 整体回退 `[]`（不阻断容器启动）；
 * - 同一 key 去重（后者覆盖前者）。
 */
export function parseHarnessSpecsEnv(raw: unknown): HarnessSpec[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    specLogger.warn({ event: 'harness_specs_env_invalid', reason: 'invalid_json' }, 'ignore invalid ZAG_HARNESS_SPECS');
    return [];
  }
  if (!Array.isArray(parsed)) {
    specLogger.warn({ event: 'harness_specs_env_invalid', reason: 'not_array' }, 'ignore invalid ZAG_HARNESS_SPECS');
    return [];
  }
  const byKey = new Map<string, HarnessSpec>();
  for (const item of parsed) {
    const spec = normalizeSpec(item);
    if (!spec) {
      specLogger.warn({ event: 'harness_specs_env_invalid', reason: 'invalid_item' }, 'ignore invalid ZAG_HARNESS_SPECS');
      return [];
    }
    byKey.set(spec.key, spec);
  }
  return [...byKey.values()];
}

/** 校验任意 payload 的 specs（`harness:specs` 事件）：顶层非法返回 null；数组内单项非法跳过并汇总。 */
export function normalizeHarnessSpecs(
  raw: unknown,
): { specs: HarnessSpec[]; skipped: Array<{ key: string; reason: string }> } | null {
  if (!Array.isArray(raw)) return null;
  const result: HarnessSpec[] = [];
  const skipped: Array<{ key: string; reason: string }> = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const keyGuess =
      item && typeof item === 'object' && typeof (item as { key?: unknown }).key === 'string'
        ? String((item as { key: string }).key)
        : '';
    const spec = normalizeSpec(item);
    if (!spec) {
      skipped.push({ key: keyGuess, reason: 'invalid_spec' });
      continue;
    }
    if (seen.has(spec.key)) {
      skipped.push({ key: spec.key, reason: 'duplicate_key' });
      continue;
    }
    seen.add(spec.key);
    result.push(spec);
  }
  return { specs: result, skipped };
}

/**
 * 动态 Harness 注册表（进程内）：`harness:specs` 事件全量原子替换；
 * `ZAG_HARNESS_SPECS` 仅作启动引导；空表时调用方回退内置映射。
 */
export class DynamicHarnessRegistry {
  private specs = new Map<string, HarnessSpec>();
  private revision = 0;

  replace(specs: HarnessSpec[]): void {
    this.specs = new Map(specs.map((spec) => [spec.key, { ...spec }]));
    this.revision += 1;
  }

  get(key: string): HarnessSpec | undefined {
    return this.specs.get(key);
  }

  list(): HarnessSpec[] {
    return [...this.specs.values()].map((spec) => ({ ...spec }));
  }

  get size(): number {
    return this.specs.size;
  }

  /** 探测缓存失效标记（当前探测不缓存，保留调用点语义）。 */
  invalidateProbes(): void {
    this.revision += 1;
  }

  getRevision(): number {
    return this.revision;
  }
}

/** 进程级共享动态注册表（socket 事件写入、检测/拉起读取）。 */
export const dynamicHarnessRegistry = new DynamicHarnessRegistry();

/**
 * 执行探测命令（shell 形态），单条超时 5000ms；失败/超时返回 `null`。
 * 仅处理管理员配置的受信命令，不打印命令原文。
 */
export async function runProbeCommand(
  command: string,
  timeoutMs: number = HARNESS_PROBE_TIMEOUT_MS,
): Promise<string | null> {
  const result = await runProbeCommandDetailed(command, timeoutMs);
  return result.ok ? result.stdout : null;
}

export interface ProbeCommandResult {
  ok: boolean;
  stdout: string | null;
  timedOut: boolean;
  durationMs: number;
}

/**
 * 探测命令详细结果（供 detector 记录超时与耗时；不返回/打印命令原文）。
 * 超时判定：exec 被 kill 或 signal 非空；命令不存在等失败 `timedOut=false`。
 */
export async function runProbeCommandDetailed(
  command: string,
  timeoutMs: number = HARNESS_PROBE_TIMEOUT_MS,
): Promise<ProbeCommandResult> {
  const startedAt = Date.now();
  try {
    const { stdout } = await execAsync(command, {
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
    });
    return { ok: true, stdout: String(stdout), timedOut: false, durationMs: Date.now() - startedAt };
  } catch (err) {
    const error = err as { killed?: boolean; signal?: string | null };
    return {
      ok: false,
      stdout: null,
      timedOut: error.killed === true || Boolean(error.signal),
      durationMs: Date.now() - startedAt,
    };
  }
}
