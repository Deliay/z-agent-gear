import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';

const wdCompat = vi.hoisted(() => ({ legacyFindWorkingDirectories: vi.fn() }));
vi.mock('./working-directory-compat.js', () => wdCompat);

vi.mock('../models/session.js', () => ({
  Session: { findOne: vi.fn(), findById: vi.fn(), deleteOne: vi.fn() },
  normalizeSessionRuntimeKind: (runtimeKind?: string | null) =>
    runtimeKind === 'HOSTED_TOOL_LOOP' ? 'HOSTED_TOOL_LOOP' : 'ACP_CONTROLLER',
}));
vi.mock('../models/session-plan.js', () => ({
  SessionPlan: { find: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock('../models/acp-message.js', () => ({
  AcpMessage: { find: vi.fn(), findOne: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock('../models/session-queued-prompt.js', () => ({
  SessionQueuedPrompt: { deleteMany: vi.fn() },
}));
vi.mock('../models/controller.js', () => ({
  Controller: { findOne: vi.fn() },
}));
vi.mock('../models/cloud-host.js', () => ({
  CloudHost: { findOne: vi.fn() },
}));
vi.mock('../models/cloud-container.js', () => ({
  CloudContainer: { findOne: vi.fn() },
}));
vi.mock('../models/working-directory.js', () => ({
  WorkingDirectory: { find: vi.fn() },
}));
vi.mock('../models/mcp-session-endpoint.js', () => ({
  McpSessionEndpoint: { findOne: vi.fn() },
}));
vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));
vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn().mockResolvedValue(1),
}));
vi.mock('./session.js', () => ({
  sessionService: {
    delete: vi.fn().mockResolvedValue(true),
    resolveSessionReadOnlyReason: vi.fn().mockResolvedValue(null),
    getAcpCapabilities: vi.fn().mockResolvedValue([{ type: 'claude_code', available: true }]),
    createHandoff: vi.fn(),
    appendHandoffContextMessage: vi.fn(),
    appendHandoffNotice: vi.fn(),
    mapSession: vi.fn((session: Record<string, unknown>) => session),
  },
}));
vi.mock('./git-changes-service.js', () => ({
  gitChangesService: { status: vi.fn() },
}));
vi.mock('./session-queue.js', () => ({
  sessionQueueService: { enqueue: vi.fn() },
}));
vi.mock('./model-summary-client.js', () => ({
  modelSummaryClient: { generateText: vi.fn() },
}));
vi.mock('./mcp-endpoint.js', () => ({
  mcpEndpointService: { revokeEndpoint: vi.fn() },
}));
vi.mock('../config/index.js', () => ({
  config: { handoffSummaryModel: '', cloudHostModelBaseUrl: '' },
}));

import { Session } from '../models/session.js';
import { SessionPlan } from '../models/session-plan.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionQueuedPrompt } from '../models/session-queued-prompt.js';
import { Controller } from '../models/controller.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { McpSessionEndpoint } from '../models/mcp-session-endpoint.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { sessionService } from './session.js';
import { gitChangesService } from './git-changes-service.js';
import { sessionQueueService } from './session-queue.js';
import { modelSummaryClient } from './model-summary-client.js';
import { mcpEndpointService } from './mcp-endpoint.js';
import { sessionHandoffService } from './session-handoff.js';
import { runWithWorkspace } from './workspace-context.js';

const redisStore = new Map<string, string>();
const mockRedis = {
  get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
  set: vi.fn(async (key: string, value: string) => {
    redisStore.set(key, value);
    return 'OK';
  }),
  del: vi.fn(async (key: string) => {
    redisStore.delete(key);
    return 1;
  }),
};

function chain(value: unknown) {
  return {
    sort: () => ({ limit: () => ({ lean: async () => value }), lean: async () => value }),
    limit: () => ({ lean: async () => value }),
    select: () => ({ lean: async () => value }),
    lean: async () => value,
  };
}

function sourceDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    controllerId: new mongoose.Types.ObjectId(),
    controllerWorkspaceId: new mongoose.Types.ObjectId(),
    tenantId: new mongoose.Types.ObjectId(),
    acpServerType: 'opencode',
    status: 'idling',
    title: '重构调度器',
    cwd: '/repo/worktrees/a',
    worktreePath: '/repo/worktrees/a',
    currentModeId: 'mode-a',
    currentModelId: 'model-a',
    availableModels: [{ id: 'model-a' }],
    ...overrides,
  };
}

function baseInput(source: ReturnType<typeof sourceDoc>) {
  return {
    sourceSessionId: String(source._id),
    targetAcpServerType: 'claude_code',
  };
}

function setupHappyBase(source: ReturnType<typeof sourceDoc>) {
  vi.mocked(Session.findOne).mockReturnValue(chain(source) as never);
  vi.mocked(Controller.findOne).mockReturnValue({ lean: async () => ({ type: 'local' }) } as never);
  vi.mocked(WorkingDirectory.find).mockReturnValue(chain([]) as never);
  wdCompat.legacyFindWorkingDirectories.mockResolvedValue([]);
  vi.mocked(SessionPlan.find).mockReturnValue(chain([]) as never);
  vi.mocked(AcpMessage.find).mockReturnValue(chain([]) as never);
  vi.mocked(AcpMessage.findOne).mockReturnValue(chain(null) as never);
  vi.mocked(McpSessionEndpoint.findOne).mockReturnValue(chain(null) as never);
  vi.mocked(gitChangesService.status).mockResolvedValue({
    isGitRepo: false,
    currentBranch: null,
    baseBranch: null,
    ahead: 0,
    behind: 0,
    staged: [],
    unstaged: [],
    untracked: [],
    totalCount: 0,
  });
  vi.mocked(sessionService.createHandoff).mockResolvedValue({
    session: { id: 'sess-new', handedOffFromSessionId: String(source._id) },
    requestId: 'hof-1',
  });
  vi.mocked(sessionService.appendHandoffNotice).mockResolvedValue(undefined);
  vi.mocked(sessionService.appendHandoffContextMessage).mockResolvedValue(undefined);
  vi.mocked(sessionQueueService.enqueue).mockResolvedValue({});
  vi.mocked(mcpEndpointService.revokeEndpoint).mockResolvedValue(undefined);
  vi.mocked(Session.findById).mockReturnValue(chain({ id: 'sess-new' }) as never);
}

function storeResult(success: boolean, contextDelivery: string | null | undefined) {
  const call = vi.mocked(sessionService.createHandoff).mock.calls[0];
  const requestId = call?.[1]?.acpStartRequestId as string;
  redisStore.set(
    `acp:start:${requestId}`,
    JSON.stringify({ requestId, sessionId: 'sess-new', success, contextDelivery }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  redisStore.clear();
  vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  vi.mocked(sessionService.resolveSessionReadOnlyReason).mockResolvedValue(null);
  vi.mocked(sessionService.getAcpCapabilities).mockResolvedValue([
    { type: 'claude_code', available: true },
  ]);
  vi.mocked(publish).mockResolvedValue(1);
});

describe('session-handoff 守卫矩阵（T-HOFS1）', () => {
  it('归属不存在 → Session not found', async () => {
    vi.mocked(Session.findOne).mockReturnValue(chain(null) as never);
    await expect(
      sessionHandoffService.handoffSession({ sourceSessionId: 'x', targetAcpServerType: 'claude_code' }, 'user-1'),
    ).rejects.toThrow('Session not found');
  });

  it('Bot 会话非本人（同工作区 actorFilter 为空）→ Session not found', async () => {
    const source = sourceDoc({ botId: new mongoose.Types.ObjectId(), userId: new mongoose.Types.ObjectId() });
    vi.mocked(Session.findOne).mockReturnValue(chain(source) as never);
    await expect(sessionHandoffService.handoffSession(baseInput(source), 'user-1')).rejects.toThrow(
      'Session not found',
    );
  });

  it('HOSTED_TOOL_LOOP 源会话 → HANDOFF_SOURCE_UNSUPPORTED', async () => {
    const source = sourceDoc({ runtimeKind: 'HOSTED_TOOL_LOOP' });
    vi.mocked(Session.findOne).mockReturnValue(chain(source) as never);
    await expect(sessionHandoffService.handoffSession(baseInput(source), 'user-1')).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_SOURCE_UNSUPPORTED' },
    });
  });

  it('目标 key 格式非法 → INVALID_HARNESS_KEY 且逐字文案', async () => {
    const source = sourceDoc();
    vi.mocked(Session.findOne).mockReturnValue(chain(source) as never);
    await expect(
      sessionHandoffService.handoffSession(
        { ...baseInput(source), targetAcpServerType: 'Bad_Key' },
        'user-1',
      ),
    ).rejects.toMatchObject({
      message: 'invalid harness key: Bad_Key',
      extensions: { code: 'INVALID_HARNESS_KEY' },
    });
  });

  it('只读六场景 → session is ended（WORKGROUP_MEMBER_FAILED 不放行）', async () => {
    const source = sourceDoc();
    vi.mocked(Session.findOne).mockReturnValue(chain(source) as never);
    vi.mocked(sessionService.resolveSessionReadOnlyReason).mockResolvedValue('WORKGROUP_MEMBER_FAILED');
    await expect(sessionHandoffService.handoffSession(baseInput(source), 'user-1')).rejects.toThrow(
      'session is ended',
    );
  });

  it('源 creating/connecting 或无工作目录 → HANDOFF_SOURCE_UNAVAILABLE', async () => {
    const creating = sourceDoc({ status: 'creating' });
    vi.mocked(Session.findOne).mockReturnValue(chain(creating) as never);
    await expect(sessionHandoffService.handoffSession(baseInput(creating), 'user-1')).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_SOURCE_UNAVAILABLE' },
    });

    const noDir = sourceDoc({ worktreePath: null, cwd: null });
    vi.mocked(Session.findOne).mockReturnValue(chain(noDir) as never);
    await expect(sessionHandoffService.handoffSession(baseInput(noDir), 'user-1')).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_SOURCE_UNAVAILABLE' },
    });
  });

  it('工作流节点 / 工作组会话 → HANDOFF_SOURCE_UNSUPPORTED', async () => {
    const workflow = sourceDoc({ workflowInstanceId: new mongoose.Types.ObjectId() });
    vi.mocked(Session.findOne).mockReturnValue(chain(workflow) as never);
    await expect(sessionHandoffService.handoffSession(baseInput(workflow), 'user-1')).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_SOURCE_UNSUPPORTED' },
    });
  });

  it('目标 Harness 不可用 → HANDOFF_TARGET_UNAVAILABLE', async () => {
    const source = sourceDoc();
    vi.mocked(Session.findOne).mockReturnValue(chain(source) as never);
    vi.mocked(Controller.findOne).mockReturnValue({ lean: async () => ({ type: 'local' }) } as never);
    vi.mocked(sessionService.getAcpCapabilities).mockResolvedValue([{ type: 'claude_code', available: false }]);
    await expect(sessionHandoffService.handoffSession(baseInput(source), 'user-1')).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });
  });

  it('入参边界 recentTurnsCount 越界 / customNote 超长 → BAD_USER_INPUT', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    await expect(
      sessionHandoffService.handoffSession({ ...baseInput(source), recentTurnsCount: 0 }, 'user-1'),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    await expect(
      sessionHandoffService.handoffSession({ ...baseInput(source), recentTurnsCount: 21 }, 'user-1'),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
    await expect(
      sessionHandoffService.handoffSession({ ...baseInput(source), customNote: 'N'.repeat(2_001) }, 'user-1'),
    ).rejects.toMatchObject({ extensions: { code: 'BAD_USER_INPUT' } });
  });
});

