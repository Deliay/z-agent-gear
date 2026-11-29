import mongoose from 'mongoose';
import { ensureIndex } from './index-utils.js';

export const name = '030-workgroup-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * C0-工作群组 四集合索引（生产 `autoIndex=false`：唯一/查询索引一律迁移幂等创建）。
 *
 * - `workgroupmembers`：`unique(workgroupId, slug)` + `(workgroupId, state)`
 * - `workgroupmessages`：`unique(workgroupId, slug)` + `(workgroupId, createdAt)`
 * - `workgroupmessagereads`：`unique(messageId, memberSlug)`
 * - `workgroups`：`(tenantId, createdAt)`
 *
 * 仅建索引、无存量数据迁移；重复执行幂等。
 */
export const WORKGROUP_INDEXES = [
  {
    collection: 'workgroups',
    keys: { tenantId: 1, createdAt: -1 },
    options: { name: 'workgroups_tenant_created' },
  },
  {
    collection: 'workgroupmembers',
    keys: { workgroupId: 1, slug: 1 },
    options: { unique: true, name: 'uniq_workgroup_member_slug' },
  },
  {
    collection: 'workgroupmembers',
    keys: { workgroupId: 1, state: 1 },
    options: { name: 'workgroupmembers_group_state' },
  },
  {
    collection: 'workgroupmessages',
    keys: { workgroupId: 1, slug: 1 },
    options: { unique: true, name: 'uniq_workgroup_message_slug' },
  },
  {
    collection: 'workgroupmessages',
    keys: { workgroupId: 1, createdAt: 1 },
    options: { name: 'workgroupmessages_group_created' },
  },
  {
    collection: 'workgroupmessagereads',
    keys: { messageId: 1, memberSlug: 1 },
    options: { unique: true, name: 'uniq_workgroup_message_read' },
  },
] as const;

export async function run(): Promise<void> {
  for (const entry of WORKGROUP_INDEXES) {
    const collection = mongoose.connection.collection(entry.collection) as Collection;
    await ensureIndex(collection, entry.keys as never, entry.options as never);
  }
}
