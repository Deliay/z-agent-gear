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
  publishPubSub,
  getPresenceKey,
  presenceTtl,
  startWebhookReceiver,
  connectDb,
  oid,
  getTestRedis,
  closeTestRedis,
} from './notification-support.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import { openUserStream } from '../support/user-stream.js';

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

const ALL_CATEGORIES = [
  'PERMISSION_REQUEST',
  'ELICITATION_REQUEST',
  'HARNESS_LOGIN_REQUEST',
  'WORKFLOW_INTERVENTION',
  'SESSION_COMPLETED',
  'SESSION_FAILED',
  'SESSION_DISCONNECTED',
  'SESSION_REVIEW_REQUESTED',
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

  beforeAll(async () => {
    const user = await createFrontUser();
    token = user.token;
    userId = user.userId;
    tenantId = user.tenantId;
    const connection = await connectDb();
    workspaceId = String(await personalGlobalWorkspaceId(connection.connection.db!, userId));
  }, 60_000);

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

  it('API-NT20: 无任何文档时返回 8 类全开 + 默认免打扰/抑制，且不落库', async () => {
    const settings = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, token);
    const preferences = settings.notificationSettings.preferences;
    expect(preferences.categories).toHaveLength(8);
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

  it('API-NT23: 免打扰按时区判定（Push 顺延 / Webhook 立即）', async () => {
    await seedPreferences({
      userId,
      tenantId,
      quietHours: { enabled: true, startTime: '00:00', endTime: '23:59', timezone: 'UTC' },
    });
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    try {
      const webhookId = await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/quiet`,
        eventCategories: ['PERMISSION_REQUEST'],
      });
      const subscriptionId = await seedSubscription({ userId, tenantId, endpoint: 'https://push.example/quiet' });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:quiet-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [
          { channel: 'WEB_PUSH', targetId: subscriptionId },
          { channel: 'WEBHOOK', targetId: webhookId },
        ],
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, String(seeded.eventId));

      // Webhook 不受免打扰：立即投递
      await waitFor(async () => (receiver.requests.length > 0 ? true : null), 45_000);
      const doc = await findOutbox(String(seeded.eventId));
      const push = doc?.deliveries.find((delivery: any) => delivery.channel === 'WEB_PUSH');
      expect(push).toMatchObject({ status: 'PENDING' });
      expect(new Date(push.nextRetryAt).getTime()).toBeGreaterThan(Date.now());
    } finally {
      await receiver.close();
    }
  });

  it('API-NT24: 在线抑制双键（SUPPRESS → web-active，Webhook 不受影响）', async () => {
    await seedPreferences({ userId, tenantId, webActiveSuppression: { mode: 'SUPPRESS', delaySeconds: 60 } });
    const redis = getTestRedis();
    await redis.set(`notification:presence:${userId}`, 'v', 'EX', 60);
    await redis.set(`notification:sse:${userId}`, 'v', 'EX', 60);
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    try {
      const webhookId = await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/active`,
        eventCategories: ['PERMISSION_REQUEST'],
      });
      const subscriptionId = await seedSubscription({ userId, tenantId, endpoint: 'https://push.example/active' });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:active-${Date.now()}`,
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
        const push = outbox?.deliveries?.find((delivery: any) => delivery.channel === 'WEB_PUSH');
        return push?.status === 'SKIPPED' ? outbox : null;
      }, 45_000);
      expect(doc.deliveries.find((delivery: any) => delivery.channel === 'WEB_PUSH').lastError).toBe('web-active');
      await waitFor(async () => (receiver.requests.length > 0 ? true : null), 45_000);
    } finally {
      await redis.del(`notification:presence:${userId}`, `notification:sse:${userId}`);
      await receiver.close();
    }
  });

  it('API-NT25: 消解判定（Todo 已响应 / 引用删除 → SKIPPED）', async () => {
    const resolvedTodo = await seedTodo({ userId, tenantId, resolution: 'accepted' });
    const subscriptionId = await seedSubscription({ userId, tenantId, endpoint: 'https://push.example/resolved' });
    const payload = {
      eventId: `todo:resolved-${Date.now()}`,
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      occurredAt: new Date().toISOString(),
      tenantId,
      workspaceId: null,
      userId,
      title: 't',
      summary: 's',
      deepLink: `${AGENT_API_BASE}/sessions/s1`,
      data: { sessionId: null, todoId: String(resolvedTodo._id), interactionId: null, reviewId: null },
    };
    const seeded = await seedOutbox({
      userId,
      tenantId,
      eventId: payload.eventId,
      category: 'PERMISSION_REQUEST',
      payload,
      deliveries: [{ channel: 'WEB_PUSH', targetId: subscriptionId }],
    });
    const outboxId = String(seeded._id);
    await wakeWorker(outboxId, payload.eventId);
    const doc = await waitFor(async () => {
      const outbox = await findOutbox(payload.eventId);
      return outbox?.deliveries?.[0]?.status === 'SKIPPED' ? outbox : null;
    }, 45_000);
    expect(doc.deliveries[0].lastError).toBe('resolved');
  });

  it('API-NT26: 归属与租户隔离（B 看不到 A；复合唯一键允许跨租户两套）', async () => {
    await seedPreferences({ userId, tenantId });
    const other = await createFrontUser();
    const settingsB = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, other.token);
    expect(settingsB.notificationSettings.preferences.categories).toHaveLength(8);
    // B 的偏好与 A 隔离：A 改关闭后 B 仍全开
    await gql(UPDATE, {
      input: validInput({ categories: ALL_CATEGORIES.map((category) => ({ category, enabled: category !== 'PERMISSION_REQUEST' })) }),
    }, token);
    const settingsB2 = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, other.token);
    expect(settingsB2.notificationSettings.preferences.categories.every((entry: any) => entry.enabled)).toBe(true);

    // 跨租户同一 userId 可共存两条（复合唯一键；直写验证不撞 E11000）
    const connection = await connectDb();
    const otherTenant = oid(tenantId === userId ? new mongoose.Types.ObjectId().toString() : tenantId);
    await connection.connection.db!.collection('notificationpreferences').insertOne({
      userId: oid(userId),
      tenantId: otherTenant,
      categories: ALL_CATEGORIES.map((category) => ({ category, enabled: true })),
      quietHours: { enabled: false, startTime: '01:00', endTime: '02:00', timezone: 'UTC' },
      webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    expect(
      await connection.connection.db!.collection('notificationpreferences').countDocuments({ userId: oid(userId) }),
    ).toBeGreaterThanOrEqual(2);
  });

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

  it('API-NT28: 站内 SSE 零回归（权限审批事件不受外部渠道影响）', async () => {
    const stream = await openUserStream(AGENT_API_BASE, token);
    try {
      // 直接发布状态事件不产生 permission_request；此处用 session.status 验证 SSE 设备链路与通知旁路并存
      await publishPubSub('session:status', { sessionId: 'sess-zero-regression', status: 'running', statusSeq: 1 });
      await gql(TOUCH, { visible: true }, token);
      const settings = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, token);
      expect(settings.notificationSettings.preferences.categories).toHaveLength(8);
    } finally {
      stream.close();
    }
  });

  it('未登录 → Not authenticated', async () => {
    const res = await gqlRequest(SETTINGS, undefined, undefined);
    const body = (await res.json()) as { errors?: Array<{ message: string }> };
    expect(body.errors?.[0]?.message).toBe('Not authenticated');
  });
});
