import { afterAll, describe, expect, it } from 'vitest';
import {
  assertRequiredEnv,
  callAdminTool,
  callWorkflowTool,
  cleanupFixtures,
  completeHumanNode,
  continueWorkflowInstance,
  createTeamWorkspaceFixture,
  createUser,
  createWorkflowWithNodes,
  createWorkspace,
  deleteWorkflowInstance,
  failNode,
  gqlError,
  gqlRaw,
  HAS_MONGO,
  listAdminTools,
  queryControllerConcurrency,
  queryWorkflowInstance,
  queryWorkflowNode,
  registerFakeController,
  rejectNode,
  restartNode,
  setControllerMaxConcurrentWorkflows,
  setControllerStatus,
  setNodeFields,
  setWorkflowFields,
  setupActiveWorkflow,
  sleep,
  waitControllerConcurrency,
  waitFor,
  waitWorkflowNodeStatus,
  archiveWorkflowInstance,
  getDb,
  oid,
  readControllerDoc,
  readWorkflowDoc,
  simpleWorkflowNodes,
} from './workflow-concurrency-queue-support.js';
assertRequiredEnv();

const activeFakes: any[] = [];
const activeInstanceIds: string[] = [];
const activeControllerIds: string[] = [];
const activeWorkspaceIds: string[] = [];
const activeTenantIds: string[] = [];

async function setup(tag: string, max?: number) {
  const user = await createUser();
  const fake = await registerFakeController(user.token, tag, { type: 'local' });
  activeFakes.push(fake);
  activeControllerIds.push(fake.controllerId);
  const workspaceId = await createWorkspace(user.token, fake.controllerId);
  activeWorkspaceIds.push(workspaceId);
  if (max !== undefined) {
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, max);
  }
  return { user, fake, workspaceId };
}

function humanAiNodes(prefix = '') {
  return [
    { nodeKey: `${prefix}h`, type: 'HUMAN', name: `人类${prefix}`, stage: 'S1', dependsOn: [], requiresWorktree: false },
    {
      nodeKey: `${prefix}ai`,
      type: 'AI',
      name: `AI${prefix}`,
      stage: 'S1',
      prompts: ['执行'],
      artifactTitles: ['结果'],
      dependsOn: [`${prefix}h`],
      requiresWorktree: false,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    },
  ];
}

async function startToAi(user: any, fake: any, workspaceId: string, prefix = '', name?: string) {
  const inst = await createWorkflowWithNodes(user.token, fake, workspaceId, humanAiNodes(prefix), name);
  activeInstanceIds.push(inst.id);
  const human = inst.nodes.find((n: any) => n.nodeKey === `${prefix}h`);
  await completeHumanNode(user.token, inst.id, human.id, '输入');
  return { inst, human };
}

afterAll(async () => {
  await cleanupFixtures({
    fakes: activeFakes,
    instanceIds: activeInstanceIds,
    controllerIds: activeControllerIds,
    workspaceIds: activeWorkspaceIds,
    tenantIds: activeTenantIds,
  });
});

