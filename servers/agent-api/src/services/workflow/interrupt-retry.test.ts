import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findById: vi.fn(),
    findOne: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock('../session.js', () => {
  class SessionCommandFencedError extends Error {
    reason: string;
    fenceMode: string;
    constructor(reason: string, fenceMode: string, message = 'session is ended') {
      super(message);
      this.name = 'SessionCommandFencedError';
      this.reason = reason;
      this.fenceMode = fenceMode;
    }
  }
  return {
    SessionCommandFencedError,
    sessionService: {
      getSessionStatusRaw: vi.fn(),
      close: vi.fn(),
      resume: vi.fn(),
      addMessage: vi.fn(),
      isControlledStop: vi.fn().mockReturnValue(false),
    },
  };
});

vi.mock('../todo-service.js', () => ({
  todoService: {
    createWorkflowInterventionTodo: vi.fn(),
  },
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
    transition: vi.fn().mockResolvedValue({}),
    transitionFenced: vi.fn().mockResolvedValue({ applied: true, node: {} }),
    runOutsideTransitionLock: vi.fn((_id: string, task: () => Promise<unknown>) => task()),
  },
}));

vi.mock('./workflow-system-workspace.js', () => ({
  runWithInstanceSystemWorkspace: vi.fn(async (_id: string, fn: () => Promise<unknown>) => fn()),
}));

import {
  interruptRetryDelayMs,
  scheduleInterruptionRetry,
  executeScheduledRetry,
  exhaustInterruptionRetry,
  cancelInterruptionRetry,
  INTERRUPT_RETRY_MAX,
} from './interrupt-retry.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { SessionCommandFencedError, sessionService } from '../session.js';
import { todoService } from '../todo-service.js';
import { armSessionIdleWaiter, cancelSessionIdleWaiters } from '../session-idle-waiter.js';
import { workflowEngine } from './engine.js';
import { runWithInstanceSystemWorkspace } from './workflow-system-workspace.js';
import { nodeSessionGate } from './node-session-gate.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

const INSTANCE_ID = '507f1f77bcf86cd799439011';
const NODE_ID = 'n1';
const SESSION_ID = 'sess-1';

function makeNode(overrides: Record<string, unknown> = {}) {
  return {
    nodeId: NODE_ID,
    nodeKey: 'n1',
    type: 'AI',
    name: '执行',
    stage: '实现',
    status: 'RUNNING',
    dependsOn: [],
    reworkCount: 0,
    sessionId: SESSION_ID,
    retryCount: 0,
    nextRetryAt: null,
    retryPhase: null,
    retryDeadlineAt: null,
    retryTrigger: null,
    executionEpoch: 0,
    ...overrides,
  };
}

function makeInstance(nodeOverrides: Record<string, unknown> = {}, instanceOverrides: Record<string, unknown> = {}) {
  const instance: Record<string, unknown> = {
    _id: oid(INSTANCE_ID),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    workspaceId: oid('ws-1'),
    configuredWorkflowId: oid('cfg-1'),
    name: '测试实例',
    deletedAt: null,
    nodes: [makeNode(nodeOverrides)],
    ...instanceOverrides,
  };
  return instance;
}

function instanceQuery(instance: Record<string, unknown> | null) {
  const query = {
    select: () => query,
    lean: async () => instance,
  };
  return query as never;
}

function stubInstance(instance: Record<string, unknown> | null): void {
  vi.mocked(WorkflowInstance.findById).mockImplementation((() => instanceQuery(instance)) as never);
}

function stubClaim(modifiedCount = 1): void {
  vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount } as never);
}

function argAt(mock: unknown, callIndex: number, argIndex: number): unknown {
  const calls = (mock as { mock: { calls: unknown[][] } }).mock.calls;
  return calls[callIndex][argIndex];
}

function updateSet(callIndex: number): Record<string, unknown> {
  return (argAt(WorkflowInstance.updateOne, callIndex, 1) as { $set: Record<string, unknown> }).$set;
}

