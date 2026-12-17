import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const hoisted = vi.hoisted(() => ({
  commands: [] as Array<{ type?: string; [key: string]: unknown }>,
  logs: [] as Array<{ level: string; fields: Record<string, unknown>; msg: string }>,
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

// 日志内存 sink（infra §5.1：销毁开始/成功/失败、越界拒绝安全信号）
vi.mock('../../observability/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../observability/logger.js')>();
  const sink = {
    debug: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'debug', fields, msg }),
    info: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'info', fields, msg }),
    warn: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'warn', fields, msg }),
    error: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'error', fields, msg }),
    fatal: (fields: Record<string, unknown>, msg: string) =>
      hoisted.logs.push({ level: 'fatal', fields, msg }),
    child: () => sink,
  };
  return { ...actual, logger: sink };
});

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
  destroySharedWorktree,
  getSharedWorktree,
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
const { WorkingDirectory } = await import('../../models/working-directory.js');
const { runWithWorkspace } = await import('../workspace-context.js');

let server: MongoMemoryServer;
const USER_ID = new mongoose.Types.ObjectId();
const TENANT_ID = USER_ID;
const WORKSPACE_ID = new mongoose.Types.ObjectId();
const CONTROLLER_ID = new mongoose.Types.ObjectId();
const CONTROLLER_WORKSPACE_ID = new mongoose.Types.ObjectId();
const HOME_DIR = '/home/fake';
const WORKTREE_PATH = `${HOME_DIR}/.zag/worktrees/ws-one/dev-abc123`;

interface GroupSeed {
  platform?: string;
  homeDir?: string;
  workspacePath?: string;
  worktreeDir?: string;
}

