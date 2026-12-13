import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import {
  HARNESS_TYPE_TO_KEY,
  type HarnessConfigType,
} from '../models/harness-config.js';

const log = logger.child({ component: 'migration/026-cloud-workload-harness-registry' });

export const name = '026-cloud-workload-harness-registry';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export interface BuiltinHarnessDefinition {
  presetKey: string;
  harnessKey: string;
  displayName: string;
  acpCommand: string;
  acpArgs: string[];
  probeCommand: string;
}

/**
 * 内置 Harness 注册字段（D2）：与 agent-gear 现网 `AcpDetector` / `getSpawnerConfig` 逐字一致。
 */
export const BUILTIN_HARNESS_DEFINITIONS: readonly BuiltinHarnessDefinition[] = [
  {
    presetKey: 'harness-opencode',
    harnessKey: 'opencode',
    displayName: 'OpenCode',
    acpCommand: 'opencode',
    acpArgs: ['acp'],
    probeCommand: 'opencode -v',
  },
  {
    presetKey: 'harness-kimi-code',
    harnessKey: 'kimi_code',
    displayName: 'Kimi Code',
    acpCommand: 'kimi',
    acpArgs: ['acp'],
    probeCommand: 'kimi --version',
  },
  {
    presetKey: 'harness-deepseek-harness',
    harnessKey: 'deepseek_harness',
    displayName: 'DeepSeek Harness',
    acpCommand: 'dsh',
    acpArgs: ['--profile', 'acp'],
    probeCommand: 'dsh --version',
  },
];

async function backfillBuiltinHarnessRows(): Promise<{ matched: number; modified: number }> {
  const workloads = mongoose.connection.collection('cloudworkloads') as Collection;
  let matched = 0;
  let modified = 0;
  for (const definition of BUILTIN_HARNESS_DEFINITIONS) {
    const existing = await workloads.findOne({ presetKey: definition.presetKey });
    if (!existing) continue;
    matched += 1;
    // 只补齐缺失字段，绝不覆盖运营已修改的显示名/启动命令/探测命令（幂等且可重入）
    const patch: Record<string, unknown> = {};
    if (!existing.harnessKey) patch.harnessKey = definition.harnessKey;
    if (!existing.harnessType) patch.harnessType = definition.harnessKey;
    if (!existing.displayName) patch.displayName = definition.displayName;
    if (!existing.acpCommand) patch.acpCommand = definition.acpCommand;
    if (!Array.isArray(existing.acpArgs) || existing.acpArgs.length === 0) {
      patch.acpArgs = definition.acpArgs;
    }
    if (!existing.probeCommand) patch.probeCommand = definition.probeCommand;
    if (Object.keys(patch).length === 0) continue;
    const result = await workloads.updateOne(
      { _id: existing._id as mongoose.Types.ObjectId },
      { $set: patch },
    );
    modified += result.modifiedCount;
  }
  return { matched, modified };
}

async function backfillWorkloadVisibility(): Promise<{ visibility: number; tenants: number }> {
  const workloads = mongoose.connection.collection('cloudworkloads') as Collection;
  const visibility = await workloads.updateMany(
    { $or: [{ visibility: { $exists: false } }, { visibility: null }] },
    { $set: { visibility: 'public' } },
  );
  const tenants = await workloads.updateMany(
    { $or: [{ visibleTenantIds: { $exists: false } }, { visibleTenantIds: null }] },
    { $set: { visibleTenantIds: [] } },
  );
  return { visibility: visibility.modifiedCount, tenants: tenants.modifiedCount };
}

async function ensureIndexes(): Promise<void> {
  const workloads = mongoose.connection.collection('cloudworkloads') as Collection;
  await workloads.createIndex(
    { harnessKey: 1 },
    {
      unique: true,
      name: 'uniq_cloud_workload_harness_key',
      partialFilterExpression: { harnessKey: { $type: 'string' } },
    },
  );
  await workloads.createIndex(
    { visibility: 1, visibleTenantIds: 1 },
    { name: 'cloud_workload_visibility' },
  );
}

async function migrateHarnessConfigs(): Promise<{ migrated: number }> {
  const configs = mongoose.connection.collection('harnessconfigs') as Collection;

  // 旧唯一索引下线（可重入：不存在时忽略）
  await configs.dropIndex('uniq_harness_config_type').catch(() => undefined);

  const docs = (await configs.find({}).toArray()) as Array<Record<string, unknown>>;
  let migrated = 0;
  for (const doc of docs) {
    const patch: Record<string, unknown> = {};
    const harnessType = typeof doc.harnessType === 'string' ? doc.harnessType : '';
    const key =
      typeof doc.harnessKey === 'string' && doc.harnessKey.trim()
        ? doc.harnessKey.trim()
        : HARNESS_TYPE_TO_KEY[harnessType as HarnessConfigType] ?? null;
    if (!key) continue;
    if (doc.harnessKey !== key) patch.harnessKey = key;
    // 保留/回填 deprecated 冗余列（仅内置三值）
    if (harnessType !== key && HARNESS_TYPE_TO_KEY[harnessType as HarnessConfigType] === key) {
      patch.harnessType = harnessType;
    }
    if (Object.keys(patch).length === 0) continue;
    const result = await configs.updateOne(
      { _id: doc._id as mongoose.Types.ObjectId },
      { $set: patch },
    );
    migrated += result.modifiedCount;
  }

  // 新唯一索引创建前先清理可能重复的 harnessKey（保留最新一条，避免建索引失败）
  const duplicates = (await configs
    .aggregate([
      { $match: { harnessKey: { $type: 'string' } } },
      { $sort: { updatedAt: -1 } },
      { $group: { _id: '$harnessKey', ids: { $push: '$_id' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray()) as Array<{ _id: string; ids: unknown[] }>;
  for (const duplicate of duplicates) {
    const ids = duplicate.ids
      .slice(1)
      .map((id) => new mongoose.Types.ObjectId(String(id)));
    await configs.deleteMany({ _id: { $in: ids } });
  }

  await configs.createIndex(
    { harnessKey: 1 },
    { unique: true, name: 'uniq_harness_config_key' },
  );
  return { migrated };
}

/**
 * 026-cloud-workload-harness-registry：Harness 注册表 + 工作负载可见性（幂等、追加式）。
 *
 * 1. 内置 3 行 Harness 工作负载补齐 `harnessKey/displayName/acpCommand/acpArgs/probeCommand`（不覆盖已有值）；
 * 2. 存量 `cloudworkloads` 回填 `visibility=public`、`visibleTenantIds=[]`；
 * 3. 创建 `uniq_cloud_workload_harness_key` 与 `cloud_workload_visibility` 索引；
 * 4. `harnessconfigs`：大写 `harnessType` 迁移为小写 `harnessKey`，删除旧唯一索引、创建新唯一索引；
 *    保留 `harnessType` 冗余列供回滚。
 */
export async function run(): Promise<void> {
  const builtin = await backfillBuiltinHarnessRows();
  const visibility = await backfillWorkloadVisibility();
  await ensureIndexes();
  const configs = await migrateHarnessConfigs();

  log.info(
    {
      builtinMatched: builtin.matched,
      builtinModified: builtin.modified,
      visibilityModified: visibility.visibility,
      tenantListModified: visibility.tenants,
      harnessConfigsMigrated: configs.migrated,
    },
    'migration completed',
  );
}