describe('interruptRetryDelayMs', () => {
  it('T-RETRY1: 0/1/2/4/8/16/30/30/30/30 分钟，越界收敛', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(interruptRetryDelayMs)).toEqual([
      0,
      60_000,
      120_000,
      240_000,
      480_000,
      960_000,
      1_800_000,
      1_800_000,
      1_800_000,
      1_800_000,
    ]);
    expect(interruptRetryDelayMs(0)).toBe(0);
    expect(interruptRetryDelayMs(-3)).toBe(0);
    expect(interruptRetryDelayMs(99)).toBe(1_800_000);
    expect(interruptRetryDelayMs(Number.NaN)).toBe(0);
  });
});

describe('scheduleInterruptionRetry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(workflowEngine.runOutsideTransitionLock).mockImplementation(((_id: string, task: () => Promise<unknown>) => task()) as never);
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
  });

  it('T-RETRY2: 首次中断 → retryCount=1、epoch+1、立即执行携带新 epoch', async () => {
    stubInstance(makeInstance());
    stubClaim(1);

    const result = await scheduleInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      trigger: 'ENDED',
      executionEpoch: 0,
    });

    expect(result).toEqual({ status: 'scheduled', executionEpoch: 1 });
    const set = updateSet(0);
    expect(set['nodes.$.retryCount']).toBe(1);
    expect(set['nodes.$.retryPhase']).toBe('SCHEDULED');
    expect(set['nodes.$.retryTrigger']).toBe('ENDED');
    expect(set['nodes.$.executionEpoch']).toBe(1);
    const filter = argAt(WorkflowInstance.updateOne, 0, 0) as {
      nodes: { $elemMatch: Record<string, unknown> };
    };
    expect(filter.nodes.$elemMatch.executionEpoch).toEqual({ $in: [0, null] });
    expect(workflowEngine.runOutsideTransitionLock).toHaveBeenCalledWith(INSTANCE_ID, expect.any(Function));
    expect(runWithInstanceSystemWorkspace).toHaveBeenCalledWith(INSTANCE_ID, expect.any(Function));
  });

  it('T-RETRY3: 第 2 次中断 → retryCount=2、约 1 分钟后执行、不立即执行', async () => {
    stubInstance(makeInstance({ retryCount: 1, executionEpoch: 4 }));
    stubClaim(1);
    const before = Date.now();
    const result = await scheduleInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      trigger: 'IDLED',
      executionEpoch: 4,
    });
    expect(result).toEqual({ status: 'scheduled', executionEpoch: 5 });
    const set = updateSet(0);
    expect(set['nodes.$.retryCount']).toBe(2);
    expect(set['nodes.$.executionEpoch']).toBe(5);
    expect((set['nodes.$.nextRetryAt'] as Date).getTime()).toBeGreaterThanOrEqual(before + 60_000);
    expect(workflowEngine.runOutsideTransitionLock).not.toHaveBeenCalled();
  });

  it('T-RETRY4: 已在 RECONNECTING 时再排期（expectedPhase=null）→ fence skipped 零写', async () => {
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1 }));
    const result = await scheduleInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      trigger: 'ENDED',
      executionEpoch: 0,
    });
    expect(result).toEqual({ status: 'skipped' });
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    expect(workflowEngine.runOutsideTransitionLock).not.toHaveBeenCalled();
  });

  it('T-RETRY4b: CAS 不命中 → skipped（filter 含 retryCount 快照与 epoch）', async () => {
    stubInstance(makeInstance({ retryCount: 1, executionEpoch: 2 }));
    stubClaim(0);
    const result = await scheduleInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      trigger: 'ENDED',
      executionEpoch: 2,
    });
    expect(result).toEqual({ status: 'skipped' });
    const filter = argAt(WorkflowInstance.updateOne, 0, 0) as {
      nodes: { $elemMatch: Record<string, unknown> };
    };
    expect(filter.nodes.$elemMatch).toMatchObject({ retryPhase: null, retryCount: 1, executionEpoch: 2 });
  });

  it('T-RETRY5: retryCount=9 排到第 10 次；retryCount=10 走 transitionFenced + 仅生效后建待办', async () => {
    stubInstance(makeInstance({ retryCount: 9 }));
    stubClaim(1);
    await scheduleInterruptionRetry({ instanceId: INSTANCE_ID, nodeId: NODE_ID, sessionId: SESSION_ID, trigger: 'ENDED', executionEpoch: 0 });
    expect(updateSet(0)['nodes.$.retryCount']).toBe(INTERRUPT_RETRY_MAX);

    vi.clearAllMocks();
    stubInstance(makeInstance({ retryCount: INTERRUPT_RETRY_MAX }));
    const result = await scheduleInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      trigger: 'ENDED',
      executionEpoch: 0,
    });
    expect(result).toEqual({ status: 'exhausted' });
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    expect(workflowEngine.transitionFenced).toHaveBeenCalledWith(
      INSTANCE_ID,
      NODE_ID,
      'retryExhausted',
      expect.objectContaining({
        reason: expect.stringContaining('10 次'),
        expectedEpoch: 0,
        expectedSessionId: SESSION_ID,
      }),
    );
    expect(todoService.createWorkflowInterventionTodo).toHaveBeenCalledWith(
      expect.objectContaining({ instanceId: INSTANCE_ID, nodeId: NODE_ID, sessionId: SESSION_ID }),
    );
  });

  it('T-RETRY5c: retryExhausted 被 fence 拒绝 → abandoned 且不建待办', async () => {
    stubInstance(makeInstance({ retryCount: INTERRUPT_RETRY_MAX }));
    vi.mocked(workflowEngine.transitionFenced).mockResolvedValueOnce({ applied: false, reason: 'epoch_mismatch' });
    const result = await scheduleInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      trigger: 'ENDED',
      executionEpoch: 0,
    });
    expect(result).toEqual({ status: 'abandoned' });
    expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();
  });

  it('T-RETRY5b: 节点已非活跃/会话变更/实例删除/epoch 失配 → skipped 零写', async () => {
    stubInstance(makeInstance({ status: 'DONE' }));
    expect(await scheduleInterruptionRetry({ instanceId: INSTANCE_ID, nodeId: NODE_ID, sessionId: SESSION_ID, trigger: 'ENDED', executionEpoch: 0 })).toEqual({ status: 'skipped' });

    stubInstance(makeInstance({ sessionId: 'other-session' }));
    expect(await scheduleInterruptionRetry({ instanceId: INSTANCE_ID, nodeId: NODE_ID, sessionId: SESSION_ID, trigger: 'ENDED', executionEpoch: 0 })).toEqual({ status: 'skipped' });

    stubInstance(makeInstance({}, { deletedAt: new Date() }));
    expect(await scheduleInterruptionRetry({ instanceId: INSTANCE_ID, nodeId: NODE_ID, sessionId: SESSION_ID, trigger: 'ENDED', executionEpoch: 0 })).toEqual({ status: 'skipped' });

    stubInstance(makeInstance({ executionEpoch: 2 }));
    expect(await scheduleInterruptionRetry({ instanceId: INSTANCE_ID, nodeId: NODE_ID, sessionId: SESSION_ID, trigger: 'ENDED', executionEpoch: 1 })).toEqual({ status: 'skipped' });
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });
});