describe('session-handoff 拉起与送达闭环（T-HOFS2/T-HOFS3）', () => {
  it('跨 Harness 缺省不继承 Mode/Model；Worktree 源传 existingWorktreePath', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'system_prompt');
    await promise;

    const input = vi.mocked(sessionService.createHandoff).mock.calls[0][1];
    expect(input.existingWorktreePath).toBe('/repo/worktrees/a');
    expect(input).not.toHaveProperty('modeId');
    expect(input).not.toHaveProperty('modelId');
    expect(input.title).toBe('接力自 重构调度器');
    expect(input.handedOffFromSessionId).toBe(String(source._id));
  });

  it('同 Harness 缺省继承 currentModeId/currentModelId', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    vi.mocked(sessionService.getAcpCapabilities).mockResolvedValue([
      { type: 'claude_code', available: true },
      { type: 'opencode', available: true },
    ]);
    const promise = sessionHandoffService.handoffSession(
      { ...baseInput(source), targetAcpServerType: 'opencode' },
      'user-1',
    );
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'system_prompt');
    await promise;
    const input = vi.mocked(sessionService.createHandoff).mock.calls[0][1];
    expect(input.modeId).toBe('mode-a');
    expect(input.modelId).toBe('model-a');
  });

  it('system_prompt → 不落首条消息，notice 含 system_prompt', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'system_prompt');
    await promise;

    expect(sessionService.appendHandoffContextMessage).not.toHaveBeenCalled();
    expect(sessionQueueService.enqueue).not.toHaveBeenCalled();
    expect(sessionService.appendHandoffNotice).toHaveBeenCalledWith(
      'sess-new',
      '接力自 重构调度器',
      expect.stringContaining('system_prompt'),
    );
  });

  it('first_message → 预生成 ObjectId 落库且不 publish（避免二次转发），notice 含 first_message', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'first_message');
    await promise;

    expect(sessionService.appendHandoffContextMessage).toHaveBeenCalledTimes(1);
    const [sessionId, pack, messageId] = vi.mocked(sessionService.appendHandoffContextMessage).mock.calls[0];
    expect(sessionId).toBe('sess-new');
    expect(pack).toContain('## 1. 交接说明与任务目标');
    expect(messageId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(sessionService.appendHandoffNotice).toHaveBeenCalledWith(
      'sess-new',
      '接力自 重构调度器',
      expect.stringContaining('first_message'),
    );
  });

  it.each([
    ['failed', 'failed'],
    [null, 'failed'],
    [undefined, 'failed'],
  ])('success:true 且 contextDelivery=%s → 待发队列兜底，不清理', async (delivery: string | null | undefined, _expected: string) => {
    const source = sourceDoc();
    setupHappyBase(source);
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, delivery);
    await promise;

    expect(sessionQueueService.enqueue).toHaveBeenCalledWith(
      'sess-new',
      'user-1',
      expect.objectContaining({ content: expect.stringContaining('## 1. 交接说明与任务目标') }),
    );
    expect(Session.deleteOne).not.toHaveBeenCalled();
    expect(sessionService.appendHandoffNotice).toHaveBeenCalledWith(
      'sess-new',
      '接力自 重构调度器',
      expect.stringContaining('failed'),
    );
  });

  it('success:false → HANDOFF_TARGET_UNAVAILABLE + 原子清理（不走队列）', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(false, null);
    await expect(promise).rejects.toMatchObject({ extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' } });
    expect(sessionQueueService.enqueue).not.toHaveBeenCalled();
    expect(Session.deleteOne).toHaveBeenCalled();
    expect(AcpMessage.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-new' });
    expect(SessionPlan.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-new' });
    expect(SessionQueuedPrompt.deleteMany).toHaveBeenCalledWith({ sessionId: 'sess-new' });
    expect(mcpEndpointService.revokeEndpoint).toHaveBeenCalledWith('sess-new');
    expect(sessionService.delete).toHaveBeenCalledWith('sess-new', 'user-1', { skipAckWait: true });
    expect(publish).toHaveBeenCalledWith('session:status', { sessionId: 'sess-new', status: 'removed' });
  });

  it('队列入队失败 → HANDOFF_CONTEXT_DELIVERY_FAILED + 清理', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    vi.mocked(sessionQueueService.enqueue).mockRejectedValue(new Error('queue is full'));
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'failed');
    await expect(promise).rejects.toMatchObject({ extensions: { code: 'HANDOFF_CONTEXT_DELIVERY_FAILED' } });
    expect(Session.deleteOne).toHaveBeenCalled();
  });
});

