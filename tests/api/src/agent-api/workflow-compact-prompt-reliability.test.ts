import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  COMPACT_RESUME_OPTIONS,
  COMPACT_REWORK_OPTIONS,
  BASELINE_ACP_MESSAGE_FIELDS,
  BASELINE_WORKFLOW_INSTANCE_FIELDS,
  BASELINE_WORKFLOW_NODE_FIELDS,
  HAS_MONGO,
  HAS_REDIS,
  ackAcpResume,
  ackAcpStart,
  acpMessageText,
  assertAllowedFieldList,
  assertNoNewSchemaFields,
  assertSessionStatusEnvelope,
  callWorkflowTool,
  cleanupRaceFixtures,
  completeHumanNodeWithHeaders,
  countInputContaining,
  createGraphqlSession,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  deleteWorkflowInstanceWithHeaders,
  emitAssistantOutput,
  emitPromptComplete,
  emitPromptStart,
  failNodeWithHeaders,
  findInputMatching,
  getDb,
  getExpectedCompactCommand,
  getRedis,
  gql,
  gqlRaw,
  inputMessages,
  isCompactCommandText,
  latestSessionToken,
  listWorkflowInterventionTodos,
  oid,
  publishSessionStatus,
  querySessionStatusWithHeaders,
  queryWorkflowInstanceRequest,
  queryWorkflowNode,
  readAcpMessages,
  readSessionDoc,
  readWorkflowDoc,
  readWorkflowNodeDb,
  refreshAcpCapabilities,
  registerCompactFakeController,
  rejectNodeWithHeaders,
  restartNodeWithHeaders,
  setupCompactCase,
  setupWorkflowWithBehavior,
  sleep,
  startWorkflowToAi,
  startWorkflowToReview,
  waitFor,
  waitForInputCount,
  waitForPromptInput,
  waitNodeWithHeaders,
  waitSessionStatusWithHeaders,
  watchRedis,
  type CompactCase,
  type CompactWorkflow,
  type RedisWatcher,
} from './workflow-compact-prompt-reliability-support.js';

let cleanupStates: CompactCase['cleanup'][] = [];

beforeEach(() => {
  cleanupStates = [];
});

afterEach(async () => {
  for (const cleanup of cleanupStates) {
    await cleanupRaceFixtures(cleanup);
  }
  cleanupStates = [];
}, 60_000);

async function createCase(
  tag: string,
  behavior: CompactCase['wf'] extends never ? never : Parameters<typeof setupCompactCase>[1],
  opts: Parameters<typeof setupCompactCase>[2] = {},
): Promise<CompactCase> {
  const ctx = await setupCompactCase(tag, behavior, opts);
  cleanupStates.push(ctx.cleanup);
  return ctx;
}

interface ActivatedCase extends CompactCase {
  execSessionId: string;
  execSessionToken: string;
  execNodeId: string;
  inputNodeId: string;
  reviewNodeId?: string;
}

async function createReviewCase(
  tag: string,
  behavior: Parameters<typeof setupCompactCase>[1],
  opts: Parameters<typeof setupCompactCase>[2] = {},
): Promise<ActivatedCase> {
  const ctx = await createCase(tag, behavior, opts);
  const activated = await startWorkflowToReview(ctx.user.token, ctx.fake, ctx.wf);
  return { ...ctx, ...activated };
}

async function triggerReworkCompact(
  ctx: ActivatedCase,
  reason: string,
): Promise<{ compactRow: Awaited<ReturnType<typeof waitForPromptInput>>; compactCommand: string; baselineInputs: number }> {
  const compactCommand = await getExpectedCompactCommand();
  const baselineInputs = inputMessages(await readAcpMessages(ctx.execSessionId)).length;
  await rejectNodeWithHeaders(
    ctx.user.token,
    ctx.wf.instanceId,
    ctx.reviewNodeId!,
    reason,
    ctx.headers,
  );
  const compactRow = await waitForPromptInput(
    ctx.execSessionId,
    (text) => isCompactCommandText(text, compactCommand),
    15_000,
    `compact command input for ${ctx.execSessionId}`,
  );
  return { compactRow, compactCommand, baselineInputs };
}

async function finishCompactionAndWaitFollowUp(
  ctx: ActivatedCase,
  reason: string,
  followUpMatcher?: (text: string) => boolean,
): Promise<Awaited<ReturnType<typeof waitForPromptInput>>> {
  await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['idling'], 15_000, ctx.headers);
  emitPromptStart(ctx.fake, ctx.execSessionId);
  await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['running'], 10_000, ctx.headers).catch(() => undefined);
  emitPromptComplete(ctx.fake, ctx.execSessionId);
  const matcher = followUpMatcher ?? ((text: string) => text.includes(reason) && text.includes('completeCurrentRework'));
  return waitForPromptInput(ctx.execSessionId, matcher, 15_000, `follow-up prompt for ${ctx.execSessionId}`);
}