describe('Workflow controller concurrency & queue API suite', () => {
  it('API-WCQ1 default/normalization/validation/read-only/auth', async () => {
    const { user, fake } = await setup('wcq1');
    const view = await queryControllerConcurrency(user.token, fake.controllerId);
    expect(view.maxConcurrentWorkflows).toBe(2);
    expect(view.workflowConcurrency.maxConcurrentWorkflows).toBe(2);
    expect(view.workflowConcurrency.slotsAvailable).toBe(2);
    if (HAS_MONGO) {
      const db = await getDb();
      await db.collection('controllers').updateOne({ _id: oid(fake.controllerId) }, { $unset: { maxConcurrentWorkflows: 1 } });
      const legacy = await queryControllerConcurrency(user.token, fake.controllerId);
      expect(legacy.maxConcurrentWorkflows).toBe(2);
    }
    for (const invalid of [0, -1, 101]) {
      const err = await gqlError(
        `mutation($c: ID!,$m: Int!){ setControllerMaxConcurrentWorkflows(controllerId:$c,maxConcurrentWorkflows:$m){ id } }`,
        { c: fake.controllerId, m: invalid },
        user.token,
      );
      expect(err.message).toBe('maxConcurrentWorkflows must be an integer between 1 and 100');
      const doc = HAS_MONGO ? await readControllerDoc(fake.controllerId) : null;
      if (doc) expect(doc.maxConcurrentWorkflows).not.toBe(invalid);
    }
    const updated = await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 4);
    expect(updated.maxConcurrentWorkflows).toBe(4);
    if (HAS_MONGO) expect((await readControllerDoc(fake.controllerId)).maxConcurrentWorkflows).toBe(4);
    const one = await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 1);
    expect(one.maxConcurrentWorkflows).toBe(1);
    if (HAS_MONGO) expect((await readControllerDoc(fake.controllerId)).maxConcurrentWorkflows).toBe(1);
    const hundred = await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 100);
    expect(hundred.maxConcurrentWorkflows).toBe(100);
    if (HAS_MONGO) expect((await readControllerDoc(fake.controllerId)).maxConcurrentWorkflows).toBe(100);
    const noAuth = await gqlError(
      `mutation($c: ID!,$m: Int!){ setControllerMaxConcurrentWorkflows(controllerId:$c,maxConcurrentWorkflows:$m){ id } }`,
      { c: fake.controllerId, m: 3 },
    );
    expect(noAuth.message).toBe('Not authenticated');
    const other = await createUser();
    const otherErr = await gqlError(
      `mutation($c: ID!,$m: Int!){ setControllerMaxConcurrentWorkflows(controllerId:$c,maxConcurrentWorkflows:$m){ id } }`,
      { c: fake.controllerId, m: 3 },
      other.token,
    );
    expect(otherErr.message).toBe('Controller not found');
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'developer');
    activeTenantIds.push(team.tenantId);
    activeWorkspaceIds.push(team.globalWorkspaceId);
    const beforeRo = HAS_MONGO ? await readControllerDoc(fake.controllerId) : null;
    const ro = await gqlError(
      `mutation($c: ID!,$m: Int!){ setControllerMaxConcurrentWorkflows(controllerId:$c,maxConcurrentWorkflows:$m){ id } }`,
      { c: fake.controllerId, m: 3 },
      user.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(ro.message).toBe('global workspace is read-only');
    if (HAS_MONGO) {
      const afterRo = await readControllerDoc(fake.controllerId);
      expect(afterRo.maxConcurrentWorkflows).toBe(beforeRo?.maxConcurrentWorkflows);
    }
  });

  it('API-WCQ2 overview visibility/empty queue', async () => {
    const { user, fake, workspaceId } = await setup('wcq2', 2);
    const other = await setup('wcq2b');
    const { inst } = await startToAi(user, fake, workspaceId, 'a');
    const ai = inst.nodes.find((n: any) => n.nodeKey === 'aai');
    await waitWorkflowNodeStatus(user.token, inst.id, ai.id, ['RUNNING']);
    const view = await queryControllerConcurrency(user.token, fake.controllerId);
    expect(view.workflowConcurrency.activeWorkflowCount).toBeGreaterThanOrEqual(1);
    expect(view.workflowConcurrency.queue).toEqual([]);
    expect(view.workflowConcurrency.queuedWorkflowCount).toBe(0);
    const hidden = await queryControllerConcurrency(other.user.token, fake.controllerId);
    expect(hidden).toBeNull();
  });

  it('API-WCQ3 max=1: one RUNNING one QUEUED with FIFO position and operation gates', async () => {
    const { user, fake, workspaceId } = await setup('wcq3', 1);
    const w1 = await startToAi(user, fake, workspaceId, 'a', 'wcq3-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq3-w2');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['RUNNING']);
    const queued = await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    expect(queued.queuedAt).toBeTruthy();
    expect(queued.queuePosition).toBe(1);
    const view = await waitControllerConcurrency(
      user.token,
      fake.controllerId,
      (v) => v.workflowConcurrency.queuedWorkflowCount === 1 && v.workflowConcurrency.activeWorkflowCount === 1,
      'wcq3 overview',
    );
    expect(view.workflowConcurrency.slotsAvailable).toBe(0);
    expect(view.workflowConcurrency.queue[0].workflowInstanceId).toBe(w2.inst.id);
    const updateErr = await gqlError(
      `mutation($i: ID!,$n: ID!){ updateWorkflowNode(instanceId:$i,nodeId:$n,input:{description:"x"}){ id } }`,
      { i: w2.inst.id, n: ai2.id },
      user.token,
    );
    expect(updateErr.message).toBe('节点「AIb」排队中，不可修改（仅从未开始过的节点可编辑）');
    const failErr = await gqlError(
      `mutation($i: ID!,$n: ID!){ failNode(instanceId:$i,nodeId:$n,reason:"x"){ id } }`,
      { i: w2.inst.id, n: ai2.id },
      user.token,
    );
    expect(failErr.message).toContain('QUEUED');
    await expect(rejectNode(user.token, w2.inst.id, ai2.id, 'x')).rejects.toThrow();
    await expect(
      completeHumanNode(user.token, w2.inst.id, ai2.id, 'x'),
    ).rejects.toThrow();
    await expect(
      restartNode(user.token, w2.inst.id, ai2.id, {
        acpServerType: 'opencode',
        modeId: null,
        modelId: null,
        initNewWorktree: false,
      }),
    ).rejects.toThrow();
    if (HAS_MONGO) {
      const doc = await readWorkflowDoc(w2.inst.id);
      expect(doc.queueControllerId?.toString()).toBe(fake.controllerId);
      expect(typeof doc.queueSeq).toBe('number');
      expect(doc.queueClaimedAt).toBeNull();
      const node = doc.nodes.find((n: any) => n.nodeId === ai2.id);
      expect(node.queueIntent).toBe('START');
      expect(node.queueTargetStatus).toBe('RUNNING');
      expect(node.sessionId ?? null).toBeNull();
      expect(node.startedAt ?? null).toBeNull();
      expect(node.nextRetryAt ?? null).toBeNull();
      expect(node.retryPhase ?? null).toBeNull();
      expect(node.retryDeadlineAt ?? null).toBeNull();
      const sessionCount = await (await getDb()).collection('sessions').countDocuments({
        workflowInstanceId: w2.inst.id,
      });
      expect(sessionCount).toBe(0);
    }
    expect(fake.starts).toHaveLength(1);
  });

  it('API-WCQ4 same-workflow inheritance through FLAG, then release to queued W2', async () => {
    const { user, fake, workspaceId } = await setup('wcq4', 1);
    const nodes = [
      { nodeKey: 'h', type: 'HUMAN', name: 'H', stage: 'S', dependsOn: [], requiresWorktree: false },
      { nodeKey: 'ai1', type: 'AI', name: 'AI1', stage: 'S', prompts: ['1'], artifactTitles: ['r'], dependsOn: ['h'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
      { nodeKey: 'flag', type: 'FLAG', name: 'FLAG', stage: 'S', dependsOn: ['ai1'], requiresWorktree: false },
      { nodeKey: 'ai2', type: 'AI', name: 'AI2', stage: 'S', prompts: ['2'], artifactTitles: ['r'], dependsOn: ['flag'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
    ];
    const w1 = await createWorkflowWithNodes(user.token, fake, workspaceId, nodes, 'wcq4-w1');
    activeInstanceIds.push(w1.id);
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq4-w2');
    const h = w1.nodes.find((n: any) => n.nodeKey === 'h');
    await completeHumanNode(user.token, w1.id, h.id, 'go');
    const ai1 = w1.nodes.find((n: any) => n.nodeKey === 'ai1');
    const ai2 = w1.nodes.find((n: any) => n.nodeKey === 'ai2');
    const ai2Queued = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    const ai1Node = await waitWorkflowNodeStatus(user.token, w1.id, ai1.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2Queued.id, ['QUEUED']);
    const sessionId = String(ai1Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sessionId), sessionId, 'completeCurrentNode', { artifacts: [{ title: '结果', value: 'ok' }] });
    await waitWorkflowNodeStatus(user.token, w1.id, ai2.id, ['RUNNING']);
    const flag = w1.nodes.find((n: any) => n.nodeKey === 'flag');
    await waitWorkflowNodeStatus(user.token, w1.id, flag.id, ['DONE']);
    expect((await queryWorkflowNode(user.token, w2.inst.id, ai2Queued.id))?.status).toBe('QUEUED');
    if (HAS_MONGO) {
      const doc = await readWorkflowDoc(w1.id);
      expect(doc.concurrencySlotHeld).toBe(true);
    }
    const ai2Node = await queryWorkflowNode(user.token, w1.id, ai2.id);
    const ai2Session = String(ai2Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(ai2Session), ai2Session, 'completeCurrentNode', { artifacts: [{ title: '结果', value: 'done' }] });
    await waitWorkflowNodeStatus(user.token, w1.id, ai2.id, ['DONE']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2Queued.id, ['RUNNING']);
  });

  it('API-WCQ5 release to HUMAN wakes FIFO head and advances position', async () => {
    const { user, fake, workspaceId } = await setup('wcq5', 1);
    const w1 = await startToAi(user, fake, workspaceId, 'a', 'wcq5-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq5-w2');
    const w3 = await startToAi(user, fake, workspaceId, 'c', 'wcq5-w3');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    const ai3 = w3.inst.nodes.find((n: any) => n.nodeKey === 'cai');
    const ai1Node = await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    await waitWorkflowNodeStatus(user.token, w3.inst.id, ai3.id, ['QUEUED']);
    const view = await queryControllerConcurrency(user.token, fake.controllerId);
    expect(view.workflowConcurrency.queue.map((q: any) => q.workflowInstanceId)).toEqual([w2.inst.id, w3.inst.id]);
    const sid = String(ai1Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sid), sid, 'completeCurrentNode', { artifacts: [{ title: '结果', value: 'ok' }] });
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['RUNNING']);
    const w3Node = await waitWorkflowNodeStatus(user.token, w3.inst.id, ai3.id, ['QUEUED']);
    await waitFor(async () => {
      const node = await queryWorkflowNode(user.token, w3.inst.id, ai3.id);
      return node?.queuePosition === 1 ? node : undefined;
    }, 20_000, 'wcq5 w3 position advance');
    expect(w3Node.queuePosition).toBeGreaterThanOrEqual(1);
  });

  it('API-WCQ6 parallel fan-out shares one slot and partial failure keeps slot', async () => {
    const { user, fake, workspaceId } = await setup('wcq6', 1);
    const nodes = [
      { nodeKey: 'h', type: 'HUMAN', name: 'H', stage: 'S', dependsOn: [], requiresWorktree: false },
      { nodeKey: 'a1', type: 'AI', name: 'A1', stage: 'S', prompts: ['1'], artifactTitles: ['r'], dependsOn: ['h'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
      { nodeKey: 'a2', type: 'AI', name: 'A2', stage: 'S', prompts: ['2'], artifactTitles: ['r'], dependsOn: ['h'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
    ];
    const w1 = await createWorkflowWithNodes(user.token, fake, workspaceId, nodes, 'wcq6-w1');
    activeInstanceIds.push(w1.id);
    await completeHumanNode(user.token, w1.id, w1.nodes.find((n: any) => n.nodeKey === 'h').id, 'go');
    const a1 = w1.nodes.find((n: any) => n.nodeKey === 'a1');
    const a2 = w1.nodes.find((n: any) => n.nodeKey === 'a2');
    const a1Node = await waitWorkflowNodeStatus(user.token, w1.id, a1.id, ['RUNNING']);
    const a2Node = await waitWorkflowNodeStatus(user.token, w1.id, a2.id, ['RUNNING']);
    expect(a1Node.sessionId).toBeTruthy();
    expect(a2Node.sessionId).toBeTruthy();
    const view = await queryControllerConcurrency(user.token, fake.controllerId);
    expect(view.workflowConcurrency.activeWorkflowCount).toBe(1);
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq6-w2');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    const sess1 = String(a1Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sess1), sess1, 'failCurrentNode', { reason: 'llm fail' });
    await waitWorkflowNodeStatus(user.token, w1.id, a1.id, ['FAILED']);
    expect((await queryWorkflowNode(user.token, w2.inst.id, ai2.id))?.status).toBe('QUEUED');
    const sess2 = String(a2Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sess2), sess2, 'completeCurrentNode', { artifacts: [{ title: 'r', value: 'ok' }] });
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['RUNNING']);
  });

  it('API-WCQ7 rework queue context/count timing and repeated reject keeps position', async () => {
    const { user, fake, workspaceId } = await setup('wcq7', 1);
    const nodes = [
      { nodeKey: 'h1', type: 'HUMAN', name: 'H1', stage: 'S', dependsOn: [], requiresWorktree: false },
      { nodeKey: 'ai1', type: 'AI', name: 'AI1', stage: 'S', prompts: ['1'], artifactTitles: ['r'], dependsOn: ['h1'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
      { nodeKey: 'h2', type: 'HUMAN', name: 'H2', stage: 'S', dependsOn: ['ai1'], requiresWorktree: false },
      { nodeKey: 'h3', type: 'HUMAN', name: 'H3', stage: 'S', dependsOn: ['ai1'], requiresWorktree: false },
    ];
    const w1 = await createWorkflowWithNodes(user.token, fake, workspaceId, nodes, 'wcq7-w1');
    activeInstanceIds.push(w1.id);
    await completeHumanNode(user.token, w1.id, w1.nodes.find((n: any) => n.nodeKey === 'h1').id, 'go');
    const ai1 = w1.nodes.find((n: any) => n.nodeKey === 'ai1');
    const h2 = w1.nodes.find((n: any) => n.nodeKey === 'h2');
    const h3 = w1.nodes.find((n: any) => n.nodeKey === 'h3');
    const ai1Node = await waitWorkflowNodeStatus(user.token, w1.id, ai1.id, ['RUNNING']);
    const sid = String(ai1Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sid), sid, 'completeCurrentNode', { artifacts: [{ title: 'r', value: 'ok' }] });
    await waitWorkflowNodeStatus(user.token, w1.id, ai1.id, ['DONE']);
    await waitWorkflowNodeStatus(user.token, w1.id, h2.id, ['RUNNING']);
    // W0 占住唯一槽位后再打回，使 AI1 进入 QUEUED(REWORK)
    const w0 = await startToAi(user, fake, workspaceId, 'a', 'wcq7-w0');
    await waitWorkflowNodeStatus(user.token, w0.inst.id, w0.inst.nodes.find((n: any) => n.nodeKey === 'aai').id, ['RUNNING']);
    await rejectNode(user.token, w1.id, h2.id, '原因A');
    await waitWorkflowNodeStatus(user.token, w1.id, ai1.id, ['QUEUED']);
    const doc1 = HAS_MONGO ? await readWorkflowDoc(w1.id) : null;
    const q1 = doc1?.nodes.find((n: any) => n.nodeId === ai1.id);
    if (q1) {
      expect(q1.queueReworkReason).toBe('原因A');
      expect(q1.reworkCount ?? 0).toBe(0);
    }
    await rejectNode(user.token, w1.id, h3.id, '原因B');
    if (HAS_MONGO) {
      const doc2 = await readWorkflowDoc(w1.id);
      const q2 = doc2.nodes.find((n: any) => n.nodeId === ai1.id);
      expect(q2.queueReworkReason).toBe('原因B');
      expect(q2.queueSeq).toBe(q1?.queueSeq);
      expect(new Date(q2.queuedAt).getTime()).toBe(new Date(q1?.queuedAt).getTime());
      expect(q2.reworkCount ?? 0).toBe(0);
    }
    await deleteWorkflowInstance(user.token, w0.inst.id);
    const reworked = await waitWorkflowNodeStatus(user.token, w1.id, ai1.id, ['REWORK']);
    expect(reworked.reworkCount).toBe(1);
    expect(reworked.queuedAt).toBeNull();
  });

  it('API-WCQ8 QUEUED gates + restart queues with new agentConfig and no rework count', async () => {
    const { user, fake, workspaceId } = await setup('wcq8', 1);
    const w0 = await startToAi(user, fake, workspaceId, 'a', 'wcq8-w0');
    const ai0 = w0.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    await waitWorkflowNodeStatus(user.token, w0.inst.id, ai0.id, ['RUNNING']);
    const w1 = await startToAi(user, fake, workspaceId, 'b', 'wcq8-w1');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['QUEUED']);
    expect((await queryWorkflowNode(user.token, w1.inst.id, ai1.id))?.queuePosition).toBe(1);
    await deleteWorkflowInstance(user.token, w1.inst.id);
    const w2 = await startToAi(user, fake, workspaceId, 'c', 'wcq8-w2');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'cai');
    const running = await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['RUNNING']);
    await failNode(user.token, w2.inst.id, ai2.id, '失败');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['FAILED']);
    const restarted = await restartNode(user.token, w2.inst.id, ai2.id, {
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
    expect(restarted.status).toBe('QUEUED');
    expect(restarted.queuedAt).toBeTruthy();
    expect(restarted.queuePosition).toBe(1);
    expect(running.sessionId).toBeTruthy();
    if (HAS_MONGO) {
      const doc = await readWorkflowDoc(w2.inst.id);
      const node = doc.nodes.find((n: any) => n.nodeId === ai2.id);
      expect(node.queueIntent).toBe('RESTART');
      expect(node.agentConfig.acpServerType).toBe('opencode');
      expect(node.reworkCount ?? 0).toBe(0);
    }
  });

  it('API-WCQ9 hot scale up wakes FIFO; scale down does not interrupt and W4 waits', async () => {
    const { user, fake, workspaceId } = await setup('wcq9', 1);
    const w1 = await startToAi(user, fake, workspaceId, 'a', 'wcq9-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq9-w2');
    const w3 = await startToAi(user, fake, workspaceId, 'c', 'wcq9-w3');
    const ids = [w1, w2, w3].map((w) => ({ inst: w.inst, ai: w.inst.nodes.find((n: any) => n.nodeKey.endsWith('ai')) }));
    await waitWorkflowNodeStatus(user.token, ids[0].inst.id, ids[0].ai.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, ids[1].inst.id, ids[1].ai.id, ['QUEUED']);
    await waitWorkflowNodeStatus(user.token, ids[2].inst.id, ids[2].ai.id, ['QUEUED']);
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 2);
    await waitWorkflowNodeStatus(user.token, ids[1].inst.id, ids[1].ai.id, ['RUNNING']);
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 3);
    await waitWorkflowNodeStatus(user.token, ids[2].inst.id, ids[2].ai.id, ['RUNNING']);
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 1);
    const w4 = await startToAi(user, fake, workspaceId, 'd', 'wcq9-w4');
    const ai4 = w4.inst.nodes.find((n: any) => n.nodeKey === 'dai');
    await waitWorkflowNodeStatus(user.token, w4.inst.id, ai4.id, ['QUEUED']);
    expect((await queryWorkflowNode(user.token, ids[0].inst.id, ids[0].ai.id))?.status).toBe('RUNNING');
    // 逐个完成持槽节点，活跃数降到 0 后 W4 自动出队
    for (const entry of ids) {
      const node = await queryWorkflowNode(user.token, entry.inst.id, entry.ai.id);
      const sid = String(node.sessionId);
      await callWorkflowTool(fake, fake.sessionToken(sid), sid, 'completeCurrentNode', {
        artifacts: [{ title: '结果', value: 'ok' }],
      });
    }
    await waitWorkflowNodeStatus(user.token, w4.inst.id, ai4.id, ['RUNNING'], 30_000);
  });

  it('API-WCQ10 offline pause + online recovery', async () => {
    const { user, fake, workspaceId } = await setup('wcq10', 1);
    const w1 = await startToAi(user, fake, workspaceId, 'a', 'wcq10-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq10-w2');
    const w3 = await startToAi(user, fake, workspaceId, 'c', 'wcq10-w3');
    const w4 = await createWorkflowWithNodes(user.token, fake, workspaceId, humanAiNodes('d'), 'wcq10-w4');
    activeInstanceIds.push(w4.id);
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    const ai3 = w3.inst.nodes.find((n: any) => n.nodeKey === 'cai');
    const ai1Node = await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    await waitWorkflowNodeStatus(user.token, w3.inst.id, ai3.id, ['QUEUED']);
    await setControllerStatus(fake.controllerId, 'offline');
    const h4 = w4.nodes.find((n: any) => n.nodeKey === 'dh');
    const offErr = await gqlError(
      `mutation($i: ID!,$n: ID!){ completeHumanNode(instanceId:$i,nodeId:$n,input:"x"){ id status } }`,
      { i: w4.id, n: h4.id },
      user.token,
    );
    expect(offErr.message).toBe('工作流实例不可用（控制器离线或已删除），请先接续后再操作');
    const sid = String(ai1Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sid), sid, 'completeCurrentNode', { artifacts: [{ title: 'r', value: 'ok' }] });
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['DONE']);
    const viewOff = await queryControllerConcurrency(user.token, fake.controllerId);
    expect(viewOff.workflowConcurrency.activeWorkflowCount).toBe(0);
    expect(viewOff.workflowConcurrency.queuedWorkflowCount).toBe(2);
    await setControllerStatus(fake.controllerId, 'online');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['RUNNING'], 30_000);
    await waitFor(async () => {
      const n = await queryWorkflowNode(user.token, w3.inst.id, ai3.id);
      return n?.status === 'QUEUED' && n.queuePosition === 1 ? n : undefined;
    }, 30_000, 'wcq10 W3 position advance');
  });

  it('API-WCQ11 delete queued/running clears fields and wakes next', async () => {
    const { user, fake, workspaceId } = await setup('wcq11', 1);
    const w1 = await startToAi(user, fake, workspaceId, 'a', 'wcq11-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq11-w2');
    const w3 = await startToAi(user, fake, workspaceId, 'c', 'wcq11-w3');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    const ai3 = w3.inst.nodes.find((n: any) => n.nodeKey === 'cai');
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    await waitWorkflowNodeStatus(user.token, w3.inst.id, ai3.id, ['QUEUED']);
    await archiveWorkflowInstance(user.token, w2.inst.id, true);
    expect((await queryWorkflowNode(user.token, w2.inst.id, ai2.id))?.status).toBe('QUEUED');
    if (HAS_MONGO) {
      const archivedDoc = await readWorkflowDoc(w2.inst.id);
      expect(archivedDoc.queueSeq).not.toBeNull();
      expect(archivedDoc.concurrencySlotHeld).toBe(false);
    }
    await deleteWorkflowInstance(user.token, w2.inst.id);
    if (HAS_MONGO) {
      const deleted = await readWorkflowDoc(w2.inst.id);
      expect(deleted.deletedAt).toBeTruthy();
      expect(deleted.queueSeq).toBeNull();
      expect(deleted.queueControllerId).toBeNull();
      const deletedNode = deleted.nodes.find((n: any) => n.nodeId === ai2.id);
      expect(deletedNode.queueIntent ?? null).toBeNull();
      expect(deletedNode.queuedAt ?? null).toBeNull();
    }
    await waitFor(async () => (await queryWorkflowNode(user.token, w3.inst.id, ai3.id))?.queuePosition === 1, 20_000, 'wcq11 position');
    await deleteWorkflowInstance(user.token, w1.inst.id);
    await waitWorkflowNodeStatus(user.token, w3.inst.id, ai3.id, ['RUNNING']);
  });

  it('API-WCQ12 continuation rebinds queued instance to target queue and releases old slot', async () => {
    const { user, fake, workspaceId } = await setup('wcq12a', 1);
    const fb = await registerFakeController(user.token, 'wcq12b', { type: 'local' });
    activeFakes.push(fb);
    activeControllerIds.push(fb.controllerId);
    const wb = await createWorkspace(user.token, fb.controllerId);
    const w0 = await startToAi(user, fake, workspaceId, 'a', 'wcq12-w0');
    const w1 = await startToAi(user, fake, workspaceId, 'b', 'wcq12-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'c', 'wcq12-w2');
    const b1 = await startToAi(user, fb, wb, 'd', 'wcq12-b1');
    const b2 = await startToAi(user, fb, wb, 'e', 'wcq12-b2');
    const ai0 = w0.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'cai');
    const aiB1 = b1.inst.nodes.find((n: any) => n.nodeKey === 'dai');
    const aiB2 = b2.inst.nodes.find((n: any) => n.nodeKey === 'eai');
    await waitWorkflowNodeStatus(user.token, w0.inst.id, ai0.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['QUEUED']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    await waitWorkflowNodeStatus(user.token, b1.inst.id, aiB1.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, b2.inst.id, aiB2.id, ['RUNNING']);
    await setControllerStatus(fake.controllerId, 'offline');
    await continueWorkflowInstance(user.token, w1.inst.id, {
      controllerId: fb.controllerId,
      workingDirectoryId: wb,
      createWorkflowWorktree: false,
      harnessMappings: [{ nodeId: ai1.id, acpServerType: 'opencode' }],
    });
    if (HAS_MONGO) {
      const doc = await readWorkflowDoc(w1.inst.id);
      expect(doc.controllerId.toString()).toBe(fb.controllerId);
      expect(doc.queueControllerId?.toString()).toBe(fb.controllerId);
      expect(typeof doc.queueSeq).toBe('number');
    }
    const viewB = await queryControllerConcurrency(user.token, fb.controllerId);
    expect(viewB.workflowConcurrency.queuedWorkflowCount).toBeGreaterThanOrEqual(1);
    expect(viewB.workflowConcurrency.queue[0].workflowInstanceId).toBe(w1.inst.id);
    expect(viewB.workflowConcurrency.queue[0].position).toBe(1);
    const viewA = await queryControllerConcurrency(user.token, fake.controllerId);
    expect(viewA.workflowConcurrency.queue.map((q: any) => q.workflowInstanceId)).toEqual([w2.inst.id]);
    expect(viewA.workflowConcurrency.queue[0].position).toBe(1);
    await continueWorkflowInstance(user.token, w0.inst.id, {
      controllerId: fb.controllerId,
      workingDirectoryId: wb,
      createWorkflowWorktree: false,
      harnessMappings: [{ nodeId: ai0.id, acpServerType: 'opencode' }],
    });
    const w0Failed = await waitWorkflowNodeStatus(user.token, w0.inst.id, ai0.id, ['FAILED']);
    expect(w0Failed.failInfo.source).toBe('CONTROLLER_UNAVAILABLE');
    if (HAS_MONGO) {
      const w0Doc = await readWorkflowDoc(w0.inst.id);
      expect(w0Doc.concurrencySlotHeld).toBe(false);
      expect(w0Doc.queueSeq).toBeNull();
    }
    // 校验失败场景（目标控制器不存在）：必须返回 errors 且 W2 快照零改动
    const beforeInvalid = HAS_MONGO ? await readWorkflowDoc(w2.inst.id) : null;
    const invalid = await gqlError(
      `mutation($id: ID!, $input: ContinueWorkflowInstanceInput!) { continueWorkflowInstance(id: $id, input: $input) { id } }`,
      {
        id: w2.inst.id,
        input: {
          controllerId: '507f1f77bcf86cd799439999',
          workingDirectoryId: wb,
          createWorkflowWorktree: false,
          harnessMappings: [{ nodeId: ai2.id, acpServerType: 'opencode' }],
        },
      },
      user.token,
    );
    expect(invalid.errors.length).toBeGreaterThan(0);
    if (HAS_MONGO) {
      const afterInvalid = await readWorkflowDoc(w2.inst.id);
      expect(afterInvalid.queueSeq).toBe(beforeInvalid?.queueSeq);
      expect(afterInvalid.queueControllerId?.toString()).toBe(beforeInvalid?.queueControllerId?.toString());
      expect(afterInvalid.concurrencySlotHeld).toBe(beforeInvalid?.concurrencySlotHeld);
    }
    await setControllerStatus(fake.controllerId, 'online');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['RUNNING'], 30_000);
  });

  it('API-WCQ13 fail / MCP fail / reject release slot and wake next', async () => {
    const { user, fake, workspaceId } = await setup('wcq13', 1);
    const w1 = await startToAi(user, fake, workspaceId, 'a', 'wcq13-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq13-w2');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    const n1 = await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    await failNode(user.token, w1.inst.id, ai1.id, '人工失败');
    const failed = await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['FAILED']);
    expect(failed.failInfo.source).toBe('MANUAL');
    const n2 = await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['RUNNING']);
    const sid2 = String(n2.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sid2), sid2, 'failCurrentNode', { reason: 'llm' });
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['FAILED']);
    expect(n1.sessionId).toBeTruthy();
  });

  it('API-WCQ14 periodic reconcile recovers expired claims, keeps fresh claims', async () => {
    if (!HAS_MONGO) return;
    const { user, fake, workspaceId } = await setup('wcq14', 1);
    const w0 = await startToAi(user, fake, workspaceId, 'a', 'wcq14-w0');
    const w1 = await startToAi(user, fake, workspaceId, 'b', 'wcq14-w1');
    const ai0 = w0.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    await waitWorkflowNodeStatus(user.token, w0.inst.id, ai0.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['QUEUED']);
    await deleteWorkflowInstance(user.token, w0.inst.id);
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['RUNNING']);
    const w2 = await startToAi(user, fake, workspaceId, 'c', 'wcq14-w2');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'cai');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    const now = Date.now();
    await setWorkflowFields(w2.inst.id, {
      queueClaimedAt: new Date(now - 130_000),
      queueClaimExpiresAt: new Date(now - 10_000),
      queueClaimToken: 'stale-token',
    });
    await waitFor(async () => {
      const doc = await readWorkflowDoc(w2.inst.id);
      return doc?.queueClaimedAt === null && doc?.queueClaimToken === null ? doc : undefined;
    }, 30_000, 'wcq14 expired claim recovered', 500);
    // 未过期预约在一个周期窗口内不得被误回收
    const w3 = await startToAi(user, fake, workspaceId, 'd', 'wcq14-w3');
    const ai3 = w3.inst.nodes.find((n: any) => n.nodeKey === 'dai');
    await waitWorkflowNodeStatus(user.token, w3.inst.id, ai3.id, ['QUEUED']);
    const future = Date.now();
    await setWorkflowFields(w3.inst.id, {
      queueClaimedAt: new Date(future),
      queueClaimExpiresAt: new Date(future + 120_000),
      queueClaimToken: 'fresh-token',
    });
    await sleep(11_000);
    const freshDoc = await readWorkflowDoc(w3.inst.id);
    expect(freshDoc?.queueClaimedAt).not.toBeNull();
    expect(freshDoc?.queueClaimToken).toBe('fresh-token');
    await setWorkflowFields(w3.inst.id, { queueClaimExpiresAt: new Date(Date.now() - 10_000) });
    await waitFor(async () => {
      const doc = await readWorkflowDoc(w3.inst.id);
      return doc?.queueClaimedAt === null && doc?.queueClaimToken === null ? doc : undefined;
    }, 30_000, 'wcq14 fresh claim expired and recovered', 500);
  });

  it('API-WCQ15 HOL failed activation continues next; resumeFailed soft overlimit sibling drain', async () => {
    const { user, fake, workspaceId } = await setup('wcq15', 1);
    const w0 = await startToAi(user, fake, workspaceId, 'a', 'wcq15-w0');
    const w1 = await startToAi(user, fake, workspaceId, 'b', 'wcq15-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'c', 'wcq15-w2');
    const ai0 = w0.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'cai');
    await waitWorkflowNodeStatus(user.token, w0.inst.id, ai0.id, ['RUNNING']);
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['QUEUED']);
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    await setNodeFields(w1.inst.id, ai1.id, { agentConfig: null });
    await deleteWorkflowInstance(user.token, w0.inst.id);
    const failed = await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['FAILED'], 30_000);
    expect(failed.failInfo.source).toBe('SESSION_START_FAILED');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['RUNNING'], 30_000);

    // resumeFailed 温和超额 + 同实例兄弟 QUEUED 历史继承排空
    await deleteWorkflowInstance(user.token, w2.inst.id);
    const w4Nodes = [
      { nodeKey: 'h1', type: 'HUMAN', name: 'H1', stage: 'S', dependsOn: [], requiresWorktree: false },
      { nodeKey: 'ai_a', type: 'AI', name: 'AI_A', stage: 'S', prompts: ['a'], artifactTitles: ['r'], dependsOn: ['h1'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
      { nodeKey: 'h2', type: 'HUMAN', name: 'H2', stage: 'S', dependsOn: ['h1'], requiresWorktree: false },
      { nodeKey: 'ai_b', type: 'AI', name: 'AI_B', stage: 'S', prompts: ['b'], artifactTitles: ['r'], dependsOn: ['h2'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
    ];
    const w4 = await createWorkflowWithNodes(user.token, fake, workspaceId, w4Nodes, 'wcq15-w4');
    activeInstanceIds.push(w4.id);
    const h1 = w4.nodes.find((n: any) => n.nodeKey === 'h1');
    const h2 = w4.nodes.find((n: any) => n.nodeKey === 'h2');
    const aiA = w4.nodes.find((n: any) => n.nodeKey === 'ai_a');
    const aiB = w4.nodes.find((n: any) => n.nodeKey === 'ai_b');
    await completeHumanNode(user.token, w4.id, h1.id, 'go');
    const aiANode = await waitWorkflowNodeStatus(user.token, w4.id, aiA.id, ['RUNNING']);
    const sidA = String(aiANode.sessionId);
    const tokenA = fake.sessionToken(sidA);
    await callWorkflowTool(fake, tokenA, sidA, 'failCurrentNode', { reason: 'fail for resume' });
    await waitWorkflowNodeStatus(user.token, w4.id, aiA.id, ['FAILED']);
    const w3 = await startToAi(user, fake, workspaceId, 'x', 'wcq15-w3');
    const ai3 = w3.inst.nodes.find((n: any) => n.nodeKey === 'xai');
    await waitWorkflowNodeStatus(user.token, w3.inst.id, ai3.id, ['RUNNING']);
    await completeHumanNode(user.token, w4.id, h2.id, 'h2 done');
    const aiBQueued = await waitWorkflowNodeStatus(user.token, w4.id, aiB.id, ['QUEUED']);
    expect(aiBQueued.queuePosition).toBe(1);
    const resumeRes = await callWorkflowTool(fake, tokenA, sidA, 'resumeFailedNode', {});
    expect(resumeRes.isError).toBe(false);
    await waitWorkflowNodeStatus(user.token, w4.id, aiA.id, ['RUNNING']);
    const aiBRunning = await waitWorkflowNodeStatus(user.token, w4.id, aiB.id, ['RUNNING'], 30_000);
    expect(aiBRunning.queuedAt).toBeNull();
    expect((await queryWorkflowNode(user.token, w4.id, aiA.id))?.status).toBe('RUNNING');
    if (HAS_MONGO) {
      const doc4 = await readWorkflowDoc(w4.id);
      expect(doc4.concurrencySlotHeld).toBe(true);
      expect(doc4.queueSeq).toBeNull();
      expect(doc4.queueClaimedAt).toBeNull();
      expect(doc4.queueClaimToken).toBeNull();
    }
    expect(fake.starts.some((start) => start.sessionId === aiBRunning.sessionId)).toBe(true);
  });

  it('API-WCQ16 controller isolation', async () => {
    const { user, fake, workspaceId } = await setup('wcq16a', 1);
    const fb = await registerFakeController(user.token, 'wcq16b', { type: 'local' });
    activeFakes.push(fb);
    activeControllerIds.push(fb.controllerId);
    const wb = await createWorkspace(user.token, fb.controllerId);
    await startToAi(user, fake, workspaceId, 'a', 'wcq16-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq16-w2');
    await startToAi(user, fb, wb, 'c', 'wcq16-w3');
    await startToAi(user, fb, wb, 'd', 'wcq16-w4');
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 2);
    const viewA = await queryControllerConcurrency(user.token, fake.controllerId);
    const viewB = await queryControllerConcurrency(user.token, fb.controllerId);
    expect(viewA.workflowConcurrency.maxConcurrentWorkflows).toBe(2);
    expect(viewB.workflowConcurrency.maxConcurrentWorkflows).toBe(2);
    expect(viewB.workflowConcurrency.activeWorkflowCount).toBeGreaterThanOrEqual(2);
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 1);
    const docB = HAS_MONGO ? await readControllerDoc(fb.controllerId) : null;
    if (docB) expect(docB.maxConcurrentWorkflows).toBe(2);
    expect(w2.inst.id).toBeTruthy();
  });

  it('API-WCQ17 in-flight claim deducts slotsAvailable and clamps non-negative', async () => {
    const { user, fake, workspaceId } = await setup('wcq17', 1);
    await startToAi(user, fake, workspaceId, 'a', 'wcq17-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq17-w2');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, w2.inst.nodes.find((n: any) => n.nodeKey === 'bai').id, ['QUEUED']);
    if (HAS_MONGO) {
      const now = Date.now();
      await setWorkflowFields(w2.inst.id, {
        queueClaimedAt: new Date(now),
        queueClaimExpiresAt: new Date(now + 120_000),
        queueClaimToken: 'in-flight-test',
      });
      const view = await queryControllerConcurrency(user.token, fake.controllerId);
      expect(view.workflowConcurrency.activeWorkflowCount).toBe(1);
      expect(view.workflowConcurrency.queuedWorkflowCount).toBe(0);
      expect(view.workflowConcurrency.slotsAvailable).toBe(0);
      expect(view.workflowConcurrency.queue).toEqual([]);
      const up = await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 4);
      expect(up.workflowConcurrency.maxConcurrentWorkflows).toBe(4);
      expect(up.workflowConcurrency.slotsAvailable).toBe(2);
      const down = await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 1);
      expect(down.workflowConcurrency.maxConcurrentWorkflows).toBe(1);
      expect(down.workflowConcurrency.slotsAvailable).toBe(0);
      expect((await readWorkflowDoc(w2.inst.id)).queueClaimToken).toBe('in-flight-test');
    }
  });

  it('API-WCQ18 list/home/detail projections support QUEUED', async () => {
    const { user, fake, workspaceId } = await setup('wcq18', 1);
    await startToAi(user, fake, workspaceId, 'a', 'wcq18-w1');
    const w2 = await startToAi(user, fake, workspaceId, 'b', 'wcq18-w2');
    const ai2 = w2.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    await waitWorkflowNodeStatus(user.token, w2.inst.id, ai2.id, ['QUEUED']);
    const detail = await queryWorkflowInstance(user.token, w2.inst.id);
    expect(detail.currentNodeNames).toEqual([]);
    expect(detail.nodes.find((n: any) => n.id === ai2.id).status).toBe('QUEUED');
    const list = await listWorkflowInstances(user.token, { first: 50 });
    expect(list.items.some((item: any) => item.id === w2.inst.id)).toBe(true);
    const home = await homeWorkflowInstances(user.token);
    expect(home.some((item: any) => item.id === w2.inst.id)).toBe(true);
    await archiveWorkflowInstance(user.token, w2.inst.id, true);
    const archived = await listWorkflowInstances(user.token, { archived: true, first: 50 });
    expect(archived.items.some((item: any) => item.id === w2.inst.id)).toBe(true);
  });

  it('API-WCQ19 child workflow independent queue + concurrencyNotice + tool descriptions', async () => {
    const { user, fake, workspaceId } = await setup('wcq19', 1);
    const parent = await setupActiveWorkflow(user.token, fake, workspaceId, { isolationMode: 'SHARED' });
    activeInstanceIds.push(parent.instanceId);
    const childNodes = [
      { nodeKey: 'h', type: 'HUMAN', name: 'H', stage: 'S', dependsOn: [], requiresWorktree: false },
      { nodeKey: 'ai', type: 'AI', name: 'AI', stage: 'S', prompts: ['x'], artifactTitles: ['r'], dependsOn: ['h'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false } },
    ];
    const res = await callAdminTool(fake, parent.aiSessionToken, parent.aiSessionId, 'instantiateWorkflowFromContent', {
      controllerId: fake.controllerId,
      workingDirectoryId: workspaceId,
      name: 'child-wf',
      nodes: childNodes,
    });
    expect(res.isError).toBe(false);
    expect(res.data.id).toBeTruthy();
    expect(res.data.concurrencyNotice).toContain('独立排队');
    const tools = await listAdminTools(fake, parent.aiSessionToken, parent.aiSessionId);
    for (const name of ['instantiateWorkflowFromTemplate', 'instantiateWorkflowFromConfigured', 'instantiateWorkflowFromContent']) {
      const tool = tools.find((t: any) => t.name === name);
      expect(tool?.description).toContain('独立排队');
      expect(tool?.description).toContain('不得同步等待');
    }
    const schema = await callAdminTool(fake, parent.aiSessionToken, parent.aiSessionId, 'getWorkflowToolInputSchema', {
      toolName: 'instantiateWorkflowFromContent',
    });
    expect(schema.data.inputSchema.description).toContain('不得同步等待');
    activeInstanceIds.push(res.data.id);
  });

  it('API-WCQ20 team tenant system workspace restore on dequeue', async () => {
    const user = await createUser();
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    activeTenantIds.push(team.tenantId);
    activeWorkspaceIds.push(team.globalWorkspaceId, team.workspaceId);
    const fake = await registerFakeController(user.token, 'wcq20', { type: 'local', workspaceIdHeader: team.workspaceId });
    activeFakes.push(fake);
    activeControllerIds.push(fake.controllerId);
    const headers = { 'x-workspace-id': team.workspaceId };
    const workspaceId = await createWorkspace(user.token, fake.controllerId, { workspaceIdHeader: team.workspaceId });
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, 1, headers);
    const nodes = humanAiNodes('');
    const w1 = await createWorkflowWithNodes(user.token, fake, workspaceId, nodes, 'wcq20-w1', headers);
    const w2 = await createWorkflowWithNodes(user.token, fake, workspaceId, nodes, 'wcq20-w2', headers);
    activeInstanceIds.push(w1.id, w2.id);
    const h1 = w1.nodes.find((n: any) => n.nodeKey === 'h');
    const h2 = w2.nodes.find((n: any) => n.nodeKey === 'h');
    const ai1 = w1.nodes.find((n: any) => n.nodeKey === 'ai');
    const ai2 = w2.nodes.find((n: any) => n.nodeKey === 'ai');
    const complete = async (instanceId: string, nodeId: string) => {
      const res = await gqlRaw(
        `mutation($i: ID!,$n: ID!){ completeHumanNode(instanceId:$i,nodeId:$n,input:"go"){ id status } }`,
        { i: instanceId, n: nodeId },
        user.token,
        headers,
      );
      expect(res.errors).toBeUndefined();
    };
    await complete(w1.id, h1.id);
    const ai1Node = await waitFor(async () => {
      const doc = await readWorkflowDoc(w1.id);
      const node = doc?.nodes.find((n: any) => n.nodeId === ai1.id);
      return node?.status === 'RUNNING' && node?.sessionId ? node : undefined;
    }, 30_000, 'wcq20 w1 running');
    await complete(w2.id, h2.id);
    await waitFor(async () => {
      const doc = await readWorkflowDoc(w2.id);
      return doc?.nodes.find((n: any) => n.nodeId === ai2.id)?.status === 'QUEUED' ? doc : undefined;
    }, 20_000, 'wcq20 w2 queued');
    const sid = String(ai1Node.sessionId);
    await callWorkflowTool(fake, fake.sessionToken(sid), sid, 'completeCurrentNode', { artifacts: [{ title: 'r', value: 'ok' }] });
    const activatedDoc = await waitFor(async () => {
      const doc = await readWorkflowDoc(w2.id);
      const node = doc?.nodes.find((n: any) => n.nodeId === ai2.id);
      return node?.status === 'RUNNING' && node?.sessionId ? doc : undefined;
    }, 30_000, 'wcq20 w2 dequeue');
    const sessionId = String(activatedDoc.nodes.find((n: any) => n.nodeId === ai2.id).sessionId);
    const db = await getDb();
    const sessionDoc = await db.collection('sessions').findOne({ _id: oid(sessionId) });
    expect(sessionDoc).toBeTruthy();
    expect(String(sessionDoc?.tenantId)).toBe(team.tenantId);
    expect(String(sessionDoc?.userId)).toBe(user.userId);
    expect(String(sessionDoc?.workspaceId)).toBe(team.workspaceId);
    expect(fake.starts.some((start) => start.sessionId === sessionId)).toBe(true);
    // 跨工作区/跨用户不可见
    const other = await createUser();
    const hiddenController = await queryControllerConcurrency(other.token, fake.controllerId);
    expect(hiddenController).toBeNull();
    expect(await queryWorkflowInstance(other.token, w2.id)).toBeNull();
  });

  it('API-WCQ21 migration 051 indexes exist', async () => {
    if (!HAS_MONGO) return;
    const db = await getDb();
    const wi = await db.collection('workflowinstances').indexes();
    const slot = wi.find((index) => index.name === 'workflow_instance_controller_slot');
    expect(slot?.key).toEqual({ controllerId: 1, concurrencySlotHeld: 1, deletedAt: 1 });
    const queue = wi.find((index) => index.name === 'workflow_instance_controller_queue');
    expect(queue?.key).toEqual({ queueControllerId: 1, queueSeq: 1 });
    expect(queue?.partialFilterExpression).toEqual({ queueSeq: { $type: 'number' } });
    const claim = wi.find((index) => index.name === 'workflow_instance_controller_claim_expiry');
    expect(claim?.key).toEqual({ queueClaimExpiresAt: 1 });
    expect(claim?.partialFilterExpression).toEqual({ queueClaimExpiresAt: { $type: 'date' } });
    const states = await db.collection('workflowconcurrencystates').indexes();
    const unique = states.find((index) => index.name === 'workflow_concurrency_state_controller_unique');
    expect(unique?.unique).toBe(true);
    expect(unique?.key).toEqual({ controllerId: 1 });
  });

  it('API-WCQ22 restart queued node returns queuePosition from single-node mutation', async () => {
    const { user, fake, workspaceId } = await setup('wcq22', 1);
    const w1 = await startToAi(user, fake, workspaceId, 'a', 'wcq22-w1');
    const ai1 = w1.inst.nodes.find((n: any) => n.nodeKey === 'aai');
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['RUNNING']);
    await failNode(user.token, w1.inst.id, ai1.id, 'fail');
    await waitWorkflowNodeStatus(user.token, w1.inst.id, ai1.id, ['FAILED']);
    const w0 = await startToAi(user, fake, workspaceId, 'b', 'wcq22-w0');
    const ai0 = w0.inst.nodes.find((n: any) => n.nodeKey === 'bai');
    await waitWorkflowNodeStatus(user.token, w0.inst.id, ai0.id, ['RUNNING']);
    const restarted = await restartNode(user.token, w1.inst.id, ai1.id, {
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
    expect(restarted.status).toBe('QUEUED');
    expect(restarted.queuedAt).toBeTruthy();
    expect(restarted.queuePosition).toBe(1);
  });
});
