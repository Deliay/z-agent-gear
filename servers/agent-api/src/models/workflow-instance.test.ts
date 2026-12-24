import { describe, it, expect } from 'vitest';
import {
  WORKFLOW_NODE_STATUSES,
  WORKFLOW_NODE_QUEUE_INTENTS,
  WORKFLOW_NODE_QUEUE_TARGET_STATUSES,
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
});