async function seedGroup(
  overrides: GroupSeed = {},
): Promise<{ groupId: string; controller: unknown }> {
  let controller = await Controller.findById(CONTROLLER_ID).lean();
  if (!controller) {
    controller = await Controller.create({
      _id: CONTROLLER_ID,
      userId: USER_ID,
      tenantId: TENANT_ID,
      hostname: 'fake-host',
      name: 'fake',
      type: 'local',
      status: 'online',
      keyId: new mongoose.Types.ObjectId(),
      version: '2.0.0',
      homeDir: overrides.homeDir ?? HOME_DIR,
      platform: overrides.platform ?? 'linux',
      worktreeDir: overrides.worktreeDir ?? '~/.zag/worktrees',
    });
  }
  const workspaceExists = await WorkingDirectory.findById(CONTROLLER_WORKSPACE_ID).lean();
  if (!workspaceExists) {
    await WorkingDirectory.create({
      _id: CONTROLLER_WORKSPACE_ID,
      userId: USER_ID,
      tenantId: TENANT_ID,
      controllerId: CONTROLLER_ID,
      name: 'ws-one',
      path: overrides.workspacePath ?? '/home/fake/ws-one',
      isEnabled: true,
    });
  }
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
  worktreeMode?: 'INHERIT' | 'ISOLATED' | 'WORKSPACE';
  worktreeScope?: 'GROUP_SHARED' | 'MEMBER_ISOLATED' | null;
  cleanupState?: 'NONE' | 'PENDING' | 'FAILED' | 'REMOVED';
  cleanupAttemptedAt?: Date | null;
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
    // Issue #760：显式写入生效范围；未给且有路径的成员按独立副本语义建夹具
    ...(seed.worktreeScope !== undefined
      ? { worktreeScope: seed.worktreeScope }
      : seed.worktreePath
        ? { worktreeScope: 'MEMBER_ISOLATED' }
        : {}),
    ...(seed.worktreeMode ? { worktreeMode: seed.worktreeMode } : {}),
    ...(seed.worktreePath !== undefined ? { worktreePath: seed.worktreePath } : {}),
    ...(seed.worktreeBranch !== undefined ? { worktreeBranch: seed.worktreeBranch } : {}),
    ...(seed.cleanupState !== undefined ? { worktreeCleanupState: seed.cleanupState } : {}),
    ...(seed.cleanupAttemptedAt !== undefined
      ? { worktreeCleanupAttemptedAt: seed.cleanupAttemptedAt }
      : {}),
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
  hoisted.logs.length = 0;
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
    WorkingDirectory.deleteMany({}),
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

  it('win32：scopePrefix 与路径按同一平台口径小写归一后比较', () => {
    const winContext = {
      scopePrefix: 'c:/users/foo/.zag/worktrees/ws-one/',
      controller: { platform: 'win32', homeDir: 'C:\\Users\\Foo' },
    } as never;
    expect(
      isWorktreePathInScope(winContext, 'C:\\Users\\Foo\\.zag\\worktrees\\ws-one\\dev-abc123'),
    ).toBe(true);
    expect(isWorktreePathInScope(winContext, 'D:\\other\\dev')).toBe(false);
    // 未平台归一的 scopePrefix（大小写保留）会误拒——锁定 loadContext 必须归一
    const unnormalized = {
      scopePrefix: 'C:/Users/Foo/.zag/worktrees/ws-one/',
      controller: { platform: 'win32', homeDir: 'C:\\Users\\Foo' },
    } as never;
    expect(
      isWorktreePathInScope(unnormalized, 'C:\\Users\\Foo\\.zag\\worktrees\\ws-one\\dev-abc123'),
    ).toBe(false);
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
      expect.objectContaining({
        suppressFallback: true,
        reason: 'workgroup_worktree_destroy',
        waitForStopAck: true,
      }),
    );
    expect(hoisted.commands.map((command) => command.type)).toEqual(['git:worktree:remove']);
    expect(hoisted.commands[0]).toMatchObject({ force: true, worktreePath: WORKTREE_PATH });

    const row = await WorkgroupMember.findById(member._id).lean();
    expect(row).toMatchObject({ worktreeCleanupState: 'REMOVED' });
    expect(row!.worktreeRemovedAt).toBeInstanceOf(Date);
    expect(row!.worktreeCleanupError).toBeNull();
    // 会话文档保留（只读回看）
    expect(await Session.findById(session._id)).not.toBeNull();

    // infra §5.1 审计日志：开始/成功均带 memberId、workgroupId、path
    const startLog = hoisted.logs.find(
      (entry) => entry.level === 'info' && entry.msg === 'worktree destroy started',
    );
    expect(startLog?.fields).toMatchObject({
      memberId: String(member._id),
      workgroupId: groupId,
      worktreePath: WORKTREE_PATH,
    });
    const successLog = hoisted.logs.find(
      (entry) => entry.level === 'info' && entry.msg === 'worktree destroy succeeded',
    );
    expect(successLog?.fields).toMatchObject({
      memberId: String(member._id),
      workgroupId: groupId,
      worktreePath: WORKTREE_PATH,
    });
  });

  it('win32 控制器：scopePrefix 平台归一后正常销毁（回归：不再必然老界拒）', async () => {
    const WIN_HOME = 'C:\\Users\\Foo';
    const WIN_PATH = 'C:\\Users\\Foo\\.zag\\worktrees\\ws-one\\dev-abc123';
    const { groupId } = await seedGroup({
      platform: 'win32',
      homeDir: WIN_HOME,
      workspacePath: 'C:\\Users\\Foo\\ws-one',
    });
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WIN_PATH,
      worktreeBranch: 'ws-one/dev',
    });

    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result).toMatchObject({ destroyed: 1, failed: 0, skipped: 0, rejected: 0 });
    expect(hoisted.commands.map((command) => command.type)).toEqual(['git:worktree:remove']);
    expect(hoisted.commands[0]).toMatchObject({ force: true, worktreePath: WIN_PATH });
    expect((await WorkgroupMember.findById(member._id).lean())!.worktreeCleanupState).toBe(
      'REMOVED',
    );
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

  it('无独立副本（scope=null）→ INVALID_PARAMS（不发命令）', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, { slug: 'dev' });
    await expect(
      destroyMemberWorktree(String(USER_ID), groupId, String(member._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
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
    ).rejects.toThrowError('worktree path is not managed by this working directory');
    const row = await WorkgroupMember.findById(member._id).lean();
    expect(row!.worktreeCleanupState).toBe('NONE');
    expect(row!.worktreeCleanupAttemptedAt ?? null).toBeNull();
    expect(hoisted.commands).toHaveLength(0);
    // 安全信号：越界拒绝必须 warn + code（infra §5.2 越界拒绝激增 critical）
    const rejectedLog = hoisted.logs.find(
      (entry) => entry.level === 'warn' && entry.fields.code === 'WORKTREE_PATH_INVALID',
    );
    expect(rejectedLog?.fields).toMatchObject({
      memberId: String(member._id),
      workgroupId: groupId,
      worktreePath: '/tmp/evil-worktree',
      code: 'WORKTREE_PATH_INVALID',
    });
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
    const failedLog = hoisted.logs.find(
      (entry) => entry.level === 'warn' && entry.msg === 'worktree destroy failed',
    );
    expect(failedLog?.fields).toMatchObject({
      memberId: String(member._id),
      workgroupId: groupId,
      worktreePath: WORKTREE_PATH,
    });
    expect(failedLog?.fields.err).toBeInstanceOf(Error);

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
      cleanupAttemptedAt: new Date(),
    });
    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result).toMatchObject({ destroyed: 0, failed: 0, skipped: 2 });
    expect(hoisted.commands).toHaveLength(0);
  });

  it('批量越界 → rejected 计数（不计 failed），状态不变且零命令', async () => {
    const { groupId } = await seedGroup();
    const evil = await seedMember(groupId, {
      slug: 'evil',
      worktreePath: '/tmp/evil-worktree',
    });
    const ok = await seedMember(groupId, { slug: 'dev', worktreePath: WORKTREE_PATH });

    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result).toMatchObject({ destroyed: 1, failed: 0, skipped: 0, rejected: 1 });
    const rejected = result.results.find((item) => item.memberSlug === 'evil');
    expect(rejected).toMatchObject({
      success: false,
      skipped: false,
      rejected: true,
      error: 'worktree path is not managed by this working directory',
    });
    const evilRow = await WorkgroupMember.findById(evil._id).lean();
    expect(evilRow!.worktreeCleanupState).toBe('NONE');
    expect(evilRow!.worktreeCleanupAttemptedAt ?? null).toBeNull();
    expect((await WorkgroupMember.findById(ok._id).lean())!.worktreeCleanupState).toBe('REMOVED');
    // 越界项零命令；成功项仅一条强删
    expect(hoisted.commands.map((command) => command.type)).toEqual(['git:worktree:remove']);
    expect(hoisted.commands[0]).toMatchObject({ worktreePath: WORKTREE_PATH });
  });

  it('无登记 worktree → 零结果', async () => {
    const { groupId } = await seedGroup();
    await seedMember(groupId, { slug: 'dev' });
    await expect(destroyGroupWorktrees(String(USER_ID), groupId)).resolves.toEqual({
      destroyed: 0,
      failed: 0,
      skipped: 0,
      rejected: 0,
      results: [],
      shared: null,
    });
  });
});

