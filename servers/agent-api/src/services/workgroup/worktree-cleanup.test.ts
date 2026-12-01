import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const hoisted = vi.hoisted(() => ({
  commands: [] as Array<{ type?: string; [key: string]: unknown }>,
  results: new Map<string, string>(),
  /** type → 返回结果（null = 不应答，模拟超时） */
  handlers: new Map<string, (() => { success: boolean; error?: string }) | null>(),
  /** 动态裁决（优先于 handlers；返回 null = 不应答） */
  resolver: null as
    | null
    | ((type: string, payload: Record<string, unknown>) => { success: boolean; error?: string } | null),
}));

vi.mock('../../middleware/publish.js', () => ({
  publish: vi.fn(async (_channel: string, payload: { type?: string; requestId?: string }) => {
    hoisted.commands.push(payload as { type?: string });
    const type = String(payload.type);
    let result: { success: boolean; error?: string } | null;
    if (hoisted.resolver) {
      result = hoisted.resolver(type, payload as Record<string, unknown>);
    } else {
      const handler = hoisted.handlers.get(type);
      if (handler === null) return;
      result = handler ? handler() : { success: true };
    }
    if (result === null) return;
    const keyPrefix =
      type === 'git:worktree:remove'
        ? 'git:worktree:remove'
        : type === 'fs:remove-dir'
          ? 'fs:remove-dir'
          : type;
    hoisted.results.set(`${keyPrefix}:${payload.requestId}`, JSON.stringify(result));
  }),
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({
    get: async (key: string) => hoisted.results.get(key) ?? null,
    del: async (key: string) => {
      hoisted.results.delete(key);
      return 1;
    },
  }),
}));

vi.mock('../session.js', () => ({
  sessionService: {
    close: vi.fn(async () => true),
  },
}));

const { sessionService } = await import('../session.js');
const {
  listWorkgroupWorktrees,
  destroyMemberWorktree,
  destroyGroupWorktrees,
  isWorktreePathInScope,
} = await import('./worktree-cleanup.js');
const { Workgroup } = await import('../../models/workgroup.js');
const { WorkgroupMember, HUMAN_SLUG, ORCHESTRATOR_SLUG } = await import(
  '../../models/workgroup-member.js'
);
const { WorkgroupMessage } = await import('../../models/workgroup-message.js');
const { WorkgroupMessageRead } = await import('../../models/workgroup-message-read.js');
const { Session } = await import('../../models/session.js');
const { Controller } = await import('../../models/controller.js');
const { ControllerWorkspace } = await import('../../models/controller-workspace.js');

let server: MongoMemoryServer;
const USER_ID = new mongoose.Types.ObjectId();
const TENANT_ID = USER_ID;
const WORKSPACE_ID = new mongoose.Types.ObjectId();
const CONTROLLER_ID = new mongoose.Types.ObjectId();
const CONTROLLER_WORKSPACE_ID = new mongoose.Types.ObjectId();
const HOME_DIR = '/home/fake';
const WORKTREE_PATH = `${HOME_DIR}/.zag/worktrees/ws-one/dev-abc123`;

async function seedGroup(): Promise<{ groupId: string; controller: unknown }> {
  const controller = await Controller.create({
    _id: CONTROLLER_ID,
    userId: USER_ID,
    tenantId: TENANT_ID,
    hostname: 'fake-host',
    name: 'fake',
    type: 'local',
    status: 'online',
    keyId: new mongoose.Types.ObjectId(),
    version: '2.0.0',
    homeDir: HOME_DIR,
    platform: 'linux',
    worktreeDir: '~/.zag/worktrees',
  });
  await ControllerWorkspace.create({
    _id: CONTROLLER_WORKSPACE_ID,
    userId: USER_ID,
    tenantId: TENANT_ID,
    controllerId: CONTROLLER_ID,
    name: 'ws-one',
    path: '/home/fake/ws-one',
    isEnabled: true,
  });
  const group = await Workgroup.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workspaceId: WORKSPACE_ID,
    controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
    controllerId: CONTROLLER_ID,
    name: 'Alpha',
    goal: 'ship it',
    agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
    status: 'ACTIVE',
  });
  return { groupId: String(group._id), controller };
}

interface MemberSeed {
  slug: string;
  kind?: 'MEMBER' | 'ORCHESTRATOR' | 'HUMAN';
  state?: 'CREATING' | 'ACTIVE' | 'DESTROYED' | 'FAILED';
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  cleanupState?: 'NONE' | 'PENDING' | 'FAILED' | 'REMOVED';
  sessionId?: string | null;
  agentConfig?: { acpServerType: string; modeId?: string; modelId?: string };
}

