import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/035-session-queued-prompts' });

export const name = '035-session-queued-prompts';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * `sessionqueuedprompts` 索引（与 `models/session-queued-prompt.ts` 声明一致）。
 *
 * - `{sessionId, status, createdAt}`：派发取队首（STEER 优先 + FIFO）与上限计数共用；
 * - 新集合无存量、无回填；成功派发删除、CANCELLED 留审计，无 TTL；
 * - 生产 `autoIndex=false` 时由本迁移显式兜底创建，`ensureIndex` 幂等「先建后用」。
 */
export const SESSION_QUEUED_PROMPT_INDEXES = [
  {
    keys: { sessionId: 1, status: 1, createdAt: 1 },
    options: { name: 'session_queued_prompt_session_status_created' },
  },
] as const;

export async function createSessionQueuedPromptIndexes(): Promise<void> {
  const collection = mongoose.connection.collection('sessionqueuedprompts') as Collection;
  for (const entry of SESSION_QUEUED_PROMPT_INDEXES) {
    await ensureIndex(collection, entry.keys, entry.options as never);
  }
}

export async function run(): Promise<void> {
  await createSessionQueuedPromptIndexes();
  const collection = mongoose.connection.collection('sessionqueuedprompts') as Collection;
  const indexes = await collection.indexes().catch(() => []);
  log.info({ indexes: indexes.map((index) => index.name) }, 'migration completed');
}
