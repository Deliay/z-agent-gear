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
    expect(finalNode).toMatchObject({ status: 'RUNNING', retryCount: 0, failInfo: null });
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
    expect(after.failInfo).toBeNull();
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
    expect(dbA.failInfo).toBeNull();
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

  it('API-WRR9 连续快速两次手动重启（顺序 + 并发）', async () => {
    const ctx = await setupRaceCase('wrr9');
    const activated = await activate(ctx);
    const session1 = activated.sessionId;
    const epochBefore = Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch ?? 0);

    const baselineA = ctx.fake.starts.length;
    const r1 = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, RESTART_CONFIG);
    expect(r1.errors).toEqual([]);
    const startA = await waitNewStart(ctx.fake, baselineA);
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

    const baselineB = ctx.fake.starts.length;
    const configB = { ...RESTART_CONFIG, modelId: 'model-b' };
    const r2 = await restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, configB);
    expect(r2.errors).toEqual([]);
    const startB = await waitNewStart(ctx.fake, baselineB);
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
    expect(Number(dbNode.executionEpoch)).toBeGreaterThanOrEqual(epochBefore + 2);
    expect(dbNode.retryPhase).toBeNull();
    expect(dbNode.failInfo).toBeNull();
    expect((await readSessionDoc(session2))?.status).toBe('ended');
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, session1))).toBe(0);
    expect(countFallbackPrompt(await querySessionMessages(ctx.user.token, session2))).toBe(0);

    // 并发两次重启：最终绑定一个最新成功会话，无交叉/残留
    const concurrent = await Promise.allSettled([
      restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, { ...RESTART_CONFIG, modelId: 'model-c' }),
      restartNodeRequest(ctx.user.token, activated.instanceId, activated.aiNodeId, { ...RESTART_CONFIG, modelId: 'model-d' }),
    ]);
    const baselineC = ctx.fake.starts.length;
    await sleep(500);
    for (const start of newStartsAfter(ctx.fake, baselineC)) ackAcpStart(ctx.fake, start);
    const finalAfterConcurrent = await waitFor(
      async () => {
        const node = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
        return node?.status === 'RUNNING' && node.sessionId ? node : undefined;
      },
      25_000,
      'final node RUNNING after concurrent restarts',
    );
    expect(Number((await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId)).executionEpoch)).toBeGreaterThanOrEqual(
      Number(dbNode.executionEpoch),
    );
    const startsMaybe = newStartsAfter(ctx.fake, baselineC);
    if (startsMaybe.length > 0) {
      const lastStart = startsMaybe[startsMaybe.length - 1];
      expect(String(finalAfterConcurrent.sessionId)).toBe(String(lastStart.sessionId));
    }
    expect(concurrent.every((item) => item.status === 'fulfilled')).toBe(true);
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 90_000);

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
    await waitWorkflowNode(
      ctx.user.token,
      w2.id,
      w2Ai.id,
      (node) => node.status === 'QUEUED' && String(node.sessionId ?? '') === '',
      20_000,
      'W2 AI QUEUED',
    );
    const w1BeforeRestart = await readWorkflowDoc(w1.instanceId);
    expect(w1BeforeRestart?.concurrencySlotHeld).toBe(true);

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
    expect(Number(w1FailedDb.executionEpoch)).toBeGreaterThan(w1EpochBefore);
    expect((await readSessionDoc(w1OldSession))?.status).toBe('ended');
    expect((await readWorkflowDoc(w1.instanceId))?.concurrencySlotHeld).toBe(false);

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
    const concurrency = await queryControllerConcurrency(ctx.user.token, ctx.fake.controllerId);
    expect(concurrency.workflowConcurrency.activeWorkflowCount).toBe(1);
    expect(concurrency.workflowConcurrency.queuedWorkflowCount).toBe(0);
    expect((await listWorkflowInterventionTodos(ctx.user.token, { instanceName: w1.instanceName })).length).toBeLessThanOrEqual(1);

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
    expect(after.failInfo).toBeNull();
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

    const resumeResult = await resumeSession(ctx.user.token, oldSession);
    expect(resumeResult.success).toBe(false);
    expect(resumeResult.error).toBe('session is ended');
    const sendErr = await gqlError(
      `mutation SendOld($sessionId: ID!, $content: String!) {
        sendSessionMessage(sessionId: $sessionId, content: $content, type: text) { id }
      }`,
      { sessionId: oldSession, content: '旧会话不应收到' },
      ctx.user.token,
    );
    expect(sendErr.message).toContain('session is ended');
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
    expect(after.failInfo).toBeNull();
    expect(Number(after.executionEpoch)).toBe(epochAfterRestart);
    const queried = await queryWorkflowNode(ctx.user.token, activated.instanceId, activated.aiNodeId);
    expect(queried).not.toHaveProperty('executionEpoch');
    expect(await listWorkflowInterventionTodos(ctx.user.token, { instanceName: activated.instanceName })).toHaveLength(0);
  }, 60_000);

  it('API-WRR12 只读全局工作区入口拒绝 + 权限/节点/离线/Harness 校验零副作用', async () => {
    const ctx = await setupRaceCase('wrr12');
    const activated = await activate(ctx);
    const beforeNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const beforeDoc = await readWorkflowDoc(activated.instanceId);
    const beforeEvents = {
      starts: ctx.fake.starts.length,
      stops: ctx.fake.stops.length,
      resumes: ctx.fake.resumes.length,
    };
    const beforeTodos = await countTodos(ctx.user.token);
    const beforeSessions = await (await getDb())
      .collection('sessions')
      .countDocuments({ workflowInstanceId: { $in: [String(activated.instanceId)] } });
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

    // ⑥ 全部失败零副作用
    const afterNode = await readWorkflowNodeDb(activated.instanceId, activated.aiNodeId);
    const afterDoc = await readWorkflowDoc(activated.instanceId);
    expect(afterNode.status).toBe(beforeNode.status);
    expect(String(afterNode.sessionId)).toBe(String(beforeNode.sessionId));
    expect(afterNode.executionEpoch).toBe(beforeNode.executionEpoch);
    expect(afterNode.retryCount).toBe(beforeNode.retryCount);
    expect(afterNode.failInfo ?? null).toEqual(beforeNode.failInfo ?? null);
    expect(afterNode.agentConfig).toEqual(beforeNode.agentConfig);
    expect(afterDoc.concurrencySlotHeld).toBe(beforeDoc.concurrencySlotHeld);
    expect({
      starts: ctx.fake.starts.length,
      stops: ctx.fake.stops.length,
      resumes: ctx.fake.resumes.length,
    }).toEqual(beforeEvents);
    expect(await countTodos(ctx.user.token)).toBe(beforeTodos);
    expect(
      await (await getDb())
        .collection('sessions')
        .countDocuments({ workflowInstanceId: { $in: [String(activated.instanceId)] } }),
    ).toBe(beforeSessions);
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

    // 无新索引/无 executionEpoch 索引
    const db = await getDb();
    const indexes = await db.collection('workflowinstances').listIndexes().toArray();
    expect(indexes.some((idx: any) => JSON.stringify(idx.key ?? {}).includes('executionEpoch'))).toBe(false);
    expect(indexes.some((idx: any) => String(idx.name ?? '').includes('executionEpoch'))).toBe(false);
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
    await waitWorkflowNode(ctx.user.token, w2.id, w2Ai.id, (node) => node.status === 'QUEUED', 20_000, 'W2 QUEUED');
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
    expect(newStartsAfter(ctx.fake, w2StartBaseline).length).toBe(0);

    await failNodeRequest(ctx.user.token, w1.instanceId, w1.aiNodeId, '槽位释放');
    await waitWorkflowNode(ctx.user.token, w1.instanceId, w1.aiNodeId, (node) => node.status === 'FAILED', 20_000, 'W1 FAILED');
    const w2Start = await waitNewStart(ctx.fake, w2StartBaseline, 30_000);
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
    await waitSessionIdling(teamCtx.user.token, teamActivated.sessionId, 20_000);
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

    // 其他租户用户 B 不可见/不可操作
    const userB = await createUser();
    const bQuery = await queryWorkflowInstanceRequest(userB.token, teamActivated.instanceId);
    expect(bQuery.instance ?? null).toBeNull();
    const beforeEvents = {
      starts: teamFake.starts.length,
      stops: teamFake.stops.length,
      resumes: teamFake.resumes.length,
    };
    const bRestart = await restartNodeRequest(userB.token, teamActivated.instanceId, teamActivated.aiNodeId, RESTART_CONFIG);
    expect(bRestart.errors.length).toBeGreaterThan(0);
    expect({
      starts: teamFake.starts.length,
      stops: teamFake.stops.length,
      resumes: teamFake.resumes.length,
    }).toEqual(beforeEvents);
  }, 120_000);
});
