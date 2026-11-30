import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

export const name = '032-issue-trigger-linkage-index';

const log = logger.child({ component: 'migration/032-issue-trigger-linkage-index' });

export const TRIGGER_COLLECTION = 'issue_workflow_triggers';
export const TRIGGER_INDEX_NAME = 'uniq_issue_workflow_trigger';
export const TRIGGER_INDEX_KEYS = {
  controllerId: 1,
  repoFullName: 1,
  labelName: 1,
  issueId: 1,
  linkageId: 1,
};

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * Issues 触发幂等闸升级（#613）：唯一键追加 `linkageId`。
 *
 * 本地控制器允许「同一控制器不同工作区复用同标签名 + 同一仓库」——两条联动配置应各自触发一次；
 * 旧唯一键不含联动配置维度会把第二条静默吞成 ALREADY_TRIGGERED。云电脑因标签唯一性天然一条，语义不变。
 *
 * `ensureIndex` 对「同名不同键」的先删除后重建（幂等），存量行缺失 `linkageId` 视 null 语义；
 * 本迁移仅替换索引，不回填数据。
 */
export async function run(): Promise<void> {
  const triggers = mongoose.connection.collection(TRIGGER_COLLECTION) as Collection;
  await ensureIndex(triggers, TRIGGER_INDEX_KEYS as never, {
    unique: true,
    name: TRIGGER_INDEX_NAME,
  });
  log.info('ensured issue trigger linkage index');
}
