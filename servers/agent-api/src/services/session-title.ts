import mongoose from 'mongoose';
import { Session } from '../models/session.js';

/**
 * 批量补齐 `sessionTitle`（查询派生字段，不落库）。
 *
 * 契约 §3.2 增量 2：`homeOverview.sessionReviews` / `sessionReview(id)` / `sessionReviews`
 * 三类查询统一补齐；会话已删除、标题缺失或 `sessionId` 非法时映射 `null`。
 * 单次 `$in` 查询、按 `sessionId` 建映射，避免逐条查询。
 */
export async function enrichSessionTitles<T extends { sessionId?: unknown }>(
  items: T[],
): Promise<Array<T & { sessionTitle: string | null }>> {
  if (items.length === 0) return [];

  const sessionIds = [
    ...new Set(
      items
        .map((item) => String(item.sessionId ?? ''))
        .filter((value) => mongoose.isValidObjectId(value)),
    ),
  ];

  if (sessionIds.length === 0) {
    return items.map((item) => ({ ...item, sessionTitle: null }));
  }

  const sessions = await Session.find({ _id: { $in: sessionIds } })
    .select('title')
    .lean();

  const titleById = new Map(
    sessions.map((session) => {
      const doc = session as unknown as Record<string, unknown>;
      return [String(doc._id), (doc.title as string | null | undefined) ?? null] as const;
    }),
  );

  return items.map((item) => ({
    ...item,
    sessionTitle: titleById.get(String(item.sessionId)) ?? null,
  }));
}
