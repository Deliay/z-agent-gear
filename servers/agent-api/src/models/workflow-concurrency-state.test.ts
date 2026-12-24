import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  WORKFLOW_CONCURRENCY_STATE_CONTROLLER_UNIQUE_INDEX,
  WorkflowConcurrencyState,
} from './workflow-concurrency-state.js';

describe('WorkflowConcurrencyState model (Issue #882)', () => {
  it('maps to workflowconcurrencystates with default nextQueueSeq=0 and required controllerId', () => {
    expect(WorkflowConcurrencyState.collection.collectionName).toBe('workflowconcurrencystates');
    const paths = WorkflowConcurrencyState.schema.paths as Record<string, any>;
    expect(paths.controllerId.options.required).toBe(true);
    expect(paths.nextQueueSeq.defaultValue).toBe(0);
    expect(WorkflowConcurrencyState.schema.get('timestamps')).toBe(true);
  });

  it('declares the unique controller index with fixed name', () => {
    const indexes = WorkflowConcurrencyState.schema.indexes() as Array<
      [Record<string, unknown>, Record<string, unknown>]
    >;
    const index = indexes.find(
      ([, options]) => options.name === 'workflow_concurrency_state_controller_unique',
    );
    expect(index).toBeDefined();
    expect(index?.[0]).toEqual({ controllerId: 1 });
    expect(index?.[1]).toMatchObject({ unique: true });
    expect(WORKFLOW_CONCURRENCY_STATE_CONTROLLER_UNIQUE_INDEX.name).toBe(
      'workflow_concurrency_state_controller_unique',
    );
  });
});
