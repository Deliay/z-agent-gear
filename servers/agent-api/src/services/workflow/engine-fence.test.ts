import { describe, it, expect, vi, beforeEach } from 'vitest';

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
});
