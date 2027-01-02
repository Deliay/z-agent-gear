import mongoose from 'mongoose';
import { CloudWorkload } from '../models/cloud-workload.js';
import { findStoredWorkloadLogs } from '../models/cloud-workload-log.js';
import { Tenant } from '../models/tenant.js';
import {
  HARNESS_KEY_PATTERN,
  RESERVED_HARNESS_KEYS,
  isBuiltinHarnessKey,
} from '../models/harness-config.js';
import { validateCompactCommand, harnessConfigService } from './harness-config.js';
import { validateCommandTemplate, validateHookEnvName } from './command-template.js';
import { logger as rootLogger } from '../observability/logger.js';

const logger = rootLogger.child({ component: 'workload-visibility' });

/** 契约 `CloudWorkloadParamField` 的服务端形态（枚举已大写，与 GraphQL 契约一致） */
export interface CloudWorkloadParamFieldDTO {
  key: string;
  label: string;
  type: 'SELECT' | 'MULTI_SELECT' | 'TEXT' | 'BOOLEAN';
  options: string[];
  defaultValue: unknown;
}

/** 契约 `CloudWorkload` 的服务端形态（时间为 ISO 字符串，脚本可空归一为 null） */
export interface CloudWorkloadDTO {
  id: string;
  name: string;
  initScript: string | null;
  postScript: string | null;
  paramSchema: CloudWorkloadParamFieldDTO[];
  dependsOnWorkloadIds: string[];
  isPreset: boolean;
  /** STANDARD / HARNESS / CONTAINER；历史数据缺省 STANDARD */
  workloadKind: string;
  /** 历史 harness 类型列（deprecated；standard/container 为 null） */
  harnessType: string | null;
  /** Harness 标识（小写 slug）；standard/container 为 null */
  harnessKey: string | null;
  /** 容器基础镜像标识（小写 slug）；仅 CONTAINER 有值 */
  containerKey: string | null;
  /** 容器 OCI 镜像地址；仅 CONTAINER 有值 */
  containerImage: string | null;
  /** 展示名称；缺省回退 name */
  displayName: string;
  /** ACP 启动命令与参数（仅 HARNESS） */
  acpCommand: string | null;
  acpArgs: string[];
  protocolMode: 'ACP' | 'PTY_CLI';
  ptyCliCommand: string[];
  hookEnvName: string | null;
  probeCommand: string | null;
  /** PUBLIC / HIDDEN */
  visibility: string;
  visibleTenantIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** 契约 `CloudWorkloadLog` 的服务端形态（枚举已大写、时间为 ISO 字符串/null） */
export interface CloudWorkloadLogDTO {
  id: string;
  containerId: string;
  workloadId: string;
  workloadName: string;
  phase: string;
  status: string;
  script: string;
  params: Record<string, unknown>;
  /** 本次启动该项是否为「必须」；历史记录缺省 false。 */
  required: boolean;
  /** START / RUNTIME；历史记录缺省 START。 */
  trigger: string;
  /** ADMIN / USER / MCP / SYSTEM；历史记录缺省 ADMIN。 */
  source: string;
  exitCode: number | null;
  log: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** 契约 `CloudWorkloadParamFieldInput`（GraphQL enum 传入为大写，服务层归一为内部小写） */
export interface CloudWorkloadParamFieldInput {
  key: string;
  label: string;
  type: string;
  options?: string[] | null;
  defaultValue: unknown;
}

export interface CreateCloudWorkloadInput {
  name: string;
  initScript?: string | null;
  postScript?: string | null;
  paramSchema?: CloudWorkloadParamFieldInput[] | null;
  dependsOnWorkloadIds?: string[] | null;
  workloadKind?: string | null;
  harnessKey?: string | null;
  containerKey?: string | null;
  containerImage?: string | null;
  displayName?: string | null;
  acpCommand?: string | null;
  acpArgs?: string[] | null;
  protocolMode?: string | null;
  ptyCliCommand?: string[] | null;
  hookEnvName?: string | null;
  probeCommand?: string | null;
  compactCommand?: string | null;
  visibility?: string | null;
  visibleTenantIds?: string[] | null;
}

export interface UpdateCloudWorkloadInput {
  name?: string;
  initScript?: string | null;
  postScript?: string | null;
  paramSchema?: CloudWorkloadParamFieldInput[] | null;
  dependsOnWorkloadIds?: string[] | null;
  /** 不可变字段（GraphQL 不暴露；服务层防御性校验） */
  workloadKind?: string | null;
  harnessKey?: string | null;
  containerKey?: string | null;
  containerImage?: string | null;
  displayName?: string | null;
  acpCommand?: string | null;
  acpArgs?: string[] | null;
  protocolMode?: string | null;
  ptyCliCommand?: string[] | null;
  hookEnvName?: string | null;
  probeCommand?: string | null;
  /** 服务层防御性字段（GraphQL 不暴露；更新走 Harness 配置页） */
  compactCommand?: string | null;
  visibility?: string | null;
  visibleTenantIds?: string[] | null;
}

/** 名称 trim 后上限（裁决 12） */
export const WORKLOAD_NAME_MAX_LENGTH = 64;
/** 单脚本上限：16 KiB（裁决 12） */
export const WORKLOAD_SCRIPT_MAX_BYTES = 16 * 1024;
/** 参数数量上限（裁决 6） */
export const WORKLOAD_MAX_PARAMS = 20;
/** 参数 key 正则（裁决 6） */
export const WORKLOAD_PARAM_KEY_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
/** 参数 label 长度上限（裁决 6） */
export const WORKLOAD_PARAM_LABEL_MAX_LENGTH = 64;
/** 下拉可选项数量上限（裁决 6） */
export const WORKLOAD_PARAM_OPTIONS_MAX = 50;
/** 单个可选项字符数上限（裁决 6） */
export const WORKLOAD_PARAM_OPTION_MAX_LENGTH = 100;
/** TEXT 参数值字符数上限（裁决 6） */
export const WORKLOAD_PARAM_TEXT_MAX_LENGTH = 1024;
/** 依赖数量上限（裁决 6/9） */
export const WORKLOAD_MAX_DEPENDENCIES = 5;
/** ACP 参数上限与单项长度上限 */
export const ACP_ARGS_MAX = 20;
export const ACP_ARG_MAX_LENGTH = 128;
/** ACP 启动命令 / 探测命令长度上限 */
export const ACP_COMMAND_MAX_LENGTH = 256;
export const PROBE_COMMAND_MAX_LENGTH = 512;
/** 展示名称长度上限 */
export const DISPLAY_NAME_MAX_LENGTH = 64;
/** 可见租户名单上限 */
export const MAX_VISIBLE_TENANTS = 200;
/** 容器基础镜像标识正则与镜像地址长度上限 */
export const CONTAINER_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const CONTAINER_IMAGE_MAX_LENGTH = 512;

/** 内部小写阶段 → GraphQL 大写枚举 */
const PHASE_TO_GQL: Record<string, string> = { init: 'INIT', post: 'POST' };
/** 内部小写状态 → GraphQL 大写枚举 */
const LOG_STATUS_TO_GQL: Record<string, string> = {
  pending: 'PENDING',
  running: 'RUNNING',
  success: 'SUCCESS',
  failed: 'FAILED',
  timeout: 'TIMEOUT',
};

/** 内部存储的参数字段类型（小写） */
type StoredParamType = 'select' | 'multi_select' | 'text' | 'boolean';
const STORED_PARAM_TYPES: readonly StoredParamType[] = ['select', 'multi_select', 'text', 'boolean'];

interface NormalizedParamField {
  key: string;
  label: string;
  type: StoredParamType;
  options: string[];
  defaultValue: unknown;
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** 空串/纯空白归一为 null，真实脚本原样保留 */
function normalizeScript(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value.trim() === '' ? null : value;
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

/**
 * 校验收敛（裁决 12）：名称 trim 后 1~64 且唯一（唯一性由 DB 唯一索引兜底），
 * 脚本各自 ≤16 KiB，至少其一非空。抛出的错误文案与契约对齐。
 */
function assertName(name: string): void {
  if (!name) throw new Error('name is required');
  if (name.length > WORKLOAD_NAME_MAX_LENGTH) {
    throw new Error(`name must be at most ${WORKLOAD_NAME_MAX_LENGTH} characters`);
  }
}

function assertScripts(
  initScript: string | null,
  postScript: string | null,
  kind: 'standard' | 'harness' | 'container' = 'standard',
): void {
  if (kind === 'container') {
    // CONTAINER 不允许脚本；空白已在调用前归一为 null，任何非空脚本优先拒绝（先于 16 KiB 校验）。
    if (initScript || postScript) {
      throw new Error('container workload cannot have scripts');
    }
    return;
  }
  if (!initScript && !postScript) {
    throw new Error('at least one script is required');
  }
  if (initScript && byteLength(initScript) > WORKLOAD_SCRIPT_MAX_BYTES) {
    throw new Error('initScript must be at most 16 KiB');
  }
  if (postScript && byteLength(postScript) > WORKLOAD_SCRIPT_MAX_BYTES) {
    throw new Error('postScript must be at most 16 KiB');
  }
}

/** 按类型校验默认值（裁决 6），非法抛 `paramSchema[i].defaultValue is invalid`。 */
function assertParamDefault(
  type: StoredParamType,
  options: string[],
  value: unknown,
  path: string,
): unknown {
  switch (type) {
    case 'select':
      if (typeof value !== 'string' || !options.includes(value)) {
        throw new Error(`${path}.defaultValue is invalid`);
      }
      return value;
    case 'multi_select':
      if (!Array.isArray(value) || !value.every((item) => typeof item === 'string' && options.includes(item))) {
        throw new Error(`${path}.defaultValue is invalid`);
      }
      return [...new Set(value as string[])];
    case 'text':
      if (typeof value !== 'string' || value.length > WORKLOAD_PARAM_TEXT_MAX_LENGTH) {
        throw new Error(`${path}.defaultValue is invalid`);
      }
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new Error(`${path}.defaultValue is invalid`);
      }
      return value;
  }
}

/** 校验并归一单个参数字段（裁决 6）。错误文案带字段路径。 */
function normalizeParamField(field: CloudWorkloadParamFieldInput, index: number): NormalizedParamField {
  const path = `paramSchema[${index}]`;

  const key = String(field.key ?? '');
  if (!WORKLOAD_PARAM_KEY_PATTERN.test(key)) throw new Error(`${path}.key is invalid`);

  const label = String(field.label ?? '');
  if (label.length < 1 || label.length > WORKLOAD_PARAM_LABEL_MAX_LENGTH) {
    throw new Error(`${path}.label is invalid`);
  }

  const type = String(field.type ?? '').toLowerCase() as StoredParamType;
  if (!STORED_PARAM_TYPES.includes(type)) throw new Error(`${path}.type is invalid`);

  const options: string[] = [];
  if (type === 'select' || type === 'multi_select') {
    const rawOptions = field.options ?? [];
    if (
      !Array.isArray(rawOptions) ||
      rawOptions.length < 1 ||
      rawOptions.length > WORKLOAD_PARAM_OPTIONS_MAX
    ) {
      throw new Error(`${path}.options is invalid`);
    }
    const seen = new Set<string>();
    for (const option of rawOptions) {
      if (
        typeof option !== 'string' ||
        option.length < 1 ||
        option.length > WORKLOAD_PARAM_OPTION_MAX_LENGTH ||
        seen.has(option)
      ) {
        throw new Error(`${path}.options is invalid`);
      }
      seen.add(option);
      options.push(option);
    }
  }

  if (field.defaultValue === undefined || field.defaultValue === null) {
    throw new Error(`${path}.defaultValue is invalid`);
  }
  const defaultValue = assertParamDefault(type, options, field.defaultValue, path);

  return { key, label, type, options, defaultValue };
}

/**
 * 校验并归一 `paramSchema`（裁决 6）：数量 ≤20、key 正则且唯一、label 1~64、
 * options 仅下拉类型（1~50、去重、非空、单项 ≤100，其他类型归一为 []）、defaultValue 必填且合法。
 * 缺省/空视为无配置。
 */
export function normalizeParamSchema(
  input: CloudWorkloadParamFieldInput[] | null | undefined,
): NormalizedParamField[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('paramSchema is invalid');
  if (input.length > WORKLOAD_MAX_PARAMS) throw new Error('too many parameters');

  const result: NormalizedParamField[] = [];
  const seenKeys = new Set<string>();
  input.forEach((field, index) => {
    const normalized = normalizeParamField(field, index);
    if (seenKeys.has(normalized.key)) throw new Error(`paramSchema[${index}].key is duplicated`);
    seenKeys.add(normalized.key);
    result.push(normalized);
  });
  return result;
}

/** 从已落库数据映射参数字段（更新时未提供 paramSchema 则沿用现状） */
function mapStoredParamSchema(value: unknown): NormalizedParamField[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw) => {
    const field = raw as Record<string, unknown>;
    return {
      key: String(field.key ?? ''),
      label: String(field.label ?? ''),
      type: String(field.type ?? '').toLowerCase() as StoredParamType,
      options: Array.isArray(field.options) ? (field.options as unknown[]).map(String) : [],
      defaultValue: field.defaultValue,
    };
  });
}

/** 输出映射：内部小写类型 → GraphQL 大写枚举 */
function mapParamSchemaOut(value: unknown): CloudWorkloadParamFieldDTO[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw) => {
    const field = raw as Record<string, unknown>;
    return {
      key: String(field.key ?? ''),
      label: String(field.label ?? ''),
      type: String(field.type ?? '').toUpperCase() as CloudWorkloadParamFieldDTO['type'],
      options: Array.isArray(field.options) ? (field.options as unknown[]).map(String) : [],
      defaultValue: field.defaultValue,
    };
  });
}

function normalizeParamsObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

/** 可选字符串：undefined/null/空白 → null；否则 trim 保留。 */
function optionalString(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text.length > 0 ? text : null;
}

/** 工作负载类型归一：STANDARD / HARNESS / CONTAINER（拒绝其他值）。 */
function normalizeWorkloadKind(raw: unknown): 'standard' | 'harness' | 'container' {
  if (raw === undefined || raw === null) return 'standard';
  const value = String(raw).toLowerCase();
  if (value === 'standard' || value === 'harness' || value === 'container') return value;
  throw new Error('invalid workload kind');
}

function assertContainerKey(raw: unknown): string {
  const key = optionalString(raw);
  if (!key) throw new Error('container key is required');
  if (!CONTAINER_KEY_PATTERN.test(key)) throw new Error('invalid container key');
  return key;
}

function assertContainerImage(raw: unknown): string {
  const image = optionalString(raw);
  if (!image) throw new Error('container image is required');
  if (image.length > CONTAINER_IMAGE_MAX_LENGTH || /[\s\0-\x1f]/.test(image)) {
    throw new Error('invalid container image');
  }
  return image;
}

function assertNonContainerHasNoContainerConfig(
  input: CreateCloudWorkloadInput | UpdateCloudWorkloadInput,
): void {
  if (optionalString(input.containerKey) !== null || optionalString(input.containerImage) !== null) {
    throw new Error('container config is only allowed for container workload');
  }
}

