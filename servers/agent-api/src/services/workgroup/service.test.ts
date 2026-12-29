import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const provisionState = vi.hoisted(() => ({
  commands: [] as Array<Record<string, unknown>>,
  results: new Map<string, string>(),
}));

vi.mock('../../middleware/publish.js', () => ({
  publish: vi.fn(async (_channel: string, payload: Record<string, unknown>) => {
    provisionState.commands.push(payload);
    if (payload.type === 'git:worktree:add') {
      provisionState.results.set(
        `git:worktree:add:${String(payload.requestId)}`,
        JSON.stringify({
          success: true,
          worktreePath: payload.worktreePath,
          branch: payload.branch,
        }),
      );
    } else {
      provisionState.results.set(
        `${String(payload.type)}:${String(payload.requestId)}`,
        JSON.stringify({ success: true }),
      );
    }
  }),
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({
    get: async (key: string) => provisionState.results.get(key) ?? null,
    del: async (key: string) => {
      provisionState.results.delete(key);
      return 1;
    },
  }),
}));

vi.mock('../session.js', () => ({
  sessionService: {
    create: vi.fn(async () => ({ id: '507f1f77bcf86cd7994390a1' })),
    addMessage: vi.fn(async () => ({})),
    close: vi.fn(async () => true),
    cancelGeneration: vi.fn(async () => true),
    assertSessionWritable: vi.fn(async () => undefined),
    getSessionStatusRaw: vi.fn(async () => 'idling'),
    onSessionStatus: vi.fn(() => () => {}),
    awaitSessionIdle: vi.fn(async () => 'idling'),
    setMode: vi.fn(async () => true),
    setModel: vi.fn(async () => true),
  },
}));

vi.mock('./platform-servers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./platform-servers.js')>();
  return {
    ...actual,
    ensureMemberToolsServer: vi.fn(async () => 'mcp-workgroup-member-tools'),
    ensureOrchestratorToolsServer: vi.fn(async () => 'mcp-workgroup-orchestrator-tools'),
  };
});

const { sessionService } = await import('../session.js');
const { workgroupService, WorkgroupError, startWorkgroupSessionResumeHook, normalizeGroupAgentConfig, WORKGROUP_GOAL_MAX_LENGTH, MEMBER_INITIAL_PROMPT_MAX_LENGTH } = await import(
  './service.js'
);
const { Workgroup } = await import('../../models/workgroup.js');
const { WorkgroupMember, ORCHESTRATOR_SLUG, HUMAN_SLUG } = await import(
  '../../models/workgroup-member.js',
);
const { WorkgroupMessage } = await import('../../models/workgroup-message.js');
const { WorkgroupMessageRead } = await import('../../models/workgroup-message-read.js');
const { SessionQueuedPrompt } = await import('../../models/session-queued-prompt.js');
const { sessionQueueDispatcher } = await import('../session-queue-dispatcher.js');
const { Session } = await import('../../models/session.js');
const { AcpMessage } = await import('../../models/acp-message.js');
const { Controller } = await import('../../models/controller.js');
const { WorkingDirectory } = await import('../../models/working-directory.js');
const { Workspace } = await import('../../models/workspace.js');
const { TenantMember } = await import('../../models/tenant-member.js');
const { runWithWorkspace } = await import('../workspace-context.js');
const { workgroupMemberStatusSync } = await import('./member-status-sync.js');

let server: MongoMemoryServer;
const USER_ID = '507f1f77bcf86cd799439011';
const WORKSPACE_ID = '507f1f77bcf86cd799439012';
const CONTROLLER_ID = '507f1f77bcf86cd799439013';
const CONTROLLER_WORKSPACE_ID = '507f1f77bcf86cd799439014';

async function seedCallerSession(sessionId = new mongoose.Types.ObjectId().toString()) {
  await Session.create({
    _id: sessionId,
    userId: USER_ID,
    controllerId: CONTROLLER_ID,
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    workspaceId: WORKSPACE_ID,
    controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
    currentModeId: 'mode-1',
    currentModelId: 'model-1',
    status: 'idling',
  });
  return sessionId;
}

async function createGroup(name = 'Alpha', goal = 'ship it') {
  const callerSessionId = await seedCallerSession();
  return workgroupService.create(USER_ID, callerSessionId, { name, goal });
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-workgroup-service-test'));
  await Promise.all([
    Workgroup.syncIndexes(),
    WorkgroupMember.syncIndexes(),
    WorkgroupMessage.syncIndexes(),
    WorkgroupMessageRead.syncIndexes(),
  ]);
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.clearAllMocks();
  provisionState.commands.length = 0;
  provisionState.results.clear();
  vi.mocked(sessionService.create).mockReset().mockImplementation(
    async () => ({ id: '507f1f77bcf86cd7994390a1' }) as never,
  );
  vi.mocked(sessionService.addMessage).mockReset().mockResolvedValue({} as never);
  vi.mocked(sessionService.close).mockReset().mockResolvedValue(true as never);
  vi.mocked(sessionService.cancelGeneration).mockReset().mockResolvedValue(true as never);
  vi.mocked(sessionService.assertSessionWritable).mockReset().mockResolvedValue(undefined as never);
  sessionQueueDispatcher.reset();
  vi.mocked(sessionService.awaitSessionIdle).mockReset().mockResolvedValue('idling' as never);
  vi.mocked(sessionService.setMode).mockReset().mockResolvedValue(true as never);
  vi.mocked(sessionService.setModel).mockReset().mockResolvedValue(true as never);
  await Promise.all([
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    WorkgroupMessage.deleteMany({}),
    WorkgroupMessageRead.deleteMany({}),
    Session.deleteMany({}),
    SessionQueuedPrompt.deleteMany({}),
    Controller.deleteMany({}),
    WorkingDirectory.deleteMany({}),
  ]);
  // F44：sessionService.create 默认 mock 返回固定会话 id，需同步 seed 存活 Session，
  // 否则「激活前存活校验」会把所有建员用例判为终态（T-WGSTB9）。
  for (const id of ['507f1f77bcf86cd7994390a1', '507f1f77bcf86cd7994390a2']) {
    await Session.create({
      _id: id,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      workspaceId: WORKSPACE_ID,
      status: 'idling',
    });
  }
});

describe('WorkgroupService 创建与成员状态机（T-WG1/T-WG8）', () => {
  it('T-WG8: 从调用会话快照推导 controller/项目工作区/agentConfig 并拉起 orchestrator', async () => {
    const result = await createGroup('Alpha', 'ship it');

    expect(result.name).toBe('Alpha');
    const group = await Workgroup.findById(result.workgroupId).lean();
    expect(group).toMatchObject({
      name: 'Alpha',
      goal: 'ship it',
      status: 'ACTIVE',
      controllerId: new mongoose.Types.ObjectId(CONTROLLER_ID),
      controllerWorkspaceId: new mongoose.Types.ObjectId(CONTROLLER_WORKSPACE_ID),
      workspaceId: new mongoose.Types.ObjectId(WORKSPACE_ID),
      agentConfig: {
        acpServerType: 'opencode',
        modeId: 'mode-1',
        modelId: 'model-1',
        initNewWorktree: true,
      },
    });

    const member = await WorkgroupMember.findOne({
      workgroupId: group!._id,
      slug: ORCHESTRATOR_SLUG,
    }).lean();
    expect(member).toMatchObject({
      slug: ORCHESTRATOR_SLUG,
      kind: 'ORCHESTRATOR',
      state: 'ACTIVE',
      initialPrompt: 'ship it',
      sessionId: new mongoose.Types.ObjectId('507f1f77bcf86cd7994390a1'),
    });
    expect(String(group!.orchestratorMemberId)).toBe(String(member!._id));

    expect(sessionService.create).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        controllerId: CONTROLLER_ID,
        workingDirectoryId: CONTROLLER_WORKSPACE_ID,
        enableWorktree: true,
        worktreeBranchSuffix: 'Alpha/orchestrator',
        resourceWorkspaceId: WORKSPACE_ID,
        workgroupInstanceId: result.workgroupId,
        workgroupMemberId: String(member!._id),
        workgroupMemberSlug: ORCHESTRATOR_SLUG,
        mcpServerIds: [
          'mcp-workgroup-member-tools',
          'mcp-workgroup-orchestrator-tools',
        ],
      }),
    );
    expect(sessionService.addMessage).toHaveBeenCalledWith(
      '507f1f77bcf86cd7994390a1',
      expect.objectContaining({ direction: 'input', type: 'text' }),
    );
  });

  it('T-WG8b: MCP create/role_create 全局只读在工作目录/provisionWorktree 前拒绝且零副作用', async () => {
    const readOnlyContext = {
      id: '507f1f77bcf86cd7994390aa',
      tenantId: '507f1f77bcf86cd7994390bb',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: '507f1f77bcf86cd7994390aa',
    };
    const callerSessionId = await seedCallerSession();
    await runWithWorkspace(readOnlyContext, async () => {
      await expect(
        workgroupService.create(USER_ID, callerSessionId, {
          name: 'readonly-group',
          goal: 'x',
          worktreeMode: 'GROUP_SHARED',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'global workspace is read-only' });
      // role_create（createMember）同样拒绝
      await expect(
        workgroupService.createMember(USER_ID, new mongoose.Types.ObjectId().toString(), {
          slug: 'dev',
          subject: '开发',
          initialPrompt: '执行',
          worktreeMode: 'ISOLATED',
        }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'global workspace is read-only' });
    });
    expect(provisionState.commands).toHaveLength(0);
    expect(sessionService.create).not.toHaveBeenCalled();
    expect(await Workgroup.countDocuments({})).toBe(0);
    expect(await WorkgroupMember.countDocuments({})).toBe(0);
  });

  it('T-WG1/T-WGFB4: 编排者会话拉起失败不残留工作组（补偿清理）', async () => {
    vi.mocked(sessionService.create).mockRejectedValueOnce(new Error('boom'));
    await expect(createGroup()).rejects.toThrow(/编排者会话拉起失败/);

    expect(await Workgroup.countDocuments({})).toBe(0);
    expect(await WorkgroupMember.countDocuments({})).toBe(0);
    expect(await WorkgroupMessage.countDocuments({})).toBe(0);
  });

  it('T-WG1/T-WGFB4: 会话已建但首条提示词失败时关闭孤儿会话且不残留工作组', async () => {
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('prompt failed'));
    await expect(createGroup()).rejects.toThrow(/prompt failed/);

    expect(sessionService.close).toHaveBeenCalledWith(
      '507f1f77bcf86cd7994390a1',
      USER_ID,
      { suppressFallback: true, reason: 'workgroup_member_start_failed' },
    );
    expect(await Workgroup.countDocuments({})).toBe(0);
    expect(await WorkgroupMember.countDocuments({})).toBe(0);
  });

  it('T-WG1: role_create 成功后成员 ACTIVE；重复 slug 冲突；FAILED 可重试', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现功能',
    });

    const created = await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean();
    expect(created).toMatchObject({ state: 'ACTIVE', kind: 'MEMBER', subject: '开发' });
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({
        worktreeBranchSuffix: 'Alpha/dev',
        mcpServerIds: ['mcp-workgroup-member-tools'],
      }),
    );

    await expect(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'dev',
        subject: '开发',
        initialPrompt: 'x',
      }),
    ).rejects.toMatchObject({ code: 'SLUG_CONFLICT' });

    vi.mocked(sessionService.create).mockRejectedValueOnce(new Error('start failed'));
    await expect(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'qa',
        subject: '测试',
        initialPrompt: '回归',
      }),
    ).rejects.toMatchObject({ code: 'WORKGROUP_MEMBER_START_FAILED' });
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'qa' }).lean()).toMatchObject({
      state: 'FAILED',
      failReason: 'start failed',
    });

    // FAILED 同 slug 允许重试（复用同一行，不新增成员）
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'qa',
      subject: '测试',
      initialPrompt: '回归',
    });
    expect(await WorkgroupMember.countDocuments({ workgroupId, slug: 'qa' })).toBe(1);
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'qa' }).lean()).toMatchObject({
      state: 'ACTIVE',
      failReason: null,
    });
  });

  it('T-WG5: role_destroy CAS 收敛 DESTROYED、关闭会话且保留 sessionId', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    const member = await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean();
    const sessionId = String(member!.sessionId);

    await workgroupService.destroyMember(USER_ID, workgroupId, 'dev');

    expect(sessionService.close).toHaveBeenCalledWith(sessionId, USER_ID, {
      suppressFallback: true,
      reason: 'workgroup_role_destroy',
    });
    const destroyed = await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean();
    expect(destroyed).toMatchObject({ state: 'DESTROYED' });
    expect(String(destroyed!.sessionId)).toBe(sessionId);
    expect(destroyed!.destroyedAt).toBeInstanceOf(Date);

    // 幂等
    await expect(workgroupService.destroyMember(USER_ID, workgroupId, 'dev')).resolves.toEqual({
      ok: true,
    });
    await expect(
      workgroupService.destroyMember(USER_ID, workgroupId, ORCHESTRATOR_SLUG),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });
});

describe('WorkgroupService 消息与未读（T-WG2/T-WG3/T-WG4）', () => {
  async function setupMembers() {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'qa',
      subject: '测试',
      initialPrompt: '回归',
    });
    return workgroupId;
  }

  it('T-WG4: receivers 缺省=广播；定向消息保留接收者；未知接收者拒绝', async () => {
    const workgroupId = await setupMembers();
    const broadcast = await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'broadcast-1',
      subject: '进展',
      description: '全员同步',
      body: 'body',
    });
    const directed = await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'direct-1',
      subject: '给测试',
      description: '定向',
      body: 'body',
      receivers: ['qa', 'qa'],
    });
    expect(broadcast.slug).toBe('broadcast-1');
    expect(directed.slug).toBe('direct-1');

    const rows = await WorkgroupMessage.find({ workgroupId }).sort({ slug: 1 }).lean();
    expect(rows.map((row) => row.slug).sort()).toEqual(['broadcast-1', 'direct-1']);
    expect(rows.find((row) => row.slug === 'broadcast-1')!.receiverSlugs).toEqual([]);
    expect(rows.find((row) => row.slug === 'direct-1')!.receiverSlugs).toEqual(['qa']);

    await expect(
      workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
        slug: 'bad',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['ghost'],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('T-WG2: 消息 slug 唯一（预检）', async () => {
    const workgroupId = await setupMembers();
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'm-1',
      subject: 's',
      description: 'd',
      body: 'b',
    });
    await expect(
      workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
        slug: 'm-1',
        subject: 's2',
        description: 'd2',
        body: 'b2',
      }),
    ).rejects.toMatchObject({ code: 'SLUG_CONFLICT' });
  });

  it('T-WG3: 未读=广播/定向含本人且无已读；排除自己发送；返回即批量已读', async () => {
    const workgroupId = await setupMembers();
    // dev 发广播 + 给 qa 定向 + 给 dev 定向
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'b1',
      subject: 's',
      description: 'd',
      body: 'b',
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'to-qa',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: ['qa'],
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, 'qa', {
      slug: 'to-dev',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: ['dev'],
    });

    const qaUnread = await workgroupService.listUnread(USER_ID, workgroupId, 'qa');
    expect(qaUnread.map((message) => message.slug).sort()).toEqual(['b1', 'to-qa']);
    // 第二次为空（已批量写已读）
    expect(await workgroupService.listUnread(USER_ID, workgroupId, 'qa')).toEqual([]);

    const devUnread = await workgroupService.listUnread(USER_ID, workgroupId, 'dev');
    // b1 是自己发的（排除）；to-qa 非本人接收；to-dev 定向给本人
    expect(devUnread.map((message) => message.slug)).toEqual(['to-dev']);
    expect(await WorkgroupMessageRead.countDocuments({ memberSlug: 'qa' })).toBe(2);
  });

  it('T-WG3: message_body 记单条已读，其余消息仍未读', async () => {
    const workgroupId = await setupMembers();
    const first = await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'a',
      subject: 's',
      description: 'd',
      body: 'body-a',
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'b',
      subject: 's',
      description: 'd',
      body: 'body-b',
    });

    const body = await workgroupService.getMessageBody(USER_ID, workgroupId, 'qa', first.messageId);
    expect(body).toEqual({ id: first.messageId, body: 'body-a' });
    const unread = await workgroupService.listUnread(USER_ID, workgroupId, 'qa');
    expect(unread.map((message) => message.slug)).toEqual(['b']);
  });

  it('T-WG7: 状态更新仅作用于本人角色行', async () => {
    const workgroupId = await setupMembers();
    await workgroupService.updateStatus(workgroupId, 'dev', {
      subject: '进行中',
      description: '完成 50%',
    });
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean()).toMatchObject({
      statusSubject: '进行中',
      statusDescription: '完成 50%',
    });
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'qa' }).lean()).toMatchObject({
      statusSubject: null,
    });

    await expect(
      workgroupService.assertMemberScope(workgroupId, 'ghost'),
    ).rejects.toBeInstanceOf(WorkgroupError);
  });
});

