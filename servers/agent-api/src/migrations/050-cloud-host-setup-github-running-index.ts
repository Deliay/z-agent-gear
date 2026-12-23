import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/050-cloud-host-setup-github-running-index' });

export const name = '050-cloud-host-setup-github-running-index';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const GITHUB_RUNNING_INDEX = {
  collection: 'cloud_host_setup_operations',
  keys: { controllerId: 1, kind: 1 },
  options: {
    name: 'cloud_host_setup_github_running',
    unique: true,
    partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' },
  },
} as const;

const CONFLICT_ERROR = '操作已中断，请重试';

/**
 * 云容器 GitHub 设置运行中部分唯一索引（Issue #845）。
 *
 * 1. 先收敛存量同控制器多条 RUNNING githubSetup（按 updatedAt/createdAt/_id 保留最新一条，
 *    其余置 FAILED + error 文案，并仅把仍为 RUNNING 的步骤置 FAILED）；
 * 2. 再幂等建固定名部分唯一索引（兼容 autoIndex=false 与默认名旧索引）。
 * 可重复执行；无冲突时不改业务数据。
 */
export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip cloud host setup github running index');
    return;
  }
  const collection = db.collection(GITHUB_RUNNING_INDEX.collection) as Collection;

  const groups = (await collection
    .aggregate([
      {
        $match: {
          kind: 'githubSetup',
          status: 'RUNNING',
          controllerId: { $ne: null },
        },
      },
      {
        $group: {
          _id: '$controllerId',
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ])
    .toArray()) as Array<{ _id: mongoose.Types.ObjectId; count: number }>;

  let collapsedCount = 0;
  for (const group of groups) {
    const docs = (await collection
      .find({
        controllerId: group._id,
        kind: 'githubSetup',
        status: 'RUNNING',
      })
      .sort({ updatedAt: -1, createdAt: -1, _id: -1 })
      .toArray()) as Array<{ _id: mongoose.Types.ObjectId }>;
    if (docs.length <= 1) continue;
    const stale = docs.slice(1);
    for (const doc of stale) {
      await collection.updateOne(
        { _id: doc._id },
        {
          $set: {
            status: 'FAILED',
            error: CONFLICT_ERROR,
            'steps.$[s].status': 'FAILED',
          },
        },
        { arrayFilters: [{ 's.status': 'RUNNING' }] },
      );
      collapsedCount += 1;
    }
  }
  if (collapsedCount > 0) {
    log.info(
      { collapsedCount, controllerCount: groups.length },
      'collapsed duplicate running github setup operations',
    );
  }

  await ensureIndex(
    collection,
    GITHUB_RUNNING_INDEX.keys as never,
    GITHUB_RUNNING_INDEX.options as never,
  );
  log.info(
    { collection: GITHUB_RUNNING_INDEX.collection, index: GITHUB_RUNNING_INDEX.options.name },
    'cloud host setup github running index ensured',
  );
}
