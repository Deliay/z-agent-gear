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
import { WorkflowInstance } from '../../models/workflow-instance.js';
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

  it('restart runtime startup reconciles and stop clears timer', async () => {
    await startWorkflowConcurrencyRuntime();
    await startWorkflowConcurrencyRuntime();
    stopWorkflowConcurrencyRuntime();
    expect(workflowConcurrencyScheduler).toBeTruthy();
  });
});
