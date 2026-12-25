import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/052-automation-indexes' });

export const name = '052-automation-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const AUTOMATION_TRIGGER_WORKSPACE_LIST_INDEX = {
  collection: 'automationtriggers',
  keys: { tenantId: 1, workspaceId: 1, deletedAt: 1, createdAt: -1 },
  options: { name: 'idx_automation_triggers_workspace_list' },
} as const;

export const AUTOMATION_TRIGGER_CRON_DUE_INDEX = {
  collection: 'automationtriggers',
  keys: { kind: 1, enabled: 1, nextRunAt: 1 },
  options: {
    name: 'idx_automation_triggers_cron_due',
    partialFilterExpression: { kind: 'CRON', enabled: true, deletedAt: null },
  },
} as const;

export const AUTOMATION_RUN_TRIGGER_PAGE_INDEX = {
  collection: 'automationruns',
  keys: { tenantId: 1, workspaceId: 1, triggerId: 1, createdAt: -1, _id: -1 },
  options: { name: 'idx_automation_runs_trigger_page' },
} as const;

export const AUTOMATION_RUN_TTL_INDEX = {
  collection: 'automationruns',
  keys: { createdAt: 1 },
  options: { name: 'idx_automation_runs_ttl', expireAfterSeconds: 2_592_000 },
} as const;

export const AUTOMATION_INDEXES = [
  AUTOMATION_TRIGGER_WORKSPACE_LIST_INDEX,
  AUTOMATION_TRIGGER_CRON_DUE_INDEX,
  AUTOMATION_RUN_TRIGGER_PAGE_INDEX,
  AUTOMATION_RUN_TTL_INDEX,
] as const;

/** 幂等创建自动化触发器与执行记录索引；不修改任何业务文档。 */
export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip automation indexes');
    return;
  }
  for (const index of AUTOMATION_INDEXES) {
    const collection = db.collection(index.collection) as Collection;
    await ensureIndex(collection, index.keys as never, index.options as never);
    log.info({ collection: index.collection, index: index.options.name }, 'automation index ensured');
  }
}
