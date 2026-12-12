import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/** 单条 Harness 运行规格（cloud-controller `harness:specs` / `ZAG_HARNESS_SPECS`）。 */
export interface HarnessSpec {
  key: string;
  displayName: string;
  command: string;
  args: string[];
  probeCommand: string | null;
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
  const command = typeof record.command === 'string' ? record.command.trim() : '';
  if (!command) return null;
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
  return {
    key,
    displayName:
      typeof record.displayName === 'string' && record.displayName.trim()
        ? record.displayName.trim()
        : key,
    command,
    args: (args as unknown[]).map(String),
    probeCommand: typeof probe === 'string' && probe.trim() ? probe.trim() : null,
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
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const byKey = new Map<string, HarnessSpec>();
  for (const item of parsed) {
    const spec = normalizeSpec(item);
    if (!spec) return [];
    byKey.set(spec.key, spec);
  }
  return [...byKey.values()];
}

/** 校验任意 payload 的 specs（`harness:specs` 事件）；非法返回 null。 */
export function normalizeHarnessSpecs(raw: unknown): HarnessSpec[] | null {
  if (!Array.isArray(raw)) return null;
  const result: HarnessSpec[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const spec = normalizeSpec(item);
    if (!spec || seen.has(spec.key)) return null;
    seen.add(spec.key);
    result.push(spec);
  }
  return result;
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
  try {
    const { stdout } = await execAsync(command, {
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
    });
    return String(stdout);
  } catch {
    return null;
  }
}
