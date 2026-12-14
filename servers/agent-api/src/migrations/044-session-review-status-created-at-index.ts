import mongoose from 'mongoose';
import { logger as rootLogger } from '../observability/logger.js';

export const name = '044-session-review-status-created-at-index';

const logger = rootLogger.child({ component: 'migration/044-session-review-status-created-at-index' });

const COLLECTION = 'sessionreviews';
const INDEX_NAME = 'session_review_status_created';

/**
 * 会话评审后台兜底扫描索引（提案 §4.1 / 计划 D9）。
 *
 * 扫描窗口为 `{ status: 'PENDING', createdAt < cutoff }`，需要 `{status,createdAt}` 复合索引
 * 支撑跨用户全量查询。只建索引、不回填；幂等创建，失败仅告警不阻塞启动。
 */
export async function run(): Promise<void> {
  try {
    const db = mongoose.connection.db;
    if (!db) {
      logger.warn('mongodb connection not ready, skip session review status/createdAt index');
      return;
    }

    const collection = db.collection(COLLECTION);
    const existing = await collection.indexes().catch(() => [] as Array<{ name?: string }>);
    if (existing.some((index) => index.name === INDEX_NAME)) {
      logger.info({ index: INDEX_NAME }, 'session review status/createdAt index already exists');
      return;
    }

    await collection.createIndex(
      { status: 1, createdAt: 1 },
      { name: INDEX_NAME, background: true },
    );
    logger.info({ collection: COLLECTION, index: INDEX_NAME }, 'session review index created');
  } catch (err) {
    // 迁移失败不阻塞启动：扫描仍可执行（全表扫描），仅性能退化
    logger.error({ err }, 'session review status/createdAt index failed');
  }
}
