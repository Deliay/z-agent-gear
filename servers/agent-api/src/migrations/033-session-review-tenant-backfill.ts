import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'migration/033-session-review-tenant-backfill' });

export const name = '033-session-review-tenant-backfill';

/** 单批扫描行数（按 `_id` 升序游标，避免一次性把集合读入内存）。 */
export const BATCH_SIZE = 500;

type Collection = ReturnType<typeof mongoose.connection.collection>;

export interface SessionReviewTenantBackfillResult {
  /** 扫描的 Review 行数 */
  scanned: number;
  /** 因 `tenantId` 与所属会话不一致而回填的行数 */
  updated: number;
  /** 已一致、无需回填的行数 */
  unchanged: number;
  /** 所属会话不存在（或会话缺 `tenantId`）而无法推导的行数 */
  skipped: number;
}

/**
 * 迁移 033：把 `sessionreviews.tenantId` 对齐到所属 `sessions.tenantId`（幂等可重跑）。
 *
 * 背景：团队工作区下 MCP `review` 创建链路没有请求 ALS 上下文，`applyTenantScope` 曾把
 * `tenantId` 落成 `userId`（个人租户），与 `sessions.tenantId`（团队租户）不一致。本需求把
 * 读口径收紧为「`userId` + 当前租户」后，这些存量 Review 会在团队上下文不可见。
 *
 * 处理范围：仅当 `sessions.tenantId` 存在且与 `sessionreviews.tenantId` 不同才回填；只改
 * `tenantId`，不动 `userId`（归属仍是创建者本人，不放宽可见性）。会话已删除/缺租户的行
 * 无法推导，保持原样并在日志中计数（不猜测）。重复执行时差异行已为 0，天然幂等。
 */
export async function backfillSessionReviewTenants(): Promise<SessionReviewTenantBackfillResult> {
  const reviews = mongoose.connection.collection('sessionreviews') as Collection;
  const sessions = mongoose.connection.collection('sessions') as Collection;
  const result: SessionReviewTenantBackfillResult = { scanned: 0, updated: 0, unchanged: 0, skipped: 0 };

  let lastId: mongoose.Types.ObjectId | null = null;
  for (;;) {
    const batch = await reviews
      .find(
        lastId ? { _id: { $gt: lastId } } : {},
        { projection: { _id: 1, sessionId: 1, tenantId: 1 } },
      )
      .sort({ _id: 1 })
      .limit(BATCH_SIZE)
      .toArray();
    if (batch.length === 0) break;
    lastId = batch[batch.length - 1]._id as mongoose.Types.ObjectId;
    result.scanned += batch.length;

    const sessionIds = [
      ...new Set(
        batch
          .map((review) => String(review.sessionId ?? ''))
          .filter((id) => mongoose.isValidObjectId(id)),
      ),
    ];
    const sessionRows = sessionIds.length
      ? await sessions
          .find(
            { _id: { $in: sessionIds.map((id) => new mongoose.Types.ObjectId(id)) } },
            { projection: { _id: 1, tenantId: 1 } },
          )
          .toArray()
      : [];
    const sessionTenantById = new Map(
      sessionRows
        .filter((session) => session.tenantId)
        .map((session) => [String(session._id), session.tenantId] as const),
    );

    const operations: Array<{
      updateOne: {
        filter: Record<string, unknown>;
        update: { $set: { tenantId: unknown } };
      };
    }> = [];
    for (const review of batch) {
      const sessionTenant = sessionTenantById.get(String(review.sessionId ?? ''));
      if (!sessionTenant) {
        result.skipped += 1;
        continue;
      }
      if (String(review.tenantId) === String(sessionTenant)) {
        result.unchanged += 1;
        continue;
      }
      operations.push({
        updateOne: {
          // CAS 旧值：并发重跑 / 已修好的行不会被二次覆盖
          filter: { _id: review._id, tenantId: review.tenantId ?? null },
          update: { $set: { tenantId: sessionTenant } },
        },
      });
    }

    if (operations.length > 0) {
      const writeResult = await reviews.bulkWrite(operations, { ordered: false });
      result.updated += writeResult.modifiedCount ?? 0;
    }
  }

  return result;
}

export async function run(): Promise<void> {
  const result = await backfillSessionReviewTenants();
  log.info(result, 'session review tenant backfill completed');
}
