/**
 * API-NT10~19：Web Push 订阅与 Webhook 通道（api-spec §4.3~4.4）。
 *
 * Webhook 正常路径依赖 Aspire 注入 `WEBHOOK_SSRF_ALLOWLIST=127.0.0.1:18080,127.0.0.1:18081`（D23）；
 * Push 投递用例依赖 `VAPID_*` 注入（未注入时显式 skip 并标注 `(需 VAPID)`）。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

// Webhook/Worker 收敛涉及真实 HTTP + 30s tick 兜底，单用例上限放宽
vi.setConfig({ testTimeout: 60_000 });
import {
  MONGODB_URI,
  REDIS_URL,
  createFrontUser,
  gql,
  seedOutbox,
  seedWebhook,
  seedSubscription,
  findOutbox,
  countOutbox,
  setDue,
  wakeWorker,
  waitFor,
  startWebhookReceiver,
  startPushReceiver,
  makePushSubscription,
  verifySignature,
  connectDb,
  oid,
  createTeamTenantWorkspace,
  gqlWithWorkspace,
  type WebhookReceiver,
  type PushReceiver,
  type TeamTenantWorkspaceFixture,
} from './notification-support.js';

const HAS_ENV = Boolean(MONGODB_URI && REDIS_URL && process.env.INTERNAL_API_TOKEN);
const HAS_VAPID = Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

const SETTINGS = `
  query Settings {
    notificationSettings {
      push { enabled vapidPublicKey subscriptions { id userAgent createdAt lastUsedAt } }
      webhooks { id scope name url enabled secretSet eventCategories }
    }
  }
`;

const REGISTER = `
  mutation Register($input: RegisterPushSubscriptionInput!) {
    registerPushSubscription(input: $input) { id createdAt }
  }
`;

const UNREGISTER = `
  mutation Unregister($endpoint: String!) { unregisterPushSubscription(endpoint: $endpoint) }
`;

const CREATE_WEBHOOK = `
  mutation Create($input: CreateWebhookEndpointInput!) {
    createWebhookEndpoint(input: $input) { id scope name url enabled secretSet eventCategories }
  }
`;

const TEST_WEBHOOK = `
  mutation Test($id: ID!) { testWebhookEndpoint(id: $id) { success statusCode error durationMs } }
`;

const DELETE_WEBHOOK = `mutation Delete($id: ID!) { deleteWebhookEndpoint(id: $id) }`;

async function expectGraphQLError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toMatchObject({ extensions: { code } });
}

describe.skipIf(!HAS_ENV)('Web Push 与 Webhook 通道（API-NT10~19）', () => {
  let token: string;
  let userId: string;
  let tenantId: string;
  let otherToken: string;
  let team: TeamTenantWorkspaceFixture;

  beforeAll(async () => {
    const user = await createFrontUser();
    token = user.token;
    userId = user.userId;
    tenantId = user.tenantId;
    const other = await createFrontUser();
    otherToken = other.token;
    team = await createTeamTenantWorkspace({ adminUserId: userId, memberUserId: other.userId });
  }, 90_000);

  beforeEach(async () => {
    const connection = await connectDb();
    const database = connection.connection.db!;
    await database.collection('notificationoutbox').deleteMany({});
    await database.collection('pushsubscriptions').deleteMany({});
    await database.collection('webhookendpoints').deleteMany({});
  });

  it('API-NT10: 推送状态与订阅注册幂等（endpoint 恰一条）', async () => {
    const receiver = await startPushReceiver({ status: 201 });
    try {
      const subscription = makePushSubscription(`${receiver.url}/push/1`);
      const first = await gql<{ registerPushSubscription: { id: string; createdAt: string } }>(
        REGISTER,
        { input: subscription },
        token,
      );
      const second = await gql<{ registerPushSubscription: { id: string; createdAt: string } }>(
        REGISTER,
        { input: subscription },
        token,
      );
      expect(second.registerPushSubscription.id).toBe(first.registerPushSubscription.id);
      expect(second.registerPushSubscription.createdAt).toBe(first.registerPushSubscription.createdAt);

      const settings = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, token);
      expect(settings.notificationSettings.push.enabled).toBe(true);
      const connection = await connectDb();
      const count = await connection.connection.db!.collection('pushsubscriptions').countDocuments({
        endpoint: subscription.endpoint,
      });
      expect(count).toBe(1);
      await gql(UNREGISTER, { endpoint: subscription.endpoint }, token);
    } finally {
      await receiver.close();
    }
  });

  it('API-NT11: 跨账号 endpoint 归属迁移（无 E11000），原用户注销 no-op', async () => {
    const receiver = await startPushReceiver({ status: 201 });
    try {
      const endpoint = `${receiver.url}/push/migrate`;
      const subscription = makePushSubscription(endpoint);
      await gql(REGISTER, { input: subscription }, token);

      const userB = await createFrontUser();
      await gql(REGISTER, { input: subscription }, userB.token);

      const connection = await connectDb();
      const doc = await connection.connection.db!.collection('pushsubscriptions').findOne({ endpoint });
      expect(String(doc?.userId)).toBe(userB.userId);
      expect(await countOutbox('never-matches')).toBe(0);
      const result = await gql<{ unregisterPushSubscription: boolean }>(UNREGISTER, { endpoint }, token);
      expect(result.unregisterPushSubscription).toBe(true);
      expect(await connection.connection.db!.collection('pushsubscriptions').countDocuments({ endpoint })).toBe(1);
    } finally {
      await receiver.close();
    }
  });

  it.skipIf(!HAS_VAPID)('API-NT12: 推送投递成功（真实加密链路，headers/TTL/urgency）', async () => {
    const receiver = await startPushReceiver({ status: 201 });
    const subscription = makePushSubscription(`${receiver.url}/push/12`);
    try {
      await gql(REGISTER, { input: subscription }, token);
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:push-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, String(seeded.eventId));

      await waitFor(async () => (receiver.requests.length > 0 ? receiver.requests[0] : null), 60_000);
      const request = receiver.requests[0]!;
      expect(request.headers['authorization']).toBeTruthy();
      expect(request.headers['content-encoding']).toMatch(/aes128gcm|aesgcm/);
      expect(request.headers['ttl']).toBeTruthy();
      expect(String(request.headers['urgency'])).toBe('high');
      expect(request.bodyBytes).toBeGreaterThan(0);
      expect(request.bodyBytes).toBeLessThanOrEqual(4096);

      const doc = await waitFor(async () => {
        const outbox = await findOutbox(String(seeded.eventId));
        return outbox?.deliveries?.[0]?.status === 'DELIVERED' ? outbox : null;
      }, 60_000);
      expect(doc.status).toBe('DELIVERED');
      await gql(UNREGISTER, { endpoint: subscription.endpoint }, token);
    } finally {
      await receiver.close();
    }
  });

  it.skipIf(!HAS_VAPID)('API-NT13: 410 失效订阅静默清理（SKIPPED、不重试）', async () => {
    const receiver = await startPushReceiver({ status: 410 });
    const subscription = makePushSubscription(`${receiver.url}/push/13`);
    try {
      await gql(REGISTER, { input: subscription }, token);
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:push410-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, String(seeded.eventId));

      const doc = await waitFor(async () => {
        const outbox = await findOutbox(String(seeded.eventId));
        return outbox?.deliveries?.[0]?.status === 'SKIPPED' ? outbox : null;
      }, 60_000);
      expect(doc.deliveries[0]).toMatchObject({ status: 'SKIPPED', lastError: 'subscription-gone', attempts: 1 });
      const connection = await connectDb();
      expect(await connection.connection.db!.collection('pushsubscriptions').countDocuments({ endpoint: subscription.endpoint })).toBe(0);
      expect(receiver.requests.length).toBe(1);
    } finally {
      await receiver.close();
    }
  });

  it('API-NT14: Webhook 签名/头/脱敏载荷（原始字节验签）', async () => {
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    const secret = 'webhook-secret-14';
    try {
      const endpoint = await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/hook14`,
        secret,
        eventCategories: ['PERMISSION_REQUEST'],
      });
      const payload = {
        eventId: `todo:wh14-${Date.now()}`,
        eventType: 'todo.created',
        category: 'PERMISSION_REQUEST',
        occurredAt: new Date().toISOString(),
        tenantId,
        workspaceId: null,
        userId,
        title: '权限审批待处理',
        summary: '会话「S」请求调用 Bash 的执行权限',
        deepLink: 'http://localhost:5173/sessions/s1#interaction-r1',
        data: { sessionId: 's1', todoId: null, interactionId: 'r1', reviewId: null },
      };
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: payload.eventId,
        category: 'PERMISSION_REQUEST',
        payload,
        deliveries: [{ channel: 'WEBHOOK', targetId: endpoint }],
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, payload.eventId);

      const request = await waitFor(async () => receiver.requests[0] ?? null, 60_000);
      expect(request.headers['x-zag-event']).toBe('todo.created');
      expect(request.headers['x-zag-delivery']).toBe(payload.eventId);
      expect(request.headers['content-type']).toContain('application/json');
      expect(request.headers['user-agent']).toBe('zag-notification/1');
      expect(verifySignature(secret, request.rawBody, request.headers['x-zag-signature-256'])).toBe(true);

      const body = JSON.parse(request.rawBody.toString('utf8')) as Record<string, any>;
      expect(body.data).toEqual({ sessionId: 's1', todoId: null, interactionId: 'r1', reviewId: null });
      expect(JSON.stringify(body)).not.toMatch(/"code"|"diff"|"content"|"secret"|"messages"/);
      expect(String(body.summary).length).toBeLessThanOrEqual(200);

      const doc = await waitFor(async () => {
        const outbox = await findOutbox(payload.eventId);
        return outbox?.deliveries?.[0]?.status === 'DELIVERED' ? outbox : null;
      }, 60_000);
      expect(doc.status).toBe('DELIVERED');
    } finally {
      await receiver.close();
    }
  });

  it('API-NT15: 410 → 自动停用端点且不再投递', async () => {
    const receiver = await startWebhookReceiver({ port: 18080, status: 410 });
    try {
      const endpoint = await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/hook15`,
        eventCategories: ['PERMISSION_REQUEST'],
      });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:wh410-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [{ channel: 'WEBHOOK', targetId: endpoint }],
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, String(seeded.eventId));

      const doc = await waitFor(async () => {
        const outbox = await findOutbox(String(seeded.eventId));
        return outbox?.deliveries?.[0]?.status === 'SKIPPED' ? outbox : null;
      }, 60_000);
      expect(doc.deliveries[0]).toMatchObject({ status: 'SKIPPED', lastError: 'endpoint-gone' });

      const connection = await connectDb();
      const endpointDoc = await connection.connection.db!.collection('webhookendpoints').findOne({ _id: oid(endpoint) });
      expect(endpointDoc?.enabled).toBe(false);
      expect(receiver.requests.length).toBe(1);
    } finally {
      await receiver.close();
    }
  });

  it('API-NT16: SSRF 拦截（写入期）+ 精确白名单放行 + 发送期拦截', async () => {
    const forbidden = [
      'http://127.0.0.1/p',
      'http://127.0.0.1:18099/p',
      'http://localhost/p',
      'http://10.0.0.1/p',
      'http://169.254.169.254/latest',
      'http://[::1]/p',
      'http://[::ffff:127.0.0.1]/p',
      'http://[::ffff:a00:1]/p',
      'http://[::ffff:a9fe:a9fe]/latest',
      'http://[::ffff:c0a8:101]/p',
      'http://[::127.0.0.1]/p',
      'http://[64:ff9b::7f00:1]/p',
      'http://user:pass@example.com/p',
      'ftp://example.com/p',
    ];
    for (const url of forbidden) {
      await expectGraphQLError(
        gql(CREATE_WEBHOOK, {
          input: { scope: 'USER', name: 'bad', url, secret: 'secret-16', eventCategories: ['PERMISSION_REQUEST'] },
        }, token),
        'WEBHOOK_URL_FORBIDDEN',
      );
    }

    // 对照组：命中 WEBHOOK_SSRF_ALLOWLIST 的精确 host:port 放行
    const allowed = await gql<{ createWebhookEndpoint: { id: string } }>(
      CREATE_WEBHOOK,
      {
        input: {
          scope: 'USER',
          name: 'allowed',
          url: 'http://127.0.0.1:18080/allowed',
          secret: 'secret-16',
          eventCategories: ['PERMISSION_REQUEST'],
        },
      },
      token,
    );
    expect(allowed.createWebhookEndpoint.id).toBeTruthy();

    // 发送期复检：seed 直写私网地址（绕过写入校验）→ testWebhookEndpoint 失败且不发起连接
    const malicious = await seedWebhook({ userId, tenantId, url: 'http://10.0.0.1/p' });
    const result = await gql<{ testWebhookEndpoint: Record<string, any> }>(TEST_WEBHOOK, { id: malicious }, token);
    expect(result.testWebhookEndpoint.success).toBe(false);
    expect(result.testWebhookEndpoint.error).toBeTruthy();
    expect(result.testWebhookEndpoint.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('API-NT17: 3xx 不跟随 → FAILED', async () => {
    const redirectTarget = await startWebhookReceiver({ port: 18081, status: 200 });
    const receiver = await startWebhookReceiver({ port: 18080, status: 302, redirectTo: `${redirectTarget.url}/redirected` });
    try {
      const endpoint = await seedWebhook({
        userId,
        tenantId,
        url: `${receiver.url}/hook17`,
        eventCategories: ['PERMISSION_REQUEST'],
      });
      const seeded = await seedOutbox({
        userId,
        tenantId,
        eventId: `todo:redir-${Date.now()}`,
        category: 'PERMISSION_REQUEST',
        deliveries: [{ channel: 'WEBHOOK', targetId: endpoint }],
      });
      const outboxId = String(seeded._id);
      await wakeWorker(outboxId, String(seeded.eventId));

      const doc = await waitFor(async () => {
        const outbox = await findOutbox(String(seeded.eventId));
        return outbox?.deliveries?.[0]?.status === 'FAILED' ? outbox : null;
      }, 60_000);
      expect(doc.deliveries[0].lastError).toBeTruthy();
      expect(receiver.requests.length).toBe(1);
      expect(redirectTarget.requests.length).toBe(0);
    } finally {
      await receiver.close();
      await redirectTarget.close();
    }
  });

  it('API-NT18: 测试事件结果（200 / 500 / 超时）', async () => {
    const ok = await startWebhookReceiver({ port: 18080, status: 200 });
    let endpointId = '';
    try {
      const created = await gql<{ createWebhookEndpoint: { id: string } }>(CREATE_WEBHOOK, {
        input: {
          scope: 'USER',
          name: 'test-ok',
          url: `${ok.url}/test-ok`,
          secret: 'secret-18',
          eventCategories: ['PERMISSION_REQUEST'],
        },
      }, token);
      endpointId = created.createWebhookEndpoint.id;
      const success = await gql<{ testWebhookEndpoint: Record<string, any> }>(TEST_WEBHOOK, { id: endpointId }, token);
      expect(success.testWebhookEndpoint).toMatchObject({ success: true, statusCode: 200 });
      expect(success.testWebhookEndpoint.durationMs).toBeGreaterThanOrEqual(0);

      ok.setStatus(500);
      const failure = await gql<{ testWebhookEndpoint: Record<string, any> }>(TEST_WEBHOOK, { id: endpointId }, token);
      expect(failure.testWebhookEndpoint).toMatchObject({ success: false, statusCode: 500 });
      expect(failure.testWebhookEndpoint.error).toBeTruthy();

      ok.setDelay(11_000);
      const timeout = await gql<{ testWebhookEndpoint: Record<string, any> }>(TEST_WEBHOOK, { id: endpointId }, token);
      expect(timeout.testWebhookEndpoint.success).toBe(false);
      expect(timeout.testWebhookEndpoint.error).toContain('TIMEOUT');
      expect(timeout.testWebhookEndpoint.durationMs).toBeGreaterThanOrEqual(8_000);
    } finally {
      await gql(DELETE_WEBHOOK, { id: endpointId }, token).catch(() => undefined);
      await ok.close();
    }
  }, 60_000);

  it('API-NT19: 工作区级 Webhook 可见性 / 全局只读拒写 / 他人上下文不可见', async () => {
    const receiver = await startWebhookReceiver({ port: 18080, status: 200 });
    try {
      // A 在团队普通工作区创建 WORKSPACE 级端点
      const created = await gqlWithWorkspace<{ createWebhookEndpoint: { id: string; scope: string } }>(
        CREATE_WEBHOOK,
        {
          input: {
            scope: 'WORKSPACE',
            name: 'team-hook',
            url: `${receiver.url}/team`,
            secret: 'secret-19',
            eventCategories: ['PERMISSION_REQUEST'],
          },
        },
        token,
        team.normalWorkspaceId,
      );
      expect(created.createWebhookEndpoint.scope).toBe('WORKSPACE');

      // 同工作区成员 B 可见
      const memberView = await gqlWithWorkspace<{ notificationSettings: Record<string, any> }>(
        SETTINGS,
        undefined,
        otherToken,
        team.normalWorkspaceId,
      );
      expect(memberView.notificationSettings.webhooks.map((entry: any) => entry.id)).toContain(
        created.createWebhookEndpoint.id,
      );

      // B 在个人上下文不可见（他人工作区端点不泄露存在性）
      const personalView = await gql<{ notificationSettings: Record<string, any> }>(SETTINGS, undefined, otherToken);
      expect(personalView.notificationSettings.webhooks).toEqual([]);
      await expectGraphQLError(
        gqlWithWorkspace(
          `mutation Update($id: ID!, $input: UpdateWebhookEndpointInput!) { updateWebhookEndpoint(id: $id, input: $input) { id } }`,
          { id: created.createWebhookEndpoint.id, input: { name: 'hacked' } },
          otherToken,
          team.globalWorkspaceId,
        ),
        'WEBHOOK_ENDPOINT_NOT_FOUND',
      );

      // 团队全局工作区的 developer 只读 → 创建 WORKSPACE 级被拒
      await expectGraphQLError(
        gqlWithWorkspace(
          CREATE_WEBHOOK,
          {
            input: {
              scope: 'WORKSPACE',
              name: 'readonly-hook',
              url: `${receiver.url}/readonly`,
              secret: 'secret-19',
              eventCategories: ['PERMISSION_REQUEST'],
            },
          },
          otherToken,
          team.globalWorkspaceId,
        ),
        'WEBHOOK_WRITE_FORBIDDEN',
      );

      // USER 级端点仍按创建者隔离
      const privateHook = await gql<{ createWebhookEndpoint: { id: string } }>(CREATE_WEBHOOK, {
        input: {
          scope: 'USER',
          name: 'private',
          url: `${receiver.url}/private`,
          secret: 'secret-19',
          eventCategories: ['PERMISSION_REQUEST'],
        },
      }, token);
      await expectGraphQLError(
        gql(
          `mutation Update($id: ID!, $input: UpdateWebhookEndpointInput!) { updateWebhookEndpoint(id: $id, input: $input) { id } }`,
          { id: privateHook.createWebhookEndpoint.id, input: { name: 'hacked' } },
          otherToken,
        ),
        'WEBHOOK_ENDPOINT_NOT_FOUND',
      );
    } finally {
      await receiver.close();
    }
  });
});