function assertContainerHasNoHarnessConfig(
  input: CreateCloudWorkloadInput | UpdateCloudWorkloadInput,
): void {
  const hasHarnessField =
    optionalString(input.harnessKey) !== null ||
    optionalString(input.acpCommand) !== null ||
    optionalString(input.probeCommand) !== null ||
    (Array.isArray(input.acpArgs) && input.acpArgs.length > 0) ||
    optionalString(input.compactCommand) !== null ||
    (input.protocolMode !== undefined && input.protocolMode !== null) ||
    (input.ptyCliCommand !== undefined && input.ptyCliCommand !== null) ||
    (input.hookEnvName !== undefined && input.hookEnvName !== null);
  if (hasHarnessField) {
    throw new Error('harness config is only allowed for harness workload');
  }
}

/** 展示名称：trim 后 1~64；空 → null。 */
function normalizeDisplayName(raw: unknown): string | null {
  const value = optionalString(raw);
  if (value === null) return null;
  if (value.length > DISPLAY_NAME_MAX_LENGTH) {
    throw new Error(`displayName must be at most ${DISPLAY_NAME_MAX_LENGTH} characters`);
  }
  return value;
}

/** ACP 参数：≤20 项、单项 trim 非空且 ≤128；非数组报错。 */
function normalizeAcpArgs(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('invalid acp args');
  if (raw.length > ACP_ARGS_MAX) throw new Error('invalid acp args');
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('invalid acp args');
    const value = item.trim();
    if (!value || value.length > ACP_ARG_MAX_LENGTH) throw new Error('invalid acp args');
    result.push(value);
  }
  return result;
}

/** ACP 启动命令：harness 必填、≤256。 */
function assertAcpCommand(raw: unknown): string {
  const value = optionalString(raw);
  if (!value) throw new Error('acp command is required');
  if (value.length > ACP_COMMAND_MAX_LENGTH) throw new Error('invalid acp command');
  return value;
}

function normalizeProtocolMode(raw: unknown, fallback: 'ACP' | 'PTY_CLI'): 'ACP' | 'PTY_CLI' {
  if (raw === undefined || raw === null) return fallback;
  const value = String(raw).toUpperCase();
  if (value === 'ACP' || value === 'PTY_CLI') return value;
  throw new Error('invalid harness protocol mode');
}

function normalizePtyCliCommand(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('invalid pty cli command');
  return raw.map((item) => String(item));
}

