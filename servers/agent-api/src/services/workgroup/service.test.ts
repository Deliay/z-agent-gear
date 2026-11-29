import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

vi.mock('../session.js', () => ({
  sessionService: {
    create: vi.fn(async () => ({ id: '507f1f77bcf86cd7994390a1' })),
    addMessage: vi.fn(async () => ({})),
    close: vi.fn(async () => true),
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
const { workgroupService, WorkgroupError } = await import('./service.js');
const { Workgroup } = await import('../../models/workgroup.js');
const { WorkgroupMember, ORCHESTRATOR_SLUG } = await import('../../models/workgroup-member.js');
const { WorkgroupMessage } = await import('../../models/workgroup-message.js');
const { WorkgroupMessageRead } = await import('../../models/workgroup-message-read.js');
const { Session } = await import('../../models/session.js');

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
  vi.mocked(sessionService.create).mockImplementation(
    async () => ({ id: '507f1f77bcf86cd7994390a1' }) as never,
  );
  vi.mocked(sessionService.addMessage).mockResolvedValue({} as never);
  vi.mocked(sessionService.close).mockResolvedValue(true as never);
  await Promise.all([
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    WorkgroupMessage.deleteMany({}),
    WorkgroupMessageRead.deleteMany({}),
    Session.deleteMany({}),
  ]);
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

    const member = await WorkgroupMember.findOne({ workgroupId: group!._id }).lean();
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
        workspaceId: CONTROLLER_WORKSPACE_ID,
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

  it('T-WG1: 成员会话拉起失败保留 FAILED 行与 failReason', async () => {
    vi.mocked(sessionService.create).mockRejectedValueOnce(new Error('boom'));
    await expect(createGroup()).rejects.toThrow(/编排者会话拉起失败/);

    const members = await WorkgroupMember.find({}).lean();
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ state: 'FAILED', failReason: 'boom' });
  });

  it('T-WG1: 会话已建但首条提示词失败时关闭孤儿会话并置 FAILED', async () => {
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('prompt failed'));
    await expect(createGroup()).rejects.toThrow(/prompt failed/);

    expect(sessionService.close).toHaveBeenCalledWith(
      '507f1f77bcf86cd7994390a1',
      USER_ID,
      { suppressFallback: true, reason: 'workgroup_member_start_failed' },
    );
    const members = await WorkgroupMember.find({}).lean();
    expect(members[0]).toMatchObject({ state: 'FAILED', failReason: 'prompt failed' });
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
    await expectCode(workgroupService.get(USER_ID, unknown), 'NOT_FOUND');
    await expectCode(workgroupService.get(USER_ID, 'bad-id'), 'NOT_FOUND');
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
        initialPrompt: 'x'.repeat(2001),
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
    expect(members).toHaveLength(2);

    const archived = await workgroupService.archive(USER_ID, workgroupId);
    expect(archived.status).toBe('ARCHIVED');
    expect(sessionService.close).toHaveBeenCalledTimes(2);
    const after = await WorkgroupMember.find({ workgroupId }).lean();
    expect(after.every((member) => member.state === 'DESTROYED')).toBe(true);

    const once = await WorkgroupMember.countDocuments({ workgroupId, state: 'DESTROYED' });
    await workgroupService.archive(USER_ID, workgroupId);
    expect(await WorkgroupMember.countDocuments({ workgroupId, state: 'DESTROYED' })).toBe(once);
    expect(await WorkgroupMember.countDocuments({ workgroupId })).toBe(2);
  });

  it('delete：先归档再软删，查询列表过滤，幂等', async () => {
    const { workgroupId } = await createGroup();
    expect(await workgroupService.delete(USER_ID, workgroupId)).toBe(true);
    expect(await workgroupService.delete(USER_ID, workgroupId)).toBe(true);

    const row = await Workgroup.findById(workgroupId).lean();
    expect(row).toMatchObject({ status: 'ARCHIVED' });
    expect(row!.deletedAt).toBeInstanceOf(Date);
    expect(await workgroupService.listViews(USER_ID)).toEqual([]);
    await expect(workgroupService.get(USER_ID, workgroupId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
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
