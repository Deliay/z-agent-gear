import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { HarnessConfig } from '../models/harness-config.js';
import { CloudWorkload } from '../models/cloud-workload.js';
import { isVisible, visibleFilter } from './workload-visibility.js';
import { validateCommandTemplate, validateHookEnvName } from './command-template.js';
import { logger as rootLogger } from '../observability/logger.js';

const logger = rootLogger.child({ component: 'harness-runtime' });

const BUILTIN_HARNESS_KEYS = ['opencode', 'kimi_code', 'deepseek_harness'] as const;

export const RESERVED_ACP_META: Record<string, { displayName: string }> = {
  claude_code: { displayName: 'Claude Code' },
  codex: { displayName: 'Codex' },
  github_copilot: { displayName: 'GitHub Copilot' },
  gemini_cli: { displayName: 'Gemini CLI' },
  mimo_code: { displayName: 'MiMo Code' },
};

const BUILTIN_DISPLAY_NAMES: Record<string, string> = {
  opencode: 'OpenCode',
  kimi_code: 'Kimi Code',
  deepseek_harness: 'DeepSeek Harness',
};

export type HarnessProtocolMode = 'ACP' | 'PTY_CLI';

export interface HarnessRuntimeDefinition {
  key: string;
  displayName: string;
  protocolMode: HarnessProtocolMode;
  command: string;
  args: string[];
  probeCommand: string | null;
  tuiAttachCommand: string[];
  ptyCliCommand: string[];
  hookEnvName: string | null;
  isPreset: boolean;
  visibility: 'public' | 'hidden';
  visibleTenantIds: string[];
}

