import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

export const name = '031-issues-linkage-workspace-label-index';

const log = logger.child({ component: 'migration/031-issues-linkage-workspace-label-index' });

export const LINKAGE_COLLECTION = 'cloud_host_issues_linkages';
export const OLD_INDEX_NAME = 'uniq_cloud_host_issues_linkage_label';
export const NEW_INDEX_NAME = 'uniq_cloud_host_issues_linkage_workspace_label';
export const NEW_INDEX_KEYS = { controllerId: 1, controllerWorkspaceId: 1, labelNameLower: 1 };

type Collection = ReturnType<typeof mongoose.connection.collection>;

/**
 * Issues 联动标签唯一性维度升级（D3）：`(controllerId, labelNameLower)`
 * → `(controllerId, controllerWorkspaceId, labelNameLower)`。
 *
 * 幂等「先建后删」：
 * 1. 先建新唯一索引（存量云主机行 `controllerWorkspaceId` 缺失 = null，MongoDB 视 null 为普通值，
 *    「同云电脑内标签唯一」语义零变化）；
 * 2. 新索引建立成功后再删旧索引；旧索引不存在时跳过（重复执行安全）。
 *
 * 存量不回填；索引替换期间不中断线上唯一性保障。
 */
export async function run(): Promise<void> {
  const linkages = mongoose.connection.collection(LINKAGE_COLLECTION) as Collection;

  await ensureIndex(linkages, NEW_INDEX_KEYS as never, {
    unique: true,
    name: NEW_INDEX_NAME,
  });

  const exists = await listIndexNames(linkages);
  if (exists.has(OLD_INDEX_NAME)) {
    await linkages.dropIndex(OLD_INDEX_NAME);
  }
  log.info('ensured issues linkage workspace label index');
}

async function listIndexNames(collection: Collection): Promise<Set<string>> {
  try {
    const indexes = await collection.indexes();
    return new Set(indexes.map((index) => String(index.name)));
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === 26 || /ns not found|namespace not found/i.test((err as Error).message ?? '')) {
      return new Set();
    }
    throw err;
  }
}
