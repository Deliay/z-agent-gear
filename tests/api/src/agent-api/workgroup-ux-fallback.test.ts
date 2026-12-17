import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import {
  HOME_DIR,
  MONGODB_URI,
  ORCHESTRATOR_TOOLS,
  WORKGROUP_TOOLS,
  archiveWorkgroupUx,
  createMemberViaMcpUx,
  createWorkgroupUx,
  deleteController,
  deleteControllerWorkspace,
  destroyMemberUx,
  gqlError,
  groupCount,
  internalApi,
  markAllReadUx,
  mcpCall,
  memberBySlug,
  queryWorkgroupUx,
  queryWorkgroupsUx,
  readControllerWorkspace,
  readGroupDoc,
  readMemberDoc,
  readSessionDoc,
  registerFakeController,
  retryMemberUx,
  sendMessageUx,
  setGroupSharedRemoved,
  setMemberState,
  seedLegacyGroup,
  sleep,
  waitFor,
  type FakeController,
  type UxWorkgroupFixture,
} from './workgroup-ux-fallback-support.js';

/**
 * Issue #765 工作组前端交互与兜底管理 API 集成测试（API-WGFB1~29）。
 * Spec: docs/engineering/plan/20261213-feat-workgroup-ux-fallback-api-spec.md
 *
 * INTERNAL_API_TOKEN 缺失显式失败（spec §2.2）；MONGODB_URI 缺失时核心用例无法构造夹具，
 * 整套显式跳过并在套件名标注「需 MONGODB_URI」。
 */
