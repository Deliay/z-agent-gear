import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/037-session-handoff' });

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * `sessions.handedOffFromSessionId` 稀疏部分索引（与 `models/session.ts` 声明一致）。
 *
 * - 跨 Harness 会话接力血缘查询（新会话 → 源会话）；
 * - 仅索引非空 ObjectId（显式 null 不入索引），与 `forkedFromSessionId` 同口径；
 * - 新字段默认 null，存量天然兼容，无回填；生产 `autoIndex=false` 时由本迁移兜底。
 */
export const SESSION_HANDOFF_INDEX = {
  keys: { handedOffFromSessionId: 1 },
  options: {
    name: 'session_handoff_source',
    partialFilterExpression: { handedOffFromSessionId: { $type: 'objectId' } },
  },
} as const;

export const name = '037-session-handoff';

export async function createSessionHandoffIndex(): Promise<void> {
  const collection = mongoose.connection.collection('sessions') as Collection;
  await ensureIndex(collection, SESSION_HANDOFF_INDEX.keys, SESSION_HANDOFF_INDEX.options as never);
}

export async function run(): Promise<void> {
  await createSessionHandoffIndex();
  const collection = mongoose.connection.collection('sessions') as Collection;
  const indexes = await collection.indexes().catch(() => []);
  log.info({ indexes: indexes.map((index) => index.name) }, 'migration completed');
}
