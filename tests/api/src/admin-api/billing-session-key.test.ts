import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ensureAdminLogin } from './helpers.js';

const ADMIN_HTTP = (process.env.ADMIN_API_URL || 'http://localhost:10003/graphql').replace(
  /\/graphql\/?$/,
  '',
);
const MONGODB_URI = process.env.MONGODB_URI;
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? '';
const CREDENTIAL_ENCRYPTION_KEY = process.env.CREDENTIAL_ENCRYPTION_KEY ?? '';

function encryptCredential(plaintext: string): { iv: string; ciphertext: string; tag: string } {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(CREDENTIAL_ENCRYPTION_KEY, 'hex'), iv);
  const ciphertext = cipher.update(plaintext, 'utf8', 'hex') + cipher.final('hex');
  return {
    iv: iv.toString('hex'),
    ciphertext,
    tag: cipher.getAuthTag().toString('hex'),
  };
}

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
  if (res.status !== 201) throw new Error(`mint session key failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { apiKey: { id: string }; secret: string };
  return { secret: body.secret, id: body.apiKey.id };
}

async function fundTenant(tenantId: string): Promise<void> {
  await mongoose.connection.db!.collection('billingaccounts').updateOne(
    { ownerType: 'tenant', ownerId: tenantId },
    { $set: { cashBalance: 1_000_000, status: 'active' } },
    { upsert: true },
  );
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
  const seededProviderId = new mongoose.Types.ObjectId();
  const seededModelName = `session-key-model-${Date.now()}`;

  beforeAll(async () => {
    if (!MONGODB_URI) throw new Error('API-PRVB requires MONGODB_URI');
    if (!INTERNAL_TOKEN) throw new Error('API-PRVB requires INTERNAL_API_TOKEN');
    if (!CREDENTIAL_ENCRYPTION_KEY) {
      throw new Error('API-PRVB requires CREDENTIAL_ENCRYPTION_KEY');
    }
    await ensureAdminLogin();
    await mongoose.connect(MONGODB_URI, {
      tlsAllowInvalidCertificates: true,
      serverSelectionTimeoutMS: 10_000,
    });
    // F2 夹具：seed 一个 global 启用模型，保证 /v1/models 与计费归因链路可执行
    const now = new Date();
    await mongoose.connection.db!.collection('providers').insertOne({
      _id: seededProviderId,
      name: `session-key-provider-${Date.now()}`,
      type: 'OpenAI',
      endpoint: 'http://127.0.0.1:1',
      credentialType: 'api_key',
      encryptedCredential: encryptCredential('sk-test-upstream-key'),
      isEnabled: true,
      scope: 'global',
      createdAt: now,
      updatedAt: now,
    });
    await mongoose.connection.db!.collection('models').insertOne({
      providerId: seededProviderId,
      name: seededModelName,
      isCustom: false,
      isEnabled: true,
      sortOrder: 0,
      scope: 'global',
      pricing: {
        inputPerMillion: 1,
        cachedInputPerMillion: 0,
        outputPerMillion: 1,
        isBillable: true,
      },
      createdAt: now,
      updatedAt: now,
    });
  }, 30_000);

  afterAll(async () => {
    if (MONGODB_URI && mongoose.connection.readyState === 1) {
      await mongoose.connection.db!.collection('models').deleteOne({ name: seededModelName });
      await mongoose.connection.db!.collection('providers').deleteOne({ _id: seededProviderId });
    }
    await mongoose.disconnect().catch(() => undefined);
  });

  it('API-PRVB1: session Key 调用 /v1/models + /v1/chat/completions，归因 sessionId 与 outbox', async () => {
    const tenantId = newTenantId();
    const sessionId = await seedSession({ status: 'idling', tenantId });
    const { secret, id: keyId } = await mintSessionKey(sessionId, tenantId);
    await fundTenant(tenantId);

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
    expect(modelName, '/v1/models 必须至少返回一个系统启用模型').toBeTruthy();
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
      signal: AbortSignal.timeout(8_000),
    }).catch((error: unknown) => {
      // 上游不可达不应阻断归因断言：网关在调用上游前已落 BillingApiCall
      if ((error as Error)?.name === 'TimeoutError') return new Response(null, { status: 504 });
      throw error;
    });
    expect(chatRes.status).not.toBe(401);

    // 网关在解析模型后、上游调用前落 BillingApiCall；上游失败也会留下归因行
    await vi.waitFor(
      async () => {
        const call = await mongoose.connection.db!.collection('billingapicalls').findOne({
          apiKeyId: new mongoose.Types.ObjectId(keyId),
        });
        expect(call, 'session Key 调用必须落 BillingApiCall 归因行').toBeTruthy();
        expect(String(call!.sessionId)).toBe(sessionId);

        const outbox = await mongoose.connection.db!.collection('billingoutbox').findOne({
          'payload.payload.sessionId': sessionId,
        });
        expect(outbox, '计费 outbox 必须携带 sessionId').toBeTruthy();
        expect(
          (outbox!.payload as { payload?: { sessionId?: string } }).payload?.sessionId,
        ).toBe(sessionId);
      },
      { timeout: 15_000, interval: 500 },
    );
  }, 30_000);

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

    // account Key 的 expiresAt 恒 null（零回归）：显式铸造一个 account Key 校验
    const accountKeyRes = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INTERNAL_TOKEN}`,
      },
      body: JSON.stringify({
        ownerType: 'tenant',
        ownerId: tenantId,
        name: `account:${sessionId}`,
      }),
    });
    if (accountKeyRes.status !== 201) {
      throw new Error(`mint account key failed: ${accountKeyRes.status} ${await accountKeyRes.text()}`);
    }
    const accountKeyBody = (await accountKeyRes.json()) as { apiKey: { id: string } };
    const accountKey = await mongoose.connection.db!.collection('billingapikeys').findOne({
      _id: new mongoose.Types.ObjectId(accountKeyBody.apiKey.id),
    });
    expect(accountKey).toBeTruthy();
    expect(accountKey!.expiresAt).toBeNull();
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
