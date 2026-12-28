import { describe, it, expect } from 'vitest';
import {
  WORKFLOW_NODE_STATUSES,
  WORKFLOW_NODE_QUEUE_INTENTS,
  WORKFLOW_NODE_QUEUE_TARGET_STATUSES,
  WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH,
  WorkflowInstance,
} from './workflow-instance.js';
import { WORKFLOW_CONCURRENCY_STATE_CONTROLLER_UNIQUE_INDEX } from './workflow-concurrency-state.js';

describe('WorkflowInstance concurrency fields, enums and indexes (Issue #882)', () => {
  it('includes QUEUED status and queue intent/target enums', () => {
    expect(WORKFLOW_NODE_STATUSES).toContain('QUEUED');
    expect([...WORKFLOW_NODE_QUEUE_INTENTS]).toEqual(['START', 'REWORK', 'RESUME', 'RESTART']);
    expect([...WORKFLOW_NODE_QUEUE_TARGET_STATUSES]).toEqual(['RUNNING', 'REWORK']);
  });

  it('declares instance slot/queue fields and node queue fields with defaults', () => {
    const paths = WorkflowInstance.schema.paths as Record<string, any>;
    for (const field of [
      'concurrencySlotHeld',
      'concurrencySlotAcquiredAt',
      'queueControllerId',
      'queueSeq',
      'queueQueuedAt',
      'queueClaimedAt',
      'queueClaimExpiresAt',
      'queueClaimToken',
    ]) {
      expect(paths[field]).toBeDefined();
    }
    expect(paths.concurrencySlotHeld.defaultValue).toBe(false);
    const nodeSchema = (WorkflowInstance.schema.path('nodes') as any).schema;
    for (const field of ['queuedAt', 'queueIntent', 'queueTargetStatus', 'queueReworkReason', 'queueReworkFromNodeId']) {
      expect(nodeSchema.path(field)).toBeDefined();
    }
  });

  it('declares the three controller concurrency indexes with exact names/keys/partials', () => {
    const indexes = WorkflowInstance.schema.indexes() as Array<[Record<string, unknown>, Record<string, unknown>]>;
    const byName = new Map(indexes.map(([keys, options]) => [String(options.name), { keys, options }]));
    expect(byName.get('workflow_instance_controller_slot')?.keys).toEqual({
      controllerId: 1,
      concurrencySlotHeld: 1,
      deletedAt: 1,
    });
    expect(byName.get('workflow_instance_controller_queue')?.keys).toEqual({
      queueControllerId: 1,
      queueSeq: 1,
    });
    expect(byName.get('workflow_instance_controller_queue')?.options.partialFilterExpression).toEqual({
      queueSeq: { $type: 'number' },
    });
    expect(byName.get('workflow_instance_controller_claim_expiry')?.keys).toEqual({ queueClaimExpiresAt: 1 });
    expect(byName.get('workflow_instance_controller_claim_expiry')?.options.partialFilterExpression).toEqual({
      queueClaimExpiresAt: { $type: 'date' },
    });
    expect(WORKFLOW_CONCURRENCY_STATE_CONTROLLER_UNIQUE_INDEX.name).toBe(
      'workflow_concurrency_state_controller_unique',
    );
  });

  it('declares node executionEpoch with default 0 and min 0 without new indexes', () => {
    const nodeSchema = (WorkflowInstance.schema.path('nodes') as any).schema;
    const executionEpoch = nodeSchema.path('executionEpoch');
    expect(executionEpoch).toBeDefined();
    expect(executionEpoch.instance).toBe('Number');
    expect(executionEpoch.defaultValue).toBe(0);
    expect(executionEpoch.options.min).toBe(0);
    expect(WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH).toBe(0);

    // 既有中断重试调度 partial 索引保持
    const indexes = WorkflowInstance.schema.indexes() as Array<[Record<string, unknown>, Record<string, unknown>]>;
    const nextRetryIndex = indexes.find(([keys]) => {
      return Object.keys(keys).length === 1 && keys['nodes.nextRetryAt'] === 1;
    });
    expect(nextRetryIndex?.[1].partialFilterExpression).toEqual({
      'nodes.nextRetryAt': { $exists: true },
    });
    // 无新增索引、无包含 executionEpoch 的索引
    expect(indexes).toHaveLength(19);
    expect(indexes.some(([keys]) => JSON.stringify(keys).includes('executionEpoch'))).toBe(false);
  });
});