describe('WorkgroupService 参数与归属校验矩阵', () => {
  async function expectCode(promise: Promise<unknown>, code: string) {
    await expect(promise).rejects.toMatchObject({ code });
  }

  it('create：名称/目标必填、调用会话缺失或不可用', async () => {
    await expectCode(workgroupService.create(USER_ID, '', { name: 'a', goal: 'b' }), 'INVALID_PARAMS');
    const caller = await seedCallerSession();
    await expectCode(
      workgroupService.create(USER_ID, caller, { name: '  ', goal: 'b' }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.create(USER_ID, caller, { name: 'a', goal: '' }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.create(USER_ID, new mongoose.Types.ObjectId().toString(), {
        name: 'a',
        goal: 'b',
      }),
      'NOT_FOUND',
    );

    // 缺项目工作区 / 租户工作区
    const bare = new mongoose.Types.ObjectId().toString();
    await Session.create({
      _id: bare,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      status: 'idling',
    });
    await expectCode(
      workgroupService.create(USER_ID, bare, { name: 'a', goal: 'b' }),
      'INVALID_STATE',
    );
  });

  it('createMember：slug 格式/保留字/主题/提示词与未知工作组', async () => {
    const { workgroupId } = await createGroup();
    await expectCode(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'bad slug',
        subject: 's',
        initialPrompt: '',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: ORCHESTRATOR_SLUG,
        subject: 's',
        initialPrompt: '',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'dev',
        subject: '',
        initialPrompt: '',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'dev',
        subject: 's',
        initialPrompt: 1,
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.createMember(
        USER_ID,
        new mongoose.Types.ObjectId().toString(),
        { slug: 'dev', subject: 's', initialPrompt: '' },
      ),
      'NOT_FOUND',
    );
  });

  it('destroyMember：未知角色 / 未知工作组', async () => {
    const { workgroupId } = await createGroup();
    await expectCode(
      workgroupService.destroyMember(USER_ID, workgroupId, 'ghost'),
      'NOT_FOUND',
    );
    await expectCode(
      workgroupService.destroyMember(
        USER_ID,
        new mongoose.Types.ObjectId().toString(),
        'ghost',
      ),
      'NOT_FOUND',
    );
  });

  it('sendMessage / getMessageBody：字段与消息校验', async () => {
    const { workgroupId } = await createGroup();
    await expectCode(
      workgroupService.sendMessage(USER_ID, workgroupId, 'ghost', {
        slug: 's',
        subject: 's',
        description: 'd',
        body: 'b',
      }),
      'FORBIDDEN',
    );
    await expectCode(
      workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
        slug: 's',
        subject: '',
        description: 'd',
        body: 'b',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
        slug: 's',
        subject: 's',
        description: '',
        body: 'b',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
        slug: 's',
        subject: 's',
        description: 'd',
        body: '',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
        slug: 's',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: 'dev',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
        slug: 's',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: [1],
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.getMessageBody(USER_ID, workgroupId, ORCHESTRATOR_SLUG, 'not-an-id'),
      'NOT_FOUND',
    );
    await expectCode(
      workgroupService.getMessageBody(
        USER_ID,
        workgroupId,
        ORCHESTRATOR_SLUG,
        new mongoose.Types.ObjectId().toString(),
      ),
      'NOT_FOUND',
    );
  });

  it('updateStatus：空字段/超长/未知成员', async () => {
    const { workgroupId } = await createGroup();
    await expectCode(
      workgroupService.updateStatus(workgroupId, ORCHESTRATOR_SLUG, {
        subject: '',
        description: 'd',
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.updateStatus(workgroupId, ORCHESTRATOR_SLUG, {
        subject: 's',
        description: 'x'.repeat(2001),
      }),
      'INVALID_PARAMS',
    );
    await expectCode(
      workgroupService.updateStatus(workgroupId, 'ghost', { subject: 's', description: 'd' }),
      'FORBIDDEN',
    );
  });

  it('get/list/archive/delete：未知工作组与空列表', async () => {
    expect(await workgroupService.list(USER_ID)).toEqual([]);
    const unknown = new mongoose.Types.ObjectId().toString();
    // 读口径：不可见/不存在统一 null（知识库先例）；写操作仍抛错
    expect(await workgroupService.get(USER_ID, unknown)).toBeNull();
    expect(await workgroupService.get(USER_ID, 'bad-id')).toBeNull();
    await expectCode(workgroupService.archive(USER_ID, unknown), 'NOT_FOUND');
    await expectCode(workgroupService.delete(USER_ID, unknown), 'NOT_FOUND');
  });

  it('断言成员作用域缺失/非法 id', async () => {
    await expectCode(workgroupService.assertMemberScope('', ''), 'SCOPE_REQUIRED');
    await expectCode(workgroupService.assertMemberScope('bad-id', 'dev'), 'NOT_FOUND');
  });

  it('receivers 显式空数组 = 广播；initial_prompt 超长拒绝', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
      slug: 'empty-receivers',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: [],
    });
    expect(
      (await WorkgroupMessage.findOne({ workgroupId, slug: 'empty-receivers' }).lean())!
        .receiverSlugs,
    ).toEqual([]);
    await expectCode(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'dev',
        subject: 's',
        initialPrompt: 'x'.repeat(32_001),
      }),
      'INVALID_PARAMS',
    );
  });

  it('message_body 跨工作组不可读', async () => {
    const first = await createGroup('Alpha');
    const second = await createGroup('Beta');
    const message = await workgroupService.sendMessage(
      USER_ID,
      second.workgroupId,
      ORCHESTRATOR_SLUG,
      { slug: 'm', subject: 's', description: 'd', body: 'b' },
    );
    await expectCode(
      workgroupService.getMessageBody(
        USER_ID,
        first.workgroupId,
        ORCHESTRATOR_SLUG,
        message.messageId,
      ),
      'NOT_FOUND',
    );
  });

  it('销毁时会话关闭失败不阻断成员收敛', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    vi.mocked(sessionService.close).mockRejectedValueOnce(new Error('acp stop failed'));
    await expect(
      workgroupService.destroyMember(USER_ID, workgroupId, 'dev'),
    ).resolves.toEqual({ ok: true });
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean()).toMatchObject({
      state: 'DESTROYED',
    });
  });

  it('getMessageBodyForUser：非法 id/未知消息返回 null', async () => {
    expect(
      await workgroupService.getMessageBodyForUser(USER_ID, 'not-an-id'),
    ).toBeNull();
    expect(
      await workgroupService.getMessageBodyForUser(
        USER_ID,
        new mongoose.Types.ObjectId().toString(),
      ),
    ).toBeNull();
  });
});

describe('WorkgroupService 归档与删除（T-WG6）', () => {
  it('archive：结束全部成员会话、成员 DESTROYED、ARCHIVED，幂等', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    const members = await WorkgroupMember.find({ workgroupId }).lean();
    expect(members).toHaveLength(3);

    const archived = await workgroupService.archive(USER_ID, workgroupId);
    expect(archived.status).toBe('ARCHIVED');
    expect(sessionService.close).toHaveBeenCalledTimes(2);
    const after = await WorkgroupMember.find({ workgroupId }).lean();
    expect(
      after
        .filter((member) => member.kind !== 'HUMAN')
        .every((member) => member.state === 'DESTROYED'),
    ).toBe(true);
    expect(after.find((member) => member.kind === 'HUMAN')).toMatchObject({ state: 'ACTIVE' });

    const once = await WorkgroupMember.countDocuments({ workgroupId, state: 'DESTROYED' });
    await workgroupService.archive(USER_ID, workgroupId);
    expect(await WorkgroupMember.countDocuments({ workgroupId, state: 'DESTROYED' })).toBe(once);
    expect(await WorkgroupMember.countDocuments({ workgroupId })).toBe(3);
  });

  it('delete：先归档再软删，查询列表过滤，幂等', async () => {
    const { workgroupId } = await createGroup();
    expect(await workgroupService.delete(USER_ID, workgroupId)).toBe(true);
    expect(await workgroupService.delete(USER_ID, workgroupId)).toBe(true);

    const row = await Workgroup.findById(workgroupId).lean();
    expect(row).toMatchObject({ status: 'ARCHIVED' });
    expect(row!.deletedAt).toBeInstanceOf(Date);
    expect(await workgroupService.listViews(USER_ID)).toEqual([]);
    expect(await workgroupService.get(USER_ID, workgroupId)).toBeNull();
  });

  it('全局工作区 developer（只读）：archive/delete 一律拒绝且零副作用', async () => {
    const { workgroupId } = await createGroup();
    const readOnlyContext = {
      id: '507f1f77bcf86cd7994390aa',
      tenantId: '507f1f77bcf86cd7994390bb',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: '507f1f77bcf86cd7994390aa',
    };
    await runWithWorkspace(readOnlyContext, async () => {
      await expect(
        workgroupService.archive(USER_ID, workgroupId, { destroyWorktrees: true }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'global workspace is read-only' });
      await expect(workgroupService.delete(USER_ID, workgroupId)).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'global workspace is read-only',
      });
    });

    // 零副作用：不归档、不关会话、不置 DESTROYED、不软删
    expect(sessionService.close).not.toHaveBeenCalled();
    const row = await Workgroup.findById(workgroupId).lean();
    expect(row).toMatchObject({ status: 'ACTIVE' });
    expect(row!.deletedAt ?? null).toBeNull();
    const members = await WorkgroupMember.find({ workgroupId }).lean();
    expect(members.every((member) => member.state !== 'DESTROYED')).toBe(true);
  });

  it('归档后拒绝继续发消息/创建角色', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.archive(USER_ID, workgroupId);
    await expect(
      workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
        slug: 'x',
        subject: 's',
        description: 'd',
        body: 'b',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'dev',
        subject: 's',
        initialPrompt: 'x',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });
});

