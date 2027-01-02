// 工作负载 Harness 字段与可见性的纯函数（无 React 依赖，便于单测与复用）。
//
// 说明：以下均为**前端预校验**，admin-api 是唯一事实源；正则、保留字、上限与
// `contracts/admin-cloud-workload.graphql` 同源，错误文案用于表单就地提示。

import type {
  CloudWorkloadData,
  CloudWorkloadInputData,
  CloudWorkloadKind,
  CloudWorkloadParamFieldInputData,
  CloudWorkloadVisibility,
  HarnessProtocolModeValue,
} from '@/graphql/types';
import {
  normalizeArgv,
  validateCompactCommand,
  validateHookEnvName,
  validatePtyCliCommand,
} from '@/lib/harness-config';
import { MAX_VISIBLE_TENANTS } from '@/lib/tenant-whitelist';

/** Harness 标识：小写字母开头，仅含小写字母/数字/下划线/连字符，长度 1~32。 */
export const HARNESS_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

/**
 * 保留 Harness 标识（大小写不敏感）：内置 3 项 + ACP 检测器已占用类型。
 * 与 admin-api `RESERVED_HARNESS_KEYS` 同源。
 */
export const RESERVED_HARNESS_KEYS = [
  'opencode',
  'kimi_code',
  'deepseek_harness',
  'github_copilot',
  'claude_code',
  'gemini_cli',
  'codex',
  'mimo_code',
] as const;

export const HARNESS_KEY_MAX_LENGTH = 32;
export const DISPLAY_NAME_MAX_LENGTH = 64;
export const ACP_COMMAND_MAX_LENGTH = 256;
export const ACP_ARGS_MAX = 20;
export const ACP_ARG_MAX_LENGTH = 128;
export const PROBE_COMMAND_MAX_LENGTH = 512;

export type HarnessFieldErrorKey =
  | 'harnessKey'
  | 'displayName'
  | 'protocolMode'
  | 'acpCommand'
  | 'acpArgs'
  | 'ptyCliCommand'
  | 'hookEnvName'
  | 'probeCommand'
  | 'compactCommand'
  | 'visibleTenants';

export type HarnessFieldErrors = Partial<Record<HarnessFieldErrorKey, string>>;

/** 是否为内置/检测器占用的保留标识（大小写不敏感）。 */
export function isReservedHarnessKey(raw: string): boolean {
  return (RESERVED_HARNESS_KEYS as readonly string[]).includes(raw.trim().toLowerCase());
}

/**
 * 校验 Harness 标识；返回中文提示，合法返回 null。
 * 保留字优先于格式（与 admin-api `assertHarnessKey` 顺序一致）。
 */
export function validateHarnessKey(raw: string): string | null {
  const key = raw.trim();
  if (!key) return 'Harness 标识必填';
  if (isReservedHarnessKey(key)) return '该标识为内置或保留标识，不可使用';
  if (!HARNESS_KEY_PATTERN.test(key)) {
    return 'Harness 标识需以小写字母开头，仅含小写字母/数字/下划线/连字符，长度 1~32';
  }
  return null;
}

