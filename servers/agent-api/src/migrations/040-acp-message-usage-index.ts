import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/040-acp-message-usage-index' });

export const name = '040-acp-message-usage-index';

/** Token 用量聚合索引固定名（生产 autoIndex=false 时由本迁移创建） */
export const ACP_USAGE_INDEX_NAME = 'acp_usage_session_id_desc';

/**
 * `acpmessages` 新增 `{sessionId:1,_id:-1}` 部分索引，仅覆盖
 * `content.sessionUpdate='usage_update'`：
 * - `sessionId` 前缀匹配 `$in`，`_id:-1` 提供会话内倒序取最新用量；
 * - 部分过滤只覆盖用量事件，索引体积远小于全量消息；
 * - `subagentId` 过滤留在查询侧（`subagentId:null` 兼容字段缺失的存量文档），
 *   因此不进入 `partialFilterExpression`。
 *
 * 纯新增索引、无回填；`ensureIndex` 幂等并兼容 Mongoose 默认名同键索引。
 */
export async function run(): Promise<void> {
  const collection = mongoose.connection.collection('acpmessages');
  await ensureIndex(
    collection,
    { sessionId: 1, _id: -1 },
    {
      name: ACP_USAGE_INDEX_NAME,
      partialFilterExpression: { 'content.sessionUpdate': 'usage_update' },
    },
  );
  const indexes = await collection.indexes().catch(() => []);
  log.info(
    { collection: 'acpmessages', indexes: indexes.map((index) => index.name) },
    'collection indexes ensured',
  );
}