/** 按最终形态校验 Harness 命令/形态字段（创建与更新共用）。 */
function validateHarnessRuntimeFields(input: {
  protocolMode: 'ACP' | 'PTY_CLI';
  acpCommand: string | null;
  acpArgs: string[];
  ptyCliCommandRaw: unknown;
  ptyCliCommandProvided: boolean;
  hookEnvNameRaw: unknown;
  hookEnvNameProvided: boolean;
  currentMode?: 'ACP' | 'PTY_CLI';
}): { acpCommand: string | null; acpArgs: string[]; ptyCliCommand: string[]; hookEnvName: string | null } {
  if (input.protocolMode === 'ACP') {
    const providedPty = normalizePtyCliCommand(input.ptyCliCommandRaw);
    const providedHook = input.hookEnvNameRaw;
    if (input.ptyCliCommandProvided && providedPty.length > 0) {
      throw new Error('pty cli command is not allowed for acp mode');
    }
    if (
      input.hookEnvNameProvided &&
      providedHook !== undefined &&
      providedHook !== null &&
      String(providedHook).trim().length > 0
    ) {
      throw new Error('hook env name is only allowed for pty cli mode');
    }
    const acpCommand = optionalString(input.acpCommand);
    if (!acpCommand) throw new Error('acp command is required');
    if (acpCommand.length > ACP_COMMAND_MAX_LENGTH) throw new Error('invalid acp command');
    const acpArgs = normalizeAcpArgs(input.acpArgs);
    return { acpCommand, acpArgs, ptyCliCommand: [], hookEnvName: null };
  }

  const ptyCliRaw = normalizePtyCliCommand(input.ptyCliCommandRaw);
  if (ptyCliRaw.length === 0) throw new Error('pty cli command is required');
  const ptyCliCommand = validateCommandTemplate(ptyCliRaw, 'pty_cli');
  const hookEnvName = validateHookEnvName(input.hookEnvNameRaw ?? null);
  const acpCommand = optionalString(input.acpCommand);
  if (acpCommand && acpCommand.length > ACP_COMMAND_MAX_LENGTH) throw new Error('invalid acp command');
  const acpArgs = acpCommand ? normalizeAcpArgs(input.acpArgs) : [];
  return { acpCommand, acpArgs, ptyCliCommand, hookEnvName };
}

/** 探测命令：可空、≤512。 */
function normalizeProbeCommand(raw: unknown): string | null {
  const value = optionalString(raw);
  if (value !== null && value.length > PROBE_COMMAND_MAX_LENGTH) {
    throw new Error('invalid probe command');
  }
  return value;
}

/** 可见性归一：PUBLIC / HIDDEN → public / hidden（缺省 public）。 */
function normalizeVisibility(raw: unknown, fallback: 'public' | 'hidden'): 'public' | 'hidden' {
  if (raw === undefined || raw === null) return fallback;
  const value = String(raw).toLowerCase();
  if (value === 'public' || value === 'hidden') return value;
  throw new Error('invalid visibility');
}

/**
 * 可见租户名单校验（D11）：去重保序；上限 200；ObjectId 合法；仅校验租户存在性
 * （不校验停用状态）。`visibility=public` 时强制归一为空数组。
 */
async function normalizeVisibleTenantIds(
  raw: unknown,
  visibility: 'public' | 'hidden',
): Promise<string[]> {
  if (visibility === 'public') return [];
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('invalid tenant in visible tenants');
  const ids: string[] = [];
  for (const item of raw) {
    if (item === undefined || item === null) continue;
    const id = String(item).trim();
    if (!id) continue;
    if (!mongoose.isValidObjectId(id)) throw new Error('invalid tenant in visible tenants');
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > MAX_VISIBLE_TENANTS) throw new Error('too many visible tenants');
  if (ids.length === 0) return [];
  const found = await Tenant.find({ _id: { $in: ids } }).select('_id').lean();
  const foundIds = new Set((found as Array<{ _id: unknown }>).map((row) => String(row._id)));
  if (ids.some((id) => !foundIds.has(id))) {
    throw new Error('invalid tenant in visible tenants');
  }
  return ids;
}

/** Harness key 校验：保留字（大小写不敏感）优先 → 格式；返回 key。 */
function assertHarnessKey(raw: unknown): string {
  const key = optionalString(raw);
  if (!key) throw new Error('invalid harness key');
  if (RESERVED_HARNESS_KEYS.includes(key.toLowerCase())) {
    throw new Error('harness key is reserved');
  }
  if (!HARNESS_KEY_PATTERN.test(key)) throw new Error('invalid harness key');
  return key;
}

/**
 * 内置 Harness 保护（D17）：允许改 `name/displayName/脚本/参数/依赖/可见性/压缩指令`；
 * 禁止修改 `workloadKind/harnessKey/acpCommand/acpArgs/probeCommand`，禁止删除。
 */
function assertPresetHarnessCommandImmutable(
  isPreset: boolean,
  current: Record<string, unknown>,
  next: { acpCommand?: string | null; acpArgs?: string[] | null; probeCommand?: string | null },
): void {
  if (!isPreset) return;
  const currentArgs = Array.isArray(current.acpArgs) ? (current.acpArgs as unknown[]).map(String) : [];
  if (next.acpCommand !== undefined && next.acpCommand !== null) {
    const currentCommand = optionalString(current.acpCommand) ?? '';
    if (next.acpCommand !== currentCommand) throw new Error('preset harness command is immutable');
  }
  if (next.acpArgs !== undefined && next.acpArgs !== null) {
    if (JSON.stringify(next.acpArgs) !== JSON.stringify(currentArgs)) {
      throw new Error('preset harness command is immutable');
    }
  }
  if (next.probeCommand !== undefined) {
    const currentProbe = optionalString(current.probeCommand);
    if ((next.probeCommand ?? null) !== currentProbe) {
      throw new Error('preset harness command is immutable');
    }
  }
}

/** 标准负载不得携带 Harness 专属配置。 */
function assertStandardHasNoHarnessConfig(input: CreateCloudWorkloadInput | UpdateCloudWorkloadInput): void {
  const hasHarnessField =
    optionalString(input.harnessKey) !== null ||
    optionalString(input.displayName) !== null ||
    optionalString(input.acpCommand) !== null ||
    optionalString(input.probeCommand) !== null ||
    (Array.isArray(input.acpArgs) && input.acpArgs.length > 0) ||
    optionalString(input.compactCommand) !== null ||
    (input.protocolMode !== undefined && input.protocolMode !== null) ||
    (input.ptyCliCommand !== undefined && input.ptyCliCommand !== null) ||
    (input.hookEnvName !== undefined && input.hookEnvName !== null);
  if (hasHarnessField) {
    throw new Error('harness config is only allowed for harness workload');
  }
}

/** 读取已落库可见租户名单（不做存在性校验，保留历史名单）。 */
function normalizeVisibilityListFromDoc(raw: unknown): string[] {
  return Array.isArray(raw) ? (raw as unknown[]).map(String).filter(Boolean) : [];
}


