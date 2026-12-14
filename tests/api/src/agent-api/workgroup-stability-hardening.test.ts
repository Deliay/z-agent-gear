import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  MONGODB_URI,
  REDIS_URL,
  MEMBER_TOOLS,
  acquireRevertLock,
  archiveWorkgroup,
  commandCount,
  completePrompt,
  createMemberViaMcp,
  createWorkgroup,
  destroyMember,
  destroyWorktrees,
  gql,
  gqlError,
  injectedMessages,
  internalApi,
  mcpCall,
  memberBySlug,
  nextAcpStartSession,
  publishStatus,
  querySession,
  queryShared,
  querySummaries,
  queryWorkgroup,
  queryWorktrees,
  readGroupDoc,
  readMemberDoc,
  readMessageDoc,
  readQueueDocs,
  readSessionDoc,
  registerFakeController,
  releaseRevertLock,
  runPrompt,
  seedLegacyMessage,
  sendMessage,
  sessionToken,
  setCleanupState,
  setSessionStatus,
  setSharedCleanupState,
  sleep,
  waitFor,
  waitMemberState,
  type FakeController,
  type WorkgroupFixture,
} from './workgroup-stability-hardening-support.js';

/**
 * 工作组稳定性与耐用性加固 API 集成测试（Issue #763 / API-WGSTB1~45）。
 *
 * 前置：`aspire start && aspire wait agent-api controller-api`，并注入 API_URL /
 * CONTROLLER_API_URL / INTERNAL_API_TOKEN / MONGODB_URI / REDIS_URL。
 * 与 `docs/engineering/plan/20261213-feat-workgroup-stability-hardening-api-spec.md` 对应。
 */

