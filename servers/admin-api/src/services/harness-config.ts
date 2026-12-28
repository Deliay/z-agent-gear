import { logger as rootLogger } from '../observability/logger.js';
import {
  BUILTIN_HARNESS_DISPLAY_NAMES,
  BUILTIN_HARNESS_KEYS,
  HARNESS_KEY_PATTERN,
  HARNESS_KEY_TO_TYPE,
  HarnessConfig,
  RESERVED_ACP_HARNESS_KEYS,
  RESERVED_ACP_HARNESS_META,
  isBuiltinHarnessKey,
  isReservedAcpHarnessKey,
  type BuiltinHarnessKey,
} from '../models/harness-config.js';
import { CloudWorkload } from '../models/cloud-workload.js';
import {
  validateCommandTemplate,
  validateHookEnvName,
} from './command-template.js';

const logger = rootLogger.child({ component: 'harness-config' });

/** 默认压缩指令（唯一来源：迁移种子与未配置行的归一值均取此常量）。 */
export const DEFAULT_COMPACT_COMMAND = '/compact';
/** compactCommand trim 后长度上限。 */
export const MAX_COMPACT_COMMAND_LENGTH = 64;
/**
 * 未落库行的 `updatedAt` 稳定占位值（epoch ISO）。
 * 契约要求恒返回字符串供前端展示；用固定值而非 `new Date()` 保证测试可断言、列表渲染稳定。
 */
export const UNSET_UPDATED_AT = new Date(0).toISOString();

export type HarnessConfigSource = 'BUILTIN' | 'CUSTOM';
export type HarnessProtocolModeValue = 'ACP' | 'PTY_CLI';

export interface HarnessRuntimeConfigInput {
  protocolMode?: HarnessProtocolModeValue | null;
  tuiAttachCommand?: string[] | null;
  ptyCliCommand?: string[] | null;
  hookEnvName?: string | null;
}

export interface HarnessConfigView {
  harnessKey: string;
  displayName: string;
  source: HarnessConfigSource;
  compactCommand: string;
  protocolMode: HarnessProtocolModeValue;
  tuiAttachCommand: string[];
  ptyCliCommand: string[];
  hookEnvName: string | null;
  updatedAt: string;
}

interface HarnessConfigDoc {
  harnessKey?: string | null;
  harnessType?: string | null;
  compactCommand: string;
  tuiAttachCommand?: string[] | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}

interface HarnessWorkloadDoc {
  _id: unknown;
  harnessKey?: string | null;
  name?: string | null;
  displayName?: string | null;
  isPreset?: boolean | null;
  harnessType?: string | null;
  acpCommand?: string | null;
  protocolMode?: string | null;
  ptyCliCommand?: string[] | null;
  hookEnvName?: string | null;
  createdAt?: Date | null;
}

/** 校验 Harness key 格式；非法抛 `invalid harness key`。 */
export function assertHarnessKeyFormat(raw: unknown): string {
  if (typeof raw !== 'string' || !HARNESS_KEY_PATTERN.test(raw)) {
    throw new Error('invalid harness key');
  }
  return raw;
}

/**
 * 校验压缩指令：trim 后长度 1~64 且以 `/` 开头；返回 trim 后的落库值。
 * 非法一律抛 `invalid compact command`（文案与 `contracts/admin-harness.graphql` 逐字一致）。
 */
export function validateCompactCommand(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (
    value.length < 1 ||
    value.length > MAX_COMPACT_COMMAND_LENGTH ||
    !value.startsWith('/')
  ) {
    throw new Error('invalid compact command');
  }
  return value;
}

function normalizeTuiAttach(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length === 0) return Array.isArray(raw) ? [] : [];
  return raw.map((item) => String(item));
}

function normalizePtyCli(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => String(item));
}

function isBuiltinSourceKey(key: string): boolean {
  return isBuiltinHarnessKey(key) || isReservedAcpHarnessKey(key);
}

function staticDisplayName(key: string): string {
  if (isBuiltinHarnessKey(key)) return BUILTIN_HARNESS_DISPLAY_NAMES[key];
  if (isReservedAcpHarnessKey(key)) return RESERVED_ACP_HARNESS_META[key].displayName;
  return key;
}

function mapView(
  doc: HarnessConfigDoc | undefined,
  workload: HarnessWorkloadDoc | undefined,
  harnessKey: string,
): HarnessConfigView {
  const builtin = isBuiltinSourceKey(harnessKey) || workload?.isPreset === true;
  const protocolMode: HarnessProtocolModeValue =
    !builtin && workload?.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP';
  const ptyCliCommand =
    protocolMode === 'PTY_CLI' ? normalizePtyCli(workload?.ptyCliCommand) : [];
  const hookEnvName =
    protocolMode === 'PTY_CLI' && typeof workload?.hookEnvName === 'string' && workload.hookEnvName.trim()
      ? workload.hookEnvName.trim()
      : null;
  return {
    harnessKey,
    displayName: String(
      workload?.displayName ?? workload?.name ?? staticDisplayName(harnessKey),
    ),
    source: builtin ? 'BUILTIN' : 'CUSTOM',
    compactCommand:
      typeof doc?.compactCommand === 'string' && doc.compactCommand.trim()
        ? doc.compactCommand.trim()
        : DEFAULT_COMPACT_COMMAND,
    protocolMode,
    tuiAttachCommand: normalizeTuiAttach(doc?.tuiAttachCommand),
    ptyCliCommand,
    hookEnvName,
    updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : UNSET_UPDATED_AT,
  };
}