describe.skipIf(!HAS_MONGO)('Workflow Compact Prompt Reliability API (API-CPR1~15, Issue #946)', () => {
  it('API-CPR1 返工+自动压缩正常两阶段：压缩完成才下发返工提示词，实时 running 取消观察不重试', async () => {
    const ctx = await createReviewCase('cpr1', COMPACT_REWORK_OPTIONS);
    const reason = '需要修正边界校验';
    const { compactRow, baselineInputs } = await triggerReworkCompact(ctx, reason);

    // 压缩指令先出现，返工提示词尚未下发
    expect(compactRow.direction).toBe('input');
    const beforeIdle = await readAcpMessages(ctx.execSessionId);
    expect(inputMessages(beforeIdle).length).toBe(baselineInputs + 1);
    expect(findInputMatching(beforeIdle, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);
    const execNode = await queryWorkflowNode(ctx.user.token, ctx.wf.instanceId, ctx.execNodeId, ctx.headers);
    expect(execNode?.status).toBe('REWORK');

    const followUp = await finishCompactionAndWaitFollowUp(ctx, reason);
    expect(followUp.text).toContain(reason);
    expect(followUp.text).toContain('completeCurrentRework');
    expect(followUp.text).not.toContain('completeCurrentNode');

    const afterIdle = await readAcpMessages(ctx.execSessionId);
    const compactMatches = findInputMatching(afterIdle, (t) => isCompactCommandText(t, compactRow.text));
    const followUpMatches = findInputMatching(afterIdle, (t) => t.includes(reason) && t.includes('completeCurrentRework'));
    expect(compactMatches).toHaveLength(1);
    expect(followUpMatches).toHaveLength(1);
    expect(afterIdle.indexOf(compactMatches[0])).toBeLessThan(afterIdle.indexOf(followUpMatches[0]));
    expect(followUpMatches[0].text).toContain('completeCurrentRework');

    // 后续轮次进入 running：取消观察，不触发自动重试
    const stopsAfterFollowUp = ctx.fake.stops.length;
    const resumesAfterFollowUp = ctx.fake.resumes.length;
    emitPromptStart(ctx.fake, ctx.execSessionId);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['running'], 10_000, ctx.headers).catch(() => undefined);
    await sleep(2_000);
    const nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
    expect(nodeDb?.status).toBe('REWORK');
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(nodeDb?.nextRetryAt ?? null).toBeNull();
    expect(nodeDb?.failInfo ?? null).toBeNull();
    expect(ctx.fake.starts).toHaveLength(1);
    expect(ctx.fake.stops.length).toBe(stopsAfterFollowUp);
    expect(ctx.fake.resumes.length).toBe(resumesAfterFollowUp);
  }, 60_000);

  it('API-CPR2 复工+自动压缩正常两阶段：AI REJECT → 上游返工完成 → 原会话压缩后下发继续提示词', async () => {
    const ctx = await createCase('cpr2', COMPACT_RESUME_OPTIONS, { includeReview: false });
    const activated = await startWorkflowToAi(ctx.user.token, ctx.fake, ctx.wf);
    const execSessionId = activated.execSessionId;
    const initialStarts = ctx.fake.starts.length;
    const baselineInputs = inputMessages(await readAcpMessages(execSessionId)).length;

    const rej = await callWorkflowTool(
      ctx.fake,
      latestSessionToken(ctx.fake, execSessionId),
      execSessionId,
      'rejectCurrentNode',
      { reason: '上游产物缺失，需补充' },
    );
    expect(rej.isError, rej.text).toBe(false);
    await waitNodeWithHeaders(
      ctx.user.token,
      ctx.wf.instanceId,
      activated.inputNodeId,
      (node) => node.status === 'REWORK',
      15_000,
      'input REWORK',
      ctx.headers,
    );

    const compactCommand = await getExpectedCompactCommand();
    await completeHumanNodeWithHeaders(
      ctx.user.token,
      ctx.wf.instanceId,
      activated.inputNodeId,
      '上游已修正',
      ctx.headers,
    );
    const compactRow = await waitForPromptInput(
      execSessionId,
      (text) => isCompactCommandText(text, compactCommand),
      15_000,
      'compact input for resume flow',
    );
    expect(compactRow.text).toBe(compactCommand);
    const stillNoContinue = await readAcpMessages(execSessionId);
    expect(inputMessages(stillNoContinue).length).toBe(baselineInputs + 1);
    expect(findInputMatching(stillNoContinue, '重新获取上游产物')).toHaveLength(0);

    const execNode = await waitNodeWithHeaders(
      ctx.user.token,
      ctx.wf.instanceId,
      ctx.wf.execNodeId,
      (node) => node.status === 'RUNNING',
      15_000,
      'exec resumed RUNNING',
      ctx.headers,
    );
    expect(execNode.status).toBe('RUNNING');

    await waitSessionStatusWithHeaders(ctx.user.token, execSessionId, ['idling'], 15_000, ctx.headers);
    emitPromptStart(ctx.fake, execSessionId);
    emitPromptComplete(ctx.fake, execSessionId);
    const followUp = await waitForPromptInput(
      execSessionId,
      (text) => text.includes('重新获取上游产物') && text.includes('completeCurrentNode'),
      15_000,
      'resume continue prompt',
    );
    expect(followUp.text).toContain('重新获取上游产物');

    const allInputs = inputMessages(await readAcpMessages(execSessionId));
    const compactInputs = allInputs.filter((m) => isCompactCommandText(m.text, compactCommand));
    const continueInputs = allInputs.filter((m) => m.text.includes('重新获取上游产物'));
    expect(compactInputs).toHaveLength(1);
    expect(continueInputs).toHaveLength(1);
    expect(continueInputs[0].text).toContain('completeCurrentNode');
    expect(allInputs.indexOf(compactInputs[0])).toBeLessThan(allInputs.indexOf(continueInputs[0]));
    expect(ctx.fake.starts.length).toBe(initialStarts);

    emitPromptStart(ctx.fake, execSessionId);
    await sleep(1_500);
    const nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
    expect(nodeDb?.status).toBe('RUNNING');
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(nodeDb?.nextRetryAt ?? null).toBeNull();
  }, 60_000);

  it('API-CPR3 压缩无状态跃迁：短兜底（默认 5s）读到 idling 后下发后续提示词一次', async () => {
    const ctx = await createReviewCase('cpr3', COMPACT_REWORK_OPTIONS);
    const reason = '兜底测试原因';
    const { compactRow, baselineInputs } = await triggerReworkCompact(ctx, reason);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['idling'], 15_000, ctx.headers);
    const t0 = Date.now();
    const immediate = inputMessages(await readAcpMessages(ctx.execSessionId));
    expect(immediate.length).toBe(baselineInputs + 1);
    expect(findInputMatching(immediate, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);

    const followUp = await waitForPromptInput(
      ctx.execSessionId,
      (text) => text.includes(reason) && text.includes('completeCurrentRework'),
      12_000,
      'fallback follow-up prompt',
    );
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeGreaterThanOrEqual(3_500);
    expect(followUp.text).toContain('completeCurrentRework');

    await sleep(2_000);
    const messages = await readAcpMessages(ctx.execSessionId);
    expect(findInputMatching(messages, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(1);
    expect(findInputMatching(messages, (t) => isCompactCommandText(t, compactRow.text))).toHaveLength(1);
    const nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
    expect(nodeDb?.status).toBe('REWORK');
    expect(nodeDb?.retryCount ?? 0).toBe(0);
  }, 60_000);

  it('API-CPR4 长压缩（running 超过 5s）兜底不提前下发；压缩完成后下发并从实际下发时刻起算完整 20s 观察窗口', async () => {
    const ctx = await createReviewCase('cpr4', COMPACT_REWORK_OPTIONS);
    const reason = '长压缩原因';
    const { baselineInputs } = await triggerReworkCompact(ctx, reason);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['idling'], 15_000, ctx.headers);
    emitPromptStart(ctx.fake, ctx.execSessionId);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['running'], 10_000, ctx.headers);

    await sleep(6_000);
    const duringCompression = inputMessages(await readAcpMessages(ctx.execSessionId));
    expect(duringCompression.length).toBe(baselineInputs + 1);
    expect(findInputMatching(duringCompression, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);
    let nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(nodeDb?.nextRetryAt ?? null).toBeNull();

    emitPromptComplete(ctx.fake, ctx.execSessionId);
    const followUp = await waitForPromptInput(
      ctx.execSessionId,
      (text) => text.includes(reason) && text.includes('completeCurrentRework'),
      15_000,
      'long compression follow-up',
    );
    const followUpAt = Date.now();
    expect(followUp.createdAt).toBeInstanceOf(Date);

    // 距流程登记已 >20s（10s+），但距 followUpAt 仅 15s：不应触发观察超时重试
    const waitTo15s = Math.max(0, 15_000 - (Date.now() - followUpAt));
    if (waitTo15s > 0) await sleep(waitTo15s);
    nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
    expect(nodeDb?.status).toBe('REWORK');
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(nodeDb?.nextRetryAt ?? null).toBeNull();
    const todos = await listWorkflowInterventionTodos(ctx.user.token);
    expect(todos).toHaveLength(0);

    emitPromptStart(ctx.fake, ctx.execSessionId);
    await sleep(1_500);
    nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(findInputMatching(await readAcpMessages(ctx.execSessionId), (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(1);
  }, 60_000);

  it('API-CPR5 观察超时无活动 → 自动复用既有中断自动重试（默认 20s）', async () => {
    const ctx = await createReviewCase('cpr5', COMPACT_REWORK_OPTIONS);
    const reason = '观察超时原因';
    await triggerReworkCompact(ctx, reason);
    const followUp = await finishCompactionAndWaitFollowUp(ctx, reason);
    expect(followUp.text).toContain(reason);

    const retryNode = await waitFor(
      async () => {
        const node = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
        return node && (node.retryCount ?? 0) >= 1 ? node : undefined;
      },
      35_000,
      'retryCount >= 1 after watchdog timeout',
    );
    expect(retryNode.retryTrigger).toBe('IDLED');
    expect(['RUNNING', 'REWORK']).toContain(retryNode.status);
    expect(retryNode.status).not.toBe('DONE');
    expect(retryNode.status).not.toBe('FAILED');

    const messages = await readAcpMessages(ctx.execSessionId);
    expect(findInputMatching(messages, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(1);
  }, 60_000);

  it('API-CPR6 观察超时前 AcpMessage 主会话输出补证命中 → 取消观察不重试', async () => {
    const ctx = await createReviewCase('cpr6', COMPACT_REWORK_OPTIONS);
    const reason = '补证命中原因';
    await triggerReworkCompact(ctx, reason);
    const followUp = await finishCompactionAndWaitFollowUp(ctx, reason);
    await sleep(1_500);

    emitAssistantOutput(ctx.fake, ctx.execSessionId, { kind: 'text', text: '正在分析打回原因' });
    await waitFor(
      async () => {
        const rows = await readAcpMessages(ctx.execSessionId);
        return rows.find(
          (row) =>
            row.direction === 'output' &&
            row.type === 'text' &&
            row.subagentId === null &&
            row.createdAt.getTime() > followUp.createdAt.getTime() &&
            row.text.includes('正在分析打回原因'),
        );
      },
      10_000,
      'assistant output proof stored',
    );

    const stopsAfterFollowUp = ctx.fake.stops.length;
    const resumesAfterFollowUp = ctx.fake.resumes.length;
    const waitMs = Math.max(0, followUp.createdAt.getTime() + 22_000 - Date.now());
    if (waitMs > 0) await sleep(waitMs);

    const nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(nodeDb?.nextRetryAt ?? null).toBeNull();
    expect(nodeDb?.failInfo ?? null).toBeNull();
    expect(nodeDb?.status).toBe('REWORK');
    expect(ctx.fake.stops.length).toBe(stopsAfterFollowUp);
    expect(ctx.fake.resumes.length).toBe(resumesAfterFollowUp);
    expect(
      findInputMatching(await readAcpMessages(ctx.execSessionId), (t) => t.includes(reason) && t.includes('completeCurrentRework')),
    ).toHaveLength(1);
    expect(await listWorkflowInterventionTodos(ctx.user.token)).toHaveLength(0);
  }, 60_000);

  it('API-CPR7 补证过滤边界：主会话 notice/compaction 与子会话输出不视为活动 → 超时仍触发重试', async () => {
    const ctx = await createReviewCase('cpr7', COMPACT_REWORK_OPTIONS);
    const reason = '补证过滤原因';
    await triggerReworkCompact(ctx, reason);
    const followUp = await finishCompactionAndWaitFollowUp(ctx, reason);
    await sleep(1_500);

    const notice = emitAssistantOutput(ctx.fake, ctx.execSessionId, { kind: 'notice', title: '系统通知' });
    const compaction = emitAssistantOutput(ctx.fake, ctx.execSessionId, {
      kind: 'compaction',
      compactionId: `cmp-cpr7-${Date.now()}`,
    });
    const sub = emitAssistantOutput(ctx.fake, ctx.execSessionId, {
      kind: 'subagent_text',
      scopeSessionId: `sub-cpr7-${Date.now()}`,
      text: '子会话输出',
    });

    await waitFor(
      async () => {
        const rows = await readAcpMessages(ctx.execSessionId);
        const noticeRow = rows.find((r) => r.type === 'notice' && r.createdAt.getTime() > followUp.createdAt.getTime());
        const compactionRow = rows.find(
          (r) => r.type === 'compaction' && r.createdAt.getTime() > followUp.createdAt.getTime(),
        );
        const subRow = rows.find(
          (r) => r.subagentId !== null && r.createdAt.getTime() > followUp.createdAt.getTime(),
        );
        return noticeRow && compactionRow && subRow ? { noticeRow, compactionRow, subRow } : undefined;
      },
      10_000,
      'filtered output fixtures stored',
    );
    expect(notice).toBeTruthy();
    expect(compaction).toBeTruthy();
    expect(sub).toBeTruthy();

    const retryNode = await waitFor(
      async () => {
        const node = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
        return node && (node.retryCount ?? 0) >= 1 ? node : undefined;
      },
      35_000,
      'retryCount >= 1 for filtered outputs',
    );
    expect(retryNode.retryTrigger).toBe('IDLED');
    const rows = await readAcpMessages(ctx.execSessionId);
    expect(findInputMatching(rows, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(1);
    expect(rows.some((r) => r.type === 'error')).toBe(false);
  }, 60_000);

  it('API-CPR8 后续提示词轮次 idle 不被抑制：立即走既有 IDLED 停滞检测且不二次触发', async () => {
    const ctx = await createReviewCase('cpr8', COMPACT_REWORK_OPTIONS);
    const reason = '后续轮次空闲原因';
    await triggerReworkCompact(ctx, reason);
    const followUp = await finishCompactionAndWaitFollowUp(ctx, reason);
    const followUpAt = Date.now();

    emitPromptStart(ctx.fake, ctx.execSessionId);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['running'], 10_000, ctx.headers).catch(() => undefined);
    emitPromptComplete(ctx.fake, ctx.execSessionId);
    const firstNode = await waitFor(
      async () => {
        const node = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
        return node && (node.retryCount ?? 0) >= 1 ? node : undefined;
      },
      10_000,
      'subsequent idled triggers existing IDLED retry',
    );
    expect(firstNode.retryTrigger).toBe('IDLED');
    expect(Date.now() - followUpAt).toBeLessThan(12_000);
    const firstCount = firstNode.retryCount ?? 0;

    const waitMs = Math.max(0, followUpAt + 23_000 - Date.now());
    if (waitMs > 0) await sleep(waitMs);
    const finalNode = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.execNodeId);
    expect(finalNode?.retryCount ?? 0).toBe(firstCount);
    expect(['RUNNING', 'REWORK']).toContain(finalNode?.status);
    expect(
      findInputMatching(await readAcpMessages(ctx.execSessionId), (t) => t.includes(reason) && t.includes('completeCurrentRework')),
    ).toHaveLength(1);
  }, 60_000);

  it('API-CPR9 压缩等待期间人工 restartNode：旧流程清理、不向旧/新会话补发旧提示词', async () => {
    const ctx = await createReviewCase('cpr9', COMPACT_REWORK_OPTIONS);
    const reason = '重启清理原因';
    const { compactRow } = await triggerReworkCompact(ctx, reason);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['idling'], 15_000, ctx.headers).catch(() => undefined);
    const oldSessionId = ctx.execSessionId;
    const startBaseline = ctx.fake.starts.length;

    const restart = await restartNodeWithHeaders(
      ctx.user.token,
      ctx.wf.instanceId,
      ctx.wf.execNodeId,
      { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
      ctx.headers,
    );
    expect(['RUNNING', 'REWORK']).toContain(restart.status);

    const newStart = await waitFor(
      () =>
        (ctx.fake.starts.slice(startBaseline).find((entry) => entry.sessionId && String(entry.sessionId) !== oldSessionId) as any) ??
        undefined,
      20_000,
      'new acp:start after restart',
    );
    ackAcpStart(ctx.fake, newStart);
    const newNode = await waitNodeWithHeaders(
      ctx.user.token,
      ctx.wf.instanceId,
      ctx.wf.execNodeId,
      (node) => ['RUNNING', 'REWORK'].includes(node.status) && String(node.sessionId) === String(newStart.sessionId),
      20_000,
      'restarted node bound to new session',
      ctx.headers,
    );
    expect(String(newNode.sessionId)).not.toBe(oldSessionId);
    await waitFor(() => (ctx.fake.stops.some((stop) => String(stop.sessionId) === oldSessionId) ? true : undefined), 10_000, 'old session stopped');
    await waitSessionStatusWithHeaders(ctx.user.token, String(newStart.sessionId), ['idling'], 15_000, ctx.headers).catch(() => undefined);

    emitPromptComplete(ctx.fake, oldSessionId);
    await sleep(6_000);

    const oldRows = await readAcpMessages(oldSessionId);
    expect(findInputMatching(oldRows, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);
    expect(findInputMatching(oldRows, (t) => isCompactCommandText(t, compactRow.text))).toHaveLength(1);
    const newRows = await readAcpMessages(String(newStart.sessionId));
    expect(findInputMatching(newRows, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);
    const nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(await listWorkflowInterventionTodos(ctx.user.token)).toHaveLength(0);
  }, 60_000);

  it.skipIf(!HAS_REDIS)('API-CPR10 压缩等待期间会话意外 ended（非 resume 在途）：清理流程、不补发提示词、不重复触发重试（需 REDIS_URL）', async () => {
    const ctx = await createReviewCase('cpr10', COMPACT_REWORK_OPTIONS);
    const reason = '会话意外结束原因';
    await triggerReworkCompact(ctx, reason);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['idling'], 15_000, ctx.headers).catch(() => undefined);
    const oldSessionId = ctx.execSessionId;

    await publishSessionStatus(getRedis(), oldSessionId, 'ended');
    const firstRetry = await waitFor(
      async () => {
        const node = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
        return node && (node.retryCount ?? 0) >= 1 ? node : undefined;
      },
      12_000,
      'ENDED retry scheduled once',
    );
    expect([ 'ENDED', null ]).toContain(firstRetry.retryTrigger ?? null);
    const retryCountAfterEnded = firstRetry.retryCount ?? 0;

    await sleep(6_000);
    const rows = await readAcpMessages(oldSessionId);
    expect(findInputMatching(rows, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);
    const finalNode = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
    expect(finalNode?.retryCount ?? 0).toBe(retryCountAfterEnded);
    expect(['RUNNING', 'REWORK']).toContain(finalNode?.status);
    expect(await listWorkflowInterventionTodos(ctx.user.token)).toHaveLength(0);
  }, 60_000);

  it('API-CPR11 慢 resume 唤醒窗口（connecting 持续 >5s）：兜底延后不误清理/不提前下发；ack 后裸 idling 重置短兜底并正常下发', async () => {
    const ctx = await createReviewCase('cpr11', COMPACT_REWORK_OPTIONS, { autoResume: false });
    const reason = '慢唤醒原因';
    const compactCommand = await getExpectedCompactCommand();
    const baselineInputs = inputMessages(await readAcpMessages(ctx.execSessionId)).length;
    const resumeBaseline = ctx.fake.resumes.length;

    await rejectNodeWithHeaders(ctx.user.token, ctx.wf.instanceId, ctx.reviewNodeId!, reason, ctx.headers);
    const resumeEvent = await waitFor(
      () =>
        (ctx.fake.resumes.slice(resumeBaseline).find((entry) => String(entry.sessionId) === ctx.execSessionId) as any) ??
        undefined,
      15_000,
      'acp:resume event',
    );
    await waitFor(
      async () => (await readSessionDoc(ctx.execSessionId))?.status === 'connecting' || undefined,
      10_000,
      'session connecting',
    );
    const compactRow = await waitForPromptInput(
      ctx.execSessionId,
      (text) => isCompactCommandText(text, compactCommand),
      10_000,
      'compact input in slow resume',
    );
    expect(compactRow).toBeTruthy();

    await sleep(6_000);
    const slowSession = await readSessionDoc(ctx.execSessionId);
    expect(slowSession?.status).toBe('connecting');
    const duringWait = await readAcpMessages(ctx.execSessionId);
    expect(inputMessages(duringWait).length).toBe(baselineInputs + 1);
    expect(findInputMatching(duringWait, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);
    const slowNode = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
    expect(slowNode?.status).toBe('REWORK');
    expect(slowNode?.retryCount ?? 0).toBe(0);
    expect(slowNode?.nextRetryAt ?? null).toBeNull();
    expect(String(slowNode?.sessionId)).toBe(ctx.execSessionId);
    expect(await listWorkflowInterventionTodos(ctx.user.token)).toHaveLength(0);

    ackAcpResume(ctx.fake, resumeEvent);
    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['idling'], 10_000, ctx.headers);
    const idledAt = Date.now();
    await sleep(1_000);
    const immediateMessages = await readAcpMessages(ctx.execSessionId);
    expect(findInputMatching(immediateMessages, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);

    const followUp = await waitForPromptInput(
      ctx.execSessionId,
      (text) => text.includes(reason) && text.includes('completeCurrentRework'),
      12_000,
      'follow-up after bare idling reset',
    );
    expect(Date.now() - idledAt).toBeGreaterThanOrEqual(3_500);
    expect(followUp.text).toContain('completeCurrentRework');
    await sleep(2_000);
    const finalMessages = await readAcpMessages(ctx.execSessionId);
    expect(findInputMatching(finalMessages, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(1);
    expect(findInputMatching(finalMessages, (t) => isCompactCommandText(t, compactCommand))).toHaveLength(1);
    const finalNode = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
    expect(finalNode?.status).toBe('REWORK');
    expect(finalNode?.retryCount ?? 0).toBe(0);
  }, 60_000);

  it('API-CPR12 压缩等待期间实例删除/节点终态清理：不补发提示词、不触发活性重试', async () => {
    // 子场景 1：实例删除
    const ctx = await createReviewCase('cpr12', COMPACT_REWORK_OPTIONS);
    const reason = '实例删除原因';
    await triggerReworkCompact(ctx, reason);
    const deleted = await deleteWorkflowInstanceWithHeaders(ctx.user.token, ctx.wf.instanceId, ctx.headers);
    expect(deleted).toBe(true);
    await waitFor(
      async () => {
        const doc = await readWorkflowDoc(ctx.wf.instanceId);
        return doc?.deletedAt ? doc : undefined;
      },
      10_000,
      'instance soft-deleted',
    );
    await sleep(6_000);
    const rowsAfterDelete = await readAcpMessages(ctx.execSessionId);
    expect(findInputMatching(rowsAfterDelete, (t) => t.includes(reason) && t.includes('completeCurrentRework'))).toHaveLength(0);
    const deletedNode = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
    expect(deletedNode?.retryCount ?? 0).toBe(0);
    expect(await listWorkflowInterventionTodos(ctx.user.token)).toHaveLength(0);

    // 子场景 2：节点进入终态 FAILED
    const wf2 = await setupWorkflowWithBehavior(ctx.user.token, ctx.fake.controllerId, ctx.workspaceId, {
      behavior: COMPACT_REWORK_OPTIONS,
      headers: ctx.headers,
    });
    cleanupStates[cleanupStates.length - 1].instanceIds?.push(wf2.instanceId);
    const activated2 = await startWorkflowToReview(ctx.user.token, ctx.fake, wf2);
    const reason2 = '节点终态原因';
    const compact2 = await getExpectedCompactCommand();
    await rejectNodeWithHeaders(ctx.user.token, wf2.instanceId, activated2.reviewNodeId, reason2, ctx.headers);
    await waitForPromptInput(
      activated2.execSessionId,
      (text) => isCompactCommandText(text, compact2),
      15_000,
      'compact input for terminal scenario',
    );
    const failed = await failNodeWithHeaders(ctx.user.token, wf2.instanceId, wf2.execNodeId, '人工终止', ctx.headers);
    expect(failed.status).toBe('FAILED');
    await sleep(6_000);
    const rows2 = await readAcpMessages(activated2.execSessionId);
    expect(findInputMatching(rows2, (t) => t.includes(reason2) && t.includes('completeCurrentRework'))).toHaveLength(0);
    const terminalNode = await waitNodeWithHeaders(
      ctx.user.token,
      wf2.instanceId,
      wf2.execNodeId,
      (node) => node.status === 'FAILED',
      10_000,
      'node remains FAILED',
      ctx.headers,
    );
    expect(terminalNode.status).toBe('FAILED');
    const terminalDb = await readWorkflowNodeDb(wf2.instanceId, wf2.execNodeId);
    expect(terminalDb?.retryCount ?? 0).toBe(0);
  }, 90_000);

  it.skipIf(!HAS_REDIS)('API-CPR13 未开启自动压缩/新会话路径零回归；GraphQL/WS 无结构变更（需 REDIS_URL）', async () => {
    // ① 原会话无压缩
    const ctxA = await createReviewCase('cpr13a', {
      reworkSessionBehavior: 'ORIGINAL_SESSION',
      reworkCompactOriginalContext: false,
    });
    const reasonA = '无压缩返工原因';
    const compactCommand = await getExpectedCompactCommand();
    const startsBefore = ctxA.fake.starts.length;
    let statusWatcher: RedisWatcher | undefined;
    try {
      statusWatcher = await watchRedis('session:status');
      await rejectNodeWithHeaders(ctxA.user.token, ctxA.wf.instanceId, ctxA.reviewNodeId!, reasonA, ctxA.headers);
      const promptA = await waitForPromptInput(
        ctxA.execSessionId,
        (text) => text.includes(reasonA) && text.includes('completeCurrentRework'),
        12_000,
        'non-compact rework prompt',
      );
      expect(promptA.text).toContain('completeCurrentRework');
      expect(findInputMatching(await readAcpMessages(ctxA.execSessionId), (t) => isCompactCommandText(t, compactCommand))).toHaveLength(0);
      await sleep(6_000);
      const messagesA = await readAcpMessages(ctxA.execSessionId);
      expect(findInputMatching(messagesA, (t) => t.includes(reasonA) && t.includes('completeCurrentRework'))).toHaveLength(1);
      const nodeA = await readWorkflowNodeDb(ctxA.wf.instanceId, ctxA.wf.execNodeId);
      expect(nodeA?.retryCount ?? 0).toBe(0);
      expect(ctxA.fake.starts.length).toBe(startsBefore);

      // ② 新会话路径
      const ctxB = await createReviewCase('cpr13b', {
        reworkSessionBehavior: 'NEW_SESSION',
        reworkCompactOriginalContext: false,
      });
      const reasonB = '新会话返工原因';
      const newStartBaseline = ctxB.fake.starts.length;
      await rejectNodeWithHeaders(ctxB.user.token, ctxB.wf.instanceId, ctxB.reviewNodeId!, reasonB, ctxB.headers);
      const newStart = await waitFor(
        () =>
          (ctxB.fake.starts.slice(newStartBaseline).find((entry) => entry.sessionId && String(entry.sessionId) !== ctxB.execSessionId) as any) ??
          undefined,
        20_000,
        'new session acp:start',
      );
      ackAcpStart(ctxB.fake, newStart);
      await waitFor(
        () => (ctxB.fake.stops.some((s) => String(s.sessionId) === ctxB.execSessionId) ? true : undefined),
        10_000,
        'old session stopped for new session rework',
      );
      const newMessages = await waitForInputCount(
        String(newStart.sessionId),
        (rows) => findInputMatching(rows, (t) => t.includes('## 返工说明') && t.includes(reasonB)).length === 1,
        15_000,
        'new session rework prompt',
      );
      const reworkPrompt = findInputMatching(newMessages, (t) => t.includes('## 返工说明') && t.includes(reasonB))[0];
      expect(reworkPrompt.text).toContain('## 返工说明');
      expect(reworkPrompt.text).toContain('completeCurrentRework');
      expect(findInputMatching(newMessages, (t) => isCompactCommandText(t, compactCommand))).toHaveLength(0);
      await sleep(2_000);
      expect(findInputMatching(await readAcpMessages(String(newStart.sessionId)), reasonB)).toHaveLength(1);

      // WS 信封结构断言：订阅期间所有 session:status 信封键/状态值均落在既有基线内，无 compact* 新键/新事件名
      expect(statusWatcher.events.length).toBeGreaterThan(0);
      for (const envelope of statusWatcher.events) {
        assertSessionStatusEnvelope(envelope, `session:status(${String(envelope?.sessionId)})`);
      }
      expect(statusWatcher.events.some((event) => event?.sessionId === ctxA.execSessionId)).toBe(true);
      expect(statusWatcher.events.some((event) => String(event?.sessionId) === String(newStart.sessionId))).toBe(true);
    } finally {
      await statusWatcher?.close();
    }

    // ③ 响应/契约结构零新增（assertNoNewSchemaFields：节点/实例/消息响应与内省字段集合）
    const nodeView = await queryWorkflowNode(ctxA.user.token, ctxA.wf.instanceId, ctxA.wf.execNodeId);
    assertNoNewSchemaFields(nodeView, BASELINE_WORKFLOW_NODE_FIELDS, 'workflowNode response');
    const instanceResult = await queryWorkflowInstanceRequest(ctxA.user.token, ctxA.wf.instanceId, ctxA.headers);
    expect(instanceResult.errors).toEqual([]);
    assertNoNewSchemaFields(instanceResult.instance, BASELINE_WORKFLOW_INSTANCE_FIELDS, 'workflowInstance response');
    for (const node of instanceResult.instance?.nodes ?? []) {
      assertNoNewSchemaFields(node, BASELINE_WORKFLOW_NODE_FIELDS, 'workflowInstance.nodes[] response');
    }
    const sessionMessages = await gql<{ sessionMessages: any[] }>(
      `query SessionMessagesShape($sessionId: ID!) {
        sessionMessages(sessionId: $sessionId, limit: 10) {
          id sessionId direction type content metadata messageId subagentId subagentPath checkpointId reverted createdAt
        }
      }`,
      { sessionId: ctxA.execSessionId },
      ctxA.user.token,
    );
    expect(sessionMessages.sessionMessages.length).toBeGreaterThan(0);
    for (const msg of sessionMessages.sessionMessages) {
      assertNoNewSchemaFields(msg, BASELINE_ACP_MESSAGE_FIELDS, 'sessionMessages[] response');
    }
    const schema = await gql<{
      nodeType: { fields: Array<{ name: string }> } | null;
      instanceType: { fields: Array<{ name: string }> } | null;
      acpMessageType: { fields: Array<{ name: string }> } | null;
    }>(
      `query SchemaShape {
        nodeType: __type(name: "WorkflowNode") { fields { name } }
        instanceType: __type(name: "WorkflowInstance") { fields { name } }
        acpMessageType: __type(name: "AcpMessage") { fields { name } }
      }`,
      undefined,
      ctxA.user.token,
    );
    assertAllowedFieldList((schema.nodeType?.fields ?? []).map((f) => f.name), BASELINE_WORKFLOW_NODE_FIELDS, 'WorkflowNode');
    assertAllowedFieldList((schema.instanceType?.fields ?? []).map((f) => f.name), BASELINE_WORKFLOW_INSTANCE_FIELDS, 'WorkflowInstance');
    assertAllowedFieldList((schema.acpMessageType?.fields ?? []).map((f) => f.name), BASELINE_ACP_MESSAGE_FIELDS, 'AcpMessage');

    // ④ 普通非工作流会话消息收发正常
    const normal = await createGraphqlSession(ctxA.user.token, {
      controllerId: ctxA.fake.controllerId,
      acpServerType: 'opencode',
      workspaceId: ctxA.workspaceId,
    });
    const normalStartBaseline = ctxA.fake.starts.length;
    const normalStart = await waitFor(
      () =>
        (ctxA.fake.starts.slice(normalStartBaseline).find((entry) => String(entry.sessionId) === String(normal.id)) as any) ??
        undefined,
      15_000,
      'normal session acp:start',
    );
    ackAcpStart(ctxA.fake, normalStart);
    await waitSessionStatusWithHeaders(ctxA.user.token, String(normal.id), ['idling'], 15_000);
    await gql(
      `mutation SendNormal($sessionId: ID!, $content: String!) {
        sendSessionMessage(sessionId: $sessionId, content: $content, type: text) { id direction type }
      }`,
      { sessionId: String(normal.id), content: '普通会话消息' },
      ctxA.user.token,
    );
    await waitForPromptInput(String(normal.id), '普通会话消息', 10_000, 'normal input stored');
    emitAssistantOutput(ctxA.fake, String(normal.id), { kind: 'text', text: '普通会话回复' });
    await waitFor(
      async () => {
        const rows = await readAcpMessages(String(normal.id));
        return rows.find((row) => row.direction === 'output' && row.text.includes('普通会话回复'));
      },
      10_000,
      'normal assistant output stored',
    );
    expect(findInputMatching(await readAcpMessages(String(normal.id)), (t) => isCompactCommandText(t, compactCommand))).toHaveLength(0);
  }, 90_000);

  it('API-CPR14 顺序多次返工周期独立：每轮最新打回原因压缩后下发一次，不重复/不串入旧提示词', async () => {
    const ctx = await createReviewCase('cpr14', COMPACT_REWORK_OPTIONS);
    const compactCommand = await getExpectedCompactCommand();
    const reasonA = '第一轮原因A';
    const reasonB = '第二轮原因B';
    const startsBefore = ctx.fake.starts.length;

    const first = await triggerReworkCompact(ctx, reasonA);
    const followA = await finishCompactionAndWaitFollowUp(ctx, reasonA);
    expect(followA.text).toContain(reasonA);
    expect(followA.text).not.toContain(reasonB);
    expect(first.compactRow.text).toBe(compactCommand);

    const finishFirst = await callWorkflowTool(
      ctx.fake,
      latestSessionToken(ctx.fake, ctx.execSessionId),
      ctx.execSessionId,
      'completeCurrentRework',
      { artifacts: [{ title: '执行结果', value: '第一轮修订' }] },
    );
    expect(finishFirst.isError, finishFirst.text).toBe(false);
    await waitNodeWithHeaders(
      ctx.user.token,
      ctx.wf.instanceId,
      ctx.wf.execNodeId,
      (node) => node.status === 'DONE',
      15_000,
      'exec DONE after completeCurrentRework',
      ctx.headers,
    );
    await waitNodeWithHeaders(
      ctx.user.token,
      ctx.wf.instanceId,
      ctx.reviewNodeId!,
      (node) => node.status === 'RUNNING',
      15_000,
      'review RUNNING after completeCurrentRework',
      ctx.headers,
    );

    const inputsBeforeSecond = inputMessages(await readAcpMessages(ctx.execSessionId)).length;
    await rejectNodeWithHeaders(ctx.user.token, ctx.wf.instanceId, ctx.reviewNodeId!, reasonB, ctx.headers);
    await waitForInputCount(
      ctx.execSessionId,
      (rows) => inputMessages(rows).filter((m) => isCompactCommandText(m.text, compactCommand)).length === 2,
      15_000,
      'second compact command input',
    );
    const beforeSecondIdle = await readAcpMessages(ctx.execSessionId);
    expect(findInputMatching(beforeSecondIdle, reasonB)).toHaveLength(0);
    expect(inputMessages(beforeSecondIdle).length).toBeGreaterThan(inputsBeforeSecond);

    await waitSessionStatusWithHeaders(ctx.user.token, ctx.execSessionId, ['idling'], 15_000, ctx.headers);
    emitPromptStart(ctx.fake, ctx.execSessionId);
    emitPromptComplete(ctx.fake, ctx.execSessionId);
    const followB = await waitForPromptInput(
      ctx.execSessionId,
      (text) => text.includes(reasonB) && text.includes('completeCurrentRework'),
      15_000,
      'second rework prompt',
    );
    expect(followB.text).toContain(reasonB);
    expect(followB.text).not.toContain(reasonA);

    const allInputs = inputMessages(await readAcpMessages(ctx.execSessionId));
    const compactInputs = allInputs.filter((m) => isCompactCommandText(m.text, compactCommand));
    const followAInputs = allInputs.filter((m) => m.text.includes(reasonA) && m.text.includes('completeCurrentRework'));
    const followBInputs = allInputs.filter((m) => m.text.includes(reasonB) && m.text.includes('completeCurrentRework'));
    expect(compactInputs).toHaveLength(2);
    expect(followAInputs).toHaveLength(1);
    expect(followBInputs).toHaveLength(1);
    const ordered = allInputs
      .filter((m) => compactInputs.includes(m) || m === followAInputs[0] || m === followBInputs[0])
      .map((m) => (compactInputs.includes(m) ? 'compact' : m.text.includes(reasonA) ? 'followA' : 'followB'));
    expect(ordered).toEqual(['compact', 'followA', 'compact', 'followB']);

    const nodeDb = await readWorkflowNodeDb(ctx.wf.instanceId, ctx.wf.execNodeId);
    expect(nodeDb?.retryCount ?? 0).toBe(0);
    expect(nodeDb?.reworkCount).toBe(2);
    expect(ctx.fake.starts.length).toBe(startsBefore);
  }, 90_000);

  it('API-CPR15 团队租户工作区系统上下文还原与跨租户隔离（tenantId != userId）', async () => {
    const userA = await createUser();
    const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
    const headers = { 'x-workspace-id': team.workspaceId };
    const fake = await registerCompactFakeController(userA.token, 'cpr15', {
      workspaceIdHeader: team.workspaceId,
    });
    const workspaceId = await createWorkspace(userA.token, fake.controllerId, {
      workspaceIdHeader: team.workspaceId,
    });
    await refreshAcpCapabilities(userA.token, fake.controllerId, headers);
    const wf: CompactWorkflow = await setupWorkflowWithBehavior(userA.token, fake.controllerId, workspaceId, {
      behavior: COMPACT_REWORK_OPTIONS,
      headers,
    });
    const cleanup: CompactCase['cleanup'] = {
      fakes: [fake],
      instanceIds: [wf.instanceId],
      controllerIds: [fake.controllerId],
      workspaceIds: [workspaceId],
      tenantIds: [team.tenantId],
    };
    cleanupStates.push(cleanup);
    const ctx: CompactCase = {
      user: userA,
      fake,
      workspaceId,
      wf,
      cleanup,
      headers,
    };
    const activated = await startWorkflowToReview(userA.token, fake, wf);
    const reason = '团队租户压缩原因';
    const compactCommand = await getExpectedCompactCommand();
    const baselineInputs = inputMessages(await readAcpMessages(activated.execSessionId)).length;
    await rejectNodeWithHeaders(userA.token, wf.instanceId, activated.reviewNodeId, reason, headers);
    await waitForPromptInput(
      activated.execSessionId,
      (text) => isCompactCommandText(text, compactCommand),
      15_000,
      'team compact command input',
    );
    const followUp = await finishCompactionAndWaitFollowUp(
      { ...ctx, ...activated, reviewNodeId: activated.reviewNodeId },
      reason,
    );
    expect(followUp.text).toContain(reason);
    expect(followUp.text).toContain('completeCurrentRework');

    const workflowDoc = await readWorkflowDoc(wf.instanceId);
    expect(String(workflowDoc?.tenantId)).toBe(team.tenantId);
    expect(String(workflowDoc?.userId)).toBe(userA.userId);
    expect(String(workflowDoc?.resourceWorkspaceId ?? '')).toBe(team.workspaceId);
    const sessionDoc = await readSessionDoc(activated.execSessionId);
    expect(String(sessionDoc?.tenantId)).toBe(team.tenantId);
    expect(String(sessionDoc?.workflowInstanceId)).toBe(wf.instanceId);
    const rows = await readAcpMessages(activated.execSessionId);
    expect(inputMessages(rows).length).toBeGreaterThanOrEqual(baselineInputs + 2);
    expect(rows.every((row) => String(row.sessionId) === activated.execSessionId)).toBe(true);
    const nodeDb = await readWorkflowNodeDb(wf.instanceId, wf.execNodeId);
    expect(nodeDb?.status).toBe('REWORK');
    expect(nodeDb?.retryCount ?? 0).toBe(0);

    // 另一独立租户用户 B 不可见、不泄露提示词
    const userB = await createUser();
    const instanceProbe = await gqlRaw<{ workflowInstance: any | null }>(
      `query ProbeInstance($id: ID!) { workflowInstance(id: $id) { id name nodes { id status sessionId } } }`,
      { id: wf.instanceId },
      userB.token,
    );
    expect(JSON.stringify(instanceProbe)).not.toContain(reason);
    expect(JSON.stringify(instanceProbe)).not.toContain('completeCurrentRework');
    expect(instanceProbe.data?.workflowInstance ?? null).toBeNull();
    const sessionProbe = await gqlRaw<{ session: any | null }>(
      `query ProbeSession($id: ID!) { session(id: $id) { id status title } }`,
      { id: activated.execSessionId },
      userB.token,
    );
    expect(JSON.stringify(sessionProbe)).not.toContain(reason);
    expect(sessionProbe.data?.session ?? null).toBeNull();
    const messagesProbe = await gqlRaw<{ sessionMessages: any[] }>(
      `query ProbeMessages($sessionId: ID!) { sessionMessages(sessionId: $sessionId, limit: 10) { id content } }`,
      { sessionId: activated.execSessionId },
      userB.token,
    );
    expect(JSON.stringify(messagesProbe)).not.toContain(reason);
    expect(messagesProbe.data?.sessionMessages ?? []).toEqual([]);
    expect(JSON.stringify(instanceProbe)).not.toContain('Cannot return null');
  }, 90_000);
});
