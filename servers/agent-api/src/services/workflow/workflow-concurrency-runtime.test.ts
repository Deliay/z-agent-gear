import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { workflowEngine } from './engine.js';
import {
  registerWorkflowConcurrencyRuntimeAdapters,
  startWorkflowConcurrencyRuntime,
  stopWorkflowConcurrencyRuntime,
} from './workflow-concurrency-runtime.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';
import { drainSiblingQueued, activateClaimedInstance } from './workflow-concurrency-runtime.js';
import { getWorkspaceContext } from '../workspace-context.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Controller } from '../../models/controller.js';
import { WorkflowConcurrencyState } from '../../models/workflow-concurrency-state.js';

let server: MongoMemoryServer;
const hooks = {
  onNodeStart: vi.fn(async (_instance: any, node: any) => {
    node.sessionId = new mongoose.Types.ObjectId();
  }),
  onNodeRework: vi.fn(),
  onNodeResume: vi.fn(),
  onNodeDone: vi.fn(),
  onNodeRestart: vi.fn(),
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-concurrency-runtime-test'));
  await WorkflowConcurrencyState.init();
  workflowEngine.clearHooks();
  workflowEngine.registerHooks(hooks);
  registerWorkflowConcurrencyRuntimeAdapters();
}, 60_000);

afterAll(async () => {
  stopWorkflowConcurrencyRuntime();
  workflowEngine.clearHooks();
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await Promise.all([
    mongoose.connection.db!.collection('controllers').deleteMany({}),
    mongoose.connection.db!.collection('workflowinstances').deleteMany({}),
    mongoose.connection.db!.collection('workflowconcurrencystates').deleteMany({}),
    mongoose.connection.db!.collection('workspaces').deleteMany({}),
    mongoose.connection.db!.collection('tenants').deleteMany({}),
  ]);
});

const oid = () => new mongoose.Types.ObjectId();

async function seed(controllerId: mongoose.Types.ObjectId, workspaceId: mongoose.Types.ObjectId) {
  const userId = oid();
  const tenantId = userId;
  await mongoose.connection.db!.collection('workspaces').insertOne({
    _id: workspaceId,
    tenantId,
    type: 'global',
    name: 'global',
  });
  await mongoose.connection.db!.collection('controllers').insertOne({
    _id: controllerId,
    userId,
    tenantId,
    workspaceId,
    hostname: 'h',
    type: 'local',
    status: 'online',
    keyId: oid(),
    version: '1.0.0',
    maxConcurrentWorkflows: 1,
  });
  const create = async (name: string) =>
    WorkflowInstance.create({
      userId,
      tenantId,
      controllerId,
      workingDirectoryId: workspaceId,
      workspaceId,
      resourceWorkspaceId: workspaceId,
      name,
      nodes: [
        { nodeId: 'h1', nodeKey: 'h1', type: 'HUMAN', name: 'H', stage: 'S', status: 'READY', dependsOn: [], reworkCount: 0 },
        {
          nodeId: 'a1',
          nodeKey: 'a1',
          type: 'AI',
          name: 'A',
          stage: 'S',
          status: 'INITIALIZING',
          dependsOn: ['h1'],
          reworkCount: 0,
          prompts: ['x'],
          agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
        },
      ],
    });
  const w1 = await create('w1');
  const w2 = await create('w2');
  return { w1, w2 };
}