describe('只读工作区（全局工作区 developer）', () => {
  const READ_ONLY_CONTEXT = {
    id: '507f1f77bcf86cd7994390aa',
    tenantId: '507f1f77bcf86cd7994390bb',
    type: 'global' as const,
    role: 'developer' as const,
    readOnly: true,
    globalWorkspaceId: '507f1f77bcf86cd7994390aa',
  };

  it('单个/批量销毁一律拒绝且零副作用（命令/状态不变）', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
    });

    await runWithWorkspace(READ_ONLY_CONTEXT, async () => {
      await expect(
        destroyMemberWorktree(String(USER_ID), groupId, String(member._id)),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'global workspace is read-only' });
      await expect(
        destroyGroupWorktrees(String(USER_ID), groupId),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'global workspace is read-only' });
    });

    expect(hoisted.commands).toHaveLength(0);
    const row = await WorkgroupMember.findById(member._id).lean();
    expect(row!.worktreeCleanupState).toBe('NONE');
    expect(row!.worktreeCleanupAttemptedAt ?? null).toBeNull();
  });

  it('只读列表查询不受影响（读入口不拦截）', async () => {
    const { groupId } = await seedGroup();
    await seedMember(groupId, { slug: 'dev', worktreePath: WORKTREE_PATH });
    const readContext = {
      ...READ_ONLY_CONTEXT,
      id: String(WORKSPACE_ID),
      tenantId: String(TENANT_ID),
      globalWorkspaceId: String(WORKSPACE_ID),
    };
    const rows = await runWithWorkspace(readContext, () =>
      listWorkgroupWorktrees(String(USER_ID), groupId),
    );
    expect(rows.map((row) => row.memberSlug)).toContain('dev');
  });
});

