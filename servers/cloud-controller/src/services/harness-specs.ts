import type { ObservationLogger } from '../observability/logger.js';
import type { CloudWorkloadEntity, WorkloadRepository } from '../repositories/workload-repository.js';

/** Harness 运行规格（下发 agent-gear 的最小集合）。 */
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
export const MAX_HARNESS_COMMAND_LENGTH = 256;
export const MAX_DISPLAY_NAME_LENGTH = 64;

/** 校验结果：`null` 表示通过，否则为可读原因（用于 400 INVALID_HARNESS）。 */
export type HarnessSpecsValidation = { ok: true; specs: HarnessSpec[] } | { ok: false; reason: string };

function normalizeSpec(raw: unknown): HarnessSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const key = typeof record.key === 'string' ? record.key : '';
  if (!HARNESS_KEY_PATTERN.test(key)) return null;
  const command = typeof record.command === 'string' ? record.command.trim() : '';
  if (!command || command.length > MAX_HARNESS_COMMAND_LENGTH) return null;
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
  const displayName = typeof record.displayName === 'string' && record.displayName.trim()
    ? record.displayName.trim()
    : key;
  if (displayName.length > MAX_DISPLAY_NAME_LENGTH) return null;
  return {
    key,
    displayName,
    command,
    args: (args as unknown[]).map(String),
    probeCommand: typeof probe === 'string' && probe.trim() ? probe.trim() : null,
  };
}

/**
 * 校验 `harnessSpecs` 与 `harnessTypes` 的一致性：
 * - 集合必须一一对应（不多不少、无重复 key）；
 * - 每个 spec 的 key 格式、command 非空、args/probe/displayName 边界。
 */
export function validateHarnessSpecs(
  harnessTypes: readonly string[],
  rawSpecs: unknown,
): HarnessSpecsValidation {
  if (!Array.isArray(rawSpecs)) return { ok: false, reason: 'harnessSpecs must be an array' };
  if (rawSpecs.length !== harnessTypes.length) {
    return { ok: false, reason: 'harnessSpecs does not match harnessTypes' };
  }
  const specs: HarnessSpec[] = [];
  const seen = new Set<string>();
  for (const raw of rawSpecs) {
    const spec = normalizeSpec(raw);
    if (!spec) return { ok: false, reason: 'invalid harness spec' };
    if (seen.has(spec.key)) return { ok: false, reason: 'duplicate harness spec key' };
    seen.add(spec.key);
    specs.push(spec);
  }
  const typeSet = new Set(harnessTypes);
  if (typeSet.size !== specs.length || specs.some((spec) => !typeSet.has(spec.key))) {
    return { ok: false, reason: 'harnessSpecs does not match harnessTypes' };
  }
  return { ok: true, specs };
}

/** 将工作负载定义裁剪为运行期规格；缺少命令/key 时返回 null（调用方跳过 + warn）。 */
export function buildHarnessSpec(workload: CloudWorkloadEntity): HarnessSpec | null {
  const key = workload.harnessKey ?? workload.harnessType ?? '';
  if (!HARNESS_KEY_PATTERN.test(key)) return null;
  const command = typeof workload.acpCommand === 'string' ? workload.acpCommand.trim() : '';
  if (!command) return null;
  return {
    key,
    displayName: workload.displayName ?? workload.name ?? key,
    command,
    args: Array.isArray(workload.acpArgs) ? workload.acpArgs.map(String) : [],
    probeCommand:
      typeof workload.probeCommand === 'string' && workload.probeCommand.trim()
        ? workload.probeCommand.trim()
        : null,
  };
}

/**
 * 从只读镜像装配 `harnessTypes` 对应的运行规格（全量）。
 * 缺失/非法 key 跳过并 warn，不阻断其他 key。
 */
export async function assembleHarnessSpecs(
  harnessTypes: readonly string[],
  repository: WorkloadRepository,
  logger: ObservationLogger,
): Promise<HarnessSpec[]> {
  const keys = [...new Set(harnessTypes.map(String))]
    .filter((key) => key.length > 0);
  if (keys.length === 0) return [];
  try {
    const definitions = await repository.findByHarnessKeys(keys);
    const byKey = new Map(definitions.map((definition) => [
      definition.harnessKey ?? definition.harnessType ?? '',
      definition,
    ]));
    const specs: HarnessSpec[] = [];
    for (const key of keys) {
      const definition = byKey.get(key);
      const spec = definition ? buildHarnessSpec(definition) : null;
      if (!spec) {
        logger.warn(
          { component: 'harness-specs', harnessKey: key, reason: definition ? 'invalid_definition' : 'not_found' },
          'skip harness spec assembly',
        );
        continue;
      }
      specs.push(spec);
    }
    return specs;
  } catch (err) {
    logger.warn({ component: 'harness-specs', err }, 'assemble harness specs failed');
    return [];
  }
}
