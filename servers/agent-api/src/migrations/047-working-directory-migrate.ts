import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'migration/047-working-directory-migrate' });

export const name = '047-working-directory-migrate';

const REMAINING_CHECKS: Array<{ collection: string; oldField: string; newField: string }> = [
  { collection: 'sessions', oldField: 'controllerWorkspaceId', newField: 'workingDirectoryId' },
  { collection: 'workflowinstances', oldField: 'workspaceId', newField: 'workingDirectoryId' },
  { collection: 'configuredworkflows', oldField: 'sourceWorkspaceId', newField: 'sourceWorkingDirectoryId' },
  { collection: 'issue_workflow_triggers', oldField: 'workspaceId', newField: 'workingDirectoryId' },
  { collection: 'cloudhosts', oldField: 'workspaceId', newField: 'workingDirectoryId' },
  { collection: 'cloud_host_issues_linkages', oldField: 'controllerWorkspaceId', newField: 'workingDirectoryId' },
  { collection: 'workgroups', oldField: 'controllerWorkspaceId', newField: 'workingDirectoryId' },
];

export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip working directory migrate migration');
    return;
  }

  const members = db.collection('workgroupmembers');
  const before = await members.countDocuments({ kind: { $ne: 'HUMAN' }, worktreeMode: 'WORKSPACE' });
  const result = await members.updateMany(
    { kind: { $ne: 'HUMAN' }, worktreeMode: 'WORKSPACE' },
    { $set: { worktreeMode: 'WORKING_DIRECTORY' } },
  );
  const remainingMode = await members.countDocuments({
    kind: { $ne: 'HUMAN' },
    worktreeMode: 'WORKSPACE',
  });

  const remaining: Record<string, number> = {};
  let hasRemaining = remainingMode > 0;
  for (const check of REMAINING_CHECKS) {
    const count = await db.collection(check.collection).countDocuments({
      [check.oldField]: { $ne: null },
      $or: [{ [check.newField]: { $exists: false } }, { [check.newField]: null }],
    });
    remaining[check.collection] = count;
    if (count > 0) hasRemaining = true;
  }

  const payload = {
    workgroupMembersScanned: before,
    worktreeModeBackfilled: result.modifiedCount ?? 0,
    remainingWorktreeModes: remainingMode,
    remaining,
  };
  if (hasRemaining) {
    log.warn(payload, 'working directory migrate migration completed with remaining items');
  } else {
    log.info(payload, 'working directory migrate migration completed');
  }
}