describe('session-handoff 结果键缺失（T-HOFS3 35×1s 超时）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('结果键始终缺失 → HANDOFF_TARGET_UNAVAILABLE + 清理（不得走队列）', async () => {
    vi.useFakeTimers();
    const source = sourceDoc();
    setupHappyBase(source);
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    const assertion = expect(promise).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });
    await vi.advanceTimersByTimeAsync(35_000);
    await assertion;
    expect(sessionQueueService.enqueue).not.toHaveBeenCalled();
    expect(Session.deleteOne).toHaveBeenCalled();
  });
});

describe('session-handoff 摘要编排（T-HOFX3 / 回退链与降级）', () => {
  function richSource() {
    return sourceDoc({ currentModelId: 'model-a', availableModels: [{ id: 'model-b' }] });
  }

  function seedSummaryMessages(sessionId: string) {
    const compactionAt = new Date('2026-01-01T00:00:00Z');
    vi.mocked(AcpMessage.findOne).mockReturnValue(
      chain({
        _id: new mongoose.Types.ObjectId(),
        type: 'compaction',
        content: { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'completed', summary: '压缩摘要原文' },
        createdAt: compactionAt,
      }) as never,
    );
    vi.mocked(AcpMessage.find).mockReturnValue(
      chain([
        {
          id: 'm1',
          direction: 'input',
          type: 'text',
          content: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '继续补测试' } },
          createdAt: new Date('2026-01-02T00:00:00Z'),
        },
        {
          id: 'm2',
          direction: 'output',
          type: 'text',
          content: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '测试已补齐' } },
          createdAt: new Date('2026-01-02T00:00:01Z'),
        },
      ]) as never,
    );
    return compactionAt;
  }

  it('回退链顺序：HANDOFF_SUMMARY_MODEL → currentModelId → availableModels[0]，成功摘要入包', async () => {
    const source = richSource();
    setupHappyBase(source);
    seedSummaryMessages(String(source._id));
    const { config } = await import('../config/index.js');
    config.handoffSummaryModel = 'preferred-model';
    vi.mocked(modelSummaryClient.generateText).mockResolvedValue({
      content: '模型生成的增量摘要',
      model: 'preferred-model',
    });

    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'system_prompt');
    await promise;

    const call = vi.mocked(modelSummaryClient.generateText).mock.calls[0][0];
    expect(call.candidates).toEqual(['preferred-model', 'model-a', 'model-b']);
    expect(call.sessionId).toBe(String(source._id));
    expect(call.tenantId).toBe(String(source.tenantId));
    expect(call.timeoutMs).toBe(15_000);
    const input = vi.mocked(sessionService.createHandoff).mock.calls[0][1];
    expect(input.handoffPack).toContain('模型生成的增量摘要');
    expect(input.handoffPack).toContain('压缩摘要原文');
  });

  it('402/500/超时降级：不抛错、走确定性关键轮次摘要、交接成功', async () => {
    const source = richSource();
    setupHappyBase(source);
    seedSummaryMessages(String(source._id));
    vi.mocked(modelSummaryClient.generateText).mockRejectedValue(
      Object.assign(new Error('insufficient balance'), { code: 'INSUFFICIENT_BALANCE' }),
    );

    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'system_prompt');
    const created = await promise;

    expect(created.session).toBeTruthy();
    const input = vi.mocked(sessionService.createHandoff).mock.calls[0][1];
    expect(input.handoffPack).toContain('User: 继续补测试');
    expect(input.handoffPack).toContain('Assistant: 测试已补齐');
    expect(sessionService.delete).not.toHaveBeenCalled();
  });

  it('strategy=RECENT_TURNS 不调用模型', async () => {
    const source = richSource();
    setupHappyBase(source);
    seedSummaryMessages(String(source._id));

    const promise = sessionHandoffService.handoffSession(
      { ...baseInput(source), strategy: 'RECENT_TURNS' },
      'user-1',
    );
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'system_prompt');
    await promise;
    expect(modelSummaryClient.generateText).not.toHaveBeenCalled();
  });

  it('extractKeyTurns 保留用户意图与回复首段且过滤工具消息', async () => {
    const { extractKeyTurns } = await import('./session-handoff.js');
    const text = extractKeyTurns([
      { id: '1', direction: 'input', type: 'text', content: { content: { type: 'text', text: '实现 X' } } },
      { id: '2', direction: 'output', type: 'text', content: { content: { type: 'text', text: '第一段\n\n第二段' } } },
      { id: '3', direction: 'output', type: 'tool_result', content: { title: 'run' } },
    ]);
    expect(text).toContain('User: 实现 X');
    expect(text).toContain('Assistant: 第一段');
    expect(text).not.toContain('第二段');
  });
});

