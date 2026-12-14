import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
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
  createControllerKeyRaw,
  createMemberViaMcp,
  createWorkgroup,
  destroyMember,
  destroyWorktrees,
  drainQueuedMessages,
  gql,
  gqlError,
  injectedMessages,
  internalApi,
  mcpCall,
  mcpToolsList,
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
  waitFor,
  waitMemberState,
  type FakeController,
  type WorkgroupFixture,
} from './workgroup-stability-hardening-support.js';

/**
 * 工作组稳定性与耐用性加固 API 集成测试（Issue #763 / API-WGSTB1~45）。
 *
 * 每个用例独立 fake controller 与工作组；用例 ID 与
 * `docs/engineering/plan/20261213-feat-workgroup-stability-hardening-api-spec.md` 一一对应。
 * 依赖 DB 的用例在缺失 MONGODB_URI 时显式 skip 并在标题标注。
 */

const HAS_ENV = Boolean(process.env.INTERNAL_API_TOKEN);
const HAS_DB = Boolean(MONGODB_URI);

describe.skipIf(!HAS_ENV)('Workgroup 稳定性加固 API（#763 / API-WGSTB*）', () => {
  let user: FrontUser;
  let userB: FrontUser;
  let fake: FakeController;
  let seq = 0;

  async function newGroup(
    input: Record<string, unknown> = {},
    workspaceHeaderId?: string,
  ): Promise<WorkgroupFixture> {
    return createWorkgroup(user.token, fake, input, workspaceHeaderId);
  }

  async function waitIdle(sessionId: string, timeoutMs = 25_000): Promise<void> {
    await waitFor(
      async () => ((await querySession(user.token, sessionId))?.status === 'idling' ? true : undefined),
      timeoutMs,
      `session ${sessionId} idling`,
    );
  }

  async function startTurn(sessionId: string): Promise<void> {
    await runPrompt(fake, sessionId);
    await waitFor(
      async () => ((await querySession(user.token, sessionId))?.status === 'running' ? true : undefined),
      15_000,
      'session running',
    );
  }

  async function memberSetup(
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

  async function waitDelivered(sessionId: string, marker: string, timeoutMs = 25_000): Promise<void> {
    await waitFor(
      () => (injectedMessages(fake, sessionId).some((text) => text.includes(marker)) ? true : undefined),
      timeoutMs,
      `message ${marker} delivered`,
    );
  }

  async function queuePending(sessionId: string): Promise<Array<Record<string, unknown>>> {
    return waitFor(
      async () => {
        const rows = (await readQueueDocs(sessionId)).filter((row) => row.status === 'PENDING');
        return rows.length > 0 ? rows : undefined;
      },
      15_000,
      'queue pending item',
    );
  }

  beforeAll(async () => {
    if (MONGODB_URI) await mongoose.connect(MONGODB_URI);
  }, 180_000);

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.disconnect();
  }, 60_000);

  beforeEach(async () => {
    // 每个用例独立用户 + 独立 fake controller（spec §2.1）
    user = await createFrontUser();
    userB = await createFrontUser();
    fake = await registerFakeController(user.token, `c${++seq}`);
  }, 120_000);

  afterEach(() => {
    fake?.client.disconnect();
  });

  /* 4.1 投递方式字段与默认（API-WGSTB1~4） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB1: 人类省略 delivery → QUEUE（返回、DB、workgroup.messages 三处一致）(需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      await memberSetup(wg, 'worker-a');
      const sent = await sendMessage(user.token, wg.id, { body: '普通消息', receivers: ['worker-a'] });
      expect(sent.delivery).toBe('QUEUE');
      expect((await readMessageDoc(sent.slug))?.delivery).toBe('QUEUE');
      const view = await queryWorkgroup(user.token, wg.id);
      expect(view.messages.find((entry: any) => entry.slug === sent.slug)?.delivery).toBe('QUEUE');
    },
    120_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB2: 人类显式 INTERRUPT（成员 idling）→ 持久化 INTERRUPT 且不打断 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-b');
      const sent = await sendMessage(user.token, wg.id, {
        body: '紧急消息',
        receivers: ['worker-b'],
        delivery: 'INTERRUPT',
      });
      expect(sent.delivery).toBe('INTERRUPT');
      expect((await readMessageDoc(sent.slug))?.delivery).toBe('INTERRUPT');
      await waitDelivered(member.sessionId, '紧急消息');
      expect(commandCount(fake, 'acp:cancel')).toBe(0);
    },
    120_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB3: 历史行无 delivery → 按 QUEUE 读取且查询不报错 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const groupDoc = await readGroupDoc(wg.id);
      await seedLegacyMessage({
        userId: String(groupDoc!.userId),
        tenantId: String(groupDoc!.tenantId),
        workgroupId: wg.id,
        slug: `legacy-${Date.now()}`,
      });
      const view = await queryWorkgroup(user.token, wg.id);
      const legacy = view.messages.find((entry: any) => entry.slug.startsWith('legacy-'));
      expect(legacy?.delivery).toBe('QUEUE');
    },
    120_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB4: GraphQL 非法枚举值 → 枚举校验错误且无消息落库 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const before = (await queryWorkgroup(user.token, wg.id)).messages.length;
      const error = await gqlError(
        `mutation Send($id: ID!, $input: WorkgroupMessageInput!) {
          sendWorkgroupMessage(id: $id, input: $input) { id }
        }`,
        { id: wg.id, input: { body: 'x', slug: 'invalid-delivery', delivery: 'STEER' } },
        user.token,
      );
      expect(error).toContain('does not exist in "WorkgroupMessageDelivery" enum');
      expect((await queryWorkgroup(user.token, wg.id)).messages).toHaveLength(before);
    },
    120_000,
  );

  /* 4.2 QUEUE 投递矩阵（API-WGSTB5~11） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB5: idling + QUEUE 入队后立即派发且不打断 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-q5');
      await sendMessage(user.token, wg.id, { body: 'idle-queue', receivers: ['worker-q5'] });
      await waitDelivered(member.sessionId, 'idle-queue');
      expect(commandCount(fake, 'acp:cancel')).toBe(0);
      expect(await readQueueDocs(member.sessionId)).toHaveLength(0);
      expect((await waitMemberState(user.token, wg.id, 'worker-q5', 'ACTIVE')).state).toBe('ACTIVE');
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB6: running + QUEUE 回合结束前不送达、不打断 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-q6');
      await startTurn(member.sessionId);
      const before = injectedMessages(fake, member.sessionId).length;
      await sendMessage(user.token, wg.id, { body: 'deferred-queue', receivers: ['worker-q6'] });
      const pending = await queuePending(member.sessionId);
      expect(pending[0].mode).toBe('QUEUE');
      expect(injectedMessages(fake, member.sessionId)).toHaveLength(before);
      expect(commandCount(fake, 'acp:cancel')).toBe(0);
      await completePrompt(fake, member.sessionId);
      await waitDelivered(member.sessionId, 'deferred-queue');
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB7: running 下连续 3 条 QUEUE 按发送顺序逐轮送达 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-q7');
      await startTurn(member.sessionId);
      const before = injectedMessages(fake, member.sessionId).length;
      for (const body of ['order-1', 'order-2', 'order-3']) {
        await sendMessage(user.token, wg.id, { body, receivers: ['worker-q7'] });
      }
      await waitFor(
        async () => {
          const queued = (await readQueueDocs(member.sessionId)).filter(
            (row) => row.status === 'PENDING' && row.mode === 'QUEUE',
          );
          return queued.length === 3 ? true : undefined;
        },
        10_000,
        'three queued items',
      );
      await drainQueuedMessages(fake, user.token, member.sessionId, before + 3);
      const delivered = injectedMessages(fake, member.sessionId).slice(before);
      expect(delivered.map((text) => text.match(/order-\d/)?.[0])).toEqual([
        'order-1',
        'order-2',
        'order-3',
      ]);
      expect(commandCount(fake, 'acp:cancel')).toBe(0);
    },
    240_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB8: 成员 A → 成员 B（creating/connecting）零投递，恢复后可查收 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const sender = await memberSetup(wg, 'member-a');
      const receiver = await memberSetup(wg, 'member-b');

      for (const status of ['creating', 'connecting']) {
        await setSessionStatus(receiver.sessionId, status);
        const result = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'message_send', {
          slug: `to-b-${status}`,
          subject: 's',
          description: 'd',
          body: `b-${status}`,
          receivers: ['member-b'],
        });
        expect(result.isError).toBe(false);
        expect(await readQueueDocs(receiver.sessionId)).toHaveLength(0);
        expect(
          injectedMessages(fake, receiver.sessionId).some((text) => text.includes(`b-${status}`)),
        ).toBe(false);
        expect(await readMessageDoc(`to-b-${status}`)).toBeTruthy();
      }
      expect(commandCount(fake, 'acp:cancel')).toBe(0);

      await setSessionStatus(receiver.sessionId, 'idling');
      const unread = await mcpCall(fake, receiver.token, receiver.sessionId, MEMBER_TOOLS, 'messages_unread', {});
      const slugs = (unread.data as any[]).map((row) => row.slug);
      expect(slugs).toContain('to-b-creating');
      expect(slugs).toContain('to-b-connecting');
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB9: disconnected 跳过投递，恢复 idling 后可查收 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const receiver = await memberSetup(wg, 'worker-d9');
      await setSessionStatus(receiver.sessionId, 'disconnected');
      await sendMessage(user.token, wg.id, {
        slug: 'to-disconnected',
        body: 'to-disconnected',
        receivers: ['worker-d9'],
      });
      expect(await readQueueDocs(receiver.sessionId)).toHaveLength(0);
      expect(
        injectedMessages(fake, receiver.sessionId).some((text) => text.includes('to-disconnected')),
      ).toBe(false);
      expect(await readMessageDoc('to-disconnected')).toBeTruthy();

      await setSessionStatus(receiver.sessionId, 'idling');
      const unread = await mcpCall(fake, receiver.token, receiver.sessionId, MEMBER_TOOLS, 'messages_unread', {});
      expect((unread.data as any[]).some((row) => row.slug === 'to-disconnected')).toBe(true);
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB10: ended 跳过且不 resume，会话保持 ended (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const receiver = await memberSetup(wg, 'worker-e10');
      await setSessionStatus(receiver.sessionId, 'ended');
      fake.events.length = 0;
      await sendMessage(user.token, wg.id, {
        slug: 'to-ended',
        body: 'to-ended',
        receivers: ['worker-e10'],
      });
      await waitFor(
        async () => ((await readMessageDoc('to-ended')) ? true : undefined),
        15_000,
        'message persisted',
      );
      expect(await readQueueDocs(receiver.sessionId)).toHaveLength(0);
      expect(
        injectedMessages(fake, receiver.sessionId).some((text) => text.includes('to-ended')),
      ).toBe(false);
      expect(fake.events).not.toContain('acp:resume');
      expect(fake.events).not.toContain('acp:start');
      expect((await readSessionDoc(receiver.sessionId))?.status).toBe('ended');
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB11: 队列已满不叠加、不降级打断、不向发送方抛错 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-q11');
      await startTurn(member.sessionId);
      const now = new Date();
      await mongoose.connection
        .db!.collection('sessionqueuedprompts')
        .insertMany(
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
      await sendMessage(user.token, wg.id, {
        slug: 'overflow',
        body: 'overflow',
        receivers: ['worker-q11'],
      });
      await waitFor(
        async () => ((await readMessageDoc('overflow')) ? true : undefined),
        15_000,
        'overflow persisted',
      );
      expect((await readQueueDocs(member.sessionId)).filter((row) => row.status === 'PENDING')).toHaveLength(20);
      expect(commandCount(fake, 'acp:cancel')).toBe(0);
    },
    180_000,
  );

  /* 4.3 INTERRUPT 投递矩阵（API-WGSTB12~16） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB12: idling + INTERRUPT 即时送达且不产生多余打断 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-i12');
      await sendMessage(user.token, wg.id, {
        body: 'idle-interrupt',
        receivers: ['worker-i12'],
        delivery: 'INTERRUPT',
      });
      await waitDelivered(member.sessionId, 'idle-interrupt');
      expect(commandCount(fake, 'acp:cancel')).toBe(0);
      expect((await readQueueDocs(member.sessionId)).filter((row) => row.status === 'PENDING')).toHaveLength(0);
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB13: running + INTERRUPT 先停后发（通知晚于 prompt:complete） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-i13');
      await startTurn(member.sessionId);
      fake.timeline.length = 0;
      await sendMessage(user.token, wg.id, {
        body: 'running-interrupt',
        receivers: ['worker-i13'],
        delivery: 'INTERRUPT',
      });
      await waitDelivered(member.sessionId, 'running-interrupt');
      expect(commandCount(fake, 'acp:cancel')).toBe(1);
      const cancel = fake.timeline.find((entry) => entry.event === 'acp:cancel');
      const delivered = fake.messages.find((entry) => String(entry.message.content).includes('running-interrupt'));
      expect(cancel).toBeTruthy();
      expect(delivered!.at).toBeGreaterThan(cancel!.at);
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB15: 回滚持锁入队延迟派发，不打断、不丢消息 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-r15');
      const before = injectedMessages(fake, member.sessionId).length;
      await acquireRevertLock(member.sessionId);
      try {
        await sendMessage(user.token, wg.id, { body: 'during-revert', receivers: ['worker-r15'] });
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
      await drainQueuedMessages(fake, user.token, member.sessionId, before + 1);
      await waitDelivered(member.sessionId, 'during-revert');
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB16: 投递不写已读（成员未读可查收；人类未读与 delivery 无关） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-read');
      await sendMessage(user.token, wg.id, {
        slug: 'unread-queue',
        body: 'unread-queue',
        receivers: ['worker-read'],
        delivery: 'QUEUE',
      });
      await waitDelivered(member.sessionId, 'unread-queue');
      await sendMessage(user.token, wg.id, {
        slug: 'unread-interrupt',
        body: 'unread-interrupt',
        receivers: ['worker-read'],
        delivery: 'INTERRUPT',
      });
      const unread = await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'messages_unread', {});
      const slugs = (unread.data as any[]).map((row) => row.slug);
      expect(slugs).toContain('unread-queue');
      expect(slugs).toContain('unread-interrupt');
      expect((await queryWorkgroup(user.token, wg.id)).unreadForHuman).toBe(0);
    },
    180_000,
  );

  /* 4.4 跨上下文归属与 MCP 参数（API-WGSTB17~21） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB17: 团队工作区投递成功（上下文还原、归属会话 userId） (需 MONGODB_URI)',
    async () => {
      const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      const team = await internalApi('/internal/tenants', 'POST', {
        name: `wgstb-team-${suffix}`.slice(0, 60),
      });
      expect(team.status, JSON.stringify(team.body)).toBe(201);
      const teamTenantId = team.body.tenant.id as string;
      const teamGlobalId = team.body.globalWorkspace.id as string;
      const joined = await internalApi(`/internal/tenants/${teamTenantId}/members`, 'POST', {
        username: user.username,
        role: 'admin',
      });
      expect([200, 201], JSON.stringify(joined.body)).toContain(joined.status);

      // 控制器与项目工作区都建在团队工作区上下文内
      const teamKey = await createControllerKeyRaw(user.token, teamGlobalId);
      const teamFake = await registerFakeController(user.token, `team${++seq}`, {}, { rawKey: teamKey });
      try {
        const wg = await createWorkgroup(user.token, teamFake, { worktreeMode: 'PER_MEMBER' }, teamGlobalId);
        const member = memberBySlug(wg.view, 'orchestrator');
        await waitFor(
          () => teamFake.starts.find((entry) => entry.sessionId === member.sessionId),
          20_000,
          'team orchestrator acp:start',
        );
        await sendMessage(
          user.token,
          wg.id,
          { body: 'team-workspace-msg', receivers: ['orchestrator'] },
          teamGlobalId,
        );
        await waitFor(
          () =>
            teamFake.messages.some((entry) => String(entry.message.content).includes('team-workspace-msg'))
              ? true
              : undefined,
          25_000,
          'team workspace delivered',
        );
        const sessionDoc = await readSessionDoc(member.sessionId);
        expect(String(sessionDoc?.userId)).toBe(user.userId);
        expect(String(sessionDoc?.workspaceId)).toBe(teamGlobalId);
        expect(String((await readGroupDoc(wg.id))?.workspaceId)).toBe(teamGlobalId);
      } finally {
        teamFake.client.disconnect();
      }
    },
    300_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB18: MCP delivery=interrupt（成员 A → idling 成员 B） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const sender = await memberSetup(wg, 'member-a18');
      const receiver = await memberSetup(wg, 'member-b18');
      const result = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'message_send', {
        slug: 'mcp-interrupt',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['member-b18'],
        delivery: 'interrupt',
      });
      expect(result.isError).toBe(false);
      expect((await readMessageDoc('mcp-interrupt'))?.delivery).toBe('INTERRUPT');
      await waitDelivered(receiver.sessionId, 'mcp-interrupt');
      expect(commandCount(fake, 'acp:cancel')).toBe(0);
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB19: MCP 大小写归一（QUEUE） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const sender = await memberSetup(wg, 'member-a19');
      await memberSetup(wg, 'member-b19');
      const result = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'message_send', {
        slug: 'mcp-queue',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['member-b19'],
        delivery: 'QUEUE',
      });
      expect(result.isError).toBe(false);
      expect((await readMessageDoc('mcp-queue'))?.delivery).toBe('QUEUE');
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB20: MCP 非法 delivery → INVALID_PARAMS 且零落库/零入队 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const sender = await memberSetup(wg, 'member-a20');
      const receiver = await memberSetup(wg, 'member-b20');
      const result = await mcpCall(fake, sender.token, sender.sessionId, MEMBER_TOOLS, 'message_send', {
        slug: 'mcp-invalid',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['member-b20'],
        delivery: 'steer',
      });
      expect(result.isError).toBe(true);
      expect((result.data as any).code).toBe('INVALID_PARAMS');
      expect(JSON.stringify(result.data)).toContain('queue');
      expect(await readMessageDoc('mcp-invalid')).toBeNull();
      expect(await readQueueDocs(receiver.sessionId)).toHaveLength(0);
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB21: 读工具不透出 delivery（tools/list + 输出投影） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-read21');
      const tools = await mcpToolsList(fake, member.token, member.sessionId, MEMBER_TOOLS);
      const sendTool = tools.find((tool) => tool.name === 'message_send');
      expect(sendTool?.inputSchema?.properties).toHaveProperty('delivery');
      for (const readTool of ['messages_list', 'messages_unread', 'message_body']) {
        const tool = tools.find((entry) => entry.name === readTool);
        expect(tool?.inputSchema?.properties ?? {}).not.toHaveProperty('delivery');
      }
      await sendMessage(user.token, wg.id, {
        body: 'no-delivery-in-read',
        receivers: ['worker-read21'],
        delivery: 'INTERRUPT',
      });
      const list = await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'messages_list', {});
      expect((list.data as any[]).every((row) => !('delivery' in row))).toBe(true);
      const unread = await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'messages_unread', {});
      expect((unread.data as any[]).every((row) => !('delivery' in row))).toBe(true);
      const body = await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'message_body', {
        messageId: (list.data as any[])[0].id,
      });
      expect(Object.keys(body.data).sort()).toEqual(['body', 'id']);
    },
    180_000,
  );

  /* 4.5 成员状态一致性（API-WGSTB22~27） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB22: 旧会话迟到 ended 不误杀重试后的新成员 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-retry');
      const oldSessionId = member.sessionId;
      await publishStatus({ sessionId: oldSessionId, status: 'ended', statusSeq: 2 });
      const failed = await waitMemberState(user.token, wg.id, 'worker-retry', 'FAILED');
      expect(String(failed.sessionId)).toBe(oldSessionId);

      const nextStart = nextAcpStartSession(fake);
      await createMemberViaMcp(wg, 'worker-retry', 'ISOLATED');
      const newSessionId = await nextStart;
      await waitMemberState(user.token, wg.id, 'worker-retry', 'ACTIVE');
      await publishStatus({ sessionId: oldSessionId, status: 'ended', statusSeq: 3 });
      await waitFor(
        async () => {
          const view = await queryWorkgroup(user.token, wg.id);
          const row = view.members.find((entry: any) => entry.slug === 'worker-retry');
          return row?.state === 'ACTIVE' && String(row.sessionId) === newSessionId && row.failReason === null
            ? true
            : undefined;
        },
        15_000,
        'active after old ended',
      );
    },
    240_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB23: 同步拉起失败（git:worktree:add 失败）→ FAILED、sessionId 为空 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      fake.flags.failWorktreeAdd = true;
      try {
        const result = await createMemberViaMcp(wg, 'worker-fail', 'ISOLATED');
        expect(result.isError).toBe(true);
        const row = await waitMemberState(user.token, wg.id, 'worker-fail', 'FAILED');
        expect(row.sessionId).toBeNull();
        expect(row.failReason).toBeTruthy();
      } finally {
        fake.flags.failWorktreeAdd = false;
      }
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB24: 重复结束通知幂等（failReason 不变） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-idem');
      await publishStatus({ sessionId: member.sessionId, status: 'ended', statusSeq: 2 });
      const failed = await waitMemberState(user.token, wg.id, 'worker-idem', 'FAILED');
      const reason = failed.failReason;
      await publishStatus({ sessionId: member.sessionId, status: 'ended', statusSeq: 3 });
      await waitFor(
        async () => {
          const row = await readMemberDoc(member.member.id);
          return row?.state === 'FAILED' && row.failReason === reason ? true : undefined;
        },
        10_000,
        'idempotent failure',
      );
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB25: FAILED → CREATING 清旧 sessionId，最终绑定新会话 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-retry25');
      const oldSessionId = member.sessionId;
      await publishStatus({ sessionId: oldSessionId, status: 'ended', statusSeq: 2 });
      await waitMemberState(user.token, wg.id, 'worker-retry25', 'FAILED');

      const nextStart = nextAcpStartSession(fake);
      await createMemberViaMcp(wg, 'worker-retry25', 'ISOLATED');
      const newSessionId = await nextStart;
      const active = await waitMemberState(user.token, wg.id, 'worker-retry25', 'ACTIVE');
      expect(String(active.sessionId)).toBe(newSessionId);
      expect(newSessionId).not.toBe(oldSessionId);
      expect(active.failReason).toBeNull();
    },
    240_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB26: 启动进行中归档 → 最终 ARCHIVED + DESTROYED，无 ACTIVE 成员 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      fake.flags.startDelayMs = 800;
      try {
        await createMemberViaMcp(wg, 'worker-race', 'ISOLATED');
        await archiveWorkgroup(user.token, wg.id, false);
      } finally {
        fake.flags.startDelayMs = 0;
      }
      const converged = await waitFor(
        async () => {
          const view = await queryWorkgroup(user.token, wg.id);
          if (!view || view.status !== 'ARCHIVED') return undefined;
          const members = view.members.filter((entry: any) => entry.kind !== 'HUMAN');
          return members.every((entry: any) => entry.state === 'DESTROYED') ? view : undefined;
        },
        20_000,
        'archive convergence',
      );
      // 归档后成员会话不可写：readOnlyReason 非空或已进入终态（spec §4.5 API-WGSTB26）
      for (const entry of converged.members.filter((item: any) => item.kind !== 'HUMAN')) {
        expect(entry.sessionId).toBeTruthy();
        const session = await waitFor(
          async () => {
            const row = await querySession(user.token, String(entry.sessionId));
            if (!row) return undefined;
            return row.readOnlyReason || ['ended', 'removed'].includes(String(row.status)) ? row : undefined;
          },
          15_000,
          `member ${entry.slug} session immutable`,
        );
        expect(Boolean(session.readOnlyReason) || ['ended', 'removed'].includes(String(session.status))).toBe(true);
      }
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB27: 不变量——不存在稳定「ACTIVE + 会话 ended/removed」 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const nextStart = nextAcpStartSession(fake);
      await createMemberViaMcp(wg, 'worker-inv', 'ISOLATED');
      const sessionId = await nextStart;
      await setSessionStatus(sessionId, 'ended');
      await publishStatus({ sessionId, status: 'ended', statusSeq: 2 });
      await waitFor(
        async () => {
          const view = await queryWorkgroup(user.token, wg.id);
          const member = view.members.find((entry: any) => entry.slug === 'worker-inv');
          if (!member) return undefined;
          if (member.state === 'FAILED') return true;
          if (member.state === 'ACTIVE') {
            const session = await readSessionDoc(String(member.sessionId));
            return session && !['ended', 'removed'].includes(String(session.status)) ? true : undefined;
          }
          return undefined;
        },
        20_000,
        'invariant convergence',
      );
    },
    180_000,
  );

  /* 4.6 Worktree 销毁终态与编排者保护（API-WGSTB28~33） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB28: 销毁运行中成员 → DESTROYED + REMOVED，先停后删 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-wt');
      fake.events.length = 0;
      const result = await destroyMember(user.token, wg.id, member.member.id);
      expect(result.destroyed).toBe(1);
      const row = await readMemberDoc(member.member.id);
      expect(row?.state).toBe('DESTROYED');
      expect(row?.destroyedAt).toBeTruthy();
      expect(row?.worktreeCleanupState).toBe('REMOVED');
      expect(row?.sessionId).toBeTruthy();
      const stopIndex = fake.events.indexOf('acp:stop');
      const removeIndex = fake.events.indexOf('git:worktree:remove');
      expect(stopIndex).toBeGreaterThanOrEqual(0);
      expect(removeIndex).toBeGreaterThan(stopIndex);
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB29: 移除失败仍 DESTROYED 且可重试；重试成功 REMOVED (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-wtfail');
      fake.flags.gitRemoveSuccess = false;
      fake.flags.fsRemoveSuccess = false;
      try {
        const first = await destroyMember(user.token, wg.id, member.member.id);
        expect(first.failed).toBe(1);
        const failedRow = await readMemberDoc(member.member.id);
        expect(failedRow?.state).toBe('DESTROYED');
        expect(failedRow?.worktreeCleanupState).toBe('FAILED');
        expect(failedRow?.worktreeCleanupError).toBeTruthy();
      } finally {
        fake.flags.gitRemoveSuccess = true;
        fake.flags.fsRemoveSuccess = true;
      }
      const retry = await destroyMember(user.token, wg.id, member.member.id);
      expect(retry.destroyed).toBe(1);
      const removed = await readMemberDoc(member.member.id);
      expect(removed?.state).toBe('DESTROYED');
      expect(removed?.worktreeCleanupState).toBe('REMOVED');
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB30: ACTIVE 组单行编排者副本被拒且零副作用 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const orchestrator = memberBySlug(await queryWorkgroup(user.token, wg.id), 'orchestrator');
      fake.events.length = 0;
      const error = await gqlError(
        `mutation D($id: ID!, $memberId: ID!) {
          destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed }
        }`,
        { id: wg.id, memberId: orchestrator.id },
        user.token,
      );
      expect(error).toContain('请先归档或删除工作组');
      expect(fake.events).toHaveLength(0);
      const row = await readMemberDoc(orchestrator.id);
      expect(row?.state).toBe('ACTIVE');
      expect(row?.worktreeCleanupState ?? 'NONE').toBe('NONE');
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB31: ACTIVE 组批量——编排者计 skipped、另一成员正常销毁 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const orchestrator = memberBySlug(await queryWorkgroup(user.token, wg.id), 'orchestrator');
      const other = await memberSetup(wg, 'worker-batch');
      const batch = await destroyWorktrees(user.token, wg.id);
      expect(batch.skipped).toBe(1);
      expect(batch.failed).toBe(0);
      expect(batch.results.find((item: any) => item.memberSlug === 'orchestrator')?.skipped).toBe(true);
      expect(batch.destroyed).toBe(1);
      expect((await readMemberDoc(other.member.id))?.worktreeCleanupState).toBe('REMOVED');
      expect((await readMemberDoc(orchestrator.id))?.worktreeCleanupState ?? 'NONE').toBe('NONE');
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB32: 归档后可销毁编排者副本，命令先停后删 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const orchestrator = memberBySlug(await queryWorkgroup(user.token, wg.id), 'orchestrator');
      await archiveWorkgroup(user.token, wg.id, false);
      fake.events.length = 0;
      const result = await destroyMember(user.token, wg.id, orchestrator.id);
      expect(result.destroyed).toBe(1);
      const row = await readMemberDoc(orchestrator.id);
      expect(row?.state).toBe('DESTROYED');
      expect(row?.worktreeCleanupState).toBe('REMOVED');
      const stopIndex = fake.events.indexOf('acp:stop');
      const removeIndex = fake.events.indexOf('git:worktree:remove');
      expect(removeIndex).toBeGreaterThan(stopIndex);
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB33: 已清理幂等——单行 skipped / 批量 skipped+1、无重复 remove 命令 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-idem33');
      await destroyMember(user.token, wg.id, member.member.id);
      fake.events.length = 0;
      const single = await destroyMember(user.token, wg.id, member.member.id);
      expect(single.skipped).toBe(1);
      const batch = await destroyWorktrees(user.token, wg.id);
      // ACTIVE 组的编排者副本（保护跳过）+ 已 REMOVED 成员副本 = 2 项 skipped
      expect(batch.skipped).toBe(2);
      expect(batch.destroyed).toBe(0);
      expect(batch.failed).toBe(0);
      expect(batch.results.find((item: any) => item.memberSlug === 'orchestrator')?.skipped).toBe(true);
      expect(batch.results.find((item: any) => item.memberSlug === 'worker-idem33')?.skipped).toBe(true);
      expect(fake.events).toHaveLength(0);
    },
    180_000,
  );

  /* 4.7 cleanupRetryable 派生口径（API-WGSTB34~37） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB34: NONE / FAILED 可销毁 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-34');
      let row = (await queryWorktrees(user.token, wg.id)).find((entry) => entry.memberSlug === 'worker-34');
      expect(row?.cleanupState).toBe('NONE');
      expect(row?.cleanupRetryable).toBe(true);
      await setCleanupState(member.member.id, { state: 'FAILED', error: 'boom' });
      row = (await queryWorktrees(user.token, wg.id)).find((entry) => entry.memberSlug === 'worker-34');
      expect(row?.cleanupRetryable).toBe(true);
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB35: REMOVED 不可销毁 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-35');
      await destroyMember(user.token, wg.id, member.member.id);
      const row = (await queryWorktrees(user.token, wg.id)).find((entry) => entry.memberSlug === 'worker-35');
      expect(row?.cleanupState).toBe('REMOVED');
      expect(row?.removedAt).toBeTruthy();
      expect(row?.cleanupRetryable).toBe(false);
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB36: PENDING 租约边界（租约内 false / 超租约 true / 缺失 true） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-36');
      await setCleanupState(member.member.id, { state: 'PENDING', attemptedAt: new Date() });
      let row = (await queryWorktrees(user.token, wg.id)).find((entry) => entry.memberSlug === 'worker-36');
      expect(row?.cleanupRetryable).toBe(false);

      await setCleanupState(member.member.id, {
        state: 'PENDING',
        attemptedAt: new Date(Date.now() - 3 * 60 * 1000),
      });
      row = (await queryWorktrees(user.token, wg.id)).find((entry) => entry.memberSlug === 'worker-36');
      expect(row?.cleanupRetryable).toBe(true);

      await setCleanupState(member.member.id, { state: 'PENDING', attemptedAt: null });
      row = (await queryWorktrees(user.token, wg.id)).find((entry) => entry.memberSlug === 'worker-36');
      expect(row?.cleanupRetryable).toBe(true);
      // 派生可重试必须真的能重试（CAS 同步支持 null attemptedAt）
      const retried = await destroyMember(user.token, wg.id, member.member.id);
      expect(retried.destroyed).toBe(1);
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB37: 组共享副本 cleanupRetryable 与成员级同口径 (需 MONGODB_URI)',
    async () => {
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

      await setSharedCleanupState(wg.id, { state: 'REMOVED' });
      shared = await queryShared(user.token, wg.id);
      expect(shared?.cleanupRetryable).toBe(false);
    },
    150_000,
  );

  /* 4.8 汇总读模型（API-WGSTB38~43） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB38: 最小响应形状（无成员/消息明细） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const summary = (await querySummaries(user.token)).find((entry) => entry.id === wg.id);
      expect(Object.keys(summary).sort()).toEqual(
        ['createdAt', 'id', 'memberCount', 'name', 'status', 'unreadForHuman'].sort(),
      );
      expect(Number.isInteger(summary.memberCount)).toBe(true);
      expect(summary).not.toHaveProperty('members');
      expect(summary).not.toHaveProperty('messages');
    },
    120_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB39: archived 三态 + createdAt desc/id asc 排序 (需 MONGODB_URI)',
    async () => {
      const active = await newGroup({ worktreeMode: 'NONE' });
      const archived = await newGroup({ worktreeMode: 'NONE' });
      await archiveWorkgroup(user.token, archived.id, false);

      const all = await querySummaries(user.token);
      const archivedOnly = await querySummaries(user.token, true);
      const activeOnly = await querySummaries(user.token, false);
      expect(all.some((entry) => entry.id === archived.id)).toBe(true);
      expect(archivedOnly.map((entry) => entry.id)).toContain(archived.id);
      expect(archivedOnly.some((entry) => entry.id === active.id)).toBe(false);
      expect(activeOnly.some((entry) => entry.id === active.id)).toBe(true);
      expect(activeOnly.some((entry) => entry.id === archived.id)).toBe(false);

      const sorted = [...all].sort((a, b) => {
        const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
        if (diff !== 0) return diff;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      expect(all.map((entry) => entry.id)).toEqual(sorted.map((entry) => entry.id));
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB40: 未读与 workgroup.unreadForHuman 逐组一致（广播/定向/自己发送/已读） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'member-u40');
      await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'message_send', {
        slug: 'broadcast',
        subject: 'broadcast',
        description: 'd',
        body: 'broadcast body',
        receivers: [],
      });
      await waitFor(
        async () => ((await readMessageDoc('broadcast')) ? true : undefined),
        15_000,
        'broadcast persisted',
      );
      await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'message_send', {
        slug: 'to-human',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['human'],
      });
      await mcpCall(fake, member.token, member.sessionId, MEMBER_TOOLS, 'message_send', {
        slug: 'to-other',
        subject: 's',
        description: 'd',
        body: 'b',
        receivers: ['orchestrator'],
      });
      await sendMessage(user.token, wg.id, {
        slug: 'self-sent',
        body: 'self-sent',
        receivers: ['member-u40'],
      });

      const before = await queryWorkgroup(user.token, wg.id);
      const summaryBefore = (await querySummaries(user.token)).find((entry) => entry.id === wg.id);
      // 广播 1 + 定向含 human 1；定向不含 human（orchestrator）与自己发送不计
      expect(before.unreadForHuman).toBe(2);
      expect(summaryBefore.unreadForHuman).toBe(before.unreadForHuman);

      // 人类读掉广播消息 → 两处同步减少
      const broadcast = before.messages.find((entry: any) => entry.slug === 'broadcast');
      await gql(
        `query Body($id: ID!) { workgroupMessageBody(id: $id) { id body } }`,
        { id: broadcast.id },
        user.token,
      );
      const after = await queryWorkgroup(user.token, wg.id);
      const summaryAfter = (await querySummaries(user.token)).find((entry) => entry.id === wg.id);
      expect(summaryAfter.unreadForHuman).toBe(after.unreadForHuman);
      expect(after.unreadForHuman).toBe(before.unreadForHuman - 1);
    },
    240_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB41: memberCount 排除 HUMAN 且含 DESTROYED 成员 (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const dev = await memberSetup(wg, 'worker-41');
      await destroyMember(user.token, wg.id, dev.member.id);
      const view = await queryWorkgroup(user.token, wg.id);
      const summary = (await querySummaries(user.token)).find((entry) => entry.id === wg.id);
      expect(summary.memberCount).toBe(
        view.members.filter((entry: any) => entry.kind !== 'HUMAN').length,
      );
      expect(view.members.some((entry: any) => entry.kind === 'MEMBER' && entry.state === 'DESTROYED')).toBe(true);
    },
    180_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB42: 可见性与第二租户隔离（他人不可见、跨租户不泄露） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      expect((await querySummaries(userB.token)).some((entry) => entry.id === wg.id)).toBe(false);
      const otherView = await gql<any>(
        `query W($id: ID!) { workgroup(id: $id) { id } }`,
        { id: wg.id },
        userB.token,
      );
      expect(otherView.workgroup).toBeNull();

      const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      const team = await internalApi('/internal/tenants', 'POST', {
        name: `wgstb-iso-${suffix}`.slice(0, 60),
      });
      expect(team.status, JSON.stringify(team.body)).toBe(201);
      const teamTenantId = team.body.tenant.id as string;
      const teamGlobalId = team.body.globalWorkspace.id as string;
      await internalApi(`/internal/tenants/${teamTenantId}/members`, 'POST', {
        username: userB.username,
        role: 'admin',
      });
      const teamKey = await createControllerKeyRaw(userB.token, teamGlobalId);
      const teamFake = await registerFakeController(userB.token, `iso${++seq}`, {}, { rawKey: teamKey });
      try {
        const teamGroup = await createWorkgroup(userB.token, teamFake, { worktreeMode: 'NONE' }, teamGlobalId);
        expect((await querySummaries(user.token)).some((entry) => entry.id === teamGroup.id)).toBe(false);
      } finally {
        teamFake.client.disconnect();
      }
    },
    240_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB43: 汇总成本与消息量解耦（20 组 × 200 消息） (需 MONGODB_URI)',
    async () => {
      const groups: WorkgroupFixture[] = [];
      for (let index = 0; index < 20; index += 1) {
        groups.push(await newGroup({ worktreeMode: 'NONE' }));
      }
      const groupDoc = await readGroupDoc(groups[0].id);
      const now = new Date();
      const bulk = (slugs: string[]) =>
        slugs.map((slug) => ({
          userId: groupDoc!.userId,
          tenantId: groupDoc!.tenantId,
          workgroupId: new mongoose.Types.ObjectId(groups[0].id),
          slug,
          subject: 'bulk',
          description: 'bulk',
          body: 'bulk',
          senderSlug: 'orchestrator',
          receiverSlugs: [],
          delivery: 'QUEUE',
          createdAt: now,
          updatedAt: now,
        }));
      const docs = groups.flatMap((group, groupIndex) =>
        Array.from({ length: 200 }, (_, messageIndex) => ({
          ...bulk([`bulk-${groupIndex}-${messageIndex}`])[0],
          workgroupId: new mongoose.Types.ObjectId(group.id),
        })),
      );
      await mongoose.connection.db!.collection('workgroupmessages').insertMany(docs);

      const startedAt = Date.now();
      const first = await querySummaries(user.token);
      const durationMs = Date.now() - startedAt;
      const firstBytes = JSON.stringify(first).length;
      await mongoose.connection.db!.collection('workgroupmessages').insertMany(bulk(Array.from({ length: 200 }, (_, index) => `extra-${index}`)));
      const second = await querySummaries(user.token);
      const secondBytes = JSON.stringify(second).length;
      expect(Math.abs(secondBytes - firstBytes) / firstBytes).toBeLessThan(0.05);
      expect(first.length).toBeGreaterThanOrEqual(20);
      expect(durationMs).toBeLessThan(2000);
    },
    300_000,
  );

  /* 4.9 鉴权、只读与兼容（API-WGSTB44~45） */
  it(
    'API-WGSTB44: 未登录/越权不泄露存在性',
    async () => {
      expect(await gqlError(`query S { workgroupSummaries { id } }`, {})).toBe('Not authenticated');
      expect(
        await gqlError(
          `mutation Send($id: ID!, $input: WorkgroupMessageInput!) {
            sendWorkgroupMessage(id: $id, input: $input) { id }
          }`,
          { id: new mongoose.Types.ObjectId().toString(), input: { body: 'x' } },
        ),
      ).toBe('Not authenticated');

      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const error = await gqlError(
        `mutation D($id: ID!, $memberId: ID!) {
          destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed }
        }`,
        { id: wg.id, memberId: new mongoose.Types.ObjectId().toString() },
        userB.token,
      );
      expect(error).toContain('工作组不存在');
    },
    150_000,
  );

  it.skipIf(!HAS_DB)(
    'API-WGSTB45: 全局只读工作区拒绝写且零副作用 (需 MONGODB_URI)',
    async () => {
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
      const member = await memberSetup(wg, 'worker-ro');
      const beforeMessages = (await queryWorkgroup(user.token, wg.id)).messages.length;
      fake.events.length = 0;

      expect(
        await gqlError(
          `mutation Send($id: ID!, $input: WorkgroupMessageInput!) {
            sendWorkgroupMessage(id: $id, input: $input) { id }
          }`,
          { id: wg.id, input: { body: 'x', delivery: 'INTERRUPT' } },
          userB.token,
          teamGlobalId,
        ),
      ).toBe('global workspace is read-only');
      expect(
        await gqlError(
          `mutation A($id: ID!) { archiveWorkgroup(id: $id) { id } }`,
          { id: wg.id },
          userB.token,
          teamGlobalId,
        ),
      ).toBe('global workspace is read-only');
      expect(
        await gqlError(
          `mutation D($id: ID!, $memberId: ID!) {
            destroyWorkgroupWorktree(id: $id, memberId: $memberId) { destroyed }
          }`,
          { id: wg.id, memberId: member.member.id },
          userB.token,
          teamGlobalId,
        ),
      ).toBe('global workspace is read-only');

      expect((await queryWorkgroup(user.token, wg.id)).messages).toHaveLength(beforeMessages);
      expect(fake.events).toHaveLength(0);
    },
    240_000,
  );

  /* 4.3 打断超时兜底（慢用例置末尾） */
  it.skipIf(!HAS_DB)(
    'API-WGSTB14: ignoreCancel → ~30s 重发 cancel、~60s steer_timeout 且不丢项（~90s 慢用例） (需 MONGODB_URI)',
    async () => {
      const wg = await newGroup({ worktreeMode: 'PER_MEMBER' });
      const member = await memberSetup(wg, 'worker-timeout');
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
        await startTurn(member.sessionId);
        await sendMessage(user.token, wg.id, {
          body: 'timeout-interrupt',
          receivers: ['worker-timeout'],
          delivery: 'INTERRUPT',
        });
        await waitFor(() => (commandCount(fake, 'acp:cancel') >= 1 ? true : undefined), 15_000, 'first cancel');
        await waitFor(() => (commandCount(fake, 'acp:cancel') >= 2 ? true : undefined), 45_000, 'retry cancel');
        await waitFor(
          () => events.find((entry) => entry?.error?.kind === 'steer_timeout'),
          45_000,
          'steer_timeout event',
        );
        expect(
          (await readQueueDocs(member.sessionId)).some((row) => row.mode === 'STEER' && row.status === 'PENDING'),
        ).toBe(true);

        fake.flags.ignoreCancel = false;
        await completePrompt(fake, member.sessionId);
        await waitDelivered(member.sessionId, 'timeout-interrupt', 30_000);
      } finally {
        redis.disconnect();
        fake.flags.ignoreCancel = false;
      }
    },
    180_000,
  );
});
