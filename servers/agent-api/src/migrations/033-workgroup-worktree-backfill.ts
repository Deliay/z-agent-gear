import mongoose from 'mongoose';
import { logger as rootLogger } from '../observability/logger.js';

export const name = '033-workgroup-worktree-backfill';

const logger = rootLogger.child({ component: 'migration/033-workgroup-worktree-backfill' });

/**
 * Workgroup 成员 worktree 存量补登记（Issue #648 / 后端方案 §4.2）。
 *
 * 1. `worktreeCleanupState` 缺失/空 → 补 `'NONE'`（过滤后 updateMany，幂等）；
 * 2. `worktreePath` 为空且 `sessionId` 非空的成员：按 sessionId 一次 `$in` 查 `sessions`，
 *    回写 `worktreePath/worktreeBranch`（会话无 worktree 则保持空）；
 * 3. 只新增字段、不改既有非空值，重复执行零变化。
 *
 * 存量 `agentConfig` 不写（缺省 = 继承组配置，PRD 标注「继承」，D-B2）。
 */
export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    logger.warn('mongodb connection not ready, skip workgroup worktree backfill');
    return;
  }
  const members = db.collection('workgroupmembers');

  const stateResult = await members.updateMany(
    {
      $or: [{ worktreeCleanupState: { $exists: false } }, { worktreeCleanupState: null }],
    },
    { $set: { worktreeCleanupState: 'NONE' } },
  );

  const candidates = await members
    .find(
      {
        $and: [
          { $or: [{ worktreePath: { $exists: false } }, { worktreePath: null }] },
          { sessionId: { $ne: null } },
        ],
      },
      { projection: { sessionId: 1 } },
    )
    .toArray();

  let backfilled = 0;
  if (candidates.length > 0) {
    const sessionIds = candidates
      .map((member) => member.sessionId)
      .filter((value): value is NonNullable<typeof value> => Boolean(value));
    const sessions = await db
      .collection('sessions')
      .find(
        { _id: { $in: sessionIds } },
        { projection: { worktreePath: 1, worktreeBranch: 1 } },
      )
      .toArray();
    const sessionById = new Map(sessions.map((session) => [String(session._id), session]));

    const operations = candidates
      .map((member) => {
        const session = sessionById.get(String(member.sessionId));
        if (!session?.worktreePath) return null;
        return {
          updateOne: {
            filter: {
              _id: member._id,
              $or: [{ worktreePath: { $exists: false } }, { worktreePath: null }],
            },
            update: {
              $set: {
                worktreePath: session.worktreePath,
                worktreeBranch: session.worktreeBranch ?? null,
              },
            },
          },
        };
      })
      .filter((operation): operation is NonNullable<typeof operation> => Boolean(operation));

    if (operations.length > 0) {
      const result = await members.bulkWrite(operations, { ordered: false });
      backfilled = result.modifiedCount ?? 0;
    }
  }

  logger.info(
    {
      cleanupStateBackfilled: stateResult.modifiedCount ?? 0,
      candidates: candidates.length,
      worktreeBackfilled: backfilled,
    },
    'workgroup worktree backfill completed',
  );
}