async function seedMember(groupId: string, seed: MemberSeed) {
  return WorkgroupMember.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workgroupId: groupId,
    slug: seed.slug,
    kind: seed.kind ?? 'MEMBER',
    subject: seed.slug,
    initialPrompt: '',
    state: seed.state ?? 'ACTIVE',
    sessionId: seed.sessionId ?? null,
    ...(seed.worktreePath !== undefined ? { worktreePath: seed.worktreePath } : {}),
    ...(seed.worktreeBranch !== undefined ? { worktreeBranch: seed.worktreeBranch } : {}),
    ...(seed.cleanupState !== undefined ? { worktreeCleanupState: seed.cleanupState } : {}),
    ...(seed.agentConfig ? { agentConfig: seed.agentConfig } : {}),
  });
}

async function seedSession(
  status: 'creating' | 'connecting' | 'idling' | 'running' | 'disconnected' | 'ended',
  worktreePath: string | null,
) {
  return Session.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    controllerId: CONTROLLER_ID,
    controllerName: 'fake',
    acpServerType: 'opencode',
    workspaceId: WORKSPACE_ID,
    controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
    status,
    ...(worktreePath ? { worktreePath, worktreeBranch: 'ws-one/dev' } : {}),
  });
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-workgroup-worktree-cleanup-test'));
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
  hoisted.commands.length = 0;
  hoisted.results.clear();
  hoisted.handlers.clear();
  hoisted.resolver = null;
  vi.mocked(sessionService.close).mockResolvedValue(true as never);
  await Promise.all([
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    WorkgroupMessage.deleteMany({}),
    WorkgroupMessageRead.deleteMany({}),
    Session.deleteMany({}),
    Controller.deleteMany({}),
    ControllerWorkspace.deleteMany({}),
  ]);
});

describe('isWorktreePathInScope（路径守卫）', () => {
  const context = {
    scopePrefix: '/home/fake/.zag/worktrees/ws-one/',
    controller: { platform: 'linux' },
  } as never;

  it('作用域内为 true，越界/空为 false', () => {
    expect(isWorktreePathInScope(context, `${WORKTREE_PATH}`)).toBe(true);
    expect(isWorktreePathInScope(context, '/home/fake/.zag/worktrees/other/dev')).toBe(false);
    expect(isWorktreePathInScope(context, '/tmp/evil')).toBe(false);
    expect(isWorktreePathInScope(context, '')).toBe(false);
    expect(isWorktreePathInScope({ scopePrefix: null } as never, WORKTREE_PATH)).toBe(false);
  });

  it('兼容 `~/` 未展开路径（按 controller.homeDir 展开后比对）', () => {
    const tildeContext = {
      scopePrefix: '/home/fake/.zag/worktrees/ws-one/',
      controller: { platform: 'linux', homeDir: HOME_DIR },
    } as never;
    expect(
      isWorktreePathInScope(tildeContext, '~/.zag/worktrees/ws-one/dev-abc123'),
    ).toBe(true);
    expect(isWorktreePathInScope(tildeContext, '~/.zag/worktrees/ws-two/dev')).toBe(false);
  });
});

