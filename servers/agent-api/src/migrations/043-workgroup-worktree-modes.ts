import mongoose from 'mongoose';
import { logger as rootLogger } from '../observability/logger.js';

export const name = '043-workgroup-worktree-modes';

const logger = rootLogger.child({ component: 'migration/043-workgroup-worktree-modes' });

/** 缺失字段判据（`$exists:false` 或 `null`） */
const MISSING = { $exists: false } as const;

function missingField(field: string) {
  return { $or: [{ [field]: MISSING }, { [field]: null }] };
}

/**
 * Workgroup Worktree 三态存量回填（Issue #760 / 提案 §4.1；计划 D17）。
 *
 * 1. `workgroups.worktreeMode` 缺失 → `agentConfig.initNewWorktree === false ? NONE : PER_MEMBER`，
 *    并把 `agentConfig.initNewWorktree` 置为兼容镜像（`worktreeMode === PER_MEMBER`）；
 * 2. `workgroupmembers.worktreeMode` 缺失 → `INHERIT`（HUMAN 跳过）；
 * 3. `workgroupmembers.worktreeScope` 缺失 → `worktreeBranch ? MEMBER_ISOLATED : worktreePath ? GROUP_SHARED : null`（HUMAN 跳过）；
 * 4. 只补缺失字段，按缺失过滤，重复执行零变化；失败仅告警不阻塞启动。
 */
export async function run(): Promise<void> {
  try {
    const db = mongoose.connection.db;
    if (!db) {
      logger.warn('mongodb connection not ready, skip workgroup worktree modes backfill');
      return;
    }

    const groups = db.collection('workgroups');
    const legacyGroups = await groups
      .find(missingField('worktreeMode'), { projection: { agentConfig: 1 } })
      .toArray();

    let groupModeBackfilled = 0;
    if (legacyGroups.length > 0) {
      const operations = legacyGroups.map((group) => {
        const initNewWorktree = (group.agentConfig as { initNewWorktree?: boolean } | undefined)
          ?.initNewWorktree;
        const worktreeMode = initNewWorktree === false ? 'NONE' : 'PER_MEMBER';
        return {
          updateOne: {
            filter: { _id: group._id, ...missingField('worktreeMode') },
            update: {
              $set: {
                worktreeMode,
                'agentConfig.initNewWorktree': worktreeMode === 'PER_MEMBER',
              },
            },
          },
        };
      });
      const result = await groups.bulkWrite(operations, { ordered: false });
      groupModeBackfilled = result.modifiedCount ?? 0;
    }

    const members = db.collection('workgroupmembers');
    const legacyMembers = await members
      .find(
        {
          kind: { $ne: 'HUMAN' },
          $or: [missingField('worktreeMode'), missingField('worktreeScope')],
        },
        { projection: { worktreeMode: 1, worktreeScope: 1, worktreeBranch: 1, worktreePath: 1 } },
      )
      .toArray();

    let memberModeBackfilled = 0;
    let memberScopeBackfilled = 0;
    if (legacyMembers.length > 0) {
      const operations: Record<string, unknown>[] = [];
      for (const member of legacyMembers) {
        const set: Record<string, unknown> = {};
        const modeMissing = member.worktreeMode === undefined || member.worktreeMode === null;
        const scopeMissing = member.worktreeScope === undefined || member.worktreeScope === null;
        if (modeMissing) set.worktreeMode = 'INHERIT';
        if (scopeMissing) {
          set.worktreeScope = member.worktreeBranch
            ? 'MEMBER_ISOLATED'
            : member.worktreePath
              ? 'GROUP_SHARED'
              : null;
        }
        if (Object.keys(set).length === 0) continue;
        const filter: Record<string, unknown> = { _id: member._id };
        if (modeMissing && scopeMissing) {
          filter.$and = [missingField('worktreeMode'), missingField('worktreeScope')];
        } else if (modeMissing) {
          Object.assign(filter, missingField('worktreeMode'));
        } else {
          Object.assign(filter, missingField('worktreeScope'));
        }
        operations.push({ updateOne: { filter, update: { $set: set } } });
        if (modeMissing) memberModeBackfilled += 1;
        if (scopeMissing) memberScopeBackfilled += 1;
      }
      if (operations.length > 0) {
        await members.bulkWrite(operations as never[], { ordered: false });
      }
    }

    logger.info(
      {
        groups: legacyGroups.length,
        groupModeBackfilled,
        members: legacyMembers.length,
        memberModeBackfilled,
        memberScopeBackfilled,
      },
      'workgroup worktree modes backfill completed',
    );
  } catch (err) {
    // 迁移失败不阻塞启动：旧数据仍可由派生函数解释（代码 > 契约 > 文档）
    logger.error({ err }, 'workgroup worktree modes backfill failed');
  }
}
