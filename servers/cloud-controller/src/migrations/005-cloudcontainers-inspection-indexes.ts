import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'migration/005-cloudcontainers-inspection-indexes' });

export const name = '005-cloudcontainers-inspection-indexes';

/**
 * 005-cloudcontainers-inspection-indexes：云容器巡检与归档回调索引（Issue #844）。
 *
 * 只建索引、不改任何业务文档，幂等可重跑（同名同定义重复执行安全）。
 * 索引定义与 `models/cloud-container.ts` 的声明逐字一致。
 */
export async function run(): Promise<void> {
  const collection = mongoose.connection.collection('cloudcontainers');

  await collection.createIndex(
    { hostId: 1, createdAt: -1 },
    { name: 'cloud_container_host_created' },
  );
  await collection.createIndex(
    { status: 1, updatedAt: 1 },
    { name: 'cloud_container_status_updated' },
  );
  await collection.createIndex(
    { storageArchiveStatus: 1, updatedAt: 1 },
    {
      name: 'cloud_container_archive_inflight',
      partialFilterExpression: {
        storageId: { $type: 'string' },
        storageArchiveStatus: { $in: ['pending', 'running'] },
      },
    },
  );
  await collection.createIndex(
    { status: 1, storageArchiveStatus: 1, connectedAt: 1 },
    {
      name: 'cloud_container_archive_start',
      partialFilterExpression: {
        storageId: { $type: 'string' },
        connectedAt: { $type: 'date' },
        storagePvcName: { $type: 'string' },
      },
    },
  );
  await collection.createIndex(
    { status: 1, storageArchiveStatus: 1, storageArchiveCallbackDeliveredAt: 1 },
    {
      name: 'cloud_container_archive_callback',
      partialFilterExpression: {
        storageId: { $type: 'string' },
        storageArchiveStatus: { $in: ['succeeded', 'failed'] },
      },
    },
  );

  log.info(
    {
      event: 'index-ensured',
      indexes: [
        'cloud_container_host_created',
        'cloud_container_status_updated',
        'cloud_container_archive_inflight',
        'cloud_container_archive_start',
        'cloud_container_archive_callback',
      ],
    },
    'ensured inspection indexes on cloudcontainers',
  );
}