describe('组共享 Worktree 读模型与清理（T-WGWTM13~18）', () => {
  const GROUP_WORKTREE_PATH = `${HOME_DIR}/.zag/worktrees/ws-one/Alpha/group-shared-abc12345`;
  const GROUP_BRANCH = 'ws-one/Alpha/group-shared-abc12345';

  async function seedSharedGroup(
    overrides: { status?: 'ACTIVE' | 'ARCHIVED'; cleanupState?: 'NONE' | 'PENDING' | 'FAILED' | 'REMOVED'; attemptedAt?: Date | null; path?: string | null } = {},
  ) {
    const { groupId } = await seedGroup();
    await Workgroup.updateOne(
      { _id: groupId },
      {
        $set: {
          worktreeMode: 'GROUP_SHARED',
          worktreePath:
            overrides.path === undefined ? GROUP_WORKTREE_PATH : overrides.path,
          worktreeBranch: GROUP_BRANCH,
          worktreeCleanupState: overrides.cleanupState ?? 'NONE',
          worktreeCleanupAttemptedAt: overrides.attemptedAt ?? null,
          status: overrides.status ?? 'ACTIVE',
        },
      },
    );
    return { groupId };
  }

  it('T-WGWTM13: 仅 GROUP_SHARED 返回共享行；REMOVED 保留快照；其他模式/无记录 null', async () => {
    const { groupId } = await seedSharedGroup();
    const shared = await getSharedWorktree(String(USER_ID), groupId);
    expect(shared).toMatchObject({
      worktreePath: GROUP_WORKTREE_PATH,
      worktreeBranch: GROUP_BRANCH,
      cleanupState: 'NONE',
      activeSessionCount: 0,
    });

    await Workgroup.updateOne(
      { _id: groupId },
      { $set: { worktreeCleanupState: 'REMOVED', worktreeRemovedAt: new Date() } },
    );
    const removed = await getSharedWorktree(String(USER_ID), groupId);
    expect(removed).toMatchObject({ worktreePath: GROUP_WORKTREE_PATH, cleanupState: 'REMOVED' });
    expect(removed?.removedAt).toBeTruthy();

    await Workgroup.updateOne(
      { _id: groupId },
      { $set: { worktreeMode: 'NONE', worktreePath: null } },
    );
    expect(await getSharedWorktree(String(USER_ID), groupId)).toBeNull();
    expect(
      await getSharedWorktree(String(USER_ID), new mongoose.Types.ObjectId().toString()),
    ).toBeNull();
  });

  it('T-WGWTM13: activeSessionCount 仅统计工作组内引用该路径的活跃会话', async () => {
    const { groupId } = await seedSharedGroup();
    const running = await seedSession('running', GROUP_WORKTREE_PATH);
    const member = await seedMember(groupId, {
      slug: 'shared',
      worktreeScope: 'GROUP_SHARED',
      worktreePath: GROUP_WORKTREE_PATH,
      worktreeBranch: null,
      sessionId: String(running._id),
    });
    // 已结束会话不计
    await seedSession('ended', GROUP_WORKTREE_PATH);
    expect(member._id).toBeTruthy();

    const shared = await getSharedWorktree(String(USER_ID), groupId);
    expect(shared?.activeSessionCount).toBe(1);
  });

  it('T-WGWTM14: ACTIVE 组单行销毁 → INVALID_STATE；批量 skipped 但处理成员', async () => {
    const { groupId } = await seedSharedGroup({ status: 'ACTIVE' });
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/dev',
    });

    await expect(destroySharedWorktree(String(USER_ID), groupId)).rejects.toThrow(
      '工作组仍在协作中，组共享 Worktree 只能在归档或删除时清理',
    );
    const group = await Workgroup.findById(groupId).lean();
    expect(group!.worktreeCleanupState).toBe('NONE');
    expect(hoisted.commands.map((command) => command.type)).not.toContain('git:worktree:remove');

    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result.shared).toMatchObject({ success: false, skipped: true, rejected: false });
    expect(result.results.map((item) => item.memberSlug)).toEqual(['dev']);
    expect((await WorkgroupMember.findById(member._id).lean())!.worktreeCleanupState).toBe(
      'REMOVED',
    );
    expect(result.skipped).toBe(1);
    expect(result.destroyed).toBe(1);
    const removePaths = hoisted.commands
      .filter((command) => command.type === 'git:worktree:remove')
      .map((command) => command.worktreePath);
    expect(removePaths).toEqual([WORKTREE_PATH]);
  });

  it('T-WGWTM14: 非组共享组 destroyShared → skipped（不误抛 INVALID_STATE）', async () => {
    const { groupId } = await seedGroup();
    const result = await destroySharedWorktree(String(USER_ID), groupId);
    expect(result).toMatchObject({ success: false, skipped: true, rejected: false });
    expect(hoisted.commands).toHaveLength(0);
  });

  it('T-WGWTM15: 归档后销毁——越界 rejected 状态不变、离线 FAILED、重试成功、再销毁 skipped', async () => {
    const { groupId } = await seedSharedGroup({ status: 'ARCHIVED' });

    // 越界：状态不变
    await Workgroup.updateOne(
      { _id: groupId },
      { $set: { worktreePath: '/tmp/evil-shared' } },
    );
    const rejected = await destroySharedWorktree(String(USER_ID), groupId);
    expect(rejected).toMatchObject({ success: false, skipped: false, rejected: true });
    expect((await Workgroup.findById(groupId).lean())!.worktreeCleanupState).toBe('NONE');

    // 恢复合法路径 + 控制器离线 → FAILED
    await Workgroup.updateOne(
      { _id: groupId },
      { $set: { worktreePath: GROUP_WORKTREE_PATH } },
    );
    await Controller.updateOne({ _id: CONTROLLER_ID }, { $set: { status: 'offline' } });
    const offline = await destroySharedWorktree(String(USER_ID), groupId);
    expect(offline).toMatchObject({ success: false, skipped: false, rejected: false });
    expect(offline.error).toBe('controller offline');
    expect((await Workgroup.findById(groupId).lean())!.worktreeCleanupState).toBe('FAILED');

    // 恢复在线 → 重试成功 REMOVED
    await Controller.updateOne({ _id: CONTROLLER_ID }, { $set: { status: 'online' } });
    const retried = await destroySharedWorktree(String(USER_ID), groupId);
    expect(retried).toMatchObject({ success: true, skipped: false, rejected: false });
    const removed = await Workgroup.findById(groupId).lean();
    expect(removed!.worktreeCleanupState).toBe('REMOVED');
    expect(removed!.worktreeCleanupError).toBeNull();
    expect(removed!.worktreeRemovedAt).toBeInstanceOf(Date);

    // 幂等：再次销毁 skipped 且不重复发命令
    const commandCount = hoisted.commands.length;
    const again = await destroySharedWorktree(String(USER_ID), groupId);
    expect(again).toMatchObject({ success: false, skipped: true });
    expect(hoisted.commands).toHaveLength(commandCount);
  });

  it('T-WGWTM16: PENDING 租约内 skipped；超租约 CAS 抢占并完成', async () => {
    const { groupId } = await seedSharedGroup({
      status: 'ARCHIVED',
      cleanupState: 'PENDING',
      attemptedAt: new Date(),
    });
    const inflight = await destroySharedWorktree(String(USER_ID), groupId);
    expect(inflight).toMatchObject({ success: false, skipped: true });
    expect(hoisted.commands).toHaveLength(0);

    await Workgroup.updateOne(
      { _id: groupId },
      { $set: { worktreeCleanupAttemptedAt: new Date(Date.now() - 3 * 60 * 1000) } },
    );
    const reclaimed = await destroySharedWorktree(String(USER_ID), groupId);
    expect(reclaimed).toMatchObject({ success: true, skipped: false });
    expect((await Workgroup.findById(groupId).lean())!.worktreeCleanupState).toBe('REMOVED');
  });

  it('T-WGWTM17: 批量组优先、shared 单独、统计含共享项、无成员也处理共享', async () => {
    const { groupId } = await seedSharedGroup({ status: 'ARCHIVED' });

    // 有成员：组共享 remove 必须先于成员 remove
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/dev',
    });
    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result).toMatchObject({ destroyed: 2, failed: 0, skipped: 0, rejected: 0 });
    expect(result.shared).toMatchObject({ success: true });
    expect(result.results.map((item) => item.memberSlug)).toEqual(['dev']);
    const removePaths = hoisted.commands
      .filter((command) => command.type === 'git:worktree:remove')
      .map((command) => command.worktreePath);
    expect(removePaths).toEqual([GROUP_WORKTREE_PATH, WORKTREE_PATH]);
    expect((await WorkgroupMember.findById(member._id).lean())!.worktreeCleanupState).toBe(
      'REMOVED',
    );

    // 无成员：仍有共享行 → 必须处理（不是 emptyResult 早退）
    const { groupId: noMemberGroup } = await seedSharedGroup({ status: 'ARCHIVED' });
    await WorkgroupMember.deleteMany({ workgroupId: noMemberGroup });
    hoisted.commands.length = 0;
    const onlyShared = await destroyGroupWorktrees(String(USER_ID), noMemberGroup);
    expect(onlyShared).toMatchObject({ destroyed: 1, failed: 0, skipped: 0, rejected: 0 });
    expect(onlyShared.results).toEqual([]);
    expect(onlyShared.shared).toMatchObject({ success: true });
  });

  it('T-WGWTM18: GROUP_SHARED 成员单行销毁 → INVALID_PARAMS 零副作用', async () => {
    const { groupId } = await seedSharedGroup({ status: 'ARCHIVED' });
    const member = await seedMember(groupId, {
      slug: 'shared-inherit',
      worktreeScope: 'GROUP_SHARED',
      worktreePath: GROUP_WORKTREE_PATH,
      worktreeBranch: null,
    });
    await expect(
      destroyMemberWorktree(String(USER_ID), groupId, String(member._id)),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(hoisted.commands).toHaveLength(0);
    expect((await WorkgroupMember.findById(member._id).lean())!.worktreeCleanupState).toBe('NONE');
  });

  it('T-WGWTM18: 成员行 activeSessionCount 恒 0/1 且列表不含组共享成员', async () => {
    const { groupId } = await seedSharedGroup();
    const running = await seedSession('idling', WORKTREE_PATH);
    await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/dev',
      sessionId: String(running._id),
    });
    await seedMember(groupId, {
      slug: 'shared',
      worktreeScope: 'GROUP_SHARED',
      worktreePath: GROUP_WORKTREE_PATH,
      worktreeBranch: null,
    });

    const rows = await listWorkgroupWorktrees(String(USER_ID), groupId);
    expect(rows.map((row) => row.memberSlug)).toEqual(['dev']);
    expect(rows[0].activeSessionCount).toBe(1);
  });
});

