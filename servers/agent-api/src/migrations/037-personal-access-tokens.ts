import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/037-personal-access-tokens' });

export const name = '037-personal-access-tokens';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * `personalaccesstokens` 索引（与 `models/personal-access-token.ts` 声明一致）。
 *
 * - `{tokenHash}` unique 固定名：鉴权前置点查主键（全局 unique，SHA-256 高熵不可枚举）；
 * - `{userId, createdAt:-1}`：当前用户令牌列表倒序；
 * - `{tenantId}`：租户隔离测试/运维口径。
 *
 * 新集合无存量、无回填；生产 `autoIndex=false` 时由本迁移显式兜底创建。
 */
export const PAT_INDEXES = [
  {
    keys: { tokenHash: 1 },
    options: { name: 'pat_token_hash_unique', unique: true },
  },
  {
    keys: { userId: 1, createdAt: -1 },
    options: { name: 'pat_user_created' },
  },
  {
    keys: { tenantId: 1 },
    options: { name: 'pat_tenant' },
  },
] as const;

export async function createPersonalAccessTokenIndexes(): Promise<void> {
  const collection = mongoose.connection.collection('personalaccesstokens') as Collection;
  for (const entry of PAT_INDEXES) {
    await ensureIndex(collection, entry.keys, entry.options as never);
  }
}

export async function run(): Promise<void> {
  await createPersonalAccessTokenIndexes();
  const collection = mongoose.connection.collection('personalaccesstokens') as Collection;
  const indexes = await collection.indexes().catch(() => []);
  log.info({ indexes: indexes.map((index) => index.name) }, 'migration completed');
}
