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

import { workflowEngine, saveInstanceWithFence, captureExecutionEpochSnapshot, type WorkflowInstanceDoc, type WorkflowNodeDoc } from './engine.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { cancelSessionIdleWaiters } from '../session-idle-waiter.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';
import { nodeSessionGate } from './node-session-gate.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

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
    retryCount: 0,
    nextRetryAt: null,
    retryPhase: null,
    retryDeadlineAt: null,
    retryTrigger: null,
    executionEpoch: 0,
    ...overrides,
  };
}

function makeInstance(nodes: WorkflowNodeDoc[], overrides: Record<string, unknown> = {}): WorkflowInstanceDoc {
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
    ...overrides,
  } as unknown as WorkflowInstanceDoc;
}

function stubInstance(instance: WorkflowInstanceDoc | null) {
  vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
}

const hooks = {
  onNodeStart: vi.fn(),
  onNodeRework: vi.fn(),
  onNodeResume: vi.fn(),
  onNodeDone: vi.fn(),
  onNodeRestart: vi.fn(),
  onNodeRestartRetire: vi.fn(),
  onNodeSessionOrphaned: vi.fn(),
  onNodesTransitioned: vi.fn(),
};

describe('WorkflowEngine 代次围栏与条件保存', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1, matchedCount: 1 } as never);
    workflowEngine.clearHooks();
    workflowEngine.registerHooks(hooks);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(null as never);
    vi.spyOn(workflowConcurrencyScheduler, 'wake').mockImplementation(() => undefined);
    vi.spyOn(workflowConcurrencyScheduler, 'scheduleSiblingDrain').mockImplementation(() => undefined);
    vi.spyOn(workflowConcurrencyScheduler, 'logReworkContextUpdated').mockImplementation(() => undefined);
    vi.spyOn(workflowConcurrencyScheduler, 'logActivationFailed').mockImplementation(() => undefined);
    vi.spyOn(workflowConcurrencyScheduler, 'rollbackAttemptedSlot').mockResolvedValue(true);
    vi.spyOn(workflowConcurrencyScheduler, 'rollbackAttemptedQueue').mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('T-EF1: 预保存 hook 期间内存 epoch 保持 DB 值 E，hook 后统一推进 E+1；条件保存仅含变更节点且无 $inc', async () => {
    const n1 = makeNode({ status: 'RUNNING', executionEpoch: 0, sessionId: 's1' });
    const sibling = makeNode({ nodeId: 'n2', nodeKey: 'n2', name: 'N2', status: 'RUNNING', executionEpoch: 5, sessionId: 's2' });
    const instance = makeInstance([n1, sibling]);
    stubInstance(instance);
    let epochInHook: number | undefined;
    hooks.onNodeRework.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      epochInHook = node.executionEpoch;
    });

    await workflowEngine.transition('inst-1', 'n1', 'rework', { reason: 'r' });

    expect(epochInHook).toBe(0);
    expect(n1.executionEpoch).toBe(1);
    expect(sibling.executionEpoch).toBe(5);
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 's1', executionEpoch: 0 });
    const [filter, update, options] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    expect((filter as any).$and).toEqual([
      { nodes: { $elemMatch: { nodeId: 'n1', executionEpoch: { $in: [0, null] } } } },
    ]);
    expect((update as any).$inc).toBeUndefined();
    expect((update as any).$set['nodes.$[n0].executionEpoch']).toBe(1);
    expect((update as any).$set['nodes.$[n0].status']).toBe('REWORK');
    expect(JSON.stringify(update)).not.toContain('n2');
    expect(JSON.stringify(update)).not.toContain('nodes.$[n1]');
    expect((options as any).arrayFilters).toEqual([{ 'n0.nodeId': 'n1' }]);
  });

  it('T-EF2: complete 先推进并中间条件落库，刷新快照后最终保存无变更跳过；onNodeDone 读到新代次；黑板 . / $ key 编码', async () => {
    const n1 = makeNode({ status: 'RUNNING', executionEpoch: 0, sessionId: 's1' });
    const downstream = makeNode({
      nodeId: 'n2',
      nodeKey: 'n2',
      name: 'N2',
      status: 'INITIALIZING',
      dependsOn: ['n1'],
      executionEpoch: 3,
      sessionId: undefined,
    });
    const instance = makeInstance([n1, downstream]);
    stubInstance(instance);
    let doneEpoch: number | undefined;
    let startEpoch: number | undefined;
    hooks.onNodeStart.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      startEpoch = node.executionEpoch;
    });
    hooks.onNodeDone.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      doneEpoch = node.executionEpoch;
    });

    await workflowEngine.transition('inst-1', 'n1', 'complete', {
      artifacts: [{ title: 'a.b$c', value: 'v' }],
    });

    expect(startEpoch).toBe(3);
    expect(doneEpoch).toBe(1);
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 's1', executionEpoch: 0 });
    expect(n1.executionEpoch).toBe(1);
    expect(downstream.executionEpoch).toBe(4);
    // 中间保存已落库全部变更，最终保存无新增变更直接跳过
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
    const [, update, options] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    const set = (update as any).$set;
    expect(set['nodes.$[n0].status']).toBe('DONE');
    expect(set['nodes.$[n0].executionEpoch']).toBe(1);
    expect(set['nodes.$[n1].status']).toBe('RUNNING');
    expect(set['nodes.$[n1].executionEpoch']).toBe(4);
    expect(set['blackboard.n1-N1-产物-a%2Eb%24c']).toBe('v');
    expect((options as any).arrayFilters).toEqual([
      { 'n0.nodeId': 'n1' },
      { 'n1.nodeId': 'n2' },
    ]);
  });

  it('T-EF3: transitionFenced 锁内校验失配零写不抛；命中则正常转移并推进代次', async () => {
    const n1 = makeNode({ status: 'RUNNING', executionEpoch: 2, sessionId: 's1' });
    const instance = makeInstance([n1]);
    stubInstance(instance);

    const rejected = await workflowEngine.transitionFenced('inst-1', 'n1', 'fail', {
      reason: 'x',
      source: 'SESSION_START_FAILED',
      expectedEpoch: 1,
      expectedSessionId: 's1',
    });
    expect(rejected).toEqual({ applied: false, reason: 'epoch_mismatch' });
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    expect(n1.status).toBe('RUNNING');

    const applied = await workflowEngine.transitionFenced('inst-1', 'n1', 'retryExhausted', {
      reason: '10 次',
      expectedEpoch: 2,
      expectedSessionId: 's1',
    });
    expect(applied.applied).toBe(true);
    expect(n1.status).toBe('RETRY_FAILED');
    expect(n1.executionEpoch).toBe(3);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
    expect((vi.mocked(WorkflowInstance.updateOne).mock.calls[0][1] as any).$set['nodes.$[n0].executionEpoch']).toBe(3);
  });

  it('T-EF4: restart 两阶段成功：阶段一条件落库 epoch+1 并解绑 sessionId，透传 retiredSessionId/newExecutionEpoch 给 hook，阶段二条件绑定新会话', async () => {
    const n1 = makeNode({
      status: 'FAILED',
      executionEpoch: 2,
      sessionId: 'sess-old',
      retryCount: 3,
      retryPhase: 'SCHEDULED',
      nextRetryAt: new Date(),
      failInfo: { reason: 'old', source: 'SESSION_STUCK', at: new Date() },
    });
    const instance = makeInstance([n1]);
    stubInstance(instance);
    let hookPayload: Record<string, unknown> | undefined;
    hooks.onNodeRestart.mockImplementation(async (_inst, node: WorkflowNodeDoc, payload: any) => {
      expect(node.executionEpoch).toBe(3);
      expect(node.sessionId).toBeUndefined();
      hookPayload = payload;
      node.sessionId = 'sess-new';
    });

    await workflowEngine.transition('inst-1', 'n1', 'restart', {
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    });

    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 'sess-old', executionEpoch: 2 });
    expect(hooks.onNodesTransitioned).toHaveBeenCalledWith(
      instance,
      expect.arrayContaining([expect.objectContaining({ event: 'restart' })]),
    );
    expect(hookPayload).toMatchObject({ retiredSessionId: 'sess-old', newExecutionEpoch: 3 });
    expect(n1.executionEpoch).toBe(3);
    expect(n1.status).toBe('RUNNING');
    expect(n1.sessionId).toBe('sess-new');
    expect(n1.retryCount).toBe(0);
    const calls = vi.mocked(WorkflowInstance.updateOne).mock.calls;
    expect(calls).toHaveLength(2);
    const [filter1, update1] = calls[0];
    expect((filter1 as any).$and[0].nodes.$elemMatch).toEqual({ nodeId: 'n1', executionEpoch: 2 });
    expect((update1 as any).$set['nodes.$[n0].executionEpoch']).toBe(3);
    expect((update1 as any).$set['nodes.$[n0].sessionId']).toBeNull();
    expect((update1 as any).$set['nodes.$[n0].retryCount']).toBe(0);
    expect((update1 as any).$set['nodes.$[n0].status']).toBe('RUNNING');
    const [filter2, update2] = calls[1];
    expect((filter2 as any).$and[0].nodes.$elemMatch).toEqual({
      nodeId: 'n1',
      executionEpoch: 3,
      sessionId: null,
      status: 'RUNNING',
    });
    expect((update2 as any).$set['nodes.$[n0].sessionId']).toBe('sess-new');
  });

  it('T-EF5: restart 阶段二新会话失败：清理孤儿会话、落库 FAILED(SESSION_START_FAILED)、释放槽位并原样抛错', async () => {
    const n1 = makeNode({ status: 'RUNNING', executionEpoch: 0, sessionId: 'sess-old' });
    const instance = makeInstance([n1], {
      concurrencySlotHeld: true,
      concurrencySlotAcquiredAt: new Date(),
    });
    stubInstance(instance);
    hooks.onNodeRestart.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      node.sessionId = 'sess-new-orphan';
      throw new Error('WORKTREE_ADD_FAILED');
    });
    hooks.onNodesTransitioned.mockImplementation(() => undefined);

    await expect(
      workflowEngine.transition('inst-1', 'n1', 'restart', {}),
    ).rejects.toThrow('WORKTREE_ADD_FAILED');

    expect(hooks.onNodeSessionOrphaned).toHaveBeenCalledWith(instance, ['sess-new-orphan']);
    expect(n1.status).toBe('FAILED');
    expect(n1.failInfo?.source).toBe('SESSION_START_FAILED');
    expect(n1.failInfo?.reason).toContain('WORKTREE_ADD_FAILED');
    expect(n1.sessionId).toBeUndefined();
    expect(n1.executionEpoch).toBe(1);
    expect(n1.retryCount).toBe(0);
    expect(instance.concurrencySlotHeld).toBe(false);
    expect(workflowConcurrencyScheduler.wake).toHaveBeenCalled();
    expect(hooks.onNodesTransitioned).toHaveBeenCalled();
    const calls = vi.mocked(WorkflowInstance.updateOne).mock.calls;
    expect(calls).toHaveLength(2);
    const [, update2] = calls[1];
    expect((update2 as any).$set['nodes.$[n0].status']).toBe('FAILED');
    expect((update2 as any).$set['nodes.$[n0].executionEpoch']).toBeUndefined();
  });

  it('T-EF6: 排队 restart 只调用 onNodeRestartRetire 关闭旧会话，不调用 onNodeRestart/不创建新会话', async () => {
    vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation').mockResolvedValue({
      outcome: 'QUEUED',
      controllerId: 'ctrl-1',
      queueSeq: 7,
      queuedAt: new Date(),
      queueQueuedAt: new Date(),
      reuseExisting: false,
      queueClaimedAt: null,
      queueClaimExpiresAt: null,
      queueClaimToken: null,
    } as never);
    const n1 = makeNode({ status: 'FAILED', executionEpoch: 0, sessionId: 'sess-old' });
    const instance = makeInstance([n1]);
    stubInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'restart', {});

    expect(hooks.onNodeRestart).not.toHaveBeenCalled();
    expect(hooks.onNodeRestartRetire).toHaveBeenCalledWith(
      instance,
      n1,
      expect.objectContaining({ retiredSessionId: 'sess-old', newExecutionEpoch: 1 }),
    );
    expect(n1.status).toBe('QUEUED');
    expect(n1.queueIntent).toBe('RESTART');
    expect(n1.sessionId).toBeUndefined();
    expect(n1.executionEpoch).toBe(1);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
    expect(hooks.onNodesTransitioned).toHaveBeenCalledWith(
      instance,
      expect.arrayContaining([expect.objectContaining({ event: 'restart' })]),
    );
  });

  it('T-EF7: activateQueuedNodesLocked hook 期间保持旧 epoch，完成后推进并精准条件保存', async () => {
    const queued = makeNode({
      status: 'QUEUED',
      executionEpoch: 2,
      sessionId: undefined,
      queueIntent: 'START',
      queueTargetStatus: 'RUNNING',
      queuedAt: new Date(),
    });
    const now = new Date();
    const instance = makeInstance([queued], {
      concurrencySlotHeld: false,
      queueControllerId: 'ctrl-1',
      queueSeq: 1,
      queueQueuedAt: now,
      queueClaimedAt: now,
      queueClaimExpiresAt: new Date(now.getTime() + 60_000),
      queueClaimToken: 'tok',
    });
    let epochInHook: number | undefined;
    hooks.onNodeStart.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      epochInHook = node.executionEpoch;
      node.sessionId = 'sess-created';
    });

    const result = await workflowEngine.activateQueuedNodesLocked(instance, {
      mode: 'dequeue',
      controllerId: 'ctrl-1',
      queueSeq: 1,
      claimToken: 'tok',
      now,
    });

    expect(result.activated).toBe(1);
    expect(epochInHook).toBe(2);
    expect(queued.executionEpoch).toBe(3);
    expect(queued.status).toBe('RUNNING');
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    expect((filter as any).$and).toEqual([
      { nodes: { $elemMatch: { nodeId: 'n1', executionEpoch: 2 } } },
    ]);
    expect((update as any).$set['nodes.$[n0].executionEpoch']).toBe(3);
    expect((update as any).$set['nodes.$[n0].sessionId']).toBe('sess-created');
  });

  it('T-EF8: saveInstanceWithFence 黑板 Map 按存储 key 编码精准 $set/$unset，保留未变更键', async () => {
    const instance = makeInstance([], {}) as unknown as WorkflowInstanceDoc & {
      blackboard: Map<string, string>;
      blackboardTrash: Map<string, string>;
      blackboardUpdatedAt: Map<string, Date>;
    };
    instance.blackboard = new Map([['keep-key', 'keep-value']]);
    instance.blackboardTrash = new Map();
    instance.blackboardUpdatedAt = new Map();
    const snapshot = captureExecutionEpochSnapshot(instance);
    instance.blackboard.set('new.k$v', 'nv');
    instance.blackboardUpdatedAt.set('new.k$v', new Date('2026-01-01'));
    instance.blackboard.delete('keep-key');

    const saved = await saveInstanceWithFence(instance, snapshot, { nodeIds: [] });
    expect(saved.skipped).toBeUndefined();
    const [, update] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    const set = (update as any).$set;
    const unset = (update as any).$unset;
    expect(set['blackboard.new%2Ek%24v']).toBe('nv');
    expect(set['blackboard.keep-key']).toBeUndefined();
    expect(unset['blackboard.keep-key']).toBe(1);
    expect(Object.keys(set).some((k) => k.includes('blackboard.updatedAt'))).toBe(false);
  });
  it('T-EF9: restart 阶段一冲突（自动重试 claim 先抢 epoch）→ 有界重读重评估，成功后旧等待器仅在阶段一成功后取消', async () => {
    const first = makeInstance([makeNode({ status: 'RUNNING', executionEpoch: 0, sessionId: 'sess-old' })]);
    const second = makeInstance([makeNode({ status: 'RUNNING', executionEpoch: 1, sessionId: 'sess-old', retryCount: 1, retryPhase: 'RECONNECTING' })]);
    vi.mocked(WorkflowInstance.findById)
      .mockResolvedValueOnce(first as never)
      .mockResolvedValueOnce(second as never);
    vi.mocked(WorkflowInstance.updateOne)
      .mockResolvedValueOnce({ modifiedCount: 0, matchedCount: 0 } as never)
      .mockResolvedValueOnce({ modifiedCount: 1, matchedCount: 1 } as never)
      .mockResolvedValueOnce({ modifiedCount: 1, matchedCount: 1 } as never);
    vi.mocked(cancelSessionIdleWaiters).mockClear();
    hooks.onNodeRestart.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      expect(node.executionEpoch).toBe(2);
      node.sessionId = 'sess-new';
    });
    const querySpy = vi.spyOn(workflowConcurrencyScheduler, 'rollbackAttemptedSlot').mockResolvedValue(true);

    await workflowEngine.transition('inst-1', 'n1', 'restart', {});

    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(3);
    const firstFilter = vi.mocked(WorkflowInstance.updateOne).mock.calls[0][0] as any;
    expect(firstFilter.$and[0].nodes.$elemMatch).toEqual({ nodeId: 'n1', executionEpoch: { $in: [0, null] } });
    const secondFilter = vi.mocked(WorkflowInstance.updateOne).mock.calls[1][0] as any;
    expect(secondFilter.$and[0].nodes.$elemMatch).toEqual({ nodeId: 'n1', executionEpoch: 1 });
    expect(cancelSessionIdleWaiters).toHaveBeenCalledTimes(1);
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 'sess-old', executionEpoch: 1 });
    expect(querySpy).not.toHaveBeenCalled();
    expect(second.nodes[0].executionEpoch).toBe(2);
    expect(second.nodes[0].sessionId).toBe('sess-new');
    expect(second.nodes[0].retryCount).toBe(0);
  });

  it('T-EF10: restart 阶段二 bind conflict（modifiedCount=0）→ 回滚 attempts、清理孤儿、释放槽位/队列、条件落库后抛错；收敛落库失败不误 emit', async () => {
    vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation').mockResolvedValue({
      outcome: 'ACQUIRED',
      controllerId: 'ctrl-1',
      acquiredAt: new Date(),
    } as never);
    const rollbackSlot = vi.spyOn(workflowConcurrencyScheduler, 'rollbackAttemptedSlot').mockResolvedValue(true);
    const instance = makeInstance([makeNode({ status: 'FAILED', executionEpoch: 2, sessionId: 'sess-old' })], {
      concurrencySlotHeld: false,
      concurrencySlotAcquiredAt: null,
    });
    stubInstance(instance);
    hooks.onNodeRestart.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      node.sessionId = 'sess-new-orphan';
    });
    // phase1 success, phase2 bind conflict, convergence save also conflicts（更晚状态已接管）
    vi.mocked(WorkflowInstance.updateOne)
      .mockResolvedValueOnce({ modifiedCount: 1, matchedCount: 1 } as never)
      .mockResolvedValueOnce({ modifiedCount: 0, matchedCount: 0 } as never)
      .mockResolvedValueOnce({ modifiedCount: 0, matchedCount: 0 } as never);
    hooks.onNodesTransitioned.mockClear();

    await expect(
      workflowEngine.transition('inst-1', 'n1', 'restart', {}),
    ).rejects.toThrow('重启节点会话绑定条件冲突（代次或状态已变化），请刷新后重试');

    expect(hooks.onNodeSessionOrphaned).toHaveBeenCalledWith(instance, ['sess-new-orphan']);
    expect(rollbackSlot).toHaveBeenCalledWith('inst-1', expect.any(Date));
    expect(workflowConcurrencyScheduler.wake).toHaveBeenCalledWith('ctrl-1');
    expect(instance.nodes[0].status).toBe('FAILED');
    expect(instance.nodes[0].failInfo?.source).toBe('SESSION_START_FAILED');
    expect(instance.nodes[0].sessionId).toBeUndefined();
    expect(instance.nodes[0].executionEpoch).toBe(3);
    expect(instance.concurrencySlotHeld).toBe(false);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(3);
    const convergeCall = vi.mocked(WorkflowInstance.updateOne).mock.calls[2];
    expect((convergeCall[0] as any).$and[0].nodes.$elemMatch).toEqual({ nodeId: 'n1', executionEpoch: 3 });
    expect((convergeCall[1] as any).$set['nodes.$[n0].status']).toBe('FAILED');
    expect((convergeCall[1] as any).$set['concurrencySlotHeld']).toBe(false);
    // 收敛落库未成功 → 不误 emit onNodesTransitioned
    expect(hooks.onNodesTransitioned).not.toHaveBeenCalled();
  });

  it('T-EF11: restart 阶段二 bind conflict 收敛落库成功时仅 emit 一次失败收敛变更', async () => {
    const instance = makeInstance([makeNode({ status: 'RUNNING', executionEpoch: 0, sessionId: 'sess-old' })], {
      concurrencySlotHeld: true,
      concurrencySlotAcquiredAt: new Date(),
    });
    stubInstance(instance);
    hooks.onNodeRestart.mockImplementation(async (_inst, node: WorkflowNodeDoc) => {
      node.sessionId = 'sess-new-orphan';
    });
    vi.mocked(WorkflowInstance.updateOne)
      .mockResolvedValueOnce({ modifiedCount: 1, matchedCount: 1 } as never)
      .mockResolvedValueOnce({ modifiedCount: 0, matchedCount: 0 } as never)
      .mockResolvedValueOnce({ modifiedCount: 1, matchedCount: 1 } as never);
    hooks.onNodesTransitioned.mockClear();

    await expect(workflowEngine.transition('inst-1', 'n1', 'restart', {})).rejects.toThrow(/绑定条件冲突/);

    expect(hooks.onNodesTransitioned).toHaveBeenCalledTimes(1);
    const changes = hooks.onNodesTransitioned.mock.calls[0][1] as Array<{ node: WorkflowNodeDoc; event: string }>;
    expect(changes).toHaveLength(1);
    expect(changes[0].event).toBe('restart');
    expect(changes[0].node.status).toBe('FAILED');
    expect(instance.concurrencySlotHeld).toBe(false);
  });

  it('T-EF12: HUMAN/FLAG restart 走无会话副作用路径，推进代次并落库成功后 emit restart change', async () => {
    for (const type of ['HUMAN', 'FLAG'] as const) {
      vi.clearAllMocks();
      vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1, matchedCount: 1 } as never);
      workflowEngine.clearHooks();
      workflowEngine.registerHooks(hooks);
      const instance = makeInstance([makeNode({ type, status: 'FAILED', executionEpoch: 4 })] as any, {});
      (instance.nodes[0] as any).type = type;
      stubInstance(instance);
      hooks.onNodesTransitioned.mockClear();

      await workflowEngine.transition('inst-1', 'n1', 'restart', {});

      expect(hooks.onNodeRestart).not.toHaveBeenCalled();
      expect(hooks.onNodeRestartRetire).not.toHaveBeenCalled();
      expect(instance.nodes[0].status).toBe('RUNNING');
      expect(instance.nodes[0].executionEpoch).toBe(5);
      expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
      expect(hooks.onNodesTransitioned).toHaveBeenCalledTimes(1);
      expect((hooks.onNodesTransitioned.mock.calls[0][1] as any[])[0].event).toBe('restart');
    }
  });

  it('T-EF13: fail/completeRework/reject/resume/resumeFailed/retryExhausted 均在写库前推进 epoch 并取消旧代次等待器', async () => {
    const cases: Array<{ event: any; status: string; extra?: Partial<WorkflowNodeDoc>; payload?: any }> = [
      { event: 'fail', status: 'RUNNING', payload: { reason: 'x', source: 'LLM_REPORTED' } },
      { event: 'retryExhausted', status: 'REWORK', payload: { reason: '10 次' } },
      { event: 'resumeFailed', status: 'FAILED' },
      { event: 'reject', status: 'RUNNING', payload: { reason: '打回' } },
      { event: 'resume', status: 'REJECT' },
      { event: 'completeRework', status: 'REWORK' },
    ];
    for (const item of cases) {
      vi.clearAllMocks();
      vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1, matchedCount: 1 } as never);
      workflowEngine.clearHooks();
      workflowEngine.registerHooks(hooks);
      const n1 = makeNode({
        nodeId: 'n1',
        type: 'HUMAN',
        status: item.status,
        sessionId: 'sess-old',
        executionEpoch: 3,
        ...(item.extra ?? {}),
      });
      const upstream = makeNode({
        nodeId: 'up',
        type: 'HUMAN',
        status: 'DONE',
        sessionId: undefined,
        executionEpoch: 1,
        dependsOn: [],
      });
      const instance = makeInstance(item.event === 'reject' ? [n1, upstream] : [n1]);
      if (item.event === 'reject') n1.dependsOn = ['up'];
      if (item.event === 'resume') n1.dependsOn = ['up'];
      stubInstance(instance);
      vi.mocked(cancelSessionIdleWaiters).mockClear();

      await workflowEngine.transition('inst-1', 'n1', item.event, item.payload ?? {});

      expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 'sess-old', executionEpoch: 3 });
      expect(n1.executionEpoch).toBe(4);
      expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
      const update = vi.mocked(WorkflowInstance.updateOne).mock.calls[0][1] as any;
      expect(update.$set['nodes.$[n0].executionEpoch']).toBe(4);
      expect(update.$inc).toBeUndefined();
    }
  });

  it('T-EF14: 队列激活在预保存 hook 前取消旧会话等待器并推进代次（含失败节点）', async () => {
    const now = new Date();
    const queued = makeNode({
      status: 'QUEUED',
      executionEpoch: 2,
      sessionId: 'sess-old',
      queueIntent: 'START',
      queueTargetStatus: 'RUNNING',
      queuedAt: now,
    });
    const instance = makeInstance([queued], {
      concurrencySlotHeld: false,
      queueControllerId: 'ctrl-1',
      queueSeq: 1,
      queueQueuedAt: now,
      queueClaimedAt: now,
      queueClaimExpiresAt: new Date(now.getTime() + 60_000),
      queueClaimToken: 'tok',
    });
    hooks.onNodeStart.mockImplementationOnce(async (_inst, node: WorkflowNodeDoc) => {
      node.sessionId = 'sess-new-fail';
      throw new Error('start failed');
    });
    vi.mocked(cancelSessionIdleWaiters).mockClear();

    const result = await workflowEngine.activateQueuedNodesLocked(instance, {
      mode: 'dequeue',
      controllerId: 'ctrl-1',
      queueSeq: 1,
      claimToken: 'tok',
      now,
    });

    expect(result.failed).toBe(1);
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 'sess-old', executionEpoch: 2 });
    expect(hooks.onNodeSessionOrphaned).toHaveBeenCalledWith(instance, ['sess-new-fail']);
    expect(queued.status).toBe('FAILED');
    expect(queued.executionEpoch).toBe(3);
    expect(queued.sessionId).toBeUndefined();
  });

  it('T-EF15: 普通转移全程持有目标节点 nodeSessionGate（读-改-存+hook），自动重试闸门任务必须等待转移完成', async () => {
    const n1 = makeNode({ status: 'RUNNING', executionEpoch: 0, sessionId: 's1' });
    const instance = makeInstance([n1]);
    stubInstance(instance);
    let hookSawHeld = false;
    let saveSawHeld = false;
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((resolve) => {
      releaseHook = resolve;
    });
    hooks.onNodeRework.mockImplementation((async (_inst: WorkflowInstanceDoc, node: WorkflowNodeDoc) => {
      hookSawHeld = nodeSessionGate.isHeld('inst-1', 'n1');
      expect(node.executionEpoch).toBe(0);
      await hookGate;
    }) as never);
    vi.mocked(WorkflowInstance.updateOne).mockImplementation((async () => {
      saveSawHeld = nodeSessionGate.isHeld('inst-1', 'n1');
      return { modifiedCount: 1, matchedCount: 1 };
    }) as never);

    const transitionPromise = workflowEngine.transition('inst-1', 'n1', 'rework', { reason: 'r' });
    await vi.waitFor(() => expect(nodeSessionGate.isHeld('inst-1', 'n1')).toBe(true));
    let competingRan = false;
    const competing = nodeSessionGate.runExclusive('inst-1', 'n1', async () => {
      competingRan = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(competingRan).toBe(false);
    releaseHook();
    await transitionPromise;
    await competing;

    expect(hookSawHeld).toBe(true);
    expect(saveSawHeld).toBe(true);
    expect(competingRan).toBe(true);
    expect(n1.executionEpoch).toBe(1);
    expect(nodeSessionGate.isHeld('inst-1', 'n1')).toBe(false);
  });

  it('T-EF16: 级联节点全程持闸门：complete 下游 start 预保存 hook 期间 n1/n2 闸门均持有，竞争操作必须等待落库', async () => {
    const n1 = makeNode({ nodeId: 'n1', status: 'RUNNING', executionEpoch: 0, sessionId: 's1' });
    const n2 = makeNode({
      nodeId: 'n2',
      nodeKey: 'n2',
      name: 'N2',
      status: 'INITIALIZING',
      dependsOn: ['n1'],
      sessionId: undefined,
      executionEpoch: 4,
    });
    const instance = makeInstance([n1, n2]);
    stubInstance(instance);
    let releaseHook!: () => void;
    const hookGate = new Promise<void>((resolve) => {
      releaseHook = resolve;
    });
    let hookSawBothHeld = false;
    let saveSawBothHeld = false;
    hooks.onNodeStart.mockImplementation((async (_inst: WorkflowInstanceDoc, node: WorkflowNodeDoc) => {
      hookSawBothHeld = nodeSessionGate.isHeld('inst-1', 'n1') && nodeSessionGate.isHeld('inst-1', 'n2');
      expect(node.executionEpoch).toBe(4);
      await hookGate;
    }) as never);
    vi.mocked(WorkflowInstance.updateOne).mockImplementation((async () => {
      saveSawBothHeld = nodeSessionGate.isHeld('inst-1', 'n1') && nodeSessionGate.isHeld('inst-1', 'n2');
      return { modifiedCount: 1, matchedCount: 1 };
    }) as never);

    const transitionPromise = workflowEngine.transition('inst-1', 'n1', 'complete', {});
    await vi.waitFor(() => expect(nodeSessionGate.isHeld('inst-1', 'n2')).toBe(true));
    let competingRan = false;
    const competing = nodeSessionGate.runExclusive('inst-1', 'n2', async () => {
      competingRan = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(competingRan).toBe(false);
    releaseHook();
    await transitionPromise;
    await competing;

    expect(hookSawBothHeld).toBe(true);
    expect(saveSawBothHeld).toBe(true);
    expect(competingRan).toBe(true);
    expect(nodeSessionGate.isHeld('inst-1', 'n1')).toBe(false);
    expect(nodeSessionGate.isHeld('inst-1', 'n2')).toBe(false);
    expect(n2.status).toBe('RUNNING');
  });

  it('T-EF17: 预保存 hook 已创建新会话后中间保存冲突：仅重试条件绑定一次并复用会话，不重放 hook/不清理 rolled_back 幽灵', async () => {
    const n1 = makeNode({ nodeId: 'n1', status: 'RUNNING', executionEpoch: 0, sessionId: 's1' });
    const n2 = makeNode({
      nodeId: 'n2',
      nodeKey: 'n2',
      name: 'N2',
      status: 'INITIALIZING',
      dependsOn: ['n1'],
      sessionId: undefined,
      executionEpoch: 4,
    });
    const instance = makeInstance([n1, n2]);
    stubInstance(instance);
    let acpStartCount = 0;
    hooks.onNodeStart.mockImplementation((async (_inst: WorkflowInstanceDoc, node: WorkflowNodeDoc) => {
      acpStartCount += 1;
      node.sessionId = 'sess-new-created';
    }) as never);
    // 第 1 次中间保存返回 0（并发冲突），复用会话仅重试条件绑定第 2 次成功
    vi.mocked(WorkflowInstance.updateOne)
      .mockResolvedValueOnce({ modifiedCount: 0, matchedCount: 0 } as never)
      .mockResolvedValueOnce({ modifiedCount: 1, matchedCount: 1 } as never);

    await workflowEngine.transition('inst-1', 'n1', 'complete', {});

    expect(acpStartCount).toBe(1);
    expect(hooks.onNodeStart).toHaveBeenCalledTimes(1);
    expect(hooks.onNodeSessionOrphaned).not.toHaveBeenCalled();
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(2);
    expect(n2.sessionId).toBe('sess-new-created');
    expect(n2.status).toBe('RUNNING');
    expect(n2.executionEpoch).toBe(5);
  });

  it('T-EF18: 新会话已创建后条件保存持续冲突：不重放 apply/hook、不移交 orphan 关闭、抛可读冲突且仅一次 acp:start', async () => {
    const n1 = makeNode({ nodeId: 'n1', status: 'RUNNING', executionEpoch: 0, sessionId: 's1' });
    const n2 = makeNode({
      nodeId: 'n2',
      nodeKey: 'n2',
      name: 'N2',
      status: 'INITIALIZING',
      dependsOn: ['n1'],
      sessionId: undefined,
      executionEpoch: 4,
    });
    const instance = makeInstance([n1, n2]);
    stubInstance(instance);
    let acpStartCount = 0;
    hooks.onNodeStart.mockImplementation((async (_inst: WorkflowInstanceDoc, node: WorkflowNodeDoc) => {
      acpStartCount += 1;
      node.sessionId = 'sess-new-created';
    }) as never);
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 0, matchedCount: 0 } as never);

    await expect(workflowEngine.transition('inst-1', 'n1', 'complete', {})).rejects.toThrow(
      /创建新会话后发生并发围栏冲突.*不会重复执行转移 hook/,
    );

    expect(acpStartCount).toBe(1);
    expect(hooks.onNodeStart).toHaveBeenCalledTimes(1);
    expect(hooks.onNodeSessionOrphaned).not.toHaveBeenCalled();
    expect(hooks.onNodeDone).not.toHaveBeenCalled();
    // 中间保存 + 一次同会话条件绑定重试，不重放 apply 整段（否则会 >2 次且第二次 acp:start）
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(2);
    expect(n2.sessionId).toBe('sess-new-created');
  });

});