/**
 * 校验依赖（裁决 6）：≤5、存在、非自身、数组内去重；更新时 DFS 检测依赖环并返回环路径。
 * 返回去重后的依赖 ID 列表（保持首次出现顺序）。
 */
async function validateDependencies(
  rawIds: string[],
  selfId: string | null,
  kind: 'standard' | 'harness' | 'container' = 'standard',
): Promise<string[]> {
  const ids = [...new Set(rawIds.map((id) => String(id)))];
  if (kind === 'container') {
    if (ids.length > 0) throw new Error('container workload cannot have dependencies');
    return [];
  }
  if (ids.length > WORKLOAD_MAX_DEPENDENCIES) throw new Error('too many dependencies');
  if (selfId && ids.includes(selfId)) throw new Error('workload cannot depend on itself');
  if (ids.length === 0) {
    // 显式跳过空 $in 存在性查询；更新清空依赖时仍需按受影响集合校验反向上游。
    // 取舍：清空依赖不会新增容器冲突；仅当历史脏上游自身另挂两个容器时才会被保守拒绝。
    if (selfId !== null) {
      await assertDependencyGraphValid(selfId, []);
    }
    return [];
  }

  const found = await CloudWorkload.find({ _id: { $in: ids } }).lean();
  const foundIds = new Set((found as Array<Record<string, unknown>>).map((doc) => String(doc._id)));
  for (const id of ids) {
    if (!foundIds.has(id)) throw new Error('dependency workload not found');
  }

  await assertDependencyGraphValid(selfId, ids);
  return ids;
}

/**
 * 依赖图双检（受影响集合）：
 * 1) 候选图（全量现有图 + 当前节点/临时根覆盖依赖）从根 DFS 检测依赖环；
 * 2) 对创建的新节点，或更新的编辑节点自身及其在现有图中全部反向可达上游节点，
 *    在候选图上计算可达 `container` 节点集合，每个集合最多 1 个。
 * 每个受影响节点与反向遍历均使用独立 visited，历史分支中的环不会导致死循环；
 * 无关历史脏节点不会阻塞其他工作负载编辑。
 */
async function assertDependencyGraphValid(selfId: string | null, depIds: string[]): Promise<void> {
  const all = await CloudWorkload.find({}, { dependsOnWorkloadIds: 1, workloadKind: 1 }).lean();
  const graph = new Map<string, string[]>();
  const kindById = new Map<string, string>();
  for (const doc of all as Array<Record<string, unknown>>) {
    const id = String(doc._id);
    const deps = Array.isArray(doc.dependsOnWorkloadIds)
      ? (doc.dependsOnWorkloadIds as unknown[]).map(String)
      : [];
    graph.set(id, deps);
    kindById.set(id, String(doc.workloadKind ?? 'standard').toLowerCase());
  }
  const rootId = selfId ?? '__new__';
  const candidateGraph = new Map(graph);
  candidateGraph.set(rootId, depIds);

  const stack: string[] = [];
  const visited = new Set<string>();
  const detectCycle = (id: string): void => {
    if (visited.has(id)) return;
    const cycleStart = stack.indexOf(id);
    if (cycleStart !== -1) {
      throw new Error(`dependency cycle detected: ${[...stack.slice(cycleStart), id].join(' -> ')}`);
    }
    stack.push(id);
    for (const dep of candidateGraph.get(id) ?? []) detectCycle(dep);
    stack.pop();
    visited.add(id);
  };
  detectCycle(rootId);

  let affectedIds: string[];
  if (selfId === null) {
    affectedIds = [rootId];
  } else {
    const reverse = new Map<string, string[]>();
    for (const [nodeId, deps] of graph) {
      for (const depId of deps) {
        const dependants = reverse.get(depId) ?? [];
        dependants.push(nodeId);
        reverse.set(depId, dependants);
      }
    }
    const affected = new Set<string>([selfId]);
    const queue: string[] = [selfId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const upstream of reverse.get(current) ?? []) {
        if (affected.has(upstream)) continue;
        affected.add(upstream);
        queue.push(upstream);
      }
    }
    affectedIds = [...affected];
  }

  for (const affectedId of affectedIds) {
    const reachableContainers = new Set<string>();
    const nodeVisited = new Set<string>();
    const collect = (id: string): void => {
      if (nodeVisited.has(id)) return;
      nodeVisited.add(id);
      if (kindById.get(id) === 'container') {
        reachableContainers.add(id);
        return;
      }
      for (const dep of candidateGraph.get(id) ?? []) collect(dep);
    };
    collect(affectedId);
    if (reachableContainers.size > 1) {
      throw new Error('workload cannot depend on multiple containers');
    }
  }
}

/**
 * 将内部 API 响应（A.6 JSON）或降级读取的 Mongo 文档（Date + `_id`）归一为
 * 契约 `CloudWorkloadLog` 形态（枚举大写、时间 ISO 字符串、可空字段归一、params 归一）。
 * 未知枚举回落安全值（沿用容器映射的防御口径），避免非法枚举打挂整条查询。
 */
export function mapWorkloadLog(raw: Record<string, unknown>): CloudWorkloadLogDTO {
  const rawId = raw.id ?? (raw._id as { toString(): string } | undefined);
  return {
    id: rawId === undefined || rawId === null ? '' : String(rawId),
    containerId:
      raw.containerId === undefined || raw.containerId === null ? '' : String(raw.containerId),
    workloadId:
      raw.workloadId === undefined || raw.workloadId === null ? '' : String(raw.workloadId),
    workloadName: (raw.workloadName as string | undefined) ?? '',
    phase: raw.phase ? (PHASE_TO_GQL[raw.phase as string] ?? 'INIT') : 'INIT',
    status: raw.status ? (LOG_STATUS_TO_GQL[raw.status as string] ?? 'FAILED') : 'FAILED',
    script: (raw.script as string | undefined) ?? '',
    params: normalizeParamsObject(raw.params),
    required: raw.required === true,
    trigger: raw.trigger === 'runtime' ? 'RUNTIME' : 'START',
    source:
      raw.source === 'user'
        ? 'USER'
        : raw.source === 'mcp'
          ? 'MCP'
          : raw.source === 'system'
            ? 'SYSTEM'
            : 'ADMIN',
    exitCode: typeof raw.exitCode === 'number' ? raw.exitCode : null,
    log: (raw.log as string | undefined) ?? '',
    startedAt: toIso(raw.startedAt),
    finishedAt: toIso(raw.finishedAt),
  };
}