describe('listWorkgroupWorktrees（API-WGWT1）', () => {
  it('包含已销毁成员、回填存量登记、排除 HUMAN 与无 worktree 成员', async () => {
    const { groupId } = await seedGroup();
    await seedMember(groupId, {
      slug: HUMAN_SLUG,
      kind: 'HUMAN',
      state: 'ACTIVE',
    });
    const running = await seedSession('idling', WORKTREE_PATH);
    await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/dev',
      sessionId: String(running._id),
      agentConfig: { acpServerType: 'kimi_code', modeId: '', modelId: '' },
    });
    // 存量成员：无 worktreePath，sessionId 指向带 worktree 的会话 → 自动补登记
    const legacySession = await seedSession('ended', '/home/fake/.zag/worktrees/ws-one/qa-def456');
    await seedMember(groupId, { slug: 'qa', sessionId: String(legacySession._id) });
    // 无 worktree 且 NONE → 不出行
    await seedMember(groupId, { slug: 'idle' });
    // 已销毁但登记了 worktree → 出行
    await seedMember(groupId, {
      slug: 'old',
      kind: 'ORCHESTRATOR',
      state: 'DESTROYED',
      worktreePath: '/home/fake/.zag/worktrees/ws-one/orch-000',
      cleanupState: 'REMOVED',
    });

    const rows = await listWorkgroupWorktrees(String(USER_ID), groupId);
    expect(rows.map((row) => row.memberSlug).sort()).toEqual(['dev', 'old', 'qa']);
    const dev = rows.find((row) => row.memberSlug === 'dev')!;
    expect(dev).toMatchObject({
      kind: 'MEMBER',
      memberState: 'ACTIVE',
      sessionStatus: 'idling',
      acpServerType: 'kimi_code',
      cleanupState: 'NONE',
    });
    const qa = rows.find((row) => row.memberSlug === 'qa')!;
    expect(qa.worktreePath).toBe('/home/fake/.zag/worktrees/ws-one/qa-def456');
    expect(qa.sessionStatus).toBe('ended');
    const legacyRow = await WorkgroupMember.findOne({ workgroupId: groupId, slug: 'qa' }).lean();
    expect(legacyRow).toMatchObject({
      worktreePath: '/home/fake/.zag/worktrees/ws-one/qa-def456',
      worktreeBranch: 'ws-one/dev',
    });
    const old = rows.find((row) => row.memberSlug === 'old')!;
    expect(old.cleanupState).toBe('REMOVED');
    expect(old.acpServerType).toBe('opencode');
  });

  it('不可见/不存在/已删除 → []', async () => {
    expect(await listWorkgroupWorktrees(String(USER_ID), new mongoose.Types.ObjectId().toString()))
      .toEqual([]);
    expect(await listWorkgroupWorktrees(String(USER_ID), 'not-an-id')).toEqual([]);
  });
});

describe('destroyMemberWorktree（API-WGWT2/4/5/6/7）', () => {
  it('先停后删：关闭活跃会话后下发 force 强删，成功置 REMOVED', async () => {
    const { groupId } = await seedGroup();
    const session = await seedSession('idling', WORKTREE_PATH);
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/dev',
      sessionId: String(session._id),
    });

    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result).toMatchObject({ destroyed: 1, failed: 0, skipped: 0 });
    expect(sessionService.close).toHaveBeenCalledWith(
      String(session._id),
      String(USER_ID),
      expect.objectContaining({ suppressFallback: true, reason: 'workgroup_worktree_destroy' }),
    );
    expect(hoisted.commands.map((command) => command.type)).toEqual(['git:worktree:remove']);
    expect(hoisted.commands[0]).toMatchObject({ force: true, worktreePath: WORKTREE_PATH });

    const row = await WorkgroupMember.findById(member._id).lean();
    expect(row).toMatchObject({ worktreeCleanupState: 'REMOVED' });
    expect(row!.worktreeRemovedAt).toBeInstanceOf(Date);
    expect(row!.worktreeCleanupError).toBeNull();
    // 会话文档保留（只读回看）
    expect(await Session.findById(session._id)).not.toBeNull();
  });

  it('REMOVED 终态幂等跳过，重复销毁零命令', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
      cleanupState: 'REMOVED',
    });
    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result).toMatchObject({ destroyed: 0, failed: 0, skipped: 1 });
    expect(result.results[0]).toMatchObject({ skipped: true, success: false });
    expect(hoisted.commands).toHaveLength(0);
  });

  it('无 worktreePath → 幂等跳过（不发命令）', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, { slug: 'dev' });
    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result.results[0]).toMatchObject({ skipped: true });
    expect(hoisted.commands).toHaveLength(0);
  });

  it('HUMAN → INVALID_PARAMS（不发命令）', async () => {
    const { groupId } = await seedGroup();
    const human = await seedMember(groupId, {
      slug: HUMAN_SLUG,
      kind: 'HUMAN',
      worktreePath: WORKTREE_PATH,
    });
    await expect(
      destroyMemberWorktree(String(USER_ID), groupId, String(human._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(hoisted.commands).toHaveLength(0);
  });

  it('越界路径 → 逐字拒绝且不改 cleanupState，不发命令', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: '/tmp/evil-worktree',
    });
    await expect(
      destroyMemberWorktree(String(USER_ID), groupId, String(member._id)),
    ).rejects.toThrowError('worktree path is not managed by this workspace');
    const row = await WorkgroupMember.findById(member._id).lean();
    expect(row!.worktreeCleanupState).toBe('NONE');
    expect(row!.worktreeCleanupAttemptedAt ?? null).toBeNull();
    expect(hoisted.commands).toHaveLength(0);
  });

  it('git 删除失败 → fs 回退成功置 REMOVED（目录不存在亦视为成功）', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
    });
    hoisted.handlers.set('git:worktree:remove', () => ({
      success: false,
      error: 'directory does not exist',
    }));
    hoisted.handlers.set('fs:remove-dir', () => ({ success: true }));

    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result).toMatchObject({ destroyed: 1 });
    expect(hoisted.commands.map((command) => command.type)).toEqual([
      'git:worktree:remove',
      'fs:remove-dir',
    ]);
    expect((await WorkgroupMember.findById(member._id).lean())!.worktreeCleanupState).toBe(
      'REMOVED',
    );
  });

  it('双失败 → FAILED + cleanupError（待清理），重试成功置 REMOVED', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
    });
    hoisted.handlers.set('git:worktree:remove', () => ({ success: false, error: 'locked' }));
    hoisted.handlers.set('fs:remove-dir', () => ({ success: false, error: 'permission denied' }));

    const failed = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(failed).toMatchObject({ destroyed: 0, failed: 1, skipped: 0 });
    expect(failed.results[0].error).toContain('permission denied');
    const failedRow = await WorkgroupMember.findById(member._id).lean();
    expect(failedRow).toMatchObject({
      worktreeCleanupState: 'FAILED',
      worktreeCleanupError: expect.stringContaining('permission denied'),
    });

    hoisted.commands.length = 0;
    hoisted.handlers.set('git:worktree:remove', () => ({ success: true }));
    const retried = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(retried).toMatchObject({ destroyed: 1, failed: 0 });
    expect((await WorkgroupMember.findById(member._id).lean())!.worktreeCleanupState).toBe(
      'REMOVED',
    );
  });

  it('控制器离线 → 快速 FAILED（不阻塞）', async () => {
    const { groupId } = await seedGroup();
    await Controller.updateOne({ _id: CONTROLLER_ID }, { $set: { status: 'offline' } });
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
    });
    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result).toMatchObject({ failed: 1 });
    expect(result.results[0].error).toBe('controller offline');
    expect(hoisted.commands).toHaveLength(0);
  });
});

