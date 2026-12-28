import { describe, it, expect } from 'vitest';
import {
  advanceExecutionEpoch,
  buildNodeCasElemMatch,
  buildNodeCasFilter,
  epochMatchFilter,
  evaluateNodeFence,
  fenceLogFields,
  normalizeExecutionEpoch,
  normalizeEpochValue,
  nextExecutionEpoch,
  WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH,
  type FenceExpectation,
} from './execution-fence.js';
import type { WorkflowInstanceDoc, WorkflowNodeDoc } from './engine.js';

function node(overrides: Partial<WorkflowNodeDoc> = {}): WorkflowNodeDoc {
  return {
    nodeId: 'n1',
    nodeKey: 'n1',
    type: 'AI',
    name: '节点',
    stage: '阶段',
    status: 'RUNNING',
    dependsOn: [],
    reworkCount: 0,
    sessionId: 'sess-1',
    retryCount: 0,
    retryPhase: null,
    executionEpoch: 0,
    ...overrides,
  };
}

function instance(nodes: WorkflowNodeDoc[], overrides: Partial<WorkflowInstanceDoc> = {}): WorkflowInstanceDoc {
  return {
    _id: { toString: () => 'inst-1' },
    userId: { toString: () => 'user-1' },
    controllerId: { toString: () => 'ctrl-1' },
    workspaceId: { toString: () => 'ws-1' },
    configuredWorkflowId: { toString: () => 'cfg-1' },
    name: '实例',
    nodes,
    currentNodeNames: [],
    blackboard: new Map(),
    blackboardTrash: new Map(),
    blackboardUpdatedAt: new Map(),
    save: async () => undefined,
    ...overrides,
  };
}

describe('execution-fence', () => {
  it('T-FENCE1: normalize 缺失/null/负数/小数/NaN 归一 0，合法非负整数保留', () => {
    expect(WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH).toBe(0);
    expect(normalizeExecutionEpoch({ executionEpoch: 0 })).toBe(0);
    expect(normalizeExecutionEpoch({ executionEpoch: 3 })).toBe(3);
    expect(normalizeExecutionEpoch({ executionEpoch: undefined })).toBe(0);
    expect(normalizeExecutionEpoch({ executionEpoch: null })).toBe(0);
    expect(normalizeExecutionEpoch({ executionEpoch: -1 })).toBe(0);
    expect(normalizeExecutionEpoch({ executionEpoch: 1.5 })).toBe(0);
    expect(normalizeExecutionEpoch({ executionEpoch: Number.NaN })).toBe(0);
    expect(normalizeExecutionEpoch({})).toBe(0);
    expect(normalizeEpochValue('x')).toBe(0);
  });

  it('T-FENCE2: next/advance 单调 +1', () => {
    const n = node({ executionEpoch: 4 });
    expect(nextExecutionEpoch(n)).toBe(5);
    expect(n.executionEpoch).toBe(4);
    expect(advanceExecutionEpoch(n)).toBe(5);
    expect(n.executionEpoch).toBe(5);
    expect(nextExecutionEpoch(node({ executionEpoch: undefined }))).toBe(1);
  });

  it('T-FENCE3: epochMatchFilter(0) 兼容缺失/null，>0 精确匹配', () => {
    expect(epochMatchFilter(0)).toEqual({ $in: [0, null] });
    expect(epochMatchFilter(2)).toBe(2);
    expect(epochMatchFilter(-5)).toEqual({ $in: [0, null] });
  });

  it('T-FENCE4: evaluateNodeFence 六类原因矩阵', () => {
    const expectation: FenceExpectation = {
      executionEpoch: 2,
      sessionId: 'sess-1',
      statuses: ['RUNNING', 'REWORK'],
      retryPhase: 'RECONNECTING',
      retryCount: 1,
    };
    const active = node({ executionEpoch: 2, retryPhase: 'RECONNECTING', retryCount: 1 });

    expect(
      evaluateNodeFence({ instance: null, nodeId: 'n1', expectation }).ok,
    ).toBe(false);
    expect(
      evaluateNodeFence({ instance: null, nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'instance_deleted' });
    expect(
      evaluateNodeFence({ instance: instance([active], { deletedAt: new Date() }), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'instance_deleted' });
    expect(
      evaluateNodeFence({ instance: instance([]), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'node_not_active' });
    expect(
      evaluateNodeFence({ instance: instance([node({ status: 'DONE', executionEpoch: 2 })]), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'node_not_active' });
    expect(
      evaluateNodeFence({ instance: instance([node({ ...active, executionEpoch: 3 })]), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'epoch_mismatch' });
    expect(
      evaluateNodeFence({ instance: instance([node({ ...active, sessionId: 'sess-2' })]), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'session_changed' });
    expect(
      evaluateNodeFence({ instance: instance([node({ ...active, sessionId: null })]), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'session_changed' });
    expect(
      evaluateNodeFence({ instance: instance([node({ ...active, retryPhase: null })]), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'phase_changed' });
    expect(
      evaluateNodeFence({ instance: instance([node({ ...active, retryCount: 2 })]), nodeId: 'n1', expectation }),
    ).toMatchObject({ reason: 'phase_changed' });
    const ok = evaluateNodeFence({ instance: instance([active]), nodeId: 'n1', expectation });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.node).toBe(active);

    // 存量缺失 epoch 按 0 匹配
    expect(
      evaluateNodeFence({
        instance: instance([node({ executionEpoch: undefined })]),
        nodeId: 'n1',
        expectation: { executionEpoch: 0, sessionId: 'sess-1' },
      }).ok,
    ).toBe(true);
  });

  it('T-FENCE5: 条件 filter helper 统一构造且 retryCount=0 兼容缺失/null', () => {
    const elem = buildNodeCasElemMatch('n1', {
      executionEpoch: 0,
      sessionId: null,
      statuses: ['RUNNING', 'REWORK'],
      retryPhase: 'SCHEDULED',
      retryCount: 0,
    });
    expect(elem).toMatchObject({
      nodeId: 'n1',
      executionEpoch: { $in: [0, null] },
      sessionId: null,
      status: { $in: ['RUNNING', 'REWORK'] },
      retryPhase: 'SCHEDULED',
      retryCount: { $in: [0, null] },
    });
    const filter = buildNodeCasFilter('inst-1', 'n1', { executionEpoch: 2, sessionId: 'sess-1' }, { controllerId: 'c1' });
    expect(filter).toMatchObject({
      _id: 'inst-1',
      deletedAt: null,
      controllerId: 'c1',
      nodes: { $elemMatch: { nodeId: 'n1', executionEpoch: 2, sessionId: 'sess-1' } },
    });
  });

  it('T-FENCE6: 日志字段仅白名单', () => {
    const fields = fenceLogFields({
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 2,
      stage: 'schedule',
      reason: 'epoch_mismatch',
      newExecutionEpoch: 3,
      durationMs: 10,
    });
    expect(Object.keys(fields).sort()).toEqual([
      'durationMs',
      'executionEpoch',
      'newExecutionEpoch',
      'nodeId',
      'reason',
      'sessionId',
      'stage',
      'workflowInstanceId',
    ]);
  });
});
