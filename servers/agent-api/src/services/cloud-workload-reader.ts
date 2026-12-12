import { CloudWorkload } from '../models/cloud-workload.js';
import {
  HARNESS_ACP_TYPES,
  type HarnessType,
} from '../models/harness-keys.js';
import { visibleFilter } from './workload-visibility.js';

/** Harness 运行期规格（下发给 cloud-controller / agent-gear 的最小集合）。 */
export interface HarnessSpec {
  key: string;
  displayName: string;
  command: string;
  args: string[];
  probeCommand: string | null;
}

/** Harness 工作负载（注册表读取形态）。 */
export interface HarnessWorkload {
  id: string;
  name: string;
  displayName: string;
  harnessKey: string;
  initScript: string | null;
  postScript: string | null;
  paramSchema: Array<{ key: string; label: string; type: string; options?: string[]; defaultValue: unknown }>;
  acpCommand: string;
  acpArgs: string[];
  probeCommand: string | null;
}

/** 历史 HarnessPreset 形态（保留给旧调用方；字段与 HarnessWorkload 对齐）。 */
export type HarnessPreset = HarnessWorkload;

/**
 * 内置 Harness 启动/探测回退（迁移 026 未执行时的滚动窗口兜底）。
 * 与 admin-api 迁移 026 的 `BUILTIN_HARNESS_DEFINITIONS` 逐字一致。
 */
export const BUILTIN_HARNESS_SPECS: Record<string, HarnessSpec> = {
  opencode: {
    key: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    probeCommand: 'opencode -v',
  },
  kimi_code: {
    key: 'kimi_code',
    displayName: 'Kimi Code',
    command: 'kimi',
    args: ['acp'],
    probeCommand: 'kimi --version',
  },
  deepseek_harness: {
    key: 'deepseek_harness',
    displayName: 'DeepSeek Harness',
    command: 'dsh',
    args: ['--profile', 'acp'],
    probeCommand: 'dsh --version',
  },
};

function mapWorkload(doc: Record<string, unknown>): HarnessWorkload | null {
  const key =
    typeof doc.harnessKey === 'string' && doc.harnessKey.trim()
      ? doc.harnessKey.trim()
      : typeof doc.harnessType === 'string' && doc.harnessType.trim()
        ? doc.harnessType.trim()
        : '';
  if (!key) return null;
  const fallback = BUILTIN_HARNESS_SPECS[key];
  const acpCommand =
    typeof doc.acpCommand === 'string' && doc.acpCommand.trim()
      ? doc.acpCommand.trim()
      : fallback?.command ?? '';
  if (!acpCommand) return null;
  return {
    id: String(doc._id),
    name: String(doc.name ?? ''),
    displayName:
      typeof doc.displayName === 'string' && doc.displayName.trim()
        ? doc.displayName
        : fallback?.displayName ?? String(doc.name ?? key),
    harnessKey: key,
    initScript: typeof doc.initScript === 'string' ? doc.initScript : null,
    postScript: typeof doc.postScript === 'string' ? doc.postScript : null,
    paramSchema: Array.isArray(doc.paramSchema)
      ? (doc.paramSchema as HarnessWorkload['paramSchema'])
      : [],
    acpCommand,
    acpArgs: Array.isArray(doc.acpArgs) && doc.acpArgs.length > 0
      ? (doc.acpArgs as unknown[]).map(String)
      : [...(fallback?.args ?? [])],
    probeCommand:
      typeof doc.probeCommand === 'string' && doc.probeCommand.trim()
        ? doc.probeCommand.trim()
        : fallback?.probeCommand ?? null,
  };
}

/** 历史 HarnessType → 小写 key（唯一映射表，消除调用点字面量复制）。 */
export function harnessKeyForType(type: HarnessType): string {
  return HARNESS_ACP_TYPES[type];
}

/** 兼容旧命名。 */
export function harnessSlug(type: HarnessType): string {
  return harnessKeyForType(type);
}

/**
 * 读取 Harness 工作负载（只读 `cloudworkloads`）。
 *
 * - `tenantId === undefined` = 管理员/系统视角（不过滤可见性）；
 * - `tenantId === null` / 空串 = 无租户上下文（返回空集合，不降级为全量）；
 * - 传入租户时叠加可见性过滤（不可见 = 不存在）。
 */
export class CloudWorkloadReader {
  async listHarnessWorkloads(tenantId?: string | null): Promise<HarnessWorkload[]> {
    const filter =
      tenantId === undefined
        ? { workloadKind: 'harness' }
        : { workloadKind: 'harness', ...visibleFilter(tenantId) };
    const docs = await CloudWorkload.find(filter).lean();
    return (docs as Array<Record<string, unknown>>)
      .map((doc) => mapWorkload(doc))
      .filter((item): item is HarnessWorkload => item !== null);
  }

  async findHarnessWorkload(
    key: string,
    tenantId?: string | null,
  ): Promise<HarnessWorkload | null> {
    const filter: Record<string, unknown> = {
      workloadKind: 'harness',
    };
    if (tenantId !== undefined) {
      filter.$and = [
        { $or: [{ harnessKey: key }, { harnessType: key }] },
        visibleFilter(tenantId),
      ];
    } else {
      filter.$or = [{ harnessKey: key }, { harnessType: key }];
    }
    const doc = await CloudWorkload.findOne(filter).lean();
    return doc ? mapWorkload(doc as Record<string, unknown>) : null;
  }

  /** 历史形态：按内置 HarnessType 读取（deprecated；内部映射到 harnessKey 后同一路径）。 */
  async findHarnessPreset(type: HarnessType): Promise<HarnessWorkload> {
    const key = harnessKeyForType(type);
    const found = await this.findHarnessWorkload(key);
    if (!found) {
      throw new Error(`harness workload preset not found: ${key}`);
    }
    return found;
  }

  /** 历史形态：按 presetKey 读取（仅测试/迁移期）。 */
  async findByPresetKey(presetKey: string): Promise<Record<string, unknown> | null> {
    return (await CloudWorkload.findOne({ presetKey }).lean()) as Record<string, unknown> | null;
  }
}

/** 把 Harness 工作负载裁剪为运行期最小规格。 */
export function toHarnessSpec(workload: HarnessWorkload): HarnessSpec {
  return {
    key: workload.harnessKey,
    displayName: workload.displayName,
    command: workload.acpCommand,
    args: [...workload.acpArgs],
    probeCommand: workload.probeCommand,
  };
}

export const cloudWorkloadReader = new CloudWorkloadReader();
