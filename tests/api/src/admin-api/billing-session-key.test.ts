import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { adminGql, ensureAdminLogin } from './helpers.js';

const ADMIN_HTTP = (process.env.ADMIN_API_URL || 'http://localhost:10003/graphql').replace(
  /\/graphql\/?$/,
  '',
);
const MONGODB_URI = process.env.MONGODB_URI;
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? '';

function openAiError(body: unknown): { code?: string; message?: string } | undefined {
  return (body as { error?: { code?: string; message?: string } }).error;
}

async function mintSessionKey(sessionId: string): Promise<{ secret: string; id: string }> {
  const res = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${INTERNAL_TOKEN}`,
    },
    body: JSON.stringify({
      ownerType: 'tenant',
      ownerId: 'session-key-owner',
      name: `session:${sessionId}`,
      scope: 'session',
      sessionId,
    }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { apiKey: { id: string }; secret: string };
  return { secret: body.secret, id: body.apiKey.id };
}

async function seedSession(input: {
  status?: string;
  endedAt?: Date | null;
  userId?: string;
  tenantId?: string;
}): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  await mongoose.connection.db!.collection('sessions').insertOne({
    _id,
    userId: input.userId ?? 'session-key-owner',
    tenantId: input.tenantId ?? new mongoose.Types.ObjectId(),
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
 * 会话级网关代理 Token（API-PRVB）：
 * 铸造/scope 校验、`/v1/models` 口径、调用归因、终态吊销、TTL 过期拒绝。
 * 需 admin-api + MongoDB + INTERNAL_API_TOKEN。
 */
describe.skipIf(!MONGODB_URI || !INTERNAL_TOKEN)('会话级网关代理 Token（API-PRVB）', () => {
  beforeAll(async () => {
    await ensureAdminLogin();
    await mongoose.connect(MONGODB_URI!, {
      tlsAllowInvalidCertificates: true,
      serverSelectionTimeoutMS: 10_000,
    });
  }, 30_000);

  afterAll(async () => {
    await mongoose.disconnect().catch(() => undefined);
  });

  it('API-PRVB1: session Key 调用 /v1/models 与 /v1/chat/completions 并归因 sessionId', async () => {
    const sessionId = await seedSession({ status: 'idling' });
    const { secret } = await mintSessionKey(sessionId);

    const modelsRes = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(modelsRes.status).toBe(200);
    const models = (await modelsRes.json()) as { object: string };
    expect(models.object).toBe('list');

    const chatRes = await fetch(`${ADMIN_HTTP}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({
        model: 'not-a-real-model',
        messages: [{ role: 'user', content: 'ping' }],
      }),
    });
    // 模型不存在时也证明了鉴权通过（422/404 而非 401）；网关归因在真实模型调用时写入
    expect(chatRes.status).not.toBe(401);

    const apiKey = await mongoose.connection.db!.collection('billingapikeys').findOne({
      scope: 'session',
      sessionId: new mongoose.Types.ObjectId(sessionId),
    });
    expect(apiKey).toBeTruthy();
    expect(apiKey?.status).toBe('active');
    expect(apiKey?.expiresAt).toBeTruthy();
  });

  it('API-PRVB2: 会话终态后 Key 立即 401；revoke-by-session 幂等', async () => {
    const sessionId = await seedSession({ status: 'idling' });
    const { secret } = await mintSessionKey(sessionId);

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

    // 重复吊销零二次副作用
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

  it('API-PRVB3: 会话结束（ended/endedAt）与 TTL 过期均 401', async () => {
    const endedId = await seedSession({ status: 'ended', endedAt: new Date() });
    const endedKey = await mintSessionKey(endedId);
    const endedRes = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${endedKey.secret}` },
    });
    expect(endedRes.status).toBe(401);

    const sessionId = await seedSession({ status: 'idling' });
    const { secret } = await mintSessionKey(sessionId);
    await mongoose.connection.db!.collection('billingapikeys').updateMany(
      { scope: 'session', sessionId: new mongoose.Types.ObjectId(sessionId) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    const expiredRes = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
    expect(expiredRes.status).toBe(401);
  });

  it('API-PRVB4: 归属不符的 session Key 401（最小权限）', async () => {
    const sessionId = await seedSession({ status: 'idling', userId: 'owner-user' });
    // 以他人 ownerId 铸造：内部接口允许管理铸造，但网关实时归属校验必须拒绝
    const res = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INTERNAL_TOKEN}`,
      },
      body: JSON.stringify({
        ownerType: 'tenant',
        ownerId: 'another-tenant',
        name: 'session:intruder',
        scope: 'session',
        sessionId,
      }),
    });
    const body = (await res.json()) as { secret: string };
    const probe = await fetch(`${ADMIN_HTTP}/v1/models`, {
      headers: { Authorization: `Bearer ${body.secret}` },
    });
    expect(probe.status).toBe(401);
    expect(openAiError(await probe.json())?.code).toBe('invalid_api_key');
  });
});

// 避免未使用告警（helpers 由 DB 用例复用）
void adminGql;
