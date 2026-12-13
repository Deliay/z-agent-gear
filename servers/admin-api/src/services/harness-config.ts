import { logger as rootLogger } from '../observability/logger.js';
import {
  BUILTIN_HARNESS_KEYS,
  HARNESS_KEY_PATTERN,
  HARNESS_KEY_TO_TYPE,
  HarnessConfig,
  isBuiltinHarnessKey,
  type BuiltinHarnessKey,
} from '../models/harness-config.js';
import { CloudWorkload } from '../models/cloud-workload.js';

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

export interface HarnessConfigView {
  harnessKey: string;
  displayName: string;
  source: HarnessConfigSource;
  compactCommand: string;
  updatedAt: string;
}

interface HarnessConfigDoc {
  harnessKey?: string | null;
  harnessType?: string | null;
  compactCommand: string;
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

function mapView(
  doc: HarnessConfigDoc | undefined,
  workload: HarnessWorkloadDoc | undefined,
  harnessKey: string,
): HarnessConfigView {
  return {
    harnessKey,
    displayName: String(workload?.displayName ?? workload?.name ?? harnessKey),
    source:
      workload?.isPreset === true || isBuiltinHarnessKey(harnessKey) ? 'BUILTIN' : 'CUSTOM',
    compactCommand:
      typeof doc?.compactCommand === 'string' && doc.compactCommand.trim()
        ? doc.compactCommand.trim()
        : DEFAULT_COMPACT_COMMAND,
    updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : UNSET_UPDATED_AT,
  };
}

/**
 * Harness 平台配置读写服务（`harnessconfigs` 唯一写方）。
 *
 * - `listConfigs()` 返回「平台可用 Harness 全集」：内置 3 项 + 全部
 *   `cloudworkloads(workloadKind='harness')` 自定义项；未配置行以默认 `/compact` 归一；
 * - `upsertConfig()` 校验 key 格式与存在性 → `findOneAndUpdate` upsert → 返回视图；
 * - 内置 key 同步写 deprecated `harnessType` 冗余列（回滚可读）。
 */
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

    const orderedKeys: string[] = [...BUILTIN_HARNESS_KEYS];
    for (const key of workloadByKey.keys()) {
      if (!orderedKeys.includes(key)) orderedKeys.push(key);
    }

    return orderedKeys.map((key) =>
      mapView(configByKey.get(key), workloadByKey.get(key), key),
    );
  }

  async upsertConfig(harnessKey: unknown, compactCommand: unknown): Promise<HarnessConfigView> {
    const key = assertHarnessKeyFormat(harnessKey);
    const command = validateCompactCommand(compactCommand);

    const workload = (await CloudWorkload.findOne({ harnessKey: key }).lean()) as
      | HarnessWorkloadDoc
      | null;
    if (!workload) throw new Error('invalid harness key');

    const harnessType = isBuiltinHarnessKey(key)
      ? HARNESS_KEY_TO_TYPE[key as BuiltinHarnessKey]
      : null;

    const doc = (await HarnessConfig.findOneAndUpdate(
      { harnessKey: key },
      { $set: { harnessKey: key, compactCommand: command, harnessType } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).lean()) as unknown as HarnessConfigDoc | null;
    if (!doc) throw new Error('invalid harness key');

    logger.info({ harnessKey: key }, 'harness config upserted');
    return mapView(doc, workload, key);
  }

  /** 读取已落库压缩指令（不存在返回 null）。 */
  async getCompactCommand(harnessKey: string): Promise<string | null> {
    const doc = (await HarnessConfig.findOne({ harnessKey }).lean()) as
      | HarnessConfigDoc
      | null;
    return typeof doc?.compactCommand === 'string' ? doc.compactCommand : null;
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
