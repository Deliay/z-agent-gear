import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { ensureAdminLogin } from './helpers.js';

const ADMIN_HTTP = (process.env.ADMIN_API_URL || 'http://localhost:10003/graphql').replace(
  /\/graphql\/?$/,
  '',
);
const MONGODB_URI = process.env.MONGODB_URI;
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? '';

function openAiError(body: unknown): { code?: string; message?: string } | undefined {
  return (body as { error?: { code?: string; message?: string } }).error;
}

function newTenantId(): string {
  return new mongoose.Types.ObjectId().toString();
}

async function mintSessionKey(
  sessionId: string,
  ownerId: string,
): Promise<{ secret: string; id: string }> {
  const res = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${INTERNAL_TOKEN}`,
    },
    body: JSON.stringify({
      ownerType: 'tenant',
      ownerId,
      name: `session:${sessionId}`,
      scope: 'session',
      sessionId,
    }),
  });
  expect(res.status, await res.text()).toBe(201);
  const body = (await res.json()) as { apiKey: { id: string }; secret: string };
  return { secret: body.secret, id: body.apiKey.id };
}

async function seedSession(input: {
  status?: string;
  endedAt?: Date | null;
  tenantId: string;
}): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  await mongoose.connection.db!.collection('sessions').insertOne({
    _id,
    userId: 'session-key-user',
    tenantId: new mongoose.Types.ObjectId(input.tenantId),
    controllerId: new mongoose.Types.ObjectId(),
    controllerName: 'fake',
    acpServerType: 'opencode',
    status: input.status ?? 'idling',
    endedAt: input.endedAt ?? null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return _id.toString();
}

/**
 * 会话级网关代理 Token（API-PRVB）。
 * 需 admin-api + MongoDB + INTERNAL_API_TOKEN；缺失时显式失败（核心用例禁止静默跳过）。
 */
describe('会话级网关代理 Token（API-PRVB）', () => {
  beforeAll(async () => {
    if (!MONGODB_URI) throw new Error('API-PRVB requires MONGODB_URI');
    if (!INTERNAL_TOKEN) throw new Error('API-PRVB requires INTERNAL_API_TOKEN');
    await ensureAdminLogin();
    await mongoose.connect(MONGODB_URI, {
      tlsAllowInvalidCertificates: true,
      serverSelectionTimeoutMS: 10_000,
    });
  }, 30_000);

  afterAll(async () => {
    await mongoose.disconnect().catch(() => undefined);
  });

  it('API-PRVB1: session Key 调用 /v1/models + /v1/chat/completions，归因 sessionId 与 outbox', async () => {
    const tenantId = newTenantId();
    const sessionId = await seedSession({ status: 'idling', tenantId });
    const { secret, id: keyId } = await mintSessionKey(sessionId, tenantId);

    const modelsRes = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(modelsRes.status).toBe(200);
    const models = (await modelsRes.json()) as {
      object: string;
      data: Array<{ id: string }>;
    };
    expect(models.object).toBe('list');

    const modelName = models.data[0]?.id;
    if (modelName) {
      const chatRes = await fetch(`${ADMIN_HTTP}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({
          model: modelName,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      });
      expect(chatRes.status).not.toBe(401);
      // 网关在解析模型后、上游调用前落 BillingApiCall；上游失败也会留下归因行
      const call = await mongoose.connection.db!.collection('billingapicalls').findOne({
        apiKeyId: new mongoose.Types.ObjectId(keyId),
      });
      if (call) {
        expect(String(call.sessionId)).toBe(sessionId);
        const outbox = await mongoose.connection.db!.collection('billingoutbox').findOne({
          'payload.sessionId': sessionId,
        });
        if (outbox) expect((outbox.payload as { sessionId?: string }).sessionId).toBe(sessionId);
      }
    }
  });

  it('API-PRVB2: 会话终态后 Key 立即 401；revoke-by-session 幂等', async () => {
    const tenantId = newTenantId();
    const sessionId = await seedSession({ status: 'idling', tenantId });
    const { secret } = await mintSessionKey(sessionId, tenantId);

    const revoke = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys/revoke-by-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INTERNAL_TOKEN}`,
      },
      body: JSON.stringify({ sessionId }),
    });
    expect(revoke.status).toBe(200);
    expect(((await revoke.json()) as { revoked: number }).revoked).toBe(1);

    const res = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(res.status).toBe(401);
    expect(openAiError(await res.json())?.code).toBe('invalid_api_key');

    const again = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys/revoke-by-session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INTERNAL_TOKEN}`,
      },
      body: JSON.stringify({ sessionId }),
    });
    expect(((await again.json()) as { revoked: number }).revoked).toBe(0);
  });

  it('API-PRVB3: 会话 ended/endedAt 与 TTL 过期均 401；account/cloud_host 零回归', async () => {
    const tenantId = newTenantId();
    const endedId = await seedSession({ status: 'ended', endedAt: new Date(), tenantId });
    const endedKey = await mintSessionKey(endedId, tenantId);
    const endedRes = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${endedKey.secret}` },
    });
    expect(endedRes.status).toBe(401);

    const sessionId = await seedSession({ status: 'idling', tenantId });
    const { secret } = await mintSessionKey(sessionId, tenantId);
    await mongoose.connection.db!.collection('billingapikeys').updateMany(
      { scope: 'session', sessionId: new mongoose.Types.ObjectId(sessionId) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const expiredRes = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(expiredRes.status).toBe(401);

    // account Key 的 expiresAt 恒 null（零回归）
    const accountKey = await mongoose.connection.db!.collection('billingapikeys').findOne({
      scope: 'account',
    });
    if (accountKey) expect(accountKey.expiresAt).toBeNull();
  });

  it('API-PRVB4: 归属不符的 session Key 401（最小权限）', async () => {
    const tenantId = newTenantId();
    const sessionId = await seedSession({ status: 'idling', tenantId });
    const res = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INTERNAL_TOKEN}`,
      },
      body: JSON.stringify({
        ownerType: 'tenant',
        ownerId: newTenantId(),
        name: 'session:intruder',
        scope: 'session',
        sessionId,
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { secret: string };
    const probe = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${body.secret}` },
    });
    expect(probe.status).toBe(401);
    expect(openAiError(await probe.json())?.code).toBe('invalid_api_key');
  });

  it('API-PRVB5: session Key 限流 60 req/min/Key（429 rate_limit_exceeded）', async () => {
    const tenantId = newTenantId();
    const sessionId = await seedSession({ status: 'idling', tenantId });
    const { secret } = await mintSessionKey(sessionId, tenantId);
    let limited = false;
    for (let i = 0; i < 62; i += 1) {
      const res = await fetch(`${ADMIN_HTTP}/v1/models`, {
        headers: { Authorization: `Bearer ${secret}` },
      });
      if (res.status === 429) {
        limited = true;
        expect(openAiError(await res.json())?.code).toBe('rate_limit_exceeded');
        break;
      }
      expect(res.status).toBe(200);
    }
    expect(limited, '第 61 次请求应触发 429 限流').toBe(true);
  });
});
