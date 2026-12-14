import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

vi.mock('../session.js', () => ({
  sessionService: {
    create: vi.fn(async () => ({ id: '507f1f77bcf86cd7994390a1' })),
    addMessage: vi.fn(async () => ({})),
    close: vi.fn(async () => true),
    cancelGeneration: vi.fn(async () => true),
    assertSessionWritable: vi.fn(async () => undefined),
    getSessionStatusRaw: vi.fn(async () => 'idling'),
    getAcpServerOptions: vi.fn(async () => ({
      modes: [{ id: 'build', name: 'Build' }],
      models: [{ id: 'mimo', name: 'MiMo' }],
      currentModeId: 'build',
      currentModelId: 'mimo',
      probedAt: '2026-11-30T00:00:00.000Z',
    })),
  },
}));

vi.mock('../workflow/capability.js', () => ({
  getAvailableServerTypes: vi.fn(async () => ['opencode', 'kimi_code']),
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
const { getAvailableServerTypes } = await import('../workflow/capability.js');
const { workgroupService } = await import('./service.js');
const { Workgroup } = await import('../../models/workgroup.js');
const { WorkgroupMember } = await import('../../models/workgroup-member.js');
const { WorkgroupMessage } = await import('../../models/workgroup-message.js');
const { WorkgroupMessageRead } = await import('../../models/workgroup-message-read.js');
const { Session } = await import('../../models/session.js');

let server: MongoMemoryServer;
const USER_ID = '507f1f77bcf86cd799439011';
const CONTROLLER_ID = '507f1f77bcf86cd799439013';

async function createGroup(): Promise<{ groupId: string; callerSessionId: string }> {
  const callerSessionId = new mongoose.Types.ObjectId().toString();
  await Session.create({
    _id: callerSessionId,
    userId: USER_ID,
    controllerId: CONTROLLER_ID,
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    workspaceId: '507f1f77bcf86cd799439012',
    controllerWorkspaceId: '507f1f77bcf86cd799439014',
    currentModeId: 'mode-1',
    currentModelId: 'model-1',
    status: 'idling',
  });
  const group = await workgroupService.create(USER_ID, callerSessionId, {
    name: 'Alpha',
    goal: 'ship it',
  });
  return { groupId: group.workgroupId, callerSessionId };
}

function lastCreateInput() {
  const calls = vi.mocked(sessionService.create).mock.calls;
  return calls[calls.length - 1][1] as Record<string, unknown>;
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-workgroup-member-config-test'));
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
  vi.mocked(getAvailableServerTypes).mockResolvedValue(['opencode', 'kimi_code']);
  vi.mocked(sessionService.create).mockReset().mockImplementation(
    async () => ({ id: '507f1f77bcf86cd7994390a1' }) as never,
  );
  vi.mocked(sessionService.addMessage).mockReset().mockResolvedValue({} as never);
  vi.mocked(sessionService.close).mockReset().mockResolvedValue(true as never);
  vi.mocked(sessionService.getAcpServerOptions).mockReset().mockResolvedValue({
    modes: [{ id: 'build', name: 'Build' }],
    models: [{ id: 'mimo', name: 'MiMo' }],
    currentModeId: 'build',
    currentModelId: 'mimo',
    probedAt: '2026-11-30T00:00:00.000Z',
  } as never);
  await Promise.all([
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    WorkgroupMessage.deleteMany({}),
    WorkgroupMessageRead.deleteMany({}),
    Session.deleteMany({}),
  ]);
  // F44：seed 存活会话供激活前存活校验
  await Session.create({
    _id: '507f1f77bcf86cd7994390a1',
    userId: USER_ID,
    controllerId: CONTROLLER_ID,
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    controllerWorkspaceId: '507f1f77bcf86cd799439014',
    status: 'idling',
  });
});

describe('role_create 成员配置快照（API-WGC*）', () => {
  it('三项全传 → 快照落库并驱动会话 acp:start', async () => {
    const { groupId } = await createGroup();
    const result = await workgroupService.createMember(USER_ID, groupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
      acpServerType: 'kimi_code',
      modeId: 'build',
      modelId: 'mimo',
    });

    expect(result.agentConfig).toEqual({
      acpServerType: 'kimi_code',
      modeId: 'build',
      modelId: 'mimo',
    });
    expect(lastCreateInput()).toMatchObject({
      acpServerType: 'kimi_code',
      modeId: 'build',
      modelId: 'mimo',
    });
    const member = await WorkgroupMember.findOne({ workgroupId: groupId, slug: 'dev' }).lean();
    expect(member).toMatchObject({
      state: 'ACTIVE',
      agentConfig: { acpServerType: 'kimi_code', modeId: 'build', modelId: 'mimo' },
    });
  });

  it('mode_id/model_id 传空串 → 不覆盖 mode/model（快照透出一致）', async () => {
    const { groupId } = await createGroup();
    await workgroupService.createMember(USER_ID, groupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
      acpServerType: 'kimi_code',
      modeId: '',
      modelId: '',
    });
    const input = lastCreateInput();
    expect(input.acpServerType).toBe('kimi_code');
    expect(input).not.toHaveProperty('modeId');
    expect(input).not.toHaveProperty('modelId');
    const member = await WorkgroupMember.findOne({ workgroupId: groupId, slug: 'dev' }).lean();
    expect(member!.agentConfig).toMatchObject({ acpServerType: 'kimi_code', modeId: '', modelId: '' });
  });

  it('三项只传部分 → INVALID_PARAMS 且无成员行', async () => {
    const { groupId } = await createGroup();
    await expect(
      workgroupService.createMember(USER_ID, groupId, {
        slug: 'dev',
        subject: '开发',
        initialPrompt: '实现',
        acpServerType: 'kimi_code',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(await WorkgroupMember.countDocuments({ workgroupId: groupId, slug: 'dev' })).toBe(0);
  });

  it('不可用 harness / mode / model → 硬拒绝且无成员行', async () => {
    const { groupId } = await createGroup();
    await expect(
      workgroupService.createMember(USER_ID, groupId, {
        slug: 'a',
        subject: 's',
        initialPrompt: 'x',
        acpServerType: 'nope',
        modeId: '',
        modelId: '',
      }),
    ).rejects.toMatchObject({ code: 'HARNESS_NOT_AVAILABLE' });
    await expect(
      workgroupService.createMember(USER_ID, groupId, {
        slug: 'b',
        subject: 's',
        initialPrompt: 'x',
        acpServerType: 'kimi_code',
        modeId: 'unknown',
        modelId: '',
      }),
    ).rejects.toMatchObject({ code: 'MODE_NOT_AVAILABLE' });
    await expect(
      workgroupService.createMember(USER_ID, groupId, {
        slug: 'c',
        subject: 's',
        initialPrompt: 'x',
        acpServerType: 'kimi_code',
        modeId: '',
        modelId: 'unknown',
      }),
    ).rejects.toMatchObject({ code: 'MODEL_NOT_AVAILABLE' });
    expect(
      await WorkgroupMember.countDocuments({ workgroupId: groupId, slug: { $in: ['a', 'b', 'c'] } }),
    ).toBe(0);
  });

  it('清单为空（探测不到）时跳过 mode/model 命中校验', async () => {
    const { groupId } = await createGroup();
    vi.mocked(sessionService.getAcpServerOptions).mockResolvedValueOnce({
      modes: [],
      models: [],
      currentModeId: null,
      currentModelId: null,
      probedAt: null,
    } as never);
    await expect(
      workgroupService.createMember(USER_ID, groupId, {
        slug: 'dev',
        subject: '开发',
        initialPrompt: '实现',
        acpServerType: 'kimi_code',
        modeId: 'whatever',
        modelId: 'whatever',
      }),
    ).resolves.toMatchObject({ slug: 'dev' });
  });

  it('三项全不传 → 继承组默认（不触发能力探测）', async () => {
    const { groupId } = await createGroup();
    await workgroupService.createMember(USER_ID, groupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    expect(getAvailableServerTypes).not.toHaveBeenCalled();
    expect(lastCreateInput()).toMatchObject({
      acpServerType: 'opencode',
      modeId: 'mode-1',
      modelId: 'model-1',
    });
    const member = await WorkgroupMember.findOne({ workgroupId: groupId, slug: 'dev' }).lean();
    expect(member!.agentConfig ?? null).toBeNull();
  });

  it('会话创建成功后回写 worktreePath/worktreeBranch 到成员行', async () => {
    const { groupId } = await createGroup();
    vi.mocked(sessionService.create).mockResolvedValueOnce({
      id: '507f1f77bcf86cd7994390a1',
      worktreePath: '/home/fake/.zag/worktrees/alpha/dev-abcd1234',
      worktreeBranch: 'alpha/dev-abcd1234',
    } as never);
    await workgroupService.createMember(USER_ID, groupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    const member = await WorkgroupMember.findOne({ workgroupId: groupId, slug: 'dev' }).lean();
    expect(member).toMatchObject({
      worktreePath: '/home/fake/.zag/worktrees/alpha/dev-abcd1234',
      worktreeBranch: 'alpha/dev-abcd1234',
      worktreeCleanupState: 'NONE',
    });
  });

  it('FAILED 重试可更新快照', async () => {
    const { groupId } = await createGroup();
    vi.mocked(sessionService.create).mockRejectedValueOnce(new Error('spawn failed'));
    await expect(
      workgroupService.createMember(USER_ID, groupId, {
        slug: 'dev',
        subject: '开发',
        initialPrompt: '实现',
        acpServerType: 'kimi_code',
        modeId: 'build',
        modelId: 'mimo',
      }),
    ).rejects.toMatchObject({ code: 'WORKGROUP_MEMBER_START_FAILED' });
    await workgroupService.createMember(USER_ID, groupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
      acpServerType: 'opencode',
      modeId: '',
      modelId: '',
    });
    const member = await WorkgroupMember.findOne({ workgroupId: groupId, slug: 'dev' }).lean();
    expect(member).toMatchObject({
      state: 'ACTIVE',
      agentConfig: { acpServerType: 'opencode', modeId: '', modelId: '' },
    });
  });
});

describe('workgroups(archived) 过滤（API-WGAR1）', () => {
  it('省略 = 全部、true = 仅归档、false = 仅活跃', async () => {
    const { groupId: activeId } = await createGroup();
    const { groupId: archivedId } = await createGroup();
    const { groupId: deletedId } = await createGroup();
    await workgroupService.archive(USER_ID, archivedId);
    await workgroupService.delete(USER_ID, deletedId, { destroyWorktrees: false });

    const all = await workgroupService.listViews(USER_ID);
    const active = await workgroupService.listViews(USER_ID, false);
    const archived = await workgroupService.listViews(USER_ID, true);
    expect(all.map((view) => view.id).sort()).toEqual([activeId, archivedId].sort());
    expect(active.map((view) => view.id)).toEqual([activeId]);
    expect(archived.map((view) => view.id)).toEqual([archivedId]);
  });

  it('archive/delete 的 destroyWorktrees 开关透传到清理链路（不影响归档结果）', async () => {
    const { groupId } = await createGroup();
    // 无 worktree 成员：清理零结果，归档照常成功
    const archived = await workgroupService.archive(USER_ID, groupId, { destroyWorktrees: true });
    expect(archived.status).toBe('ARCHIVED');
    const deleted = await workgroupService.delete(USER_ID, groupId, { destroyWorktrees: true });
    expect(deleted).toBe(true);
  });
});
