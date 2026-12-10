/**
 * API-NT1~9：事件入站与幂等 / 可靠性（见 docs/engineering/plan/20261209-feat-notification-outbox-api-spec.md §4.1~4.2）。
 *
 * 依赖：Aspire 编排（agent-api + controller-api + Mongo + Redis）；
 * `MONGODB_URI` / `REDIS_URL` / `INTERNAL_API_TOKEN` / `CONTROLLER_API_URL` 必需。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import {
  MONGODB_URI,
  REDIS_URL,
  createFrontUser,
  waitFor,
  seedOutbox,
  seedWebhook,
  findOutbox,
  countOutbox,
  setDue,
  wakeWorker,
  publishPubSub,
  lastStreamId,
  readStreamEntries,
  startWebhookReceiver,
  listIndexes,
  oid,
  connectDb,
  type WebhookReceiver,
} from './notification-support.js';
import { createFreshController, createStartedSession } from './session-experience-support.js';
import { io as SocketIOClient } from 'socket.io-client';

const HAS_ENV = Boolean(MONGODB_URI && REDIS_URL && process.env.INTERNAL_API_TOKEN && process.env.CONTROLLER_API_URL);

// Worker 收敛涉及真实 HTTP 与 30s tick 兜底，单用例上限放宽
vi.setConfig({ testTimeout: 90_000 });

const PERMISSION_TIMEOUT_MS = 45_000;

async function findTodoByRequestId(userId: string, requestId: string): Promise<Record<string, any> | null> {
  const connection = await connectDb();
  return (await connection.connection.db!.collection('todoitems').findOne({
    userId: oid(userId),
    $or: [
      { 'data.requestId': requestId },
      { 'elicitationData.requestId': requestId },
      { 'harnessLoginData.requestId': requestId },
    ],
  })) as Record<string, any> | null;
}

describe.skipIf(!HAS_ENV)('通知入站与可靠性（API-NT1~9）', () => {
  let token: string;
  let userId: string;
  let tenantId: string;
  let controller: Awaited<ReturnType<typeof createFreshController>>;
  let sessionId: string;

  beforeAll(async () => {
    const user = await createFrontUser();
    token = user.token;
    userId = user.userId;
    tenantId = user.tenantId;
    controller = await createFreshController(token);
    const started = await createStartedSession(token, controller);
    sessionId = started.sessionId;
  }, 90_000);

  afterAll(async () => {
    controller?.client.disconnect();
  });

  beforeEach(async () => {
    // 清掉其它套件遗留的事件单 / 渠道配置，避免重试任务污染 fake 接收方计数
    const connection = await connectDb();
    const database = connection.connection.db!;
    await database.collection('notificationoutbox').deleteMany({});
    await database.collection('pushsubscriptions').deleteMany({});
    await database.collection('webhookendpoints').deleteMany({});
  });

  it('API-NT1: todo.created 黄金路径——权限审批入站 + 确定性 eventId + 脱敏 payload + Stream 唤醒', async () => {
    const fromId = await lastStreamId();
    const requestId = `perm_${Date.now()}`;
    controller.client.emit('acp:permission', {
      requestId,
      sessionId,
      toolCall: { toolCallId: 'call_001', title: 'Bash', kind: 'execute', rawInput: { command: 'rm -rf /tmp/x' } },
      options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
    });

    const todo = await waitFor(() => findTodoByRequestId(userId, requestId), PERMISSION_TIMEOUT_MS);
    const todoId = String(todo._id);
    const outbox = await waitFor(() => findOutbox(`todo:${todoId}`), PERMISSION_TIMEOUT_MS);

    expect(outbox).toMatchObject({
      eventId: `todo:${todoId}`,
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
    });
    // 无任何渠道目标的事件单会被 Worker 立即收敛为 DELIVERED（见实现计划 D24）
    expect(['PENDING', 'DELIVERED']).toContain(outbox.status);
    expect(String(outbox.userId)).toBe(userId);
    expect(String(outbox.tenantId)).toBe(tenantId);
    expect(outbox.deliveries).toEqual([]);

    const payload = outbox.payload as Record<string, any>;
    expect(Object.keys(payload).sort()).toEqual(
      ['category', 'data', 'deepLink', 'eventId', 'eventType', 'occurredAt', 'summary', 'tenantId', 'title', 'userId', 'workspaceId'].sort(),
    );
    expect(String(payload.deepLink).startsWith(process.env.FRONTEND_URL || 'http://localhost:5173')).toBe(true);
    expect(String(payload.deepLink)).toContain(`#interaction-${requestId}`);
    // 隐私红线：摘要不含工具入参原文
    expect(JSON.stringify(payload)).not.toContain('rm -rf');

    const entries = await readStreamEntries('notification:dispatch', { fromId, timeoutMs: 15_000 });
    expect(entries.some((entry) => entry.fields.eventId === `todo:${todoId}`)).toBe(true);
  });

  it('API-NT2: 同一待办重复触发 → eventId 唯一（恰一条）', async () => {
    const requestId = `perm_dup_${Date.now()}`;
    const payload = {
      requestId,
      sessionId,
      toolCall: { toolCallId: 'call_dup' },
      options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }],
    };
    controller.client.emit('acp:permission', payload);
    const todo = await waitFor(() => findTodoByRequestId(userId, requestId), PERMISSION_TIMEOUT_MS);
    await waitFor(() => findOutbox(`todo:${String(todo._id)}`), PERMISSION_TIMEOUT_MS);

    controller.client.emit('acp:permission', payload);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(await countOutbox(`todo:${String(todo._id)}`)).toBe(1);
  });

  it('API-NT3: session.status 幂等键 statusSeq——重复同 seq 零新增，缺失 seq 不入站', async () => {
    const seq = Date.now();
    const eventId = `session:${sessionId}:disconnected:${seq}`;
    await publishPubSub('session:status', { sessionId, status: 'disconnected', statusSeq: seq });
    await waitFor(() => findOutbox(eventId), PERMISSION_TIMEOUT_MS);
    await publishPubSub('session:status', { sessionId, status: 'disconnected', statusSeq: seq });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await countOutbox(eventId)).toBe(1);

    // 缺 statusSeq：宁漏勿重
    const missingEventPrefix = `session:${sessionId}:disconnected:`;
    await publishPubSub('session:status', { sessionId, status: 'disconnected' });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const found = await findOutbox(`${missingEventPrefix}undefined`);
    expect(found).toBeNull();
  });

  it('API-NT4: session.status 分类矩阵（失败入站 / 主动停止与 removed 不入站）', async () => {
    const failedSeq = Date.now();
    await publishPubSub('session:status', { sessionId, status: 'ended', error: 'ACP_FAILED', statusSeq: failedSeq });
    const failed = await waitFor(() => findOutbox(`session:${sessionId}:ended:${failedSeq}`), PERMISSION_TIMEOUT_MS);
    expect(failed.category).toBe('SESSION_FAILED');

    const stopSeq = Date.now() + 1;
    await publishPubSub('session:status', { sessionId, status: 'ended', statusSeq: stopSeq });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await findOutbox(`session:${sessionId}:ended:${stopSeq}`)).toBeNull();

    const removedSeq = Date.now() + 2;
    await publishPubSub('session:status', { sessionId, status: 'removed', statusSeq: removedSeq });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await findOutbox(`session:${sessionId}:removed:${removedSeq}`)).toBeNull();
  });

  it('API-NT6/7/8: 通道失败不阻塞主链路；退避重试 → 死信；租约与聚合收敛', async () => {
    let receiver: WebhookReceiver | null = null;
    try {
      receiver = await startWebhookReceiver({ port: 18080, status: 500 });
      const webhookId = await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/fail`,
        secret: 'retry-secret-1',
        eventCategories: ['PERMISSION_REQUEST'],
      });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:retry-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [{ channel: 'WEBHOOK', targetId: webhookId }],
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, String(seeded.eventId));

      // 首轮失败
      await waitFor(async () => {
        const doc = await findOutbox(String(seeded.eventId));
        return doc?.deliveries?.[0]?.attempts >= 1 ? doc : null;
      }, 45_000);

      // 连续排期至死信（第 4 次失败）
      for (let attempt = 2; attempt <= 4; attempt += 1) {
        await setDue(outboxId, { deliveryTargetId: webhookId });
        await wakeWorker(outboxId, String(seeded.eventId));
        await waitFor(async () => {
          const doc = await findOutbox(String(seeded.eventId));
          return doc?.deliveries?.[0]?.attempts >= attempt ? doc : null;
        }, 45_000);
      }
      const dead = await findOutbox(String(seeded.eventId));
      expect(dead?.deliveries?.[0]?.status).toBe('DEAD_LETTER');
      expect(dead?.status).toBe('DEAD_LETTER');
      expect(receiver.requests.length).toBe(4);
    } finally {
      await receiver?.close();
    }
  });

  it('API-NT8: 租约期内 tick 不重复处理（claimedAt 未过期）', async () => {
    const seeded = await seedOutbox({
      userId,
      tenantId,
      eventId: `todo:lease-${Date.now()}`,
      category: 'SESSION_COMPLETED',
    });
    const connection = await connectDb();
    await connection.connection.db!.collection('notificationoutbox').updateOne(
      { _id: seeded._id },
      { $set: { claimedAt: new Date(), claimedBy: 'other-worker' } },
    );
    await wakeWorker(String(seeded._id), String(seeded.eventId));
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const doc = await findOutbox(String(seeded.eventId));
    // 租约期内被其它 Worker 持有：本 Worker 不处理（无目标时若被处理会立即 DELIVERED）
    expect(doc?.status).toBe('PENDING');
  });

  it('API-NT9: 四集合索引落地（3 unique + TTL + 复合偏好唯一键）', async () => {
    const outboxIndexes = await listIndexes('notificationoutbox');
    expect(outboxIndexes.some((index) => index.name === 'uniq_notification_outbox_event_id' && index.unique)).toBe(true);
    expect(outboxIndexes.some((index) => index.name === 'ttl_notification_outbox_created_at' && index.expireAfterSeconds === 2_592_000)).toBe(true);

    const preferencesIndexes = await listIndexes('notificationpreferences');
    const composite = preferencesIndexes.find((index) => index.name === 'uniq_notification_preferences_tenant_user');
    expect(composite).toMatchObject({ unique: true, key: { tenantId: 1, userId: 1 } });
    expect(
      preferencesIndexes.some((index) => index.unique === true && JSON.stringify(index.key) === JSON.stringify({ userId: 1 })),
    ).toBe(false);

    expect((await listIndexes('pushsubscriptions')).some((index) => index.name === 'uniq_push_subscription_endpoint' && index.unique)).toBe(true);
    const webhookIndexes = await listIndexes('webhookendpoints');
    expect(webhookIndexes.some((index) => index.name === 'webhook_endpoint_scope_user')).toBe(true);
    expect(webhookIndexes.some((index) => index.name === 'webhook_endpoint_scope_workspace')).toBe(true);
  });
});
