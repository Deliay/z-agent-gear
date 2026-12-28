/**
 * API-NT1~9：事件入站与幂等 / 可靠性（见 docs/engineering/plan/20261209-feat-notification-outbox-api-spec.md §4.1~4.2）。
 *
 * 依赖：Aspire 编排（agent-api + controller-api + Mongo + Redis）；
 * `MONGODB_URI` / `REDIS_URL` / `INTERNAL_API_TOKEN` / `CONTROLLER_API_URL` 必需。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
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
  findTodoByRequestId,
  readSessionStatusSeq,
  callMcpTool,
  gql,
  type WebhookReceiver,
} from './notification-support.js';
import {
  createFreshController,
  createPendingSession,
  createStartedSession,
  findSessionDoc,
  waitForSessionStatus,
  watchRedis,
} from './session-experience-support.js';
import { io as SocketIOClient } from 'socket.io-client';

const HAS_ENV = Boolean(MONGODB_URI && REDIS_URL && process.env.INTERNAL_API_TOKEN && process.env.CONTROLLER_API_URL);

// Worker 收敛涉及真实 HTTP 与 30s tick 兜底，单用例上限放宽
vi.setConfig({ testTimeout: 90_000 });

const PERMISSION_TIMEOUT_MS = 45_000;

describe.skipIf(!HAS_ENV)('通知入站与可靠性（API-NT1~9）', () => {
  let token: string;
  let userId: string;
  let tenantId: string;
  let controller: Awaited<ReturnType<typeof createFreshController>>;
  let sessionId: string;
  let mcpToken = '';

  beforeAll(async () => {
    const user = await createFrontUser();
    token = user.token;
    userId = user.userId;
    tenantId = user.tenantId;
    controller = await createFreshController(token);
    const started = await createStartedSession(token, controller);
    sessionId = started.sessionId;
    mcpToken = String((started.startPayload.mcpEndpoint as { token?: string } | undefined)?.token ?? '');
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

  it('API-NT1: todo.created 黄金路径——权限/提问/Harness 三类入站 + 确定性 eventId + 脱敏 payload + Stream 唤醒', async () => {
    const fromId = await lastStreamId();
    const session = await findSessionDoc(sessionId);
    const sessionWorkspaceId = session?.workspaceId ? String(session.workspaceId) : null;

    // ① 权限审批
    const permRequestId = `perm_${Date.now()}`;
    controller.client.emit('acp:permission', {
      requestId: permRequestId,
      sessionId,
      toolCall: { toolCallId: 'call_001', title: 'Bash', kind: 'execute', rawInput: { command: 'rm -rf /tmp/x' } },
      options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
    });
    const permissionTodo = await waitFor(() => findTodoByRequestId(userId, permRequestId), PERMISSION_TIMEOUT_MS);
    const permissionOutbox = await waitFor(
      () => findOutbox(`todo:${String(permissionTodo._id)}`),
      PERMISSION_TIMEOUT_MS,
    );
    expect(permissionOutbox).toMatchObject({
      eventId: `todo:${String(permissionTodo._id)}`,
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
    });
    expect(['PENDING', 'DELIVERED']).toContain(permissionOutbox.status);
    expect(permissionOutbox.deliveries).toEqual([]);
    expect(String(permissionOutbox.userId)).toBe(userId);
    expect(String(permissionOutbox.tenantId)).toBe(tenantId);
    expect(String(permissionOutbox.workspaceId ?? '')).toBe(String(sessionWorkspaceId ?? ''));
    const permissionPayload = permissionOutbox.payload as Record<string, any>;
    expect(Object.keys(permissionPayload).sort()).toEqual(
      ['category', 'data', 'deepLink', 'eventId', 'eventType', 'occurredAt', 'summary', 'tenantId', 'title', 'userId', 'workspaceId'].sort(),
    );
    expect(String(permissionPayload.deepLink).startsWith(process.env.FRONTEND_URL || 'http://localhost:5173')).toBe(true);
    expect(String(permissionPayload.deepLink)).toContain(`#interaction-${permRequestId}`);
    expect(JSON.stringify(permissionPayload)).not.toContain('rm -rf');
    expect(permissionPayload.data.todoId).toBe(String(permissionTodo._id));
    expect(permissionPayload.data.interactionId).toBe(permRequestId);

    // ② Elicitation 提问
    const elicitationRequestId = `elic_${Date.now()}`;
    controller.client.emit('acp:elicitation', {
      requestId: elicitationRequestId,
      sessionId,
      mode: 'form',
      message: '请补充发布说明',
      toolCallId: 'tc-elic',
      requestedSchema: { title: '发布说明' },
    });
    const elicitationTodo = await waitFor(
      () => findTodoByRequestId(userId, elicitationRequestId),
      PERMISSION_TIMEOUT_MS,
    );
    const elicitationOutbox = await waitFor(
      () => findOutbox(`todo:${String(elicitationTodo._id)}`),
      PERMISSION_TIMEOUT_MS,
    );
    expect(elicitationOutbox.category).toBe('ELICITATION_REQUEST');
    expect((elicitationOutbox.payload as Record<string, any>).workspaceId).toBe(sessionWorkspaceId);

    // ③ Harness 登录（无会话归属 → workspaceId=null）
    const harnessRequestId = `hl_${Date.now()}`;
    controller.client.emit('harness:login:required', {
      requestId: harnessRequestId,
      serverType: 'kimi_code',
      trigger: 'probe-options',
      url: 'https://login.example/device',
      userCode: 'ABCD-1234',
      expiresInSeconds: 1800,
    });
    const harnessTodo = await waitFor(() => findTodoByRequestId(userId, harnessRequestId), PERMISSION_TIMEOUT_MS);
    const harnessOutbox = await waitFor(
      () => findOutbox(`todo:${String(harnessTodo._id)}`),
      PERMISSION_TIMEOUT_MS,
    );
    expect(harnessOutbox.category).toBe('HARNESS_LOGIN_REQUEST');
    expect((harnessOutbox.payload as Record<string, any>).workspaceId).toBeNull();

    // ④ workflow_intervention：无 API 触发面（由工作流引擎直调 service），
    //    API-NT1 覆盖 3 类可外部触发待办；workflow 入站由 T-NTS1a 单测覆盖（spec §4.1 已同步修订）。

    const entries = await readStreamEntries('notification:dispatch', { fromId, timeoutMs: 15_000 });
    for (const outbox of [permissionOutbox, elicitationOutbox, harnessOutbox]) {
      expect(entries.some((entry) => entry.fields.eventId === outbox.eventId)).toBe(true);
    }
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

  it('API-NT3: 真实 controller-api 状态迁移下发 statusSeq；重复同信封零新增，缺失 seq 不入站', async () => {
    const watcher = await watchRedis('session:status');
    const seqBefore = (await readSessionStatusSeq(sessionId)) ?? 0;
    try {
      controller.client.emit('acp:session:state', {
        sessionId,
        state: 'running',
        protocolVersion: 1,
      });
      const runningEnvelope = await watcher.waitFor(
        (event) => event.sessionId === sessionId && event.status === 'running' && typeof event.statusSeq === 'number',
        PERMISSION_TIMEOUT_MS,
      );
      expect(runningEnvelope.statusSeq).toBeGreaterThan(seqBefore);
      controller.client.emit('acp:session:state', {
        sessionId,
        state: 'idle',
        protocolVersion: 1,
      });
      const envelope = await watcher.waitFor(
        (event) => event.sessionId === sessionId && event.status === 'idling' && event.promptCompleted === true,
        // 串行全量套件下 Redis 回环与真实 controller-api 迁移排队可能超过 20s，与 PERMISSION_TIMEOUT_MS 对齐
        PERMISSION_TIMEOUT_MS,
      );
      expect(typeof envelope.statusSeq).toBe('number');
      expect(envelope.statusSeq).toBeGreaterThan(seqBefore);
      const seqAfter = await readSessionStatusSeq(sessionId);
      expect(seqAfter).toBeGreaterThan(seqBefore);
      expect(seqAfter).toBe(envelope.statusSeq);

      const eventId = `session:${sessionId}:idling:${envelope.statusSeq}`;
      const outbox = await waitFor(() => findOutbox(eventId), PERMISSION_TIMEOUT_MS);
      expect(outbox.category).toBe('SESSION_COMPLETED');
      expect((outbox.payload as Record<string, any>).data.sessionId).toBe(sessionId);

      // 多副本重复广播同一信封：撞 eventId 唯一索引零新增
      await publishPubSub('session:status', envelope);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(await countOutbox(eventId)).toBe(1);
    } finally {
      await watcher.close();
    }

    // 缺 statusSeq（滚动升级旧信封）：宁漏勿重
    const before = await countOutbox(`session:${sessionId}:disconnected:undefined`);
    await publishPubSub('session:status', { sessionId, status: 'disconnected' });
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await countOutbox(`session:${sessionId}:disconnected:undefined`)).toBe(before);
    expect(await findOutbox(`session:${sessionId}:disconnected:undefined`)).toBeNull();
  }, 60_000);

  it('API-NT5: session.review.requested 入站（MCP review 挂起）', async () => {
    const reviewController = await createFreshController(token);
    const started = await createStartedSession(token, reviewController);
    const reviewSessionId = started.sessionId;
    const reviewMcpToken = String(
      (started.startPayload.mcpEndpoint as { token?: string } | undefined)?.token ?? '',
    );
    const callPromise = callMcpTool(
      reviewController.client,
      reviewSessionId,
      reviewMcpToken,
      'review',
      { files: ['src/a.ts'], summary: '通知入站断言' },
      30_000,
    ).catch(() => null);

    try {
      const connection = await connectDb();
      const review = await waitFor(async () => {
        const doc = await connection.connection.db!.collection('sessionreviews').findOne({
          sessionId: oid(reviewSessionId),
          status: 'PENDING',
        });
        return doc ?? null;
      }, 30_000);
      const reviewId = String(review._id);
      const outbox = await waitFor(() => findOutbox(`review:${reviewId}`), PERMISSION_TIMEOUT_MS);

      expect(outbox).toMatchObject({
        eventId: `review:${reviewId}`,
        eventType: 'session.review.requested',
        category: 'SESSION_REVIEW_REQUESTED',
      });
      const payload = outbox.payload as Record<string, any>;
      expect(String(payload.deepLink)).toContain(`?review=${reviewId}`);
      expect(payload.data.reviewId).toBe(reviewId);
      expect(payload.data.sessionId).toBe(reviewSessionId);

      // 收敛挂起中的 MCP 调用，避免测试悬挂
      await gql(
        `mutation Submit($id: ID!, $input: SubmitSessionReviewInput!) { submitSessionReview(id: $id, input: $input) { id status } }`,
        { id: reviewId, input: { fileReviews: { 'src/a.ts': [] }, comment: 'ok', status: 'approve' } },
        token,
      );
      await callPromise;
    } finally {
      reviewController.client.disconnect();
    }
  }, 60_000);

  it('API-NT4: 真实状态迁移分类矩阵（失败入站 / 主动停止与 removed 不入站）', async () => {
    // ① ended + error：session:command 触发 controller-api 对离线控制器发布 CONTROLLER_OFFLINE
    const failWatcher = await watchRedis('session:status');
    try {
      await publishPubSub('session:command', {
        type: 'acp:resume',
        sessionId,
        controllerId: new mongoose.Types.ObjectId().toString(),
        externalSessionId: 'ext-offline',
      });
      const envelope = await failWatcher.waitFor(
        (event) => event.sessionId === sessionId && event.status === 'ended' && event.error === 'CONTROLLER_OFFLINE',
        20_000,
      );
      expect(typeof envelope.statusSeq).toBe('number');
      const failed = await waitFor(
        () => findOutbox(`session:${sessionId}:ended:${envelope.statusSeq}`),
        PERMISSION_TIMEOUT_MS,
      );
      expect(failed.category).toBe('SESSION_FAILED');
      expect(await readSessionStatusSeq(sessionId)).toBe(envelope.statusSeq);
    } finally {
      await failWatcher.close();
    }

    // ② 主动停止（ended 无 error）→ 不入站
    const stopController = await createFreshController(token);
    const stopSession = await createStartedSession(token, stopController);
    const stopWatcher = await watchRedis('session:status');
    try {
      stopController.client.emit('acp:stopped', {
        sessionId: stopSession.sessionId,
        reason: 'user_close',
      });
      const envelope = await stopWatcher.waitFor(
        (event) => event.sessionId === stopSession.sessionId && event.status === 'ended' && !event.error,
        20_000,
      );
      expect(typeof envelope.statusSeq).toBe('number');
      expect(await findOutbox(`session:${stopSession.sessionId}:ended:${envelope.statusSeq}`)).toBeNull();
    } finally {
      await stopWatcher.close();
      stopController.client.disconnect();
    }

    // ③ 断连（disconnected）→ SESSION_DISCONNECTED
    const dcController = await createFreshController(token);
    const dcSession = await createStartedSession(token, dcController);
    const dcWatcher = await watchRedis('session:status');
    try {
      dcController.client.disconnect();
      const envelope = await dcWatcher.waitFor(
        (event) => event.sessionId === dcSession.sessionId && event.status === 'disconnected',
        20_000,
      );
      expect(typeof envelope.statusSeq).toBe('number');
      const outbox = await waitFor(
        () => findOutbox(`session:${dcSession.sessionId}:disconnected:${envelope.statusSeq}`),
        PERMISSION_TIMEOUT_MS,
      );
      expect(outbox.category).toBe('SESSION_DISCONNECTED');
    } finally {
      await dcWatcher.close();
    }

    // ④ removed（start 超时清理，删前取号）→ 不入站（controller-api start 等待窗口 30s）
    const removedController = await createFreshController(token);
    const pending = await createPendingSession(token, removedController);
    const removedWatcher = await watchRedis('session:status');
    try {
      const envelope = await removedWatcher.waitFor(
        (event) => event.sessionId === pending.sessionId && event.status === 'removed',
        45_000,
      );
      expect(typeof envelope.statusSeq).toBe('number');
      expect(await findOutbox(`session:${pending.sessionId}:removed:${envelope.statusSeq}`)).toBeNull();
    } finally {
      await removedWatcher.close();
      removedController.client.disconnect();
    }
  }, 150_000);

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
      { _id: seeded._id as never },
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