if (!process.env.INTERNAL_API_TOKEN) {
  throw new Error(
    'INTERNAL_API_TOKEN is required to run workgroup-ux-fallback API tests (spec §2.2)',
  );
}
describe.skipIf(!MONGODB_URI)(
  'Workgroup UX / Fallback API（#765，需 MONGODB_URI）',
  () => {
    let userA: FrontUser;
    let userB: FrontUser;
    let fake: FakeController;
    let db: mongoose.mongo.Db;
    /** 控制器收到的 session:message（用于断言全部已读不触发消息调度） */
    const dispatchedMessages: Array<Record<string, unknown>> = [];

    const groups = () => db.collection('workgroups');
    const members = () => db.collection('workgroupmembers');
    const messages = () => db.collection('workgroupmessages');
    const reads = () => db.collection('workgroupmessagereads');
    const sessions = () => db.collection('sessions');
    const controllers = () => db.collection('controllers');
    const controllerWorkspaces = () => db.collection('controllerworkspaces');
    const workingDirectories = () => db.collection('workingdirectories');

    async function freshGroup(
      input: Record<string, unknown> = {},
      opts: { withMember?: boolean } = {},
    ): Promise<{ wg: UxWorkgroupFixture; dev: any }> {
      const wg = await createWorkgroupUx(userA.token, fake, input);
      if (opts.withMember === false) {
        return { wg, dev: memberBySlug(wg.view, 'orchestrator') };
      }
      await createMemberViaMcpUx(userA.token, wg, 'dev');
      const view = await queryWorkgroupUx(userA.token, wg.id);
      return { wg, dev: memberBySlug(view, 'dev') };
    }

    const workgroupMemberTotal = () => members().countDocuments({});
    const workgroupSessionTotal = () =>
      sessions().countDocuments({ workgroupInstanceId: { $ne: null } });

    async function createFailedMemberWithoutSession(wg: UxWorkgroupFixture, slug: string) {
      fake.flags.failAdd = true;
      const result = await mcpCall(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        ORCHESTRATOR_TOOLS,
        'role_create',
        {
          slug,
          subject: slug,
          initial_prompt: '实现',
          worktree_mode: 'ISOLATED',
        },
      );
      fake.flags.failAdd = false;
      expect(result.isError).toBe(true);
      const view = await queryWorkgroupUx(userA.token, wg.id);
      const member = memberBySlug(view, slug);
      expect(member).toMatchObject({ state: 'FAILED', sessionId: null });
      return member;
    }

    beforeAll(async () => {
      userA = await createFrontUser();
      userB = await createFrontUser();
      fake = await registerFakeController(userA.token, 'ux');
      fake.client.on('session:message', (payload: Record<string, unknown>) => {
        dispatchedMessages.push(payload);
      });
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
      dispatchedMessages.length = 0;
    });

    describe('4.1 只读投影与历史降级（API-WGFB1~5）', () => {
      it('API-WGFB1: 新组返回目标/组默认配置/项目工作区', async () => {
        const { wg } = await freshGroup({}, { withMember: false });
        const view = await queryWorkgroupUx(userA.token, wg.id);
        expect(view.goal).toBe('标准目标');
        expect(view.agentConfig).toEqual({
          acpServerType: 'opencode',
          modeId: 'build',
          modelId: 'mimo',
        });
        expect(view.projectWorkspace).toEqual({
          id: wg.controllerWorkspaceId,
          name: expect.any(String),
          path: expect.stringContaining(HOME_DIR),
          controllerName: expect.any(String),
        });
        expect(memberBySlug(view, 'orchestrator').state).toBe('ACTIVE');
      }, 90_000);

      it('API-WGFB2: 历史空 goal / 空 agentConfig 降级为空串/null', async () => {
        const workspaceId = await personalGlobalWorkspaceId(db, userA.userId);
        const id = await seedLegacyGroup({
          userId: userA.userId,
          tenantId: userA.tenantId,
          workspaceId: String(workspaceId),
          controllerId: fake.controllerId,
          controllerWorkspaceId: new mongoose.Types.ObjectId(),
          overrides: { goal: null, agentConfig: {} },
        });
        const view = await queryWorkgroupUx(userA.token, id);
        expect(view.goal).toBe('');
        expect(view.agentConfig).toBeNull();
      }, 90_000);

      it('API-WGFB3: 项目工作区行缺失降级为 null 且组其余字段正常', async () => {
        const workspaceId = await personalGlobalWorkspaceId(db, userA.userId);
        const id = await seedLegacyGroup({
          userId: userA.userId,
          tenantId: userA.tenantId,
          workspaceId: String(workspaceId),
          controllerId: fake.controllerId,
          controllerWorkspaceId: new mongoose.Types.ObjectId(),
        });
        const view = await queryWorkgroupUx(userA.token, id);
        expect(view.projectWorkspace).toBeNull();
        expect(view.goal).toBe('legacy goal');
        expect(view.agentConfig).not.toBeNull();
      }, 90_000);

      it('API-WGFB4: 未请求 projectWorkspace 的基础列表正常', async () => {
        const { wg } = await freshGroup({}, { withMember: false });
        const list = await queryWorkgroupsUx(userA.token);
        const row = list.find((entry) => entry.id === wg.id);
        expect(row).toMatchObject({ id: wg.id, status: 'ACTIVE', goal: '标准目标' });
        expect(row).not.toHaveProperty('projectWorkspace');
      }, 90_000);

      it('API-WGFB5: 历史 goal 缺失直读归一为空串', async () => {
        const workspaceId = await personalGlobalWorkspaceId(db, userA.userId);
        const id = await seedLegacyGroup({
          userId: userA.userId,
          tenantId: userA.tenantId,
          workspaceId: String(workspaceId),
          controllerId: fake.controllerId,
          controllerWorkspaceId: new mongoose.Types.ObjectId(),
        });
        await groups().updateOne(
          { _id: new mongoose.Types.ObjectId(id) },
          { $unset: { goal: 1 } },
        );
        const view = await queryWorkgroupUx(userA.token, id);
        expect(view.goal).toBe('');
      }, 90_000);
    });

    describe('4.2 长文本边界（API-WGFB6~8）', () => {
      it('API-WGFB6: GraphQL goal 32,000 边界且超限不落组', async () => {
        const goal = 'a'.repeat(32_000);
        const wg = await createWorkgroupUx(userA.token, fake, { goal });
        expect(wg.view.goal).toHaveLength(32_000);

        const before = await groupCount();
        const error = await gqlError(
          `mutation Create($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          {
            input: {
              name: 'too-long-goal',
              goal: `${goal}a`,
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              controllerWorkspaceId: wg.controllerWorkspaceId,
              worktreeMode: 'NONE',
            },
          },
          userA.token,
        );
        expect(error).toContain('32000');
        expect(await groupCount()).toBe(before);
      }, 120_000);

      it('API-WGFB7: MCP workgroup_create.goal 32,000 边界', async () => {
        const { createSession, sessionToken } = await import(
          './workgroup-worktree-modes-support.js'
        );
        const controllerWorkspaceId = (await freshGroup({}, { withMember: false })).wg
          .controllerWorkspaceId;
        const callerSessionId = await createSession(userA.token, fake, controllerWorkspaceId);
        const callerToken = sessionToken(fake, callerSessionId);

        const ok = await mcpCall(
          fake,
          callerToken,
          callerSessionId,
          WORKGROUP_TOOLS,
          'workgroup_create',
          {
            name: `mcp-long-${Date.now().toString(36)}`,
            goal: 'b'.repeat(32_000),
            worktree_mode: 'NONE',
          },
        );
        expect(ok.isError).toBe(false);

        const before = await groupCount();
        const tooLong = await mcpCall(
          fake,
          callerToken,
          callerSessionId,
          WORKGROUP_TOOLS,
          'workgroup_create',
          {
            name: `mcp-too-long-${Date.now().toString(36)}`,
            goal: 'b'.repeat(32_001),
            worktree_mode: 'NONE',
          },
        );
        expect(tooLong.isError).toBe(true);
        expect(tooLong.data?.code).toBe('INVALID_PARAMS');
        expect(JSON.stringify(tooLong.data)).toContain('32000');
        expect(await groupCount()).toBe(before);
      }, 120_000);

      it('API-WGFB8: role_create.initial_prompt 32,000 边界且超限不落成员', async () => {
        const { wg } = await freshGroup({}, { withMember: false });
        const prompt = 'c'.repeat(32_000);
        const ok = await createMemberViaMcpUx(userA.token, wg, 'big', {
          initial_prompt: prompt,
        });
        expect(ok.isError).toBe(false);
        const member = await members().findOne({
          workgroupId: new mongoose.Types.ObjectId(wg.id),
          slug: 'big',
        });
        expect(member?.initialPrompt).toHaveLength(32_000);

        const startsBefore = fake.starts.length;
        const tooLong = await createMemberViaMcpUx(userA.token, wg, 'toobig', {
          initial_prompt: `${prompt}c`,
        });
        expect(tooLong.isError).toBe(true);
        expect(tooLong.data?.code).toBe('INVALID_PARAMS');
        expect(JSON.stringify(tooLong.data)).toContain('32000');
        expect(
          await members().findOne({
            workgroupId: new mongoose.Types.ObjectId(wg.id),
            slug: 'toobig',
          }),
        ).toBeNull();
        expect(fake.starts.length).toBe(startsBefore);
      }, 120_000);
    });

    describe('4.3 建组失败补偿清理（API-WGFB9~10）', () => {
      it('API-WGFB9: PER_MEMBER 编排者独立副本失败不残留组', async () => {
        const controllerWorkspaceId = (await freshGroup({}, { withMember: false })).wg
          .controllerWorkspaceId;
        const before = await groupCount();
        const memberBefore = await workgroupMemberTotal();
        const sessionBefore = await workgroupSessionTotal();
        fake.addedPaths.length = 0;
        fake.flags.failAdd = true;
        const error = await gqlError(
          `mutation Create($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          {
            input: {
              name: `fail-per-member-${Date.now().toString(36)}`,
              goal: 'ship it',
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              controllerWorkspaceId,
              worktreeMode: 'PER_MEMBER',
            },
          },
          userA.token,
        );
        fake.flags.failAdd = false;
        expect(error).toMatch(/WORKGROUP_CREATE_FAILED|创建失败|失败/);
        expect(error).not.toContain(HOME_DIR);
        expect(await groupCount()).toBe(before);
        expect(await workgroupMemberTotal()).toBe(memberBefore);
        expect(await workgroupSessionTotal()).toBe(sessionBefore);
        expect(fake.addedPaths.length).toBeGreaterThanOrEqual(1);
        expect(fake.events).not.toContain('acp:stop');
      }, 120_000);

      it('API-WGFB10: GROUP_SHARED 组级副本供给失败不产生组/副本', async () => {
        const controllerWorkspaceId = (await freshGroup({}, { withMember: false })).wg
          .controllerWorkspaceId;
        const before = await groupCount();
        const memberBefore = await workgroupMemberTotal();
        const sessionBefore = await workgroupSessionTotal();
        fake.addedPaths.length = 0;
        fake.flags.failAdd = true;
        const error = await gqlError(
          `mutation Create($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          {
            input: {
              name: `fail-shared-${Date.now().toString(36)}`,
              goal: 'ship it',
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              controllerWorkspaceId,
              worktreeMode: 'GROUP_SHARED',
            },
          },
          userA.token,
        );
        fake.flags.failAdd = false;
        expect(error).toMatch(/WORKGROUP_CREATE_FAILED|创建失败|失败/);
        expect(await groupCount()).toBe(before);
        expect(await workgroupMemberTotal()).toBe(memberBefore);
        expect(await workgroupSessionTotal()).toBe(sessionBefore);
        expect(fake.addedPaths).toHaveLength(1);
        expect(fake.removedPaths).toHaveLength(0);
      }, 120_000);
    });

    describe('4.4 用户侧成员销毁（API-WGFB11~16）', () => {
      it('API-WGFB11: 销毁活跃成员——会话只读、worktree 保留', async () => {
        const { wg, dev } = await freshGroup({ worktreeMode: 'PER_MEMBER' });
        const worktreePath = dev.worktreePath;
        fake.events.length = 0;
        fake.removedPaths.length = 0;

        const destroyed = await destroyMemberUx(userA.token, wg.id, dev.id);
        expect(destroyed).toMatchObject({
          state: 'DESTROYED',
          sessionId: dev.sessionId,
        });
        expect(destroyed.destroyedAt).toBeTruthy();
        const row = await readMemberDoc(dev.id);
        expect(row).toMatchObject({ state: 'DESTROYED' });
        expect(row?.worktreePath).toBe(worktreePath);
        await waitFor(
          async () => {
            const session = await readSessionDoc(dev.sessionId);
            return session?.status === 'ended' ? true : undefined;
          },
          10_000,
          'member session ended',
        );
        expect(fake.events).toContain('acp:stop');
        expect(fake.events).not.toContain('git:worktree:remove');
        expect(fake.events).not.toContain('fs:remove-dir');
      }, 120_000);

      it('API-WGFB12: 非归档组重复销毁幂等', async () => {
        const { wg, dev } = await freshGroup();
        await destroyMemberUx(userA.token, wg.id, dev.id);
        await waitFor(
          () => (fake.events.includes('acp:stop') ? true : undefined),
          10_000,
          'first acp:stop',
        );
        await sleep(300);
        fake.events.length = 0;
        const again = await destroyMemberUx(userA.token, wg.id, dev.id);
        expect(again.state).toBe('DESTROYED');
        await sleep(300);
        expect(fake.events.filter((event) => event === 'acp:stop')).toHaveLength(0);
      }, 120_000);

      it('API-WGFB13: 归档判定先于已销毁幂等', async () => {
        const { wg, dev } = await freshGroup();
        await archiveWorkgroupUx(userA.token, wg.id);
        const archivedMember = await readMemberDoc(dev.id);
        expect(archivedMember?.state).toBe('DESTROYED');
        const error = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) {
            destroyWorkgroupMember(id: $id, memberId: $memberId) { id state }
          }`,
          { id: wg.id, memberId: dev.id },
          userA.token,
        );
        expect(error).toContain('已归档');
        expect((await readMemberDoc(dev.id))?.state).toBe('DESTROYED');
      }, 120_000);

      it('API-WGFB14: 编排者/人类不可销毁', async () => {
        const { wg } = await freshGroup({}, { withMember: false });
        const view = await queryWorkgroupUx(userA.token, wg.id);
        const orchestrator = memberBySlug(view, 'orchestrator');
        const human = memberBySlug(view, 'human');
        for (const memberId of [orchestrator.id, human.id]) {
          const error = await gqlError(
            `mutation D($id: ID!, $memberId: ID!) {
              destroyWorkgroupMember(id: $id, memberId: $memberId) { id state }
            }`,
            { id: wg.id, memberId },
            userA.token,
          );
          expect(error).toContain('不能销毁');
        }
        expect((await readMemberDoc(orchestrator.id))?.state).toBe('ACTIVE');
        expect((await readMemberDoc(human.id))?.state).toBe('ACTIVE');
      }, 120_000);

      it('API-WGFB15: 跨组/不存在 memberId 不泄露存在性', async () => {
        const { wg } = await freshGroup();
        const other = await freshGroup();
        const crossGroup = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) {
            destroyWorkgroupMember(id: $id, memberId: $memberId) { id }
          }`,
          { id: wg.id, memberId: other.dev.id },
          userA.token,
        );
        expect(crossGroup).toContain('成员不存在');
        const groupIdAsMember = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) {
            destroyWorkgroupMember(id: $id, memberId: $memberId) { id }
          }`,
          { id: wg.id, memberId: wg.id },
          userA.token,
        );
        expect(groupIdAsMember).toContain('成员不存在');
        expect((await readMemberDoc(other.dev.id))?.state).toBe('ACTIVE');
      }, 120_000);

      it('API-WGFB16: 并发重复销毁只生效一次', async () => {
        const { wg, dev } = await freshGroup();
        fake.events.length = 0;
        const results = await Promise.allSettled([
          destroyMemberUx(userA.token, wg.id, dev.id),
          destroyMemberUx(userA.token, wg.id, dev.id),
        ]);
        expect(results.some((entry) => entry.status === 'fulfilled')).toBe(true);
        for (const entry of results) {
          if (entry.status === 'rejected') {
            expect(String(entry.reason)).toContain('状态已变化');
          }
        }
        expect((await readMemberDoc(dev.id))?.state).toBe('DESTROYED');
        expect(fake.events.filter((event) => event === 'acp:stop').length).toBeLessThanOrEqual(1);
        expect(fake.events).not.toContain('git:worktree:remove');
      }, 120_000);
    });

    describe('4.5 用户侧成员重试（API-WGFB17~23）', () => {
      it('API-WGFB17: 有会话 FAILED 不得重试', async () => {
        const { wg, dev } = await freshGroup();
        await setMemberState(dev.id, 'FAILED', { failReason: 'runtime failed' });
        const startsBefore = fake.starts.length;
        const error = await gqlError(
          `mutation R($id: ID!, $memberId: ID!) {
            retryWorkgroupMember(id: $id, memberId: $memberId) { id state }
          }`,
          { id: wg.id, memberId: dev.id },
          userA.token,
        );
        expect(error).toContain('继续');
        const row = await readMemberDoc(dev.id);
        expect(row).toMatchObject({
          state: 'FAILED',
          failReason: 'runtime failed',
        });
        expect(String(row?.sessionId)).toBe(dev.sessionId);
        expect(fake.starts.length).toBe(startsBefore);
      }, 120_000);

      it('API-WGFB18: 非 FAILED 不得重试', async () => {
        const { wg, dev } = await freshGroup();
        const error = await gqlError(
          `mutation R($id: ID!, $memberId: ID!) {
            retryWorkgroupMember(id: $id, memberId: $memberId) { id state }
          }`,
          { id: wg.id, memberId: dev.id },
          userA.token,
        );
        expect(error).toContain('不在失败状态');
        expect((await readMemberDoc(dev.id))?.state).toBe('ACTIVE');
      }, 120_000);

      it('API-WGFB19: 归档组不得重试', async () => {
        const { wg } = await freshGroup();
        const view = await queryWorkgroupUx(userA.token, wg.id);
        const dev = memberBySlug(view, 'dev');
        await archiveWorkgroupUx(userA.token, wg.id);
        await setMemberState(dev.id, 'FAILED', { sessionId: null, failReason: 'x' });
        const startsBefore = fake.starts.length;
        const error = await gqlError(
          `mutation R($id: ID!, $memberId: ID!) {
            retryWorkgroupMember(id: $id, memberId: $memberId) { id state }
          }`,
          { id: wg.id, memberId: dev.id },
          userA.token,
        );
        expect(error).toContain('已归档');
        expect(fake.starts.length).toBe(startsBefore);
      }, 120_000);

      it('API-WGFB20: GROUP_SHARED 副本不可用 → CAS 前拒绝且零副作用', async () => {
        const wg = await createWorkgroupUx(userA.token, fake, { worktreeMode: 'GROUP_SHARED' });
        await createMemberViaMcpUx(userA.token, wg, 'dev');
        const view = await queryWorkgroupUx(userA.token, wg.id);
        const dev = memberBySlug(view, 'dev');
        await setGroupSharedRemoved(wg.id);
        await setMemberState(dev.id, 'FAILED', { sessionId: null, failReason: '原始原因' });
        const startsBefore = fake.starts.length;
        const error = await gqlError(
          `mutation R($id: ID!, $memberId: ID!) {
            retryWorkgroupMember(id: $id, memberId: $memberId) { id state }
          }`,
          { id: wg.id, memberId: dev.id },
          userA.token,
        );
        expect(error).toContain('组共享 Worktree 已不可用');
        expect(await readMemberDoc(dev.id)).toMatchObject({
          state: 'FAILED',
          failReason: '原始原因',
        });
        expect(fake.starts.length).toBe(startsBefore);
      }, 120_000);

      it('API-WGFB21: 无会话 FAILED 重试成功转 ACTIVE', async () => {
        const { wg } = await freshGroup({ worktreeMode: 'PER_MEMBER' }, { withMember: false });
        const failed = await createFailedMemberWithoutSession(wg, 'dev');
        const startsBefore = fake.starts.length;
        const retried = await retryMemberUx(userA.token, wg.id, failed.id);
        expect(retried).toMatchObject({ state: 'ACTIVE', failReason: null });
        expect(retried.sessionId).toBeTruthy();
        expect(fake.starts.length).toBe(startsBefore + 1);
        const row = await readMemberDoc(failed.id);
        expect(row).toMatchObject({ state: 'ACTIVE', failReason: null });
        expect(row?.sessionId).toBeTruthy();
        expect(row?.worktreeScope).toBe('MEMBER_ISOLATED');
        expect(row?.worktreePath).toBeTruthy();
      }, 120_000);

      it('API-WGFB22: 重试失败回写 FAILED，不卡 CREATING；恢复后可再次重试', async () => {
        const { wg } = await freshGroup({ worktreeMode: 'PER_MEMBER' }, { withMember: false });
        const failed = await createFailedMemberWithoutSession(wg, 'dev');
        const workspaceId = new mongoose.Types.ObjectId(wg.controllerWorkspaceId);
        const workspaceDoc = await readControllerWorkspace(wg.controllerWorkspaceId);
        const workingDirectoryDoc = await workingDirectories().findOne({ _id: workspaceId });
        await deleteControllerWorkspace(wg.controllerWorkspaceId);

        const error = await gqlError(
          `mutation R($id: ID!, $memberId: ID!) {
            retryWorkgroupMember(id: $id, memberId: $memberId) { id state }
          }`,
          { id: wg.id, memberId: failed.id },
          userA.token,
        );
        expect(error.length).toBeGreaterThan(0);
        const failedRow = await readMemberDoc(failed.id);
        expect(failedRow?.state).toBe('FAILED');
        expect(String(failedRow?.failReason ?? '')).not.toBe('');
        expect(failedRow?.state).not.toBe('CREATING');

        if (workspaceDoc) await controllerWorkspaces().insertOne(workspaceDoc as never);
        if (workingDirectoryDoc) await workingDirectories().insertOne(workingDirectoryDoc as never);
        const retried = await retryMemberUx(userA.token, wg.id, failed.id);
        expect(retried.state).toBe('ACTIVE');
      }, 120_000);

      it('API-WGFB23: 历史无会话失败编排者重试并回写组引用', async () => {
        const { wg } = await freshGroup({}, { withMember: false });
        const view = await queryWorkgroupUx(userA.token, wg.id);
        const orchestrator = memberBySlug(view, 'orchestrator');
        await setMemberState(orchestrator.id, 'FAILED', {
          sessionId: null,
          failReason: 'orphan',
        });
        await groups().updateOne(
          { _id: new mongoose.Types.ObjectId(wg.id) },
          { $set: { orchestratorMemberId: null } },
        );
        const startsBefore = fake.starts.length;
        const retried = await retryMemberUx(userA.token, wg.id, orchestrator.id);
        expect(retried).toMatchObject({ state: 'ACTIVE', failReason: null });
        expect(retried.sessionId).toBeTruthy();
        expect(fake.starts.length).toBe(startsBefore + 1);
        const group = await readGroupDoc(wg.id);
        expect(String(group?.orchestratorMemberId)).toBe(orchestrator.id);

        // 编排者 MCP 装配可用（抽检）
        const { sessionToken } = await import('./workgroup-worktree-modes-support.js');
        const token = sessionToken(fake, retried.sessionId);
        const list = await mcpCall(
          fake,
          token,
          retried.sessionId,
          ORCHESTRATOR_TOOLS,
          'members_list',
          {},
        );
        expect(list.isError).toBe(false);
      }, 120_000);
    });

    describe('4.6 一键全部已读（API-WGFB24~27）', () => {
      const MEMBER_TOOLS = 'agent-workgroup-member-tools';

      async function orchestratorSend(
        wg: UxWorkgroupFixture,
        slug: string,
        body: string,
        receivers: string[],
      ) {
        const result = await mcpCall(
          fake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          MEMBER_TOOLS,
          'message_send',
          {
            slug,
            subject: slug,
            description: slug,
            body,
            receivers,
          },
        );
        expect(result.isError).toBe(false);
      }

      async function seedUnreadMessages(wg: UxWorkgroupFixture): Promise<{ broadcastId: string; directedId: string }> {
        const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        await orchestratorSend(wg, `broadcast-${suffix}`, '广播正文', []);
        await orchestratorSend(wg, `to-human-${suffix}`, '定向人类', ['human']);
        await orchestratorSend(wg, `to-dev-${suffix}`, '只发给成员', ['dev']);
        // 人类自己发送的消息不计入人类未读
        await sendMessageUx(userA.token, wg.id, {
          body: '人类自己发送',
          receivers: ['orchestrator'],
        });
        const view = await queryWorkgroupUx(userA.token, wg.id);
        const broadcast = view.messages.find((message: any) => message.slug === `broadcast-${suffix}`);
        const directed = view.messages.find((message: any) => message.slug === `to-human-${suffix}`);
        return { broadcastId: broadcast.id, directedId: directed.id };
      }

      it('API-WGFB24: 只标记 @人类 未读并返回计数', async () => {
        const { wg } = await freshGroup();
        await seedUnreadMessages(wg);
        const result = await markAllReadUx(userA.token, wg.id);
        expect(result).toEqual({ markedCount: 2, unreadForHuman: 0 });
        const view = await queryWorkgroupUx(userA.token, wg.id);
        expect(view.unreadForHuman).toBe(0);
        expect(view.messages.every((message: any) => message.unreadForHuman === false)).toBe(true);
        expect(
          await reads().countDocuments({
            workgroupId: new mongoose.Types.ObjectId(wg.id),
            memberSlug: 'human',
          }),
        ).toBe(2);
      }, 120_000);

      it('API-WGFB25: 归档组与只读工作区可标记已读', async () => {
        // ① 归档组
        const { wg } = await freshGroup({}, { withMember: false });
        await archiveWorkgroupUx(userA.token, wg.id);
        await messages().insertOne({
          _id: new mongoose.Types.ObjectId(),
          userId: new mongoose.Types.ObjectId(userA.userId),
          tenantId: new mongoose.Types.ObjectId(userA.tenantId),
          workgroupId: new mongoose.Types.ObjectId(wg.id),
          slug: `archived-${Date.now().toString(36)}`,
          subject: '归档后',
          description: '归档后',
          body: '归档后',
          senderSlug: 'orchestrator',
          receiverSlugs: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never);
        const archivedDispatchBefore = dispatchedMessages.length;
        expect(await markAllReadUx(userA.token, wg.id)).toEqual({
          markedCount: 1,
          unreadForHuman: 0,
        });
        expect(dispatchedMessages.length).toBe(archivedDispatchBefore);

        // ② 团队全局工作区（developer，只读）
        const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        const team = await internalApi('/internal/tenants', 'POST', {
          name: `wgux-ro-${suffix}`.slice(0, 60),
        });
        expect(team.status, JSON.stringify(team.body)).toBe(201);
        const teamTenantId = team.body.tenant.id as string;
        const teamGlobalId = team.body.globalWorkspace.id as string;
        const joined = await internalApi(`/internal/tenants/${teamTenantId}/members`, 'POST', {
          username: userB.username,
          role: 'developer',
        });
        expect([200, 201], JSON.stringify(joined.body)).toContain(joined.status);

        const groupId = new mongoose.Types.ObjectId();
        const controllerWorkspaceId = new mongoose.Types.ObjectId();
        await groups().insertOne({
          _id: groupId,
          userId: new mongoose.Types.ObjectId(userB.userId),
          tenantId: new mongoose.Types.ObjectId(teamTenantId),
          workspaceId: new mongoose.Types.ObjectId(teamGlobalId),
          controllerWorkspaceId,
          controllerId: new mongoose.Types.ObjectId(fake.controllerId),
          name: `team-readonly-${suffix}`,
          goal: '只读目标',
          agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
          worktreeMode: 'NONE',
          status: 'ACTIVE',
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never);
        await messages().insertOne({
          _id: new mongoose.Types.ObjectId(),
          userId: new mongoose.Types.ObjectId(userB.userId),
          tenantId: new mongoose.Types.ObjectId(teamTenantId),
          workgroupId: groupId,
          slug: `team-unread-${suffix}`,
          subject: '未读',
          description: '未读',
          body: '未读',
          senderSlug: 'orchestrator',
          receiverSlugs: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        } as never);

        const readOnlyDispatchBefore = dispatchedMessages.length;
        const result = await markAllReadUx(userB.token, String(groupId), teamGlobalId);
        expect(result).toEqual({ markedCount: 1, unreadForHuman: 0 });
        expect(dispatchedMessages.length).toBe(readOnlyDispatchBefore);
      }, 180_000);

      it('API-WGFB26: 无未读/重复/并发幂等', async () => {
        const { wg } = await freshGroup();
        await seedUnreadMessages(wg);
        const first = await markAllReadUx(userA.token, wg.id);
        expect(first.markedCount).toBe(2);
        expect(await markAllReadUx(userA.token, wg.id)).toEqual({
          markedCount: 0,
          unreadForHuman: 0,
        });

        // 并发：唯一索引吸收，合计等于实际未读
        const concurrentGroup = await freshGroup();
        await seedUnreadMessages(concurrentGroup.wg);
        const results = await Promise.all([
          markAllReadUx(userA.token, concurrentGroup.wg.id),
          markAllReadUx(userA.token, concurrentGroup.wg.id),
        ]);
        expect(results.reduce((sum, entry) => sum + entry.markedCount, 0)).toBe(2);
        expect(results.every((entry) => entry.unreadForHuman === 0)).toBe(true);
        expect(
          await reads().countDocuments({
            workgroupId: new mongoose.Types.ObjectId(concurrentGroup.wg.id),
            memberSlug: 'human',
          }),
        ).toBe(2);
      }, 180_000);

      it('API-WGFB27: 不可见组不泄露存在性', async () => {
        const { wg } = await freshGroup();
        await seedUnreadMessages(wg);
        const error = await gqlError(
          `mutation M($id: ID!) { markWorkgroupMessagesRead(id: $id) { markedCount } }`,
          { id: wg.id },
          userB.token,
        );
        expect(error).toContain('工作组不存在');
        expect(
          await reads().countDocuments({
            workgroupId: new mongoose.Types.ObjectId(wg.id),
            memberSlug: 'human',
          }),
        ).toBe(0);
      }, 120_000);
    });

    describe('4.7 鉴权、只读与可见性（API-WGFB28~29）', () => {
      it('API-WGFB28: 未登录/越权/全局只读写入口', async () => {
        const { wg, dev } = await freshGroup();

        const createInput = {
          name: 'unauth',
          goal: 'ship it',
          controllerId: fake.controllerId,
          acpServerType: 'opencode',
          controllerWorkspaceId: wg.controllerWorkspaceId,
          worktreeMode: 'NONE',
        };
        expect(
          await gqlError(
            `mutation C($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
            { input: createInput },
          ),
        ).toBe('Not authenticated');
        expect(
          await gqlError(
            `mutation D($id: ID!, $memberId: ID!) {
              destroyWorkgroupMember(id: $id, memberId: $memberId) { id }
            }`,
            { id: wg.id, memberId: dev.id },
          ),
        ).toBe('Not authenticated');
        expect(
          await gqlError(
            `mutation R($id: ID!, $memberId: ID!) {
              retryWorkgroupMember(id: $id, memberId: $memberId) { id }
            }`,
            { id: wg.id, memberId: dev.id },
          ),
        ).toBe('Not authenticated');

        // 越权（组不可见统一 NOT_FOUND 语义）
        for (const query of [
          `mutation D($id: ID!, $memberId: ID!) {
            destroyWorkgroupMember(id: $id, memberId: $memberId) { id }
          }`,
          `mutation R($id: ID!, $memberId: ID!) {
            retryWorkgroupMember(id: $id, memberId: $memberId) { id }
          }`,
        ]) {
          const error = await gqlError(
            query,
            { id: wg.id, memberId: dev.id },
            userB.token,
          );
          expect(error).toContain('工作组不存在');
        }
        expect((await readMemberDoc(dev.id))?.state).toBe('ACTIVE');

        // 全局只读工作区写入拦截
        const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        const team = await internalApi('/internal/tenants', 'POST', {
          name: `wgux-ro2-${suffix}`.slice(0, 60),
        });
        expect(team.status, JSON.stringify(team.body)).toBe(201);
        const teamTenantId = team.body.tenant.id as string;
        const teamGlobalId = team.body.globalWorkspace.id as string;
        await internalApi(`/internal/tenants/${teamTenantId}/members`, 'POST', {
          username: userB.username,
          role: 'developer',
        });

        expect(
          await gqlError(
            `mutation C($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
            { input: { ...createInput, name: 'ro-create' } },
            userB.token,
            teamGlobalId,
          ),
        ).toBe('global workspace is read-only');
        expect(
          await gqlError(
            `mutation D($id: ID!, $memberId: ID!) {
              destroyWorkgroupMember(id: $id, memberId: $memberId) { id }
            }`,
            { id: new mongoose.Types.ObjectId().toString(), memberId: new mongoose.Types.ObjectId().toString() },
            userB.token,
            teamGlobalId,
          ),
        ).toBe('global workspace is read-only');
        expect(
          await gqlError(
            `mutation R($id: ID!, $memberId: ID!) {
              retryWorkgroupMember(id: $id, memberId: $memberId) { id }
            }`,
            { id: new mongoose.Types.ObjectId().toString(), memberId: new mongoose.Types.ObjectId().toString() },
            userB.token,
            teamGlobalId,
          ),
        ).toBe('global workspace is read-only');
      }, 180_000);

      it('API-WGFB29: 项目工作区存在但控制器行缺失 → controllerName=null', async () => {
        const { wg } = await freshGroup({}, { withMember: false });
        const before = await queryWorkgroupUx(userA.token, wg.id);
        const controllerDoc = await controllers().findOne({
          _id: new mongoose.Types.ObjectId(fake.controllerId),
        });
        expect(controllerDoc).not.toBeNull();
        await deleteController(fake.controllerId);
        try {
          const view = await queryWorkgroupUx(userA.token, wg.id);
          expect(view.projectWorkspace).toEqual({
            id: before.projectWorkspace.id,
            name: before.projectWorkspace.name,
            path: before.projectWorkspace.path,
            controllerName: null,
          });
          expect(view.goal).toBe('标准目标');
        } finally {
          await controllers().insertOne(controllerDoc as never);
        }
      }, 120_000);
    });
  },
);
