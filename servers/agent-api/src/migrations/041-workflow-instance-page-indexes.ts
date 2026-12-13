import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/041-workflow-instance-page-indexes' });

export const name = '041-workflow-instance-page-indexes';

/**
 * `workflowinstances` 游标分页索引（Issue #774 返工）。
 *
 * 列表按 `(createdAt DESC, _id DESC)` 稳定排序；索引必须包含 `_id: -1` 尾部键，
 * 否则 Mongo 会全量扫描 + 内存 SORT（5000 条实测 totalDocsExamined=5000）。
 *
 * 覆盖两种归属口径：
 * - 无请求工作区上下文（引擎/内部/单测）：`userId` 前缀；
 * - 有请求工作区上下文（真实用户请求，workspace-scope 注入 `resourceWorkspaceId`）：
 *   `resourceWorkspaceId` 前缀。
 *
 * 每种口径覆盖三类筛选：
 * - 全量/归档首页：`archivedAt` 等值（活跃）或 partial `archivedAt:{$type:'date'}`（归档 true）；
 * - 项目工作区：`workspaceId`；
 * - 控制器：`controllerId + archivedAt`（活跃）。
 *
 * 归档 true 使用 partial 索引（只包含已归档文档），查询侧用 `$type:'date'` 命中，
 * 排序仍由索引覆盖；归档 + 项目工作区/控制器筛选使用归档 partial 索引做残余过滤，
 * 这是索引数量与扫描范围的显式权衡。
 */
export const WORKFLOW_INSTANCE_PAGE_INDEXES = [
  {
    keys: { tenantId: 1, userId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_user_active_created_id' },
  },
  {
    keys: { tenantId: 1, userId: 1, workspaceId: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_user_workspace_created_id' },
  },
  {
    keys: { tenantId: 1, userId: 1, controllerId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_user_controller_active_created_id' },
  },
  {
    keys: { tenantId: 1, userId: 1, createdAt: -1, _id: -1 },
    options: {
      name: 'workflow_instance_user_archived_created_id',
      partialFilterExpression: { archivedAt: { $type: 'date' } },
    },
  },
  {
    keys: { resourceWorkspaceId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_resource_active_created_id' },
  },
  {
    keys: { resourceWorkspaceId: 1, workspaceId: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_resource_workspace_created_id' },
  },
  {
    keys: { resourceWorkspaceId: 1, controllerId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
    options: { name: 'workflow_instance_resource_controller_active_created_id' },
  },
  {
    keys: { resourceWorkspaceId: 1, createdAt: -1, _id: -1 },
    options: {
      name: 'workflow_instance_resource_archived_created_id',
      partialFilterExpression: { archivedAt: { $type: 'date' } },
    },
  },
] as const;

export async function run(): Promise<void> {
  const collection = mongoose.connection.collection('workflowinstances');
  for (const entry of WORKFLOW_INSTANCE_PAGE_INDEXES) {
    await ensureIndex(collection, entry.keys, entry.options as never);
  }
  const indexes = await collection.indexes().catch(() => []);
  log.info(
    {
      collection: 'workflowinstances',
      indexes: indexes.map((index) => index.name),
    },
    'collection indexes ensured',
  );
}