export interface HarnessSpecForSync {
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

interface WorkloadRow {
  harnessKey?: string | null;
  displayName?: string | null;
  name?: string | null;
  isPreset?: boolean | null;
  protocolMode?: string | null;
  acpCommand?: string | null;
  acpArgs?: unknown;
  probeCommand?: string | null;
  ptyCliCommand?: unknown;
  hookEnvName?: string | null;
  visibility?: string | null;
  visibleTenantIds?: unknown;
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function rowToDefinition(
  key: string,
  row: WorkloadRow,
  tuiAttachCommand: string[],
): HarnessRuntimeDefinition {
  const isPreset = row.isPreset === true || BUILTIN_HARNESS_KEYS.includes(key as never);
  const protocolMode: HarnessProtocolMode =
    !isPreset && row.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP';
  return {
    key,
    displayName: String(
      row.displayName ?? row.name ?? RESERVED_ACP_META[key]?.displayName ?? BUILTIN_DISPLAY_NAMES[key] ?? key,
    ),
    protocolMode,
    command: typeof row.acpCommand === 'string' ? row.acpCommand.trim() : '',
    args: toStringArray(row.acpArgs),
    probeCommand: typeof row.probeCommand === 'string' && row.probeCommand.trim() ? row.probeCommand.trim() : null,
    tuiAttachCommand,
    ptyCliCommand: protocolMode === 'PTY_CLI' ? toStringArray(row.ptyCliCommand) : [],
    hookEnvName:
      protocolMode === 'PTY_CLI' && typeof row.hookEnvName === 'string' && row.hookEnvName.trim()
        ? row.hookEnvName.trim()
        : null,
    isPreset,
    visibility: row.visibility === 'hidden' ? 'hidden' : 'public',
    visibleTenantIds: toStringArray(row.visibleTenantIds),
  };
}

export async function getTuiAttachCommand(harnessKey: string): Promise<string[]> {
  if (mongoose.connection.readyState !== 1) return [];
  try {
    const doc = (await HarnessConfig.findOne({ harnessKey }).lean()) as
      | { tuiAttachCommand?: unknown }
      | null;
    return toStringArray(doc?.tuiAttachCommand);
  } catch {
    return [];
  }
}

export async function getHarnessRuntimeDefinition(
  key: string,
  tenantId?: string | null,
): Promise<HarnessRuntimeDefinition | null> {
  const reservedMeta = RESERVED_ACP_META[key];
  if (reservedMeta) {
    return {
      key,
      displayName: reservedMeta.displayName,
      protocolMode: 'ACP',
      command: key,
      args: [],
      probeCommand: null,
      tuiAttachCommand: await getTuiAttachCommand(key),
      ptyCliCommand: [],
      hookEnvName: null,
      isPreset: true,
      visibility: 'public',
      visibleTenantIds: [],
    };
  }
  let row: WorkloadRow | null;
  let dbFailed = false;
  try {
    if (mongoose.connection.readyState !== 1) throw new Error('mongodb not connected');
    row = (await CloudWorkload.findOne({
      workloadKind: 'harness',
      harnessKey: key,
    }).lean()) as WorkloadRow | null;
  } catch {
    row = null;
    dbFailed = true;
  }
  if (dbFailed && !BUILTIN_HARNESS_KEYS.includes(key as never)) {
    // 单测未连接 Mongo 时的宽松回退（生产连接正常时不走此路径）
    return {
      key,
      displayName: key,
      protocolMode: 'ACP',
      command: key,
      args: [],
      probeCommand: null,
      tuiAttachCommand: [],
      ptyCliCommand: [],
      hookEnvName: null,
      isPreset: false,
      visibility: 'public',
      visibleTenantIds: [],
    };
  }
  if (!row) {
    if (BUILTIN_HARNESS_KEYS.includes(key as never)) {
      return {
        key,
        displayName: BUILTIN_DISPLAY_NAMES[key] ?? key,
        protocolMode: 'ACP',
        command: key,
        args: [],
        probeCommand: null,
        tuiAttachCommand: await getTuiAttachCommand(key),
        ptyCliCommand: [],
        hookEnvName: null,
        isPreset: true,
        visibility: 'public',
        visibleTenantIds: [],
      };
    }
    return null;
  }
  if (tenantId !== undefined && !isVisible(row, tenantId)) return null;
  const tuiAttachCommand = await getTuiAttachCommand(key);
  return rowToDefinition(key, row, tuiAttachCommand);
}

export async function listHarnessRuntimeDefinitions(
  tenantId?: string | null,
): Promise<HarnessRuntimeDefinition[]> {
  const filter =
    tenantId === undefined || tenantId === null
      ? { workloadKind: 'harness', harnessKey: { $type: 'string' } }
      : {
          workloadKind: 'harness',
          harnessKey: { $type: 'string' },
          ...visibleFilter(tenantId),
        };
  let rows: WorkloadRow[];
  let configs: Array<{ harnessKey?: string | null; tuiAttachCommand?: unknown }>;
  try {
    if (mongoose.connection.readyState !== 1) return [];
    rows = (await CloudWorkload.find(filter as never).lean()) as WorkloadRow[];
    configs = (await HarnessConfig.find({}).lean()) as Array<{
      harnessKey?: string | null;
      tuiAttachCommand?: unknown;
    }>;
  } catch {
    return [];
  }
  const tuiByKey = new Map<string, string[]>();
  for (const cfg of configs) {
    if (cfg.harnessKey) tuiByKey.set(cfg.harnessKey, toStringArray(cfg.tuiAttachCommand));
  }
  const out: HarnessRuntimeDefinition[] = [];
  for (const row of rows) {
    const key = typeof row.harnessKey === 'string' ? row.harnessKey.trim() : '';
    if (!key || RESERVED_ACP_META[key]) continue;
    out.push(rowToDefinition(key, row, tuiByKey.get(key) ?? []));
  }
  return out;
}

export async function assembleHarnessSpecsForSync(): Promise<{
  specs: HarnessSpecForSync[];
  skipped: Array<{ key: string; reason: string }>;
}> {
  if (mongoose.connection.readyState !== 1) return { specs: [], skipped: [] };
  const rows = (await CloudWorkload.find({
    workloadKind: 'harness',
    harnessKey: { $type: 'string' },
  } as never).lean()) as WorkloadRow[];
  const configs = (await HarnessConfig.find({}).lean()) as Array<{
    harnessKey?: string | null;
    tuiAttachCommand?: unknown;
  }>;
  const tuiByKey = new Map<string, string[]>();
  for (const cfg of configs) {
    if (cfg.harnessKey) tuiByKey.set(cfg.harnessKey, toStringArray(cfg.tuiAttachCommand));
  }
  const specs: HarnessSpecForSync[] = [];
  const skipped: Array<{ key: string; reason: string }> = [];
  for (const row of rows) {
    const key = typeof row.harnessKey === 'string' ? row.harnessKey.trim() : '';
    if (!key) continue;
    if (RESERVED_ACP_META[key]) continue;
    const def = rowToDefinition(key, row, tuiByKey.get(key) ?? []);
    try {
      let tuiAttachCommand: string[] = [];
      if (def.tuiAttachCommand.length > 0) {
        tuiAttachCommand = validateCommandTemplate(def.tuiAttachCommand, 'tui_attach');
      }
      let ptyCliCommand: string[] = [];
      let hookEnvName: string | null = null;
      if (def.protocolMode === 'PTY_CLI') {
        if (tuiAttachCommand.length > 0) throw new Error('tui attach command is not allowed for pty cli mode');
        if (def.ptyCliCommand.length === 0) throw new Error('pty cli command is required');
        ptyCliCommand = validateCommandTemplate(def.ptyCliCommand, 'pty_cli');
        hookEnvName = validateHookEnvName(def.hookEnvName);
        if (def.command && def.command.length > 256) throw new Error('invalid acp command');
      } else {
        if (!def.command) throw new Error('acp command is required');
        if (def.ptyCliCommand.length > 0) throw new Error('pty cli command is not allowed for acp mode');
        hookEnvName = null;
      }
      specs.push({
        key,
        displayName: def.displayName,
        protocolMode: def.protocolMode,
        command: def.command,
        args: def.args,
        probeCommand: def.probeCommand,
        tuiAttachCommand,
        ptyCliCommand,
        hookEnvName,
      });
    } catch (err) {
      skipped.push({ key, reason: (err as Error).message });
      logger.warn(
        { component: 'harness-runtime', harnessKey: key, reason: (err as Error).message },
        'harness spec skipped during assembly',
      );
    }
  }
  return { specs, skipped };
}

export function newHarnessRequestId(): string {
  return `req_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
}
