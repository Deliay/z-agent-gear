import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Redis from 'ioredis';
import {
  HAS_MONGO,
  HAS_REDIS,
  createUser,
  createWorkspace,
  createWorkflowWithNodes,
  createTeamWorkspaceFixture,
  completeHumanNode,
  failNodeRequest,
  getDb,
  getRedis,
  gqlError,
  aiNode,
  humanNode,
  oid,
  publishSessionStatus,
  queryControllerConcurrency,
  querySessionMessages,
  querySessionMessagesText,
  queryWorkflowInstanceRequest,
  queryWorkflowNode,
  readSessionDoc,
  readWorkflowDoc,
  readWorkflowNodeDb,
  refreshAcpCapabilities,
  registerRaceFakeController,
  restartNodeRequest,
  resumeSession,
  sendSessionMessage,
  closeSession,
  patchWorkflowNode,
  unsetWorkflowNodeField,
  waitFor,
  waitSessionIdling,
  waitSessionIdlingWithHeaders,
  waitWorkflowNode,
  waitControllerConcurrency,
  activateWorkflowWithManualAck,
  ackAcpStart,
  ackAcpResume,
  failAcpResume,
  setFailWorktreeAdd,
  countFallbackPrompt,
  countIdleNudgePrompt,
  countNodePromptMessages,
  countTodos,
  listWorkflowInterventionTodos,
  cleanupRaceFixtures,
  setControllerMaxConcurrentWorkflows,
  setControllerStatus,
  setSessionStatus,
  sleep,
  type RaceFakeController,
} from './workflow-retry-restart-race-support.js';
import { HAS_MONGO as MONGO_OK, HAS_REDIS as REDIS_OK } from './workflow-resource-scope-support.js';

interface CleanupState {
  fakes: RaceFakeController[];
  instanceIds: string[];
  controllerIds: string[];
  workspaceIds: string[];
  tenantIds: string[];
}

let cleanupStates: CleanupState[] = [];

beforeEach(() => {
  cleanupStates = [];
});

afterEach(async () => {
  for (const state of cleanupStates) {
    await cleanupRaceFixtures(state);
  }
  cleanupStates = [];
}, 60_000);

interface RaceCase {
  user: Awaited<ReturnType<typeof createUser>>;
  fake: RaceFakeController;
  workspaceId: string;
  redis: Redis;
  cleanup: CleanupState;
}

async function setupRaceCase(
  tag: string,
  opts: {
    maxConcurrent?: number;
    workspaceIdHeader?: string;
    fakeOpts?: Record<string, unknown>;
  } = {},
): Promise<RaceCase> {
  const user = await createUser();
  const fake = await registerRaceFakeController(user.token, tag, {
    ...(opts.fakeOpts ?? {}),
    ...(opts.workspaceIdHeader ? { workspaceIdHeader: opts.workspaceIdHeader } : {}),
  });
  const workspaceId = await createWorkspace(user.token, fake.controllerId, {
    git: true,
    ...(opts.workspaceIdHeader ? { workspaceIdHeader: opts.workspaceIdHeader } : {}),
  });
  await refreshAcpCapabilities(user.token, fake.controllerId, {
    ...(opts.workspaceIdHeader ? { 'x-workspace-id': opts.workspaceIdHeader } : {}),
  });
  if (opts.maxConcurrent !== undefined) {
    await setControllerMaxConcurrentWorkflows(user.token, fake.controllerId, opts.maxConcurrent, {
      ...(opts.workspaceIdHeader ? { 'x-workspace-id': opts.workspaceIdHeader } : {}),
    });
  }
  const cleanup: CleanupState = {
    fakes: [fake],
    instanceIds: [],
    controllerIds: [fake.controllerId],
    workspaceIds: [workspaceId],
    tenantIds: [],
  };
  cleanupStates.push(cleanup);
  return { user, fake, workspaceId, redis: getRedis(), cleanup };
}

async function activate(
  ctx: RaceCase,
  opts: {
    name?: string;
    nodes?: any[];
    headers?: Record<string, string>;
  } = {},
) {
  const activated = await activateWorkflowWithManualAck(
    ctx.user.token,
    ctx.fake,
    ctx.workspaceId,
    {
      name: opts.name,
      nodes: opts.nodes,
      headers: opts.headers,
    },
  );
  ctx.cleanup.instanceIds.push(activated.instanceId);
  return activated;
}

function newStartsAfter(fake: RaceFakeController, baseline: number) {
  return fake.starts.slice(baseline);
}

async function waitNewStart(fake: RaceFakeController, baseline: number, timeoutMs = 20_000) {
  return waitFor(
    () => newStartsAfter(fake, baseline).find((entry) => entry.sessionId) as any,
    timeoutMs,
    'new acp:start after baseline',
  );
}

