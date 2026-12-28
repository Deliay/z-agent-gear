import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findById: vi.fn(),
    findOne: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock('../session-idle-waiter.js', () => ({
  cancelSessionIdleWaiters: vi.fn(),
  armSessionIdleWaiter: vi.fn(),
}));

import { logger as rootLogger } from '../../observability/logger.js';
import { createTestLogger } from '../../observability/testing.js';

const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
import type { WorkflowNodeDoc } from './engine.js';
const { workflowEngine } = await import('./engine.js');
childSpy.mockRestore();

import { WorkflowInstance } from '../../models/workflow-instance.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';

const oid = (id: string) => ({ toString: () => id }) as import('mongoose').Types.ObjectId;

function makeNode(overrides: Partial<WorkflowNodeDoc> = {}): WorkflowNodeDoc {
  return {
    nodeId: 'n1',
    nodeKey: 'n1',
    type: 'AI',
    name: 'N1',
    stage: 'S',
    status: 'RUNNING',
    dependsOn: [],
    reworkCount: 0,
    sessionId: 'sess-old',
    executionEpoch: 0,
    retryCount: 0,
    ...overrides,
  };
}

function makeInstance(nodes: WorkflowNodeDoc[]) {
  return {
    _id: oid('inst-1'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    workspaceId: oid('ws-1'),
    configuredWorkflowId: oid('cfg-1'),
    name: '实例',
    nodes,
    currentNodeNames: [],
    blackboard: new Map<string, string>(),
    blackboardTrash: new Map<string, string>(),
    blackboardUpdatedAt: new Map<string, Date>(),
    save: vi.fn().mockResolvedValue(undefined),
  } as any;
}

describe('WorkflowEngine 可观测性：retry-abandoned-manual-takeover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testLog.reset();
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1, matchedCount: 1 } as never);
    vi.spyOn(workflowConcurrencyScheduler, 'wake').mockImplementation(() => undefined);
    vi.spyOn(workflowConcurrencyScheduler, 'scheduleSiblingDrain').mockImplementation(() => undefined);
    workflowEngine.clearHooks();
    workflowEngine.registerHooks({
      onNodeRestart: async (_inst, node: WorkflowNodeDoc) => {
        node.sessionId = 'sess-new';
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('T-OBS1: 手动重启阶段一成功后输出 info retry-abandoned-manual-takeover（含 newExecutionEpoch）', async () => {
    const instance = makeInstance([makeNode({ status: 'FAILED', executionEpoch: 2, sessionId: 'sess-old' })]);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);

    await workflowEngine.transition('inst-1', 'n1', 'restart', {});

    const record = testLog.records.find((r) => r.event === 'retry-abandoned-manual-takeover');
    expect(record).toBeTruthy();
    expect(record).toMatchObject({
      level: 'info',
      event: 'retry-abandoned-manual-takeover',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-old',
      executionEpoch: 2,
      newExecutionEpoch: 3,
      stage: 'restart-phase1',
      reason: 'manual_restart',
    });
  });

  it('T-OBS2: transitionFenced 因新代次/会话变化失配时同时输出 retry-abandoned-fenced 与 retry-abandoned-manual-takeover', async () => {
    const instance = makeInstance([makeNode({ status: 'RUNNING', executionEpoch: 5, sessionId: 'sess-old' })]);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);

    const result = await workflowEngine.transitionFenced('inst-1', 'n1', 'fail', {
      reason: 'removed',
      source: 'SESSION_START_FAILED',
      expectedEpoch: 2,
      expectedSessionId: 'sess-old',
    });
    expect(result).toEqual({ applied: false, reason: 'epoch_mismatch' });
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();

    const fenced = testLog.records.find((r) => r.event === 'retry-abandoned-fenced');
    expect(fenced).toMatchObject({
      event: 'retry-abandoned-fenced',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-old',
      executionEpoch: 2,
      stage: 'event_fail',
      reason: 'epoch_mismatch',
    });
    const takeover = testLog.records.find((r) => r.event === 'retry-abandoned-manual-takeover');
    expect(takeover).toMatchObject({
      level: 'info',
      event: 'retry-abandoned-manual-takeover',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-old',
      executionEpoch: 2,
      newExecutionEpoch: 5,
      stage: 'event_fail',
      reason: 'epoch_mismatch',
    });
    // 脱敏：不携带会话正文/凭据/消息内容字段
    const serialized = JSON.stringify([fenced, takeover]);
    expect(serialized).not.toMatch(/prompt|content|token|authorization/i);
  });
});
