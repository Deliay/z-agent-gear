import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/046-working-directory-expand' });

export const name = '046-working-directory-expand';
export const BATCH_SIZE = 500;

type Collection = ReturnType<typeof mongoose.connection.collection>;

const FIELD_MAPPINGS: Array<{
  collection: string;
  oldField: string;
  newField: string;
  continuation?: boolean;
}> = [
  { collection: 'sessions', oldField: 'controllerWorkspaceId', newField: 'workingDirectoryId' },
  { collection: 'workflowinstances', oldField: 'workspaceId', newField: 'workingDirectoryId', continuation: true },
  { collection: 'configuredworkflows', oldField: 'sourceWorkspaceId', newField: 'sourceWorkingDirectoryId' },
  { collection: 'issue_workflow_triggers', oldField: 'workspaceId', newField: 'workingDirectoryId' },
  { collection: 'cloudhosts', oldField: 'workspaceId', newField: 'workingDirectoryId' },
  { collection: 'cloud_host_issues_linkages', oldField: 'controllerWorkspaceId', newField: 'workingDirectoryId' },
  { collection: 'workgroups', oldField: 'controllerWorkspaceId', newField: 'workingDirectoryId' },
];

export const EXPAND_INDEXES = [
  {
    collection: 'workingdirectories',
    keys: { userId: 1, controllerId: 1 },
    options: { name: 'userId_1_controllerId_1' },
  },
  {
    collection: 'workingdirectories',
    keys: { tenantId: 1 },
    options: { name: 'tenantId_1' },
  },
  {
    collection: 'sessions',
    keys: { controllerId: 1, workingDirectoryId: 1 },
    options: { name: 'session_controller_working_directory' },
  },
  {
    collection: 'workflowinstances',
    keys: { tenantId: 1, userId: 1, workingDirectoryId: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_user_working_directory_created_id' },
  },
  {
    collection: 'workflowinstances',
    keys: { resourceWorkspaceId: 1, workingDirectoryId: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_resource_working_directory_created_id' },
  },
] as const;

function missing(field: string) {
  return { $or: [{ [field]: { $exists: false } }, { [field]: null }] };
}

function continuationEntryMissing(fromField: string, toField: string) {
  return {
    continuationHistory: {
      $elemMatch: {
        $or: [
          { $and: [{ fromWorkspaceId: { $ne: null } }, missing(fromField)] },
          { $and: [{ toWorkspaceId: { $ne: null } }, missing(toField)] },
        ],
      },
    },
  };
}

/** 按批读取 cursor，避免一次性 toArray 全量加载。 */
async function forEachBatch<T>(
  cursor: { hasNext(): Promise<boolean>; next(): Promise<T | null> },
  size: number,
  handler: (batch: T[]) => Promise<void>,
): Promise<number> {
  let total = 0;
  let batch: T[] = [];
  while (await cursor.hasNext()) {
    const next = await cursor.next();
    if (next === null) break;
    total += 1;
    batch.push(next);
    if (batch.length >= size) {
      await handler(batch);
      batch = [];
    }
  }
  if (batch.length > 0) await handler(batch);
  return total;
}

export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip working directory expand migration');
    return;
  }
  const stats: Record<string, Record<string, number>> = {};

  // 1. 集合复制：workingdirectories ← controllerworkspaces（保留 _id；按批 upsert 幂等）
  const legacy = db.collection('controllerworkspaces');
  const target = db.collection('workingdirectories') as Collection;
  let copied = 0;
  let skipped = 0;
  const scannedLegacy = await forEachBatch(
    legacy.find({}) as never,
    BATCH_SIZE,
    async (batch) => {
      const operations = batch.map((rawDoc) => {
        const doc = rawDoc as Record<string, unknown>;
        const { _id, ...rest } = doc;
        if (!rest.tenantId && rest.userId) rest.tenantId = rest.userId;
        return {
          updateOne: {
            filter: { _id },
            update: { $setOnInsert: rest },
            upsert: true,
          },
        };
      });
      const result = await target.bulkWrite(operations as never, { ordered: false });
      copied += result.upsertedCount ?? 0;
      skipped += (result.matchedCount ?? 0) + (result.modifiedCount ?? 0);
    },
  );
  stats.workingdirectories = { scanned: scannedLegacy, copied, skipped };

  // 2. 字段与 continuationHistory 回填（仅补缺失新字段，不覆盖已有新值；聚合管道保证类型与字段引用正确）
  for (const mapping of FIELD_MAPPINGS) {
    const collection = db.collection(mapping.collection) as Collection;
    const scanned = await collection.countDocuments({ [mapping.oldField]: { $ne: null } });
    const fromField = 'fromWorkingDirectoryId';
    const toField = 'toWorkingDirectoryId';
    const filter: Record<string, unknown> = mapping.continuation
      ? {
          $or: [
            { $and: [{ [mapping.oldField]: { $ne: null } }, missing(mapping.newField)] },
            continuationEntryMissing(fromField, toField),
          ],
        }
      : { $and: [{ [mapping.oldField]: { $ne: null } }, missing(mapping.newField)] };

    const setStage: Record<string, unknown> = {
      [mapping.newField]: {
        $ifNull: [`$${mapping.newField}`, `$${mapping.oldField}`],
      },
    };
    if (mapping.continuation) {
      setStage.continuationHistory = {
        $map: {
          input: { $ifNull: ['$continuationHistory', []] },
          as: 'entry',
          in: {
            $mergeObjects: [
              '$$entry',
              {
                [fromField]: {
                  $ifNull: [`$$entry.${fromField}`, '$$entry.fromWorkspaceId'],
                },
                [toField]: {
                  $ifNull: [`$$entry.${toField}`, '$$entry.toWorkspaceId'],
                },
              },
            ],
          },
        },
      };
    }
    const result = await collection.updateMany(filter, [{ $set: setStage }] as never);
    stats[mapping.collection] = {
      scanned,
      backfilled: result.modifiedCount ?? 0,
      skipped: Math.max(0, scanned - (result.modifiedCount ?? 0)),
    };
  }

  // 2.1 校验 workflowinstances / workgroups 新旧字段至少一方非空（不阻塞启动，仅告警）
  const validation: Record<string, number> = {};
  for (const check of [
    { collection: 'workflowinstances', oldField: 'workspaceId', newField: 'workingDirectoryId' },
    { collection: 'workgroups', oldField: 'controllerWorkspaceId', newField: 'workingDirectoryId' },
  ]) {
    const invalid = await db.collection(check.collection).countDocuments({
      $and: [missing(check.oldField), missing(check.newField)],
    });
    validation[check.collection] = invalid;
    if (invalid > 0) {
      log.warn(
        { collection: check.collection, invalidWithoutWorkingDirectory: invalid },
        'working directory backfill validation found documents without either field',
      );
    }
  }

  // 3. 新索引
  for (const entry of EXPAND_INDEXES) {
    await ensureIndex(db.collection(entry.collection) as Collection, entry.keys as never, entry.options as never);
  }

  log.info({ stats, validation }, 'working directory expand migration completed');
}