export class HarnessConfigService {
  async listConfigs(): Promise<HarnessConfigView[]> {
    const [configs, workloads] = await Promise.all([
      HarnessConfig.find({}).lean() as unknown as Promise<HarnessConfigDoc[]>,
      CloudWorkload.find({
        workloadKind: 'harness',
        harnessKey: { $type: 'string' },
      }).lean() as unknown as Promise<HarnessWorkloadDoc[]>,
    ]);

    const configByKey = new Map<string, HarnessConfigDoc>();
    for (const config of configs) {
      const key = config.harnessKey ?? null;
      if (key) configByKey.set(key, config);
    }
    const workloadByKey = new Map<string, HarnessWorkloadDoc>();
    for (const workload of workloads) {
      const key = workload.harnessKey ?? null;
      if (key) workloadByKey.set(key, workload);
    }

    const orderedKeys: string[] = [
      ...BUILTIN_HARNESS_KEYS,
      ...RESERVED_ACP_HARNESS_KEYS,
    ];
    for (const key of workloadByKey.keys()) {
      if (!orderedKeys.includes(key)) orderedKeys.push(key);
    }

    return orderedKeys.map((key) =>
      mapView(configByKey.get(key), workloadByKey.get(key), key),
    );
  }

  async upsertConfig(
    harnessKey: unknown,
    compactCommand: unknown,
    runtime?: HarnessRuntimeConfigInput | null,
  ): Promise<HarnessConfigView> {
    const key = assertHarnessKeyFormat(harnessKey);
    const command = validateCompactCommand(compactCommand);

    const workloadDoc = (await CloudWorkload.findOne({ harnessKey: key }).lean()) as
      | HarnessWorkloadDoc
      | null;
    const builtinKey = isBuiltinSourceKey(key);
    if (!workloadDoc && !builtinKey) throw new Error('invalid harness key');

    const workloadIsCustom =
      workloadDoc !== null && workloadDoc.isPreset !== true && !builtinKey;
    const rt = runtime ?? {};

    if (!workloadIsCustom) {
      if (
        rt.protocolMode !== undefined ||
        rt.ptyCliCommand !== undefined ||
        rt.hookEnvName !== undefined
      ) {
        if (workloadDoc?.isPreset === true && rt.protocolMode !== undefined) {
          throw new Error('preset harness protocol mode is immutable');
        }
        throw new Error('harness protocol config is only allowed for harness workload');
      }
    }

    const existingConfig =
      typeof HarnessConfig.findOne === 'function'
        ? ((await HarnessConfig.findOne({ harnessKey: key }).lean()) as HarnessConfigDoc | null)
        : null;
    const previousTuiAttach = normalizeTuiAttach(existingConfig?.tuiAttachCommand);
    const effectiveTuiAttach =
      rt.tuiAttachCommand === undefined
        ? previousTuiAttach
        : rt.tuiAttachCommand === null || rt.tuiAttachCommand.length === 0
          ? []
          : validateCommandTemplate(rt.tuiAttachCommand, 'tui_attach');

    const currentMode: HarnessProtocolModeValue =
      workloadDoc?.protocolMode === 'PTY_CLI' && workloadIsCustom ? 'PTY_CLI' : 'ACP';
    const currentPtyCli = normalizePtyCli(workloadDoc?.ptyCliCommand);
    const currentHook =
      typeof workloadDoc?.hookEnvName === 'string' && workloadDoc.hookEnvName.trim()
        ? workloadDoc.hookEnvName.trim()
        : null;
    const currentAcpCommand =
      typeof workloadDoc?.acpCommand === 'string' && workloadDoc.acpCommand.trim()
        ? workloadDoc.acpCommand.trim()
        : null;

    let effectiveMode: HarnessProtocolModeValue = currentMode;
    if (rt.protocolMode !== undefined && rt.protocolMode !== null) {
      if (rt.protocolMode !== 'ACP' && rt.protocolMode !== 'PTY_CLI') {
        throw new Error('invalid harness protocol mode');
      }
      if (workloadDoc?.isPreset === true && rt.protocolMode !== currentMode) {
        throw new Error('preset harness protocol mode is immutable');
      }
      effectiveMode = rt.protocolMode;
    }

    let effectivePtyCli =
      rt.ptyCliCommand === undefined
        ? currentPtyCli
        : rt.ptyCliCommand === null
          ? []
          : rt.ptyCliCommand;
    let effectiveHook =
      rt.hookEnvName === undefined
        ? currentHook
        : rt.hookEnvName === null
          ? null
          : validateHookEnvName(rt.hookEnvName);

    if (effectiveMode === 'ACP') {
      if (effectivePtyCli.length > 0) {
        if (rt.ptyCliCommand !== undefined || workloadIsCustom) {
          throw new Error('pty cli command is not allowed for acp mode');
        }
      }
      effectivePtyCli = [];
      if (effectiveHook !== null) {
        throw new Error('hook env name is only allowed for pty cli mode');
      }
      effectiveHook = null;
      if (workloadIsCustom && currentMode === 'PTY_CLI' && !currentAcpCommand) {
        throw new Error('acp command is required');
      }
    } else {
      if (effectiveTuiAttach.length > 0) {
        throw new Error('tui attach command is not allowed for pty cli mode');
      }
      if (effectivePtyCli.length === 0) {
        throw new Error('pty cli command is required');
      }
      effectivePtyCli = validateCommandTemplate(effectivePtyCli, 'pty_cli');
      effectiveHook = validateHookEnvName(effectiveHook);
    }

    const harnessType = isBuiltinHarnessKey(key)
      ? HARNESS_KEY_TO_TYPE[key as BuiltinHarnessKey]
      : null;

    let doc = (await HarnessConfig.findOneAndUpdate(
      { harnessKey: key },
      {
        $set: {
          harnessKey: key,
          compactCommand: command,
          tuiAttachCommand: effectiveTuiAttach,
          harnessType,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).lean()) as unknown as HarnessConfigDoc | null;
    if (!doc) throw new Error('invalid harness key');

    const runtimeTouched =
      workloadIsCustom &&
      (rt.protocolMode !== undefined ||
        rt.ptyCliCommand !== undefined ||
        rt.hookEnvName !== undefined);

    if (runtimeTouched && workloadDoc) {
      try {
        await CloudWorkload.updateOne(
          { _id: workloadDoc._id as never },
          {
            $set: {
              protocolMode: effectiveMode,
              ptyCliCommand: effectivePtyCli,
              hookEnvName: effectiveHook,
            },
          },
        );
      } catch (err) {
        // 补偿：恢复 harnessconfigs 已写字段，避免半更新可见
        try {
          if (existingConfig) {
            await HarnessConfig.updateOne(
              { harnessKey: key },
              {
                $set: {
                  compactCommand: existingConfig.compactCommand,
                  tuiAttachCommand: previousTuiAttach,
                },
              },
            );
          } else {
            await HarnessConfig.deleteOne({ harnessKey: key });
          }
        } catch (restoreErr) {
          logger.warn(
            { event: 'restore-harness-config-failed', harnessKey: key, err: restoreErr },
            'restore harness config after workload update failed',
          );
        }
        throw err;
      }
    }

    const freshDoc = runtimeTouched
      ? ((await HarnessConfig.findOne({ harnessKey: key }).lean()) as unknown as HarnessConfigDoc | null)
      : doc;
    const freshWorkload = runtimeTouched
      ? ((await CloudWorkload.findOne({ harnessKey: key }).lean()) as unknown as HarnessWorkloadDoc | null)
      : workloadDoc;
    doc = freshDoc ?? doc;
    logger.info(
      { harnessKey: key, protocolMode: effectiveMode, changeType: 'upsert' },
      'harness config upserted',
    );
    return mapView(doc ?? undefined, freshWorkload ?? undefined, key);
  }

  /** 读取已落库压缩指令（不存在返回 null）。 */
  async getCompactCommand(harnessKey: string): Promise<string | null> {
    const doc = (await HarnessConfig.findOne({ harnessKey }).lean()) as
      | HarnessConfigDoc
      | null;
    return typeof doc?.compactCommand === 'string' ? doc.compactCommand : null;
  }

  /** 直接读取接管命令（不缓存，保存后即时生效）。 */
  async getTuiAttachCommand(harnessKey: string): Promise<string[]> {
    const doc = (await HarnessConfig.findOne({ harnessKey }).lean()) as
      | HarnessConfigDoc
      | null;
    return normalizeTuiAttach(doc?.tuiAttachCommand);
  }

  /** 删除自定义 Harness 时幂等清理配置行（不存在不报错）。 */
  async deleteConfig(harnessKey: string): Promise<void> {
    await HarnessConfig.deleteOne({ harnessKey });
  }

  /** 按 key 查找 Harness 工作负载（供注册表刷新等使用）。 */
  async findHarnessWorkload(harnessKey: string): Promise<HarnessWorkloadDoc | null> {
    if (!HARNESS_KEY_PATTERN.test(harnessKey)) return null;
    return (await CloudWorkload.findOne({ harnessKey }).lean()) as HarnessWorkloadDoc | null;
  }
}

export const harnessConfigService = new HarnessConfigService();
