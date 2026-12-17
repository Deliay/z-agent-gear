import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/046-working-directory-expand' });

export const name = '046-working-directory-expand';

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

export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip working directory expand migration');
    return;
  }
  const stats: Record<string, Record<string, number>> = {};

  // 1. 集合复制：workingdirectories ← controllerworkspaces（保留 _id）
  const legacy = db.collection('controllerworkspaces');
  const target = db.collection('workingdirectories') as Collection;
  const legacyDocs = await legacy.find({}).toArray();
  let copied = 0;
  let skipped = 0;
  for (const doc of legacyDocs) {
    const exists = await target.findOne({ _id: doc._id }, { projection: { _id: 1 } });
    if (exists) {
      skipped += 1;
      continue;
    }
    const copy: Record<string, unknown> = { ...doc };
    if (!copy.tenantId && copy.userId) copy.tenantId = copy.userId;
    await target.insertOne(copy);
    copied += 1;
  }
  stats.workingdirectories = { scanned: legacyDocs.length, copied, skipped };

  // 2. 字段回填（仅补缺失新字段，不覆盖已有新值）
  for (const mapping of FIELD_MAPPINGS) {
    const collection = db.collection(mapping.collection) as Collection;
    const filter: Record<string, unknown> = {
      [mapping.oldField]: { $ne: null },
      $and: [missing(mapping.newField)],
    };
    const scanned = await collection.countDocuments({ [mapping.oldField]: { $ne: null } });
    const pipeline = [
      {
        $set: {
          [mapping.newField]: `$${mapping.oldField}`,
          ...(mapping.continuation
            ? {
                continuationHistory: {
                  $map: {
                    input: { $ifNull: ['$continuationHistory', []] },
                    as: 'entry',
                    in: {
                      $mergeObjects: [
                        '$$entry',
                        {
                          fromWorkingDirectoryId: {
                            $ifNull: ['$$entry.fromWorkingDirectoryId', '$$entry.fromWorkspaceId'],
                          },
                          toWorkingDirectoryId: {
                            $ifNull: ['$$entry.toWorkingDirectoryId', '$$entry.toWorkspaceId'],
                          },
                        },
                      ],
                    },
                  },
                },
              }
            : {}),
        },
      },
    ];
    const result = await collection.updateMany(filter, pipeline as never);
    let continuationBackfilled = 0;
    if (mapping.continuation) {
      const contResult = await collection.updateMany(
        {
          continuationHistory: {
            $elemMatch: { fromWorkspaceId: { $ne: null }, fromWorkingDirectoryId: null },
          },
        },
        {
          $set: {
            'continuationHistory.$[entry].fromWorkingDirectoryId': '$continuationHistory.$[entry].fromWorkspaceId',
          },
        } as never,
        { arrayFilters: [{ 'entry.fromWorkspaceId': { $ne: null }, 'entry.fromWorkingDirectoryId': null }] },
      );
      continuationBackfilled = contResult.modifiedCount ?? 0;
    }
    stats[mapping.collection] = {
      scanned,
      backfilled: result.modifiedCount ?? 0,
      skipped: Math.max(0, scanned - (result.modifiedCount ?? 0)),
      ...(mapping.continuation ? { continuationBackfilled } : {}),
    };
  }

  // 3. 新索引
  for (const entry of EXPAND_INDEXES) {
    await ensureIndex(db.collection(entry.collection) as Collection, entry.keys as never, entry.options as never);
  }

  log.info({ stats }, 'working directory expand migration completed');
}