/** ACP 参数编辑文本 → 字符串数组（每行一项，trim 后忽略空行）。 */
export function splitAcpArgs(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 字符串数组 → 编辑文本（每行一项）。 */
export function joinAcpArgs(args: string[] | null | undefined): string {
  return (args ?? []).join('\n');
}

/** 校验 ACP 参数：≤20 项、单项 ≤128 字符。 */
export function validateAcpArgs(args: string[]): string | null {
  if (args.length > ACP_ARGS_MAX) return `ACP 参数最多 ${ACP_ARGS_MAX} 项`;
  if (args.some((arg) => arg.length > ACP_ARG_MAX_LENGTH)) {
    return `单个 ACP 参数最多 ${ACP_ARG_MAX_LENGTH} 个字符`;
  }
  return null;
}

/** 校验可见租户名单：PUBLIC 不限制（保存时由服务端清空）；HIDDEN 上限 200。 */
export function validateVisibleTenants(
  visibility: CloudWorkloadVisibility,
  ids: string[],
): string | null {
  if (visibility === 'PUBLIC') return null;
  if (ids.length > MAX_VISIBLE_TENANTS) return `可见租户最多 ${MAX_VISIBLE_TENANTS} 个`;
  return null;
}

export interface HarnessFormValues {
  workloadKind: CloudWorkloadKind;
  harnessKey: string;
  containerKey: string;
  containerImage: string;
  displayName: string;
  protocolMode: HarnessProtocolModeValue;
  acpCommand: string;
  acpArgsText: string;
  /** 终端 CLI 启动命令 argv（ArgvListEditor 行值，不自动 trim） */
  ptyCliCommand: string[];
  /** Hook 环境变量名覆盖（空字符串 = null） */
  hookEnvName: string;
  probeCommand: string;
  compactCommand: string;
  visibility: CloudWorkloadVisibility;
  visibleTenantIds: string[];
}

export interface WorkloadBaseFormValues {
  name: string;
  initScript: string;
  postScript: string;
  paramSchema: CloudWorkloadParamFieldInputData[];
  dependsOnWorkloadIds: string[];
}

export interface ToWorkloadInputOptions {
  mode: 'create' | 'update';
  /** 内置 Harness（isPreset）命令字段只读，更新时不提交命令字段 */
  isPreset?: boolean;
}

export interface HarnessFieldValidationOptions {
  /** 编辑时 harnessKey 只读且更新不提交，跳过 key 格式/保留字校验 */
  mode?: 'create' | 'update';
  /** 内置 Harness（isPreset）命令字段只读，不参与前端阻断 */
  isPreset?: boolean;
}

/**
 * 校验 Harness 字段组；返回按字段定位的错误（空对象表示通过）。
 * 新建时校验 key；编辑时 key 只读，不再参与校验（内置 key 本身即保留字）。
 */
export function validateHarnessFields(
  values: HarnessFormValues,
  options: HarnessFieldValidationOptions = {},
): HarnessFieldErrors {
  const errors: HarnessFieldErrors = {};

  if ((options.mode ?? 'create') === 'create') {
    const keyError = validateHarnessKey(values.harnessKey);
    if (keyError) errors.harnessKey = keyError;
  }

  const displayName = values.displayName.trim();
  if (displayName.length > DISPLAY_NAME_MAX_LENGTH) {
    errors.displayName = `显示名称最多 ${DISPLAY_NAME_MAX_LENGTH} 个字符`;
  }

  const protocolMode: HarnessProtocolModeValue =
    values.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP';
  if (options.isPreset && protocolMode !== 'ACP') {
    errors.protocolMode = '内置 Harness 的运行形态固定为结构化会话（ACP），不可修改';
  }

  if (!options.isPreset) {
    const command = values.acpCommand.trim();
    if (protocolMode === 'ACP') {
      if (!command) {
        errors.acpCommand = 'ACP 启动命令必填';
      } else if (command.length > ACP_COMMAND_MAX_LENGTH) {
        errors.acpCommand = `ACP 启动命令最多 ${ACP_COMMAND_MAX_LENGTH} 个字符`;
      }
      if (values.ptyCliCommand.length > 0) {
        errors.ptyCliCommand = '结构化会话（ACP）形态不允许配置终端 CLI 启动命令';
      }
      if (values.hookEnvName.trim().length > 0) {
        errors.hookEnvName = '仅终端 CLI（PTY_CLI）形态允许配置 Hook 环境变量名';
      }
      const argsError = validateAcpArgs(splitAcpArgs(values.acpArgsText));
      if (argsError) errors.acpArgs = argsError;
      const probe = values.probeCommand.trim();
      if (probe.length > PROBE_COMMAND_MAX_LENGTH) {
        errors.probeCommand = `探测命令最多 ${PROBE_COMMAND_MAX_LENGTH} 个字符`;
      }
    } else {
      if (command.length > ACP_COMMAND_MAX_LENGTH) {
        errors.acpCommand = `ACP 启动命令最多 ${ACP_COMMAND_MAX_LENGTH} 个字符`;
      }
      const ptyCliError = validatePtyCliCommand(values.ptyCliCommand);
      if (ptyCliError) errors.ptyCliCommand = ptyCliError;
      const hookError = validateHookEnvName(values.hookEnvName);
      if (hookError) errors.hookEnvName = hookError;
    }
  }

  const compact = values.compactCommand.trim();
  if (compact && !validateCompactCommand(compact)) {
    errors.compactCommand = '压缩指令需以 / 开头且长度 1~64';
  }

  const tenantError = validateVisibleTenants(values.visibility, values.visibleTenantIds);
  if (tenantError) errors.visibleTenants = tenantError;

  return errors;
}

/** 可见租户去重保序。 */
function normalizeTenantIds(ids: string[]): string[] {
  const result: string[] = [];
  for (const id of ids) {
    const value = id.trim();
    if (value && !result.includes(value)) result.push(value);
  }
  return result;
}

/**
 * 将表单值转换为契约入参（Create/Update 共用；更新不提交不可变字段）。
 *
 * - `visibility=PUBLIC` 时强制提交空名单（服务端同样归一）；
 * - 标准工作负载不提交任何 Harness 字段；
 * - 更新内置 Harness 时不提交只读的 ACP 命令/参数/探测命令；
 * - 压缩指令留空时不提交（新建走服务端默认 `/compact`，编辑表示不修改）。
 */
export function toWorkloadInput(
  base: WorkloadBaseFormValues,
  harness: HarnessFormValues,
  options: ToWorkloadInputOptions,
): CloudWorkloadInputData {
  const isHarness = harness.workloadKind === 'HARNESS';
  const isContainer = harness.workloadKind === 'CONTAINER';
  const visibility = harness.visibility;
  // 容器镜像工作负载不允许配置脚本（空白视为空），提交一律归 null
  const input: CloudWorkloadInputData = {
    name: base.name.trim(),
    initScript: !isContainer && base.initScript.trim() ? base.initScript : null,
    postScript: !isContainer && base.postScript.trim() ? base.postScript : null,
    paramSchema: isContainer ? [] : base.paramSchema,
    dependsOnWorkloadIds: isContainer ? [] : base.dependsOnWorkloadIds,
    visibility,
    visibleTenantIds:
      visibility === 'PUBLIC' ? [] : normalizeTenantIds(harness.visibleTenantIds),
  };

  if (options.mode === 'create') {
    input.workloadKind = harness.workloadKind;
  }

  if (isContainer) {
    if (options.mode === 'create') {
      input.containerKey = harness.containerKey.trim();
    }
    input.containerImage = harness.containerImage.trim();
    const displayName = harness.displayName.trim();
    input.displayName = displayName.length > 0 ? displayName : null;
    return input;
  }

  if (!isHarness) return input;

  if (options.mode === 'create') {
    input.harnessKey = harness.harnessKey.trim();
  }

  const displayName = harness.displayName.trim();
  input.displayName = displayName.length > 0 ? displayName : null;

  const commandsReadonly = options.mode === 'update' && options.isPreset === true;
  if (!commandsReadonly) {
    const protocolMode: HarnessProtocolModeValue =
      harness.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP';
    input.protocolMode = protocolMode;
    input.acpCommand = harness.acpCommand.trim();
    input.acpArgs = splitAcpArgs(harness.acpArgsText);
    if (protocolMode === 'PTY_CLI') {
      input.ptyCliCommand = normalizeArgv(harness.ptyCliCommand);
      const hook = harness.hookEnvName.trim();
      input.hookEnvName = hook.length > 0 ? hook : null;
    } else {
      input.ptyCliCommand = [];
      input.hookEnvName = null;
    }
    const probe = harness.probeCommand.trim();
    input.probeCommand = probe.length > 0 ? probe : null;
  }

  const compact = harness.compactCommand.trim();
  if (compact) input.compactCommand = compact;

  return input;
}

/** 表单初始值：编辑时回填；新建默认 STANDARD/PUBLIC。 */
export function toHarnessFormValues(
  workload: CloudWorkloadData | null | undefined,
): HarnessFormValues {
  if (!workload) {
    return {
      workloadKind: 'STANDARD',
      harnessKey: '',
      containerKey: '',
      containerImage: '',
      displayName: '',
      protocolMode: 'ACP',
      acpCommand: '',
      acpArgsText: '',
      ptyCliCommand: [],
      hookEnvName: '',
      probeCommand: '',
      compactCommand: '/compact',
      visibility: 'PUBLIC',
      visibleTenantIds: [],
    };
  }
  // 内置预设锁定 ACP；ACP 形态不保留终端 CLI 命令/Hook 覆盖。
  const protocolMode: HarnessProtocolModeValue =
    workload.isPreset === true
      ? 'ACP'
      : workload.protocolMode === 'PTY_CLI'
        ? 'PTY_CLI'
        : 'ACP';
  return {
    workloadKind: workload.workloadKind ?? 'STANDARD',
    harnessKey: workload.harnessKey ?? '',
    containerKey: workload.containerKey ?? '',
    containerImage: workload.containerImage ?? '',
    displayName: workload.displayName ?? workload.name,
    protocolMode,
    acpCommand: workload.acpCommand ?? '',
    acpArgsText: joinAcpArgs(workload.acpArgs),
    ptyCliCommand: protocolMode === 'PTY_CLI' ? [...(workload.ptyCliCommand ?? [])] : [],
    hookEnvName:
      protocolMode === 'PTY_CLI' && typeof workload.hookEnvName === 'string'
        ? workload.hookEnvName
        : '',
    probeCommand: workload.probeCommand ?? '',
    // 列表契约不返回 compactCommand；编辑时留空表示不修改（避免覆盖 Harness 配置页的值）
    compactCommand: '',
    visibility: workload.visibility ?? 'PUBLIC',
    visibleTenantIds: workload.visibleTenantIds ?? [],
  };
}