describe('executeScheduledRetry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' });
    vi.mocked(sessionService.addMessage).mockResolvedValue({});
    vi.mocked(armSessionIdleWaiter).mockReturnValue({ promise: Promise.resolve('idle'), cancel: vi.fn() });
    vi.mocked(workflowEngine.runOutsideTransitionLock).mockImplementation(((_id: string, task: () => Promise<unknown>) => task()) as never);
    vi.mocked(workflowEngine.transitionFenced).mockResolvedValue({ applied: true, node: {} } as never);
  });

  it('T-RETRY6: 正常路径：占位推进 epoch → close → resume(fence) → 等 idle → addMessage(fence) → 清理推进 epoch', async () => {
    const instance = makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, retryTrigger: 'ENDED', nextRetryAt: new Date(), executionEpoch: 2 });
    stubInstance(instance);
    stubClaim(1);

    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });

    expect(WorkflowInstance.updateOne).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ nodes: { $elemMatch: expect.objectContaining({ retryPhase: 'SCHEDULED', executionEpoch: 1 }) } }),
      expect.objectContaining({ $set: expect.objectContaining({ 'nodes.$.retryPhase': 'RECONNECTING', 'nodes.$.executionEpoch': 2 }) }),
    );
    expect(sessionService.close).toHaveBeenCalledWith(
      SESSION_ID,
      'user-1',
      expect.objectContaining({
        suppressFallback: true,
        reason: 'workflow_interruption_retry',
        fence: expect.objectContaining({ mode: 'active-retry', executionEpoch: 2 }),
      }),
    );
    expect(armSessionIdleWaiter).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      executionEpoch: 2,
      timeoutMs: 5 * 60_000,
    });
    expect(sessionService.resume).toHaveBeenCalledWith(
      SESSION_ID,
      'user-1',
      undefined,
      undefined,
      { fence: expect.objectContaining({ mode: 'active-retry', executionEpoch: 2 }) },
    );
    expect(sessionService.addMessage).toHaveBeenCalledWith(
      SESSION_ID,
      expect.objectContaining({ direction: 'input', type: 'text' }),
      undefined,
      { fence: expect.objectContaining({ mode: 'active-retry', executionEpoch: 2, requireRetryPhase: 'RECONNECTING' }) },
    );
    expect(String((vi.mocked(sessionService.addMessage).mock.calls[0][1] as { content: string }).content)).toContain('工作流');
    const closeOrder = vi.mocked(sessionService.close).mock.invocationCallOrder[0];
    const resumeOrder = vi.mocked(sessionService.resume).mock.invocationCallOrder[0];
    const msgOrder = vi.mocked(sessionService.addMessage).mock.invocationCallOrder[0];
    expect(closeOrder).toBeLessThan(resumeOrder);
    expect(resumeOrder).toBeLessThan(msgOrder);
    const lastCall = vi.mocked(WorkflowInstance.updateOne).mock.calls.at(-1)!;
    expect(lastCall[1]).toEqual({
      $set: {
        'nodes.$.retryPhase': null,
        'nodes.$.nextRetryAt': null,
        'nodes.$.retryDeadlineAt': null,
        'nodes.$.retryTrigger': null,
        'nodes.$.executionEpoch': 3,
      },
    });
  });

  it('T-RETRY15: 受控关闭抑制中 → 不 close/resume/addMessage，按当前代次取消排期并释放等待器', async () => {
    vi.mocked(sessionService.isControlledStop).mockReturnValue(true);
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, retryTrigger: 'ENDED', executionEpoch: 2 }));
    stubClaim(1);

    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: SESSION_ID, executionEpoch: 2 });
    expect(WorkflowInstance.updateOne).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        _id: INSTANCE_ID,
        nodes: { $elemMatch: expect.objectContaining({ nodeId: NODE_ID, sessionId: SESSION_ID, executionEpoch: 2 }) },
      }),
      {
        $set: expect.objectContaining({
          'nodes.$.retryCount': 0,
          'nodes.$.retryPhase': null,
          'nodes.$.executionEpoch': 3,
        }),
      },
    );
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
  });

  it('T-RETRY7: 会话已 ended → 跳过 close，直接 resume（IDLED 触发 IDLE_NUDGE）', async () => {
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('ended');
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, retryTrigger: 'IDLED', executionEpoch: 2 }));
    stubClaim(1);

    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.resume).toHaveBeenCalled();
    expect(String((vi.mocked(sessionService.addMessage).mock.calls[0][1] as { content: string }).content)).toContain('本轮执行已停止');
  });

  it('T-RETRY8: resume.success=false → 从 RECONNECTING 重排（epoch 原子推进）', async () => {
    vi.mocked(sessionService.resume).mockResolvedValue({ success: false, status: 'ended', error: 'ACP_RESUME_FAILED' });
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, executionEpoch: 2 }));
    stubClaim(1);

    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });

    expect(sessionService.addMessage).not.toHaveBeenCalled();
    const reschedule = updateSet(1);
    expect(reschedule['nodes.$.retryCount']).toBe(2);
    expect(reschedule['nodes.$.retryPhase']).toBe('SCHEDULED');
    expect(reschedule['nodes.$.executionEpoch']).toBe(3);
  });

  it('T-RETRY9: 等待空闲 failed/timeout → 重排；cancelled → abandon 不写不重排', async () => {
    vi.mocked(armSessionIdleWaiter).mockReturnValue({ promise: Promise.resolve('failed'), cancel: vi.fn() });
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 3, executionEpoch: 2 }));
    stubClaim(1);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect((argAt(WorkflowInstance.updateOne, 1, 1) as { $set: Record<string, unknown> }).$set['nodes.$.retryCount']).toBe(4);

    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' });
    vi.mocked(armSessionIdleWaiter).mockReturnValue({ promise: Promise.resolve('cancelled'), cancel: vi.fn() });
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, executionEpoch: 2 }));
    stubClaim(1);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: SESSION_ID, executionEpoch: 2 });
  });

  it('T-RETRY10: 恢复前检查失配（status DONE / session 变更 / epoch 失配）→ 不 close/resume/addMessage、不重排', async () => {
    for (const freshOverrides of [
      { status: 'DONE' },
      { sessionId: 'sess-new' },
      { executionEpoch: 5 },
    ]) {
      vi.clearAllMocks();
      vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
      const scheduled = makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, executionEpoch: 2 });
      const fresh = makeInstance({ retryPhase: 'RECONNECTING', executionEpoch: 2, ...freshOverrides });
      const list = [scheduled, fresh];
      vi.mocked(WorkflowInstance.findById).mockImplementation((() => {
        const next = list.length > 1 ? list.shift() : fresh;
        return instanceQuery(next!) as never;
      }) as never);
      stubClaim(1);

      await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });

      expect(sessionService.close).not.toHaveBeenCalled();
      expect(sessionService.resume).not.toHaveBeenCalled();
      expect(sessionService.addMessage).not.toHaveBeenCalled();
      expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
    }
  });

  it('T-RETRY10c: 等待返回后 epoch 变化（手动重启）→ 不发送提示词不重排', async () => {
    const scheduled = makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, executionEpoch: 2 });
    const fresh = makeInstance({ retryPhase: 'RECONNECTING', sessionId: 'sess-new', executionEpoch: 2 });
    vi.mocked(WorkflowInstance.findById)
      .mockImplementationOnce(() => instanceQuery(scheduled) as never)
      .mockImplementationOnce(() => instanceQuery(scheduled) as never)
      .mockImplementation(() => instanceQuery(fresh) as never);
    stubClaim(1);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
  });

  it('T-RETRY10d: 发送前会话命令准入拒绝（SessionCommandFencedError）→ abandon 不重排', async () => {
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new SessionCommandFencedError('epoch_mismatch', 'active-retry'));
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, executionEpoch: 2 }));
    stubClaim(1);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
    expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();
  });

  it('T-RETRY11: 占位 CAS 未命中 → 无任何会话动作（单赢家）', async () => {
    stubClaim(0);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });
    expect(sessionService.getSessionStatusRaw).not.toHaveBeenCalled();
    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.resume).not.toHaveBeenCalled();
  });

  it('T-RETRY12: 重排时 retryCount=10 → retryExhausted + 待办（reason 含次数）', async () => {
    vi.mocked(sessionService.resume).mockResolvedValue({ success: false, status: 'ended' });
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 10, executionEpoch: 2 }));
    stubClaim(1);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 1, sessionId: SESSION_ID });
    expect(workflowEngine.transitionFenced).toHaveBeenCalledWith(
      INSTANCE_ID,
      NODE_ID,
      'retryExhausted',
      expect.objectContaining({ reason: expect.stringContaining('10 次'), expectedEpoch: 2 }),
    );
    expect(todoService.createWorkflowInterventionTodo).toHaveBeenCalledWith(
      expect.objectContaining({ reason: expect.stringContaining('10 次') }),
    );
  });

  it('T-RETRY13: 锁内重入 → 脱离 ALS 延迟重试（保留原 expectedEpoch）并最终成功；非重入异常只告警', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(workflowEngine.transitionFenced)
        .mockRejectedValueOnce(new Error('KeyedMutex re-entrant lock detected for key: inst'))
        .mockResolvedValueOnce({ applied: true, node: {} } as never);
      stubInstance(makeInstance({ retryCount: 10, executionEpoch: 1 }));

      const res = await exhaustInterruptionRetry({
        instanceId: INSTANCE_ID,
        nodeId: NODE_ID,
        sessionId: SESSION_ID,
        retryCount: 10,
        executionEpoch: 1,
      });
      expect(res).toEqual({ applied: false, deferred: true });
      expect(workflowEngine.transitionFenced).toHaveBeenCalledTimes(1);
      expect(workflowEngine.runOutsideTransitionLock).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      expect(workflowEngine.runOutsideTransitionLock).toHaveBeenCalledWith(INSTANCE_ID, expect.any(Function));
      await vi.waitFor(() => {
        expect(workflowEngine.transitionFenced).toHaveBeenCalledTimes(2);
      });
      expect(vi.mocked(workflowEngine.transitionFenced).mock.calls[1][3]).toEqual(
        expect.objectContaining({ expectedEpoch: 1, expectedSessionId: SESSION_ID }),
      );
      await vi.waitFor(() => {
        expect(todoService.createWorkflowInterventionTodo).toHaveBeenCalled();
      });

      vi.clearAllMocks();
      vi.mocked(workflowEngine.transitionFenced).mockRejectedValue(new Error('event not allowed'));
      const failed = await exhaustInterruptionRetry({
        instanceId: INSTANCE_ID,
        nodeId: NODE_ID,
        sessionId: SESSION_ID,
        retryCount: 10,
        executionEpoch: 1,
      });
      expect(failed).toEqual({ applied: false });
      expect(workflowEngine.transitionFenced).toHaveBeenCalledTimes(1);
      expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('executeScheduledRetry 会话已丢失', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(workflowEngine.runOutsideTransitionLock).mockImplementation(((_id: string, task: () => Promise<unknown>) => task()) as never);
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(workflowEngine.transitionFenced).mockResolvedValue({ applied: true, node: {} } as never);
  });

  it('T-RETRY14: sessionId 缺失 → 不直接失败，重排（retryCount+1、SCHEDULED、epoch 推进）并在用尽时 retryExhausted', async () => {
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, sessionId: undefined, executionEpoch: 3 }));
    stubClaim(1);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 2, sessionId: null });
    expect(sessionService.getSessionStatusRaw).not.toHaveBeenCalled();
    expect(sessionService.resume).not.toHaveBeenCalled();
    const reschedule = updateSet(1);
    expect(reschedule['nodes.$.retryCount']).toBe(2);
    expect(reschedule['nodes.$.retryPhase']).toBe('SCHEDULED');
    expect(reschedule['nodes.$.executionEpoch']).toBe(4);

    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(workflowEngine.transitionFenced).mockResolvedValue({ applied: true, node: {} } as never);
    stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: INTERRUPT_RETRY_MAX, sessionId: undefined, executionEpoch: 3 }));
    stubClaim(1);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 2, sessionId: null });
    expect(workflowEngine.transitionFenced).toHaveBeenCalledWith(
      INSTANCE_ID,
      NODE_ID,
      'retryExhausted',
      expect.objectContaining({ reason: expect.stringContaining('10 次'), expectedSessionId: null, expectedEpoch: 3 }),
    );
    expect(todoService.createWorkflowInterventionTodo).toHaveBeenCalled();
  });
});

