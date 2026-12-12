import mongoose from 'mongoose';
import { AcpMessage } from '../../models/acp-message.js';

/**
 * 批量读取会话最新 Token 用量（提案 §4.2 / §5.2.1）。
 *
 * 口径：同一会话主会话流（`subagentId=null`，同时匹配显式 null 与字段缺失的存量文档）
 * 中 `_id` 最大的一条 `usage_update` 的 `content.used`。
 *
 * 单次聚合命中 `{sessionId:1,_id:-1}` 部分索引（`content.sessionUpdate='usage_update'`）：
 * 先按会话分组倒序取首条，避免长会话下扫描全部消息或内存排序。
 * 非法 sessionId 忽略；无有效 id 直接返回空 Map（不执行聚合）。
 * 聚合失败向调用方抛出，由请求级 Loader 降级为 null。
 */
export async function latestUsageBySessionIds(sessionIds: string[]): Promise<Map<string, number>> {
  const uniqueIds = [
    ...new Set(
      sessionIds.filter(
        (id): id is string => typeof id === 'string' && mongoose.isValidObjectId(id),
      ),
    ),
  ];
  if (uniqueIds.length === 0) return new Map();

  const objectIds = uniqueIds.map((id) => new mongoose.Types.ObjectId(id));
  const rows = (await AcpMessage.aggregate([
    {
      $match: {
        sessionId: { $in: objectIds },
        'content.sessionUpdate': 'usage_update',
        subagentId: null,
      },
    },
    { $sort: { sessionId: 1, _id: -1 } },
    { $group: { _id: '$sessionId', used: { $first: '$content.used' } } },
  ])) as Array<{ _id: unknown; used?: unknown }>;

  const result = new Map<string, number>();
  for (const row of rows) {
    if (typeof row.used === 'number' && Number.isFinite(row.used)) {
      result.set(String(row._id), row.used);
    }
  }
  return result;
}

export const tokenUsageService = {
  latestUsageBySessionIds,
};
