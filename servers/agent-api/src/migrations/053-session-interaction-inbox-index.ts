import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/053-session-interaction-inbox-index' });

export const name = '053-session-interaction-inbox-index';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const SESSION_INTERACTION_INBOX_INDEX = {
  collection: 'sessioninteractions',
  keys: { tenantId: 1, userId: 1, status: 1, expiresAt: 1 },
  options: { name: 'session_interaction_user_status_expires' },
} as const;

/** 幂等创建 Needs You 收件箱读路径索引；零数据改写、不 drop 既有索引。 */
export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip session interaction inbox index');
    return;
  }
  const collection = db.collection(SESSION_INTERACTION_INBOX_INDEX.collection) as Collection;
  await ensureIndex(
    collection,
    SESSION_INTERACTION_INBOX_INDEX.keys as never,
    SESSION_INTERACTION_INBOX_INDEX.options as never,
  );
  log.info(
    { collection: SESSION_INTERACTION_INBOX_INDEX.collection, index: SESSION_INTERACTION_INBOX_INDEX.options.name },
    'session interaction inbox index ensured',
  );
}
