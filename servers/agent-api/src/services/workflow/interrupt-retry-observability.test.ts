import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findById: vi.fn(),
    updateOne: vi.fn(),
  },
}));
vi.mock('../session.js', () => ({
  SessionCommandFencedError: class SessionCommandFencedError extends Error {},
  sessionService: {
    getSessionStatusRaw: vi.fn(),
    close: vi.fn(),
    resume: vi.fn(),
    addMessage: vi.fn(),
    isControlledStop: vi.fn().mockReturnValue(false),
  },
}));
vi.mock('../todo-service.js', () => ({
  todoService: { createWorkflowInterventionTodo: vi.fn() },
}));
vi.mock('../session-idle-waiter.js', () => ({
  armSessionIdleWaiter: vi.fn(),
  cancelSessionIdleWaiters: vi.fn(),
}));
vi.mock('./node-config.js', () => ({
  loadNodeConfig: vi.fn().mockResolvedValue({ nodeKey: 'n1', requiresWorktree: false, agentConfig: null }),
  initialModeModel: vi.fn().mockReturnValue(undefined),
}));
vi.mock('./engine.js', () => ({
  workflowEngine: {
    transition: vi.fn(),
    transitionFenced: vi.fn(),
    runOutsideTransitionLock: vi.fn((_id: string, task: () => Promise<unknown>) => task()),
  },
}));
vi.mock('./workflow-system-workspace.js', () => ({
  runWithInstanceSystemWorkspace: vi.fn(async (_id: string, fn: () => Promise<unknown>) => fn()),
}));

import { logger as rootLogger } from '../../observability/logger.js';
import { createTestLogger } from '../../observability/testing.js';

const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const { scheduleInterruptionRetry, executeScheduledRetry } = await import('./interrupt-retry.js');
childSpy.mockRestore();

import { WorkflowInstance } from '../../models/workflow-instance.js';
import { sessionService } from '../session.js';
import { armSessionIdleWaiter } from '../session-idle-waiter.js';

const oid = (id: string) => ({ toString: () => id }) as import('mongoose').Types.ObjectId;

function makeInstance(nodeOverrides: Record<string, unknown> = {}) {
  return {
    _id: oid('inst-1'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    workspaceId: oid('ws-1'),
    configuredWorkflowId: oid('cfg-1'),
    name: '实例',
    deletedAt: null,
    nodes: [
      {
        nodeId: 'n1',
        nodeKey: 'n1',
        type: 'AI',
        name: '执行',
        stage: '实现',
        status: 'RUNNING',
        dependsOn: [],
        reworkCount: 0,
        sessionId: 'sess-1',
        retryCount: 0,
        retryPhase: null,
        executionEpoch: 5,
        ...nodeOverrides,
      },
    ],
  };
}

function stubInstance(instance: unknown) {
  const query = { select: () => query, lean: async () => instance };
  vi.mocked(WorkflowInstance.findById).mockReturnValue(query as never);
}

describe('interrupt-retry 可观测性：manual takeover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    testLog.reset();
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1 } as never);
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
  });

  it('T-IR-OBS1: 排期 fence 发现 epoch/session 已被人工接管 → retry-schedule-skipped + retry-abandoned-manual-takeover（含 newExecutionEpoch）', async () => {
    stubInstance(makeInstance({ executionEpoch: 5, sessionId: 'sess-1' }));
    const result = await scheduleInterruptionRetry({
      instanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      trigger: 'ENDED',
      executionEpoch: 2,
    });
    expect(result).toEqual({ status: 'skipped' });
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    expect(testLog.records.find((r) => r.event === 'retry-schedule-skipped')).toMatchObject({
      event: 'retry-schedule-skipped',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      expectedEpoch: 2,
      executionEpoch: 2,
      stage: 'schedule',
      reason: 'epoch_mismatch',
    });
    expect(testLog.records.find((r) => r.event === 'retry-abandoned-manual-takeover')).toMatchObject({
      level: 'info',
      event: 'retry-abandoned-manual-takeover',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 2,
      newExecutionEpoch: 5,
      stage: 'schedule',
      reason: 'epoch_mismatch',
    });
  });

  it('T-IR-OBS2: 管线段 fence 失配 abandon → retry-abandoned-fenced + retry-abandoned-manual-takeover', async () => {
    stubInstance(makeInstance({ executionEpoch: 6, retryPhase: 'RECONNECTING' }));
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' });
    vi.mocked(armSessionIdleWaiter).mockReturnValue({ promise: Promise.resolve('idle'), cancel: vi.fn() } as never);
    // 第一次 loadInstance（claim 后）用 executionEpoch 6；claim CAS 返回 1；
    // 之后 pre-resume fence 期望 ctx.executionEpoch=3（claim 2→3），与实际 6 失配
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValueOnce({ modifiedCount: 1 } as never);
    await executeScheduledRetry('inst-1', 'n1', { executionEpoch: 2, sessionId: 'sess-1' });
    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(testLog.records.find((r) => r.event === 'retry-abandoned-fenced')).toMatchObject({
      event: 'retry-abandoned-fenced',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 3,
      stage: 'pre-resume',
      reason: 'epoch_mismatch',
    });
    expect(testLog.records.find((r) => r.event === 'retry-abandoned-manual-takeover')).toMatchObject({
      event: 'retry-abandoned-manual-takeover',
      workflowInstanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 3,
      newExecutionEpoch: 6,
      stage: 'pipeline',
      reason: 'epoch_mismatch',
    });
  });
});
