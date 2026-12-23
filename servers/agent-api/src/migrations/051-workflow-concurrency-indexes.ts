import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/051-workflow-concurrency-indexes' });

export const name = '051-workflow-concurrency-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const WORKFLOW_INSTANCE_SLOT_INDEX = {
  collection: 'workflowinstances',
  keys: { controllerId: 1, concurrencySlotHeld: 1, deletedAt: 1 },
  options: { name: 'workflow_instance_controller_slot' },
} as const;

export const WORKFLOW_INSTANCE_QUEUE_INDEX = {
  collection: 'workflowinstances',
  keys: { queueControllerId: 1, queueSeq: 1 },
  options: {
    name: 'workflow_instance_controller_queue',
    partialFilterExpression: { queueSeq: { $type: 'number' } },
  },
} as const;

export const WORKFLOW_INSTANCE_CLAIM_EXPIRY_INDEX = {
  collection: 'workflowinstances',
  keys: { queueClaimExpiresAt: 1 },
  options: {
    name: 'workflow_instance_controller_claim_expiry',
    partialFilterExpression: { queueClaimExpiresAt: { $type: 'date' } },
  },
} as const;

export const WORKFLOW_CONCURRENCY_STATE_UNIQUE_INDEX = {
  collection: 'workflowconcurrencystates',
  keys: { controllerId: 1 },
  options: { name: 'workflow_concurrency_state_controller_unique', unique: true },
} as const;

export const WORKFLOW_CONCURRENCY_INDEXES = [
  WORKFLOW_INSTANCE_SLOT_INDEX,
  WORKFLOW_INSTANCE_QUEUE_INDEX,
  WORKFLOW_INSTANCE_CLAIM_EXPIRY_INDEX,
  WORKFLOW_CONCURRENCY_STATE_UNIQUE_INDEX,
] as const;

/** 幂等创建工作流并发调度索引；不修改任何业务文档（存量字段读侧归一）。 */
export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip workflow concurrency indexes');
    return;
  }
  for (const index of WORKFLOW_CONCURRENCY_INDEXES) {
    const collection = db.collection(index.collection) as Collection;
    await ensureIndex(
      collection,
      index.keys as never,
      index.options as never,
    );
    log.info({ collection: index.collection, index: index.options.name }, 'workflow concurrency index ensured');
  }
}