export class CloudWorkloadService {
  /** 全部工作负载（按创建时间倒序，最新在前） */
  async list(): Promise<CloudWorkloadDTO[]> {
    const docs = await CloudWorkload.find().sort({ createdAt: -1 }).lean();
    return docs.map((doc) => this.mapWorkload(doc as unknown as Record<string, unknown>));
  }

  async get(id: string): Promise<CloudWorkloadDTO | null> {
    const doc = await CloudWorkload.findById(id).lean();
    if (!doc) return null;
    return this.mapWorkload(doc as unknown as Record<string, unknown>);
  }

  /** 批量查询：按入参顺序返回，已删除（不存在）的省略（裁决 13，供 `CloudContainer.workloads`） */
  async getByIds(ids: string[]): Promise<CloudWorkloadDTO[]> {
    if (ids.length === 0) return [];
    const docs = await CloudWorkload.find({ _id: { $in: ids } }).lean();
    const byId = new Map(
      docs.map((doc) => [
        String((doc as { _id: { toString(): string } })._id),
        this.mapWorkload(doc as unknown as Record<string, unknown>),
      ]),
    );
    return ids
      .map((id) => byId.get(id))
      .filter((workload): workload is CloudWorkloadDTO => workload !== undefined);
  }

  async create(input: CreateCloudWorkloadInput): Promise<CloudWorkloadDTO> {
    const kind = normalizeWorkloadKind(input.workloadKind);
    const name = (input.name ?? '').trim();
    assertName(name);
    const initScript = normalizeScript(input.initScript);
    const postScript = normalizeScript(input.postScript);
    assertScripts(initScript, postScript, kind);

    const paramSchema = normalizeParamSchema(input.paramSchema);
    const dependsOnWorkloadIds = await validateDependencies(
      (input.dependsOnWorkloadIds ?? []).map(String),
      null,
      kind,
    );

    let harnessKey: string | null = null;
    let containerKey: string | null = null;
    let containerImage: string | null = null;
    let displayName: string | null = null;
    let acpCommand: string | null = null;
    let acpArgs: string[] = [];
    let protocolMode: 'ACP' | 'PTY_CLI' = 'ACP';
    let ptyCliCommand: string[] = [];
    let hookEnvName: string | null = null;
    let probeCommand: string | null = null;
    let compactCommand: string | null = null;

    if (kind === 'standard') {
      assertStandardHasNoHarnessConfig(input);
      assertNonContainerHasNoContainerConfig(input);
    } else if (kind === 'container') {
      assertContainerHasNoHarnessConfig(input);
      containerKey = assertContainerKey(input.containerKey);
      const conflict = await CloudWorkload.findOne({ containerKey }).select('_id').lean();
      if (conflict) throw new Error('container key already exists');
      containerImage = assertContainerImage(input.containerImage);
      displayName = normalizeDisplayName(input.displayName);
    } else {
      assertNonContainerHasNoContainerConfig(input);
      harnessKey = assertHarnessKey(input.harnessKey);
      const conflict = await CloudWorkload.findOne({ harnessKey }).select('_id').lean();
      if (conflict) throw new Error('harness key already exists');
      displayName = normalizeDisplayName(input.displayName);
      protocolMode = normalizeProtocolMode(input.protocolMode, 'ACP');
      const validated = validateHarnessRuntimeFields({
        protocolMode,
        acpCommand: input.acpCommand ?? null,
        acpArgs: input.acpArgs ?? [],
        ptyCliCommandRaw: input.ptyCliCommand,
        ptyCliCommandProvided: input.ptyCliCommand !== undefined,
        hookEnvNameRaw: input.hookEnvName,
        hookEnvNameProvided: input.hookEnvName !== undefined,
      });
      acpCommand = validated.acpCommand;
      acpArgs = validated.acpArgs;
      ptyCliCommand = validated.ptyCliCommand;
      hookEnvName = validated.hookEnvName;
      probeCommand = normalizeProbeCommand(input.probeCommand);
      compactCommand =
        input.compactCommand === undefined || input.compactCommand === null
          ? null
          : validateCompactCommand(input.compactCommand);
    }

    const visibility = normalizeVisibility(input.visibility, 'public');
    const visibleTenantIds = await normalizeVisibleTenantIds(input.visibleTenantIds, visibility);

    // 重名由 E11000 唯一索引错误抛出，resolver 统一映射
    const doc = await CloudWorkload.create({
      name,
      initScript,
      postScript,
      paramSchema,
      dependsOnWorkloadIds,
      workloadKind: kind,
      harnessType: kind === 'harness' && isBuiltinHarnessKey(harnessKey ?? '') ? harnessKey : null,
      harnessKey,
      containerKey,
      containerImage,
      displayName,
      acpCommand,
      acpArgs,
      ...(kind === 'harness' ? { protocolMode, ptyCliCommand, hookEnvName } : {}),
      probeCommand,
      visibility,
      visibleTenantIds,
    });

    if (compactCommand) {
      // 新建时可选种子压缩指令；失败不翻转创建（读取侧回退 /compact）
      await harnessConfigService
        .upsertConfig(harnessKey as string, compactCommand)
        .catch((err) => {
          logger.warn(
            { event: 'seed-compact-command-failed', harnessKey, err },
            'seed harness compact command failed',
          );
        });
    }
    return this.mapWorkload(doc.toObject() as unknown as Record<string, unknown>);
  }

