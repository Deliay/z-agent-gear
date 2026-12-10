import { Session } from '../models/session.js';

/**
 * 会话内单调状态迁移序号（`session:status` 幂等键源头）。
 *
 * `session:status` 是 Redis Pub/Sub 广播频道，agent-api 多副本会同时收到同一条消息；
 * 若由消费侧各自生成序号，同一状态事件会在不同副本产生不同 `eventId`，击穿 Outbox
 * `eventId` 唯一索引导致重复推送。因此序号必须由**会话状态唯一写方兼发布方**
 * （controller-api）在状态迁移写库时原子分配，并随信封下发（PR #738 评审阻塞 3）。
 *
 * 实现要点：
 * - `$inc` 原子自增：多副本 / 并发发布不重号，不依赖 CAS 返回值；
 * - 文档不存在（已删除）返回 `null`：调用方不携带 `statusSeq`，agent-api 侧跳过入站
 *   （宁漏勿重，实现计划 D2）；
 * - 不新增索引：按 `_id` 主键更新。
 */
export async function nextStatusSeq(sessionId: string): Promise<number | null> {
  if (!sessionId) return null;
  // 单元测试常以最小桩替换 Session（未声明 findOneAndUpdate）：视为无法分配序号，
  // 返回 null 走「缺 statusSeq 跳过入站」路径，避免测试桩形状差异影响状态发布。
  const model = Session as unknown as {
    findOneAndUpdate?: (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options: Record<string, unknown>,
    ) => Promise<unknown>;
  };
  if (typeof model.findOneAndUpdate !== 'function') return null;
  const doc = (await model.findOneAndUpdate(
    { _id: sessionId },
    { $inc: { statusSeq: 1 } },
    { new: true, projection: { statusSeq: 1 } },
  )) as { statusSeq?: unknown } | null;
  const seq = doc?.statusSeq;
  return typeof seq === 'number' && Number.isFinite(seq) ? seq : null;
}