describe('中断重试短路：节点已人工立即失败（T-MNF7）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' });
    vi.mocked(sessionService.addMessage).mockResolvedValue({});
    vi.mocked(armSessionIdleWaiter).mockReturnValue({ promise: Promise.resolve('idle'), cancel: vi.fn() });
    vi.mocked(workflowEngine.runOutsideTransitionLock).mockImplementation(((_id: string, task: () => Promise<unknown>) => task()) as never);
  });

  it('扫描 A 已到期的 SCHEDULED 节点在 fail 后不再执行管线（零 close/resume/addMessage）', async () => {
    stubInstance(
      makeInstance({
        status: 'FAILED',
        retryCount: 3,
        retryPhase: null,
        nextRetryAt: null,
        retryDeadlineAt: null,
        retryTrigger: null,
      }),
    );
    stubClaim(0);
    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 0, sessionId: SESSION_ID });
    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    const filter = argAt(WorkflowInstance.updateOne, 0, 0) as {
      nodes: { $elemMatch: Record<string, unknown> };
    };
    expect(filter.nodes.$elemMatch).toMatchObject({ status: { $in: ['RUNNING', 'REWORK'] } });
  });

  it('扫描 B 的 RECONNECTING 节点在 fail 后 fence 判定跳过，不发送任何消息', async () => {
    stubInstance(makeInstance({ status: 'FAILED', retryPhase: 'RECONNECTING', retryCount: 3 }));
    const result = await scheduleInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      trigger: 'ENDED',
      expectedPhase: 'RECONNECTING',
      executionEpoch: 0,
    });
    expect(result).toEqual({ status: 'skipped' });
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(workflowEngine.runOutsideTransitionLock).not.toHaveBeenCalled();
  });
});