const EXPECTED_WORKFLOW_INSTANCE_INDEXES = [
  { name: '_id_', key: [['_id', 1]], partial: null },
  { name: 'userId_1', key: [['userId', 1]], partial: null },
  { name: 'tenantId_1', key: [['tenantId', 1]], partial: null },
  { name: 'resourceWorkspaceId_1', key: [['resourceWorkspaceId', 1]], partial: null },
  { name: 'configuredWorkflowId_1', key: [['configuredWorkflowId', 1]], partial: null },
  { name: 'tenantId_1_resourceWorkspaceId_1', key: [['tenantId', 1], ['resourceWorkspaceId', 1]], partial: null },
  { name: 'workflow_instance_resource_scope', key: [['resourceScopeId', 1]], partial: null },
  { name: 'workflow_instance_user_active_created_id', key: [['tenantId', 1], ['userId', 1], ['archivedAt', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_user_workspace_created_id', key: [['tenantId', 1], ['userId', 1], ['workspaceId', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_user_controller_active_created_id', key: [['tenantId', 1], ['userId', 1], ['controllerId', 1], ['archivedAt', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_user_archived_created_id', key: [['tenantId', 1], ['userId', 1], ['createdAt', -1], ['_id', -1]], partial: { archivedAt: { $type: 'date' } } },
  { name: 'workflow_instance_resource_active_created_id', key: [['resourceWorkspaceId', 1], ['archivedAt', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_user_working_directory_created_id', key: [['tenantId', 1], ['userId', 1], ['workingDirectoryId', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_resource_working_directory_created_id', key: [['resourceWorkspaceId', 1], ['workingDirectoryId', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_resource_workspace_created_id', key: [['resourceWorkspaceId', 1], ['workspaceId', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_resource_controller_active_created_id', key: [['resourceWorkspaceId', 1], ['controllerId', 1], ['archivedAt', 1], ['createdAt', -1], ['_id', -1]], partial: null },
  { name: 'workflow_instance_resource_archived_created_id', key: [['resourceWorkspaceId', 1], ['createdAt', -1], ['_id', -1]], partial: { archivedAt: { $type: 'date' } } },
  { name: 'workflow_instance_controller_slot', key: [['controllerId', 1], ['concurrencySlotHeld', 1], ['deletedAt', 1]], partial: null },
  { name: 'workflow_instance_controller_queue', key: [['queueControllerId', 1], ['queueSeq', 1]], partial: { queueSeq: { $type: 'number' } } },
  { name: 'workflow_instance_controller_claim_expiry', key: [['queueClaimExpiresAt', 1]], partial: { queueClaimExpiresAt: { $type: 'date' } } },
  { name: 'workflow_instance_node_next_retry', key: [['nodes.nextRetryAt', 1]], partial: { 'nodes.nextRetryAt': { $exists: true } } },
];

function normalizeIndexes(indexes: any[]): Array<{ name: string; key: Array<[string, number]>; partial: unknown }> {
  return indexes
    .map((idx) => ({
      name: String(idx.name),
      key: Object.entries(idx.key ?? {}).map(([k, v]) => [k, Number(v)] as [string, number]),
      partial: idx.partialFilterExpression ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function normalizeMongoSnapshot(value: any): any {
  return JSON.parse(JSON.stringify(value));
}

const RESTART_CONFIG = {
  acpServerType: 'opencode',
  modeId: null,
  modelId: null,
  initNewWorktree: false,
};

describe.skipIf(!HAS_MONGO || !HAS_REDIS)('Workflow Node Retry/Restart Race API (API-WRR1~14)', () => {
  it('API-WRR1 正常中断自动重试全链路回归 + 契约字段不暴露 executionEpoch', async () => {
    const ctx = await setupRaceCase('wrr1');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const initialNode = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
    expect(initialNode).toMatchObject({ status: 'RUNNING', retryCount: 0, nextRetryAt: null });
    expect(initialNode).not.toHaveProperty('executionEpoch');
    expect(JSON.stringify(initialNode)).not.toContain('executionEpoch');

    // ① 首次 ended 触发立即重试：close(acp:stop) → resume → idling → FALLBACK
    const stopBaseline = ctx.fake.stops.length;
    const resumeBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    await waitFor(
      () => (ctx.fake.stops.slice(stopBaseline).some((s: any) => String(s.sessionId) === oldSession) ? true : undefined),
      20_000,
      'acp:stop old session',
    );
    const resumeEvent = await waitFor(
      () => (ctx.fake.resumes.slice(resumeBaseline).find((r: any) => String(r.sessionId) === oldSession) as any) ?? undefined,
      20_000,
      'acp:resume old session',
    );
    ackAcpResume(ctx.fake, resumeEvent);
    await waitSessionIdling(ctx.user.token, oldSession, 20_000);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && node.retryCount === 1 && node.nextRetryAt === null,
      20_000,
      'node retryCount=1 & schedule cleared',
    );
    const nodeDb = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(Number(nodeDb.executionEpoch)).toBeGreaterThan(0);
    expect(nodeDb.retryPhase).toBeNull();
    expect(nodeDb.nextRetryAt).toBeNull();
    expect(nodeDb.retryDeadlineAt).toBeNull();
    expect(nodeDb.retryTrigger).toBeNull();
    expect(String(nodeDb.sessionId)).toBe(oldSession);
    const msgs = await querySessionMessages(ctx.user.token, oldSession);
    expect(countFallbackPrompt(msgs)).toBeGreaterThanOrEqual(1);

    // ② 第二次 ended → 退避 1 分钟排期，不立即 resume
    const resumesBeforeSecond = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    const second = await waitFor(
      async () => {
        const node = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
        return node?.retryCount === 2 ? node : undefined;
      },
      20_000,
      'node retryCount=2',
    );
    expect(second.nextRetryAt).toBeTruthy();
    const nextAt = new Date(second.nextRetryAt).getTime();
    expect(nextAt).toBeGreaterThan(Date.now() + 25_000);
    expect(nextAt).toBeLessThanOrEqual(Date.now() + 65_000);
    await sleep(1_500);
    expect(ctx.fake.resumes.length).toBe(resumesBeforeSecond);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 90_000);

  it('API-WRR2 自动重试用尽回归 + 手动重启恢复', async () => {
    const ctx = await setupRaceCase('wrr2');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const epochBefore = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch ?? 0);
    await patchWorkflowNode(activated.instanceId, activated.aiNodeId, { retryCount: 10 });
    const resumesBefore = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RETRY_FAILED',
      30_000,
      'node RETRY_FAILED',
    );
    const exhaustedNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(exhaustedNode.failInfo?.source).toBe('RETRY_EXHAUSTED');
    expect(exhaustedNode.retryCount).toBe(10);
    expect(ctx.fake.resumes.length).toBe(resumesBefore);
    const todos = await listWorkflowInterventionTodos(ctx.user.token, {
      instanceName: activated.instanceName,
      nodeName: 'AI执行',
    });
    expect(todos).toHaveLength(1);
    expect(todos[0].priority).toBe('immediate');
    expect(todos[0].title).toContain('需要人工介入');

    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      RESTART_CONFIG,
    );
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    expect(newStart.sessionId).not.toBe(oldSession);
    expect(newStart.serverType).toBe('opencode');
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) =>
        node.status === 'RUNNING' &&
        node.retryCount === 0 &&
        node.nextRetryAt === null &&
        node.failInfo === null &&
        String(node.sessionId) === String(newStart.sessionId),
      25_000,
      'node restarted to RUNNING',
    );
    const restartedDb = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(Number(restartedDb.executionEpoch)).toBeGreaterThan(epochBefore);
    expect(ctx.fake.stops.some((s: any) => String(s.sessionId) === oldSession)).toBe(true);
    expect(
      await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName }),
    ).toHaveLength(1);
  }, 60_000);

  it('API-WRR3 待触发 SCHEDULED 并发手动重启 → 到点旧计划不再触发', async () => {
    const ctx = await setupRaceCase('wrr3');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const epochBefore = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch ?? 0);
    await patchWorkflowNode(activated.instanceId, activated.aiNodeId, {
      retryCount: 3,
      retryPhase: 'SCHEDULED',
      retryTrigger: 'ENDED',
      nextRetryAt: new Date(Date.now() - 1_000),
    });
    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      RESTART_CONFIG,
    );
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(newStart.sessionId) && node.retryCount === 0,
      25_000,
      'restarted node RUNNING',
    );
    const dbNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(Number(dbNode.executionEpoch)).toBeGreaterThan(epochBefore);
    expect(dbNode.retryPhase).toBeNull();
    expect(dbNode.nextRetryAt).toBeNull();
    expect(dbNode.retryDeadlineAt).toBeNull();
    expect(dbNode.retryTrigger).toBeNull();
    const oldResumes = ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length;
    const oldMsgsBefore = countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession));
    await sleep(35_000);
    expect(ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length).toBe(oldResumes);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession))).toBe(oldMsgsBefore);
    const finalNode = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
    expect(finalNode).toMatchObject({ status: 'RUNNING', retryCount: 0, nextRetryAt: null, failInfo: null });
  }, 120_000);

  it('API-WRR4 自动重试恢复中（acp:resume 在途）并发手动重启 + 旧会话迟到回执', async () => {
    const ctx = await setupRaceCase('wrr4');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const resumeBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    const inFlight = await waitFor(
      () => (ctx.fake.resumes.slice(resumeBaseline).find((r: any) => String(r.sessionId) === oldSession) as any) ?? undefined,
      20_000,
      'old resume in-flight',
    );
    await waitFor(
      async () => ((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).retryPhase === 'RECONNECTING' ? true : undefined),
      20_000,
      'node RECONNECTING',
    );
    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    expect(newStart.sessionId).not.toBe(oldSession);
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(newStart.sessionId) && node.retryCount === 0,
      25_000,
      'node restarted',
    );
    const restartedDb = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const epochAfterRestart = Number(restartedDb.executionEpoch);
    // 旧会话迟到 resume 成功回执 + idling/ended + prompt complete
    ackAcpResume(ctx.fake, inFlight);
    await publishSessionStatus(ctx.redis, oldSession, 'idling');
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    ctx.fake.emitPromptComplete(oldSession);
    await sleep(1_500);
    const oldFallback = countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession));
    expect(oldFallback).toBe(0);
    const after = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(String(after.sessionId)).toBe(String(newStart.sessionId));
    expect(after.status).toBe('RUNNING');
    expect(after.retryCount).toBe(0);
    expect(after.retryPhase).toBeNull();
    expect(after.nextRetryAt).toBeNull();
    expect(Number(after.executionEpoch)).toBe(epochAfterRestart);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 60_000);

  it('API-WRR5 自动重试等待空闲中并发手动重启 + 旧会话迟到 idling/ended', async () => {
    const ctx = await setupRaceCase('wrr5');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const resumeBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    await waitFor(
      () => (ctx.fake.resumes.slice(resumeBaseline).find((r: any) => String(r.sessionId) === oldSession) as any) ?? undefined,
      20_000,
      'old resume in-flight',
    );
    await waitFor(
      async () => ((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).retryPhase === 'RECONNECTING' ? true : undefined),
      20_000,
      'node RECONNECTING waiting idle',
    );
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession))).toBe(0);
    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(newStart.sessionId) && node.retryCount === 0,
      25_000,
      'node restarted',
    );
    await publishSessionStatus(ctx.redis, oldSession, 'idling');
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    ctx.fake.emitPromptComplete(oldSession);
    await sleep(1_500);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession))).toBe(0);
    const finalDb = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(finalDb.retryPhase).toBeNull();
    expect(finalDb.nextRetryAt).toBeNull();
    expect(finalDb.retryCount).toBe(0);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 60_000);

  it('API-WRR6 自动重试发送提示词后并发手动重启 + 旧会话后续迟到事件', async () => {
    const ctx = await setupRaceCase('wrr6');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const resumeBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    const resumeEvent = await waitFor(
      () => (ctx.fake.resumes.slice(resumeBaseline).find((r: any) => String(r.sessionId) === oldSession) as any) ?? undefined,
      20_000,
      'old resume event',
    );
    ackAcpResume(ctx.fake, resumeEvent);
    await waitSessionIdling(ctx.user.token, oldSession, 20_000);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.retryCount === 1 && node.nextRetryAt === null,
      20_000,
      'retry prompt sent & cleared',
    );
    const oldMessagesAfterPrompt = await querySessionMessages(ctx.user.token, oldSession);
    expect(countFallbackPrompt(oldMessagesAfterPrompt)).toBeGreaterThanOrEqual(1);
    const oldFallbackBaseline = countFallbackPrompt(oldMessagesAfterPrompt);
    const oldResumeBaseline = ctx.fake.resumes.length;
    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(newStart.sessionId) && node.retryCount === 0,
      25_000,
      'node restarted after prompt',
    );
    await publishSessionStatus(ctx.redis, oldSession, 'idling');
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    await publishSessionStatus(ctx.redis, oldSession, 'removed');
    await sleep(1_500);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession))).toBe(oldFallbackBaseline);
    expect(countIdleNudgePrompt(await querySessionMessages(ctx.user.token, oldSession))).toBe(0);
    expect(ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length).toBe(
      ctx.fake.resumes.slice(0, oldResumeBaseline).filter((r: any) => String(r.sessionId) === oldSession).length,
    );
    const finalNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(finalNode).toMatchObject({ status: 'RUNNING', retryCount: 0 });
    expect(finalNode.failInfo ?? null).toBeNull();
    expect(finalNode.retryPhase).toBeNull();
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 60_000);

  it('API-WRR7 失败重排（resume 失败）并发手动重启 → 不重排旧会话', async () => {
    const ctx = await setupRaceCase('wrr7');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const resumeBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    const inFlight = await waitFor(
      () => (ctx.fake.resumes.slice(resumeBaseline).find((r: any) => String(r.sessionId) === oldSession) as any) ?? undefined,
      20_000,
      'old resume in-flight',
    );
    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(newStart.sessionId) && node.retryCount === 0,
      25_000,
      'node restarted',
    );
    const epochAfterRestart = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch);
    failAcpResume(ctx.fake, inFlight, 'ACP_RESUME_FAILED');
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    await sleep(1_500);
    const after = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(after.status).toBe('RUNNING');
    expect(String(after.sessionId)).toBe(String(newStart.sessionId));
    expect(after.retryCount).toBe(0);
    expect(after.retryPhase).toBeNull();
    expect(after.nextRetryAt).toBeNull();
    expect(after.retryDeadlineAt).toBeNull();
    expect(after.failInfo ?? null).toBeNull();
    expect(Number(after.executionEpoch)).toBe(epochAfterRestart);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession))).toBe(0);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 60_000);

  it('API-WRR8 自动重试用尽与手动重启优先级（确定性两相位）', async () => {
    // Phase A：重启先落库 → 旧用尽事件/排期迟到
    const ctxA = await setupRaceCase('wrr8a');
    const activatedA = await activate(ctxA);
    const oldSessionA = activatedA.sessionId;
    const epochBeforeA = Number((await readWorkflowNodeDb(activatedA.instanceId, activatedA.aiNodeId)).executionEpoch ?? 0);
    await patchWorkflowNode(activatedA.instanceId, activatedA.aiNodeId, {
      retryCount: 10,
      retryPhase: 'SCHEDULED',
      retryTrigger: 'ENDED',
      nextRetryAt: new Date(Date.now() - 1_000),
    });
    const startBaselineA = ctxA.fake.starts.length;
    const restartA = await restartNodeRequest(ctxA.user.token, activatedA.instanceId, activatedA.aiNodeId, RESTART_CONFIG);
    expect(restartA.errors).toEqual([]);
    const newStartA = await waitNewStart(ctxA.fake, startBaselineA);
    ackAcpStart(ctxA.fake, newStartA);
    await waitWorkflowNode(
      ctxA.user.token,
      activatedA.instanceId,
      activatedA.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(newStartA.sessionId) && node.retryCount === 0,
      25_000,
      'Phase A restarted node RUNNING',
    );
    await publishSessionStatus(ctxA.redis, oldSessionA, 'ended');
    await sleep(2_000);
    const dbA = await readWorkflowNodeDb(activatedA.instanceId, activatedA.aiNodeId);
    expect(dbA.status).toBe('RUNNING');
    expect(dbA.retryCount).toBe(0);
    expect(dbA.retryPhase).toBeNull();
    expect(dbA.nextRetryAt).toBeNull();
    expect(dbA.failInfo ?? null).toBeNull();
    expect(Number(dbA.executionEpoch)).toBeGreaterThan(epochBeforeA);
    expect(countFallbackPrompt(await querySessionMessages(ctxA.user.token, oldSessionA))).toBe(0);
    expect(await listWorkflowInterventionTodos(ctxA.user.token, { instanceName: activatedA.instanceName })).toHaveLength(0);

    // Phase B：用尽先完成 → 人工重启恢复
    const ctxB = await setupRaceCase('wrr8b');
    const activatedB = await activate(ctxB);
    const oldSessionB = activatedB.sessionId;
    await patchWorkflowNode(activatedB.instanceId, activatedB.aiNodeId, { retryCount: 10 });
    await publishSessionStatus(ctxB.redis, oldSessionB, 'ended');
    await waitWorkflowNode(
      ctxB.user.token,
      activatedB.instanceId,
      activatedB.aiNodeId,
      (node) => node.status === 'RETRY_FAILED',
      30_000,
      'Phase B RETRY_FAILED',
    );
    const todosB = await listWorkflowInterventionTodos(ctxB.user.token, {
      instanceName: activatedB.instanceName,
      nodeName: 'AI执行',
    });
    expect(todosB).toHaveLength(1);
    const startBaselineB = ctxB.fake.starts.length;
    const restartB = await restartNodeRequest(ctxB.user.token, activatedB.instanceId, activatedB.aiNodeId, RESTART_CONFIG);
    expect(restartB.errors).toEqual([]);
    const newStartB = await waitNewStart(ctxB.fake, startBaselineB);
    ackAcpStart(ctxB.fake, newStartB);
    await waitWorkflowNode(
      ctxB.user.token,
      activatedB.instanceId,
      activatedB.aiNodeId,
      (node) =>
        node.status === 'RUNNING' &&
        String(node.sessionId) === String(newStartB.sessionId) &&
        node.retryCount === 0 &&
        node.failInfo === null,
      25_000,
      'Phase B restarted node RUNNING',
    );
    await sleep(1_000);
    expect(
      await listWorkflowInterventionTodos(ctxB.user.token, { instanceName: activatedB.instanceName }),
    ).toHaveLength(1);
  }, 120_000);

  it('API-WRR9 连续快速两次手动重启（顺序 + 并发）；config 实际下发、epoch 严格递增、无孤儿活会话', async () => {
    const ctx = await setupRaceCase('wrr9');
    const activated = await activate(ctx);
    const session1 = activated.sessionId;
    const db = await getDb();
    const sessionDocsForInstance = async () =>
      db.collection('sessions').find({ workflowInstanceId: oid(activated.instanceId) }).toArray();
    const epochBefore = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch ?? 0);

    const baselineA = ctx.fake.starts.length;
    const r1 = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(r1.errors).toEqual([]);
    const startA = await waitNewStart(ctx.fake, baselineA);
    expect(startA.modelId).toBeUndefined();
    ackAcpStart(ctx.fake, startA);
    const session2 = String(startA.sessionId);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === session2,
      20_000,
      'first restart bound session2',
    );
    const epochAfterFirst = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch);
    expect(epochAfterFirst).toBeGreaterThan(epochBefore);
    await waitFor(
      async () => ((await readSessionDoc(session1))?.status === 'ended' ? true : undefined),
      20_000,
      'session1 ended after first restart',
    );

    const baselineB = ctx.fake.starts.length;
    const configB = { ...RESTART_CONFIG, modelId: 'model-b' };
    const r2 = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, configB);
    expect(r2.errors).toEqual([]);
    const startB = await waitNewStart(ctx.fake, baselineB);
    expect(startB.modelId).toBe('model-b');
    ackAcpStart(ctx.fake, startB);
    const session3 = String(startB.sessionId);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === session3 && node.retryCount === 0 && node.failInfo === null,
      20_000,
      'second restart bound session3',
    );
    const finalNode = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
    expect(finalNode).not.toHaveProperty('executionEpoch');
    expect(session3).not.toBe(session1);
    expect(session3).not.toBe(session2);
    const dbNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const epochAfterSecond = Number(dbNode.executionEpoch);
    expect(epochAfterSecond).toBeGreaterThan(epochAfterFirst);
    expect(dbNode.retryPhase).toBeNull();
    expect(dbNode.failInfo ?? null).toBeNull();
    await waitFor(
      async () => {
        const [s1, s2] = await Promise.all([readSessionDoc(session1), readSessionDoc(session2)]);
        return s1?.status === 'ended' && s2?.status === 'ended' ? true : undefined;
      },
      20_000,
      'session1/session2 ended after sequential restarts',
    );
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, session1))).toBe(0);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, session2))).toBe(0);

    // 并发两次重启：先记录 starts 基线，等待/ack 实际产生的 starts，按最后 acp:start 断言最终绑定
    const baselineC = ctx.fake.starts.length;
    const concurrent = await Promise.allSettled([
      restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, { ...RESTART_CONFIG, modelId: 'model-c' }),
      restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, { ...RESTART_CONFIG, modelId: 'model-d' }),
    ]);
    const successfulConcurrent = concurrent.filter(
      (item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof restartNodeRequest>>> =>
        item.status === 'fulfilled' && item.value.errors.length === 0,
    );
    expect(successfulConcurrent.length).toBeGreaterThanOrEqual(1);
    for (const item of concurrent) {
      if (item.status === 'fulfilled' && item.value.errors.length > 0) {
        // 允许一次因实例锁时序失败，但错误必须可读且不覆盖成功者
        expect(item.value.errors[0].message).toBeTruthy();
      }
    }
    const concurrentStarts = await waitFor(
      () => {
        const list = newStartsAfter(ctx.fake, baselineC);
        return list.length >= successfulConcurrent.length ? list : undefined;
      },
      20_000,
      'concurrent restart acp:start events',
    );
    for (const start of concurrentStarts) ackAcpStart(ctx.fake, start);
    const lastStart = concurrentStarts[concurrentStarts.length - 1];
    const finalAfterConcurrent = await waitFor(
      async () => {
        const node = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
        return node?.status === 'RUNNING' && String(node.sessionId) === String(lastStart.sessionId) && node.retryCount === 0 && node.failInfo === null
          ? node
          : undefined;
      },
      25_000,
      'final node bound to last concurrent acp:start session',
    );
    const epochAfterConcurrent = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch);
    expect(epochAfterConcurrent).toBeGreaterThan(epochAfterSecond);
    const oldConcurrentSessions = concurrentStarts.slice(0, -1).map((s) => String(s.sessionId));
    await waitFor(
      async () => {
        const docs = await sessionDocsForInstance();
        const byId = new Map(docs.map((d: any) => [String(d._id), d]));
        const oldIds = [session1, session2, session3, ...oldConcurrentSessions].map(String);
        return oldIds.every((id) => byId.get(id)?.status === 'ended') ? true : undefined;
      },
      25_000,
      'all old sessions ended after concurrent restarts',
    );
    // 无绑定外活跃孤儿会话：该实例下非 ended 会话仅最终会话一个
    await waitSessionIdling(ctx.user.token, String(finalAfterConcurrent.sessionId), 20_000).catch(() => undefined);
    const activeDocs = (await sessionDocsForInstance()).filter((d: any) => d.status !== 'ended');
    expect(activeDocs.map((d: any) => String(d._id))).toEqual([String(finalAfterConcurrent.sessionId)]);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 120_000);

  it('API-WRR10 新会话同步启动失败收敛 + 孤儿清理 + 槽位释放唤醒 + GraphQL 抛错', async () => {
    const ctx = await setupRaceCase('wrr10', { maxConcurrent: 1 });
    const w1Nodes = [
      humanNode(),
      aiNode({
        dependsOn: ['human'],
        requiresWorktree: true,
        agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
      }),
    ];
    const w1 = await activate(ctx, { name: 'wrr10-w1', nodes: w1Nodes });
    const w1OldSession = w1.sessionId;
    const w1EpochBefore = Number((await readWorkflowNodeDb(w1.instanceId, w1.aiNodeId)).executionEpoch ?? 0);

    // W2 进入 AI QUEUED
    const w2 = await createWorkflowWithNodes(
      ctx.user.token,
      ctx.fake,
      ctx.workspaceId,
      [humanNode(), aiNode({ dependsOn: ['human'] })],
      'wrr10-w2',
    );
    ctx.cleanup.instanceIds.push(w2.id);
    const w2Human = w2.nodes.find((n: any) => n.type === 'HUMAN');
    const w2Ai = w2.nodes.find((n: any) => n.type === 'AI');
    await completeHumanNode(ctx.user.token, w2.id, w2Human.id);
    const w2QueuedNode = await waitWorkflowNode(
      ctx.user.token,
      w2.id,
      w2Ai.id,
      (node) => node.status === 'QUEUED' && String(node.sessionId ?? '') === '',
      20_000,
      'W2 AI QUEUED',
    );
    expect(w2QueuedNode.queuePosition).toBe(1);
    expect(w2QueuedNode.sessionId).toBeNull();
    const w1BeforeRestart = await readWorkflowDoc(w1.instanceId);
    expect(w1BeforeRestart?.concurrencySlotHeld).toBe(true);
    expect(w1BeforeRestart?.concurrencySlotAcquiredAt).toBeTruthy();
    expect(w1BeforeRestart?.queueControllerId ?? null).toBeNull();
    expect(w1BeforeRestart?.queueSeq ?? null).toBeNull();
    expect(w1BeforeRestart?.queueQueuedAt ?? null).toBeNull();
    expect(w1BeforeRestart?.queueClaimedAt ?? null).toBeNull();
    expect(w1BeforeRestart?.queueClaimExpiresAt ?? null).toBeNull();
    expect(w1BeforeRestart?.queueClaimToken ?? null).toBeNull();
    const db = await getDb();
    const w1SessionsBefore = await db
      .collection('sessions')
      .find({ workflowInstanceId: oid(w1.instanceId) })
      .toArray();

    // 阶段二同步 worktree:add 失败（WORKTREE_ADD_FAILED）
    setFailWorktreeAdd(ctx.fake, true);
    const w2StartBaseline = ctx.fake.starts.length;
    const failedRestart = await restartNodeRequest(ctx.user.token, w1.instanceId, w1.aiNodeId, {
      ...RESTART_CONFIG,
      initNewWorktree: true,
    });
    expect(failedRestart.errors.length).toBeGreaterThan(0);
    expect(failedRestart.errors[0].message).toMatch(/WORKTREE_ADD_FAILED|worktree|启动失败|重启/);
    expect(failedRestart.errors[0].message).not.toContain('token');
    await waitWorkflowNode(
      ctx.user.token,
      w1.instanceId,
      w1.aiNodeId,
      (node) => node.status === 'FAILED' && node.failInfo?.source === 'SESSION_START_FAILED',
      25_000,
      'W1 FAILED(SESSION_START_FAILED)',
    );
    const w1FailedDb = await readWorkflowNodeDb(w1.instanceId, w1.aiNodeId);
    expect(w1FailedDb.failInfo?.reason).toBeTruthy();
    expect(w1FailedDb.sessionId == null).toBe(true);
    expect(w1FailedDb.retryCount).toBe(0);
    expect(w1FailedDb.retryPhase).toBeNull();
    expect(w1FailedDb.nextRetryAt).toBeNull();
    expect(w1FailedDb.retryDeadlineAt).toBeNull();
    expect(w1FailedDb.retryTrigger).toBeNull();
    expect(w1FailedDb.queuedAt).toBeNull();
    expect(w1FailedDb.queueIntent).toBeNull();
    expect(w1FailedDb.queueTargetStatus).toBeNull();
    expect(w1FailedDb.queueReworkReason).toBeNull();
    expect(w1FailedDb.queueReworkFromNodeId).toBeNull();
    expect(Number(w1FailedDb.executionEpoch)).toBeGreaterThan(w1EpochBefore);
    expect((await readSessionDoc(w1OldSession))?.status).toBe('ended');
    const w1NodeFailedGraphql = await queryWorkflowNode(ctx.user.token, w1.instanceId, w1.aiNodeId);
    expect(w1NodeFailedGraphql?.queuePosition ?? null).toBeNull();
    const w1FailedDoc = await readWorkflowDoc(w1.instanceId);
    expect(w1FailedDoc?.concurrencySlotHeld).toBe(false);
    expect(w1FailedDoc?.concurrencySlotAcquiredAt ?? null).toBeNull();
    expect(w1FailedDoc?.queueControllerId ?? null).toBeNull();
    expect(w1FailedDoc?.queueSeq ?? null).toBeNull();
    expect(w1FailedDoc?.queueQueuedAt ?? null).toBeNull();
    expect(w1FailedDoc?.queueClaimedAt ?? null).toBeNull();
    expect(w1FailedDoc?.queueClaimExpiresAt ?? null).toBeNull();
    expect(w1FailedDoc?.queueClaimToken ?? null).toBeNull();
    // 同步 worktree 失败发生在会话文档创建前：无新增失败会话/无孤儿，原有旧会话已 ended
    const w1SessionsAfterFailure = await db
      .collection('sessions')
      .find({ workflowInstanceId: oid(w1.instanceId) })
      .toArray();
    expect(w1SessionsAfterFailure.length).toBe(w1SessionsBefore.length);
    expect(w1SessionsAfterFailure.filter((doc: any) => doc.status !== 'ended')).toHaveLength(0);

    // W2 自动出队 RUNNING
    setFailWorktreeAdd(ctx.fake, false);
    const w2Start = await waitNewStart(ctx.fake, w2StartBaseline, 30_000);
    ackAcpStart(ctx.fake, w2Start);
    await waitWorkflowNode(
      ctx.user.token,
      w2.id,
      w2Ai.id,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(w2Start.sessionId),
      25_000,
      'W2 dequeued RUNNING',
    );
    const w2Db = await readWorkflowNodeDb(w2.id, w2Ai.id);
    expect(w2Db.queuedAt).toBeNull();
    expect(w2Db.queueIntent).toBeNull();
    expect(w2Db.queueTargetStatus).toBeNull();
    const w2RunningNode = await queryWorkflowNode(ctx.user.token, w2.id, w2Ai.id);
    expect(w2RunningNode?.queuePosition ?? null).toBeNull();
    const concurrency = await queryControllerConcurrency(ctx.user.token, ctx.fake.controllerId);
    expect(concurrency.workflowConcurrency.activeWorkflowCount).toBe(1);
    expect(concurrency.workflowConcurrency.queuedWorkflowCount).toBe(0);
    expect(concurrency.workflowConcurrency.slotsAvailable).toBe(0);
    expect(concurrency.workflowConcurrency.queue).toEqual([]);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: w1.instanceName })).toHaveLength(0);

    // 再次重启 W1 成功（放宽并发上限避免 W2 占槽阻塞验证）
    await setControllerMaxConcurrentWorkflows(ctx.user.token, ctx.fake.controllerId, 100);
    const w1StartBaseline = ctx.fake.starts.length;
    const w1EpochBeforeSecond = Number(w1FailedDb.executionEpoch);
    const secondRestart = await restartNodeRequest(ctx.user.token, w1.instanceId, w1.aiNodeId, RESTART_CONFIG);
    expect(secondRestart.errors).toEqual([]);
    const w1NewStart = await waitNewStart(ctx.fake, w1StartBaseline);
    ackAcpStart(ctx.fake, w1NewStart);
    await waitWorkflowNode(
      ctx.user.token,
      w1.instanceId,
      w1.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(w1NewStart.sessionId) && node.failInfo === null,
      25_000,
      'W1 restarted RUNNING',
    );
    expect(Number((await readWorkflowNodeDb(w1.instanceId, w1.aiNodeId)).executionEpoch)).toBeGreaterThan(w1EpochBeforeSecond);
  }, 120_000);

  it('API-WRR10b 异步会话移除（Redis removed → lifecycle subscriber → transitionFenced fail）+ 重启后迟到 removed 围栏', async () => {
    const ctx = await setupRaceCase('wrr10b');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const epochBefore = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch ?? 0);
    const oldMessagesBaseline = (await querySessionMessages(ctx.user.token, oldSession)).length;
    const resumeBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, oldSession, 'removed');
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'FAILED' && node.failInfo?.source === 'SESSION_START_FAILED',
      25_000,
      'node FAILED after removed event',
    );
    const failedDb = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(failedDb.failInfo?.reason).toContain('会话启动失败或运行中被移除');
    expect(Number(failedDb.executionEpoch)).toBeGreaterThan(epochBefore);
    expect(failedDb.retryPhase).toBeNull();
    expect(failedDb.nextRetryAt).toBeNull();
    expect(ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length).toBe(
      ctx.fake.resumes.slice(0, resumeBaseline).filter((r: any) => String(r.sessionId) === oldSession).length,
    );
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);

    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) =>
        node.status === 'RUNNING' &&
        String(node.sessionId) === String(newStart.sessionId) &&
        node.retryCount === 0 &&
        node.nextRetryAt === null &&
        node.failInfo === null,
      25_000,
      'node restarted after removed',
    );
    const restartedDb = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const epochAfterRestart = Number(restartedDb.executionEpoch);
    const newMessagesBaseline = (await querySessionMessages(ctx.user.token, newStart.sessionId)).length;
    // 迟到 removed（旧会话）→ 锁内/查询过滤零副作用
    await publishSessionStatus(ctx.redis, oldSession, 'removed');
    await sleep(1_500);
    const after = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(after.status).toBe('RUNNING');
    expect(String(after.sessionId)).toBe(String(newStart.sessionId));
    expect(after.failInfo ?? null).toBeNull();
    expect(after.retryCount).toBe(0);
    expect(after.retryPhase).toBeNull();
    expect(after.nextRetryAt).toBeNull();
    expect(Number(after.executionEpoch)).toBe(epochAfterRestart);
    expect((await querySessionMessages(ctx.user.token, oldSession)).length).toBe(oldMessagesBaseline);
    expect((await querySessionMessages(ctx.user.token, newStart.sessionId)).length).toBe(newMessagesBaseline);
    expect(ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length).toBe(
      ctx.fake.resumes.slice(0, resumeBaseline).filter((r: any) => String(r.sessionId) === oldSession).length,
    );
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 60_000);

  it('API-WRR11 旧会话退场：命令准入拒绝、迟到事件零影响、新会话稳定', async () => {
    const ctx = await setupRaceCase('wrr11');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    ackAcpStart(ctx.fake, newStart);
    const newSession = String(newStart.sessionId);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === newSession && node.retryCount === 0,
      25_000,
      'new session bound RUNNING',
    );
    const dbNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const epochAfterRestart = Number(dbNode.executionEpoch);
    const oldMsgsBaseline = (await querySessionMessages(ctx.user.token, oldSession)).length;
    const newMsgsBaseline = (await querySessionMessages(ctx.user.token, newSession)).length;
    const oldResumesBaseline = ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length;
    const acpMessageEventsBaseline = ctx.fake.timeline.filter((e: any) => e.event === 'acp:message').length;
    const db = await getDb();
    const oldAcpMessagesBaseline = await db.collection('acpmessages').countDocuments({ sessionId: oid(oldSession) });
    const sessionsBeforeOldOps = normalizeMongoSnapshot(
      await db.collection('sessions').find({ workflowInstanceId: oid(activated.instanceId) }).sort({ _id: 1 }).toArray(),
    );
    const docBeforeOldOps = normalizeMongoSnapshot(await readWorkflowDoc(activated.instanceId));
    const nodeBeforeOldOps = normalizeMongoSnapshot(await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId));

    const resumeResult = await resumeSession(ctx.user.token, oldSession);
    expect(resumeResult.success).toBe(false);
    expect(resumeResult.error).toBe('session is ended');
    // 夹具：将旧会话 DB 状态置为非 ended（模拟状态过滤不会短路），强制进入 workflow-bound 会话命令准入拒绝路径
    await setSessionStatus(oldSession, 'idling');
    const sendErr = await gqlError(
      `mutation SendOld($sessionId: ID!, $content: String!) {
        sendSessionMessage(sessionId: $sessionId, content: $content, type: text) { id }
      }`,
      { sessionId: oldSession, content: '旧会话不应收到' },
      ctx.user.token,
    );
    expect(sendErr.message).toContain('session is ended');
    // workflow-bound 拒绝：旧会话零 AcpMessage、零 acp:message publish、零 acp:resume
    expect(await db.collection('acpmessages').countDocuments({ sessionId: oid(oldSession) })).toBe(oldAcpMessagesBaseline);
    expect(ctx.fake.timeline.filter((e: any) => e.event === 'acp:message').length).toBe(acpMessageEventsBaseline);
    expect(ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length).toBe(oldResumesBaseline);
    const closeOk = await closeSession(ctx.user.token, oldSession);
    expect(typeof closeOk).toBe('boolean');
    await publishSessionStatus(ctx.redis, oldSession, 'ended');
    await publishSessionStatus(ctx.redis, oldSession, 'idled');
    await publishSessionStatus(ctx.redis, oldSession, 'removed');
    ctx.fake.emitPromptComplete(oldSession);
    await sleep(1_500);

    expect((await querySessionMessages(ctx.user.token, oldSession)).length).toBe(oldMsgsBaseline);
    expect((await querySessionMessages(ctx.user.token, newSession)).length).toBe(newMsgsBaseline);
    expect(ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length).toBe(oldResumesBaseline);
    const after = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(after.status).toBe('RUNNING');
    expect(String(after.sessionId)).toBe(newSession);
    expect(after.retryCount).toBe(0);
    expect(after.retryPhase).toBeNull();
    expect(after.nextRetryAt).toBeNull();
    expect(after.failInfo ?? null).toBeNull();
    expect(Number(after.executionEpoch)).toBe(epochAfterRestart);
    // 零新 session / 实例顶层字段快照不变
    expect(
      normalizeMongoSnapshot(
        await db.collection('sessions').find({ workflowInstanceId: oid(activated.instanceId) }).sort({ _id: 1 }).toArray(),
      ).map((session: any) => ({ id: String(session._id), workflowInstanceId: String(session.workflowInstanceId) })),
    ).toEqual(
      sessionsBeforeOldOps.map((session: any) => ({
        id: String(session._id),
        workflowInstanceId: String(session.workflowInstanceId),
      })),
    );
    expect(normalizeMongoSnapshot(await readWorkflowDoc(activated.instanceId))).toEqual(docBeforeOldOps);
    expect(normalizeMongoSnapshot(await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId))).toEqual(nodeBeforeOldOps);
    const queried = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
    expect(queried).not.toHaveProperty('executionEpoch');
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 60_000);

  it('API-WRR12 只读全局工作区入口拒绝 + 权限/节点/离线/Harness 校验零副作用', async () => {
    const ctx = await setupRaceCase('wrr12');
    const activated = await activate(ctx);
    const beforeNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const beforeDoc = await readWorkflowDoc(activated.instanceId);
    const beforeDocSnapshot = normalizeMongoSnapshot(beforeDoc);
    const beforeNodeSnapshot = normalizeMongoSnapshot(beforeNode);
    const beforeEvents = {
      starts: ctx.fake.starts.length,
      stops: ctx.fake.stops.length,
      resumes: ctx.fake.resumes.length,
      acpMessages: ctx.fake.timeline.filter((e: any) => e.event === 'acp:message').length,
    };
    const beforeTodos = await countTodos(ctx.user.token);
    const db = await getDb();
    const beforeSessions = await db
      .collection('sessions')
      .countDocuments({ workflowInstanceId: { $in: [String(activated.instanceId)] } });
    const beforeOldSessionSnapshot = normalizeMongoSnapshot(await readSessionDoc(activated.sessionId));
    const beforeOldAcpMessages = await db.collection('acpmessages').countDocuments({ sessionId: oid(activated.sessionId) });
    expect(beforeNode).toBeTruthy();

    // ① 团队开发者只读全局工作区
    const team = await createTeamWorkspaceFixture(ctx.user.token, ctx.user.username, 'developer');
    ctx.cleanup.tenantIds.push(team.tenantId);
    ctx.cleanup.workspaceIds.push(team.globalWorkspaceId);
    const readOnlyErr = await restartNodeRequest(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      RESTART_CONFIG,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(readOnlyErr.errors[0]?.message).toBe('global workspace is read-only');

    // ② 其他用户越权
    const userB = await createUser();
    const deniedB = await restartNodeRequest(userB.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(deniedB.errors[0]?.message).toMatch(/工作流实例不存在或无权限/);

    // ③ 不存在节点
    const noNode = await restartNodeRequest(ctx.user.token, activated.instanceId, 'no-such-node', RESTART_CONFIG);
    expect(noNode.errors[0]?.message).toBe('工作流实例中不存在节点：no-such-node');

    // ④ 控制器离线
    await setControllerStatus(ctx.fake.controllerId, 'offline');
    const offline = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(offline.errors[0]?.message).toBe('工作流实例不可用（控制器离线或已删除），请先接续后再操作');
    await setControllerStatus(ctx.fake.controllerId, 'online');

    // ⑤ 控制器不支持的 Harness
    const unsupported = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, {
      ...RESTART_CONFIG,
      acpServerType: 'unsupported-harness',
    });
    expect(unsupported.errors[0]?.message).toContain('控制器不支持该 Harness 类型: unsupported-harness');

    // ⑥ 全部失败零副作用：完整实例顶层快照/节点快照/旧会话快照/事件/消息/待办全量不变
    const afterNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const afterDoc = await readWorkflowDoc(activated.instanceId);
    expect(afterNode.status).toBe(beforeNode.status);
    expect(String(afterNode.sessionId)).toBe(String(beforeNode.sessionId));
    expect(afterNode.executionEpoch).toBe(beforeNode.executionEpoch);
    expect(afterNode.retryCount).toBe(beforeNode.retryCount);
    expect(afterNode.failInfo ?? null).toEqual(beforeNode.failInfo ?? null);
    expect(afterNode.agentConfig).toEqual(beforeNode.agentConfig);
    expect(afterDoc.concurrencySlotHeld).toBe(beforeDoc.concurrencySlotHeld);
    // 完整实例顶层字段（currentNodeNames/lastNode*/queue*/finishedAt/槽位等）与节点全字段快照不变
    expect(normalizeMongoSnapshot(afterDoc)).toEqual(beforeDocSnapshot);
    expect(normalizeMongoSnapshot(afterNode)).toEqual(beforeNodeSnapshot);
    expect({
      starts: ctx.fake.starts.length,
      stops: ctx.fake.stops.length,
      resumes: ctx.fake.resumes.length,
      acpMessages: ctx.fake.timeline.filter((e: any) => e.event === 'acp:message').length,
    }).toEqual(beforeEvents);
    expect(await countTodos(ctx.user.token)).toBe(beforeTodos);
    expect(
      await db
        .collection('sessions')
        .countDocuments({ workflowInstanceId: { $in: [String(activated.instanceId)] } }),
    ).toBe(beforeSessions);
    expect(normalizeMongoSnapshot(await readSessionDoc(activated.sessionId))).toEqual(beforeOldSessionSnapshot);
    expect(await db.collection('acpmessages').countDocuments({ sessionId: oid(activated.sessionId) })).toBe(beforeOldAcpMessages);
  }, 90_000);

  it('API-WRR13 存量缺失 executionEpoch 兼容 + 重启后旧计划不恢复 + 无新索引', async () => {
    const ctx = await setupRaceCase('wrr13');
    const activated = await activate(ctx);
    const oldSession = activated.sessionId;
    await unsetWorkflowNodeField(activated.instanceId, activated.aiNodeId, 'executionEpoch');
    await patchWorkflowNode(activated.instanceId, activated.aiNodeId, {
      retryCount: 4,
      retryPhase: 'SCHEDULED',
      retryTrigger: 'ENDED',
      nextRetryAt: new Date(Date.now() - 1_000),
    });
    expect((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch).toBeUndefined();
    const startBaseline = ctx.fake.starts.length;
    const restart = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(restart.errors).toEqual([]);
    const newStart = await waitNewStart(ctx.fake, startBaseline);
    ackAcpStart(ctx.fake, newStart);
    await waitWorkflowNode(
      ctx.user.token,
      activated.instanceId,
      activated.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(newStart.sessionId) && node.retryCount === 0,
      25_000,
      'legacy node restarted',
    );
    const dbNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    expect(Number.isInteger(dbNode.executionEpoch) && dbNode.executionEpoch > 0).toBe(true);
    expect(dbNode.retryPhase).toBeNull();
    expect(dbNode.nextRetryAt).toBeNull();
    const oldResumesBaseline = ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length;
    await sleep(35_000);
    expect(ctx.fake.resumes.filter((r: any) => String(r.sessionId) === oldSession).length).toBe(oldResumesBaseline);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, oldSession))).toBe(0);

    // 独立实例：缺失字段的正常自动重试兼容路径（0→1 推进）
    const second = await activate(ctx);
    await unsetWorkflowNodeField(second.instanceId, second.aiNodeId, 'executionEpoch');
    const resumeBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, second.sessionId, 'ended');
    const resumeEvent = await waitFor(
      () => (ctx.fake.resumes.slice(resumeBaseline).find((r: any) => String(r.sessionId) === second.sessionId) as any) ?? undefined,
      20_000,
      'legacy retry resume',
    );
    ackAcpResume(ctx.fake, resumeEvent);
    await waitSessionIdling(ctx.user.token, second.sessionId, 20_000);
    await waitWorkflowNode(
      ctx.user.token,
      second.instanceId,
      second.aiNodeId,
      (node) => node.retryCount === 1 && node.nextRetryAt === null,
      20_000,
      'legacy retry executed',
    );
    const secondDb = await readWorkflowNodeDb(second.instanceId, second.aiNodeId);
    expect(Number(secondDb.executionEpoch)).toBeGreaterThanOrEqual(1);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, second.sessionId))).toBeGreaterThanOrEqual(1);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: second.instanceName })).toHaveLength(0);

    // 索引与既有基线精确集合比对（键顺序/name/options/partialFilterExpression/数量均一致，无新索引）
    const db = await getDb();
    const indexes = await db.collection('workflowinstances').listIndexes().toArray();
    expect(indexes.some((idx: any) => JSON.stringify(idx.key ?? {}).includes('executionEpoch'))).toBe(false);
    expect(indexes.some((idx: any) => String(idx.name ?? '').includes('executionEpoch'))).toBe(false);
    const normalizedActual = normalizeIndexes(indexes);
    const normalizedExpected = [...EXPECTED_WORKFLOW_INSTANCE_INDEXES].sort((a, b) => a.name.localeCompare(b.name));
    expect(normalizedActual).toHaveLength(normalizedExpected.length);
    expect(normalizedActual).toEqual(normalizedExpected);
  }, 120_000);

  it('API-WRR14 并发槽位保持与多租户/系统工作区边界', async () => {
    // ① 槽位：W1 自动重试/重启期间槽位保持；W1 失败释放后 W2 自动出队
    const ctx = await setupRaceCase('wrr14', { maxConcurrent: 1 });
    const w1 = await activate(ctx, { name: 'wrr14-w1' });
    const w2 = await createWorkflowWithNodes(
      ctx.user.token,
      ctx.fake,
      ctx.workspaceId,
      [humanNode(), aiNode({ dependsOn: ['human'] })],
      'wrr14-w2',
    );
    ctx.cleanup.instanceIds.push(w2.id);
    const w2Human = w2.nodes.find((n: any) => n.type === 'HUMAN');
    const w2Ai = w2.nodes.find((n: any) => n.type === 'AI');
    await completeHumanNode(ctx.user.token, w2.id, w2Human.id);
    const w2Queued = await waitWorkflowNode(
      ctx.user.token,
      w2.id,
      w2Ai.id,
      (node) => node.status === 'QUEUED',
      20_000,
      'W2 QUEUED',
    );
    expect(w2Queued.queuePosition).toBe(1);
    const w2StartBaseline = ctx.fake.starts.length;
    const oldResumesBaseline = ctx.fake.resumes.length;
    await publishSessionStatus(ctx.redis, w1.sessionId, 'ended');
    await waitFor(
      async () => ((await readWorkflowNodeDb(w1.instanceId, w1.aiNodeId)).retryPhase === 'RECONNECTING' ? true : undefined),
      20_000,
      'W1 RECONNECTING',
    );
    expect((await readWorkflowDoc(w1.instanceId))?.concurrencySlotHeld).toBe(true);
    expect((await readWorkflowNodeDb(w2.id, w2Ai.id)).status).toBe('QUEUED');
    expect(newStartsAfter(ctx.fake, w2StartBaseline).length).toBe(0);
    const retryingView = await queryControllerConcurrency(ctx.user.token, ctx.fake.controllerId);
    expect(retryingView.workflowConcurrency.activeWorkflowCount).toBe(1);
    expect(retryingView.workflowConcurrency.queuedWorkflowCount).toBe(1);
    expect(retryingView.workflowConcurrency.slotsAvailable).toBe(0);
    expect(retryingView.workflowConcurrency.queue).toHaveLength(1);
    expect(retryingView.workflowConcurrency.queue[0]?.workflowInstanceId).toBe(String(w2.id));
    expect((await queryWorkflowNode(ctx.user.token, w2.id, w2Ai.id))?.queuePosition).toBe(1);

    const w1StartBaseline = ctx.fake.starts.length;
    const restartW1 = await restartNodeRequest(ctx.user.token, w1.instanceId, w1.aiNodeId, RESTART_CONFIG);
    expect(restartW1.errors).toEqual([]);
    const w1NewStart = await waitNewStart(ctx.fake, w1StartBaseline);
    ackAcpStart(ctx.fake, w1NewStart);
    await waitWorkflowNode(
      ctx.user.token,
      w1.instanceId,
      w1.aiNodeId,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(w1NewStart.sessionId),
      25_000,
      'W1 restarted holding slot',
    );
    expect((await readWorkflowDoc(w1.instanceId))?.concurrencySlotHeld).toBe(true);
    expect((await readWorkflowNodeDb(w2.id, w2Ai.id)).status).toBe('QUEUED');
    // W1 重启只允许产生 W1 新会话 acp:start；W2 仍排队不得收到 acp:start
    expect(newStartsAfter(ctx.fake, w2StartBaseline).map((s: any) => String(s.sessionId))).toEqual([
      String(w1NewStart.sessionId),
    ]);
    const restartedView = await queryControllerConcurrency(ctx.user.token, ctx.fake.controllerId);
    expect(restartedView.workflowConcurrency.activeWorkflowCount).toBe(1);
    expect(restartedView.workflowConcurrency.queuedWorkflowCount).toBe(1);
    expect(restartedView.workflowConcurrency.slotsAvailable).toBe(0);
    expect(restartedView.workflowConcurrency.queue).toHaveLength(1);
    expect((await queryWorkflowNode(ctx.user.token, w2.id, w2Ai.id))?.queuePosition).toBe(1);

    const w2DequeueBaseline = ctx.fake.starts.length;
    await failNodeRequest(ctx.user.token, w1.instanceId, w1.aiNodeId, '槽位释放');
    await waitWorkflowNode(ctx.user.token, w1.instanceId, w1.aiNodeId, (node) => node.status === 'FAILED', 20_000, 'W1 FAILED');
    const w2Start = await waitNewStart(ctx.fake, w2DequeueBaseline, 30_000);
    ackAcpStart(ctx.fake, w2Start);
    await waitWorkflowNode(
      ctx.user.token,
      w2.id,
      w2Ai.id,
      (node) => node.status === 'RUNNING' && String(node.sessionId) === String(w2Start.sessionId),
      25_000,
      'W2 dequeued after W1 failed',
    );
    const concurrency = await waitControllerConcurrency(
      ctx.user.token,
      ctx.fake.controllerId,
      (view) => view.workflowConcurrency.activeWorkflowCount === 1 && view.workflowConcurrency.queuedWorkflowCount === 0,
      'controller concurrency 1 active 0 queued',
      20_000,
    );
    expect(concurrency.workflowConcurrency.queue).toEqual([]);
    expect(concurrency.workflowConcurrency.slotsAvailable).toBe(0);
    expect((await queryWorkflowNode(ctx.user.token, w2.id, w2Ai.id))?.queuePosition ?? null).toBeNull();
    await waitFor(
      async () => ((await readSessionDoc(String(w2Start.sessionId)))?.status === 'idling' ? true : undefined),
      20_000,
      'W2 session idling after dequeue',
    ).catch(() => undefined);
    expect((await readWorkflowNodeDb(w2.id, w2Ai.id)).queuedAt).toBeNull();
    await sleep(1_000);
    expect(ctx.fake.resumes.slice(oldResumesBaseline).some((r: any) => String(r.sessionId) === w1.sessionId)).toBe(true);
    expect((await readWorkflowNodeDb(w1.instanceId, w1.aiNodeId)).status).toBe('FAILED');

    // ② 团队租户系统上下文：后台重试/重启归属与跨租户隔离
    const teamCtx = await setupRaceCase('wrr14team');
    const team = await createTeamWorkspaceFixture(teamCtx.user.token, teamCtx.user.username, 'admin');
    teamCtx.cleanup.tenantIds.push(team.tenantId);
    teamCtx.cleanup.workspaceIds.push(team.workspaceId, team.globalWorkspaceId);
    const teamHeaders = { 'x-workspace-id': team.workspaceId };
    const teamFake = await registerRaceFakeController(teamCtx.user.token, 'wrr14teamws', {
      workspaceIdHeader: team.workspaceId,
    });
    teamCtx.cleanup.fakes.push(teamFake);
    teamCtx.cleanup.controllerIds.push(teamFake.controllerId);
    const teamWorkspaceId = await createWorkspace(teamCtx.user.token, teamFake.controllerId, {
      git: true,
      workspaceIdHeader: team.workspaceId,
    });
    teamCtx.cleanup.workspaceIds.push(teamWorkspaceId);
    await refreshAcpCapabilities(teamCtx.user.token, teamFake.controllerId, teamHeaders);
    const teamActivated = await activateWorkflowWithManualAck(
      teamCtx.user.token,
      teamFake,
      teamWorkspaceId,
      {
        name: 'wrr14-team-wf',
        headers: teamHeaders,
      },
    );
    teamCtx.cleanup.instanceIds.push(teamActivated.instanceId);
    const teamInstanceBefore = await readWorkflowDoc(teamActivated.instanceId);
    expect(String(teamInstanceBefore.tenantId)).toBe(team.tenantId);
    expect(String(teamInstanceBefore.resourceWorkspaceId)).toBe(team.workspaceId);
    expect(String(teamInstanceBefore.userId)).toBe(teamCtx.user.userId);

    // 团队租户后台自动重试（无请求 ALS）在系统工作区上下文内执行
    const teamResumeBaseline = teamFake.resumes.length;
    await publishSessionStatus(teamCtx.redis, teamActivated.sessionId, 'ended');
    const teamResumeEvent = await waitFor(
      () => (teamFake.resumes.slice(teamResumeBaseline).find((r: any) => String(r.sessionId) === teamActivated.sessionId) as any) ?? undefined,
      25_000,
      'team background retry resume',
    );
    ackAcpResume(teamFake, teamResumeEvent);
    await waitSessionIdlingWithHeaders(teamCtx.user.token, teamActivated.sessionId, teamHeaders, 20_000);
    await waitWorkflowNode(
      teamCtx.user.token,
      teamActivated.instanceId,
      teamActivated.aiNodeId,
      (node) => node.retryCount === 1 && node.nextRetryAt === null,
      25_000,
      'team retry executed',
      teamHeaders,
    );

    const teamStartBaseline = teamFake.starts.length;
    const teamRestart = await restartNodeRequest(
      teamCtx.user.token,
      teamActivated.instanceId,
      teamActivated.aiNodeId,
      RESTART_CONFIG,
      teamHeaders,
    );
    expect(teamRestart.errors).toEqual([]);
    const teamNewStart = await waitNewStart(teamFake, teamStartBaseline);
    ackAcpStart(teamFake, teamNewStart);
    await waitWorkflowNode(
      teamCtx.user.token,
      teamActivated.instanceId,
      teamActivated.aiNodeId,
      (node) =>
        node.status === 'RUNNING' &&
        String(node.sessionId) === String(teamNewStart.sessionId) &&
        node.retryCount === 0,
      25_000,
      'team restart RUNNING',
      teamHeaders,
    );
    const teamInstanceAfter = await readWorkflowDoc(teamActivated.instanceId);
    expect(String(teamInstanceAfter.tenantId)).toBe(team.tenantId);
    expect(String(teamInstanceAfter.resourceWorkspaceId)).toBe(team.workspaceId);
    expect(String(teamInstanceAfter.userId)).toBe(teamCtx.user.userId);
    const teamSessionDoc = await readSessionDoc(String(teamNewStart.sessionId));
    expect(String(teamSessionDoc?.tenantId)).toBe(team.tenantId);
    const teamQuery = await queryWorkflowInstanceRequest(
      teamCtx.user.token,
      teamActivated.instanceId,
      teamHeaders,
    );
    expect(teamQuery.errors).toEqual([]);
    expect(teamQuery.instance).toBeTruthy();
    expect(JSON.stringify(teamQuery.instance)).not.toContain('executionEpoch');

    // ③ 存量缺失 resourceWorkspaceId 的团队实例：后台自动重试 + removed → transitionFenced 条件 fail 全链路
    const teamDb = await getDb();
    await teamDb.collection('workflowinstances').updateOne(
      { _id: oid(teamActivated.instanceId) },
      { $unset: { resourceWorkspaceId: '' } },
    );
    const legacyTeamDoc = await readWorkflowDoc(teamActivated.instanceId);
    expect(legacyTeamDoc?.resourceWorkspaceId ?? null).toBeNull();
    const legacySession = String(teamNewStart.sessionId);
    const legacyResumeBaseline = teamFake.resumes.length;
    await publishSessionStatus(teamCtx.redis, legacySession, 'ended');
    const legacyResumeEvent = await waitFor(
      () => (teamFake.resumes.slice(legacyResumeBaseline).find((r: any) => String(r.sessionId) === legacySession) as any) ?? undefined,
      25_000,
      'legacy team background retry resume (missing resourceWorkspaceId)',
    );
    ackAcpResume(teamFake, legacyResumeEvent);
    await waitSessionIdlingWithHeaders(teamCtx.user.token, legacySession, teamHeaders, 20_000);
    // 存量缺失 resourceWorkspaceId 的团队实例在后台重试完成前，团队工作区作用域查询不可见：
    // 以 DB 事实源校验重试成功，随后 removed 条件转移经扫描/条件写回恢复归属后再经 GraphQL 校验
    const legacyRetriedDb = await waitFor(
      async () => {
        const node = await readWorkflowNodeDb(teamActivated.instanceId, teamActivated.aiNodeId);
        return node?.retryCount === 1 && node?.nextRetryAt === null ? node : undefined;
      },
      25_000,
      'legacy team retry executed (DB)',
    );
    expect(legacyRetriedDb.retryPhase).toBeNull();
    const legacyEpochBeforeRemoved = Number(legacyRetriedDb.executionEpoch);
    await publishSessionStatus(teamCtx.redis, legacySession, 'removed');
    await waitWorkflowNode(
      teamCtx.user.token,
      teamActivated.instanceId,
      teamActivated.aiNodeId,
      (node) => node.status === 'FAILED' && node.failInfo?.source === 'SESSION_START_FAILED',
      25_000,
      'legacy team transitionFenced fail on removed (not instance_deleted)',
      teamHeaders,
    );
    const legacyFailedDb = await readWorkflowNodeDb(teamActivated.instanceId, teamActivated.aiNodeId);
    expect(legacyFailedDb.status).toBe('FAILED');
    expect(legacyFailedDb.failInfo?.source).toBe('SESSION_START_FAILED');
    expect(Number(legacyFailedDb.executionEpoch)).toBeGreaterThan(legacyEpochBeforeRemoved);
    expect(legacyFailedDb.retryPhase).toBeNull();
    expect(legacyFailedDb.nextRetryAt).toBeNull();
    expect(
      await listWorkflowInterventionTodos(teamCtx.user.token, { instanceName: teamActivated.instanceName }),
    ).toHaveLength(0);
    // 未冻结：实例归属仍团队租户（unscoped 写回后资源工作区类型正确）
    const legacyAfterDoc = await readWorkflowDoc(teamActivated.instanceId);
    expect(String(legacyAfterDoc.tenantId)).toBe(team.tenantId);
    if (legacyAfterDoc.resourceWorkspaceId != null) {
      expect(String(legacyAfterDoc.resourceWorkspaceId)).toBe(team.workspaceId);
    }

    // 其他租户用户 B 不可见/不可操作：跨租户/跨工作区完整零变化快照
    const userB = await createUser();
    const bQuery = await queryWorkflowInstanceRequest(userB.token, teamActivated.instanceId);
    expect(bQuery.instance ?? null).toBeNull();
    // 同用户 A 切换到个人工作区（其他工作区）也不可见团队工作区实例
    const crossWorkspaceQuery = await queryWorkflowInstanceRequest(
      teamCtx.user.token,
      teamActivated.instanceId,
      { 'x-workspace-id': teamCtx.workspaceId },
    );
    expect(crossWorkspaceQuery.instance ?? null).toBeNull();
    const beforeEvents = {
      starts: teamFake.starts.length,
      stops: teamFake.stops.length,
      resumes: teamFake.resumes.length,
      acpMessages: teamFake.timeline.filter((e: any) => e.event === 'acp:message').length,
    };
    const beforeBDoc = normalizeMongoSnapshot(await readWorkflowDoc(teamActivated.instanceId));
    const beforeBNodes = normalizeMongoSnapshot(
      (await teamDb.collection('workflowinstances').findOne({ _id: oid(teamActivated.instanceId) }))?.nodes ?? [],
    );
    const beforeBSessions = normalizeMongoSnapshot(
      await teamDb
        .collection('sessions')
        .find({ workflowInstanceId: oid(teamActivated.instanceId) })
        .sort({ _id: 1 })
        .toArray(),
    );
    const beforeBTodos = normalizeMongoSnapshot(
      await listWorkflowInterventionTodos(teamCtx.user.token, { instanceName: teamActivated.instanceName }),
    );
    const bRestart = await restartNodeRequest(userB.token, teamActivated.instanceId, teamActivated.aiNodeId, RESTART_CONFIG);
    expect(bRestart.errors.length).toBeGreaterThan(0);
    const afterBDoc = normalizeMongoSnapshot(await readWorkflowDoc(teamActivated.instanceId));
    const afterBNodes = normalizeMongoSnapshot(
      (await teamDb.collection('workflowinstances').findOne({ _id: oid(teamActivated.instanceId) }))?.nodes ?? [],
    );
    const afterBSessions = normalizeMongoSnapshot(
      await teamDb
        .collection('sessions')
        .find({ workflowInstanceId: oid(teamActivated.instanceId) })
        .sort({ _id: 1 })
        .toArray(),
    );
    const afterBTodos = normalizeMongoSnapshot(
      await listWorkflowInterventionTodos(teamCtx.user.token, { instanceName: teamActivated.instanceName }),
    );
    expect(afterBDoc).toEqual(beforeBDoc);
    expect(afterBNodes).toEqual(beforeBNodes);
    expect(afterBSessions).toEqual(beforeBSessions);
    expect(afterBTodos).toEqual(beforeBTodos);
    expect({
      starts: teamFake.starts.length,
      stops: teamFake.stops.length,
      resumes: teamFake.resumes.length,
      acpMessages: teamFake.timeline.filter((e: any) => e.event === 'acp:message').length,
    }).toEqual(beforeEvents);
  }, 120_000);
});