describe('destroyGroupWorktrees（API-WGWT3/5）', () => {
  it('批量逐项独立：一成功一失败，统计与结果正确', async () => {
    const { groupId } = await seedGroup();
    const ok = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
    });
    const bad = await seedMember(groupId, {
      slug: 'qa',
      worktreePath: '/home/fake/.zag/worktrees/ws-one/qa-def456',
    });
    // 按路径区分成功/失败（fs 回退统一失败）
    hoisted.resolver = (type, payload) => {
      if (type === 'git:worktree:remove') {
        return payload.worktreePath === WORKTREE_PATH
          ? { success: true }
          : { success: false, error: 'boom' };
      }
      if (type === 'fs:remove-dir') return { success: false, error: 'still boom' };
      return { success: true };
    };

    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result.destroyed).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.skipped).toBe(0);
    const okRow = await WorkgroupMember.findById(ok._id).lean();
    const badRow = await WorkgroupMember.findById(bad._id).lean();
    expect(okRow!.worktreeCleanupState).toBe('REMOVED');
    expect(badRow!.worktreeCleanupState).toBe('FAILED');
    expect(badRow!.worktreeCleanupError).toBeTruthy();
  });

  it('批量中混入 REMOVED/PENDING 行 → skipped 计数，跳过项零命令', async () => {
    const { groupId } = await seedGroup();
    await seedMember(groupId, {
      slug: 'done',
      worktreePath: '/home/fake/.zag/worktrees/ws-one/done-111',
      cleanupState: 'REMOVED',
    });
    await seedMember(groupId, {
      slug: 'flying',
      worktreePath: '/home/fake/.zag/worktrees/ws-one/fly-222',
      cleanupState: 'PENDING',
    });
    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result).toMatchObject({ destroyed: 0, failed: 0, skipped: 2 });
    expect(hoisted.commands).toHaveLength(0);
  });

  it('无登记 worktree → 零结果', async () => {
    const { groupId } = await seedGroup();
    await seedMember(groupId, { slug: 'dev' });
    await expect(destroyGroupWorktrees(String(USER_ID), groupId)).resolves.toEqual({
      destroyed: 0,
      failed: 0,
      skipped: 0,
      results: [],
    });
  });
});