describe('cancelInterruptionRetry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
  });

  it('T-RETRY-CANCEL1: 活动重试（SCHEDULED/RECONNECTING）仅匹配当前 sessionId/epoch/status/retryPhase，清零并推进 epoch', async () => {
    stubInstance(makeInstance({ sessionId: SESSION_ID, executionEpoch: 5, retryPhase: 'SCHEDULED' }));
    stubClaim(0);
    await cancelInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      executionEpoch: 1,
    });
    const filter = argAt(WorkflowInstance.updateOne, 0, 0) as {
      nodes: { $elemMatch: Record<string, unknown> };
    };
    expect(filter.nodes.$elemMatch).toMatchObject({
      executionEpoch: 1,
      sessionId: SESSION_ID,
      status: { $in: ['RUNNING', 'REWORK'] },
      retryPhase: { $in: ['SCHEDULED', 'RECONNECTING'] },
    });
    const set = updateSet(0);
    expect(set['nodes.$.executionEpoch']).toBe(2);

    vi.clearAllMocks();
    stubInstance(makeInstance({ sessionId: SESSION_ID, executionEpoch: 5, retryPhase: 'RECONNECTING' }));
    stubClaim(1);
    await cancelInterruptionRetry({ instanceId: INSTANCE_ID, nodeId: NODE_ID, sessionId: SESSION_ID });
    expect(updateSet(0)['nodes.$.executionEpoch']).toBe(6);
    expect(updateSet(0)['nodes.$.retryPhase']).toBeNull();
    expect(updateSet(0)['nodes.$.retryCount']).toBe(0);
  });

  it('T-RETRY-CANCEL2: 非活动重试（status 非 RUNNING/REWORK 或 retryPhase 已清/为空）零写且不推进 epoch，不破坏迁移快照', async () => {
    for (const nodeOverrides of [
      { status: 'REJECT', retryPhase: 'SCHEDULED' },
      { status: 'RUNNING', retryPhase: null },
      { status: 'DONE', retryPhase: 'RECONNECTING' },
    ]) {
      vi.clearAllMocks();
      const instance = makeInstance({ sessionId: SESSION_ID, executionEpoch: 2, ...nodeOverrides });
      stubInstance(instance);
      stubClaim(1);
      await cancelInterruptionRetry({
        instanceId: INSTANCE_ID,
        nodeId: NODE_ID,
        sessionId: SESSION_ID,
      });
      expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
      const node = (instance.nodes as any[])[0];
      expect(node.executionEpoch).toBe(2);
      expect(node.retryPhase).toBe(nodeOverrides.retryPhase);
    }
  });

  it('T-RETRY-CANCEL3: 带 executionEpoch 的快照取消在引擎转移窗口内若 phase/status 已清则 CAS 守卫零写（不推进 epoch）', async () => {
    const instance = makeInstance({
      status: 'REJECT',
      retryPhase: null,
      sessionId: SESSION_ID,
      executionEpoch: 2,
    });
    stubInstance(instance);
    stubClaim(0);
    await cancelInterruptionRetry({
      instanceId: INSTANCE_ID,
      nodeId: NODE_ID,
      sessionId: SESSION_ID,
      executionEpoch: 2,
    });
    const filter = argAt(WorkflowInstance.updateOne, 0, 0) as {
      nodes: { $elemMatch: Record<string, unknown> };
    };
    expect(filter.nodes.$elemMatch).toMatchObject({
      sessionId: SESSION_ID,
      executionEpoch: 2,
      status: { $in: ['RUNNING', 'REWORK'] },
      retryPhase: { $in: ['SCHEDULED', 'RECONNECTING'] },
    });
    const node = (instance.nodes as any[])[0];
    expect(node.executionEpoch).toBe(2);
    expect(node.retryPhase).toBeNull();
  });
  it('T-RETRY16: 等待期间受控停止 + cancelled 立即 abandon，按当前代次取消排期清零（不重排不建待办）', async () => {
    vi.useFakeTimers();
    try {
      let resolveWaiter!: (value: string) => void;
      const waiterPromise = new Promise<string>((resolve) => {
        resolveWaiter = resolve;
      });
      vi.mocked(armSessionIdleWaiter).mockReturnValue({
        promise: waiterPromise as never,
        cancel: vi.fn(),
      });
      vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
      vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
      vi.mocked(sessionService.close).mockResolvedValue(true);
      vi.mocked(sessionService.resume).mockImplementation(async () => {
        // resume 发出后、等待空闲期间会话进入受控停止（如资源域释放/人工重启）
        vi.mocked(sessionService.isControlledStop).mockReturnValue(true);
        return { success: true, status: 'connecting' };
      });
      stubInstance(makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, executionEpoch: 2, sessionId: SESSION_ID }));
      vi.mocked(WorkflowInstance.updateOne)
        .mockResolvedValueOnce({ modifiedCount: 1 } as never)
        .mockResolvedValueOnce({ modifiedCount: 1 } as never);

      const running = executeScheduledRetry(INSTANCE_ID, NODE_ID, {
        executionEpoch: 1,
        sessionId: SESSION_ID,
      });
      await vi.waitFor(() => {
        expect(sessionService.resume).toHaveBeenCalledTimes(1);
      });
      resolveWaiter('cancelled');
      await running;

      expect(sessionService.addMessage).not.toHaveBeenCalled();
      await vi.waitFor(() => {
        expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(2);
      });
      const cancelFilter = argAt(WorkflowInstance.updateOne, 1, 0) as {
        nodes: { $elemMatch: Record<string, unknown> };
      };
      expect(cancelFilter.nodes.$elemMatch).toMatchObject({
        nodeId: NODE_ID,
        sessionId: SESSION_ID,
        executionEpoch: 2,
      });
      expect(updateSet(1)).toMatchObject({
        'nodes.$.retryCount': 0,
        'nodes.$.retryPhase': null,
        'nodes.$.nextRetryAt': null,
        'nodes.$.retryDeadlineAt': null,
        'nodes.$.retryTrigger': null,
        'nodes.$.executionEpoch': 3,
      });
      // 不重排（第三个 updateOne 不应发生）、不建待办
      expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(2);
      expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-RETRY17: executeScheduledRetry claim CAS 与 success clear CAS 均在 nodeSessionGate 短临界区内执行', async () => {
    const instance = makeInstance({ retryPhase: 'RECONNECTING', retryCount: 1, executionEpoch: 3, sessionId: SESSION_ID });
    stubInstance(instance);
    const gateHeldAtUpdate: boolean[] = [];
    vi.mocked(WorkflowInstance.updateOne).mockImplementation((async () => {
      gateHeldAtUpdate.push(nodeSessionGate.isHeld(INSTANCE_ID, NODE_ID));
      return { modifiedCount: 1 };
    }) as never);
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' });
    vi.mocked(sessionService.addMessage).mockResolvedValue({});
    vi.mocked(armSessionIdleWaiter).mockReturnValue({ promise: Promise.resolve('idle'), cancel: vi.fn() });

    await executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 2, sessionId: SESSION_ID });

    // 第 1 次为 claim CAS（2→3），第 2 次为 success clear CAS（3→4）；均在目标节点闸门内
    expect(gateHeldAtUpdate).toEqual([true, true]);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(2);
  });

  it('T-RETRY18: 节点会话闸门被外部持有时 executeScheduledRetry 的 claim 等待释放后才发 CAS', async () => {
    stubInstance(makeInstance({ retryPhase: 'SCHEDULED', retryCount: 1, executionEpoch: 0, sessionId: SESSION_ID }));
    stubClaim(1);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = nodeSessionGate.runExclusive(INSTANCE_ID, NODE_ID, async () => {
      await held;
    });
    await vi.waitFor(() => expect(nodeSessionGate.isHeld(INSTANCE_ID, NODE_ID)).toBe(true));
    const p = executeScheduledRetry(INSTANCE_ID, NODE_ID, { executionEpoch: 0, sessionId: SESSION_ID });
    await new Promise((r) => setTimeout(r, 20));
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    release();
    await holder;
    await p;
    expect(WorkflowInstance.updateOne).toHaveBeenCalled();
  });

});
