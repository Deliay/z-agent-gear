import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/049-cloud-host-cloud-storage-query-indexes' });

export const name = '049-cloud-host-cloud-storage-query-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * 云容器/云存储常用查询复合索引（固定名；与 Mongoose 模型声明保持一致）。
 * 仅建立索引，无数据回填/字段变更，可由 ensureIndex 幂等重复执行。
 */
export const CLOUD_HOST_STORAGE_QUERY_INDEXES = [
  {
    collection: 'cloudhosts',
    keys: { resourceWorkspaceId: 1, deletedAt: 1, createdAt: -1 },
    options: { name: 'cloud_host_workspace_deleted_created' },
  },
  {
    collection: 'cloudhosts',
    keys: { status: 1, deletedAt: 1 },
    options: { name: 'cloud_host_status_deleted' },
  },
  {
    collection: 'cloudstorages',
    keys: { status: 1, updatedAt: 1 },
    options: { name: 'cloud_storage_status_updated' },
  },
] as const;

export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip cloud host/storage query indexes');
    return;
  }
  for (const entry of CLOUD_HOST_STORAGE_QUERY_INDEXES) {
    const collection = db.collection(entry.collection) as Collection;
    await ensureIndex(collection, entry.keys as never, entry.options as never);
  }
  log.info(
    { indexCount: CLOUD_HOST_STORAGE_QUERY_INDEXES.length },
    'cloud host/storage query indexes ensured',
  );
}