describe('session-handoff 原子性（Redis 异常 / 云目标可用性）', () => {
  it('结果键读取异常 → 先清理再抛（不留脏会话）', async () => {
    const source = sourceDoc();
    setupHappyBase(source);
    mockRedis.get.mockRejectedValueOnce(new Error('redis down'));

    await expect(sessionHandoffService.handoffSession(baseInput(source), 'user-1')).rejects.toThrow(
      'redis down',
    );
    expect(sessionService.delete).toHaveBeenCalledWith('sess-new', 'user-1', { skipAckWait: true });
    expect(Session.deleteOne).toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith('session:status', { sessionId: 'sess-new', status: 'removed' });
  });

  it('云会话：CloudHost 非 RUNNING 或目标不在 harnessTypes → HANDOFF_TARGET_UNAVAILABLE', async () => {
    const { CloudHost } = await import('../models/cloud-host.js');
    const source = sourceDoc();
    setupHappyBase(source);
    vi.mocked(Controller.findOne).mockReturnValue({ lean: async () => ({ type: 'cloud' }) } as never);

    vi.mocked(CloudHost.findOne).mockReturnValue({ lean: async () => null } as never);
    await expect(sessionHandoffService.handoffSession(baseInput(source), 'user-1')).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });

    vi.mocked(CloudHost.findOne).mockReturnValue({
      lean: async () => ({ _id: new mongoose.Types.ObjectId(), status: 'RUNNING', harnessTypes: ['OPENCODE'] }),
    } as never);
    const { CloudContainer } = await import('../models/cloud-container.js');
    vi.mocked(CloudContainer.findOne).mockReturnValue({
      sort: () => ({ select: () => ({ lean: async () => null }) }),
    } as never);
    await expect(sessionHandoffService.handoffSession(baseInput(source), 'user-1')).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });
  });
});