  async update(id: string, input: UpdateCloudWorkloadInput): Promise<CloudWorkloadDTO | null> {
    // 合并式校验：需按「更新后的最终状态」判定脚本至少其一非空，故先读现状
    const existing = await CloudWorkload.findById(id).lean();
    if (!existing) return null;
    const current = existing as unknown as Record<string, unknown>;

    const rawCurrentKind = String(current.workloadKind ?? 'standard').toLowerCase();
    const currentKind: 'standard' | 'harness' | 'container' =
      rawCurrentKind === 'harness'
        ? 'harness'
        : rawCurrentKind === 'container'
          ? 'container'
          : 'standard';
    const currentKey = optionalString(current.harnessKey);
    const currentContainerKey = optionalString(current.containerKey);
    if (
      input.workloadKind !== undefined &&
      input.workloadKind !== null &&
      normalizeWorkloadKind(input.workloadKind) !== currentKind
    ) {
      throw new Error('workload kind is immutable');
    }
    if (
      input.harnessKey !== undefined &&
      input.harnessKey !== null &&
      optionalString(input.harnessKey) !== currentKey
    ) {
      throw new Error('harness key is immutable');
    }
    if (
      input.containerKey !== undefined &&
      input.containerKey !== null &&
      optionalString(input.containerKey) !== currentContainerKey
    ) {
      throw new Error('container key is immutable');
    }

    if (currentKind === 'standard') {
      assertStandardHasNoHarnessConfig(input);
      assertNonContainerHasNoContainerConfig(input);
    } else if (currentKind === 'container') {
      assertContainerHasNoHarnessConfig(input);
    } else {
      assertNonContainerHasNoContainerConfig(input);
      assertPresetHarnessCommandImmutable(Boolean(current.isPreset), current, input);
      if (
        current.isPreset === true &&
        input.protocolMode !== undefined &&
        input.protocolMode !== null &&
        normalizeProtocolMode(input.protocolMode, 'ACP') !== 'ACP'
      ) {
        throw new Error('preset harness protocol mode is immutable');
      }
    }

    const compactCommand =
      input.compactCommand === undefined || input.compactCommand === null
        ? null
        : validateCompactCommand(input.compactCommand);

    const name = input.name === undefined ? (current.name as string) : (input.name ?? '').trim();
    assertName(name);
    const initScript =
      input.initScript === undefined
        ? ((current.initScript as string | null | undefined) ?? null)
        : normalizeScript(input.initScript);
    const postScript =
      input.postScript === undefined
        ? ((current.postScript as string | null | undefined) ?? null)
        : normalizeScript(input.postScript);
    assertScripts(initScript, postScript, currentKind);

    const paramSchema =
      input.paramSchema === undefined
        ? mapStoredParamSchema(current.paramSchema)
        : normalizeParamSchema(input.paramSchema);
    const dependsOnWorkloadIds =
      input.dependsOnWorkloadIds === undefined
        ? (Array.isArray(current.dependsOnWorkloadIds)
            ? (current.dependsOnWorkloadIds as unknown[]).map(String)
            : [])
        : await validateDependencies((input.dependsOnWorkloadIds ?? []).map(String), id, currentKind);

    const containerImage =
      currentKind === 'container'
        ? input.containerImage === undefined
          ? assertContainerImage(current.containerImage)
          : assertContainerImage(input.containerImage)
        : null;

    const displayName =
      input.displayName === undefined
        ? optionalString(current.displayName)
        : normalizeDisplayName(input.displayName);
    const currentProtocolMode: 'ACP' | 'PTY_CLI' =
      currentKind === 'harness' && current.isPreset !== true && current.protocolMode === 'PTY_CLI'
        ? 'PTY_CLI'
        : 'ACP';
    const protocolMode =
      currentKind === 'harness'
        ? normalizeProtocolMode(input.protocolMode, currentProtocolMode)
        : 'ACP';
    let acpCommand: string | null =
      currentKind === 'harness'
        ? input.acpCommand === undefined
          ? optionalString(current.acpCommand)
          : optionalString(input.acpCommand)
        : null;
    let acpArgs: string[] =
      currentKind === 'harness'
        ? input.acpArgs === undefined
          ? (Array.isArray(current.acpArgs) ? (current.acpArgs as unknown[]).map(String) : [])
          : input.acpArgs ?? []
        : [];
    let ptyCliCommand: string[] = [];
    let hookEnvName: string | null = null;
    if (currentKind === 'harness') {
      const validated = validateHarnessRuntimeFields({
        protocolMode,
        acpCommand,
        acpArgs,
        ptyCliCommandRaw:
          input.ptyCliCommand === undefined
            ? (protocolMode === 'ACP' ? [] : (current.ptyCliCommand ?? []))
            : input.ptyCliCommand,
        ptyCliCommandProvided: input.ptyCliCommand !== undefined,
        hookEnvNameRaw:
          input.hookEnvName === undefined
            ? (protocolMode === 'ACP' ? null : (current.hookEnvName ?? null))
            : input.hookEnvName,
        hookEnvNameProvided: input.hookEnvName !== undefined,
        currentMode: currentProtocolMode,
      });
      acpCommand = validated.acpCommand;
      acpArgs = validated.acpArgs;
      ptyCliCommand = validated.ptyCliCommand;
      hookEnvName = validated.hookEnvName;
      if (protocolMode === 'PTY_CLI' && currentKey) {
        const tuiAttach = await harnessConfigService.getTuiAttachCommand(currentKey);
        if (tuiAttach.length > 0) {
          throw new Error('tui attach command is not allowed for pty cli mode');
        }
      }
    }
    const probeCommand =
      currentKind === 'harness'
        ? input.probeCommand === undefined
          ? optionalString(current.probeCommand)
          : normalizeProbeCommand(input.probeCommand)
        : null;

    const currentVisibility = normalizeVisibility(current.visibility, 'public');
    const visibility = normalizeVisibility(input.visibility, currentVisibility);
    const visibleTenantIds =
      input.visibleTenantIds === undefined && visibility === currentVisibility
        ? normalizeVisibilityListFromDoc(current.visibleTenantIds)
        : await normalizeVisibleTenantIds(input.visibleTenantIds, visibility);

    // 先写压缩指令（harnessconfigs 单一职责），失败即返回且不产生工作负载字段的半更新。
    let previousCompact: string | null = null;
    if (compactCommand) {
      if (!currentKey) throw new Error('invalid harness key');
      previousCompact = await harnessConfigService.getCompactCommand(currentKey);
      await harnessConfigService.upsertConfig(currentKey, compactCommand);
    }

    let doc: Record<string, unknown> | null;
    try {
      doc = (await CloudWorkload.findByIdAndUpdate(
        id,
        {
          name,
          initScript,
          postScript,
          paramSchema,
          dependsOnWorkloadIds,
          containerImage,
          displayName,
          acpCommand,
          acpArgs,
          ...(currentKind === 'harness' ? { protocolMode, ptyCliCommand, hookEnvName } : {}),
          probeCommand,
          visibility,
          visibleTenantIds,
        },
        { returnDocument: 'after', lean: true },
      )) as Record<string, unknown> | null;
    } catch (err) {
      // 反向补偿：工作负载更新失败时恢复原压缩指令，避免半更新。
      if (compactCommand && currentKey) {
        await (previousCompact === null
          ? harnessConfigService.deleteConfig(currentKey)
          : harnessConfigService.upsertConfig(currentKey, previousCompact)
        ).catch((restoreErr) => {
          logger.warn(
            { event: 'restore-compact-command-failed', harnessKey: currentKey, err: restoreErr },
            'restore compact command after workload update failure failed',
          );
        });
      }
      throw err;
    }
    if (!doc) return null;
    return this.mapWorkload(doc as unknown as Record<string, unknown>);
  }

