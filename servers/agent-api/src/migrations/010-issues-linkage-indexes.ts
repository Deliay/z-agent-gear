import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'migration/010-issues-linkage-indexes' });

export const name = '010-issues-linkage-indexes';

/**
 * Issues 联动两个新集合的索引显式创建（幂等）。
 *
 * `autoIndex` 关闭的部署下模型索引会静默缺失：
 * - `cloud_host_issues_linkages` 的 `(controllerId, labelNameLower)` 唯一索引是「同云电脑标签唯一」的兜底；
 * - `issue_workflow_triggers` 的 `(controllerId, repoFullName, labelName, issueId)` 唯一索引是触发幂等闸，
 *   缺失会导致同一 Issue 重复触发工作流。
 * 失败不落迁移记录，下次启动重试。
 *
 * 注意：上述两个唯一索引已被后续迁移升级（`031-issues-linkage-workspace-label-index` /
 * `032-issue-trigger-linkage-index`），本迁移**不再创建旧定义索引**——否则失败重试时会把旧索引
 * 重新建回（031/032 已执行被跳过），导致旧唯一约束永久残留。
 */
export async function run(): Promise<void> {
  const linkages = mongoose.connection.collection('cloud_host_issues_linkages');
  await linkages.createIndex({ userId: 1 });
  await linkages.createIndex({ repoFullNames: 1 });

  const triggers = mongoose.connection.collection('issue_workflow_triggers');
  await triggers.createIndex({ controllerId: 1, status: 1 });
  await triggers.createIndex({ status: 1, updatedAt: -1 });

  log.info('ensured issues linkage indexes');
}
