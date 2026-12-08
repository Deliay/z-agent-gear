import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/036-session-checkpoints' });

export const name = '036-session-checkpoints';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * `sessioncheckpoints` 索引（与 `models/session-checkpoint.ts` 声明一致）。
 *
 * - `{sessionId, turnSeq}` unique：列表/保留排序 + 幂等落库唯一约束
 *   （多副本重复上报/重复消费唯一键冲突忽略，仅首插者二次发布 SSE）；
 * - `{sessionId, turnMessageId}`：按轮次消息关联回写 `AcpMessage.checkpointId`。
 * - 新集合无存量、无回填；生产 `autoIndex=false` 时由本迁移显式兜底创建。
 */
export const SESSION_CHECKPOINT_INDEXES = [
  {
    keys: { sessionId: 1, turnSeq: -1 },
    options: { name: 'session_checkpoint_session_turn_unique', unique: true },
  },
  {
    keys: { sessionId: 1, turnMessageId: 1 },
    options: { name: 'session_checkpoint_session_turn_message' },
  },
] as const;

export async function createSessionCheckpointIndexes(): Promise<void> {
  const collection = mongoose.connection.collection('sessioncheckpoints') as Collection;
  for (const entry of SESSION_CHECKPOINT_INDEXES) {
    await ensureIndex(collection, entry.keys, entry.options as never);
  }
}

export async function run(): Promise<void> {
  await createSessionCheckpointIndexes();
  const collection = mongoose.connection.collection('sessioncheckpoints') as Collection;
  const indexes = await collection.indexes().catch(() => []);
  log.info({ indexes: indexes.map((index) => index.name) }, 'migration completed');
}
