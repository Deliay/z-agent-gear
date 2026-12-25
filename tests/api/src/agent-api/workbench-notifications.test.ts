import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Redis from 'ioredis';
import mongoose from 'mongoose';
import {
  HAS_WORKBENCH_ENV,
  assertWorkbenchEnv,
  createFrontUser,
  createFreshController,
  createStalledWorkgroup,
  createWorkingDirectory,
  findOutbox,
  findPreferences,
  gql,
  getDb,
  listIndexes,
  makePushSubscription,
  oid,
  seedOutbox,
  seedPreferences,
  seedSubscription,
  seedWebhook,
  startPushReceiver,
  startWebhookReceiver,
  verifySignature,
  waitFor,
  wakeWorker,
  type FrontUser,
} from './workbench-support.js';
import {
  createFreshController as createSessionController,
  createStartedSession,
  type FakeController,
} from './session-experience-support.js';
import {
  callMcpTool,
  findTodoByRequestId,
  type PushReceiver,
  type WebhookReceiver,
} from './notification-support.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

vi.setConfig({ testTimeout: 90_000 });

const HAS_VAPID = Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
const WAIT = 45_000;

describe.skipIf(!HAS_WORKBENCH_ENV)('通知 needsYouKey / Web Push / Webhook 兼容（API-WB-28 ~ API-WB-31）', () => {
  let main: FrontUser;
  let controller: FakeController;
  let sessionId = '';
  let mcpToken = '';
  let personalWs = '';
  let redis: Redis;

  beforeAll(async () => {
    assertWorkbenchEnv();
    main = await createFrontUser();
    controller = await createSessionController(main.token);
    const started = await createStartedSession(main.token, controller);
    sessionId = started.sessionId;
    mcpToken = String((started.startPayload.mcpEndpoint as { token?: string } | undefined)?.token ?? '');
    personalWs = String(await personalGlobalWorkspaceId(await getDb(), main.userId));
    redis = new Redis(process.env.REDIS_URL!, {
      ...(process.env.REDIS_URL!.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
      retryStrategy: () => null,
    });
  }, 120_000);

  afterAll(async () => {
    controller?.client?.disconnect();
    await redis?.quit().catch(() => undefined);
  });

  beforeEach(async () => {
    const db = await getDb();
    await db.collection('notificationoutbox').deleteMany({});
    await db.collection('pushsubscriptions').deleteMany({});
    await db.collection('webhookendpoints').deleteMany({});
    await db.collection('notificationpreferences').deleteMany({ userId: oid(main.userId) });
  });

  it('API-WB-28 Outbox data.needsYouKey 生成与 deepLink 不变（权限/问询/Review/工作组；非待办无键）', async () => {
    // 1) 权限 todo
    const permReq = `wb28_perm_${Date.now()}`;
    controller.client.emit('acp:permission', {
      requestId: permReq,
      sessionId,
      toolCall: { toolCallId: 'tc-wb28', title: 'Bash', kind: 'execute', rawInput: { command: 'ls' } },
      options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }],
    });
    const permTodo = await waitFor(() => findTodoByRequestId(main.userId, permReq), WAIT);
    const permOutbox = await waitFor(() => findOutbox(`todo:${String(permTodo._id)}`), WAIT);
    expect(permOutbox.payload.data.needsYouKey).toBe(`permission:${permReq}`);
    expect(permOutbox.payload.deepLink).toContain(`/sessions/${sessionId}#interaction-${permReq}`);
    expect(String(permOutbox.payload.deepLink)).not.toContain('/needs-you');
    expect(permOutbox.payload.category).toBe('PERMISSION_REQUEST');
    expect(permOutbox.payload.eventType).toBe('todo.created');
    expect(permOutbox.payload.data).toMatchObject({
      sessionId,
      todoId: String(permTodo._id),
      interactionId: permReq,
      reviewId: null,
    });

    // 2) 问询 todo
    const elicReq = `wb28_elic_${Date.now()}`;
    controller.client.emit('acp:elicitation', {
      requestId: elicReq,
      sessionId,
      mode: 'form',
      message: '请填写',
      toolCallId: 'tc-elic-wb28',
      requestedSchema: { type: 'object', properties: { name: { type: 'string' } } },
    });
    const elicTodo = await waitFor(() => findTodoByRequestId(main.userId, elicReq), WAIT);
    const elicOutbox = await waitFor(() => findOutbox(`todo:${String(elicTodo._id)}`), WAIT);
    expect(elicOutbox.payload.data.needsYouKey).toBe(`elicitation:${elicReq}`);
    expect(elicOutbox.payload.deepLink).toContain(`/sessions/${sessionId}#interaction-${elicReq}`);
    expect(String(elicOutbox.payload.deepLink)).not.toContain('/needs-you');

    // 3) session.review.requested（真实 MCP review 创建）
    const call = callMcpTool(
      controller.client,
      sessionId,
      mcpToken,
      'review',
      { files: ['src/a.ts'], summary: 'WB28 review' },
      30_000,
    ).catch(() => null);
    const db = await getDb();
    const review = await waitFor(
      async () => (await db.collection('sessionreviews').findOne({ sessionId: oid(sessionId), status: 'PENDING' })) ?? null,
      WAIT,
    );
    const reviewId = String(review._id);
    const reviewOutbox = await waitFor(() => findOutbox(`review:${reviewId}`), WAIT);
    expect(reviewOutbox.payload.data.needsYouKey).toBe(`review:${reviewId}`);
    expect(reviewOutbox.payload.deepLink).toContain(`/sessions/${sessionId}?review=${reviewId}`);
    expect(String(reviewOutbox.payload.deepLink)).not.toContain('/needs-you');
    expect(reviewOutbox.payload.category).toBe('SESSION_REVIEW_REQUESTED');
    await gql(
      `mutation Submit($id: ID!, $input: SubmitSessionReviewInput!) { submitSessionReview(id: $id, input: $input) { id status } }`,
      { id: reviewId, input: { fileReviews: {}, comment: 'ok', status: 'approve' } },
      main.token,
    );
    await call;

    // 4) workgroup.idle.escalated（真实空闲检测器路径：idleActionCount 1→2 触发）
    const wgController = await createFreshController(main, { tag: 'wb28-wg' });
    let wg: Awaited<ReturnType<typeof createStalledWorkgroup>> | null = null;
    try {
      const wd = await createWorkingDirectory(main, wgController.controllerId);
      wg = await createStalledWorkgroup(main, wgController, wd, {
        workspaceId: personalWs,
        name: `WB28 wg ${Date.now().toString(36)}`,
        setStalled: false,
      });
      // 真实空闲检测器跳过 @orchestrator：直写一个普通 MEMBER 成员及其 idling 会话
      const devMemberId = new mongoose.Types.ObjectId();
      const devSessionId = new mongoose.Types.ObjectId();
      await db.collection('workgroupmembers').insertOne({
        _id: devMemberId,
        userId: oid(main.userId),
        tenantId: oid(main.tenantId),
        workgroupId: oid(wg.groupId),
        slug: 'dev',
        kind: 'MEMBER',
        subject: '@dev',
        initialPrompt: 'work',
        state: 'ACTIVE',
        sessionId: devSessionId,
        statusSubject: null,
        statusDescription: null,
        statusUpdatedAt: null,
        idleActionCount: 1,
        idleActionAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);
      await db.collection('sessions').insertOne({
        _id: devSessionId,
        userId: oid(main.userId),
        tenantId: oid(main.tenantId),
        workspaceId: oid(personalWs),
        runtimeKind: 'HOSTED_TOOL_LOOP',
        controllerId: null,
        controllerName: null,
        acpServerType: null,
        status: 'idling',
        statusSeq: 11,
        title: 'WB28 dev session',
        workgroupInstanceId: oid(wg.groupId),
        workgroupMemberId: devMemberId,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as never);
      await db.collection('acpmessages').insertOne({
        sessionId: devSessionId,
        direction: 'input',
        type: 'text',
        content: 'work',
        createdAt: new Date(Date.now() - 5000),
        updatedAt: new Date(Date.now() - 5000),
      } as never);
      await redis.publish(
        'session:status',
        JSON.stringify({
          sessionId: devSessionId.toString(),
          status: 'idling',
          statusSeq: 11,
          promptCompleted: true,
        }),
      );
      const escalation = await waitFor(
        async () => {
          const row = await db.collection('notificationoutbox').findOne({
            'payload.eventType': 'workgroup.idle.escalated',
            'payload.data.workgroupId': wg!.groupId,
          });
          return row ?? null;
        },
        WAIT,
      );
      expect(escalation.payload.data.needsYouKey).toBe(`workgroup:${wg.groupId}:dev`);
      expect(escalation.payload.data.memberSlug).toBe('dev');
      expect(escalation.payload.deepLink.endsWith(`/workgroups/${wg.groupId}`)).toBe(true);
      expect(String(escalation.payload.deepLink)).not.toContain('/needs-you');
      expect(escalation.payload.category).toBe('WORKGROUP_INTERVENTION');
    } finally {
      wgController.disconnect();
    }

    // 5) Harness 登录事件：不写 needsYouKey，deepLink 不变
    // 注：workflow_intervention todo 无外部 API 触发面（由工作流引擎直调 TodoService.createWorkflowInterventionTodo），
    // 其 needsYouKey=null / deepLink=/workflows/:id 口径由 L2 event-publisher.test.ts 与 todo-service.test.ts 覆盖。
    const harnessReq = `wb28_harness_${Date.now()}`;
    controller.client.emit('harness:login:required', {
      requestId: harnessReq,
      serverType: 'kimi_code',
      trigger: 'probe-options',
      url: 'https://login.example/device',
      userCode: 'ABCD-1234',
      expiresInSeconds: 1800,
    });
    const harnessTodo = await waitFor(() => findTodoByRequestId(main.userId, harnessReq), WAIT);
    const harnessOutbox = await waitFor(() => findOutbox(`todo:${String(harnessTodo._id)}`), WAIT);
    expect(harnessOutbox.payload.data.needsYouKey).toBeNull();
    expect(harnessOutbox.payload.category).toBe('HARNESS_LOGIN_REQUEST');
    expect(String(harnessOutbox.payload.deepLink)).not.toContain('/needs-you');

    // 6) 无键状态事件（seedOutbox 对照）
    const statusEventId = `wb28-status-${Date.now()}`;
    const seeded = await seedOutbox({
      userId: main.userId,
      tenantId: main.tenantId,
      workspaceId: personalWs,
      eventId: statusEventId,
      eventType: 'session.status',
      category: 'SESSION_COMPLETED',
    });
    const statusDoc = await findOutbox(statusEventId);
    expect(statusDoc?.payload.data.needsYouKey).toBeUndefined();
    void seeded;

    // 7) Outbox 无新增字段/索引（按集合字段与索引基线核对）
    expect(permOutbox).not.toHaveProperty('needsYouKey');
    const indexes = await listIndexes('notificationoutbox');
    expect(indexes.some((index: any) => JSON.stringify(index.key ?? {}).includes('needsYouKey'))).toBe(false);
  });

  it.skipIf(!HAS_VAPID)('API-WB-29（需 VAPID）Outbox→Worker→Web Push 投递与兼容', async () => {
    const receiver = await startPushReceiver({ status: 201 });
    try {
      const subscriptionId = await seedSubscription({
        userId: main.userId,
        tenantId: main.tenantId,
        endpoint: `${receiver.url}/push/wb29`,
        keys: makePushSubscription(`${receiver.url}/push/wb29`).keys,
      });
      await seedPreferences({
        userId: main.userId,
        tenantId: main.tenantId,
        categories: [
          { category: 'PERMISSION_REQUEST', enabled: true },
          { category: 'SESSION_REVIEW_REQUESTED', enabled: true },
          { category: 'SESSION_COMPLETED', enabled: true },
        ],
      });
      const req = `wb29_perm_${Date.now()}`;
      controller.client.emit('acp:permission', {
        requestId: req,
        sessionId,
        toolCall: { toolCallId: 'tc-wb29', title: 'Bash', kind: 'execute' },
        options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }],
      });
      const todo = await waitFor(() => findTodoByRequestId(main.userId, req), WAIT);
      const outbox = await waitFor(() => findOutbox(`todo:${String(todo._id)}`), WAIT);
      const outboxId = String(outbox._id);
      await wakeWorker(outboxId, String(outbox.eventId));
      await waitFor(async () => {
        const current = await findOutbox(String(outbox.eventId));
        const delivered = current?.deliveries?.some(
          (delivery: any) => delivery.channel === 'WEB_PUSH' && delivery.status === 'DELIVERED',
        );
        return delivered ? current : null;
      }, WAIT);
      const delivered = await findOutbox(String(outbox.eventId));
      expect(delivered?.payload.data.needsYouKey).toBe(`permission:${req}`);
      expect(delivered?.payload.deepLink).toContain(`#interaction-${req}`);
      expect(receiver.requests.length).toBeGreaterThanOrEqual(1);
      expect(receiver.requests.at(-1)!.bodyBytes).toBeGreaterThan(0);

      // 无 needsYouKey 的状态事件对照
      const statusId = `wb29-status-${Date.now()}`;
      const seeded = await seedOutbox({
        userId: main.userId,
        tenantId: main.tenantId,
        workspaceId: personalWs,
        eventId: statusId,
        eventType: 'session.status',
        category: 'SESSION_COMPLETED',
        deliveries: [{ channel: 'WEB_PUSH', targetId: subscriptionId }],
      });
      await wakeWorker(String(seeded._id), statusId);
      await waitFor(async () => {
        const current = await findOutbox(statusId);
        return current?.deliveries?.some(
          (delivery: any) => delivery.channel === 'WEB_PUSH' && delivery.status === 'DELIVERED',
        )
          ? current
          : null;
      }, WAIT);
      expect(receiver.requests.length).toBeGreaterThanOrEqual(2);
    } finally {
      await receiver.close();
    }
  });

  it('API-WB-30 Webhook 出站不携带 needsYouKey、字段/签名不变', async () => {
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    const secret = 'wb30-secret-123';
    try {
      const webhookId = await seedWebhook({
        userId: main.userId,
        tenantId: main.tenantId,
        scope: 'USER',
        url: `${receiver.url}/wb30`,
        secret,
        eventCategories: ['PERMISSION_REQUEST', 'SESSION_COMPLETED'],
      });
      // 带 needsYouKey 的权限 todo 事件（真实入站）
      const req = `wb30_perm_${Date.now()}`;
      controller.client.emit('acp:permission', {
        requestId: req,
        sessionId,
        toolCall: { toolCallId: 'tc-wb30', title: 'Bash', kind: 'execute' },
        options: [{ optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }],
      });
      const todo = await waitFor(() => findTodoByRequestId(main.userId, req), WAIT);
      const outbox = await waitFor(() => findOutbox(`todo:${String(todo._id)}`), WAIT);
      expect(outbox.payload.data.needsYouKey).toBe(`permission:${req}`);
      await wakeWorker(String(outbox._id), String(outbox.eventId));
      await waitFor(() => receiver.requests.length >= 1, WAIT);

      // 无键事件对照（seedOutbox）
      const noKeyId = `wb30-nokey-${Date.now()}`;
      const seeded = await seedOutbox({
        userId: main.userId,
        tenantId: main.tenantId,
        workspaceId: personalWs,
        eventId: noKeyId,
        eventType: 'session.status',
        category: 'SESSION_COMPLETED',
        deliveries: [{ channel: 'WEBHOOK', targetId: webhookId }],
      });
      await wakeWorker(String(seeded._id), noKeyId);
      await waitFor(() => receiver.requests.length >= 2, WAIT);

      const expectedKeys = [
        'eventId', 'eventType', 'category', 'occurredAt', 'tenantId', 'workspaceId',
        'title', 'summary', 'deepLink', 'data',
      ].sort();
      let sawPermission = false;
      for (const record of receiver.requests) {
        const payload = JSON.parse(record.rawBody.toString('utf8')) as Record<string, any>;
        const headers = record.headers;
        expect(headers['x-zag-event']).toBe(payload.eventType);
        expect(headers['x-zag-delivery']).toBe(payload.eventId);
        expect(String(headers['x-zag-signature-256']).startsWith('sha256=')).toBe(true);
        expect(verifySignature(secret, record.rawBody, headers['x-zag-signature-256'])).toBe(true);
        expect(Object.keys(payload).sort()).toEqual(expectedKeys);
        const dataKeys = Object.keys(payload.data).sort();
        for (const key of dataKeys) {
          expect([
            'sessionId', 'todoId', 'interactionId', 'reviewId',
            'automationTriggerId', 'automationRunId',
          ]).toContain(key);
        }
        expect(JSON.stringify(payload)).not.toContain('needsYouKey');
        expect(payload.data).not.toHaveProperty('needsYouKey');
        expect(payload.data).not.toHaveProperty('workspaceId');
        if (payload.eventId === `todo:${String(todo._id)}`) {
          sawPermission = true;
          expect(payload.eventType).toBe('todo.created');
          expect(payload.deepLink).toBe(outbox.payload.deepLink);
          expect(payload.deepLink).not.toContain('/needs-you');
        }
      }
      expect(sawPermission).toBe(true);
    } finally {
      await receiver.close();
    }
  });

  it('API-WB-31 无新增通知类别/事件/偏好项与契约字段，既有事件无键回归', async () => {
    const expectedCategories = [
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
    ].sort();
    const enumRes = await gql<{ __type: { enumValues: Array<{ name: string }> } }>(
      `query IntrospectCategory { __type(name: "NotificationCategory") { enumValues { name } } }`,
      undefined,
      main.token,
    );
    expect(enumRes.__type.enumValues.map((entry) => entry.name).sort()).toEqual(expectedCategories);

    const settings = await gql<{ notificationSettings: Record<string, any> }>(
      `query Settings { notificationSettings { preferences { categories { category enabled } quietHours { enabled startTime endTime timezone } webActiveSuppression { mode delaySeconds } } push { enabled vapidPublicKey } webhooks { id url } } }`,
      undefined,
      main.token,
    );
    expect(settings.notificationSettings.preferences.categories).toHaveLength(10);
    expect(
      settings.notificationSettings.preferences.categories.map((entry: any) => entry.category).sort(),
    ).toEqual(expectedCategories);

    // 更新偏好 10 类不变
    const update = await gql<{ updateNotificationPreferences: any }>(
      `mutation UpdatePrefs($input: NotificationPreferencesInput!) {
        updateNotificationPreferences(input: $input) { categories { category enabled } }
      }`,
      {
        input: {
          categories: expectedCategories.map((category) => ({ category, enabled: true })),
          quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
          webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
        },
      },
      main.token,
    );
    expect(update.updateNotificationPreferences.categories).toHaveLength(10);

    // 注：workflow_intervention todo 无外部 API 触发面，needsYouKey=null 的回归由 L2 event-publisher.test.ts /
    // todo-service.test.ts 覆盖；本 L3 用例覆盖可外部触发的 Harness 登录与偏好/类别契约。
    // Harness 登录（既有事件）无 needsYouKey 且行为不变（独立 controller 避免单飞行登录态干扰）
    const harnessController = await createSessionController(main.token);
    try {
      await createStartedSession(main.token, harnessController);
      const harnessReq = `wb31_harness_${Date.now()}`;
      harnessController.client.emit('harness:login:required', {
        requestId: harnessReq,
        serverType: 'kimi_code',
        trigger: 'probe-options',
        url: 'https://login.example/device',
        userCode: 'WXYZ-5678',
        expiresInSeconds: 1800,
      });
      const todo = await waitFor(() => findTodoByRequestId(main.userId, harnessReq), WAIT);
      const outbox = await waitFor(() => findOutbox(`todo:${String(todo._id)}`), WAIT);
      expect(outbox.payload.data.needsYouKey).toBeNull();
      expect(outbox.payload.category).toBe('HARNESS_LOGIN_REQUEST');
      expect(outbox.payload.eventType).toBe('todo.created');
      expect(String(outbox.payload.deepLink)).not.toContain('/needs-you');
      expect(outbox).not.toHaveProperty('needsYouKey');
    } finally {
      harnessController.client.disconnect();
    }

    // 既有偏好/类别/Outbox 文档无新增字段（needsYouKey 仅 JSON data 内可选键）
    const pref = await findPreferences(main.userId, main.tenantId);
    expect(pref?.categories).toHaveLength(10);
    const outboxIndexes = await listIndexes('notificationoutbox');
    expect(outboxIndexes.length).toBeGreaterThan(0);
    expect(outboxIndexes.some((i: any) => JSON.stringify(i).includes('needsYouKey'))).toBe(false);
  });
});