describe.skipIf(!process.env.INTERNAL_API_TOKEN || !MONGODB_URI)(
  'Workgroup 稳定性加固 API（#763 / API-WGSTB*）',
  () => {
    let user: FrontUser;
    let userB: FrontUser;
    let fake: FakeController;
    let db: mongoose.Connection | null = null;

    async function newGroup(
      input: Record<string, unknown> = {},
      controller: FakeController = fake,
      token = user.token,
    ): Promise<WorkgroupFixture> {
      return createWorkgroup(token, controller, input);
    }

    async function waitIdle(sessionId: string, timeoutMs = 20_000): Promise<void> {
      await waitFor(
        async () => {
          const session = await querySession(user.token, sessionId);
          return session?.status === 'idling' ? true : undefined;
        },
        timeoutMs,
        `session ${sessionId} idling`,
      );
    }

    async function memberWithSession(
      wg: WorkgroupFixture,
      slug: string,
      worktreeMode = 'ISOLATED',
    ): Promise<{ member: any; sessionId: string; token: string }> {
      await createMemberViaMcp(wg, slug, worktreeMode);
      const member = await waitMemberState(user.token, wg.id, slug, 'ACTIVE');
      const sessionId = member.sessionId as string;
      await waitFor(
        () => wg.fake.starts.find((entry) => entry.sessionId === sessionId),
        20_000,
        `${slug} acp:start`,
      );
      await waitIdle(sessionId);
      return { member, sessionId, token: sessionToken(wg.fake, sessionId) };
    }

    function resetFakeFlags(): void {
      fake.flags.ignoreCancel = false;
      fake.flags.failWorktreeAdd = false;
      fake.flags.gitRemoveSuccess = true;
      fake.flags.fsRemoveSuccess = true;
      fake.flags.startDelayMs = 0;
      fake.events.length = 0;
      fake.messages.length = 0;
    }

    beforeAll(async () => {
      user = await createFrontUser();
      userB = await createFrontUser();
      fake = await registerFakeController(user.token, 'main');
      if (MONGODB_URI) {
        await mongoose.connect(MONGODB_URI);
        db = mongoose.connection;
      }
    }, 180_000);

    afterAll(async () => {
      fake?.client.disconnect();
      if (db) await mongoose.disconnect();
    }, 60_000);

    describe('4.1 投递方式字段与默认（API-WGSTB1~4）', () => {
      it('API-WGSTB1~4: 缺省 QUEUE / 显式 INTERRUPT / 历史行兜底 / 非法枚举拒绝', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-a');

        const defaultSent = await sendMessage(user.token, wg.id, {
          body: '普通消息',
          receivers: ['worker-a'],
        });
        expect(defaultSent.delivery).toBe('QUEUE');
        expect((await readMessageDoc(defaultSent.slug))?.delivery).toBe('QUEUE');

        const interruptSent = await sendMessage(user.token, wg.id, {
          body: '紧急消息',
          receivers: ['worker-a'],
          delivery: 'INTERRUPT',
        });
        expect(interruptSent.delivery).toBe('INTERRUPT');
        expect((await readMessageDoc(interruptSent.slug))?.delivery).toBe('INTERRUPT');
        await waitFor(
          () => injectedMessages(fake, member.sessionId).length >= 2 || undefined,
          20_000,
          'interrupt delivered',
        );

        const groupDoc = await readGroupDoc(wg.id);
        await seedLegacyMessage({
          userId: String(groupDoc!.userId),
          tenantId: String(groupDoc!.tenantId),
          workgroupId: wg.id,
          slug: `legacy-${Date.now()}`,
        });
        const view = await queryWorkgroup(user.token, wg.id);
        const legacySlug = view.messages.find((entry: any) => entry.slug.startsWith('legacy-'))?.slug;
        const legacy = view.messages.find((entry: any) => entry.slug === legacySlug);
        expect(legacy?.delivery).toBe('QUEUE');

        const beforeCount = view.messages.length;
        const invalid = await gqlError(
          `mutation Send($id: ID!, $input: WorkgroupMessageInput!) {
            sendWorkgroupMessage(id: $id, input: $input) { id }
          }`,
          { id: wg.id, input: { body: 'x', delivery: 'STEER' } },
          user.token,
        );
        expect(invalid).toContain('QUEUE');
        expect((await queryWorkgroup(user.token, wg.id)).messages).toHaveLength(beforeCount);
      }, 120_000);
    });

    describe('4.2 QUEUE 投递矩阵（API-WGSTB5~11）', () => {
      it('API-WGSTB5~7: idling 即时派发、running 排队、多条保序；均不打断', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-q');

        await sendMessage(user.token, wg.id, { body: 'idle-msg', receivers: ['worker-q'] });
        await waitFor(
          () => injectedMessages(fake, member.sessionId).some((text) => text.includes('idle-msg')) || undefined,
          20_000,
          'idle message delivered',
        );
        expect(commandCount(fake, 'acp:cancel')).toBe(0);

        await runPrompt(fake, member.sessionId);
        await waitFor(
          async () => ((await querySession(user.token, member.sessionId))?.status === 'running' ? true : undefined),
          10_000,
          'session running',
        );
        const before = injectedMessages(fake, member.sessionId).length;
        for (const text of ['queue-1', 'queue-2', 'queue-3']) {
          await sendMessage(user.token, wg.id, { body: text, receivers: ['worker-q'] });
        }
        await sleep(1000);
        expect(injectedMessages(fake, member.sessionId)).toHaveLength(before);
        expect(commandCount(fake, 'acp:cancel')).toBe(0);
        const queue = await readQueueDocs(member.sessionId);
        expect(queue.filter((row) => row.status === 'PENDING' && row.mode === 'QUEUE')).toHaveLength(3);

        await completePrompt(fake, member.sessionId);
        await waitFor(
          () => injectedMessages(fake, member.sessionId).length >= before + 3 || undefined,
          25_000,
          'queued messages delivered',
        );
        const delivered = injectedMessages(fake, member.sessionId).slice(before);
        expect(delivered[0]).toContain('queue-1');
        expect(delivered[1]).toContain('queue-2');
        expect(delivered[2]).toContain('queue-3');
      }, 180_000);

      it('API-WGSTB8~10: creating/connecting/disconnected/ended 跳过投递且收件箱可查', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-skip');

        for (const status of ['creating', 'connecting', 'disconnected']) {
          await setSessionStatus(member.sessionId, status);
          const sent = await sendMessage(user.token, wg.id, {
            body: `skip-${status}`,
            receivers: ['worker-skip'],
          });
          expect(sent.delivery).toBe('QUEUE');
          expect((await readQueueDocs(member.sessionId)).filter((row) => row.status === 'PENDING')).toHaveLength(0);
          expect(injectedMessages(fake, member.sessionId)).toHaveLength(0);
        }
        expect((await readMessageDoc('skip-creating'))?.slug).toBe('skip-creating');
        expect(commandCount(fake, 'acp:cancel')).toBe(0);

        // 恢复 idling 后成员可从收件箱查收
        await setSessionStatus(member.sessionId, 'idling');
        const unread = await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'messages_unread', {});
        expect(unread.isError).toBe(false);
        expect((unread.data as any[]).some((row) => row.slug === 'skip-creating')).toBe(true);

        // ended：零入队、零注入、不 resume
        await setSessionStatus(member.sessionId, 'ended');
        fake.events.length = 0;
        await sendMessage(user.token, wg.id, { body: 'skip-ended', receivers: ['worker-skip'] });
        await sleep(800);
        expect(injectedMessages(fake, member.sessionId)).toHaveLength(0);
        expect(fake.events).not.toContain('acp:resume');
        expect(fake.events).not.toContain('acp:start');
        expect((await readMemberDoc(member.member.id))?.state).toBe('ACTIVE');
      }, 180_000);

      it('API-WGSTB11: 待发队列已满不叠加、不降级为硬打断、不向发送方抛错', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-full');
        await runPrompt(fake, member.sessionId);
        await waitFor(
          async () => ((await querySession(user.token, member.sessionId))?.status === 'running' ? true : undefined),
          10_000,
          'session running',
        );

        const now = new Date();
        await db!.collection('sessionqueuedprompts').insertMany(
          Array.from({ length: 20 }, (_, index) => ({
            sessionId: new mongoose.Types.ObjectId(member.sessionId),
            mode: 'QUEUE',
            status: 'PENDING',
            content: `seed-${index}`,
            parts: [],
            attempts: 0,
            error: null,
            createdAt: now,
            updatedAt: now,
          })),
        );

        const sent = await sendMessage(user.token, wg.id, {
          body: 'overflow',
          receivers: ['worker-full'],
        });
        expect(sent.slug).toBeTruthy();
        await sleep(1000);
        expect((await readQueueDocs(member.sessionId)).filter((row) => row.status === 'PENDING')).toHaveLength(20);
        expect(commandCount(fake, 'acp:cancel')).toBe(0);
        expect((await readMessageDoc('overflow'))?.slug).toBe('overflow');
      }, 120_000);
    });

    describe('4.3 INTERRUPT 投递矩阵（API-WGSTB12~16）', () => {
      it('API-WGSTB12~13: idling 不打断即时送达；running 先停后发', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-i');

        await sendMessage(user.token, wg.id, {
          body: 'idle-interrupt',
          receivers: ['worker-i'],
          delivery: 'INTERRUPT',
        });
        await waitFor(
          () => injectedMessages(fake, member.sessionId).some((text) => text.includes('idle-interrupt')) || undefined,
          20_000,
          'idle interrupt delivered',
        );
        expect(commandCount(fake, 'acp:cancel')).toBe(0);

        await runPrompt(fake, member.sessionId);
        await waitFor(
          async () => ((await querySession(user.token, member.sessionId))?.status === 'running' ? true : undefined),
          10_000,
          'session running',
        );
        await sendMessage(user.token, wg.id, {
          body: 'running-interrupt',
          receivers: ['worker-i'],
          delivery: 'INTERRUPT',
        });
        await waitFor(() => (commandCount(fake, 'acp:cancel') >= 1 ? true : undefined), 10_000, 'cancel');
        // fake 收到 cancel 后模拟回合结束；通知只能在结束之后送达
        await waitFor(
          () => injectedMessages(fake, member.sessionId).some((text) => text.includes('running-interrupt')) || undefined,
          20_000,
          'interrupt delivered after stop',
        );
      }, 150_000);

      it('API-WGSTB15: 回滚持锁期间入队延迟派发，不写已读、不误报失败', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-revert');

        await acquireRevertLock(member.sessionId);
        try {
          await sendMessage(user.token, wg.id, {
            body: 'during-revert',
            receivers: ['worker-revert'],
          });
          await waitFor(
            async () =>
              (await readQueueDocs(member.sessionId)).some(
                (row) => row.status === 'PENDING' && String(row.content).includes('during-revert'),
              )
                ? true
                : undefined,
            15_000,
            'queued during revert',
          );
          expect(commandCount(fake, 'acp:cancel')).toBe(0);
        } finally {
          await releaseRevertLock(member.sessionId);
        }
        await runPrompt(fake, member.sessionId);
        await completePrompt(fake, member.sessionId);
        await waitFor(
          () => injectedMessages(fake, member.sessionId).some((text) => text.includes('during-revert')) || undefined,
          25_000,
          'deferred message delivered',
        );
      }, 150_000);

      it('API-WGSTB16: 投递不写已读（成员未读仍可查收；人类未读与 delivery 无关）', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-read');

        await sendMessage(user.token, wg.id, {
          body: 'unread-queue',
          receivers: ['worker-read'],
          delivery: 'QUEUE',
        });
        await sendMessage(user.token, wg.id, {
          body: 'unread-interrupt',
          receivers: ['worker-read'],
          delivery: 'INTERRUPT',
        });
        const unread = await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'messages_unread', {});
        const slugs = (unread.data as any[]).map((row) => row.slug);
        expect(slugs).toContain('unread-queue');
        expect(slugs).toContain('unread-interrupt');

        const view = await queryWorkgroup(user.token, wg.id);
        expect(view.unreadForHuman).toBe(0);
      }, 120_000);
    });

    describe('4.4 跨上下文归属与 MCP 参数（API-WGSTB17~21）', () => {
      it('API-WGSTB17: 团队工作区投递不报 Session not found，归属会话 userId', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-team');

        await sendMessage(user.token, wg.id, { body: 'team-msg', receivers: ['worker-team'] });
        await waitFor(
          () => injectedMessages(fake, member.sessionId).some((text) => text.includes('team-msg')) || undefined,
          25_000,
          'team workspace delivered',
        );
        const queue = await readQueueDocs(member.sessionId);
        expect(queue).toHaveLength(0);
      }, 120_000);

      it('API-WGSTB18~21: MCP delivery 归一/非法值/读工具不透出', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const sender = await memberWithSession(wg, 'member-a');
        const receiver = await memberWithSession(wg, 'member-b');

        const interrupt = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'message_send', {
          slug: 'mcp-interrupt',
          subject: 's',
          description: 'd',
          body: 'b',
          receivers: ['member-b'],
          delivery: 'interrupt',
        });
        expect(interrupt.isError).toBe(false);
        expect((await readMessageDoc('mcp-interrupt'))?.delivery).toBe('INTERRUPT');

        const upper = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'message_send', {
          slug: 'mcp-queue',
          subject: 's',
          description: 'd',
          body: 'b',
          receivers: ['member-b'],
          delivery: 'QUEUE',
        });
        expect(upper.isError).toBe(false);
        expect((await readMessageDoc('mcp-queue'))?.delivery).toBe('QUEUE');

        const invalid = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'message_send', {
          slug: 'mcp-invalid',
          subject: 's',
          description: 'd',
          body: 'b',
          delivery: 'steer',
        });
        expect(invalid.isError).toBe(true);
        expect((invalid.data as any).code).toBe('INVALID_PARAMS');
        expect(await readMessageDoc('mcp-invalid')).toBeNull();

        const listResponse = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'messages_list', {});
        expect((listResponse.data as any[]).every((row) => !('delivery' in row))).toBe(true);
        const unread = await mcpCall(fake, receiver.token, receiver.sessionId, MEMBER_TOOLS, 'messages_unread', {});
        expect((unread.data as any[]).every((row) => !('delivery' in row))).toBe(true);
      }, 150_000);
    });

    describe('4.5 成员状态一致性（API-WGSTB22~27）', () => {
      it('API-WGSTB22/25: 旧会话迟到 ended 不误杀重试成员；重试清旧 sessionId', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-retry');
        const oldSessionId = member.sessionId;

        await publishStatus({ sessionId: oldSessionId, status: 'ended', statusSeq: 2 });
        const failed = await waitMemberState(user.token, wg.id, 'worker-retry', 'FAILED');
        expect(String(failed.sessionId)).toBe(oldSessionId);

        const nextStart = nextAcpStartSession(fake);
        await createMemberViaMcp(wg, 'worker-retry', 'ISOLATED');
        const newSessionId = await nextStart;
        await waitMemberState(user.token, wg.id, 'worker-retry', 'ACTIVE');

        await publishStatus({ sessionId: oldSessionId, status: 'ended', statusSeq: 3 });
        await sleep(1000);
        const active = await waitMemberState(user.token, wg.id, 'worker-retry', 'ACTIVE');
        expect(String(active.sessionId)).toBe(newSessionId);
        expect(active.failReason).toBeNull();
        expect(newSessionId).not.toBe(oldSessionId);
      }, 180_000);

      it('API-WGSTB23: 同步拉起失败（git:worktree:add 失败）收敛 FAILED，sessionId 为空', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        fake.flags.failWorktreeAdd = true;
        const failed = await createMemberViaMcp(wg, 'worker-fail', 'ISOLATED');
        expect(failed.isError).toBe(true);
        const row = await waitMemberState(user.token, wg.id, 'worker-fail', 'FAILED');
        expect(row.sessionId).toBeNull();
        expect(row.failReason).toBeTruthy();
        fake.flags.failWorktreeAdd = false;
      }, 120_000);

      it('API-WGSTB24: 重复结束通知幂等（失败原因不被二次改写）', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-idem');

        await publishStatus({ sessionId: member.sessionId, status: 'ended', statusSeq: 2 });
        const failed = await waitMemberState(user.token, wg.id, 'worker-idem', 'FAILED');
        const reason = failed.failReason;
        await publishStatus({ sessionId: member.sessionId, status: 'ended', statusSeq: 3 });
        await sleep(800);
        const again = await waitMemberState(user.token, wg.id, 'worker-idem', 'FAILED');
        expect(again.failReason).toBe(reason);
      }, 120_000);

      it('API-WGSTB26: 归档与启动并发最终唯一态（ARCHIVED 组无 ACTIVE 成员）', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        await createMemberViaMcp(wg, 'worker-race', 'ISOLATED');
        await archiveWorkgroup(user.token, wg.id, false);

        const view = await queryWorkgroup(user.token, wg.id);
        expect(view.status).toBe('ARCHIVED');
        const agentMembers = (view.members as any[]).filter((entry) => entry.kind !== 'HUMAN');
        expect(agentMembers.every((entry) => entry.state === 'DESTROYED')).toBe(true);
      }, 120_000);

      it('API-WGSTB27: 不变量——不存在稳定「成员 ACTIVE + 会话 ended」', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const nextStart = nextAcpStartSession(fake);
        await createMemberViaMcp(wg, 'worker-invariant', 'ISOLATED');
        const sessionId = await nextStart;
        await publishStatus({ sessionId, status: 'ended', statusSeq: 2 });
        await setSessionStatus(sessionId, 'ended');

        const outcome = await waitFor(
          async () => {
            const view = await queryWorkgroup(user.token, wg.id);
            const member = view.members.find((entry: any) => entry.slug === 'worker-invariant');
            if (!member) return undefined;
            if (member.state === 'FAILED') return 'failed';
            if (member.state === 'ACTIVE') {
              const session = await readSessionDoc(String(member.sessionId));
              if (session && session.status !== 'ended' && session.status !== 'removed') return 'active-live';
            }
            return undefined;
          },
          15_000,
          'invariant convergence',
        );
        expect(['failed', 'active-live']).toContain(outcome);
        const view = await queryWorkgroup(user.token, wg.id);
        const member = view.members.find((entry: any) => entry.slug === 'worker-invariant');
        if (member.state === 'ACTIVE') {
          const session = await readSessionDoc(String(member.sessionId));
          expect(['ended', 'removed']).not.toContain(session?.status);
        }
      }, 120_000);
    });

    describe('4.6 Worktree 销毁终态与编排者保护（API-WGSTB28~33）', () => {
      it('API-WGSTB28: 销毁运行中成员 → 成员 DESTROYED、清理 REMOVED、先停后删', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-wt');
        fake.events.length = 0;

        const result = await destroyMember(user.token, wg.id, member.member.id);
        expect(result.destroyed).toBe(1);
        const row = await readMemberDoc(member.member.id);
        expect(row?.state).toBe('DESTROYED');
        expect(row?.destroyedAt).toBeTruthy();
        expect(row?.worktreeCleanupState).toBe('REMOVED');
        const stopIndex = fake.events.indexOf('acp:stop');
        const removeIndex = fake.events.indexOf('git:worktree:remove');
        expect(stopIndex).toBeGreaterThanOrEqual(0);
        expect(removeIndex).toBeGreaterThan(stopIndex);
        // 会话保留只读回看
        expect(row?.sessionId).toBeTruthy();
      }, 180_000);

      it('API-WGSTB29: 移除失败仍 DESTROYED 且可重试；重试成功 REMOVED', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-wtfail');
        fake.flags.gitRemoveSuccess = false;
        fake.flags.fsRemoveSuccess = false;

        const first = await destroyMember(user.token, wg.id, member.member.id);
        expect(first.failed).toBe(1);
        const failedRow = await readMemberDoc(member.member.id);
        expect(failedRow?.state).toBe('DESTROYED');
        expect(failedRow?.worktreeCleanupState).toBe('FAILED');
        expect(failedRow?.worktreeCleanupError).toBeTruthy();

        fake.flags.gitRemoveSuccess = true;
        fake.flags.fsRemoveSuccess = true;
        const retry = await destroyMember(user.token, wg.id, member.member.id);
        expect(retry.destroyed).toBe(1);
        const removed = await readMemberDoc(member.member.id);
        expect(removed?.state).toBe('DESTROYED');
        expect(removed?.worktreeCleanupState).toBe('REMOVED');
      }, 180_000);

      it('API-WGSTB30~33: ACTIVE 组编排者单行拒绝/批量 skipped；归档后放行；已清理幂等', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const orchestrator = memberBySlug(await queryWorkgroup(user.token, wg.id), 'orchestrator');
        const other = await memberWithSession(wg, 'worker-batch');

        fake.events.length = 0;
        const rejected = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) {
            destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed }
          }`,
          { id: wg.id, memberId: orchestrator.id },
          user.token,
        );
        expect(rejected).toContain('请先归档或删除工作组');
        expect(fake.events).toHaveLength(0);
        expect((await readMemberDoc(orchestrator.id))?.state).toBe('ACTIVE');
        expect((await readMemberDoc(orchestrator.id))?.worktreeCleanupState).toBe('NONE');

        const batch = await destroyWorktrees(user.token, wg.id);
        expect(batch.skipped).toBe(1);
        expect(batch.failed).toBe(0);
        expect(batch.results.find((item: any) => item.memberSlug === 'orchestrator')?.skipped).toBe(true);
        expect(batch.destroyed).toBe(1);
        expect((await readMemberDoc(other.member.id))?.worktreeCleanupState).toBe('REMOVED');

        await archiveWorkgroup(user.token, wg.id, false);
        const archived = await destroyMember(user.token, wg.id, orchestrator.id);
        expect(archived.destroyed).toBe(1);
        expect((await readMemberDoc(orchestrator.id))?.worktreeCleanupState).toBe('REMOVED');

        const idempotent = await destroyMember(user.token, wg.id, orchestrator.id);
        expect(idempotent.skipped).toBe(1);
      }, 240_000);
    });

    describe('4.7 cleanupRetryable 派生口径（API-WGSTB34~37）', () => {
      it('API-WGSTB34~36: NONE/FAILED 可销毁、REMOVED 不可、PENDING 租约边界', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-clean');

        let rows = await queryWorktrees(user.token, wg.id);
        let row = rows.find((entry) => entry.memberSlug === 'worker-clean');
        expect(row?.cleanupState).toBe('NONE');
        expect(row?.cleanupRetryable).toBe(true);

        await setCleanupState(member.member.id, { state: 'FAILED', error: 'boom' });
        rows = await queryWorktrees(user.token, wg.id);
        row = rows.find((entry) => entry.memberSlug === 'worker-clean');
        expect(row?.cleanupRetryable).toBe(true);

        await setCleanupState(member.member.id, { state: 'PENDING', attemptedAt: new Date() });
        rows = await queryWorktrees(user.token, wg.id);
        row = rows.find((entry) => entry.memberSlug === 'worker-clean');
        expect(row?.cleanupRetryable).toBe(false);

        await setCleanupState(member.member.id, {
          state: 'PENDING',
          attemptedAt: new Date(Date.now() - 3 * 60 * 1000),
        });
        rows = await queryWorktrees(user.token, wg.id);
        row = rows.find((entry) => entry.memberSlug === 'worker-clean');
        expect(row?.cleanupRetryable).toBe(true);

        await destroyMember(user.token, wg.id, member.member.id);
        rows = await queryWorktrees(user.token, wg.id);
        row = rows.find((entry) => entry.memberSlug === 'worker-clean');
        expect(row?.cleanupState).toBe('REMOVED');
        expect(row?.cleanupRetryable).toBe(false);
      }, 180_000);

      it('API-WGSTB37: 组共享副本同口径', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'GROUP_SHARED' });

        let shared = await queryShared(user.token, wg.id);
        expect(shared?.cleanupState).toBe('NONE');
        expect(shared?.cleanupRetryable).toBe(true);

        await setSharedCleanupState(wg.id, { state: 'PENDING', attemptedAt: new Date() });
        shared = await queryShared(user.token, wg.id);
        expect(shared?.cleanupRetryable).toBe(false);

        await setSharedCleanupState(wg.id, {
          state: 'PENDING',
          attemptedAt: new Date(Date.now() - 3 * 60 * 1000),
        });
        shared = await queryShared(user.token, wg.id);
        expect(shared?.cleanupRetryable).toBe(true);
      }, 120_000);
    });

    describe('4.8 汇总读模型（API-WGSTB38~43）', () => {
      it('API-WGSTB38~42: 形状最小 / archived 三态 / 未读一致 / memberCount / 可见性', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        await memberWithSession(wg, 'worker-sum');
        const summaries = await querySummaries(user.token);
        const summary = summaries.find((entry) => entry.id === wg.id);
        expect(Object.keys(summary).sort()).toEqual(
          ['createdAt', 'id', 'memberCount', 'name', 'status', 'unreadForHuman'].sort(),
        );
        expect(summary.memberCount).toBe(2);

        const view = await queryWorkgroup(user.token, wg.id);
        expect(summary.unreadForHuman).toBe(view.unreadForHuman);

        const archivedGroup = await newGroup({ worktreeMode: 'PER_MEMBER' });
        await archiveWorkgroup(user.token, archivedGroup.id, false);
        const all = await querySummaries(user.token);
        const archivedOnly = await querySummaries(user.token, true);
        const activeOnly = await querySummaries(user.token, false);
        expect(all.some((entry) => entry.id === archivedGroup.id)).toBe(true);
        expect(archivedOnly.map((entry) => entry.id)).toContain(archivedGroup.id);
        expect(archivedOnly.some((entry) => entry.id === wg.id)).toBe(false);
        expect(activeOnly.some((entry) => entry.id === wg.id)).toBe(true);
        expect(activeOnly.some((entry) => entry.id === archivedGroup.id)).toBe(false);

        const otherSummaries = await querySummaries(userB.token);
        expect(otherSummaries.some((entry) => entry.id === wg.id)).toBe(false);
        const otherView = await gql<any>(
          `query W($id: ID!) { workgroup(id: $id) { id } }`,
          { id: wg.id },
          userB.token,
        );
        expect(otherView.workgroup).toBeNull();
      }, 240_000);

      it('API-WGSTB43: 汇总成本与消息量解耦（20 组 × 200 消息）', async () => {
        resetFakeFlags();
        const groups: string[] = [];
        for (let index = 0; index < 20; index += 1) {
          const wg = await newGroup({ worktreeMode: 'NONE' }, fake, user.token);
          groups.push(wg.id);
        }
        const groupDoc = await readGroupDoc(groups[0]);
        const now = new Date();
        await db!.collection('workgroupmessages').insertMany(
          groups.flatMap((groupId, groupIndex) =>
            Array.from({ length: 200 }, (_, messageIndex) => ({
              userId: groupDoc!.userId,
              tenantId: groupDoc!.tenantId,
              workgroupId: new mongoose.Types.ObjectId(groupId),
              slug: `bulk-${groupIndex}-${messageIndex}`,
              subject: 'bulk',
              description: 'bulk',
              body: 'bulk',
              senderSlug: 'orchestrator',
              receiverSlugs: [],
              delivery: 'QUEUE',
              createdAt: now,
              updatedAt: now,
            })),
          ),
        );

        const startedAt = Date.now();
        const first = await querySummaries(user.token);
        const firstBytes = JSON.stringify(first).length;
        const durationMs = Date.now() - startedAt;
        await db!.collection('workgroupmessages').insertMany(
          Array.from({ length: 200 }, (_, messageIndex) => ({
            userId: groupDoc!.userId,
            tenantId: groupDoc!.tenantId,
            workgroupId: new mongoose.Types.ObjectId(groups[0]),
            slug: `bulk-extra-${messageIndex}`,
            subject: 'bulk',
            description: 'bulk',
            body: 'bulk',
            senderSlug: 'orchestrator',
            receiverSlugs: [],
            delivery: 'QUEUE',
            createdAt: now,
            updatedAt: now,
          })),
        );
        const second = await querySummaries(user.token);
        const secondBytes = JSON.stringify(second).length;
        expect(Math.abs(secondBytes - firstBytes) / firstBytes).toBeLessThan(0.05);
        expect(first.length).toBeGreaterThanOrEqual(20);
        expect(durationMs).toBeLessThan(2000);
      }, 240_000);
    });

    describe('4.9 鉴权、只读与兼容（API-WGSTB44~45）', () => {
      it('API-WGSTB44: 未登录/越权不泄露存在性', async () => {
        const unauthenticated = await gqlError(
          `query S { workgroupSummaries { id } }`,
          {},
        );
        expect(unauthenticated).toBe('Not authenticated');
        const unauthSend = await gqlError(
          `mutation Send($id: ID!, $input: WorkgroupMessageInput!) {
            sendWorkgroupMessage(id: $id, input: $input) { id }
          }`,
          { id: new mongoose.Types.ObjectId().toString(), input: { body: 'x' } },
        );
        expect(unauthSend).toBe('Not authenticated');

        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const otherDestroy = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) { destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed } }`,
          { id: wg.id, memberId: new mongoose.Types.ObjectId().toString() },
          userB.token,
        );
        expect(otherDestroy).toContain('工作组不存在');
        expect((await querySummaries(userB.token)).some((entry) => entry.id === wg.id)).toBe(false);
      }, 120_000);

      it('API-WGSTB45: 全局只读工作区拒绝写且零副作用', async () => {
        const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        const team = await internalApi('/internal/tenants', 'POST', {
          name: `wgstb-ro-${suffix}`.slice(0, 60),
        });
        expect(team.status, JSON.stringify(team.body)).toBe(201);
        const teamTenantId = team.body.tenant.id as string;
        const teamGlobalId = team.body.globalWorkspace.id as string;
        const joined = await internalApi(`/internal/tenants/${teamTenantId}/members`, 'POST', {
          username: userB.username,
          role: 'developer',
        });
        expect([200, 201], JSON.stringify(joined.body)).toContain(joined.status);

        const wg = await newGroup({ worktreeMode: 'GROUP_SHARED' });
        const member = await memberWithSession(wg, 'worker-ro');

        const beforeMessages = (await queryWorkgroup(user.token, wg.id)).messages.length;
        fake.events.length = 0;
        const sendError = await gqlError(
          `mutation Send($id: ID!, $input: WorkgroupMessageInput!) {
            sendWorkgroupMessage(id: $id, input: $input) { id }
          }`,
          { id: wg.id, input: { body: 'x', delivery: 'INTERRUPT' } },
          userB.token,
          teamGlobalId,
        );
        expect(sendError).toBe('global workspace is read-only');

        const archiveError = await gqlError(
          `mutation A($id: ID!) { archiveWorkgroup(id: $id) { id } }`,
          { id: wg.id },
          userB.token,
          teamGlobalId,
        );
        expect(archiveError).toBe('global workspace is read-only');

        const destroyError = await gqlError(
          `mutation D($id: ID!, $memberId: ID!) {
            destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed }
          }`,
          { id: wg.id, memberId: member.member.id },
          userB.token,
          teamGlobalId,
        );
        expect(destroyError).toBe('global workspace is read-only');

        expect((await queryWorkgroup(user.token, wg.id)).messages).toHaveLength(beforeMessages);
        expect(fake.events).toHaveLength(0);
      }, 180_000);
    });

    describe('4.3b INTERRUPT 打断超时兜底（API-WGSTB14 / ~90s 慢用例）', () => {
      it('API-WGSTB14: ignoreCancel → ~30s 重发 cancel、~60s queue:error(steer_timeout) 且不丢项', async () => {
        resetFakeFlags();
        const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
        const member = await memberWithSession(wg, 'worker-timeout');
        fake.flags.ignoreCancel = true;

        const redis = new Redis(REDIS_URL);
        const events: any[] = [];
        await redis.subscribe('session:queue');
        redis.on('message', (_channel, message) => {
          try {
            events.push(JSON.parse(message));
          } catch {
            /* ignore */
          }
        });

        try {
          await runPrompt(fake, member.sessionId);
          await waitFor(
            async () => ((await querySession(user.token, member.sessionId))?.status === 'running' ? true : undefined),
            10_000,
            'session running',
          );
          await sendMessage(user.token, wg.id, {
            body: 'timeout-interrupt',
            receivers: ['worker-timeout'],
            delivery: 'INTERRUPT',
          });
          await waitFor(() => (commandCount(fake, 'acp:cancel') >= 1 ? true : undefined), 10_000, 'first cancel');
          await waitFor(() => (commandCount(fake, 'acp:cancel') >= 2 ? true : undefined), 40_000, 'retry cancel');
          await waitFor(
            () => events.find((entry) => entry?.error?.kind === 'steer_timeout'),
            40_000,
            'steer_timeout event',
          );
          const pending = await readQueueDocs(member.sessionId);
          expect(pending.some((row) => row.mode === 'STEER' && row.status === 'PENDING')).toBe(true);

          fake.flags.ignoreCancel = false;
          await completePrompt(fake, member.sessionId);
          await waitFor(
            () => injectedMessages(fake, member.sessionId).some((text) => text.includes('timeout-interrupt')) || undefined,
            25_000,
            'timeout message delivered later',
          );
        } finally {
          redis.disconnect();
        }
      }, 180_000);
    });
  },
);
