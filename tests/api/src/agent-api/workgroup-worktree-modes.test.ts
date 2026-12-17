import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import {
  HOME_DIR,
  MONGODB_URI,
  ORCHESTRATOR_TOOLS,
  WORKGROUP_TOOLS,
  archiveWorkgroup,
  createMemberViaMcp,
  createSession,
  createWorkgroup,
  destroyMember,
  destroyShared,
  destroyWorktrees,
  gql,
  gqlError,
  internalApi,
  mcpCall,
  memberBySlug,
  queryShared,
  queryWorkgroup,
  queryWorktrees,
  registerFakeController,
  sessionToken,
  waitFor,
  type FakeController,
} from './workgroup-worktree-modes-support.js';

/**
 * 工作组 Worktree 精细化控制 API 集成测试（API-WGWTM1~29）。
 * Spec: docs/engineering/plan/20261212-feat-workgroup-worktree-modes-api-spec.md
 */
describe.skipIf(!process.env.INTERNAL_API_TOKEN || !MONGODB_URI)(
  'Workgroup Worktree 三态 API（#760）',
  () => {
    let userA: FrontUser;
    let userB: FrontUser;
    let fake: FakeController;
    let db: mongoose.mongo.Db;

    const groups = () => db.collection('workgroups');
    const members = () => db.collection('workgroupmembers');
    const sessions = () => db.collection('sessions');
    const controllers = () => db.collection('controllers');

    async function readGroup(id: string) {
      return groups().findOne({ _id: new mongoose.Types.ObjectId(id) });
    }

    async function readMember(id: string) {
      return members().findOne({ _id: new mongoose.Types.ObjectId(id) });
    }

    async function readSession(id: string) {
      return sessions().findOne({ _id: new mongoose.Types.ObjectId(id) });
    }

    async function groupCount() {
      return groups().countDocuments({});
    }

    async function setMemberFailed(id: string) {
      await members().updateOne(
        { _id: new mongoose.Types.ObjectId(id) },
        { $set: { state: 'FAILED', failReason: 'session failed' } },
      );
    }

    beforeAll(async () => {
      userA = await createFrontUser();
      userB = await createFrontUser();
      fake = await registerFakeController(userA.token, 'main');
      await mongoose.connect(MONGODB_URI!);
      db = mongoose.connection.db!;
    }, 180_000);

    afterAll(async () => {
      fake?.client.disconnect();
      await mongoose.disconnect();
    }, 60_000);

    beforeEach(() => {
      fake.events.length = 0;
      fake.addedPaths.length = 0;
      fake.removedPaths.length = 0;
      fake.starts.length = 0;
      fake.flags.respondAcpCheck = true;
      fake.flags.failAdd = false;
      fake.flags.gitRemoveSuccess = true;
      fake.flags.fsRemoveSuccess = true;
      fake.flags.silent = false;
    });

    describe('4.1 三态建组与兼容入参（API-WGWTM1~6）', () => {
      it('API-WGWTM1: NONE 建组不建 Worktree，编排者无 worktree', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'NONE' });
        expect(wg.view).toMatchObject({
          worktreeMode: 'NONE',
          initNewWorktree: false,
          worktreePath: null,
          worktreeBranch: null,
          worktreeCleanupState: 'NONE',
        });
        expect(fake.addedPaths).toHaveLength(0);
        const orchestrator = memberBySlug(wg.view, 'orchestrator');
        const session = await readSession(orchestrator.sessionId);
        expect(session?.worktreePath ?? null).toBeNull();
        expect(await queryWorktrees(userA.token, wg.id)).toEqual([]);
      }, 90_000);

      it('API-WGWTM2: GROUP_SHARED 只建一份组级副本，编排者复用且 branch=null', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        expect(wg.view.worktreeMode).toBe('GROUP_SHARED');
        expect(wg.view.initNewWorktree).toBe(false);
        expect(wg.view.worktreePath).toBeTruthy();
        expect(wg.view.worktreeBranch).toBeTruthy();
        expect(wg.view.worktreeBranch).toContain('group-shared');
        expect(wg.view.worktreeBranch).toContain(wg.name);
        expect(wg.view.worktreeCleanupState).toBe('NONE');
        expect(fake.addedPaths).toHaveLength(1);

        const orchestrator = memberBySlug(wg.view, 'orchestrator');
        const session = await readSession(orchestrator.sessionId);
        expect(session?.worktreePath).toBe(wg.view.worktreePath);
        expect(session?.worktreeBranch ?? null).toBeNull();
        expect(orchestrator).toMatchObject({
          worktreeScope: 'GROUP_SHARED',
          worktreePath: wg.view.worktreePath,
          worktreeBranch: null,
        });
      }, 90_000);

      it('API-WGWTM3: PER_MEMBER 沿用独立副本', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'PER_MEMBER' });
        expect(wg.view.worktreeMode).toBe('PER_MEMBER');
        expect(wg.view.initNewWorktree).toBe(true);
        expect(wg.view.worktreePath).toBeNull();
        expect(fake.addedPaths).toHaveLength(1);
        const orchestrator = memberBySlug(wg.view, 'orchestrator');
        const session = await readSession(orchestrator.sessionId);
        expect(session?.worktreePath).toBeTruthy();
        expect(session?.worktreeBranch).toBeTruthy();
      }, 90_000);

      it('API-WGWTM4: 兼容入参 initNewWorktree=false → NONE', async () => {
        const wg = await createWorkgroup(userA.token, fake, { initNewWorktree: false });
        expect(wg.view).toMatchObject({ worktreeMode: 'NONE', initNewWorktree: false });
        expect(fake.addedPaths).toHaveLength(0);
      }, 90_000);

      it('API-WGWTM5: 冲突入参拒绝且零副作用', async () => {
        const before = await groupCount();
        const message = await gqlError(
          `mutation Create($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          {
            input: {
              name: `conflict-${Date.now().toString(36)}`,
              goal: 'ship it',
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              controllerWorkspaceId: await (async () => {
                const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'NONE' });
                return wg.workspaceId;
              })(),
              worktreeMode: 'GROUP_SHARED',
              initNewWorktree: false,
            },
          },
          userA.token,
        );
        expect(message).toContain('worktreeMode 与 initNewWorktree 不能同时指定且语义冲突');
        expect(await groupCount()).toBe(before + 1); // 仅上面辅助建组新增
        expect(fake.addedPaths).toHaveLength(0);
      }, 90_000);

      it('API-WGWTM6: 都不传默认 PER_MEMBER', async () => {
        const wg = await createWorkgroup(userA.token, fake);
        expect(wg.view).toMatchObject({ worktreeMode: 'PER_MEMBER', initNewWorktree: true });
        expect(fake.addedPaths).toHaveLength(1);
      }, 90_000);
    });

    describe('4.2 MCP 建组参数（API-WGWTM7~9）', () => {
      async function caller() {
        const workspaceId = await (async () => {
          const probe = await createWorkgroup(userA.token, fake, { worktreeMode: 'NONE' });
          return probe.workspaceId;
        })();
        const sessionId = await createSession(userA.token, fake, workspaceId);
        return { sessionId, token: sessionToken(fake, sessionId) };
      }

      it('API-WGWTM7: workgroup_create 指定 GROUP_SHARED', async () => {
        const call = await caller();
        fake.addedPaths.length = 0;
        const result = await mcpCall(
          fake,
          call.token,
          call.sessionId,
          WORKGROUP_TOOLS,
          'workgroup_create',
          { name: `mcp-shared-${Date.now().toString(36)}`, goal: 'ship it', worktree_mode: 'GROUP_SHARED' },
        );
        expect(result.isError).toBe(false);
        const view = await queryWorkgroup(userA.token, result.data.workgroupId);
        expect(view).toMatchObject({ worktreeMode: 'GROUP_SHARED', initNewWorktree: false });
        expect(fake.addedPaths).toHaveLength(1);
        expect(memberBySlug(view, 'orchestrator').worktreeScope).toBe('GROUP_SHARED');
      }, 90_000);

      it('API-WGWTM8: worktree_mode 非法值回带允许集合且不建组', async () => {
        const call = await caller();
        const before = await groupCount();
        fake.addedPaths.length = 0;
        const result = await mcpCall(
          fake,
          call.token,
          call.sessionId,
          WORKGROUP_TOOLS,
          'workgroup_create',
          { name: 'bad', goal: 'ship it', worktree_mode: 'SHARED' },
        );
        expect(result.isError).toBe(true);
        expect(result.data).toMatchObject({ code: 'INVALID_PARAMS' });
        expect(String(result.data.message)).toContain('NONE / GROUP_SHARED / PER_MEMBER');
        expect(await groupCount()).toBe(before);
        expect(fake.addedPaths).toHaveLength(0);
      }, 90_000);

      it('API-WGWTM9: 缺省 worktree_mode = PER_MEMBER', async () => {
        const call = await caller();
        fake.addedPaths.length = 0;
        const result = await mcpCall(
          fake,
          call.token,
          call.sessionId,
          WORKGROUP_TOOLS,
          'workgroup_create',
          { name: `mcp-default-${Date.now().toString(36)}`, goal: 'ship it' },
        );
        expect(result.isError).toBe(false);
        const view = await queryWorkgroup(userA.token, result.data.workgroupId);
        expect(view).toMatchObject({ worktreeMode: 'PER_MEMBER', initNewWorktree: true });
      }, 90_000);
    });

    describe('4.3 成员级覆盖矩阵与防孤儿（API-WGWTM10~16）', () => {
      it('API-WGWTM10: GROUP_SHARED + INHERIT 复用组副本', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        fake.addedPaths.length = 0;
        const result = await createMemberViaMcp(userA.token, wg, 'shared-inherit', 'INHERIT');
        expect(result.isError).toBe(false);
        expect(result.data).toMatchObject({
          worktree_mode: 'INHERIT',
          worktree_scope: 'GROUP_SHARED',
        });
        const view = await queryWorkgroup(userA.token, wg.id);
        const member = memberBySlug(view, 'shared-inherit');
        expect(member).toMatchObject({
          worktreeScope: 'GROUP_SHARED',
          worktreePath: wg.view.worktreePath,
          worktreeBranch: null,
        });
        expect(fake.addedPaths).toHaveLength(0);
        const session = await readSession(member.sessionId);
        expect(session?.worktreePath).toBe(wg.view.worktreePath);
        expect(session?.worktreeBranch ?? null).toBeNull();
      }, 120_000);

      it('API-WGWTM11: GROUP_SHARED + ISOLATED 建独立副本', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        fake.addedPaths.length = 0;
        const result = await createMemberViaMcp(userA.token, wg, 'shared-isolated', 'ISOLATED');
        expect(result.data.worktree_scope).toBe('MEMBER_ISOLATED');
        const view = await queryWorkgroup(userA.token, wg.id);
        const member = memberBySlug(view, 'shared-isolated');
        expect(member.worktreePath).toBeTruthy();
        expect(member.worktreePath).not.toBe(wg.view.worktreePath);
        expect(member.worktreeBranch).toBeTruthy();
        expect(fake.addedPaths).toHaveLength(1);
      }, 120_000);

      it('API-WGWTM12: GROUP_SHARED + WORKSPACE 不建副本', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        fake.addedPaths.length = 0;
        const result = await createMemberViaMcp(userA.token, wg, 'shared-workspace', 'WORKSPACE');
        expect(result.data.worktree_scope).toBeNull();
        const view = await queryWorkgroup(userA.token, wg.id);
        const member = memberBySlug(view, 'shared-workspace');
        expect(member).toMatchObject({ worktreePath: null, worktreeBranch: null });
        expect(fake.addedPaths).toHaveLength(0);
        expect((await queryWorktrees(userA.token, wg.id)).map((row) => row.memberSlug)).not.toContain(
          'shared-workspace',
        );
      }, 120_000);

      it('API-WGWTM13: NONE + ISOLATED 允许建独立副本', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'NONE' });
        fake.addedPaths.length = 0;
        const result = await createMemberViaMcp(userA.token, wg, 'none-isolated', 'ISOLATED');
        expect(result.data.worktree_scope).toBe('MEMBER_ISOLATED');
        const view = await queryWorkgroup(userA.token, wg.id);
        const member = memberBySlug(view, 'none-isolated');
        expect(member.worktreePath).toBeTruthy();
        expect(member.worktreeBranch).toBeTruthy();
        expect(fake.addedPaths).toHaveLength(1);
      }, 120_000);

      it('API-WGWTM14: PER_MEMBER + WORKSPACE 不建副本', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'PER_MEMBER' });
        fake.addedPaths.length = 0;
        const result = await createMemberViaMcp(userA.token, wg, 'pm-workspace', 'WORKSPACE');
        expect(result.data.worktree_scope).toBeNull();
        const view = await queryWorkgroup(userA.token, wg.id);
        const member = memberBySlug(view, 'pm-workspace');
        expect(member).toMatchObject({ worktreePath: null, worktreeBranch: null });
        expect(fake.addedPaths).toHaveLength(0);
      }, 120_000);

      it('API-WGWTM15: 非法 worktree_mode 不落成员', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        const result = await mcpCall(
          fake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          ORCHESTRATOR_TOOLS,
          'role_create',
          { slug: 'bad', subject: 's', initial_prompt: 'x', worktree_mode: 'SHARED' },
        );
        expect(result.isError).toBe(true);
        expect(result.data.code).toBe('INVALID_PARAMS');
        expect(String(result.data.message)).toContain('INHERIT / ISOLATED / WORKING_DIRECTORY');
        const view = await queryWorkgroup(userA.token, wg.id);
        expect(view.members.find((member: any) => member.slug === 'bad')).toBeUndefined();
      }, 90_000);

      it('API-WGWTM16: 跨模式重试防孤儿', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await createMemberViaMcp(userA.token, wg, 'orphan', 'ISOLATED');
        const view = await queryWorkgroup(userA.token, wg.id);
        const member = memberBySlug(view, 'orphan');
        await setMemberFailed(member.id);

        fake.addedPaths.length = 0;
        fake.removedPaths.length = 0;
        const rejected = await mcpCall(
          fake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          ORCHESTRATOR_TOOLS,
          'role_create',
          { slug: 'orphan', subject: 's', initial_prompt: 'x', worktree_mode: 'WORKSPACE' },
        );
        expect(rejected.isError).toBe(true);
        expect(rejected.data.code).toBe('INVALID_PARAMS');
        expect(String(rejected.data.message)).toContain('请先销毁该成员的独立 Worktree');
        const unchanged = await readMember(member.id);
        expect(unchanged).toMatchObject({
          worktreeScope: 'MEMBER_ISOLATED',
          worktreePath: member.worktreePath,
        });
        expect(fake.addedPaths).toHaveLength(0);
        expect(fake.removedPaths).toHaveLength(0);

        const retried = await mcpCall(
          fake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          ORCHESTRATOR_TOOLS,
          'role_create',
          { slug: 'orphan', subject: 's', initial_prompt: 'x', worktree_mode: 'ISOLATED' },
        );
        expect(retried.isError).toBe(false);
      }, 150_000);
    });

    describe('4.4 读模型（API-WGWTM17~19）', () => {
      it('API-WGWTM17: workgroupWorktrees 只含 MEMBER_ISOLATED 行', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await createMemberViaMcp(userA.token, wg, 'ro-inherit', 'INHERIT');
        await createMemberViaMcp(userA.token, wg, 'ro-isolated', 'ISOLATED');
        await createMemberViaMcp(userA.token, wg, 'ro-workspace', 'WORKSPACE');
        const rows = await queryWorktrees(userA.token, wg.id);
        expect(rows.map((row) => row.memberSlug)).toEqual(['ro-isolated']);
        expect(rows[0].activeSessionCount).toBe(1);
        expect(rows[0].cleanupState).toBe('NONE');
      }, 150_000);

      it('API-WGWTM18: 共享行路径/分支与活跃引用数', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await createMemberViaMcp(userA.token, wg, 'count-inherit', 'INHERIT');
        const shared = await queryShared(userA.token, wg.id);
        expect(shared).toMatchObject({
          worktreePath: wg.view.worktreePath,
          worktreeBranch: wg.view.worktreeBranch,
          cleanupState: 'NONE',
        });
        // 工作组内仍持有该路径的活跃会话：编排者 + shared-inherit 成员
        expect(shared.activeSessionCount).toBe(2);
        expect(fake.addedPaths).toHaveLength(1);
      }, 120_000);

      it('API-WGWTM19: 非组共享组 shared=null；销毁 skipped', async () => {
        const none = await createWorkgroup(userA.token, fake, { worktreeMode: 'NONE' });
        expect(await queryShared(userA.token, none.id)).toBeNull();
        fake.removedPaths.length = 0;
        const result = await destroyShared(userA.token, none.id);
        expect(result).toMatchObject({ success: false, skipped: true });
        expect(fake.removedPaths).toHaveLength(0);

        const perMember = await createWorkgroup(userA.token, fake, { worktreeMode: 'PER_MEMBER' });
        expect(await queryShared(userA.token, perMember.id)).toBeNull();
        const perMemberDestroy = await destroyShared(userA.token, perMember.id);
        expect(perMemberDestroy).toMatchObject({ success: false, skipped: true });
        expect(fake.removedPaths).toHaveLength(0);
      }, 120_000);
    });

    describe('4.5 组共享生命周期与清理（API-WGWTM20~26）', () => {
      it('API-WGWTM20: ACTIVE 组单行销毁被拒', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        fake.removedPaths.length = 0;
        const message = await gqlError(
          `mutation D($id: ID!) { destroyWorkgroupSharedWorktree(id: $id) { success } }`,
          { id: wg.id },
          userA.token,
        );
        expect(message).toContain('工作组仍在协作中，组共享 Worktree 只能在归档或删除时清理');
        expect((await queryShared(userA.token, wg.id)).cleanupState).toBe('NONE');
        expect(fake.removedPaths).toHaveLength(0);
      }, 90_000);

      it('API-WGWTM21: ACTIVE 组批量跳过共享、处理成员', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await createMemberViaMcp(userA.token, wg, 'batch-isolated', 'ISOLATED');
        fake.removedPaths.length = 0;
        const result = await destroyWorktrees(userA.token, wg.id);
        expect(result.shared).toMatchObject({ success: false, skipped: true });
        expect(result.results.map((item: any) => item.memberSlug)).toContain('batch-isolated');
        expect(result.skipped).toBeGreaterThanOrEqual(1);
        expect(result.destroyed).toBeGreaterThanOrEqual(1);
        expect((await queryShared(userA.token, wg.id)).cleanupState).toBe('NONE');
        expect(fake.removedPaths).not.toContain(wg.view.worktreePath);
      }, 150_000);

      it('API-WGWTM22: 归档并勾选清理——组优先、成员收敛', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await createMemberViaMcp(userA.token, wg, 'archive-isolated', 'ISOLATED');
        fake.removedPaths.length = 0;
        const archived = await archiveWorkgroup(userA.token, wg.id, true);
        expect(archived.status).toBe('ARCHIVED');
        const view = await queryWorkgroup(userA.token, wg.id);
        expect(
          view.members.filter((member: any) => member.kind !== 'HUMAN').every((member: any) => member.state === 'DESTROYED'),
        ).toBe(true);
        const group = await readGroup(wg.id);
        expect(group).toMatchObject({ worktreeCleanupState: 'REMOVED' });
        expect(group?.worktreeRemovedAt).toBeInstanceOf(Date);
        expect(fake.removedPaths[0]).toBe(wg.view.worktreePath);
        const isolated = memberBySlug(view, 'archive-isolated');
        expect(fake.removedPaths).toContain(isolated.worktreePath);
      }, 150_000);

      it('API-WGWTM23: 归档不清理后手动销毁且幂等', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await archiveWorkgroup(userA.token, wg.id, false);
        expect((await readGroup(wg.id))?.worktreeCleanupState).toBe('NONE');
        fake.removedPaths.length = 0;
        const first = await destroyShared(userA.token, wg.id);
        expect(first).toMatchObject({ success: true, skipped: false });
        expect((await readGroup(wg.id))?.worktreeCleanupState).toBe('REMOVED');
        const second = await destroyShared(userA.token, wg.id);
        expect(second).toMatchObject({ success: false, skipped: true });
        expect(fake.removedPaths).toHaveLength(1);
      }, 120_000);

      it('API-WGWTM24: 路径越界 rejected 且状态不变', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await archiveWorkgroup(userA.token, wg.id, false);
        await groups().updateOne(
          { _id: new mongoose.Types.ObjectId(wg.id) },
          { $set: { worktreePath: '/tmp/evil-shared' } },
        );
        fake.removedPaths.length = 0;
        const result = await destroyShared(userA.token, wg.id);
        expect(result).toMatchObject({
          success: false,
          skipped: false,
          rejected: true,
          error: 'worktree path is not managed by this working directory',
        });
        expect((await readGroup(wg.id))?.worktreeCleanupState).toBe('NONE');
        expect(fake.removedPaths).toHaveLength(0);
      }, 120_000);

      it('API-WGWTM25: 控制器离线 FAILED，恢复后重试成功', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await archiveWorkgroup(userA.token, wg.id, false);
        await controllers().updateOne(
          { _id: new mongoose.Types.ObjectId(fake.controllerId) },
          { $set: { status: 'offline' } },
        );
        const failed = await destroyShared(userA.token, wg.id);
        expect(failed.success).toBe(false);
        const failedDoc = await readGroup(wg.id);
        expect(failedDoc?.worktreeCleanupState).toBe('FAILED');
        expect(String(failedDoc?.worktreeCleanupError)).toContain('controller offline');

        await controllers().updateOne(
          { _id: new mongoose.Types.ObjectId(fake.controllerId) },
          { $set: { status: 'online' } },
        );
        const retried = await destroyShared(userA.token, wg.id);
        expect(retried).toMatchObject({ success: true });
        const removed = await readGroup(wg.id);
        expect(removed?.worktreeCleanupState).toBe('REMOVED');
        expect(removed?.worktreeCleanupError ?? null).toBeNull();
      }, 150_000);

      it('API-WGWTM26: PENDING 2 分钟租约自愈', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await archiveWorkgroup(userA.token, wg.id, false);
        await groups().updateOne(
          { _id: new mongoose.Types.ObjectId(wg.id) },
          {
            $set: {
              worktreeCleanupState: 'PENDING',
              worktreeCleanupAttemptedAt: new Date(),
            },
          },
        );
        fake.removedPaths.length = 0;
        const inflight = await destroyShared(userA.token, wg.id);
        expect(inflight).toMatchObject({ skipped: true });
        expect((await readGroup(wg.id))?.worktreeCleanupState).toBe('PENDING');
        expect(fake.removedPaths).toHaveLength(0);

        await groups().updateOne(
          { _id: new mongoose.Types.ObjectId(wg.id) },
          { $set: { worktreeCleanupAttemptedAt: new Date(Date.now() - 3 * 60 * 1000) } },
        );
        const reclaimed = await destroyShared(userA.token, wg.id);
        expect(reclaimed).toMatchObject({ success: true });
        expect((await readGroup(wg.id))?.worktreeCleanupState).toBe('REMOVED');
      }, 150_000);
    });

    describe('4.6 成员清理归属（API-WGWTM27）', () => {
      it('API-WGWTM27: GROUP_SHARED/HUMAN/不存在/MEMBER_ISOLATED 单行口径', async () => {
        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await createMemberViaMcp(userA.token, wg, 'own-inherit', 'INHERIT');
        await createMemberViaMcp(userA.token, wg, 'own-isolated', 'ISOLATED');
        const view = await queryWorkgroup(userA.token, wg.id);
        const inherit = memberBySlug(view, 'own-inherit');
        const isolated = memberBySlug(view, 'own-isolated');
        const human = memberBySlug(view, 'human');

        fake.removedPaths.length = 0;
        const sharedMessage = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) { destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed } }`,
          { id: wg.id, memberId: inherit.id },
          userA.token,
        );
        expect(sharedMessage).toContain('该成员不持有独立 Worktree');
        expect(fake.removedPaths).toHaveLength(0);

        const humanMessage = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) { destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed } }`,
          { id: wg.id, memberId: human.id },
          userA.token,
        );
        expect(humanMessage).toContain('@人类 角色没有可销毁的 worktree');

        const notFound = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) { destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed } }`,
          { id: wg.id, memberId: new mongoose.Types.ObjectId().toString() },
          userA.token,
        );
        expect(notFound).toContain('成员不存在或无权限');

        fake.events.length = 0;
        fake.removedPaths.length = 0;
        const destroyed = await destroyMember(userA.token, wg.id, isolated.id);
        expect(destroyed.results[0]).toMatchObject({ success: true });
        expect(fake.removedPaths).toEqual([isolated.worktreePath]);
        expect((await readMember(isolated.id))?.worktreeCleanupState).toBe('REMOVED');

        // 先停后删：服务层先 `await sessionService.close()`（会话行 ended + 下发 acp:stop）再下发
        // remove（调用顺序由单测 T-WGWTM18 断言）。跨服务 Redis 订阅回调并发派发，控制器侧
        // 收包顺序不受契约约束，因此这里断言「会话已结束 + 两类命令均已下发」，不锁到达顺序。
        expect((await readSession(isolated.sessionId))?.status).toBe('ended');
        await waitFor(
          () => (fake.events.includes('acp:stop') ? true : undefined),
          5_000,
          'acp:stop delivered',
        );
        expect(fake.events).toContain('git:worktree:remove');
        // 组共享副本不受成员单行清理影响
        expect((await readGroup(wg.id))?.worktreePath).toBe(wg.view.worktreePath);
        expect((await readMember(inherit.id))?.worktreeCleanupState).toBe('NONE');
      }, 180_000);
    });

    describe('4.7 鉴权与可见性（API-WGWTM28）', () => {
      it('API-WGWTM28: 未登录拒绝；他人工作组不可见/不可清理；只读工作区拒写', async () => {
        const unauthenticated = await gqlError(
          `mutation Create($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          { input: { name: 'x', goal: 'y', controllerId: 'c', acpServerType: 'opencode', controllerWorkspaceId: 'w' } },
        );
        expect(unauthenticated).toBe('Not authenticated');

        const wg = await createWorkgroup(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        const otherView = await gql<any>(
          `query W($id: ID!) { workgroup(id: $id) { id } }`,
          { id: wg.id },
          userB.token,
        );
        expect(otherView.workgroup).toBeNull();

        const error = await gqlError(
          `mutation D($id: ID!) { destroyWorkgroupSharedWorktree(id: $id) { success } }`,
          { id: wg.id },
          userB.token,
        );
        expect(error).toContain('工作组不存在');

        // ③ 团队全局工作区 + developer：写入口（建组 / 销毁共享副本）一律只读拒绝且零副作用
        const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        const team = await internalApi('/internal/tenants', 'POST', {
          name: `wgwtm-ro-${suffix}`.slice(0, 60),
        });
        expect(team.status, JSON.stringify(team.body)).toBe(201);
        const teamTenantId = team.body.tenant.id as string;
        const teamGlobalId = team.body.globalWorkspace.id as string;
        const joined = await internalApi(`/internal/tenants/${teamTenantId}/members`, 'POST', {
          username: userB.username,
          role: 'developer',
        });
        expect([200, 201], JSON.stringify(joined.body)).toContain(joined.status);

        const beforeGroups = await groupCount();
        fake.addedPaths.length = 0;
        const readOnlyCreate = await gqlError(
          `mutation Create($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          {
            input: {
              name: 'ro-create',
              goal: 'ship it',
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              controllerWorkspaceId: new mongoose.Types.ObjectId().toString(),
              worktreeMode: 'GROUP_SHARED',
            },
          },
          userB.token,
          teamGlobalId,
        );
        expect(readOnlyCreate).toBe('global workspace is read-only');

        const readOnlyDestroy = await gqlError(
          `mutation D($id: ID!) { destroyWorkgroupSharedWorktree(id: $id) { success } }`,
          { id: new mongoose.Types.ObjectId().toString() },
          userB.token,
          teamGlobalId,
        );
        expect(readOnlyDestroy).toBe('global workspace is read-only');
        expect(await groupCount()).toBe(beforeGroups);
        expect(fake.addedPaths).toHaveLength(0);
      }, 120_000);
    });

    describe('4.8 存量派生读取（API-WGWTM29）', () => {
      it('API-WGWTM29: 旧文档无新字段仍按派生解释', async () => {
        const globalWorkspaceId = await personalGlobalWorkspaceId(db, userA.userId);
        const controllerWorkspaceId = new mongoose.Types.ObjectId();
        const makeGroup = async (
          name: string,
          initNewWorktree: boolean,
        ): Promise<string> => {
          const id = new mongoose.Types.ObjectId();
          await groups().insertOne({
            _id: id,
            userId: new mongoose.Types.ObjectId(userA.userId),
            tenantId: new mongoose.Types.ObjectId(userA.tenantId),
            workspaceId: globalWorkspaceId,
            controllerWorkspaceId,
            controllerId: new mongoose.Types.ObjectId(fake.controllerId),
            name,
            goal: 'legacy',
            agentConfig: { acpServerType: 'opencode', initNewWorktree },
            status: 'ACTIVE',
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          return String(id);
        };
        const groupA = await makeGroup(`legacy-a-${Date.now().toString(36)}`, true);
        const groupB = await makeGroup(`legacy-b-${Date.now().toString(36)}`, false);

        const makeMember = async (
          groupId: string,
          slug: string,
          overrides: Record<string, unknown>,
        ) => {
          const id = new mongoose.Types.ObjectId();
          await members().insertOne({
            _id: id,
            userId: new mongoose.Types.ObjectId(userA.userId),
            tenantId: new mongoose.Types.ObjectId(userA.tenantId),
            workgroupId: new mongoose.Types.ObjectId(groupId),
            slug,
            kind: 'MEMBER',
            subject: slug,
            initialPrompt: '',
            state: 'ACTIVE',
            sessionId: null,
            ...overrides,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
          return String(id);
        };
        await makeMember(groupA, 'legacy-branch', {
          worktreePath: `${HOME_DIR}/.zag/worktrees/ws/legacy-branch`,
          worktreeBranch: 'ws/legacy-branch',
        });
        await makeMember(groupA, 'legacy-path', {
          worktreePath: `${HOME_DIR}/.zag/worktrees/ws/legacy-path`,
        });
        await makeMember(groupA, 'legacy-none', {});

        const viewA = await queryWorkgroup(userA.token, groupA);
        expect(viewA.worktreeMode).toBe('PER_MEMBER');
        expect(memberBySlug(viewA, 'legacy-branch').worktreeScope).toBe('MEMBER_ISOLATED');
        expect(memberBySlug(viewA, 'legacy-path').worktreeScope).toBe('GROUP_SHARED');
        expect(memberBySlug(viewA, 'legacy-none').worktreeScope).toBeNull();

        const viewB = await queryWorkgroup(userA.token, groupB);
        expect(viewB.worktreeMode).toBe('NONE');
        expect(await queryShared(userA.token, groupB)).toBeNull();

        const rows = await queryWorktrees(userA.token, groupA);
        expect(rows.map((row) => row.memberSlug)).toEqual(['legacy-branch']);
        expect(rows[0].worktreePath).toBe(`${HOME_DIR}/.zag/worktrees/ws/legacy-branch`);
      }, 120_000);
    });
  },
);

