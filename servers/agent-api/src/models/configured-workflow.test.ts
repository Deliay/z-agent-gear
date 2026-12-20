import { describe, it, expect } from 'vitest';
import {
  ConfiguredWorkflow,
  WORKFLOW_ISOLATION_PREFERENCES,
  normalizeWorkflowIsolationPreference,
} from './configured-workflow.js';

function baseDoc(overrides: Record<string, unknown> = {}) {
  return new ConfiguredWorkflow({
    userId: '507f1f77bcf86cd799439011',
    tenantId: '507f1f77bcf86cd799439012',
    controllerId: '507f1f77bcf86cd799439013',
    name: '开发流程',
    nodes: [],
    ...overrides,
  });
}

describe('ConfiguredWorkflow.preferredIsolationMode（T-WCIP-MODEL1）', () => {
  it('枚举常量包含 SUB_WORKER_PREFERRED 与 SHARED', () => {
    expect([...WORKFLOW_ISOLATION_PREFERENCES]).toEqual(['SUB_WORKER_PREFERRED', 'SHARED']);
  });

  it('缺省写入默认 SUB_WORKER_PREFERRED', () => {
    const doc = baseDoc();
    expect(doc.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
    expect(doc.validateSync()).toBeUndefined();
  });

  it('显式 SHARED 落库', () => {
    const doc = baseDoc({ preferredIsolationMode: 'SHARED' });
    expect(doc.preferredIsolationMode).toBe('SHARED');
    expect(doc.validateSync()).toBeUndefined();
  });

  it('非法枚举被 Mongoose 校验拒绝', () => {
    const doc = baseDoc({ preferredIsolationMode: 'INVALID_VALUE' });
    const err = doc.validateSync();
    expect(err?.errors.preferredIsolationMode).toBeDefined();
  });

  it('normalizeWorkflowIsolationPreference 对缺失/null/未知归一为 SUB_WORKER_PREFERRED', () => {
    expect(normalizeWorkflowIsolationPreference('SHARED')).toBe('SHARED');
    expect(normalizeWorkflowIsolationPreference('SUB_WORKER_PREFERRED')).toBe('SUB_WORKER_PREFERRED');
    expect(normalizeWorkflowIsolationPreference(undefined)).toBe('SUB_WORKER_PREFERRED');
    expect(normalizeWorkflowIsolationPreference(null)).toBe('SUB_WORKER_PREFERRED');
    expect(normalizeWorkflowIsolationPreference('')).toBe('SUB_WORKER_PREFERRED');
    expect(normalizeWorkflowIsolationPreference('UNKNOWN')).toBe('SUB_WORKER_PREFERRED');
  });
});
