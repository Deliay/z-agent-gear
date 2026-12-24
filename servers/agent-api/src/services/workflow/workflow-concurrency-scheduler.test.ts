import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { runWithWorkspace } from '../workspace-context.js';
import { WorkflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';

let server: MongoMemoryServer;
let scheduler: WorkflowConcurrencyScheduler;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-scheduler-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;
const oid = () => new mongoose.Types.ObjectId();

beforeEach(async () => {
  scheduler = new WorkflowConcurrencyScheduler();
  await Promise.all([
    db().collection('controllers').deleteMany({}),
    db().collection('workflowinstances').deleteMany({}),
    db().collection('workflowconcurrencystates').deleteMany({}),
    db().collection('workspaces').deleteMany({}),
  ]);
});

async function seedController(overrides: Record<string, unknown> = {}) {
  const id = oid();
  await db().collection('controllers').insertOne({
    _id: id,
    userId: oid(),
    tenantId: oid(),
    hostname: 'h',
    type: 'local',
    status: 'online',
    keyId: oid(),
    version: '1.0.0',
    maxConcurrentWorkflows: 1,
    ...overrides,
  });
  return String(id);
}

async function seedInstance(controllerId: string, overrides: Record<string, unknown> = {}) {
  const id = oid();
  const now = new Date();
  await db().collection('workflowinstances').insertOne({
    _id: id,
    userId: oid(),
    tenantId: oid(),
    controllerId: new mongoose.Types.ObjectId(controllerId),
    workingDirectoryId: oid(),
    workspaceId: oid(),
    resourceWorkspaceId: oid(),
    name: `wf-${id.toString().slice(-4)}`,
    nodes: [{ nodeId: 'n1', nodeKey: 'n1', type: 'AI', name: 'AI', status: 'READY', dependsOn: [], reworkCount: 0 }],
    concurrencySlotHeld: false,
    concurrencySlotAcquiredAt: null,
    queueControllerId: null,
    queueSeq: null,
    queueQueuedAt: null,
    queueClaimedAt: null,
    queueClaimExpiresAt: null,
    queueClaimToken: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
  return String(id);
}

function gateInput(instanceId: string, controllerId: string, overrides: Record<string, unknown> = {}) {
  return {
    instance: {
      _id: instanceId,
      controllerId,
      concurrencySlotHeld: false,
      nodes: [],
      ...overrides,
    },
    node: { nodeId: 'n1', type: 'AI', status: 'READY', dependsOn: [] },
    intent: 'START' as const,
    targetStatus: 'RUNNING' as const,
  };
}

describe('WorkflowConcurrencyScheduler core (Issue #882)', () => {
  it('acquires slot when online and under limit, queues FIFO with monotonic seq when full', async () => {
    const controllerId = await seedController({ maxConcurrentWorkflows: 1 });
    const w1 = await seedInstance(controllerId);
    const w2 = await seedInstance(controllerId);
    const w3 = await seedInstance(controllerId);

    const r1 = await scheduler.gateControlledActivation(gateInput(w1, controllerId));
    expect(r1.outcome).toBe('ACQUIRED');
    const stored1 = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(w1) });
    expect(stored1?.concurrencySlotHeld).toBe(true);

    const r2 = await scheduler.gateControlledActivation(gateInput(w2, controllerId));
    expect(r2).toMatchObject({ outcome: 'QUEUED', queueSeq: 1, reuseExisting: false });
    const r3 = await scheduler.gateControlledActivation(gateInput(w3, controllerId));
    expect(r3).toMatchObject({ outcome: 'QUEUED', queueSeq: 2, reuseExisting: false });

    const stored2 = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(w2) });
    expect(stored2?.queueControllerId?.toString()).toBe(controllerId);
    expect(stored2?.queueSeq).toBe(1);
    expect(stored2?.queueQueuedAt).toBeInstanceOf(Date);
  });

  it('returns INHERIT when slot already held without touching controller lock/db', async () => {
    const controllerId = await seedController({ status: 'offline' });
    const w1 = await seedInstance(controllerId, { concurrencySlotHeld: true });
    const result = await scheduler.gateControlledActivation(
      gateInput(w1, controllerId, { concurrencySlotHeld: true }),
    );
    expect(result).toEqual({ outcome: 'INHERIT' });
  });

  it('queues when controller offline even with free capacity', async () => {
    const controllerId = await seedController({ status: 'offline', maxConcurrentWorkflows: 3 });
    const w1 = await seedInstance(controllerId);
    const result = await scheduler.gateControlledActivation(gateInput(w1, controllerId));
    expect(result.outcome).toBe('QUEUED');
  });

  it('reuses existing queue item for same instance cascade', async () => {
    const controllerId = await seedController();
    await seedInstance(controllerId, { concurrencySlotHeld: true });
    const w1 = await seedInstance(controllerId);
    const first = await scheduler.gateControlledActivation(gateInput(w1, controllerId));
    expect(first.outcome).toBe('QUEUED');
    if (first.outcome !== 'QUEUED') throw new Error('expected queued');
    const second = await scheduler.gateControlledActivation(
      gateInput(w1, controllerId, {
        queueControllerId: first.controllerId,
        queueSeq: first.queueSeq,
        queueQueuedAt: first.queueQueuedAt,
        queueClaimedAt: null,
      }),
    );
    expect(second).toMatchObject({ outcome: 'QUEUED', queueSeq: first.queueSeq, reuseExisting: true });
  });

  it('detaches caller request ALS during gate (read-only foreign workspace does not block counts)', async () => {
    const controllerId = await seedController();
    const active = await seedInstance(controllerId, { concurrencySlotHeld: true });
    const waiting = await seedInstance(controllerId);
    const result = await runWithWorkspace(
      { id: oid().toString(), tenantId: oid().toString(), type: 'global', role: 'developer', readOnly: true, globalWorkspaceId: oid().toString() },
      () => scheduler.gateControlledActivation(gateInput(waiting, controllerId)),
    );
    expect(result.outcome).toBe('QUEUED');
    expect(active).toBeTruthy();
  });

  it('controls rollback conditionally (protects active persisted nodes)', async () => {
    const controllerId = await seedController();
    const empty = await seedInstance(controllerId, { concurrencySlotHeld: true, concurrencySlotAcquiredAt: new Date('2026-01-01T00:00:00Z') });
    expect(await scheduler.rollbackAttemptedSlot(empty, new Date('2026-01-01T00:00:00Z'))).toBe(true);
    const after = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(empty) });
    expect(after?.concurrencySlotHeld).toBe(false);

    const active = await seedInstance(controllerId, {
      concurrencySlotHeld: true,
      concurrencySlotAcquiredAt: new Date('2026-01-01T00:00:00Z'),
      nodes: [{ nodeId: 'n1', type: 'AI', status: 'RUNNING', dependsOn: [] }],
    });
    expect(await scheduler.rollbackAttemptedSlot(active, new Date('2026-01-01T00:00:00Z'))).toBe(false);
    const afterActive = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(active) });
    expect(afterActive?.concurrencySlotHeld).toBe(true);

    const queued = await seedInstance(controllerId, { queueSeq: 7, queueControllerId: new mongoose.Types.ObjectId(controllerId) });
    expect(await scheduler.rollbackAttemptedQueue(queued, 7)).toBe(true);
    const afterQueued = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(queued) });
    expect(afterQueued?.queueSeq).toBeNull();
  });

  it('drains FIFO head via claim CAS then adapter, and stops when capacity full', async () => {
    const controllerId = await seedController({ maxConcurrentWorkflows: 1 });
    const w1 = await seedInstance(controllerId);
    const w2 = await seedInstance(controllerId, { queueControllerId: new mongoose.Types.ObjectId(controllerId), queueSeq: 1, queueQueuedAt: new Date() });
    await db().collection('workflowinstances').updateOne(
      { _id: new mongoose.Types.ObjectId(w1) },
      { $set: { queueControllerId: new mongoose.Types.ObjectId(controllerId), queueSeq: 2, queueQueuedAt: new Date() } },
    );
    const calls: Array<{ instanceId: string; queueSeq: number; claimToken: string }> = [];
    scheduler.setActivationAdapter(async (input) => {
      calls.push(input);
      const doc = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(input.instanceId) });
      expect(doc?.queueClaimedAt).toBeInstanceOf(Date);
      expect(doc?.queueClaimExpiresAt).toBeInstanceOf(Date);
      expect(doc?.queueClaimToken).toBe(input.claimToken);
      await db().collection('workflowinstances').updateOne(
        { _id: new mongoose.Types.ObjectId(input.instanceId) },
        { $set: { concurrencySlotHeld: true, queueControllerId: null, queueSeq: null, queueQueuedAt: null, queueClaimedAt: null, queueClaimExpiresAt: null, queueClaimToken: null } },
      );
    });
    await scheduler.drainController(controllerId);
    expect(calls).toHaveLength(1);
    expect(calls[0].instanceId).toBe(w2);
    expect(calls[0].queueSeq).toBe(1);
  });

  it('reconcileStartup unconditionally recovers claims and keeps queue position; periodic only recovers expired', async () => {
    const controllerId = await seedController({ maxConcurrentWorkflows: 1 });
    const now = Date.now();
    const w1 = await seedInstance(controllerId, {
      queueControllerId: new mongoose.Types.ObjectId(controllerId),
      queueSeq: 3,
      queueQueuedAt: new Date(now),
      queueClaimedAt: new Date(now),
      queueClaimExpiresAt: new Date(now + 120_000),
      queueClaimToken: 'token-1',
    });
    await scheduler.reconcileStartup();
    const afterStartup = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(w1) });
    expect(afterStartup?.queueClaimedAt).toBeNull();
    expect(afterStartup?.queueClaimToken).toBeNull();
    expect(afterStartup?.queueSeq).toBe(3);

    await db().collection('workflowinstances').updateOne(
      { _id: new mongoose.Types.ObjectId(w1) },
      { $set: { queueClaimedAt: new Date(now), queueClaimExpiresAt: new Date(now + 120_000), queueClaimToken: 'fresh' } },
    );
    await scheduler.reconcilePeriodic();
    const afterFresh = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(w1) });
    expect(afterFresh?.queueClaimedAt).toBeInstanceOf(Date);
    expect(afterFresh?.queueClaimToken).toBe('fresh');

    await db().collection('workflowinstances').updateOne(
      { _id: new mongoose.Types.ObjectId(w1) },
      { $set: { queueClaimedAt: new Date(now - 130_000), queueClaimExpiresAt: new Date(now - 10_000), queueClaimToken: 'stale' } },
    );
    await scheduler.reconcilePeriodic();
    const afterExpired = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(w1) });
    expect(afterExpired?.queueClaimedAt).toBeNull();
    expect(afterExpired?.queueClaimToken).toBeNull();
  });

  it('serializes concurrent gate calls in controller lock without over-issuing slots', async () => {
    const controllerId = await seedController({ maxConcurrentWorkflows: 2 });
    const ids = await Promise.all(Array.from({ length: 5 }, () => seedInstance(controllerId)));
    const results = await Promise.all(
      ids.map((id) => scheduler.gateControlledActivation(gateInput(id, controllerId))),
    );
    expect(results.filter((r) => r.outcome === 'ACQUIRED')).toHaveLength(2);
    const queued = results.filter((r) => r.outcome === 'QUEUED') as Array<{ queueSeq: number }>;
    expect(queued).toHaveLength(3);
    expect(queued.map((r) => r.queueSeq).sort()).toEqual([1, 2, 3]);
    const active = await db().collection('workflowinstances').countDocuments({
      controllerId: new mongoose.Types.ObjectId(controllerId),
      concurrencySlotHeld: true,
    });
    expect(active).toBe(2);
  });

  it('reuses existing claimed queue item inside controller lock without consuming nextQueueSeq or clearing claim', async () => {
    const controllerId = await seedController({ maxConcurrentWorkflows: 1 });
    const claimedAt = new Date();
    const expiresAt = new Date(claimedAt.getTime() + 120_000);
    const w1 = await seedInstance(controllerId, {
      queueControllerId: new mongoose.Types.ObjectId(controllerId),
      queueSeq: 4,
      queueQueuedAt: claimedAt,
      queueClaimedAt: claimedAt,
      queueClaimExpiresAt: expiresAt,
      queueClaimToken: 'inflight-token',
    });
    // 模拟内存实例队列字段陈旧（queueSeq 已加载但 claim 尚未加载）：控制器锁内读 DB 保留在途 claim
    const result = await scheduler.gateControlledActivation(
      gateInput(w1, controllerId, {
        queueControllerId: controllerId,
        queueSeq: 4,
        queueQueuedAt: claimedAt,
        queueClaimedAt: null,
        queueClaimExpiresAt: null,
        queueClaimToken: null,
      }),
    );
    expect(result).toMatchObject({
      outcome: 'QUEUED',
      queueSeq: 4,
      reuseExisting: true,
      queueClaimToken: 'inflight-token',
    });
    if (result.outcome === 'QUEUED') {
      expect(result.queueClaimedAt?.getTime()).toBe(claimedAt.getTime());
      expect(result.queueClaimExpiresAt?.getTime()).toBe(expiresAt.getTime());
    }
    const state = await db().collection('workflowconcurrencystates').findOne({ controllerId: new mongoose.Types.ObjectId(controllerId) });
    expect(state).toBeNull();
    const doc = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(w1) });
    expect(doc?.queueClaimToken).toBe('inflight-token');
    expect(doc?.queueSeq).toBe(4);
  });

  it('startup reconcile preserves internal drain marker queue item when queued siblings remain', async () => {
    const controllerId = await seedController({ maxConcurrentWorkflows: 1 });
    const now = new Date();
    const w1 = await seedInstance(controllerId, {
      concurrencySlotHeld: true,
      concurrencySlotAcquiredAt: now,
      queueControllerId: new mongoose.Types.ObjectId(controllerId),
      queueSeq: 8,
      queueQueuedAt: now,
      queueClaimedAt: now,
      queueClaimExpiresAt: new Date(now.getTime() + 120_000),
      queueClaimToken: 'claim-token',
      nodes: [
        { nodeId: 'n1', nodeKey: 'n1', type: 'AI', name: 'AI1', status: 'RUNNING', dependsOn: [], reworkCount: 0 },
        { nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: 'AI2', status: 'QUEUED', dependsOn: [], reworkCount: 0, queueIntent: 'START', queueTargetStatus: 'RUNNING' },
      ],
    });
    await scheduler.reconcileStartup();
    const doc = await db().collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(w1) });
    expect(doc?.concurrencySlotHeld).toBe(true);
    expect(doc?.queueSeq).toBe(8);
    expect(doc?.queueControllerId?.toString()).toBe(controllerId);
    expect(doc?.queueClaimedAt).toBeNull();
    expect(doc?.queueClaimToken).toBeNull();
    const state = await db().collection('workflowconcurrencystates').findOne({ controllerId: new mongoose.Types.ObjectId(controllerId) });
    expect(state).toBeNull();
  });

  it('periodic reconcile drains waiting queue when controller becomes online (offline -> online recovery)', async () => {
    const controllerId = await seedController({ status: 'offline', maxConcurrentWorkflows: 1 });
    const w1 = await seedInstance(controllerId, {
      queueControllerId: new mongoose.Types.ObjectId(controllerId),
      queueSeq: 1,
      queueQueuedAt: new Date(),
    });
    const calls: string[] = [];
    scheduler.setActivationAdapter(async (input) => {
      calls.push(input.instanceId);
      await db().collection('workflowinstances').updateOne(
        { _id: new mongoose.Types.ObjectId(input.instanceId) },
        { $set: { concurrencySlotHeld: true, queueControllerId: null, queueSeq: null, queueQueuedAt: null, queueClaimedAt: null, queueClaimExpiresAt: null, queueClaimToken: null } },
      );
    });
    await scheduler.reconcilePeriodic();
    expect(calls).toEqual([]);
    await db().collection('controllers').updateOne(
      { _id: new mongoose.Types.ObjectId(controllerId) },
      { $set: { status: 'online' } },
    );
    await scheduler.reconcilePeriodic();
    expect(calls).toEqual([w1]);
  });
});