describe('稳定性加固：销毁终态 / 编排者保护 / cleanupRetryable（T-WGSTB13~18）', () => {
  it('T-WGSTB13: 销毁活跃成员先收敛 DESTROYED，再关闭会话与移除目录', async () => {
    const { groupId } = await seedGroup();
    const session = await seedSession('idling', WORKTREE_PATH);
    const member = await seedMember(groupId, {
      slug: 'dev',
      state: 'ACTIVE',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/dev',
      sessionId: String(session._id),
    });

    // 在 close 被调用的瞬间读成员行：必须已经是 DESTROYED（证明终态先于关闭会话）
    let stateAtClose: string | undefined;
    vi.mocked(sessionService.close).mockImplementationOnce(async () => {
      const row = await WorkgroupMember.findById(member._id).lean();
      stateAtClose = row?.state;
      return true as never;
    });

    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result.destroyed).toBe(1);

    const row = await WorkgroupMember.findById(member._id).lean();
    expect(row).toMatchObject({ state: 'DESTROYED', worktreeCleanupState: 'REMOVED' });
    expect(row?.destroyedAt).toBeInstanceOf(Date);
    // 先停后删：acp:stop（close 调用）先于 git:worktree:remove
    expect(sessionService.close).toHaveBeenCalled();
    expect(stateAtClose).toBe('DESTROYED');
    const commandTypes = hoisted.commands
      .map((command) => String(command.type))
      .filter((type) => type === 'git:worktree:remove' || type === 'fs:remove-dir');
    expect(commandTypes[0]).toBe('git:worktree:remove');

    // 已 DESTROYED 重复销毁幂等（REMOVED 终态跳过）
    const again = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(again.skipped).toBe(1);
  });

  it('T-WGSTB14: 移除失败不回滚成员终态；重试成功收敛 REMOVED', async () => {
    const { groupId } = await seedGroup();
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/dev',
    });
    hoisted.handlers.set('git:worktree:remove', () => ({ success: false, error: 'boom' }));
    hoisted.handlers.set('fs:remove-dir', () => ({ success: false, error: 'denied' }));

    const first = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(first.failed).toBe(1);
    const failedRow = await WorkgroupMember.findById(member._id).lean();
    expect(failedRow).toMatchObject({
      state: 'DESTROYED',
      worktreeCleanupState: 'FAILED',
    });
    expect(failedRow?.worktreeCleanupError).toBeTruthy();

    hoisted.handlers.clear();
    const retry = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(retry.destroyed).toBe(1);
    const removed = await WorkgroupMember.findById(member._id).lean();
    expect(removed).toMatchObject({ state: 'DESTROYED', worktreeCleanupState: 'REMOVED' });
    expect(removed?.worktreeCleanupError).toBeNull();
  });

  it('T-WGSTB15: ACTIVE 组单行编排者副本 INVALID_STATE；批量在 candidates 之后计 skipped；归档后放行', async () => {
    const { groupId } = await seedGroup();
    const orchestrator = await seedMember(groupId, {
      slug: ORCHESTRATOR_SLUG,
      kind: 'ORCHESTRATOR',
      worktreePath: WORKTREE_PATH,
      worktreeBranch: 'ws-one/orchestrator',
    });
    const member = await seedMember(groupId, {
      slug: 'dev',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/dev-abc123`,
      worktreeBranch: 'ws-one/dev',
    });

    const commandsBefore = hoisted.commands.length;
    await expect(
      destroyMemberWorktree(String(USER_ID), groupId, String(orchestrator._id)),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    expect(hoisted.commands.length).toBe(commandsBefore);
    const untouched = await WorkgroupMember.findById(orchestrator._id).lean();
    expect(untouched).toMatchObject({ state: 'ACTIVE', worktreeCleanupState: 'NONE' });

    const batch = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(batch.skipped).toBe(1);
    expect(batch.failed).toBe(0);
    expect(batch.destroyed).toBe(1);
    expect(batch.results.find((item) => item.memberSlug === ORCHESTRATOR_SLUG)?.skipped).toBe(true);
    expect(await WorkgroupMember.findById(orchestrator._id).lean()).toMatchObject({
      worktreeCleanupState: 'NONE',
    });
    expect(await WorkgroupMember.findById(member._id).lean()).toMatchObject({
      worktreeCleanupState: 'REMOVED',
    });

    // 归档后放行
    await Workgroup.updateOne({ _id: groupId }, { $set: { status: 'ARCHIVED', archivedAt: new Date() } });
    const archivedBatch = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(archivedBatch.results.find((item) => item.memberSlug === ORCHESTRATOR_SLUG)?.skipped).toBe(
      false,
    );
    expect(archivedBatch.destroyed).toBe(1);
    expect(await WorkgroupMember.findById(orchestrator._id).lean()).toMatchObject({
      state: 'DESTROYED',
      worktreeCleanupState: 'REMOVED',
    });
  });

  it('T-WGSTB15: NONE / GROUP_SHARED 组批量不产生幻影 skipped', async () => {
    const { groupId } = await seedGroup();
    await seedMember(groupId, { slug: ORCHESTRATOR_SLUG, kind: 'ORCHESTRATOR' });
    await seedMember(groupId, { slug: 'dev' });
    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result.skipped).toBe(0);
    expect(result.results).toEqual([]);
  });

  it('T-WGSTB16: cleanupRetryable 五态与租约边界；成员级与组级同口径', async () => {
    const { cleanupRetryable, CLEANUP_PENDING_LEASE_MS } = await import('./worktree-cleanup.js');
    const now = Date.now();
    expect(cleanupRetryable('NONE', null, now)).toBe(true);
    expect(cleanupRetryable('FAILED', null, now)).toBe(true);
    expect(cleanupRetryable('REMOVED', null, now)).toBe(false);
    expect(cleanupRetryable('PENDING', new Date(now - 1000), now)).toBe(false);
    expect(cleanupRetryable('PENDING', new Date(now - 3 * 60 * 1000), now)).toBe(true);
    // 恰好 2 分钟：按租约已过期 → 可重试
    expect(cleanupRetryable('PENDING', new Date(now - CLEANUP_PENDING_LEASE_MS), now)).toBe(true);
    // 缺失 attemptedAt：视为中断遗留 → 可重试
    expect(cleanupRetryable('PENDING', null, now)).toBe(true);

    const { groupId } = await seedGroup();
    const pendingRecent = await seedMember(groupId, {
      slug: 'pending-recent',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/recent-abc123`,
      cleanupState: 'PENDING',
      cleanupAttemptedAt: new Date(),
    });
    const pendingStale = await seedMember(groupId, {
      slug: 'pending-stale',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/stale-abc123`,
      cleanupState: 'PENDING',
      cleanupAttemptedAt: new Date(Date.now() - 3 * 60 * 1000),
    });
    const removed = await seedMember(groupId, {
      slug: 'removed',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/removed-abc123`,
      cleanupState: 'REMOVED',
    });
    const fresh = await seedMember(groupId, {
      slug: 'fresh',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/fresh-abc123`,
      cleanupState: 'NONE',
    });
    const rows = await listWorkgroupWorktrees(String(USER_ID), groupId);
    const bySlug = new Map(rows.map((row) => [row.memberSlug, row.cleanupRetryable]));
    expect(bySlug.get('pending-recent')).toBe(false);
    expect(bySlug.get('pending-stale')).toBe(true);
    expect(bySlug.get('removed')).toBe(false);
    expect(bySlug.get('fresh')).toBe(true);
    void pendingRecent;
    void pendingStale;
    void removed;
    void fresh;
  });

  it('T-WGSTB17: 越界拒绝与租约内 PENDING 均不改状态且零命令', async () => {
    const { groupId } = await seedGroup();
    const outOfScope = await seedMember(groupId, {
      slug: 'outside',
      worktreePath: '/tmp/outside-abc123',
      worktreeBranch: 'x/outside',
    });
    const leaseMember = await seedMember(groupId, {
      slug: 'in-flight',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/inflight-abc123`,
      cleanupState: 'PENDING',
      cleanupAttemptedAt: new Date(),
    });

    await expect(
      destroyMemberWorktree(String(USER_ID), groupId, String(outOfScope._id)),
    ).rejects.toMatchObject({ code: 'WORKTREE_PATH_INVALID' });
    expect(await WorkgroupMember.findById(outOfScope._id).lean()).toMatchObject({
      state: 'ACTIVE',
      worktreeCleanupState: 'NONE',
    });

    const skipped = await destroyMemberWorktree(String(USER_ID), groupId, String(leaseMember._id));
    expect(skipped.skipped).toBe(1);
    expect(hoisted.commands).toEqual([]);
  });

  it('T-WGSTB18: 超租约重新认领记 warn 日志（含 attemptedAt）', async () => {
    const { groupId } = await seedGroup();
    const attemptedAt = new Date(Date.now() - 3 * 60 * 1000);
    const member = await seedMember(groupId, {
      slug: 'stale',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/stale2-abc123`,
      worktreeBranch: 'ws-one/stale',
      cleanupState: 'PENDING',
      cleanupAttemptedAt: attemptedAt,
    });

    const result = await destroyMemberWorktree(String(USER_ID), groupId, String(member._id));
    expect(result.destroyed).toBe(1);
    const leaseLog = hoisted.logs.find(
      (entry) => entry.level === 'warn' && entry.fields.event === 'workgroup-worktree-cleanup-lease-expired',
    );
    expect(leaseLog).toBeTruthy();
    expect(leaseLog?.fields).toMatchObject({ memberId: String(member._id) });
    expect(String(leaseLog?.fields.attemptedAt)).toBe(attemptedAt.toISOString());
  });
});


describe('稳定性加固补充：租约缺失 attemptedAt 与 GROUP_SHARED 幻影 skipped', () => {
  it('T-WGSTB16b: PENDING 且 attemptedAt 缺失/未来 → 派生可重试且认领成功（派生与 CAS 同口径）', async () => {
    const { groupId } = await seedGroup();
    const missing = await seedMember(groupId, {
      slug: 'pending-missing',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/missing-abc123`,
      cleanupState: 'PENDING',
      cleanupAttemptedAt: null,
    });
    const future = await seedMember(groupId, {
      slug: 'pending-future',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/future-abc123`,
      cleanupState: 'PENDING',
      cleanupAttemptedAt: new Date(Date.now() + 60_000),
    });

    const rows = await listWorkgroupWorktrees(String(USER_ID), groupId);
    expect(rows.find((row) => row.memberSlug === 'pending-missing')?.cleanupRetryable).toBe(true);
    expect(rows.find((row) => row.memberSlug === 'pending-future')?.cleanupRetryable).toBe(true);

    const first = await destroyMemberWorktree(String(USER_ID), groupId, String(missing._id));
    expect(first.destroyed).toBe(1);
    const second = await destroyMemberWorktree(String(USER_ID), groupId, String(future._id));
    expect(second.destroyed).toBe(1);
  });

  it('T-WGSTB15b: GROUP_SHARED 组无组级副本登记时批量不产生编排者幻影 skipped', async () => {
    const { groupId } = await seedGroup();
    await Workgroup.updateOne({ _id: groupId }, { $set: { worktreeMode: 'GROUP_SHARED' } });
    await seedMember(groupId, {
      slug: ORCHESTRATOR_SLUG,
      kind: 'ORCHESTRATOR',
      worktreeScope: 'GROUP_SHARED',
      worktreePath: `${HOME_DIR}/.zag/worktrees/ws-one/group-shared-abc12345`,
    });
    const result = await destroyGroupWorktrees(String(USER_ID), groupId);
    expect(result.skipped).toBe(0);
    expect(result.results).toEqual([]);
    expect(hoisted.commands).toEqual([]);
  });
});