describe('session-handoff legacy working directory cwd fallback', () => {
  it('matches legacy-only working directory by cwd prefix and uses its id', async () => {
    const legacyId = new mongoose.Types.ObjectId();
    const source = sourceDoc({
      workingDirectoryId: undefined,
      controllerWorkspaceId: undefined,
      cwd: '/repo/worktrees/a',
      worktreePath: undefined,
    });
    setupHappyBase(source);
    vi.mocked(WorkingDirectory.find).mockReturnValue(chain([]) as never);
    wdCompat.legacyFindWorkingDirectories.mockResolvedValue([
      { _id: legacyId, path: '/repo' },
    ] as never);
    const promise = sessionHandoffService.handoffSession(baseInput(source), 'user-1');
    await vi.waitFor(() => expect(sessionService.createHandoff).toHaveBeenCalled());
    storeResult(true, 'system_prompt');
    await promise;
    expect(sessionService.createHandoff).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ workspaceId: String(legacyId) }),
    );
  });
});

describe('session-handoff 全局只读工作区入口保护（#482）', () => {
  it('在 git status / 模型摘要 / createHandoff 前拒绝', async () => {
    vi.clearAllMocks();
    const readOnlyContext = {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    const source = sourceDoc();
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        sessionHandoffService.handoffSession(baseInput(source), 'user-1'),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(Session.findOne).not.toHaveBeenCalled();
    expect(gitChangesService.status).not.toHaveBeenCalled();
    expect(modelSummaryClient.generateText).not.toHaveBeenCalled();
    expect(sessionService.createHandoff).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});