describe('Workgroup 优化（T-WGO*）', () => {
  const CONTROLLER_OBJECT_ID = new mongoose.Types.ObjectId(CONTROLLER_ID);
  const CONTROLLER_WORKSPACE_OBJECT_ID = new mongoose.Types.ObjectId(CONTROLLER_WORKSPACE_ID);

  const workspaceContext = {
    id: WORKSPACE_ID,
    tenantId: USER_ID,
    type: 'normal' as const,
    role: 'admin' as const,
    readOnly: false,
    globalWorkspaceId: WORKSPACE_ID,
  };

  async function seedController(controllerId = CONTROLLER_ID, workspaceId = CONTROLLER_WORKSPACE_ID) {
    await Controller.create({
      _id: controllerId,
      userId: USER_ID,
      tenantId: USER_ID,
      workspaceId: WORKSPACE_ID,
      name: 'ctrl',
      hostname: 'host',
      type: 'local',
      status: 'online',
      keyId: new mongoose.Types.ObjectId(),
      version: '1.0.0',
    });
    await WorkingDirectory.create({
      _id: workspaceId,
      userId: USER_ID,
      tenantId: USER_ID,
      controllerId,
      name: 'ws',
      path: '/workspace',
    });
  }

  async function seedReceiverSession(sessionId = '507f1f77bcf86cd7994390a1') {
    const existing = await Session.findById(sessionId).lean();
    if (existing) {
      // 无 workspaceId = 历史一期会话口径（{userId}）；避免投递时依赖工作区成员夹具
      if (existing.workspaceId) {
        await Session.updateOne({ _id: sessionId }, { $set: { workspaceId: null } });
      }
      return sessionId;
    }
    await Session.create({
      _id: sessionId,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      status: 'idling',
    });
    return sessionId;
  }

  it('T-WGO1: createByUser 显式参数透传并复用建组下层方法（含 @人类）', async () => {
    await seedController();
    const view = await runWithWorkspace(workspaceContext, () =>
      workgroupService.createByUser(USER_ID, {
        name: '用户组',
        goal: '完成目标',
        controllerId: CONTROLLER_ID,
        acpServerType: 'opencode',
        controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        modeId: 'mode-x',
        modelId: 'model-y',
      }),
    );

    expect(view).toMatchObject({ name: '用户组', status: 'ACTIVE', unreadForHuman: 0 });
    expect(view.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ slug: 'orchestrator', kind: 'ORCHESTRATOR' }),
        expect.objectContaining({ slug: 'human', kind: 'HUMAN', sessionId: null, state: 'ACTIVE' }),
      ]),
    );
    const group = await Workgroup.findById(view.id).lean();
    expect(group).toMatchObject({
      workspaceId: new mongoose.Types.ObjectId(WORKSPACE_ID),
      controllerWorkspaceId: CONTROLLER_WORKSPACE_OBJECT_ID,
      agentConfig: {
        acpServerType: 'opencode',
        modeId: 'mode-x',
        modelId: 'model-y',
        initNewWorktree: true,
      },
    });
    expect(String(group!.orchestratorMemberId)).toBeTruthy();
    expect(sessionService.create).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        controllerId: CONTROLLER_ID,
        acpServerType: 'opencode',
        modeId: 'mode-x',
        modelId: 'model-y',
      }),
    );
  });

  it('T-WGO1: createByUser 只读工作区/跨控制器工作区/长度校验', async () => {
    await seedController();
    await expect(
      runWithWorkspace({ ...workspaceContext, readOnly: true }, () =>
        workgroupService.createByUser(USER_ID, {
          name: 'x',
          goal: 'y',
          controllerId: CONTROLLER_ID,
          acpServerType: 'opencode',
          controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        }),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'global workspace is read-only' });

    const otherController = new mongoose.Types.ObjectId().toString();
    const otherWorkspace = new mongoose.Types.ObjectId().toString();
    await seedController(otherController, otherWorkspace);
    await expect(
      runWithWorkspace(workspaceContext, () =>
        workgroupService.createByUser(USER_ID, {
          name: 'x',
          goal: 'y',
          controllerId: CONTROLLER_ID,
          acpServerType: 'opencode',
          controllerWorkspaceId: otherWorkspace,
        }),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', message: 'Working directory not found' });

    await expect(
      runWithWorkspace(workspaceContext, () =>
        workgroupService.createByUser(USER_ID, {
          name: ' '.repeat(2),
          goal: 'y',
          controllerId: CONTROLLER_ID,
          acpServerType: 'opencode',
          controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('T-WGO2/T-WGO3: 两条建组链路各仅一个 @人类；归档跳过 @人类', async () => {
    const { workgroupId } = await createGroup('MCP 组');
    expect(
      await WorkgroupMember.countDocuments({ workgroupId, kind: 'HUMAN' }),
    ).toBe(1);
    const human = await WorkgroupMember.findOne({ workgroupId, slug: 'human' }).lean();
    expect(human).toMatchObject({ kind: 'HUMAN', state: 'ACTIVE', sessionId: null, destroyedAt: null });

    await workgroupService.archive(USER_ID, workgroupId);
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'human' }).lean()).toMatchObject({
      state: 'ACTIVE',
      destroyedAt: null,
    });
    expect(
      await WorkgroupMember.findOne({ workgroupId, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ state: 'DESTROYED' });
  });

  it('T-WGO4: 人类仅填正文即可发送，缺省 slug/subject/description 并默认发 @orchestrator', async () => {
    const { workgroupId } = await createGroup();
    const view = await runWithWorkspace(workspaceContext, () =>
      workgroupService.sendMessageByHuman(USER_ID, workgroupId, {
        body: '帮我看一下\n\n构建失败',
      }),
    );
    expect(view.slug).toMatch(/^human-\d+-[a-z0-9]+$/);
    expect(view.sender).toBe('human');
    expect(view.receivers).toEqual(['orchestrator']);
    expect(view.subject).toBe('帮我看一下 构建失败');
    expect(view.unreadForHuman).toBe(false);

    const row = await WorkgroupMessage.findOne({ workgroupId, slug: view.slug }).lean();
    expect(row).toMatchObject({ senderSlug: 'human', body: '帮我看一下\n\n构建失败' });

    await expect(
      runWithWorkspace(workspaceContext, () =>
        workgroupService.sendMessageByHuman(USER_ID, workgroupId, { body: '  ' }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('T-WGO5: @all 归一广播、混用拒绝、不参与成员校验', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'all-1',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: ['@all'],
    });
    expect((await WorkgroupMessage.findOne({ workgroupId, slug: 'all-1' }).lean())!.receiverSlugs).toEqual([]);
    await expect(
      workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
        slug: 'all-mixed',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['@all', 'dev'],
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('T-WGO6/T-WGO7: 投递排除 sender/HUMAN/非 ACTIVE/结束会话，普通消息不打断，失败 best-effort', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    await seedReceiverSession();
    vi.mocked(sessionService.cancelGeneration).mockClear();
    vi.mocked(sessionService.addMessage).mockClear();

    const created = await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'notify-1',
      subject: '同步',
      description: '请查看',
      body: 'body',
      receivers: ['orchestrator', 'human'],
    });

    await vi.waitFor(() => {
      expect(sessionService.addMessage).toHaveBeenCalledWith(
        '507f1f77bcf86cd7994390a1',
        expect.objectContaining({
          direction: 'input',
          type: 'text',
          content: expect.stringContaining(`消息 ID：${created.messageId}`),
        }),
        { workspaceId: null, runtimeKind: 'ACP_CONTROLLER' },
      );
    });
    // 普通投递不打断（QUEUE 语义）；sender 自身与 @人类 不参与投递
    expect(vi.mocked(sessionService.cancelGeneration).mock.calls).toHaveLength(0);
    expect(vi.mocked(sessionService.addMessage).mock.calls).toHaveLength(1);

    // 投递失败仅 warn，不影响发送返回（队列项回退 PENDING）
    sessionQueueDispatcher.reset();
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('send boom'));
    await expect(
      workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
        slug: 'notify-2',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['orchestrator'],
      }),
    ).resolves.toMatchObject({ slug: 'notify-2' });

    // 会话已结束 → 跳过投递（不新增队列项、不注入）；notify-2 的失败项按设计回退 PENDING 等重试
    await Session.updateOne({ _id: '507f1f77bcf86cd7994390a1' }, { $set: { status: 'ended' } });
    sessionQueueDispatcher.reset();
    vi.mocked(sessionService.addMessage).mockClear();
    const pendingBefore = await SessionQueuedPrompt.countDocuments({ status: 'PENDING' });
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'notify-3',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: ['orchestrator'],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(await SessionQueuedPrompt.countDocuments({ status: 'PENDING' })).toBe(pendingBefore);
  });

  it('T-WGO8: 同一接收者连续消息按落库序注入', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    await seedReceiverSession();
    vi.mocked(sessionService.addMessage).mockClear();
    const order: string[] = [];
    vi.mocked(sessionService.addMessage).mockImplementation(async (_id, message) => {
      const content = String((message as { content: unknown }).content);
      order.push(content.includes('first') ? 'first' : content.includes('second') ? 'second' : 'other');
      return {} as never;
    });

    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'order-1',
      subject: 'first',
      description: 'd',
      body: 'b',
      receivers: ['orchestrator'],
    });
    await vi.waitFor(() => expect(order.filter((item) => item !== 'other')).toHaveLength(1));
    sessionQueueDispatcher.releaseGate('507f1f77bcf86cd7994390a1');
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'order-2',
      subject: 'second',
      description: 'd',
      body: 'b',
      receivers: ['orchestrator'],
    });

    await vi.waitFor(() => expect(order.filter((item) => item !== 'other')).toHaveLength(2));
    expect(order.filter((item) => item !== 'other')).toEqual(['first', 'second']);
  });

  it('T-WGO9: role_create/role_destroy 拒绝 human 保留标识', async () => {
    const { workgroupId } = await createGroup();
    await expect(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'human',
        subject: 's',
        initialPrompt: '',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(
      workgroupService.destroyMember(USER_ID, workgroupId, 'human'),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('T-WGO11/T-WGO12: 人类未读装配与展开正文记已读（不影响其他成员）', async () => {
    const { workgroupId } = await createGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    const broadcast = await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'b1',
      subject: '广播',
      description: 'd',
      body: 'b',
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, 'dev', {
      slug: 'to-dev',
      subject: '定向',
      description: 'd',
      body: 'b',
      receivers: ['dev'],
    });
    await runWithWorkspace(workspaceContext, () =>
      workgroupService.sendMessageByHuman(USER_ID, workgroupId, { body: '我发的' }),
    );

    const before = await workgroupService.get(USER_ID, workgroupId);
    expect(before!.unreadForHuman).toBe(1);
    expect(
      before!.messages.find((message) => message.slug === 'b1')!.unreadForHuman,
    ).toBe(true);
    expect(
      before!.messages.find((message) => message.sender === 'human')!.unreadForHuman,
    ).toBe(false);
    // 投递不写人类已读
    expect(await WorkgroupMessageRead.countDocuments({ memberSlug: 'human' })).toBe(0);

    await workgroupService.getMessageBodyForUser(USER_ID, broadcast.messageId);
    const after = await workgroupService.get(USER_ID, workgroupId);
    expect(after!.unreadForHuman).toBe(0);
    expect(
      after!.messages.find((message) => message.slug === 'b1')!.unreadForHuman,
    ).toBe(false);
    // 幂等且不影响 dev 的未读
    await workgroupService.getMessageBodyForUser(USER_ID, broadcast.messageId);
    expect(await WorkgroupMessageRead.countDocuments({ memberSlug: 'human' })).toBe(1);
    expect(after!.messages.find((message) => message.slug === 'to-dev')!.unreadForHuman).toBe(false);
  });
});

describe('Workgroup 优化三期：Worktree 可选与失效恢复（T-WGT*/T-WGR*）', () => {
  const CONTROLLER_OBJECT_ID = new mongoose.Types.ObjectId(CONTROLLER_ID);
  const CONTROLLER_WORKSPACE_OBJECT_ID = new mongoose.Types.ObjectId(CONTROLLER_WORKSPACE_ID);

  const workspaceContext = {
    id: WORKSPACE_ID,
    tenantId: USER_ID,
    type: 'normal' as const,
    role: 'admin' as const,
    readOnly: false,
    globalWorkspaceId: WORKSPACE_ID,
  };

  async function seedController() {
    const existing = await Controller.findById(CONTROLLER_ID).lean();
    if (existing) return;
    await Controller.create({
      _id: CONTROLLER_ID,
      userId: USER_ID,
      tenantId: USER_ID,
      workspaceId: WORKSPACE_ID,
      name: 'ctrl',
      hostname: 'host',
      type: 'local',
      status: 'online',
      keyId: new mongoose.Types.ObjectId(),
      version: '1.0.0',
    });
    await WorkingDirectory.create({
      _id: CONTROLLER_WORKSPACE_ID,
      userId: USER_ID,
      tenantId: USER_ID,
      controllerId: CONTROLLER_ID,
      name: 'ws',
      path: '/workspace',
    });
  }

  async function createUserGroup(initNewWorktree?: boolean) {
    await seedController();
    return runWithWorkspace(workspaceContext, () =>
      workgroupService.createByUser(USER_ID, {
        name: '用户组',
        goal: '完成目标',
        controllerId: CONTROLLER_ID,
        acpServerType: 'opencode',
        controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        ...(initNewWorktree === undefined ? {} : { initNewWorktree }),
      }),
    );
  }

  it('T-WGT1: createByUser 贯通 worktreeMode（缺省 PER_MEMBER / initNewWorktree=false → NONE）', async () => {
    const defaultView = await createUserGroup();
    expect(defaultView.initNewWorktree).toBe(true);
    expect(defaultView.worktreeMode).toBe('PER_MEMBER');
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({ enableWorktree: true }),
    );
    const defaultGroup = await Workgroup.findById(defaultView.id).lean();
    expect(defaultGroup!.agentConfig.initNewWorktree).toBe(true);
    expect(defaultGroup!.worktreeMode).toBe('PER_MEMBER');

    await Promise.all([
      Workgroup.deleteMany({}),
      WorkgroupMember.deleteMany({}),
    ]);
    vi.mocked(sessionService.create).mockClear();

    const sharedView = await createUserGroup(false);
    expect(sharedView.initNewWorktree).toBe(false);
    expect(sharedView.worktreeMode).toBe('NONE');
    const lastCreateInput = vi.mocked(sessionService.create).mock.calls.at(-1)![1] as Record<
      string,
      unknown
    >;
    expect(lastCreateInput.enableWorktree).toBeUndefined();
    expect(lastCreateInput.existingWorktreePath).toBeUndefined();
    const sharedGroup = await Workgroup.findById(sharedView.id).lean();
    expect(sharedGroup!.agentConfig.initNewWorktree).toBe(false);
    expect(sharedGroup!.worktreeMode).toBe('NONE');
  });

  it('T-WGT2: MCP create() 缺省 worktreeMode=PER_MEMBER（不受用户入参影响）', async () => {
    const callerSessionId = await seedCallerSession();
    const created = await workgroupService.create(USER_ID, callerSessionId, {
      name: 'MCP 组',
      goal: 'ship it',
    });
    const group = await Workgroup.findById(created.workgroupId).lean();
    expect(group!.agentConfig.initNewWorktree).toBe(true);
    expect(group!.worktreeMode).toBe('PER_MEMBER');
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({ enableWorktree: true }),
    );
  });

  it('T-WGT3: WorkgroupView.initNewWorktree / WorkgroupMemberView.failReason 装配', async () => {
    const view = await createUserGroup(false);
    expect(view.initNewWorktree).toBe(false);

    const member = await WorkgroupMember.findOne({
      workgroupId: view.id,
      slug: ORCHESTRATOR_SLUG,
    }).lean();
    await WorkgroupMember.updateOne(
      { _id: member!._id },
      { $set: { state: 'FAILED', failReason: '成员会话意外结束（boom）' } },
    );

    const updated = await workgroupService.get(USER_ID, view.id);
    expect(updated!.initNewWorktree).toBe(false);
    expect(
      updated!.members.find((entry) => entry.slug === ORCHESTRATOR_SLUG)!.failReason,
    ).toBe('成员会话意外结束（boom）');

    const listed = await workgroupService.listViews(USER_ID);
    expect(listed.find((entry) => entry.id === view.id)!.initNewWorktree).toBe(false);
  });

  async function seedFailedMember(groupId: string) {
    const member = await WorkgroupMember.findOne({
      workgroupId: groupId,
      slug: ORCHESTRATOR_SLUG,
    }).lean();
    const sessionId = String(member!.sessionId);
    await Session.deleteOne({ _id: sessionId });
    await Session.create({
      _id: sessionId,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      workspaceId: WORKSPACE_ID,
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      workgroupInstanceId: groupId,
      workgroupMemberId: String(member!._id),
      status: 'connecting',
    });
    await WorkgroupMember.updateOne(
      { _id: member!._id },
      { $set: { state: 'FAILED', failReason: '成员会话意外结束（boom）' } },
    );
    return { memberId: String(member!._id), sessionId };
  }

  function captureResumeListener(): (event: {
    sessionId: string;
    status: string;
  }) => Promise<void> | void {
    vi.mocked(sessionService.onSessionStatus).mockClear();
    startWorkgroupSessionResumeHook();
    expect(sessionService.onSessionStatus).toHaveBeenCalledTimes(1);
    return vi.mocked(sessionService.onSessionStatus).mock.calls[0][0] as never;
  }

  it('T-WGR2/T-WGR3: 恢复钩子 CAS FAILED→ACTIVE 幂等、清 failReason、注入恢复提示', async () => {
    const view = await createUserGroup();
    const { sessionId } = await seedFailedMember(view.id);
    vi.mocked(sessionService.addMessage).mockClear();
    const listener = captureResumeListener();

    await listener({ sessionId, status: 'connecting' });
    const resumed = await WorkgroupMember.findOne({
      workgroupId: view.id,
      slug: ORCHESTRATOR_SLUG,
    }).lean();
    expect(resumed).toMatchObject({ state: 'ACTIVE', failReason: null });
    expect(String(resumed!.sessionId)).toBe(sessionId);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    const injected = vi.mocked(sessionService.addMessage).mock.calls[0][1] as {
      content: string;
    };
    expect(injected.content).toContain('会话曾中断');
    expect(injected.content).toContain('messages_unread');
    expect(injected.content).toContain('继续原任务');

    // 重复触发：CAS 未命中（已 ACTIVE）→ 零二次副作用（不再注入提示）
    vi.mocked(sessionService.addMessage).mockClear();
    await listener({ sessionId, status: 'connecting' });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(
      await WorkgroupMember.findOne({ workgroupId: view.id, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ state: 'ACTIVE', failReason: null });
  });

  it('T-WGR2b: 非 connecting 状态（控制器离线早退的 ended）不恢复成员', async () => {
    const view = await createUserGroup();
    const { sessionId } = await seedFailedMember(view.id);
    const listener = captureResumeListener();
    await Session.updateOne({ _id: sessionId }, { $set: { status: 'ended' } });
    vi.mocked(sessionService.addMessage).mockClear();

    for (const status of ['ended', 'removed', 'idling']) {
      if (status === 'idling') {
        // idling 是恢复成功的正常推进态，允许补投恢复提示（幂等：已 ACTIVE 不再注入）
        await listener({ sessionId, status });
        continue;
      }
      await listener({ sessionId, status });
    }

    expect(
      await WorkgroupMember.findOne({ workgroupId: view.id, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ state: 'FAILED' });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGR2c: 会话已终态（ended 早于 connecting CAS）→ 跳过恢复', async () => {
    const view = await createUserGroup();
    const { sessionId } = await seedFailedMember(view.id);
    // controller-api 先写 Session 状态再 publish：这里模拟 ended 已落库、connecting 事件迟到
    await Session.updateOne({ _id: sessionId }, { $set: { status: 'ended' } });
    const listener = captureResumeListener();
    vi.mocked(sessionService.addMessage).mockClear();

    await listener({ sessionId, status: 'connecting' });
    expect(
      await WorkgroupMember.findOne({ workgroupId: view.id, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ state: 'FAILED' });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGR2d: 工作组归档/软删 → 跳过恢复', async () => {
    const view = await createUserGroup();
    const { sessionId } = await seedFailedMember(view.id);
    const listener = captureResumeListener();
    vi.mocked(sessionService.addMessage).mockClear();

    await Workgroup.updateOne({ _id: view.id }, { $set: { status: 'ARCHIVED' } });
    await listener({ sessionId, status: 'connecting' });
    expect(
      await WorkgroupMember.findOne({ workgroupId: view.id, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ state: 'FAILED' });

    await Workgroup.updateOne(
      { _id: view.id },
      { $set: { status: 'ACTIVE', deletedAt: new Date() } },
    );
    await listener({ sessionId, status: 'connecting' });
    expect(
      await WorkgroupMember.findOne({ workgroupId: view.id, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ state: 'FAILED' });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGR2e: 成员归属不符 / sessionId 不匹配（旧会话）→ 跳过恢复', async () => {
    const view = await createUserGroup();
    const { memberId, sessionId } = await seedFailedMember(view.id);
    const listener = captureResumeListener();
    vi.mocked(sessionService.addMessage).mockClear();

    // 归属不符：成员行挂到另一工作组（会话仍带原工作组标记）
    const otherGroup = new mongoose.Types.ObjectId();
    await WorkgroupMember.updateOne({ _id: memberId }, { $set: { workgroupId: otherGroup } });
    await listener({ sessionId, status: 'connecting' });
    expect(
      await WorkgroupMember.findById(memberId).lean(),
    ).toMatchObject({ state: 'FAILED' });

    // sessionId 不匹配：成员行指向另一条会话（role_create 同 slug 重试后的旧会话）
    const otherSessionId = new mongoose.Types.ObjectId();
    await WorkgroupMember.updateOne(
      { _id: memberId },
      { $set: { workgroupId: view.id, sessionId: otherSessionId } },
    );
    await listener({ sessionId, status: 'connecting' });
    expect(
      await WorkgroupMember.findById(memberId).lean(),
    ).toMatchObject({ state: 'FAILED' });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGR2f: 恢复钩子与 ended 同步串行——两种顺序最终都收敛 FAILED', async () => {
    // 顺序 1：connecting（钩子 ACTIVE）→ ended（status-sync 回写 FAILED）
    const first = await createUserGroup();
    const firstSeed = await seedFailedMember(first.id);
    const listener = captureResumeListener();
    await listener({ sessionId: firstSeed.sessionId, status: 'connecting' });
    expect(
      await WorkgroupMember.findById(firstSeed.memberId).lean(),
    ).toMatchObject({ state: 'ACTIVE' });
    await workgroupMemberStatusSync({
      sessionId: firstSeed.sessionId,
      status: 'ended',
      error: 'ACP_RESUME_FAILED',
    });
    const failedAfterEnded = await WorkgroupMember.findById(firstSeed.memberId).lean();
    expect(failedAfterEnded).toMatchObject({ state: 'FAILED' });
    expect(failedAfterEnded!.failReason).toContain('ACP_RESUME_FAILED');

    // 顺序 2：ended 先落库并由 status-sync 处理 → connecting 迟到必须跳过
    const second = await createUserGroup();
    const secondSeed = await seedFailedMember(second.id);
    vi.mocked(sessionService.addMessage).mockClear();
    await Session.updateOne({ _id: secondSeed.sessionId }, { $set: { status: 'ended' } });
    await workgroupMemberStatusSync({
      sessionId: secondSeed.sessionId,
      status: 'ended',
      error: 'CONTROLLER_OFFLINE',
    });
    await listener({ sessionId: secondSeed.sessionId, status: 'connecting' });
    const failedAfterLateConnecting = await WorkgroupMember.findById(secondSeed.memberId).lean();
    expect(failedAfterLateConnecting).toMatchObject({ state: 'FAILED' });
    expect(failedAfterLateConnecting!.failReason).toBeTruthy();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGR4: 恢复提示注入失败不影响回调（fire-and-forget 仅告警）', async () => {
    const view = await createUserGroup();
    const { sessionId } = await seedFailedMember(view.id);
    vi.mocked(sessionService.addMessage).mockClear();
    const listener = captureResumeListener();
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('inject failed'));

    await expect(listener({ sessionId, status: 'connecting' })).resolves.toBeUndefined();
    expect(
      await WorkgroupMember.findOne({ workgroupId: view.id, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ state: 'ACTIVE', failReason: null });
  });

  it('T-WGR2: 非工作组成员会话忽略恢复事件（零副作用）', async () => {
    const listener = captureResumeListener();
    const plainSessionId = new mongoose.Types.ObjectId();
    await Session.create({
      _id: plainSessionId,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      workspaceId: WORKSPACE_ID,
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      status: 'connecting',
    });
    await listener({ sessionId: String(plainSessionId), status: 'connecting' });
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });
});

describe('Workgroup Worktree 三态与成员覆盖（T-WGWTM7~12）', () => {
  const workspaceContext = {
    id: WORKSPACE_ID,
    tenantId: USER_ID,
    type: 'normal' as const,
    role: 'admin' as const,
    readOnly: false,
    globalWorkspaceId: WORKSPACE_ID,
  };

  async function seedController() {
    const existing = await Controller.findById(CONTROLLER_ID).lean();
    if (existing) return;
    await Controller.create({
      _id: CONTROLLER_ID,
      userId: USER_ID,
      tenantId: USER_ID,
      workspaceId: WORKSPACE_ID,
      name: 'ctrl',
      hostname: 'host',
      type: 'local',
      status: 'online',
      keyId: new mongoose.Types.ObjectId(),
      version: '2.0.0',
      worktreeDir: '~/.zag/worktrees',
      homeDir: '/home/fake',
    });
    await WorkingDirectory.create({
      _id: CONTROLLER_WORKSPACE_ID,
      userId: USER_ID,
      tenantId: USER_ID,
      controllerId: CONTROLLER_ID,
      name: 'ws',
      path: '/home/fake/project',
    });
  }

  function addCommands() {
    return provisionState.commands.filter((command) => command.type === 'git:worktree:add');
  }

  async function createUserGroup(
    input: { worktreeMode?: 'NONE' | 'GROUP_SHARED' | 'PER_MEMBER'; initNewWorktree?: boolean } = {},
  ) {
    await seedController();
    return runWithWorkspace(workspaceContext, () =>
      workgroupService.createByUser(USER_ID, {
        name: 'Alpha',
        goal: '完成目标',
        controllerId: CONTROLLER_ID,
        acpServerType: 'opencode',
        controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        ...input,
      }),
    );
  }

  it('T-WGWTM7: 三态建组——NONE 不建、GROUP_SHARED 恰一份、PER_MEMBER 沿用独立副本', async () => {
    const none = await createUserGroup({ worktreeMode: 'NONE' });
    expect(none.worktreeMode).toBe('NONE');
    expect(none.initNewWorktree).toBe(false);
    expect(addCommands()).toHaveLength(0);
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.not.objectContaining({ enableWorktree: true }),
    );

    await Promise.all([Workgroup.deleteMany({}), WorkgroupMember.deleteMany({})]);
    provisionState.commands.length = 0;
    vi.mocked(sessionService.create).mockClear();

    const shared = await createUserGroup({ worktreeMode: 'GROUP_SHARED' });
    expect(shared.worktreeMode).toBe('GROUP_SHARED');
    expect(shared.initNewWorktree).toBe(false);
    expect(shared.worktreePath).toMatch(/Alpha\/group-shared-[a-f0-9]{8}$/);
    expect(addCommands()).toHaveLength(1);
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({ existingWorktreePath: shared.worktreePath }),
    );

    await Promise.all([Workgroup.deleteMany({}), WorkgroupMember.deleteMany({})]);
    provisionState.commands.length = 0;
    vi.mocked(sessionService.create).mockClear();

    const perMember = await createUserGroup({ worktreeMode: 'PER_MEMBER' });
    expect(perMember.worktreeMode).toBe('PER_MEMBER');
    expect(perMember.initNewWorktree).toBe(true);
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({ enableWorktree: true }),
    );
  });

  it('T-WGWTM8: GROUP_SHARED 编排者与 INHERIT 成员复用组副本且 branch=null', async () => {
    const view = await createUserGroup({ worktreeMode: 'GROUP_SHARED' });
    const groupPath = view.worktreePath!;
    expect(addCommands()).toHaveLength(1);

    const orchestrator = await WorkgroupMember.findOne({
      workgroupId: view.id,
      slug: ORCHESTRATOR_SLUG,
    }).lean();
    expect(orchestrator).toMatchObject({
      worktreeScope: 'GROUP_SHARED',
      worktreePath: groupPath,
      worktreeBranch: null,
    });

    vi.mocked(sessionService.create).mockClear();
    const created = await runWithWorkspace(workspaceContext, () =>
      workgroupService.createMember(USER_ID, view.id, {
        slug: 'shared-inherit',
        subject: '共享成员',
        initialPrompt: '实现',
        worktreeMode: 'INHERIT',
      }),
    );
    expect(created).toMatchObject({ worktreeMode: 'INHERIT', worktreeScope: 'GROUP_SHARED' });
    // 不新增组级副本
    expect(addCommands()).toHaveLength(1);
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({ existingWorktreePath: groupPath }),
    );
    const member = await WorkgroupMember.findOne({
      workgroupId: view.id,
      slug: 'shared-inherit',
    }).lean();
    expect(member).toMatchObject({
      worktreeScope: 'GROUP_SHARED',
      worktreePath: groupPath,
      worktreeBranch: null,
    });
  });

  it('T-WGWTM9: 成员覆盖矩阵——ISOLATED 额外建、WORKSPACE 不建，非法值零副作用', async () => {
    const sharedView = await createUserGroup({ worktreeMode: 'GROUP_SHARED' });
    vi.mocked(sessionService.create).mockClear();

    vi.mocked(sessionService.create).mockResolvedValueOnce({
      id: '507f1f77bcf86cd7994390a2',
      worktreePath: '/home/fake/.zag/worktrees/ws/shared-isolated-abcd1234',
      worktreeBranch: 'ws/Alpha/shared-isolated-abcd1234',
    } as never);
    const isolated = await runWithWorkspace(workspaceContext, () =>
      workgroupService.createMember(USER_ID, sharedView.id, {
        slug: 'shared-isolated',
        subject: '独立成员',
        initialPrompt: '实现',
        worktreeMode: 'ISOLATED',
      }),
    );
    expect(isolated.worktreeScope).toBe('MEMBER_ISOLATED');
    // 组副本仅 1 份；成员独立副本由会话创建链路（enableWorktree）负责
    expect(addCommands()).toHaveLength(1);
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.objectContaining({
        enableWorktree: true,
        worktreeBranchSuffix: 'Alpha/shared-isolated',
      }),
    );
    const isolatedRow = await WorkgroupMember.findOne({
      workgroupId: sharedView.id,
      slug: 'shared-isolated',
    }).lean();
    expect(isolatedRow?.worktreePath).toContain('shared-isolated');
    expect(isolatedRow?.worktreeBranch).toBeTruthy();

    const workspaceMember = await runWithWorkspace(workspaceContext, () =>
      workgroupService.createMember(USER_ID, sharedView.id, {
        slug: 'shared-workspace',
        subject: '工作区成员',
        initialPrompt: '实现',
        worktreeMode: 'WORKSPACE',
      }),
    );
    expect(workspaceMember.worktreeScope).toBeNull();
    expect(addCommands()).toHaveLength(1);
    expect(sessionService.create).toHaveBeenLastCalledWith(
      USER_ID,
      expect.not.objectContaining({ enableWorktree: true }),
    );
    const workspaceRow = await WorkgroupMember.findOne({
      workgroupId: sharedView.id,
      slug: 'shared-workspace',
    }).lean();
    expect(workspaceRow).toMatchObject({ worktreePath: null, worktreeBranch: null });

    await expect(
      runWithWorkspace(workspaceContext, () =>
        workgroupService.createMember(USER_ID, sharedView.id, {
          slug: 'invalid',
          subject: '非法',
          initialPrompt: '实现',
          worktreeMode: 'SHARED',
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(
      await WorkgroupMember.findOne({ workgroupId: sharedView.id, slug: 'invalid' }).lean(),
    ).toBeNull();
  });

  it('T-WGWTM10: 跨模式重试防孤儿——已有独立副本时切 WORKSPACE 拒绝且零副作用', async () => {
    const view = await createUserGroup({ worktreeMode: 'PER_MEMBER' });
    const existing = await WorkgroupMember.create({
      userId: USER_ID,
      workgroupId: view.id,
      slug: 'orphan',
      kind: 'MEMBER',
      subject: '旧成员',
      initialPrompt: '实现',
      state: 'FAILED',
      failReason: 'boom',
      worktreeMode: 'ISOLATED',
      worktreeScope: 'MEMBER_ISOLATED',
      worktreePath: '/home/fake/.zag/worktrees/ws/orphan-abcd1234',
      worktreeBranch: 'ws/Alpha/orphan-abcd1234',
    });

    await expect(
      runWithWorkspace(workspaceContext, () =>
        workgroupService.createMember(USER_ID, view.id, {
          slug: 'orphan',
          subject: '旧成员',
          initialPrompt: '实现',
          worktreeMode: 'WORKSPACE',
        }),
      ),
    ).rejects.toThrow(/请先销毁该成员的独立 Worktree/);

    const unchanged = await WorkgroupMember.findById(existing._id).lean();
    expect(unchanged).toMatchObject({
      state: 'FAILED',
      worktreeScope: 'MEMBER_ISOLATED',
      worktreePath: '/home/fake/.zag/worktrees/ws/orphan-abcd1234',
    });

    // 同 scope 重试允许
    await runWithWorkspace(workspaceContext, () =>
      workgroupService.createMember(USER_ID, view.id, {
        slug: 'orphan',
        subject: '旧成员',
        initialPrompt: '实现',
        worktreeMode: 'ISOLATED',
      }),
    );
    const retried = await WorkgroupMember.findById(existing._id).lean();
    expect(retried?.state).toBe('ACTIVE');
  });

  it('T-WGWTM11: 组副本 REMOVED 后创建 GROUP_SHARED 成员 → INVALID_STATE', async () => {
    const view = await createUserGroup({ worktreeMode: 'GROUP_SHARED' });
    await Workgroup.updateOne(
      { _id: view.id },
      { $set: { worktreeCleanupState: 'REMOVED', worktreeRemovedAt: new Date() } },
    );
    vi.mocked(sessionService.create).mockClear();
    await expect(
      runWithWorkspace(workspaceContext, () =>
        workgroupService.createMember(USER_ID, view.id, {
          slug: 'after-removed',
          subject: '晚到成员',
          initialPrompt: '实现',
          worktreeMode: 'INHERIT',
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('T-WGWTM12: 归档收敛成员态并组优先清理共享副本', async () => {
    const view = await createUserGroup({ worktreeMode: 'GROUP_SHARED' });
    const groupPath = view.worktreePath!;
    provisionState.commands.length = 0;

    const archived = await runWithWorkspace(workspaceContext, () =>
      workgroupService.archive(USER_ID, view.id, { destroyWorktrees: true }),
    );
    expect(archived.status).toBe('ARCHIVED');
    const members = await WorkgroupMember.find({
      workgroupId: view.id,
      kind: { $ne: 'HUMAN' },
    }).lean();
    expect(members.every((member) => member.state === 'DESTROYED')).toBe(true);

    const group = await Workgroup.findById(view.id).lean();
    expect(group).toMatchObject({ worktreeCleanupState: 'REMOVED' });
    expect(group?.worktreeRemovedAt).toBeInstanceOf(Date);
    const removeCommands = provisionState.commands.filter(
      (command) => command.type === 'git:worktree:remove',
    );
    expect(removeCommands).toHaveLength(1);
    expect(removeCommands[0]).toMatchObject({ worktreePath: groupPath, force: true });
  });
});

describe('Workgroup 运行态与停滞催促闭环（T-WGID13~18 / T-WGMR6）', () => {
  const CONTROLLER_OBJECT_ID = new mongoose.Types.ObjectId(CONTROLLER_ID);
  const CONTROLLER_WORKSPACE_OBJECT_ID = new mongoose.Types.ObjectId(CONTROLLER_WORKSPACE_ID);
  const TENANT_OBJECT_ID = new mongoose.Types.ObjectId(USER_ID);

  async function seedSessionRow(status = 'idling', statusSeq = 1): Promise<string> {
    const _id = new mongoose.Types.ObjectId();
    await Session.create({
      _id,
      userId: USER_ID,
      tenantId: TENANT_OBJECT_ID,
      controllerId: CONTROLLER_OBJECT_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      workspaceId: WORKSPACE_ID,
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      status: status as never,
      statusSeq,
    });
    return String(_id);
  }

  async function seedGroup(name = 'Alpha') {
    return Workgroup.create({
      userId: USER_ID,
      tenantId: TENANT_OBJECT_ID,
      workspaceId: WORKSPACE_ID,
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      controllerId: CONTROLLER_OBJECT_ID,
      name,
      goal: 'ship it',
      agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
      status: 'ACTIVE',
    });
  }

  async function seedMemberRow(input: {
    workgroupId: mongoose.Types.ObjectId;
    slug: string;
    kind: 'ORCHESTRATOR' | 'MEMBER' | 'HUMAN';
    state?: 'CREATING' | 'ACTIVE' | 'DESTROYED' | 'FAILED';
    sessionId?: string | null;
    idleActionCount?: number;
    idleActionAt?: Date | null;
    statusUpdatedAt?: Date | null;
  }) {
    return WorkgroupMember.create({
      userId: USER_ID,
      tenantId: TENANT_OBJECT_ID,
      workgroupId: input.workgroupId,
      slug: input.slug,
      kind: input.kind,
      subject: input.slug,
      state: input.state ?? 'ACTIVE',
      sessionId: input.sessionId ?? null,
      idleActionCount: input.idleActionCount ?? 0,
      idleActionAt: input.idleActionAt ?? null,
      statusUpdatedAt: input.statusUpdatedAt ?? null,
    });
  }

  async function seedFixture() {
    const group = await seedGroup();
    const orchestratorSessionId = await seedSessionRow('idling');
    const devSessionId = await seedSessionRow('idling');
    const orchestrator = await seedMemberRow({
      workgroupId: group._id,
      slug: ORCHESTRATOR_SLUG,
      kind: 'ORCHESTRATOR',
      sessionId: orchestratorSessionId,
    });
    const human = await seedMemberRow({
      workgroupId: group._id,
      slug: 'human',
      kind: 'HUMAN',
    });
    const dev = await seedMemberRow({
      workgroupId: group._id,
      slug: 'dev',
      kind: 'MEMBER',
      sessionId: devSessionId,
    });
    // nudge 的会话/工作组一致性校验（P2.6）：夹具补齐真实会话打标。
    await Session.updateOne(
      { _id: orchestratorSessionId },
      {
        $set: {
          workgroupInstanceId: group._id,
          workgroupMemberId: orchestrator._id,
        },
      },
    );
    await Session.updateOne(
      { _id: devSessionId },
      { $set: { workgroupInstanceId: group._id, workgroupMemberId: dev._id } },
    );
    return {
      group,
      orchestrator,
      human,
      dev,
      devSessionId,
      orchestratorSessionId,
    };
  }

  it('T-WGID13: updateStatus / sendMessage / nudge / 恢复钩子四入口复位，dispatchMessage 不复位', async () => {
    const f = await seedFixture();

    // ① 成员自报
    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { idleActionCount: 2, idleActionAt: new Date() } },
    );
    await workgroupService.updateStatus(String(f.group._id), 'dev', {
      subject: '完成',
      description: '已完成',
    });
    expect(await WorkgroupMember.findById(f.dev._id).lean()).toMatchObject({
      idleActionCount: 0,
      idleActionAt: null,
    });

    // ② 成员发群消息
    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { idleActionCount: 2, idleActionAt: new Date() } },
    );
    await workgroupService.sendMessage(USER_ID, String(f.group._id), 'dev', {
      slug: 'dev-report',
      subject: '汇报',
      description: '完成',
      body: 'done',
    });
    expect(await WorkgroupMember.findById(f.dev._id).lean()).toMatchObject({
      idleActionCount: 0,
      idleActionAt: null,
    });

    // ③ 人工催促
    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { idleActionCount: 2, idleActionAt: new Date() } },
    );
    await workgroupService.nudgeMember(USER_ID, String(f.group._id), String(f.dev._id));
    expect(await WorkgroupMember.findById(f.dev._id).lean()).toMatchObject({
      idleActionCount: 0,
      idleActionAt: null,
    });

    // ④ 恢复钩子（FAILED → ACTIVE）
    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { state: 'FAILED', idleActionCount: 2, idleActionAt: new Date() } },
    );
    await Session.updateOne(
      { _id: f.devSessionId },
      {
        $set: {
          workgroupInstanceId: f.group._id,
          workgroupMemberId: f.dev._id,
          status: 'idling',
        },
      },
    );
    vi.mocked(sessionService.onSessionStatus).mockClear();
    startWorkgroupSessionResumeHook();
    const listener = vi.mocked(sessionService.onSessionStatus).mock.calls[0][0] as never as (
      event: { sessionId: string; status: string },
    ) => Promise<void>;
    await listener({ sessionId: f.devSessionId, status: 'connecting' });
    expect(await WorkgroupMember.findById(f.dev._id).lean()).toMatchObject({
      state: 'ACTIVE',
      idleActionCount: 0,
      idleActionAt: null,
    });

    // dispatchMessage（编排者/他人发消息给成员）不复位接收者
    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { idleActionCount: 2, idleActionAt: new Date() } },
    );
    await workgroupService.sendMessage(USER_ID, String(f.group._id), ORCHESTRATOR_SLUG, {
      slug: 'orch-ping',
      subject: '请继续',
      description: '继续',
      body: 'continue',
      receivers: ['dev'],
    });
    // 等待 fire-and-forget 调度落定
    await vi.waitFor(() => {
      expect(sessionService.addMessage).toHaveBeenCalledWith(
        f.devSessionId,
        expect.objectContaining({ content: expect.stringContaining('继续') }),
      );
    });
    expect(await WorkgroupMember.findById(f.dev._id).lean()).toMatchObject({
      idleActionCount: 2,
    });
  });

  it('T-WGID14: nudgeMember 成功链路（落 @人类 消息 + 直接注入 + 复位；不 cancel；unreadForHuman=false）', async () => {
    const f = await seedFixture();
    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { idleActionCount: 2, idleActionAt: new Date() } },
    );
    vi.mocked(sessionService.addMessage).mockClear();
    vi.mocked(sessionService.cancelGeneration).mockClear();

    const message = await workgroupService.nudgeMember(
      USER_ID,
      String(f.group._id),
      String(f.dev._id),
      '请继续\n补充   测试',
    );
    expect(message).toMatchObject({
      sender: 'human',
      receivers: ['dev'],
      unreadForHuman: false,
    });
    // P2.5：subject/description/body 与备注同源单行化，换行不进入消息元数据。
    expect(message.subject).toBe('请继续 补充 测试');
    expect(message.description).toBe('请继续 补充 测试');
    expect(message.subject).not.toContain('\n');
    expect(message.description).not.toContain('\n');
    expect(message.subject).toContain('请继续 补充 测试');
    expect(sessionService.addMessage).toHaveBeenCalledWith(
      f.devSessionId,
      expect.objectContaining({
        direction: 'input',
        type: 'text',
        content: expect.stringContaining('请继续 补充 测试'),
      }),
    );
    expect(sessionService.cancelGeneration).not.toHaveBeenCalled();

    const stored = await WorkgroupMessage.findById(message.id).lean();
    expect(stored).toMatchObject({ senderSlug: 'human', receiverSlugs: ['dev'] });
    expect(await WorkgroupMember.findById(f.dev._id).lean()).toMatchObject({
      idleActionCount: 0,
      idleActionAt: null,
    });
  });

  it('T-WGID15: nudgeMember 拒绝矩阵（零副作用）', async () => {
    const f = await seedFixture();
    const other = await seedFixture();
    await Session.updateOne({ _id: f.devSessionId }, { $set: { status: 'running' } });
    const messageCount = await WorkgroupMessage.countDocuments({});

    await expect(
      workgroupService.nudgeMember(USER_ID, String(f.group._id), String(f.dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: '成员不在空闲态，无法催促' });

    await expect(
      workgroupService.nudgeMember(USER_ID, String(f.group._id), String(f.human._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    await expect(
      workgroupService.nudgeMember(USER_ID, String(f.group._id), String(other.dev._id)),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const longNote = 'x'.repeat(501);
    await Session.updateOne({ _id: f.devSessionId }, { $set: { status: 'idling' } });
    await expect(
      workgroupService.nudgeMember(USER_ID, String(f.group._id), String(f.dev._id), longNote),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    // P2.6：会话与工作组不一致（脏数据）拒绝注入。
    await Session.updateOne(
      { _id: f.devSessionId },
      { $set: { workgroupInstanceId: other.group._id } },
    );
    await expect(
      workgroupService.nudgeMember(USER_ID, String(f.group._id), String(f.dev._id)),
    ).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '成员会话与工作组不一致，无法催促',
    });
    await Session.updateOne(
      { _id: f.devSessionId },
      { $set: { workgroupInstanceId: f.group._id } },
    );

    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { state: 'FAILED' } },
    );
    await expect(
      workgroupService.nudgeMember(USER_ID, String(f.group._id), String(f.dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    await Workgroup.updateOne(
      { _id: f.group._id },
      { $set: { status: 'ARCHIVED', archivedAt: new Date() } },
    );
    await WorkgroupMember.updateOne({ _id: f.dev._id }, { $set: { state: 'ACTIVE' } });
    await expect(
      workgroupService.nudgeMember(USER_ID, String(f.group._id), String(f.dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    expect(await WorkgroupMessage.countDocuments({})).toBe(messageCount);
  });

  it('T-WGID16: get/listViews 按 opting 装配运行态，未请求时零额外查询，listViews 无 N+1', async () => {
    const f = await seedFixture();
    const second = await seedGroup('Beta');
    await seedMemberRow({
      workgroupId: second._id,
      slug: 'dev',
      kind: 'MEMBER',
    });
    await AcpMessage.collection.insertOne({
      sessionId: new mongoose.Types.ObjectId(f.devSessionId),
      direction: 'input',
      type: 'text',
      content: 'hi',
      createdAt: new Date('2026-12-12T08:00:00.000Z'),
      updatedAt: new Date('2026-12-12T08:00:00.000Z'),
    });

    const sessionFind = vi.spyOn(Session, 'find');
    const aggregate = vi.spyOn(AcpMessage, 'aggregate');

    const basic = await workgroupService.get(USER_ID, String(f.group._id));
    expect(basic!.members.find((member) => member.slug === 'dev')).toMatchObject({
      sessionStatus: null,
      lastSessionActivityAt: null,
      idleStalled: false,
      idleActionCount: 0,
    });
    expect(sessionFind).not.toHaveBeenCalled();
    expect(aggregate).not.toHaveBeenCalled();

    const detailed = await workgroupService.get(USER_ID, String(f.group._id), {
      withRuntime: true,
    });
    expect(detailed!.members.find((member) => member.slug === 'dev')).toMatchObject({
      sessionStatus: 'idling',
      lastSessionActivityAt: '2026-12-12T08:00:00.000Z',
      idleStalled: false,
    });
    expect(sessionFind).toHaveBeenCalledTimes(1);
    expect(aggregate).toHaveBeenCalledTimes(1);

    sessionFind.mockClear();
    aggregate.mockClear();
    const views = await workgroupService.listViews(USER_ID, undefined, { withRuntime: true });
    expect(views.map((view) => view.name).sort()).toEqual(['Alpha', 'Beta']);
    expect(sessionFind).toHaveBeenCalledTimes(1);
    expect(aggregate).toHaveBeenCalledTimes(1);

    sessionFind.mockRestore();
    aggregate.mockRestore();
  });

  it('T-WGID17: listMemberRuntime 强制装配且含 HUMAN 空值/异常成员', async () => {
    const f = await seedFixture();
    await WorkgroupMember.updateOne({ _id: f.dev._id }, { $set: { state: 'DESTROYED' } });
    const members = await workgroupService.listMemberRuntime(String(f.group._id));
    expect(members.map((member) => member.slug).sort()).toEqual(['dev', 'human', 'orchestrator']);
    const human = members.find((member) => member.slug === 'human')!;
    expect(human).toMatchObject({
      sessionStatus: null,
      lastSessionActivityAt: null,
      idleActionCount: 0,
      idleStalled: false,
    });
    expect(members.find((member) => member.slug === 'dev')).toMatchObject({
      state: 'DESTROYED',
      sessionStatus: 'idling',
    });
  });

  it('T-WGID18: idleStalled 由计数 2 + 会话 idling 派生；running 时为 false', async () => {
    const f = await seedFixture();
    await WorkgroupMember.updateOne(
      { _id: f.dev._id },
      { $set: { idleActionCount: 2, idleActionAt: new Date() } },
    );
    let view = await workgroupService.get(USER_ID, String(f.group._id), { withRuntime: true });
    expect(view!.members.find((member) => member.slug === 'dev')!.idleStalled).toBe(true);

    await Session.updateOne({ _id: f.devSessionId }, { $set: { status: 'running' } });
    view = await workgroupService.get(USER_ID, String(f.group._id), { withRuntime: true });
    expect(view!.members.find((member) => member.slug === 'dev')!.idleStalled).toBe(false);
  });
});

describe('Workgroup 前端交互与兜底（T-WGFB1~7）', () => {
  const workspaceContext = {
    id: WORKSPACE_ID,
    tenantId: USER_ID,
    type: 'normal' as const,
    role: 'admin' as const,
    readOnly: false,
    globalWorkspaceId: WORKSPACE_ID,
  };

  async function seedController() {
    const existing = await Controller.findById(CONTROLLER_ID).lean();
    if (existing) return;
    await Controller.create({
      _id: CONTROLLER_ID,
      userId: USER_ID,
      tenantId: USER_ID,
      workspaceId: WORKSPACE_ID,
      name: 'ctrl',
      hostname: 'host',
      type: 'local',
      status: 'online',
      keyId: new mongoose.Types.ObjectId(),
      version: '2.0.0',
      worktreeDir: '~/.zag/worktrees',
      homeDir: '/home/fake',
    });
    await WorkingDirectory.create({
      _id: CONTROLLER_WORKSPACE_ID,
      userId: USER_ID,
      tenantId: USER_ID,
      controllerId: CONTROLLER_ID,
      name: 'ws',
      path: '/home/fake/project',
    });
  }

  async function createUserGroup(
    input: { worktreeMode?: 'NONE' | 'GROUP_SHARED' | 'PER_MEMBER'; goal?: string } = {},
  ) {
    await seedController();
    return runWithWorkspace(workspaceContext, () =>
      workgroupService.createByUser(USER_ID, {
        name: 'Alpha',
        goal: input.goal ?? '完成目标',
        controllerId: CONTROLLER_ID,
        acpServerType: 'opencode',
        controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        modeId: 'build',
        modelId: 'mimo',
        ...(input.worktreeMode ? { worktreeMode: input.worktreeMode } : {}),
      }),
    );
  }

  async function createMember(groupId: string, slug = 'dev') {
    await workgroupService.createMember(USER_ID, groupId, {
      slug,
      subject: slug,
      initialPrompt: '实现',
    });
    return (await WorkgroupMember.findOne({ workgroupId: groupId, slug }).lean())!;
  }

  async function setFailed(
    groupId: string,
    slug: string,
    extra: Record<string, unknown> = {},
  ) {
    await WorkgroupMember.updateOne(
      { workgroupId: groupId, slug },
      { $set: { state: 'FAILED', failReason: 'start failed', ...extra } },
    );
    return (await WorkgroupMember.findOne({ workgroupId: groupId, slug }).lean())!;
  }

  it('T-WGFB1: goal / initial_prompt 32000 边界，短文本仍 2000', async () => {
    const goal = 'a'.repeat(WORKGROUP_GOAL_MAX_LENGTH);
    const created = await createGroup('LongGoal', goal);
    const group = await Workgroup.findById(created.workgroupId).lean();
    expect(group?.goal).toHaveLength(WORKGROUP_GOAL_MAX_LENGTH);

    await expect(
      createGroup('TooLongGoal', 'a'.repeat(WORKGROUP_GOAL_MAX_LENGTH + 1)),
    ).rejects.toThrow(/32000/);
    expect(await Workgroup.countDocuments({ name: 'TooLongGoal' })).toBe(0);

    const prompt = 'b'.repeat(MEMBER_INITIAL_PROMPT_MAX_LENGTH);
    await workgroupService.createMember(USER_ID, created.workgroupId, {
      slug: 'big',
      subject: 'big',
      initialPrompt: prompt,
    });
    const big = await WorkgroupMember.findOne({
      workgroupId: created.workgroupId,
      slug: 'big',
    }).lean();
    expect(big?.initialPrompt).toHaveLength(MEMBER_INITIAL_PROMPT_MAX_LENGTH);

    await expect(
      workgroupService.createMember(USER_ID, created.workgroupId, {
        slug: 'toobig',
        subject: 'toobig',
        initialPrompt: `${prompt}x`,
      }),
    ).rejects.toThrow(/32000/);
    expect(
      await WorkgroupMember.findOne({ workgroupId: created.workgroupId, slug: 'toobig' }).lean(),
    ).toBeNull();

    // 短文本上限不变：status_update.description 仍 2000
    await expect(
      workgroupService.updateStatus(created.workgroupId, ORCHESTRATOR_SLUG, {
        subject: 's',
        description: 'c'.repeat(2001),
      }),
    ).rejects.toThrow(/2000/);
  });

  it('T-WGFB2: normalizeGroupAgentConfig 归一矩阵与读模型双归一', async () => {
    expect(WORKGROUP_GOAL_MAX_LENGTH).toBe(32000);
    expect(MEMBER_INITIAL_PROMPT_MAX_LENGTH).toBe(32000);
    expect(normalizeGroupAgentConfig(undefined)).toBeNull();
    expect(normalizeGroupAgentConfig(null)).toBeNull();
    expect(normalizeGroupAgentConfig({})).toBeNull();
    expect(normalizeGroupAgentConfig({ acpServerType: '' })).toBeNull();
    expect(normalizeGroupAgentConfig({ acpServerType: 'opencode' })).toEqual({
      acpServerType: 'opencode',
      modeId: '',
      modelId: '',
    });
    expect(
      normalizeGroupAgentConfig({ acpServerType: 'kimi_code', modeId: 1, modelId: null }),
    ).toEqual({ acpServerType: 'kimi_code', modeId: '', modelId: '' });

    const { workgroupId } = await createGroup();
    const objectId = new mongoose.Types.ObjectId(workgroupId);
    await Workgroup.collection.updateOne({ _id: objectId }, { $set: { agentConfig: {} } });
    await Workgroup.collection.updateOne({ _id: objectId }, { $unset: { goal: 1 } });

    const view = await workgroupService.get(USER_ID, workgroupId);
    expect(view?.goal).toBe('');
    expect(view?.agentConfig).toBeNull();
  });

  it('T-WGFB3: 项目工作区摘要按 withEnvironment 惰性 join 且缺失降级 null', async () => {
    const view = await createUserGroup({ worktreeMode: 'NONE' });

    const workspaceFind = vi.spyOn(WorkingDirectory, 'find');
    const controllerFind = vi.spyOn(Controller, 'find');
    try {
      const plain = await workgroupService.get(USER_ID, view.id);
      expect(plain?.projectWorkspace).toBeNull();
      expect(workspaceFind).not.toHaveBeenCalled();
      expect(controllerFind).not.toHaveBeenCalled();

      const withEnvironment = await workgroupService.get(USER_ID, view.id, {
        withEnvironment: true,
      });
      expect(withEnvironment?.projectWorkspace).toEqual({
        id: CONTROLLER_WORKSPACE_ID,
        name: 'ws',
        path: '/home/fake/project',
        controllerName: 'ctrl',
      });
      expect(workspaceFind).toHaveBeenCalledTimes(1);
      expect(controllerFind).toHaveBeenCalledTimes(1);

      // 工作区行缺失 → null（控制器行仍在）
      await WorkingDirectory.deleteOne({ _id: CONTROLLER_WORKSPACE_ID });
      const withoutWorkspace = await workgroupService.get(USER_ID, view.id, {
        withEnvironment: true,
      });
      expect(withoutWorkspace?.projectWorkspace).toBeNull();

      // 恢复工作区行、仅控制器缺失 → 返回摘要但 controllerName=null
      await WorkingDirectory.create({
        _id: CONTROLLER_WORKSPACE_ID,
        userId: USER_ID,
        tenantId: USER_ID,
        controllerId: CONTROLLER_ID,
        name: 'ws',
        path: '/home/fake/project',
      });
      await Controller.deleteOne({ _id: CONTROLLER_ID });
      const withoutController = await workgroupService.get(USER_ID, view.id, {
        withEnvironment: true,
      });
      expect(withoutController?.projectWorkspace).toEqual({
        id: CONTROLLER_WORKSPACE_ID,
        name: 'ws',
        path: '/home/fake/project',
        controllerName: null,
      });

      // 控制器不匹配（组 controllerId 指向其它控制器）→ null
      await Workgroup.updateOne(
        { _id: view.id },
        { $set: { controllerId: new mongoose.Types.ObjectId() } },
      );
      const mismatched = await workgroupService.get(USER_ID, view.id, {
        withEnvironment: true,
      });
      expect(mismatched?.projectWorkspace).toBeNull();
    } finally {
      workspaceFind.mockRestore();
      controllerFind.mockRestore();
    }
  });

  it('T-WGFB4: 建组失败补偿清理全部从属行与组行', async () => {
    const createSpy = vi
      .spyOn(WorkgroupMember, 'create')
      .mockRejectedValueOnce(new Error('member create failed') as never);
    try {
      await expect(createUserGroup({ worktreeMode: 'NONE' })).rejects.toMatchObject({
        code: 'WORKGROUP_CREATE_FAILED',
      });
    } finally {
      createSpy.mockRestore();
    }
    expect(await Workgroup.countDocuments({})).toBe(0);
    expect(await WorkgroupMember.countDocuments({})).toBe(0);
    expect(await WorkgroupMessage.countDocuments({})).toBe(0);
    expect(await WorkgroupMessageRead.countDocuments({})).toBe(0);
  });

  it('T-WGFB4: GROUP_SHARED 组级副本在补偿时 best-effort 回滚', async () => {
    provisionState.commands.length = 0;
    vi.mocked(sessionService.create).mockRejectedValueOnce(new Error('start failed'));
    await expect(createUserGroup({ worktreeMode: 'GROUP_SHARED' })).rejects.toMatchObject({
      code: 'WORKGROUP_CREATE_FAILED',
    });

    expect(await Workgroup.countDocuments({})).toBe(0);
    expect(await WorkgroupMember.countDocuments({})).toBe(0);
    const add = provisionState.commands.filter((command) => command.type === 'git:worktree:add');
    const remove = provisionState.commands.filter(
      (command) => command.type === 'git:worktree:remove',
    );
    expect(add).toHaveLength(1);
    expect(remove).toHaveLength(1);
    expect(String(remove[0].worktreePath)).toContain('group-shared');
  });

  it('T-WGFB4: PER_MEMBER 编排者独立副本在补偿时 best-effort 回滚', async () => {
    provisionState.commands.length = 0;
    const sessionId = new mongoose.Types.ObjectId().toString();
    const worktreePath = '/home/fake/.zag/worktrees/ws/Alpha/orchestrator-abcd1234';
    vi.mocked(sessionService.create).mockImplementationOnce(async (_userId, input) => {
      await Session.create({
        _id: sessionId,
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        controllerName: 'ctrl',
        acpServerType: 'opencode',
        workspaceId: WORKSPACE_ID,
        controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        status: 'creating',
        workgroupInstanceId: (input as { workgroupInstanceId?: string }).workgroupInstanceId,
        workgroupMemberId: (input as { workgroupMemberId?: string }).workgroupMemberId,
        worktreePath,
        worktreeBranch: 'ws/Alpha/orchestrator-abcd1234',
      });
      return {
        id: sessionId,
        worktreePath,
        worktreeBranch: 'ws/Alpha/orchestrator-abcd1234',
      } as never;
    });
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('prompt failed'));

    await expect(createUserGroup({ worktreeMode: 'PER_MEMBER' })).rejects.toThrow(/prompt failed/);
    expect(await Workgroup.countDocuments({})).toBe(0);
    expect(await WorkgroupMember.countDocuments({})).toBe(0);
    const remove = provisionState.commands.filter(
      (command) => command.type === 'git:worktree:remove',
    );
    expect(remove).toHaveLength(1);
    expect(remove[0].worktreePath).toBe(worktreePath);
    // 会话记录保留供审计，不物理删除
    expect(await Session.countDocuments({ _id: sessionId })).toBe(1);
  });

  it('T-WGFB4: 会话激活后 orchestratorMemberId 回写失败不回滚（仅告警）', async () => {
    const updateSpy = vi
      .spyOn(Workgroup, 'updateOne')
      .mockRejectedValueOnce(new Error('writeback failed') as never);
    let created: { workgroupId: string; name: string };
    try {
      created = await createGroup();
    } finally {
      updateSpy.mockRestore();
    }
    const group = await Workgroup.findById(created.workgroupId).lean();
    expect(group).not.toBeNull();
    expect(group?.orchestratorMemberId ?? null).toBeNull();
    expect(await WorkgroupMember.countDocuments({ workgroupId: created.workgroupId })).toBe(2);
  });

  it('T-WGFB4: WorkgroupError 逐字透传、非业务错误归一 WORKGROUP_CREATE_FAILED', async () => {
    vi.mocked(sessionService.create).mockRejectedValueOnce(
      new WorkgroupError('INVALID_STATE', '组共享 Worktree 已不可用'),
    );
    await expect(createGroup()).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: '组共享 Worktree 已不可用',
    });
    expect(await Workgroup.countDocuments({})).toBe(0);

    vi.mocked(sessionService.create).mockRejectedValueOnce(new Error('boom'));
    await expect(createGroup()).rejects.toMatchObject({
      code: 'WORKGROUP_CREATE_FAILED',
      message: expect.stringContaining('编排者会话拉起失败：boom'),
    });
  });

  it('T-WGFB5: 用户销毁活跃成员——归档优先、幂等、拒绝人类/编排者、不删 worktree', async () => {
    const view = await createUserGroup({ worktreeMode: 'PER_MEMBER' });
    const dev = await createMember(view.id, 'dev');
    provisionState.commands.length = 0;

    const destroyed = await workgroupService.destroyMemberForUser(USER_ID, view.id, String(dev._id));
    expect(destroyed).toMatchObject({
      state: 'DESTROYED',
      sessionId: String(dev.sessionId),
    });
    expect(destroyed.destroyedAt).toBeTruthy();
    expect(sessionService.close).toHaveBeenCalledWith(
      String(dev.sessionId),
      USER_ID,
      expect.objectContaining({ suppressFallback: true }),
    );
    // 用户销毁不得删除 worktree
    expect(
      provisionState.commands.filter(
        (command) => command.type === 'git:worktree:remove' || command.type === 'fs:remove-dir',
      ),
    ).toHaveLength(0);

    // 非归档组重复销毁幂等，不重复关闭会话
    vi.mocked(sessionService.close).mockClear();
    const again = await workgroupService.destroyMemberForUser(USER_ID, view.id, String(dev._id));
    expect(again.state).toBe('DESTROYED');
    expect(sessionService.close).not.toHaveBeenCalled();

    // HUMAN / ORCHESTRATOR 拒绝
    const human = await WorkgroupMember.findOne({ workgroupId: view.id, slug: HUMAN_SLUG }).lean();
    const orchestrator = await WorkgroupMember.findOne({
      workgroupId: view.id,
      slug: ORCHESTRATOR_SLUG,
    }).lean();
    await expect(
      workgroupService.destroyMemberForUser(USER_ID, view.id, String(human!._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(
      workgroupService.destroyMemberForUser(USER_ID, view.id, String(orchestrator!._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    // 跨组 memberId → NOT_FOUND
    const other = await createUserGroup({ worktreeMode: 'NONE' });
    const otherDev = await createMember(other.id, 'other-dev');
    await expect(
      workgroupService.destroyMemberForUser(USER_ID, view.id, String(otherDev._id)),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 归档判定先于已销毁幂等：归档组即使成员已 DESTROYED 也 INVALID_STATE
    await runWithWorkspace(workspaceContext, () => workgroupService.archive(USER_ID, view.id));
    await expect(
      workgroupService.destroyMemberForUser(USER_ID, view.id, String(dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    // 类型保护优先于归档判定：归档组上的 HUMAN / ORCHESTRATOR 仍返回 INVALID_PARAMS
    await expect(
      workgroupService.destroyMemberForUser(USER_ID, view.id, String(human!._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(
      workgroupService.destroyMemberForUser(USER_ID, view.id, String(orchestrator!._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('T-WGFB5: 销毁 CAS 并发失败 → INVALID_STATE，关会话失败不阻断', async () => {
    const view = await createUserGroup({ worktreeMode: 'NONE' });
    const dev = await createMember(view.id, 'dev');

    const casSpy = vi.spyOn(WorkgroupMember, 'findOneAndUpdate').mockResolvedValueOnce(null);
    try {
      await expect(
        workgroupService.destroyMemberForUser(USER_ID, view.id, String(dev._id)),
      ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    } finally {
      casSpy.mockRestore();
    }
    expect((await WorkgroupMember.findById(dev._id).lean())?.state).toBe('ACTIVE');

    vi.mocked(sessionService.close).mockRejectedValueOnce(new Error('close failed'));
    const destroyed = await workgroupService.destroyMemberForUser(
      USER_ID,
      view.id,
      String(dev._id),
    );
    expect(destroyed.state).toBe('DESTROYED');
  });

  it('T-WGFB6: 仅 FAILED && !sessionId 可重试，有会话引导继续', async () => {
    const view = await createUserGroup({ worktreeMode: 'PER_MEMBER' });
    const dev = await createMember(view.id, 'dev');

    // ACTIVE 不可重试
    await expect(
      workgroupService.retryMember(USER_ID, view.id, String(dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    // 有会话的 FAILED 不可重试
    await setFailed(view.id, 'dev');
    await expect(
      workgroupService.retryMember(USER_ID, view.id, String(dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    // 归档组即使成员 FAILED 也不可重试
    await WorkgroupMember.updateOne(
      { workgroupId: view.id, slug: 'dev' },
      { $set: { sessionId: null } },
    );
    await runWithWorkspace(workspaceContext, () => workgroupService.archive(USER_ID, view.id));
    await expect(
      workgroupService.retryMember(USER_ID, view.id, String(dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    // HUMAN 不可重试
    const human = await WorkgroupMember.findOne({ workgroupId: view.id, slug: HUMAN_SLUG }).lean();
    await expect(
      workgroupService.retryMember(USER_ID, view.id, String(human!._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });

  it('T-WGFB6: 无会话 FAILED 重试成功——CAS 清 failReason、ACTIVE + sessionId', async () => {
    const view = await createUserGroup({ worktreeMode: 'PER_MEMBER' });
    const dev = await createMember(view.id, 'dev');
    await setFailed(view.id, 'dev', { sessionId: null });
    vi.mocked(sessionService.create).mockClear();

    const retried = await workgroupService.retryMember(USER_ID, view.id, String(dev._id));
    expect(retried).toMatchObject({
      state: 'ACTIVE',
      failReason: null,
      sessionId: '507f1f77bcf86cd7994390a1',
    });
    expect(sessionService.create).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        enableWorktree: true,
        worktreeBranchSuffix: 'Alpha/dev',
        workgroupMemberSlug: 'dev',
      }),
    );
    const row = await WorkgroupMember.findById(dev._id).lean();
    expect(row).toMatchObject({ state: 'ACTIVE', failReason: null });
  });

  it('T-WGFB6: GROUP_SHARED 副本不可用时 CAS 前拒绝且零副作用', async () => {
    const view = await createUserGroup({ worktreeMode: 'GROUP_SHARED' });
    await createMember(view.id, 'dev');
    await setFailed(view.id, 'dev', { sessionId: null });
    await Workgroup.updateOne(
      { _id: view.id },
      { $set: { worktreeCleanupState: 'REMOVED' } },
    );
    vi.mocked(sessionService.create).mockClear();

    await expect(
      workgroupService.retryMember(USER_ID, view.id, String((await WorkgroupMember.findOne({ workgroupId: view.id, slug: 'dev' }).lean())!._id)),
    ).rejects.toThrow(/组共享 Worktree 已不可用/);
    const row = await WorkgroupMember.findOne({ workgroupId: view.id, slug: 'dev' }).lean();
    expect(row).toMatchObject({ state: 'FAILED', failReason: 'start failed' });
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('T-WGFB6: 历史缺组默认 agentConfig 且成员无快照 → 可读 INVALID_STATE', async () => {
    const view = await createUserGroup({ worktreeMode: 'PER_MEMBER' });
    const dev = await createMember(view.id, 'dev');
    await setFailed(view.id, 'dev', { sessionId: null });
    await Workgroup.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(view.id) },
      { $unset: { agentConfig: 1 } },
    );
    await WorkgroupMember.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(String(dev._id)) },
      { $unset: { agentConfig: 1 } },
    );
    vi.mocked(sessionService.create).mockClear();

    await expect(
      workgroupService.retryMember(USER_ID, view.id, String(dev._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: expect.stringContaining('配置') });
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('T-WGFB6: 重试 CAS 失败 → INVALID_STATE；拉起失败先回写 FAILED 再透传', async () => {
    const view = await createUserGroup({ worktreeMode: 'NONE' });
    const dev = await createMember(view.id, 'dev');
    await setFailed(view.id, 'dev', { sessionId: null });

    const casSpy = vi.spyOn(WorkgroupMember, 'findOneAndUpdate').mockResolvedValueOnce(null);
    try {
      await expect(
        workgroupService.retryMember(USER_ID, view.id, String(dev._id)),
      ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    } finally {
      casSpy.mockRestore();
    }

    vi.mocked(sessionService.create).mockRejectedValueOnce(new Error('start failed'));
    await expect(
      workgroupService.retryMember(USER_ID, view.id, String(dev._id)),
    ).rejects.toMatchObject({
      code: 'WORKGROUP_MEMBER_START_FAILED',
      message: expect.stringContaining('start failed'),
    });
    const row = await WorkgroupMember.findById(dev._id).lean();
    expect(row).toMatchObject({ state: 'FAILED', failReason: 'start failed' });
  });

  it('T-WGFB6: 存量组 worktreeMode=null 重试保留 initNewWorktree 派生策略', async () => {
    const { workgroupId } = await createGroup();
    const dev = await createMember(workgroupId, 'dev');
    await setFailed(workgroupId, 'dev', { sessionId: null });
    // 存量形态：worktreeMode 未物化，仅 initNewWorktree=false 兼容镜像
    await Workgroup.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(workgroupId) },
      {
        $set: {
          worktreeMode: null,
          agentConfig: {
            acpServerType: 'opencode',
            modeId: 'mode-1',
            modelId: 'model-1',
            initNewWorktree: false,
          },
        },
      },
    );
    vi.mocked(sessionService.create).mockClear();

    const retried = await workgroupService.retryMember(USER_ID, workgroupId, String(dev._id));
    expect(retried.state).toBe('ACTIVE');
    expect(retried.worktreeScope).toBeNull();
    expect(sessionService.create).toHaveBeenCalledWith(
      USER_ID,
      expect.not.objectContaining({ enableWorktree: true }),
    );
    const row = await WorkgroupMember.findById(dev._id).lean();
    expect(row?.worktreePath).toBeNull();
    expect(row?.worktreeBranch).toBeNull();
  });

  it('T-WGFB6: 会话激活 CAS 失败 → INVALID_STATE 且不停留 CREATING', async () => {
    const view = await createUserGroup({ worktreeMode: 'NONE' });
    const dev = await createMember(view.id, 'dev');
    await setFailed(view.id, 'dev', { sessionId: null });

    const casSpy = vi.spyOn(WorkgroupMember, 'findOneAndUpdate');
    casSpy.mockResolvedValueOnce({ ...dev, state: 'CREATING' } as never);
    casSpy.mockResolvedValueOnce(null as never);
    try {
      await expect(
        workgroupService.retryMember(USER_ID, view.id, String(dev._id)),
      ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    } finally {
      casSpy.mockRestore();
    }
    const row = await WorkgroupMember.findById(dev._id).lean();
    expect(row?.state).toBe('FAILED');
  });

  it('T-WGFB6: 历史无会话失败编排者重试并补齐 orchestratorMemberId', async () => {    const { workgroupId } = await createGroup();
    const orchestrator = await WorkgroupMember.findOne({
      workgroupId,
      slug: ORCHESTRATOR_SLUG,
    }).lean();
    await WorkgroupMember.updateOne(
      { _id: orchestrator!._id },
      { $set: { state: 'FAILED', sessionId: null, failReason: 'orphan' } },
    );
    await Workgroup.updateOne({ _id: workgroupId }, { $set: { orchestratorMemberId: null } });
    vi.mocked(sessionService.create).mockClear();

    const retried = await workgroupService.retryMember(
      USER_ID,
      workgroupId,
      String(orchestrator!._id),
    );
    expect(retried).toMatchObject({ state: 'ACTIVE', failReason: null });
    expect(retried.sessionId).toBeTruthy();
    const group = await Workgroup.findById(workgroupId).lean();
    expect(String(group?.orchestratorMemberId)).toBe(String(orchestrator!._id));
    expect(sessionService.create).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({
        workgroupMemberSlug: ORCHESTRATOR_SLUG,
        mcpServerIds: expect.arrayContaining(['mcp-workgroup-orchestrator-tools']),
      }),
    );
  });

  it('T-WGFB7: 一键全部已读只标记 @人类 未读并返回 upsertedCount', async () => {
    const { workgroupId } = await createGroup();
    await createMember(workgroupId, 'dev');

    await workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
      slug: 'broadcast',
      subject: '广播',
      description: '广播',
      body: '广播正文',
      receivers: [],
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
      slug: 'to-human',
      subject: '定向人类',
      description: '定向人类',
      body: '定向正文',
      receivers: [HUMAN_SLUG],
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, HUMAN_SLUG, {
      slug: 'human-self',
      subject: '人类自己',
      description: '人类自己',
      body: '人类正文',
      receivers: [ORCHESTRATOR_SLUG],
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
      slug: 'to-dev',
      subject: '定向成员',
      description: '定向成员',
      body: '成员正文',
      receivers: ['dev'],
    });
    const toDev = await WorkgroupMessage.findOne({ workgroupId, slug: 'to-dev' }).lean();
    await WorkgroupMessageRead.create({
      userId: USER_ID,
      workgroupId,
      messageId: toDev!._id,
      memberSlug: 'dev',
      readAt: new Date(),
    });

    vi.mocked(sessionService.addMessage).mockClear();
    // 展示口径 == 全部已读口径（同一 human-unread 单一来源）
    const beforeMark = await workgroupService.get(USER_ID, workgroupId);
    expect(beforeMark?.unreadForHuman).toBe(2);
    expect(beforeMark?.messages.filter((message) => message.unreadForHuman)).toHaveLength(2);

    const result = await workgroupService.markAllMessagesReadForHuman(USER_ID, workgroupId);
    expect(result).toEqual({ markedCount: 2, unreadForHuman: 0 });
    expect(sessionService.addMessage).not.toHaveBeenCalled();

    const humanReads = await WorkgroupMessageRead.countDocuments({
      workgroupId,
      memberSlug: HUMAN_SLUG,
    });
    expect(humanReads).toBe(2);
    // 其他成员未读不受影响
    expect(
      await WorkgroupMessageRead.countDocuments({ workgroupId, memberSlug: 'dev' }),
    ).toBe(1);

    const view = await workgroupService.get(USER_ID, workgroupId);
    expect(view?.unreadForHuman).toBe(0);
    expect(view?.messages.every((message) => message.unreadForHuman === false)).toBe(true);

    // 重复调用幂等
    expect(await workgroupService.markAllMessagesReadForHuman(USER_ID, workgroupId)).toEqual({
      markedCount: 0,
      unreadForHuman: 0,
    });
  });

  it('T-WGFB7: bulkWrite 部分成功时读回 upsertedCount，不少计', async () => {
    const { workgroupId } = await createGroup();
    for (const slug of ['partial-1', 'partial-2']) {
      await WorkgroupMessage.create({
        userId: USER_ID,
        workgroupId,
        slug,
        subject: slug,
        description: slug,
        body: slug,
        senderSlug: ORCHESTRATOR_SLUG,
        receiverSlugs: [],
      });
    }
    const originalBulkWrite = WorkgroupMessageRead.bulkWrite.bind(WorkgroupMessageRead);
    const bulkSpy = vi
      .spyOn(WorkgroupMessageRead, 'bulkWrite')
      .mockImplementationOnce(async (operations) => {
        // 模拟部分成功：第一条已 upsert，第二条撞唯一索引
        await originalBulkWrite([operations[0]] as never, { ordered: false } as never);
        throw Object.assign(new Error('E11000 duplicate key'), {
          code: 11000,
          upsertedCount: 1,
          matchedCount: 0,
        });
      });
    try {
      expect(await workgroupService.markAllMessagesReadForHuman(USER_ID, workgroupId)).toEqual({
        markedCount: 1,
        unreadForHuman: 1,
      });
    } finally {
      bulkSpy.mockRestore();
    }
    expect(
      await WorkgroupMessageRead.countDocuments({ workgroupId, memberSlug: HUMAN_SLUG }),
    ).toBe(1);
  });

  it('T-WGFB7: 归档组可标记已读；不可见组 NOT_FOUND', async () => {    const view = await createUserGroup({ worktreeMode: 'NONE' });
    await runWithWorkspace(workspaceContext, () => workgroupService.archive(USER_ID, view.id));
    await WorkgroupMessage.create({
      userId: USER_ID,
      workgroupId: view.id,
      slug: 'archived-broadcast',
      subject: '归档后',
      description: '归档后',
      body: '归档后',
      senderSlug: ORCHESTRATOR_SLUG,
      receiverSlugs: [],
    });

    expect(await workgroupService.markAllMessagesReadForHuman(USER_ID, view.id)).toEqual({
      markedCount: 1,
      unreadForHuman: 0,
    });

    await expect(
      workgroupService.markAllMessagesReadForHuman(new mongoose.Types.ObjectId().toString(), view.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('稳定性加固：成员状态机与投递字段（T-WGSTB9~12）', () => {
  async function createStabilityGroup(name = 'Stability') {
    const callerSessionId = await seedCallerSession();
    return workgroupService.create(USER_ID, callerSessionId, { name, goal: 'goal' });
  }

  it('T-WGSTB9: 激活前会话已终态 → 关闭会话并 CREATING→FAILED（保留本次 sessionId）', async () => {
    const { workgroupId } = await createStabilityGroup();
    await Session.updateOne(
      { _id: '507f1f77bcf86cd7994390a1' },
      { $set: { status: 'ended' } },
    );

    await expect(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'dead',
        subject: '死会话',
        initialPrompt: '实现',
      }),
    ).rejects.toMatchObject({ code: 'WORKGROUP_MEMBER_START_FAILED' });

    const member = await WorkgroupMember.findOne({ workgroupId, slug: 'dead' }).lean();
    expect(member?.state).toBe('FAILED');
    expect(String(member?.sessionId)).toBe('507f1f77bcf86cd7994390a1');
    expect(member?.failReason).toBeTruthy();
    expect(member?.state).not.toBe('ACTIVE');
  });

  it('T-WGSTB10: FAILED→CREATING 重试清空旧 sessionId 与 failReason，最终绑定新会话', async () => {
    const { workgroupId } = await createStabilityGroup();
    const failed = await WorkgroupMember.create({
      userId: USER_ID,
      workgroupId,
      slug: 'retry',
      kind: 'MEMBER',
      subject: '重试',
      initialPrompt: '',
      state: 'FAILED',
      sessionId: '507f1f77bcf86cd7994390a9',
      failReason: '旧失败',
    });

    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'retry',
      subject: '重试',
      initialPrompt: '再试一次',
    });

    const row = await WorkgroupMember.findById(failed._id).lean();
    expect(row).toMatchObject({ state: 'ACTIVE', failReason: null });
    expect(String(row?.sessionId)).toBe('507f1f77bcf86cd7994390a1');
    expect(String(row?.sessionId)).not.toBe('507f1f77bcf86cd7994390a9');
  });

  it('T-WGSTB11: 归档与启动并发最终唯一态——归档后不存在 ACTIVE 成员，且拒绝再建会话', async () => {
    const { workgroupId } = await createStabilityGroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    vi.mocked(sessionService.create).mockClear();

    await workgroupService.archive(USER_ID, workgroupId, { destroyWorktrees: false });

    const members = await WorkgroupMember.find({ workgroupId }).lean();
    expect(members.filter((member) => member.kind !== 'HUMAN').every((member) => member.state === 'DESTROYED')).toBe(true);
    expect(members.some((member) => member.state === 'ACTIVE' && member.kind !== 'HUMAN')).toBe(false);

    await expect(
      workgroupService.createMember(USER_ID, workgroupId, {
        slug: 'late',
        subject: '迟到',
        initialPrompt: '实现',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('T-WGSTB11b: 启动进行中并发归档——归档等待成员锁后收敛 DESTROYED，无 ACTIVE 残留', async () => {
    const { workgroupId } = await createStabilityGroup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(sessionService.create).mockImplementationOnce(async () => {
      await gate;
      return { id: '507f1f77bcf86cd7994390a1' } as never;
    });

    const creating = workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'race',
      subject: '并发',
      initialPrompt: '实现',
    });
    // 等待 createMember 进入成员锁并阻塞在 sessionService.create
    await new Promise((resolve) => setTimeout(resolve, 30));
    const archiving = workgroupService.archive(USER_ID, workgroupId, { destroyWorktrees: false });
    release();
    await Promise.allSettled([creating, archiving]);

    const group = await Workgroup.findById(workgroupId).lean();
    expect(group?.status).toBe('ARCHIVED');
    const members = await WorkgroupMember.find({ workgroupId }).lean();
    expect(members.filter((member) => member.kind !== 'HUMAN').every((member) => member.state === 'DESTROYED')).toBe(true);
  });

  it('T-WGSTB12: 投递 best-effort 不影响落库与返回，且投递不复位停滞周期', async () => {
    const { workgroupId } = await createStabilityGroup();
    const member = await WorkgroupMember.findOne({ workgroupId, slug: 'orchestrator' }).lean();
    await WorkgroupMember.updateOne(
      { _id: member!._id },
      { $set: { idleActionCount: 2, idleActionAt: new Date() } },
    );
    // 注入失败（dispatcher 回退 PENDING）不影响发送返回
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('send boom'));
    await expect(
      workgroupService.sendMessage(USER_ID, workgroupId, HUMAN_SLUG, {
        slug: 'best-effort',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['orchestrator'],
      }),
    ).resolves.toMatchObject({ slug: 'best-effort' });

    // 投递不复位停滞周期（复位入口只有自报/发消息/催促/恢复）
    const after = await WorkgroupMember.findById(member!._id).lean();
    expect(after?.idleActionCount).toBe(2);
  });

  it('T-WGSTB12b: 投递方式缺省 QUEUE / 显式 INTERRUPT / 非法值；MCP 读投影不含 delivery', async () => {
    const { workgroupId } = await createStabilityGroup();

    const created = await workgroupService.sendMessage(USER_ID, workgroupId, 'orchestrator', {
      slug: 'default-queue',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: ['orchestrator'],
    });
    const defaultRow = await WorkgroupMessage.findById(created.messageId).lean();
    expect(defaultRow?.delivery).toBe('QUEUE');

    const interrupted = await workgroupService.sendMessage(USER_ID, workgroupId, 'orchestrator', {
      slug: 'explicit-interrupt',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: ['orchestrator'],
      delivery: 'INTERRUPT',
    });
    expect((await WorkgroupMessage.findById(interrupted.messageId).lean())?.delivery).toBe(
      'INTERRUPT',
    );

    await expect(
      workgroupService.sendMessage(USER_ID, workgroupId, 'orchestrator', {
        slug: 'invalid',
        subject: 's',
        description: 'd',
        body: 'b',
        delivery: 'steer',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(await WorkgroupMessage.countDocuments({ slug: 'invalid' })).toBe(0);

    // 人类视图（get）带 delivery；MCP 读投影（listMessages/listUnread）不含 delivery
    const view = await workgroupService.get(USER_ID, workgroupId);
    expect(view?.messages.find((message) => message.slug === 'default-queue')?.delivery).toBe(
      'QUEUE',
    );
    const listed = await workgroupService.listMessages(workgroupId);
    expect(listed.every((message) => !('delivery' in message))).toBe(true);
    const unread = await workgroupService.listUnread(USER_ID, workgroupId, 'orchestrator');
    expect(unread.every((message) => !('delivery' in message))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 成员运行期更换模型（T-WGSM1~14，#762）
// ---------------------------------------------------------------------------

describe('WorkgroupService.switchMemberModel（T-WGSM1~14）', () => {
  const MODEL_OPTIONS = [
    { id: 'mimo', name: 'MiMo' },
    { id: 'gpt', name: 'GPT', provider: 'openai' },
  ];
  const MODE_OPTIONS = [
    { id: 'build', name: 'Build' },
    { id: 'plan', name: 'Plan', description: '规划' },
  ];

  async function seedSwitchFixture(options: {
    status?: 'idling' | 'running';
    memberKind?: 'MEMBER' | 'HUMAN';
    memberState?: string;
    snapshot?: { acpServerType: string; modeId: string; modelId: string } | null;
    session?: boolean;
    currentModelId?: string | null;
    currentModeId?: string | null;
    availableModels?: unknown[];
    modes?: unknown[];
    idleActionCount?: number;
    sessionWorkgroupId?: string;
    sessionMemberId?: string;
  } = {}) {
    const group = await createGroup();
    // 建组会拉起编排者会话并注入初始提示：清掉调用记录，断言只看换模型本身
    for (const fn of [
      sessionService.addMessage,
      sessionService.cancelGeneration,
      sessionService.setMode,
      sessionService.setModel,
      sessionService.assertSessionWritable,
      sessionService.awaitSessionIdle,
    ]) {
      vi.mocked(fn).mockClear();
    }
    const workgroupId = String(group.workgroupId);
    const memberId = new mongoose.Types.ObjectId();
    const sessionId = new mongoose.Types.ObjectId();
    const status = options.status ?? 'idling';
    const memberKind = options.memberKind ?? 'MEMBER';
    const sessionExists = options.session !== false;

    await WorkgroupMember.create({
      _id: memberId,
      userId: USER_ID,
      workgroupId,
      slug: 'dev',
      kind: memberKind,
      subject: '开发',
      initialPrompt: '实现',
      state: (options.memberState ?? 'ACTIVE') as never,
      sessionId: sessionExists ? sessionId : null,
      agentConfig: options.snapshot ?? undefined,
      idleActionCount: options.idleActionCount ?? 0,
      idleActionAt: options.idleActionCount ? new Date('2026-12-12T08:00:00.000Z') : null,
    });

    if (sessionExists) {
      await Session.create({
        _id: sessionId,
        userId: USER_ID,
        controllerId: CONTROLLER_ID,
        controllerName: 'ctrl',
        acpServerType: 'opencode',
        workspaceId: WORKSPACE_ID,
        controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
        status,
        currentModelId: options.currentModelId === undefined ? 'mimo' : options.currentModelId,
        currentModeId: options.currentModeId === undefined ? 'build' : options.currentModeId,
        availableModels: options.availableModels ?? MODEL_OPTIONS,
        modes: options.modes ?? MODE_OPTIONS,
        workgroupInstanceId: options.sessionWorkgroupId ?? workgroupId,
        workgroupMemberId: options.sessionMemberId ?? String(memberId),
      });
    }

    return {
      workgroupId,
      memberId: String(memberId),
      sessionId: String(sessionId),
      group,
    };
  }

  it('T-WGSM1: 参数矩阵与 memberId / memberSlug 双定位', async () => {
    const fx = await seedSwitchFixture();

    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        modelId: 'gpt',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: '  ',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'gpt',
        continuePrompt: 'x'.repeat(501),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: 'not-an-object-id',
        modelId: 'gpt',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // memberId 定位
    vi.mocked(sessionService.setModel).mockImplementationOnce(async (_s, _u, modelId) => {
      await Session.updateOne({ _id: fx.sessionId }, { $set: { currentModelId: modelId } });
      return true;
    });
    const byId = await workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fx.workgroupId,
      memberId: fx.memberId,
      modelId: 'gpt',
    });
    expect(byId.member.slug).toBe('dev');

    // memberSlug 定位（MCP 入口）
    const fxSlug = await seedSwitchFixture();
    vi.mocked(sessionService.setModel).mockImplementationOnce(async (_s, _u, modelId) => {
      await Session.updateOne({ _id: fxSlug.sessionId }, { $set: { currentModelId: modelId } });
      return true;
    });
    const bySlug = await workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fxSlug.workgroupId,
      memberSlug: 'dev',
      modelId: 'gpt',
    });
    expect(bySlug.member.slug).toBe('dev');
  });

  it('T-WGSM2: 会话归属三元校验（跨组/跨成员一律 INVALID_STATE）', async () => {
    const crossGroup = await seedSwitchFixture({ sessionWorkgroupId: '507f1f77bcf86cd799439099' });
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: crossGroup.workgroupId,
        memberId: crossGroup.memberId,
        modelId: 'gpt',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    const crossMember = await seedSwitchFixture({ sessionMemberId: '507f1f77bcf86cd7994390aa' });
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: crossMember.workgroupId,
        memberId: crossMember.memberId,
        modelId: 'gpt',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  it('T-WGSM3: 目标模型与模式都未变 → INVALID_PARAMS（不停止、不续跑）', async () => {
    const fx = await seedSwitchFixture({ status: 'running' });
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'mimo',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    // 显式传入当前模式（与 effectiveModeId 相同）同样视为「未改模式」
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'mimo',
        modeId: 'build',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });

    expect(sessionService.cancelGeneration).not.toHaveBeenCalled();
    expect(sessionService.setModel).not.toHaveBeenCalled();
    expect(sessionService.setMode).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGSM4: 执行中成员严格按序 停止 → 等空闲 → 切模式 → 切模型 → 续跑', async () => {
    const fx = await seedSwitchFixture({ status: 'running' });
    const order: string[] = [];
    vi.mocked(sessionService.cancelGeneration).mockImplementationOnce(async () => {
      order.push('cancel');
      return true;
    });
    vi.mocked(sessionService.awaitSessionIdle).mockImplementationOnce(async () => {
      order.push('await-idle');
      return 'idling';
    });
    vi.mocked(sessionService.setMode).mockImplementationOnce(async (_s, _u, modeId) => {
      order.push('set-mode');
      await Session.updateOne({ _id: fx.sessionId }, { $set: { currentModeId: modeId } });
      return true;
    });
    vi.mocked(sessionService.setModel).mockImplementationOnce(async (_s, _u, modelId) => {
      order.push('set-model');
      await Session.updateOne({ _id: fx.sessionId }, { $set: { currentModelId: modelId } });
      return true;
    });
    vi.mocked(sessionService.addMessage).mockImplementationOnce(async () => {
      order.push('add-message');
      return {} as never;
    });

    const result = await workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fx.workgroupId,
      memberId: fx.memberId,
      modelId: 'gpt',
      modeId: 'plan',
      continuePrompt: '重点：\n先补测试',
    });

    expect(order).toEqual(['cancel', 'await-idle', 'set-mode', 'set-model', 'add-message']);
    expect(sessionService.setMode).toHaveBeenCalledWith(fx.sessionId, USER_ID, 'plan');
    expect(sessionService.setModel).toHaveBeenCalledWith(fx.sessionId, USER_ID, 'gpt');

    const member = await WorkgroupMember.findById(fx.memberId).lean();
    expect(member!.agentConfig).toMatchObject({
      acpServerType: 'opencode',
      modeId: 'plan',
      modelId: 'gpt',
    });
    expect(result).toMatchObject({
      previousModelId: 'mimo',
      modelId: 'gpt',
      modeId: 'plan',
      member: {
        slug: 'dev',
        effectiveModelId: 'gpt',
        effectiveModeId: 'plan',
      },
    });
    const prompt = vi.mocked(sessionService.addMessage).mock.calls[0][1].content as string;
    expect(prompt).toContain('模型已切换');
    expect(prompt).toContain('附加指令：重点： 先补测试');
  });

  it('T-WGSM5: 锁内 assertSessionWritable 的普通 Error 转译 INVALID_STATE（idling 路径也校验）', async () => {
    const fx = await seedSwitchFixture({ status: 'idling' });
    vi.mocked(sessionService.assertSessionWritable).mockRejectedValueOnce(
      new Error('session is ended'),
    );

    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'gpt',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: '会话不可写' });

    expect(sessionService.setModel).not.toHaveBeenCalled();
    expect(sessionService.setMode).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGSM5b: cancelGeneration 抛普通 Error（控制器/工作区在锁内校验后消失）→ INVALID_STATE', async () => {
    const fx = await seedSwitchFixture({ status: 'running' });
    vi.mocked(sessionService.cancelGeneration).mockRejectedValueOnce(
      new Error('session is ended'),
    );

    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'gpt',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE', message: '会话不可写' });

    expect(sessionService.setModel).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGSM6: 状态矩阵（connecting / disconnected / ended / 无会话 / HUMAN / 非 ACTIVE）零副作用', async () => {
    const cases: Array<{ name: string; options: Parameters<typeof seedSwitchFixture>[0] }> = [
      { name: 'connecting', options: { status: 'connecting' as never } },
      { name: 'disconnected', options: { status: 'disconnected' as never } },
      { name: 'ended', options: { status: 'ended' as never } },
      { name: 'no-session', options: { session: false } },
      { name: 'human', options: { memberKind: 'HUMAN' } },
      { name: 'failed', options: { memberState: 'FAILED' } },
      { name: 'destroyed', options: { memberState: 'DESTROYED' } },
    ];
    for (const entry of cases) {
      const fx = await seedSwitchFixture(entry.options);
      await expect(
        workgroupService.switchMemberModel(USER_ID, {
          workgroupId: fx.workgroupId,
          memberId: fx.memberId,
          modelId: 'gpt',
        }),
        entry.name,
      ).rejects.toMatchObject({ code: 'INVALID_STATE' });
      const member = await WorkgroupMember.findById(fx.memberId).lean();
      expect(member!.agentConfig ?? null, entry.name).toBeNull();
      expect(sessionService.addMessage, entry.name).not.toHaveBeenCalled();
    }
  });

  it('T-WGSM7: 权威清单校验 MODEL_NOT_AVAILABLE / MODE_NOT_AVAILABLE（带 details）', async () => {
    const fx = await seedSwitchFixture();
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'not-exist',
      }),
    ).rejects.toMatchObject({
      code: 'MODEL_NOT_AVAILABLE',
      details: { availableModels: MODEL_OPTIONS },
    });
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'gpt',
        modeId: 'not-exist',
      }),
    ).rejects.toMatchObject({
      code: 'MODE_NOT_AVAILABLE',
      details: { availableModes: MODE_OPTIONS },
    });
    expect(sessionService.setModel).not.toHaveBeenCalled();
    expect(sessionService.cancelGeneration).not.toHaveBeenCalled();
  });

  it('T-WGSM8b: 真正继承成员（agentConfig=null）首次更换后物化三项（acpServerType 取自会话）', async () => {
    const fx = await seedSwitchFixture({
      snapshot: null,
      currentModelId: 'mimo',
      currentModeId: 'build',
    });
    await workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fx.workgroupId,
      memberId: fx.memberId,
      modelId: 'gpt',
    });
    const member = await WorkgroupMember.findById(fx.memberId).lean();
    expect(member!.agentConfig).toEqual({
      acpServerType: 'opencode',
      modeId: 'build',
      modelId: 'gpt',
    });
  });

  it('T-WGSM8: 已有快照的成员 acpServerType 保持冻结（不随会话漂移）', async () => {
    const fx = await seedSwitchFixture({
      snapshot: { acpServerType: 'kimi_code', modeId: 'build', modelId: 'mimo' },
      currentModelId: 'mimo',
      currentModeId: 'build',
    });
    await workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fx.workgroupId,
      memberId: fx.memberId,
      modelId: 'gpt',
    });
    const member = await WorkgroupMember.findById(fx.memberId).lean();
    expect(member!.agentConfig).toEqual({
      acpServerType: 'kimi_code',
      modeId: 'build',
      modelId: 'gpt',
    });
  });

  it('T-WGSM9: setMode false 不继续 setModel；setModel false 回滚模式且不落库/不续跑', async () => {
    const fx = await seedSwitchFixture();
    vi.mocked(sessionService.setMode).mockResolvedValueOnce(false);
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'gpt',
        modeId: 'plan',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(sessionService.setModel).not.toHaveBeenCalled();

    vi.mocked(sessionService.setModel).mockResolvedValueOnce(false);
    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'gpt',
        modeId: 'plan',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    // 模式 best-effort 回滚到切换前模式（build）
    expect(sessionService.setMode).toHaveBeenLastCalledWith(fx.sessionId, USER_ID, 'build');
    const member = await WorkgroupMember.findById(fx.memberId).lean();
    expect(member!.agentConfig ?? null).toBeNull();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-WGSM11: 换模型与群消息投递不交错（群消息仅入队，续跑后 idle 边沿派发）', async () => {
    const fx = await seedSwitchFixture({ status: 'running' });
    // 投递编排按会话文档还原工作区：补齐工作区与成员关系（否则派发被判 workspace-inaccessible）
    await Workspace.updateOne(
      { _id: WORKSPACE_ID },
      { $set: { tenantId: USER_ID, name: '全局工作区', type: 'global' } },
      { upsert: true },
    );
    await TenantMember.updateOne(
      { tenantId: USER_ID, userId: USER_ID },
      { $set: { role: 'admin' } },
      { upsert: true },
    );
    let releaseIdle!: (value: 'idling') => void;
    vi.mocked(sessionService.awaitSessionIdle).mockImplementationOnce(
      () => new Promise((resolve) => {
        releaseIdle = resolve;
      }),
    );

    const switching = workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fx.workgroupId,
      memberId: fx.memberId,
      modelId: 'gpt',
    });
    // 等换模型进入等待空闲（已进入成员级串行段）
    await vi.waitFor(() => expect(sessionService.awaitSessionIdle).toHaveBeenCalledTimes(1));
    const cancelsAfterStop = vi.mocked(sessionService.cancelGeneration).mock.calls.length;

    await workgroupService.sendMessage(USER_ID, fx.workgroupId, 'orchestrator', {
      slug: 'note-1',
      subject: '通知',
      description: '群消息',
      body: '正文',
      receivers: ['dev'],
    });
    // Issue #763：普通群消息只入队，不打断、不直注（与换模型的停止/续跑不交错）
    await vi.waitFor(async () => {
      expect(
        await SessionQueuedPrompt.countDocuments({ sessionId: fx.sessionId, status: 'PENDING' }),
      ).toBe(1);
    });
    expect(vi.mocked(sessionService.cancelGeneration).mock.calls).toHaveLength(cancelsAfterStop);
    expect(sessionService.addMessage).not.toHaveBeenCalled();

    releaseIdle('idling');
    await switching;
    // 第一条注入是换模型续跑提示
    await vi.waitFor(() => expect(sessionService.addMessage).toHaveBeenCalledTimes(1));
    const first = vi.mocked(sessionService.addMessage).mock.calls[0][1].content as string;
    expect(first).toContain('模型已切换');

    // 续跑完成后到达 idle 边沿，群消息才被派发（第二条），严格不交错
    await Session.updateOne({ _id: fx.sessionId }, { $set: { status: 'idling' } });
    await sessionQueueDispatcher.onIdleEdge(fx.sessionId);
    await vi.waitFor(() => expect(sessionService.addMessage).toHaveBeenCalledTimes(2));
    const second = vi.mocked(sessionService.addMessage).mock.calls[1][1].content as string;
    expect(second).toContain('工作组新消息');
  });

  it('T-WGSM12: 续跑成功后复位停滞周期（第 5 入口）', async () => {
    const fx = await seedSwitchFixture({ idleActionCount: 2 });
    await workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fx.workgroupId,
      memberId: fx.memberId,
      modelId: 'gpt',
    });
    const member = await WorkgroupMember.findById(fx.memberId).lean();
    expect(member!.idleActionCount).toBe(0);
    expect(member!.idleActionAt).toBeNull();
  });

  it('T-WGSM13: 模型已切换但续跑失败 → CONTINUE_PROMPT_FAILED 且不复位停滞周期', async () => {
    const fx = await seedSwitchFixture({ idleActionCount: 2 });
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('inject down'));

    await expect(
      workgroupService.switchMemberModel(USER_ID, {
        workgroupId: fx.workgroupId,
        memberId: fx.memberId,
        modelId: 'gpt',
      }),
    ).rejects.toMatchObject({ code: 'CONTINUE_PROMPT_FAILED', message: expect.stringContaining('模型已切换') });

    const member = await WorkgroupMember.findById(fx.memberId).lean();
    expect(member!.agentConfig).toMatchObject({ modelId: 'gpt' });
    expect(member!.idleActionCount).toBe(2);
    expect(member!.idleActionAt).toBeTruthy();
  });

  it('T-WGSM14: 仅切模式（模型相同）跳过 setModel，只下发 set-mode', async () => {
    const fx = await seedSwitchFixture();
    vi.mocked(sessionService.setMode).mockImplementationOnce(async (_s, _u, modeId) => {
      await Session.updateOne({ _id: fx.sessionId }, { $set: { currentModeId: modeId } });
      return true;
    });
    const result = await workgroupService.switchMemberModel(USER_ID, {
      workgroupId: fx.workgroupId,
      memberId: fx.memberId,
      modelId: 'mimo',
      modeId: 'plan',
    });
    expect(sessionService.setModel).not.toHaveBeenCalled();
    expect(sessionService.setMode).toHaveBeenCalledWith(fx.sessionId, USER_ID, 'plan');
    expect(result.member.effectiveModeId).toBe('plan');
    const member = await WorkgroupMember.findById(fx.memberId).lean();
    expect(member!.agentConfig).toMatchObject({ modeId: 'plan', modelId: 'mimo' });
  });
});

describe('WorkgroupService 模型读模型装配（T-WGSM15~16，#762）', () => {
  it('T-WGSM15: effective* 回退顺序 会话 → 成员快照 → 组默认；清单原样透出', async () => {
    const group = await createGroup();
    const workgroupId = String(group.workgroupId);
    const memberId = new mongoose.Types.ObjectId();
    const sessionId = new mongoose.Types.ObjectId();
    await WorkgroupMember.create({
      _id: memberId,
      userId: USER_ID,
      workgroupId,
      slug: 'dev',
      kind: 'MEMBER',
      subject: '开发',
      state: 'ACTIVE',
      sessionId,
      agentConfig: { acpServerType: 'opencode', modeId: 'plan', modelId: 'gpt' },
    });
    await Session.create({
      _id: sessionId,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      workspaceId: WORKSPACE_ID,
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      status: 'idling',
      currentModelId: 'mimo',
      currentModeId: 'build',
      availableModels: [{ id: 'mimo', name: 'MiMo' }, { id: 'gpt', name: 'GPT' }],
      modes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
      workgroupInstanceId: workgroupId,
      workgroupMemberId: String(memberId),
    });

    const view = await workgroupService.get(USER_ID, workgroupId, { withRuntime: true });
    const dev = view!.members.find((member) => member.slug === 'dev')!;
    expect(dev.effectiveModelId).toBe('mimo');
    expect(dev.effectiveModeId).toBe('build');
    expect(dev.availableModels).toEqual([{ id: 'mimo', name: 'MiMo' }, { id: 'gpt', name: 'GPT' }]);
    expect(dev.availableModes).toEqual([{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }]);
    expect(dev.acpServerType).toBe('opencode');

    // 会话当前值缺失 → 回退成员快照
    await Session.updateOne({ _id: sessionId }, { $set: { currentModelId: null, currentModeId: null } });
    const bySnapshot = await workgroupService.get(USER_ID, workgroupId, { withRuntime: true });
    const devSnapshot = bySnapshot!.members.find((member) => member.slug === 'dev')!;
    expect(devSnapshot.effectiveModelId).toBe('gpt');
    expect(devSnapshot.effectiveModeId).toBe('plan');

    // 成员快照缺失（继承）→ 回退组默认（createGroup 的调用会话快照 mode-1/model-1）
    await WorkgroupMember.updateOne({ _id: memberId }, { $unset: { agentConfig: 1 } });
    const byGroup = await workgroupService.get(USER_ID, workgroupId, { withRuntime: true });
    const devGroup = byGroup!.members.find((member) => member.slug === 'dev')!;
    expect(devGroup.effectiveModelId).toBe('model-1');
    expect(devGroup.effectiveModeId).toBe('mode-1');
    expect(devGroup.agentConfig).toBeNull();
  });

  it('T-WGSM15c: 继承 + 会话 current 为空 + 组默认字段缺失 → effective* 为 null（不归一为 \'\'）', async () => {
    const group = await createGroup();
    const workgroupId = String(group.workgroupId);
    const memberId = new mongoose.Types.ObjectId();
    const sessionId = new mongoose.Types.ObjectId();
    await WorkgroupMember.create({
      _id: memberId,
      userId: USER_ID,
      workgroupId,
      slug: 'dev',
      kind: 'MEMBER',
      subject: '开发',
      state: 'ACTIVE',
      sessionId,
    });
    await Session.create({
      _id: sessionId,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      workspaceId: WORKSPACE_ID,
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      status: 'idling',
      currentModelId: null,
      currentModeId: null,
      availableModels: [],
      modes: [],
      workgroupInstanceId: workgroupId,
      workgroupMemberId: String(memberId),
    });
    // 组默认缺失 modeId/modelId（字段不存在，而非显式 ''）
    await Workgroup.updateOne(
      { _id: workgroupId },
      { $unset: { 'agentConfig.modeId': 1, 'agentConfig.modelId': 1 } },
    );

    const view = await workgroupService.get(USER_ID, workgroupId, { withRuntime: true });
    const dev = view!.members.find((member) => member.slug === 'dev')!;
    expect(dev.agentConfig).toBeNull();
    expect(dev.effectiveModelId).toBeNull();
    expect(dev.effectiveModeId).toBeNull();
  });

  it('T-WGSM15b: HUMAN / 无会话成员模型字段为 null（不误回退组默认）', async () => {
    const group = await createGroup();
    const view = await workgroupService.get(USER_ID, String(group.workgroupId), { withRuntime: true });
    const human = view!.members.find((member) => member.kind === 'HUMAN')!;
    expect(human.effectiveModelId).toBeNull();
    expect(human.effectiveModeId).toBeNull();
    expect(human.availableModels).toBeNull();
    expect(human.availableModes).toBeNull();
    // acpServerType 口径不同：会话 → 成员快照 → 组默认（HUMAN 无会话 → 组默认）
    expect(human.acpServerType).toBe('opencode');
  });

  it('T-WGSM16: listMembersForOrchestrator 一次组查询，返回模型字段与 acpServerType 回退', async () => {
    const fx = await seedSwitchFixtureForOrchestrator();
    const summary = await workgroupService.listMembersForOrchestrator(fx.workgroupId);
    expect(summary!.group).toMatchObject({ id: fx.workgroupId, name: 'Alpha', status: 'ACTIVE' });
    const dev = summary!.members.find((member) => member.slug === 'dev')!;
    expect(dev.acpServerType).toBe('opencode');
    expect(dev.effectiveModelId).toBe('mimo');
    expect(dev.effectiveModeId).toBe('build');
    expect(dev.availableModels).toHaveLength(2);
    // HUMAN 无会话：模型字段为 null（acpServerType 也不回退组默认，避免误判可操作）
    const human = summary!.members.find((member) => member.kind === 'HUMAN')!;
    expect(human.effectiveModelId).toBeNull();
    expect(human.acpServerType).toBe('opencode');

    // 会话行缺失 → acpServerType 回退组默认
    await Session.deleteOne({ _id: fx.sessionId });
    const fallback = await workgroupService.listMembersForOrchestrator(fx.workgroupId);
    const devFallback = fallback!.members.find((member) => member.slug === 'dev')!;
    expect(devFallback.acpServerType).toBe('opencode');
    expect(devFallback.effectiveModelId).toBeNull();
  });

  async function seedSwitchFixtureForOrchestrator() {
    const group = await createGroup();
    const workgroupId = String(group.workgroupId);
    const memberId = new mongoose.Types.ObjectId();
    const sessionId = new mongoose.Types.ObjectId();
    await WorkgroupMember.create({
      _id: memberId,
      userId: USER_ID,
      workgroupId,
      slug: 'dev',
      kind: 'MEMBER',
      subject: '开发',
      state: 'ACTIVE',
      sessionId,
    });
    await Session.create({
      _id: sessionId,
      userId: USER_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      workspaceId: WORKSPACE_ID,
      controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
      status: 'idling',
      currentModelId: 'mimo',
      currentModeId: 'build',
      availableModels: [{ id: 'mimo', name: 'MiMo' }, { id: 'gpt', name: 'GPT' }],
      modes: [{ id: 'build', name: 'Build' }],
      workgroupInstanceId: workgroupId,
      workgroupMemberId: String(memberId),
    });
    return { workgroupId, memberId: String(memberId), sessionId: String(sessionId) };
  }
});
