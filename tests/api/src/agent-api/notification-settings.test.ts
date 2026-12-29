/**
 * API-NT20~28：偏好、免打扰、在线抑制、presence、隔离与零回归（api-spec §4.5~4.6）。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import {
  AGENT_API_BASE,
  MONGODB_URI,
  REDIS_URL,
  createFrontUser,
  gql,
  gqlRequest,
  seedOutbox,
  seedWebhook,
  seedSubscription,
  seedPreferences,
  seedTodo,
  findOutbox,
  wakeWorker,
  waitFor,
  setDue,
  publishPubSub,
  getPresenceKey,
  presenceTtl,
  startWebhookReceiver,
  startPushReceiver,
  makePushSubscription,
  connectDb,
  oid,
  getTestRedis,
  closeTestRedis,
  findTodoByRequestId,
  createTeamTenantWorkspace,
  seedReview,
  seedSessionInteraction,
  gqlWithWorkspace,
  callMcpTool,
  lastStreamId,
  type TeamTenantWorkspaceFixture,
} from './notification-support.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import { openUserStream } from '../support/user-stream.js';
import { createFreshController, createStartedSession, waitForEvent } from './session-experience-support.js';

const HAS_ENV = Boolean(MONGODB_URI && REDIS_URL && process.env.INTERNAL_API_TOKEN);

const SETTINGS = `
  query Settings {
    notificationSettings {
      preferences {
        categories { category enabled }
        quietHours { enabled startTime endTime timezone }
        webActiveSuppression { mode delaySeconds }
      }
      push { enabled vapidPublicKey subscriptions { id } }
      webhooks { id }
    }
  }
`;

const UPDATE = `
  mutation Update($input: NotificationPreferencesInput!) {
    updateNotificationPreferences(input: $input) {
      categories { category enabled }
      quietHours { enabled startTime endTime timezone }
      webActiveSuppression { mode delaySeconds }
    }
  }
`;

const TOUCH = `mutation Touch($visible: Boolean!) { touchNotificationActivity(visible: $visible) }`;

const REGISTER_PUSH = `
  mutation Register($input: RegisterPushSubscriptionInput!) {
    registerPushSubscription(input: $input) { id createdAt }
  }
`;
const UNREGISTER_PUSH = `mutation Unregister($endpoint: String!) { unregisterPushSubscription(endpoint: $endpoint) }`;
const CREATE_WEBHOOK = `
  mutation Create($input: CreateWebhookEndpointInput!) {
    createWebhookEndpoint(input: $input) { id scope name url }
  }
`;

const ALL_CATEGORIES = [
  'PERMISSION_REQUEST',
  'ELICITATION_REQUEST',
  'HARNESS_LOGIN_REQUEST',
  'WORKFLOW_INTERVENTION',
  'WORKGROUP_INTERVENTION',
  'SESSION_COMPLETED',
  'SESSION_FAILED',
  'SESSION_DISCONNECTED',
  'SESSION_REVIEW_REQUESTED',
  'AUTOMATION_FAILED',
  'CLI_ATTENTION_REQUEST',
];

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    categories: ALL_CATEGORIES.map((category) => ({ category, enabled: true })),
    quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
    webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
    ...overrides,
  };
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ extensions: { code } });
}

describe.skipIf(!HAS_ENV)('通知偏好与抑制（API-NT20~28）', () => {
  let token: string;
  let userId: string;
  let tenantId: string;
  let workspaceId: string;
  let otherToken: string;
  let otherUserId: string;
  let team: TeamTenantWorkspaceFixture;

  beforeAll(async () => {
    const user = await createFrontUser();
    token = user.token;
    userId = user.userId;
    tenantId = user.tenantId;
    const connection = await connectDb();
    workspaceId = String(await personalGlobalWorkspaceId(connection.connection.db!, userId));

    const other = await createFrontUser();
    otherToken = other.token;
    otherUserId = other.userId;
    team = await createTeamTenantWorkspace({ adminUserId: userId, memberUserId: otherUserId });
  }, 90_000);

  afterAll(async () => {
    await closeTestRedis();
  });

  beforeEach(async () => {
    // 每个用例独立清理本用户偏好与遗留事件单（避免其它文件的重试任务污染 fake 接收方）
    const connection = await connectDb();
    await connection.connection.db!.collection('notificationoutbox').deleteMany({});
    await connection.connection.db!.collection('notificationpreferences').deleteMany({ userId: oid(userId) });
    await connection.connection.db!.collection('pushsubscriptions').deleteMany({});
    await connection.connection.db!.collection('webhookendpoints').deleteMany({});
  });

  it('API-NT20: 无任何文档时返回 11 类全开 + 默认免打扰/抑制，且不落库', async () => {
    const settings = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, token);
    const preferences = settings.notificationSettings.preferences;
    expect(preferences.categories).toHaveLength(11);
    expect(preferences.categories.map((entry: any) => entry.category)).toEqual(ALL_CATEGORIES);
    expect(preferences.categories.every((entry: any) => entry.enabled)).toBe(true);
    expect(preferences.quietHours).toEqual({
      enabled: false,
      startTime: '22:00',
      endTime: '08:00',
      timezone: 'Asia/Shanghai',
    });
    expect(preferences.webActiveSuppression).toEqual({ mode: 'DELAY', delaySeconds: 60 });
    expect(settings.notificationSettings.push.enabled).toBe(false);
    expect(settings.notificationSettings.webhooks).toEqual([]);

    const connection = await connectDb();
    expect(await connection.connection.db!.collection('notificationpreferences').countDocuments({ userId: oid(userId) })).toBe(0);
  });


  it('API-AUTO-32: 9 类历史偏好读侧自动补齐 AUTOMATION_FAILED + CLI_ATTENTION_REQUEST；9 类更新拒绝、11 类更新成功', async () => {
    const connection = await connectDb();
    const historical = ALL_CATEGORIES.filter((category) => category !== 'AUTOMATION_FAILED' && category !== 'CLI_ATTENTION_REQUEST');
    await connection.connection.db!.collection('notificationpreferences').insertOne({
      userId: oid(userId),
      tenantId: oid(tenantId),
      categories: historical.map((category) => ({ category, enabled: true })),
      quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
      webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 },
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    const settings = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, token);
    const categories = settings.notificationSettings.preferences.categories;
    expect(categories).toHaveLength(11);
    expect(categories).toContainEqual({ category: 'AUTOMATION_FAILED', enabled: true });
    expect(categories).toContainEqual({ category: 'CLI_ATTENTION_REQUEST', enabled: true });

    await expectCode(
      gql(
        UPDATE,
        {
          input: validInput({
            categories: historical.map((category) => ({ category, enabled: true })),
          }),
        },
        token,
      ),
      'BAD_USER_INPUT',
    );
    const updated = await gql<{ updateNotificationPreferences: Record<string, any> }>(
      UPDATE,
      { input: validInput() },
      token,
    );
    expect(updated.updateNotificationPreferences.categories).toHaveLength(11);
  });

  it('API-NT21: 校验矩阵（HH:mm / IANA / delay 范围 / 分类全量且不重复）', async () => {
    const cases: Array<Record<string, unknown>> = [
      { quietHours: { enabled: true, startTime: '25:00', endTime: '08:00', timezone: 'Asia/Shanghai' } },
      { quietHours: { enabled: true, startTime: '22:00', endTime: '08:60', timezone: 'Asia/Shanghai' } },
      { quietHours: { enabled: true, startTime: '22:00', endTime: '08:00', timezone: 'Mars/Base' } },
      { webActiveSuppression: { mode: 'DELAY', delaySeconds: 9 } },
      { webActiveSuppression: { mode: 'DELAY', delaySeconds: 601 } },
      { categories: ALL_CATEGORIES.slice(0, 7).map((category) => ({ category, enabled: true })) },
      { categories: ALL_CATEGORIES.map((category) => ({ category, enabled: true })).map((entry, index, array) => (index === 1 ? { ...array[0]! } : entry)) },
    ];
    for (const overrides of cases) {
      await expectCode(gql(UPDATE, { input: validInput(overrides) }, token), 'BAD_USER_INPUT');
    }

    const updated = await gql<{ updateNotificationPreferences: Record<string, any> }>(
      UPDATE,
      { input: validInput() },
      token,
    );
    expect(updated.updateNotificationPreferences.categories).toEqual(validInput().categories);
  });

  it('API-NT22: 关闭事件类别 → 两渠道均 SKIPPED(preference-off)，站内不受影响', async () => {
    await seedPreferences({
      userId,
      tenantId,
      categories: ALL_CATEGORIES.map((category) => ({ category, enabled: category !== 'PERMISSION_REQUEST' })),
    });
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    try {
      const webhookId = await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/off`,
        eventCategories: ['PERMISSION_REQUEST'],
      });
      const subscriptionId = await seedSubscription({ userId, tenantId, endpoint: 'https://push.example/off' });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:off-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [
          { channel: 'WEB_PUSH', targetId: subscriptionId },
          { channel: 'WEBHOOK', targetId: webhookId },
        ],
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, String(seeded.eventId));

      const doc = await waitFor(async () => {
        const outbox = await findOutbox(String(seeded.eventId));
        return outbox?.deliveries?.every((delivery: any) => delivery.status === 'SKIPPED') ? outbox : null;
      }, 45_000);
      expect(doc.deliveries.map((delivery: any) => delivery.lastError)).toEqual([
        'preference-off',
        'preference-off',
      ]);
      expect(receiver.requests.length).toBe(0);
    } finally {
      await receiver.close();
    }
  });

  it('API-NT23: 免打扰按时区判定（命中 / 同时刻另一时区不命中 / 过期放弃 / Webhook 恒投）', async () => {
    const minuteWindow = (timeZone: string) => {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(new Date());
      const read = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
      const nowMinutes = read('hour') * 60 + read('minute');
      const toHhMm = (value: number) => {
        const normalized = ((value % 1440) + 1440) % 1440;
        return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}`;
      };
      return { startTime: toHhMm(nowMinutes - 1), endTime: toHhMm(nowMinutes + 2) };
    };

    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    const subscriptionId = await seedSubscription({
      userId,
      tenantId,
      endpoint: `https://push.example/quiet-${Date.now()}`,
    });
    const webhookId = await seedWebhook({
      userId,
      tenantId,
      url: `${receiver.url}/quiet`,
      eventCategories: ['PERMISSION_REQUEST'],
    });
    try {
      // ① UTC 当前分钟窗口：命中 → Push 顺延，Webhook 立即投递
      const utcWindow = minuteWindow('UTC');
      await gql(UPDATE, {
        input: validInput({ quietHours: { enabled: true, ...utcWindow, timezone: 'UTC' } }),
      }, token);
      const hit = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:quiet-hit-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [
          { channel: 'WEB_PUSH', targetId: subscriptionId },
          { channel: 'WEBHOOK', targetId: webhookId },
        ],
      });
      await wakeWorker(String(hit._id), String(hit.eventId));
      await waitFor(async () => (receiver.requests.length > 0 ? true : null), 45_000);
      const hitDoc = await findOutbox(String(hit.eventId));
      const hitPush = hitDoc?.deliveries.find((delivery: any) => delivery.channel === 'WEB_PUSH');
      expect(hitPush?.status).toBe('PENDING');
      expect(new Date(hitPush.nextRetryAt).getTime()).toBeGreaterThan(Date.now());

      // ② 同一墙上时间窗口换成 Asia/Shanghai（UTC+8）→ 不命中
      await gql(UPDATE, {
        input: validInput({
          quietHours: { enabled: true, ...utcWindow, timezone: 'Asia/Shanghai' },
        }),
      }, token);
      const miss = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:quiet-miss-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [{ channel: 'WEB_PUSH', targetId: subscriptionId }],
      });
      await wakeWorker(String(miss._id), String(miss.eventId));
      const missPush = await waitFor(async () => {
        const doc = await findOutbox(String(miss.eventId));
        const push = doc?.deliveries?.[0];
        return push && push.status !== 'PENDING' ? push : null;
      }, 45_000);
      expect(missPush.status).not.toBe('PENDING');

      // ③ 出时段已过期（occurredAt 回拨 20min，审批窗口 15min）→ SKIPPED(quiet-hours-expired)
      await gql(UPDATE, {
        input: validInput({
          quietHours: { enabled: true, startTime: '00:00', endTime: '23:59', timezone: 'UTC' },
        }),
      }, token);
      const stalePayload = {
        eventId: `todo:quiet-expired-${Date.now()}`,
        eventType: 'todo.created',
        category: 'PERMISSION_REQUEST',
        occurredAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        tenantId,
        workspaceId: null,
        userId,
        title: 't',
        summary: 's',
        deepLink: `${AGENT_API_BASE}/sessions/s1`,
        data: { sessionId: null, todoId: null, interactionId: null, reviewId: null },
      };
      const expired = await seedOutbox({
        userId,
        tenantId,
        eventId: stalePayload.eventId,
        category: 'PERMISSION_REQUEST',
        payload: stalePayload,
        deliveries: [{ channel: 'WEB_PUSH', targetId: subscriptionId }],
      });
      await wakeWorker(String(expired._id), stalePayload.eventId);
      const expiredPush = await waitFor(async () => {
        const doc = await findOutbox(stalePayload.eventId);
        const push = doc?.deliveries?.[0];
        return push?.status === 'SKIPPED' ? push : null;
      }, 45_000);
      expect(expiredPush.lastError).toBe('quiet-hours-expired');
    } finally {
      await receiver.close();
    }
  }, 90_000);

  it('API-NT24: 在线抑制三态 + 单键视为离席（双 Redis 键）', async () => {
    const redis = getTestRedis();
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    const webhookId = await seedWebhook({
      userId,
      tenantId,
      url: `${receiver.url}/active`,
      eventCategories: ['PERMISSION_REQUEST'],
    });
    const run = async (label: string, keys: { presence: boolean; sse: boolean }) => {
      await gql(UPDATE, { input: validInput({ webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } }) }, token);
      if (keys.presence) await redis.set(`notification:presence:${userId}`, 'v', 'EX', 60);
      else await redis.del(`notification:presence:${userId}`);
      if (keys.sse) await redis.set(`notification:sse:${userId}`, 'v', 'EX', 60);
      else await redis.del(`notification:sse:${userId}`);

      const subscriptionId = await seedSubscription({
        userId,
        tenantId,
        endpoint: `https://push.example/${label}-${Date.now()}`,
      });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:active-${label}-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [
          { channel: 'WEB_PUSH', targetId: subscriptionId },
          { channel: 'WEBHOOK', targetId: webhookId },
        ],
      });
      await wakeWorker(String(seeded._id), String(seeded.eventId));
      const doc = await waitFor(async () => {
        const outbox = await findOutbox(String(seeded.eventId));
        const push = outbox?.deliveries?.find((delivery: any) => delivery.channel === 'WEB_PUSH');
        return push && push.status !== 'PENDING' ? outbox : null;
      }, 45_000);
      return doc.deliveries.find((delivery: any) => delivery.channel === 'WEB_PUSH');
    };

    try {
      // 双键 + SUPPRESS → web-active；Webhook 仍投递
      await gql(UPDATE, { input: validInput({ webActiveSuppression: { mode: 'SUPPRESS', delaySeconds: 60 } }) }, token);
      await redis.set(`notification:presence:${userId}`, 'v', 'EX', 60);
      await redis.set(`notification:sse:${userId}`, 'v', 'EX', 60);
      const subscriptionId = await seedSubscription({
        userId,
        tenantId,
        endpoint: `https://push.example/suppress-${Date.now()}`,
      });
      const suppressed = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:suppress-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [
          { channel: 'WEB_PUSH', targetId: subscriptionId },
          { channel: 'WEBHOOK', targetId: webhookId },
        ],
      });
      await wakeWorker(String(suppressed._id), String(suppressed.eventId));
      const suppressDoc = await waitFor(async () => {
        const doc = await findOutbox(String(suppressed.eventId));
        const push = doc?.deliveries?.find((delivery: any) => delivery.channel === 'WEB_PUSH');
        return push?.status === 'SKIPPED' ? doc : null;
      }, 45_000);
      expect(suppressDoc.deliveries.find((delivery: any) => delivery.channel === 'WEB_PUSH').lastError).toBe('web-active');

      // 双键 + DELAY → 顺延 60s
      await gql(UPDATE, { input: validInput({ webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } }) }, token);
      await redis.set(`notification:presence:${userId}`, 'v', 'EX', 60);
      await redis.set(`notification:sse:${userId}`, 'v', 'EX', 60);
      expect(await redis.exists(`notification:presence:${userId}`)).toBe(1);
      expect(await redis.exists(`notification:sse:${userId}`)).toBe(1);
      const delaySubscriptionId = await seedSubscription({
        userId,
        tenantId,
        endpoint: `https://push.example/delay-${Date.now()}`,
      });
      const delayed = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:delay-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [{ channel: 'WEB_PUSH', targetId: delaySubscriptionId }],
      });
      await wakeWorker(String(delayed._id), String(delayed.eventId));
      const delayPush = await waitFor(async () => {
        const doc = await findOutbox(String(delayed.eventId));
        const push = doc?.deliveries?.[0];
        return push && new Date(push.nextRetryAt).getTime() > Date.now() + 30_000 ? push : null;
      }, 45_000);
      const delayMs = new Date(delayPush.nextRetryAt).getTime() - Date.now();
      expect(delayMs).toBeGreaterThan(30_000);
      expect(delayMs).toBeLessThanOrEqual(65_000);

      // OFF → 不抑制（立即尝试投递）
      await gql(UPDATE, { input: validInput({ webActiveSuppression: { mode: 'OFF', delaySeconds: 60 } }) }, token);
      const offSubscriptionId = await seedSubscription({
        userId,
        tenantId,
        endpoint: `https://push.example/off-${Date.now()}`,
      });
      const off = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:off-active-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [{ channel: 'WEB_PUSH', targetId: offSubscriptionId }],
      });
      await wakeWorker(String(off._id), String(off.eventId));
      const offPush = await waitFor(async () => {
        const doc = await findOutbox(String(off.eventId));
        const push = doc?.deliveries?.[0];
        return push && push.status !== 'PENDING' ? push : null;
      }, 45_000);
      expect(offPush.status).not.toBe('PENDING');

      // 单键（仅 presence / 仅 sse）均视为离席 → 不抑制
      for (const [label, keys] of [
        ['presence-only', { presence: true, sse: false }],
        ['sse-only', { presence: false, sse: true }],
      ] as const) {
        const push = await run(label, keys);
        expect(push?.status).not.toBe('PENDING');
      }
      await waitFor(async () => (receiver.requests.length > 0 ? true : null), 45_000);
    } finally {
      await redis.del(`notification:presence:${userId}`, `notification:sse:${userId}`);
      await receiver.close();
    }
  }, 120_000);

  it('API-NT25: 消解判定（Todo / Interaction / Review / 引用删除 / 顺延期间消解）', async () => {
    const makeEvent = (data: Record<string, unknown>) => ({
      eventId: `todo:resolve-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      occurredAt: new Date().toISOString(),
      tenantId,
      workspaceId: null,
      userId,
      title: 't',
      summary: 's',
      deepLink: `${AGENT_API_BASE}/sessions/s1`,
      data,
    });
    const run = async (payload: Record<string, any>, prefs?: Record<string, unknown>) => {
      if (prefs) await gql(UPDATE, { input: validInput(prefs) }, token);
      const subscriptionId = await seedSubscription({
        userId,
        tenantId,
        endpoint: `https://push.example/resolve-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: payload.eventId,
        category: 'PERMISSION_REQUEST',
        payload,
        deliveries: [{ channel: 'WEB_PUSH', targetId: subscriptionId }],
      });
      return { seeded, subscriptionId };
    };

    // ① Todo 已响应（resolution 非空）
    const resolvedTodo = await seedTodo({ userId, tenantId, resolution: 'accepted' });
    const first = await run(makeEvent({ sessionId: null, todoId: String(resolvedTodo._id), interactionId: null, reviewId: null }));
    await wakeWorker(String(first.seeded._id), first.seeded.eventId as string);
    expect(
      (await waitFor(async () => {
        const doc = await findOutbox(first.seeded.eventId as string);
        return doc?.deliveries?.[0]?.status === 'SKIPPED' ? doc : null;
      }, 45_000)).deliveries[0].lastError,
    ).toBe('resolved');

    // ② SessionInteraction 非 PENDING
    const interactionId = `int-accepted-${Date.now()}`;
    await seedSessionInteraction({ userId, tenantId, interactionId, status: 'ACCEPTED' });
    const second = await run(makeEvent({ sessionId: null, todoId: null, interactionId, reviewId: null }));
    await wakeWorker(String(second.seeded._id), second.seeded.eventId as string);
    expect(
      (await waitFor(async () => {
        const doc = await findOutbox(second.seeded.eventId as string);
        return doc?.deliveries?.[0]?.status === 'SKIPPED' ? doc : null;
      }, 45_000)).deliveries[0].lastError,
    ).toBe('not-pending');

    // ③ SessionReview 非 PENDING
    const review = await seedReview({ userId, tenantId, status: 'APPROVED' });
    const third = await run(makeEvent({ sessionId: null, todoId: null, interactionId: null, reviewId: String(review._id) }));
    await wakeWorker(String(third.seeded._id), third.seeded.eventId as string);
    expect(
      (await waitFor(async () => {
        const doc = await findOutbox(third.seeded.eventId as string);
        return doc?.deliveries?.[0]?.status === 'SKIPPED' ? doc : null;
      }, 45_000)).deliveries[0].lastError,
    ).toBe('not-pending');

    // ④ 引用文档删除
    const fourth = await run(
      makeEvent({
        sessionId: null,
        todoId: String(new mongoose.Types.ObjectId()),
        interactionId: null,
        reviewId: null,
      }),
    );
    await wakeWorker(String(fourth.seeded._id), fourth.seeded.eventId as string);
    expect(
      (await waitFor(async () => {
        const doc = await findOutbox(fourth.seeded.eventId as string);
        return doc?.deliveries?.[0]?.status === 'SKIPPED' ? doc : null;
      }, 45_000)).deliveries[0].lastError,
    ).toBe('reference-gone');

    // ⑤ 顺延期间消解：免打扰命中 → PENDING；Todo 响应后 setDue → SKIPPED(resolved)
    const pendingTodo = await seedTodo({ userId, tenantId });
    const fifth = await run(
      makeEvent({ sessionId: null, todoId: String(pendingTodo._id), interactionId: null, reviewId: null }),
      { quietHours: { enabled: true, startTime: '00:00', endTime: '23:59', timezone: 'UTC' } },
    );
    await wakeWorker(String(fifth.seeded._id), fifth.seeded.eventId as string);
    await waitFor(async () => {
      const doc = await findOutbox(fifth.seeded.eventId as string);
      return doc?.deliveries?.[0]?.status === 'PENDING' ? doc : null;
    }, 45_000);
    const connection = await connectDb();
    await connection.connection.db!.collection('todoitems').updateOne(
      { _id: pendingTodo._id as never },
      { $set: { resolution: 'accepted', isRead: true } },
    );
    await setDue(String(fifth.seeded._id), { deliveryTargetId: fifth.subscriptionId });
    await wakeWorker(String(fifth.seeded._id), fifth.seeded.eventId as string);
    expect(
      (await waitFor(async () => {
        const doc = await findOutbox(fifth.seeded.eventId as string);
        return doc?.deliveries?.[0]?.status === 'SKIPPED' ? doc : null;
      }, 45_000)).deliveries[0].lastError,
    ).toBe('resolved');
  }, 150_000);

  it('API-NT26: 归属与租户隔离（双租户偏好不串线 / B 注销 A 订阅 no-op / B 操作 A Webhook 不可见）', async () => {
    // ① A 在个人租户与团队租户各保存一套偏好（无 E11000），分别回读不串线
    await gql(UPDATE, {
      input: validInput({ quietHours: { enabled: true, startTime: '01:00', endTime: '02:00', timezone: 'Asia/Shanghai' } }),
    }, token);
    await gqlWithWorkspace(UPDATE, {
      input: validInput({ quietHours: { enabled: true, startTime: '03:00', endTime: '04:00', timezone: 'UTC' } }),
    }, token, team.normalWorkspaceId);

    const personalPrefs = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, token);
    expect(personalPrefs.notificationSettings.preferences.quietHours.timezone).toBe('Asia/Shanghai');
    const teamPrefs = await gqlWithWorkspace<{ notificationSettings: Record<string, any> }>(
      SETTINGS,
      undefined,
      token,
      team.normalWorkspaceId,
    );
    expect(teamPrefs.notificationSettings.preferences.quietHours.timezone).toBe('UTC');

    const connection = await connectDb();
    const docs = await connection.connection.db!.collection('notificationpreferences').find({
      userId: oid(userId),
    }).toArray();
    expect(docs.filter((doc) => String(doc.tenantId) === tenantId)).toHaveLength(1);
    expect(docs.filter((doc) => String(doc.tenantId) === team.teamTenantId)).toHaveLength(1);

    // ② B 读取 A 偏好 → 自身默认值（互不可见）
    const settingsB = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, otherToken);
    expect(settingsB.notificationSettings.preferences.categories.every((entry: any) => entry.enabled)).toBe(true);
    expect(settingsB.notificationSettings.preferences.quietHours.timezone).toBe('Asia/Shanghai');
    // B 修改自身偏好不影响 A
    await gql(UPDATE, {
      input: validInput({ quietHours: { enabled: false, startTime: '05:00', endTime: '06:00', timezone: 'UTC' } }),
    }, otherToken);
    const aAfterB = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, token);
    expect(aAfterB.notificationSettings.preferences.quietHours.startTime).toBe('01:00');

    // ③ B 注销 A 的 endpoint：返回 true 但文档仍在（归属不匹配 no-op）
    const receiver = await startPushReceiver({ status: 201 });
    try {
      const subscription = makePushSubscription(`${receiver.url}/push/26`);
      await gql(REGISTER_PUSH, { input: subscription }, token);
      const unregistered = await gql<{ unregisterPushSubscription: boolean }>(
        UNREGISTER_PUSH,
        { endpoint: subscription.endpoint },
        otherToken,
      );
      expect(unregistered.unregisterPushSubscription).toBe(true);
      expect(
        await connection.connection.db!.collection('pushsubscriptions').countDocuments({
          endpoint: subscription.endpoint,
        }),
      ).toBe(1);
    } finally {
      await receiver.close();
    }

    // ④ B 读取/改/删 A 的 USER 级 Webhook → 不可见
    const webhookReceiver = await startWebhookReceiver({ port: 18080, status: 200 });
    try {
      const created = await gql<{ createWebhookEndpoint: { id: string } }>(CREATE_WEBHOOK, {
        input: {
          scope: 'USER',
          name: 'a-private',
          url: `${webhookReceiver.url}/a-private`,
          secret: 'secret-26',
          eventCategories: ['PERMISSION_REQUEST'],
        },
      }, token);
      expect(created.createWebhookEndpoint.id).toBeTruthy();
      await expectCode(
        gql(`mutation Update($id: ID!, $input: UpdateWebhookEndpointInput!) { updateWebhookEndpoint(id: $id, input: $input) { id } }`, {
          id: created.createWebhookEndpoint.id,
          input: { name: 'hacked' },
        }, otherToken),
        'WEBHOOK_ENDPOINT_NOT_FOUND',
      );
      await expectCode(
        gql(`mutation Delete($id: ID!) { deleteWebhookEndpoint(id: $id) }`, {
          id: created.createWebhookEndpoint.id,
        }, otherToken),
        'WEBHOOK_ENDPOINT_NOT_FOUND',
      );
    } finally {
      await webhookReceiver.close();
    }

    // ⑤ 未登录
    const res = await gqlRequest(SETTINGS, undefined, undefined);
    const body = (await res.json()) as { errors?: Array<{ message: string }> };
    expect(body.errors?.[0]?.message).toBe('Not authenticated');
  }, 120_000);

  it('API-NT27: presence 上报与 SSE 活跃键（TTL / visible=false 立即删除）', async () => {
    const visible = await gql<{ touchNotificationActivity: boolean }>(TOUCH, { visible: true }, token);
    expect(visible.touchNotificationActivity).toBe(true);
    const keys = await getPresenceKey(userId);
    expect(keys.presence).toBe(1);
    expect(keys.sse).toBe(0);
    const ttl = await presenceTtl(userId);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);

    await gql(TOUCH, { visible: false }, token);
    expect((await getPresenceKey(userId)).presence).toBe(0);

    const stream = await openUserStream(AGENT_API_BASE, token);
    try {
      await waitFor(async () => ((await getPresenceKey(userId)).sse === 1 ? true : null), 10_000);
    } finally {
      stream.close();
    }
    await waitFor(async () => ((await getPresenceKey(userId)).sse === 0 ? true : null), 10_000);
  });

  it('API-NT28: 站内 SSE 零回归——正常投递 / 渠道全失败 / 11 类全关三组变体', async () => {
    const triggerPermission = (controller: Awaited<ReturnType<typeof createFreshController>>, sessionId: string, requestId: string) => {
      controller.client.emit('acp:permission', {
        requestId,
        sessionId,
        toolCall: { toolCallId: `tc-${requestId}`, title: 'Bash', kind: 'execute', rawInput: { command: 'ls' } },
        options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
      });
    };

    const controller = await createFreshController(token);
    const started = await createStartedSession(token, controller);
    const sessionId = started.sessionId;
    const mcpToken = String((started.startPayload.mcpEndpoint as { token?: string } | undefined)?.token ?? '');
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    try {
      await gql(UPDATE, {
        input: validInput({ webActiveSuppression: { mode: 'OFF', delaySeconds: 60 } }),
      }, token);
      await seedSubscription({ userId, tenantId, endpoint: `https://push.example/nt28-${Date.now()}` });
      await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/nt28`,
        eventCategories: ['PERMISSION_REQUEST', 'ELICITATION_REQUEST', 'HARNESS_LOGIN_REQUEST'],
      });
      const stream = await openUserStream(AGENT_API_BASE, token);
      try {
        // ① 正常投递：权限 / 提问 / Harness / Review 四类 SSE 与既有载荷逐字一致
        const permId = `nt28-perm-${Date.now()}`;
        triggerPermission(controller, sessionId, permId);
        const permEvent = await stream.next(
          (event) => event.type === 'permission_request' && event.data?.requestId === permId,
          20_000,
        );
        expect(permEvent.data).toMatchObject({
          requestId: permId,
          sessionId,
          toolCallId: `tc-${permId}`,
        });
        await waitFor(() => findTodoByRequestId(userId, permId), 20_000);

        const elicId = `nt28-elic-${Date.now()}`;
        controller.client.emit('acp:elicitation', {
          requestId: elicId,
          sessionId,
          mode: 'form',
          message: '零回归提问',
          requestedSchema: { title: '零回归' },
        });
        const elicEvent = await stream.next(
          (event) => event.type === 'elicitation_request' && event.data?.requestId === elicId,
          20_000,
        );
        expect(elicEvent.data).toMatchObject({ requestId: elicId, sessionId, mode: 'form', message: '零回归提问' });

        const harnessId = `nt28-hl-${Date.now()}`;
        controller.client.emit('harness:login:required', {
          requestId: harnessId,
          serverType: 'kimi_code',
          trigger: 'probe-options',
          url: 'https://login.example/device',
          userCode: 'CODE-28',
          expiresInSeconds: 1800,
        });
        const harnessEvent = await stream.next(
          (event) => event.type === 'harness_login_required' && event.data?.requestId === harnessId,
          20_000,
        );
        expect(harnessEvent.data).toMatchObject({ requestId: harnessId, serverType: 'kimi_code', userCode: 'CODE-28' });

        const reviewCall = callMcpTool(
          controller.client,
          sessionId,
          mcpToken,
          'review',
          { files: ['src/zero.ts'], summary: '零回归评审' },
          30_000,
        ).catch(() => null);
        const reviewEvent = await stream.next((event) => event.type === 'session_review_requested', 30_000);
        expect(reviewEvent.data).toMatchObject({ review: expect.objectContaining({ status: 'PENDING' }) });
        const reviewId = String((reviewEvent.data?.review as Record<string, any>)?.id);
        await waitFor(() => findOutbox(`review:${reviewId}`), 20_000);
        await gql(
          `mutation Submit($id: ID!, $input: SubmitSessionReviewInput!) { submitSessionReview(id: $id, input: $input) { id status } }`,
          { id: reviewId, input: { fileReviews: { 'src/zero.ts': [] }, comment: 'ok', status: 'approve' } },
          token,
        );
        await reviewCall;
        await waitFor(async () => (receiver.requests.length > 0 ? true : null), 45_000);

        // ② 渠道全失败：SSE / 待办 / 主流程仍正常
        receiver.setStatus(500);
        const failPermId = `nt28-fail-${Date.now()}`;
        triggerPermission(controller, sessionId, failPermId);
        const failEvent = await stream.next(
          (event) => event.type === 'permission_request' && event.data?.requestId === failPermId,
          20_000,
        );
        expect(failEvent.data).toMatchObject({ requestId: failPermId });
        const failTodo = await waitFor(() => findTodoByRequestId(userId, failPermId), 20_000);
        expect(failTodo.type).toBe('permission_request');

        // ③ 11 类全关：外部渠道 SKIPPED，站内 SSE 完全不受影响
        await gql(UPDATE, {
          input: validInput({ categories: ALL_CATEGORIES.map((category) => ({ category, enabled: false })) }),
        }, token);
        const offPermId = `nt28-off-${Date.now()}`;
        triggerPermission(controller, sessionId, offPermId);
        const offEvent = await stream.next(
          (event) => event.type === 'permission_request' && event.data?.requestId === offPermId,
          20_000,
        );
        expect(offEvent.data).toMatchObject({ requestId: offPermId });
        const offTodo = await waitFor(() => findTodoByRequestId(userId, offPermId), 20_000);
        await waitFor(async () => {
          const outbox = await findOutbox(`todo:${String(offTodo._id)}`);
          return outbox?.deliveries?.length
            ? outbox.deliveries.every((delivery: any) => delivery.status === 'SKIPPED')
            : null;
        }, 45_000);
      } finally {
        stream.close();
      }
    } finally {
      controller.client.disconnect();
      await receiver.close();
    }
  }, 150_000);

  it('未登录 → Not authenticated', async () => {
    const res = await gqlRequest(SETTINGS, undefined, undefined);
    const body = (await res.json()) as { errors?: Array<{ message: string }> };
    expect(body.errors?.[0]?.message).toBe('Not authenticated');
  });
});