describe('workflow concurrency runtime + engine integration', () => {
  it('acquires/holds slot, queues second workflow, and wakes FIFO head after release with workspace restore', async () => {
    const controllerId = oid();
    const workspaceId = oid();
    const { w1, w2 } = await seed(controllerId, workspaceId);

    await workflowEngine.transitionSequence(String(w1._id), [
      { nodeId: 'h1', event: 'start' },
      { nodeId: 'h1', event: 'complete', payload: { artifacts: [{ title: '输入', value: 'go' }] } },
    ]);
    let doc1 = await WorkflowInstance.findById(w1._id).lean();
    let doc2 = await WorkflowInstance.findById(w2._id).lean();
    expect(doc1!.nodes[1].status).toBe('RUNNING');
    expect(doc1!.concurrencySlotHeld).toBe(true);
    expect(doc1!.nodes[1].sessionId).toBeTruthy();
    expect(doc2!.nodes[1].status).toBe('INITIALIZING');

    await workflowEngine.transitionSequence(String(w2._id), [
      { nodeId: 'h1', event: 'start' },
      { nodeId: 'h1', event: 'complete', payload: { artifacts: [{ title: '输入', value: 'go' }] } },
    ]);
    doc1 = await WorkflowInstance.findById(w1._id).lean();
    doc2 = await WorkflowInstance.findById(w2._id).lean();
    expect(doc2!.nodes[1].status).toBe('QUEUED');
    expect(doc2!.queueControllerId?.toString()).toBe(String(controllerId));
    expect(typeof doc2!.queueSeq).toBe('number');

    // Complete w1 AI -> releases slot -> wake -> runtime claims w2 -> RUNNING
    await workflowEngine.transition(String(w1._id), 'a1', 'complete', { artifacts: [{ title: '结果', value: 'ok' }] });
    doc1 = await WorkflowInstance.findById(w1._id).lean();
    expect(doc1!.concurrencySlotHeld).toBe(false);
    await vi.waitFor(async () => {
      const fresh = await WorkflowInstance.findById(w2._id).lean();
      expect(fresh!.nodes[1].status).toBe('RUNNING');
      expect(fresh!.concurrencySlotHeld).toBe(true);
      expect(fresh!.queueSeq).toBeNull();
      expect(fresh!.queueClaimedAt).toBeNull();
      expect(fresh!.nodes[1].sessionId).toBeTruthy();
      expect(fresh!.nodes[1].queuedAt).toBeNull();
    }, { timeout: 10_000, interval: 100 });
  });

  it('restart runtime startup reconciles (clears stale claim) and stop clears timer', async () => {
    const controllerId = oid();
    const workspaceId = oid();
    const { w2 } = await seed(controllerId, workspaceId);
    await WorkflowInstance.updateOne(
      { _id: w2._id },
      {
        $set: {
          queueControllerId: controllerId,
          queueSeq: 1,
          queueQueuedAt: new Date(),
          queueClaimedAt: new Date(),
          queueClaimExpiresAt: new Date(Date.now() + 120_000),
          queueClaimToken: 'stale',
          'nodes.1.status': 'QUEUED',
        },
      },
    );
    await startWorkflowConcurrencyRuntime();
    const fresh = await WorkflowInstance.findById(w2._id).lean();
    expect(fresh?.queueClaimedAt).toBeNull();
    expect(fresh?.queueClaimToken).toBeNull();
    await startWorkflowConcurrencyRuntime();
    stopWorkflowConcurrencyRuntime();
    await startWorkflowConcurrencyRuntime();
    stopWorkflowConcurrencyRuntime();
    expect(workflowConcurrencyScheduler).toBeTruthy();
  });

  it('sibling drain pauses while controller offline and resumes when online (no FAILED)', async () => {
    const controllerId = oid();
    const workspaceId = oid();
    const { w1 } = await seed(controllerId, workspaceId);
    await WorkflowInstance.updateOne(
      { _id: w1._id },
      {
        $set: {
          concurrencySlotHeld: true,
          concurrencySlotAcquiredAt: new Date(),
          queueControllerId: controllerId,
          queueSeq: 2,
          queueQueuedAt: new Date(),
          'nodes.0.status': 'DONE',
        },
      },
    );
    const doc = await WorkflowInstance.findById(w1._id);
    doc!.nodes[1].status = 'QUEUED' as never;
    (doc!.nodes[1] as any).queueIntent = 'START';
    (doc!.nodes[1] as any).queueTargetStatus = 'RUNNING';
    await doc!.save();
    await mongoose.connection.db!.collection('controllers').updateOne(
      { _id: controllerId },
      { $set: { status: 'offline' } },
    );
    await drainSiblingQueued(String(w1._id));
    let fresh = await WorkflowInstance.findById(w1._id).lean();
    expect(fresh?.nodes[1].status).toBe('QUEUED');
    await mongoose.connection.db!.collection('controllers').updateOne(
      { _id: controllerId },
      { $set: { status: 'online' } },
    );
    await drainSiblingQueued(String(w1._id));
    fresh = await WorkflowInstance.findById(w1._id).lean();
    expect(fresh?.nodes[1].status).toBe('RUNNING');
    expect(fresh?.nodes[1].sessionId).toBeTruthy();
    expect(fresh?.queueSeq).toBeNull();
  });

  it('skips activation and clears claim on token/queueSeq mismatch while keeping queue position', async () => {
    const controllerId = oid();
    const workspaceId = oid();
    const { w1 } = await seed(controllerId, workspaceId);
    await WorkflowInstance.updateOne(
      { _id: w1._id },
      {
        $set: {
          queueControllerId: controllerId,
          queueSeq: 1,
          queueQueuedAt: new Date(),
          queueClaimedAt: new Date(),
          queueClaimExpiresAt: new Date(Date.now() + 120_000),
          queueClaimToken: 'right-token',
          'nodes.1.status': 'QUEUED',
        },
      },
    );
    await activateClaimedInstance({
      instanceId: String(w1._id),
      controllerId: String(controllerId),
      queueSeq: 2,
      claimToken: 'wrong-token',
    });
    const fresh = await WorkflowInstance.findById(w1._id).lean();
    expect(fresh?.nodes[1].status).toBe('QUEUED');
    expect(fresh?.queueSeq).toBe(1);
    // 错误 token/seq 的激活调用被跳过，且不得清掉有效预约
    expect(fresh?.queueClaimedAt).not.toBeNull();
    expect(fresh?.queueClaimToken).toBe('right-token');
  });

  it('team tenant (tenantId != userId) restores persisted tenant/workspace context without resourceWorkspaceId', async () => {
    const controllerId = oid();
    const globalWs = oid();
    const personalUserId = oid();
    const teamTenantId = oid();
    await mongoose.connection.db!.collection('workspaces').insertOne({
      _id: globalWs,
      tenantId: teamTenantId,
      type: 'global',
      name: 'team-global',
    });
    await mongoose.connection.db!.collection('controllers').insertOne({
      _id: controllerId,
      userId: personalUserId,
      tenantId: teamTenantId,
      workspaceId: globalWs,
      hostname: 'h',
      type: 'local',
      status: 'online',
      keyId: oid(),
      version: '1.0.0',
      maxConcurrentWorkflows: 1,
    });
    const instance = await WorkflowInstance.create({
      userId: personalUserId,
      tenantId: teamTenantId,
      controllerId,
      workingDirectoryId: oid(),
      workspaceId: oid(),
      resourceWorkspaceId: null,
      name: 'team-wf',
      nodes: [
        { nodeId: 'a1', nodeKey: 'a1', type: 'AI', name: 'A', stage: 'S', status: 'INITIALIZING', dependsOn: [], reworkCount: 0, prompts: ['x'], agentConfig: { acpServerType: 'opencode', initNewWorktree: false } },
      ],
      queueControllerId: controllerId,
      queueSeq: 1,
      queueQueuedAt: new Date(),
      queueClaimedAt: new Date(),
      queueClaimExpiresAt: new Date(Date.now() + 120_000),
      queueClaimToken: 'team-token',
    });
    await WorkflowInstance.collection.updateOne(
      { _id: instance._id },
      { $set: { 'nodes.0.status': 'QUEUED', 'nodes.0.queueIntent': 'START', 'nodes.0.queueTargetStatus': 'RUNNING' } },
    );
    let capturedContext: ReturnType<typeof getWorkspaceContext>;
    let capturedUserId: string | null = null;
    workflowEngine.clearHooks();
    workflowEngine.registerHooks({
      onNodeStart: async (inst: any, node: any) => {
        capturedContext = getWorkspaceContext();
        capturedUserId = String(inst.userId);
        node.sessionId = new mongoose.Types.ObjectId();
        await mongoose.connection.db!.collection('sessions').insertOne({
          _id: node.sessionId,
          userId: inst.userId,
          tenantId: new mongoose.Types.ObjectId(capturedContext!.tenantId),
          workspaceId: new mongoose.Types.ObjectId(capturedContext!.id),
          workflowInstanceId: inst._id,
        });
      },
    });
    const preCheck = await WorkflowInstance.collection.findOne({ _id: instance._id });
    expect(preCheck?.nodes[0].status).toBe('QUEUED');
    expect(preCheck?.queueClaimToken).toBe('team-token');
    expect(preCheck?.queueControllerId?.toString()).toBe(String(controllerId));
    await activateClaimedInstance({
      instanceId: String(instance._id),
      controllerId: String(controllerId),
      queueSeq: 1,
      claimToken: 'team-token',
    });
    workflowEngine.clearHooks();
    workflowEngine.registerHooks(hooks);
    expect(capturedContext?.tenantId).toBe(String(teamTenantId));
    expect(capturedContext?.id).toBe(String(globalWs));
    expect(capturedUserId).toBe(String(personalUserId));
    const fresh = await WorkflowInstance.findById(instance._id).lean();
    expect(fresh?.nodes[0].status).toBe('RUNNING');
    const sessionDoc = await mongoose.connection.db!.collection('sessions').findOne({ _id: fresh?.nodes[0].sessionId as mongoose.Types.ObjectId });
    expect(String(sessionDoc?.tenantId)).toBe(String(teamTenantId));
    expect(String(sessionDoc?.userId)).toBe(String(personalUserId));
    expect(String(sessionDoc?.workspaceId)).toBe(String(globalWs));
  });
  it('drainSiblingQueued 清理残留队列标记仅 top-level 字段级条件写，不覆盖读取后并发自动重试推进的 nodes epoch/retry 字段', async () => {
    const controllerId = oid();
    const workspaceId = oid();
    const { w1 } = await seed(controllerId, workspaceId);
    await WorkflowInstance.updateOne(
      { _id: w1._id },
      {
        $set: {
          concurrencySlotHeld: true,
          concurrencySlotAcquiredAt: new Date(),
          queueControllerId: controllerId,
          queueSeq: 5,
          queueQueuedAt: new Date(),
          queueClaimedAt: null,
          queueClaimExpiresAt: null,
          queueClaimToken: null,
        },
      },
    );
    const originalFindById = Controller.findById.bind(Controller);
    const findSpy = vi.spyOn(Controller, 'findById').mockImplementation(((...args: any[]) => {
      const query = originalFindById(...args) as any;
      return {
        select: () => ({
          lean: async () => {
            // 模拟 drain 读取实例后、落库前，自动重试 CAS 推进 nodes 字段
            await mongoose.connection.db!.collection('workflowinstances').updateOne(
              { _id: w1._id },
              {
                $set: {
                  'nodes.1.executionEpoch': 9,
                  'nodes.1.retryCount': 4,
                  'nodes.1.retryPhase': 'RECONNECTING',
                  'nodes.1.nextRetryAt': new Date(Date.now() + 60_000),
                },
              },
            );
            return { status: 'online' };
          },
        }),
      };
    }) as never);
    try {
      await drainSiblingQueued(String(w1._id));
    } finally {
      findSpy.mockRestore();
    }
    const raw = await WorkflowInstance.collection.findOne({ _id: w1._id });
    // 并发自动重试写入的新字段全部保留
    expect(raw!.nodes[1].executionEpoch).toBe(9);
    expect(raw!.nodes[1].retryCount).toBe(4);
    expect(raw!.nodes[1].retryPhase).toBe('RECONNECTING');
    expect(raw!.nodes[1].nextRetryAt).toBeInstanceOf(Date);
    // 残留 top-level 队列标记被条件清理；nodes 旧快照未回写
    expect(raw!.queueSeq).toBeNull();
    expect(raw!.queueControllerId).toBeNull();
    expect(raw!.queueQueuedAt).toBeNull();
    expect(raw!.queueClaimedAt).toBeNull();
    expect(raw!.nodes[1].status).toBe('INITIALIZING');
  });

});
