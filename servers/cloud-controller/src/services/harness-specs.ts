import type { ObservationLogger } from '../observability/logger.js';
import type { CloudWorkloadEntity, WorkloadRepository } from '../repositories/workload-repository.js';
import type { HarnessConfigRepository } from '../repositories/harness-config-repository.js';
import { validateCommandTemplate, validateHookEnvName } from './command-template.js';

export type HarnessProtocolMode = 'ACP' | 'PTY_CLI';

/** Harness 运行规格（下发 agent-gear 的最小集合）。 */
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
export const MAX_HARNESS_COMMAND_LENGTH = 256;
export const MAX_DISPLAY_NAME_LENGTH = 64;

export type HarnessSpecsValidation = { ok: true; specs: HarnessSpec[] } | { ok: false; reason: string };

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
  if (protocolMode === 'ACP' && (!command || command.length > MAX_HARNESS_COMMAND_LENGTH)) return null;
  if (command.length > MAX_HARNESS_COMMAND_LENGTH) return null;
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
  if (protocolMode === 'PTY_CLI') {
    if (tuiAttachCommand.length > 0 || ptyCliCommand.length === 0) return null;
  } else {
    if (ptyCliCommand.length > 0 || hookEnvName !== null) return null;
  }
  return {
    key,
    displayName,
    protocolMode,
    command,
    args: (args as unknown[]).map(String),
    probeCommand: typeof probe === 'string' && probe.trim() ? probe.trim() : null,
    tuiAttachCommand,
    ptyCliCommand: protocolMode === 'PTY_CLI' ? ptyCliCommand : [],
    hookEnvName: protocolMode === 'PTY_CLI' ? hookEnvName : null,
  };
}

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

export function buildHarnessSpec(
  workload: CloudWorkloadEntity,
  tuiAttachCommand: string[] = [],
): HarnessSpec | null {
  const key = workload.harnessKey ?? workload.harnessType ?? '';
  if (!HARNESS_KEY_PATTERN.test(key)) return null;
  const protocolMode: HarnessProtocolMode =
    workload.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP';
  const command = typeof workload.acpCommand === 'string' ? workload.acpCommand.trim() : '';
  const displayName = workload.displayName ?? workload.name ?? key;
  if (displayName.length > MAX_DISPLAY_NAME_LENGTH) return null;
  const args = Array.isArray(workload.acpArgs) ? workload.acpArgs.map(String) : [];
  if (args.length > MAX_ACP_ARGS || args.some((arg) => arg.length > MAX_ACP_ARG_LENGTH)) return null;
  const probeCommand =
    typeof workload.probeCommand === 'string' && workload.probeCommand.trim()
      ? workload.probeCommand.trim()
      : null;
  if (probeCommand && probeCommand.length > MAX_PROBE_COMMAND_LENGTH) return null;
  let tui: string[] = [];
  let pty: string[] = [];
  let hook: string | null = null;
  try {
    if (protocolMode === 'ACP') {
      if (!command || command.length > MAX_HARNESS_COMMAND_LENGTH) return null;
      if (Array.isArray(workload.ptyCliCommand) && workload.ptyCliCommand.length > 0) return null;
      tui = tuiAttachCommand.length > 0 ? validateCommandTemplate(tuiAttachCommand, 'tui_attach') : [];
    } else {
      if (command.length > MAX_HARNESS_COMMAND_LENGTH) return null;
      if (tuiAttachCommand.length > 0) return null;
      const rawPty = Array.isArray(workload.ptyCliCommand) ? workload.ptyCliCommand : [];
      if (rawPty.length === 0) return null;
      pty = validateCommandTemplate(rawPty, 'pty_cli');
      hook = validateHookEnvName(workload.hookEnvName ?? null);
    }
  } catch {
    return null;
  }
  return {
    key,
    displayName,
    protocolMode,
    command,
    args,
    probeCommand,
    tuiAttachCommand: tui,
    ptyCliCommand: pty,
    hookEnvName: hook,
  };
}

export async function assembleHarnessSpecs(
  harnessTypes: readonly string[],
  repository: WorkloadRepository,
  logger: ObservationLogger,
  configRepository?: HarnessConfigRepository,
): Promise<HarnessSpec[]> {
  const keys = [...new Set(harnessTypes.map(String))].filter((key) => key.length > 0);
  if (keys.length === 0) return [];
  try {
    const definitions = await repository.findByHarnessKeys(keys);
    const configs = configRepository ? await configRepository.findByKeys(keys) : new Map<string, string[]>();
    const byKey = new Map(definitions.map((definition) => [
      definition.harnessKey ?? definition.harnessType ?? '',
      definition,
    ]));
    const specs: HarnessSpec[] = [];
    for (const key of keys) {
      const definition = byKey.get(key);
      const spec = definition ? buildHarnessSpec(definition, configs.get(key) ?? []) : null;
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