  async delete(id: string): Promise<boolean> {
    const existing = (await CloudWorkload.findById(id).lean()) as
      | Record<string, unknown>
      | null;
    if (!existing) return false;
    if (existing.isPreset === true) throw new Error('preset workload cannot be deleted');
    const harnessKey = optionalString(existing.harnessKey);
    if (harnessKey) {
      // D20：先删配置行（幂等）再删工作负载，避免配置悬挂
      await harnessConfigService.deleteConfig(harnessKey).catch((err) => {
        logger.warn(
          { event: 'delete-harness-config-failed', harnessKey, err },
          'delete harness config failed',
        );
      });
    }
    const result = await CloudWorkload.deleteOne({ _id: id });
    return result.deletedCount > 0;
  }

  /** 按 containerKey 查找容器基础镜像工作负载。 */
  async findContainerByKey(containerKey: string): Promise<CloudWorkloadDTO | null> {
    const doc = await CloudWorkload.findOne({ workloadKind: 'container', containerKey }).lean();
    return doc ? this.mapWorkload(doc as unknown as Record<string, unknown>) : null;
  }

  /** 按 harnessKey 查找 Harness 工作负载（供刷新与配置服务使用）。 */
  async findHarnessByKey(harnessKey: string): Promise<CloudWorkloadDTO | null> {
    const doc = await CloudWorkload.findOne({ harnessKey }).lean();
    return doc ? this.mapWorkload(doc as unknown as Record<string, unknown>) : null;
  }

  /** 当前全部 Harness key（去重保序）。 */
  async listHarnessKeys(): Promise<string[]> {
    const docs = await CloudWorkload.find({
      workloadKind: 'harness',
      harnessKey: { $type: 'string' },
    })
      .select('harnessKey')
      .lean();
    return (docs as Array<{ harnessKey?: string | null }>)
      .map((doc) => doc.harnessKey ?? '')
      .filter(Boolean);
  }

  /** 降级直读 Mongo（控制面不可达时）：返回契约形态的执行记录 */
  async listByContainerLogs(containerId: string): Promise<CloudWorkloadLogDTO[]> {
    const docs = await findStoredWorkloadLogs(containerId);
    return docs.map((doc) => mapWorkloadLog(doc));
  }

  private mapWorkload(doc: Record<string, unknown>): CloudWorkloadDTO {
    return {
      id: (doc._id as { toString(): string }).toString(),
      name: doc.name as string,
      initScript: (doc.initScript as string | null | undefined) ?? null,
      postScript: (doc.postScript as string | null | undefined) ?? null,
      paramSchema: mapParamSchemaOut(doc.paramSchema),
      dependsOnWorkloadIds: Array.isArray(doc.dependsOnWorkloadIds)
        ? (doc.dependsOnWorkloadIds as unknown[]).map(String)
        : [],
      isPreset: Boolean(doc.isPreset),
      workloadKind:
        doc.workloadKind === 'harness'
          ? 'HARNESS'
          : doc.workloadKind === 'container'
            ? 'CONTAINER'
            : 'STANDARD',
      harnessType:
        typeof doc.harnessType === 'string' && doc.harnessType.trim().length > 0
          ? doc.harnessType
          : null,
      harnessKey:
        typeof doc.harnessKey === 'string' && doc.harnessKey.trim().length > 0
          ? doc.harnessKey
          : null,
      containerKey:
        typeof doc.containerKey === 'string' && doc.containerKey.trim().length > 0
          ? doc.containerKey
          : null,
      containerImage:
        typeof doc.containerImage === 'string' && doc.containerImage.trim().length > 0
          ? doc.containerImage
          : null,
      displayName:
        typeof doc.displayName === 'string' && doc.displayName.trim().length > 0
          ? doc.displayName
          : (doc.name as string),
      acpCommand:
        typeof doc.acpCommand === 'string' && doc.acpCommand.trim().length > 0
          ? doc.acpCommand
          : null,
      acpArgs: Array.isArray(doc.acpArgs)
        ? (doc.acpArgs as unknown[]).map(String).filter(Boolean)
        : [],
      protocolMode: doc.workloadKind === 'harness' && doc.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP',
      ptyCliCommand:
        doc.workloadKind === 'harness' && doc.protocolMode === 'PTY_CLI' && Array.isArray(doc.ptyCliCommand)
          ? (doc.ptyCliCommand as unknown[]).map(String)
          : [],
      hookEnvName:
        doc.workloadKind === 'harness' &&
        doc.protocolMode === 'PTY_CLI' &&
        typeof doc.hookEnvName === 'string' &&
        doc.hookEnvName.trim().length > 0
          ? doc.hookEnvName
          : null,
      probeCommand:
        typeof doc.probeCommand === 'string' && doc.probeCommand.trim().length > 0
          ? doc.probeCommand
          : null,
      visibility: doc.visibility === 'hidden' ? 'HIDDEN' : 'PUBLIC',
      visibleTenantIds: Array.isArray(doc.visibleTenantIds)
        ? (doc.visibleTenantIds as unknown[]).map(String).filter(Boolean)
        : [],
      createdAt: (doc.createdAt as Date).toISOString(),
      updatedAt: (doc.updatedAt as Date).toISOString(),
    };
  }
}

export const cloudWorkloadService = new CloudWorkloadService();
