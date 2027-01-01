import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

const ADMIN_HTTP = (process.env.ADMIN_API_URL || 'http://localhost:10003/graphql').replace(
  /\/graphql\/?$/,
  '',
);
const MONGODB_URI = process.env.MONGODB_URI ?? '';
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? '';
const CREDENTIAL_ENCRYPTION_KEY = process.env.CREDENTIAL_ENCRYPTION_KEY ?? '';
const HAS_ENV = Boolean(MONGODB_URI && INTERNAL_TOKEN && CREDENTIAL_ENCRYPTION_KEY);

interface UpstreamRequest {
  url: string;
  model?: string;
}

let upstream: Server | null = null;
let upstreamBase = '';
const upstreamRequests: UpstreamRequest[] = [];

function encryptCredential(plaintext: string): { iv: string; ciphertext: string; tag: string } {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(
    'aes-256-gcm',
    Buffer.from(CREDENTIAL_ENCRYPTION_KEY, 'hex'),
    iv,
  );
  const ciphertext = cipher.update(plaintext, 'utf8', 'hex') + cipher.final('hex');
  return { iv: iv.toString('hex'), ciphertext, tag: cipher.getAuthTag().toString('hex') };
}

function openAiError(body: unknown): { code?: string; type?: string; message?: string } | undefined {
  return (body as { error?: { code?: string; type?: string; message?: string } }).error;
}

async function startUpstream(): Promise<void> {
  upstream = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let model: string | undefined;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string };
        model = parsed.model;
      } catch {
        model = undefined;
      }
      upstreamRequests.push({ url: req.url ?? '', model });
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'chatcmpl-scope-test',
          object: 'chat.completion',
          created: 0,
          model: model ?? 'test',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', () => resolve()));
  upstreamBase = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
}

function db() {
  return mongoose.connection.db!;
}

async function mintKey(input: {
  ownerType: 'tenant' | 'front_user' | 'admin_user';
  ownerId: string;
  scope?: 'session' | 'cloud_host' | 'account';
  sessionId?: string;
  cloudHostId?: string;
  name: string;
}): Promise<{ secret: string; id: string }> {
  const res = await fetch(`${ADMIN_HTTP}/internal/billing/api-keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${INTERNAL_TOKEN}`,
    },
    body: JSON.stringify(input),
  });
  if (res.status !== 201) {
    throw new Error(`mint key failed: ${res.status} ${await res.text()}`);
  }
  const body = (await res.json()) as { secret: string; apiKey: { id: string } };
  return { secret: body.secret, id: body.apiKey.id };
}

async function fundTenant(tenantId: string): Promise<void> {
  await db()
    .collection('billingaccounts')
    .updateOne(
      { ownerType: 'tenant', ownerId: tenantId },
      { $set: { cashBalance: 1_000_000, status: 'active' } },
      { upsert: true },
    );
}

interface FixtureBase {
  tenantIds: string[];
  workspaceIds: string[];
  providerIds: string[];
  modelIds: string[];
  sessionIds: string[];
  hostIds: string[];
  keyIds: string[];
  ownerIdsForKeys: string[];
}

function newBase(): FixtureBase {
  return {
    tenantIds: [],
    workspaceIds: [],
    providerIds: [],
    modelIds: [],
    sessionIds: [],
    hostIds: [],
    keyIds: [],
    ownerIdsForKeys: [],
  };
}

async function cleanupBase(base: FixtureBase): Promise<void> {
  if (!HAS_ENV) return;
  try {
    const database = db();
    await database.collection('billingapicalls').deleteMany({
      apiKeyId: { $in: base.keyIds.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    await database.collection('billingapikeys').deleteMany({
      _id: { $in: base.keyIds.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    await database.collection('models').deleteMany({
      _id: { $in: base.modelIds.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    await database.collection('providers').deleteMany({
      _id: { $in: base.providerIds.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    await database.collection('workspaces').deleteMany({
      _id: { $in: base.workspaceIds.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    await database.collection('sessions').deleteMany({
      _id: { $in: base.sessionIds.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    await database.collection('cloudhosts').deleteMany({
      _id: { $in: base.hostIds.map((id) => new mongoose.Types.ObjectId(id)) },
    });
    await database.collection('billingaccounts').deleteMany({
      ownerId: { $in: base.ownerIdsForKeys },
    });
  } catch {
    // best effort cleanup
  }
}

async function seedTenantWorkspaces(
  base: FixtureBase,
  prefix: string,
): Promise<{ tenantId: string; globalId: string; w1: string; w2: string }> {
  const now = new Date();
  const tenantId = new mongoose.Types.ObjectId().toString();
  const globalId = new mongoose.Types.ObjectId().toString();
  const w1 = new mongoose.Types.ObjectId().toString();
  const w2 = new mongoose.Types.ObjectId().toString();
  base.tenantIds.push(tenantId);
  base.workspaceIds.push(globalId, w1, w2);
  await db().collection('workspaces').insertMany([
    {
      _id: new mongoose.Types.ObjectId(globalId),
      tenantId: new mongoose.Types.ObjectId(tenantId),
      name: `全局工作区-${prefix}`,
      type: 'global',
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: new mongoose.Types.ObjectId(w1),
      tenantId: new mongoose.Types.ObjectId(tenantId),
      name: `w1-${prefix}`,
      type: 'normal',
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: new mongoose.Types.ObjectId(w2),
      tenantId: new mongoose.Types.ObjectId(tenantId),
      name: `w2-${prefix}`,
      type: 'normal',
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  return { tenantId, globalId, w1, w2 };
}

async function seedProvider(
  base: FixtureBase,
  input: {
    scope: 'user' | 'global';
    tenantId?: string | null;
    workspaceId?: string | null;
    isEnabled?: boolean;
    omitIsEnabled?: boolean;
    name?: string;
  },
): Promise<string> {
  const id = new mongoose.Types.ObjectId();
  const now = new Date();
  base.providerIds.push(id.toString());
  const doc: Record<string, unknown> = {
    _id: id,
    name: input.name ?? `p-${id.toString().slice(-8)}`,
    type: 'OpenAI',
    endpoint: `${upstreamBase}/p/${id.toString()}`,
    credentialType: 'api_key',
    encryptedCredential: encryptCredential('sk-upstream-test'),
    scope: input.scope,
    tenantId:
      input.scope === 'global' || !input.tenantId
        ? null
        : new mongoose.Types.ObjectId(input.tenantId),
    workspaceId:
      input.scope === 'global' || !input.workspaceId
        ? null
        : new mongoose.Types.ObjectId(input.workspaceId),
    createdAt: now,
    updatedAt: now,
  };
  if (!input.omitIsEnabled) doc.isEnabled = input.isEnabled ?? true;
  await db().collection('providers').insertOne(doc);
  return id.toString();
}

function pricingOf(
  kind: 'complete' | 'free' | 'incomplete' | 'missing',
): Record<string, unknown> | null {
  if (kind === 'missing') return null;
  if (kind === 'free') {
    return {
      inputPerMillion: 0,
      cachedInputPerMillion: 0,
      outputPerMillion: 0,
      isBillable: false,
    };
  }
  if (kind === 'incomplete') {
    return {
      inputPerMillion: 0,
      cachedInputPerMillion: 0,
      outputPerMillion: 0,
      isBillable: true,
    };
  }
  return {
    inputPerMillion: 100,
    cachedInputPerMillion: 0,
    outputPerMillion: 100,
    isBillable: true,
  };
}

async function seedGlobalModel(
  base: FixtureBase,
  input: {
    name: string;
    pricing?: 'complete' | 'free' | 'incomplete' | 'missing';
    providerEnabled?: boolean;
    omitProviderEnabled?: boolean;
    sortOrder?: number;
  },
): Promise<{ modelId: string; providerId: string; name: string }> {
  const providerId = await seedProvider(base, {
    scope: 'global',
    isEnabled: input.providerEnabled,
    omitIsEnabled: input.omitProviderEnabled,
    name: `pg-${input.name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
  });
  const modelId = new mongoose.Types.ObjectId();
  base.modelIds.push(modelId.toString());
  const now = new Date();
  await db().collection('models').insertOne({
    _id: modelId,
    providerId: new mongoose.Types.ObjectId(providerId),
    name: input.name,
    isCustom: false,
    isEnabled: true,
    sortOrder: input.sortOrder ?? 0,
    scope: 'global',
    pricing: pricingOf(input.pricing ?? 'complete'),
    tenantId: null,
    workspaceId: null,
    createdAt: now,
    updatedAt: now,
  });
  return { modelId: modelId.toString(), providerId, name: input.name };
}

async function seedUserModel(
  base: FixtureBase,
  input: {
    name: string;
    tenantId: string;
    workspaceId: string;
    providerEnabled?: boolean;
    omitProviderEnabled?: boolean;
    sortOrder?: number;
    createdAt?: Date;
    providerId?: string;
  },
): Promise<{ modelId: string; providerId: string; name: string; providerName: string }> {
  let providerId = input.providerId;
  let providerName: string;
  if (providerId) {
    const doc = await db().collection('providers').findOne({ _id: new mongoose.Types.ObjectId(providerId) });
    providerName = String(doc?.name ?? '');
  } else {
    providerName = `pu-${input.name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    providerId = await seedProvider(base, {
      scope: 'user',
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      isEnabled: input.providerEnabled,
      omitIsEnabled: input.omitProviderEnabled,
      name: providerName,
    });
  }
  const modelId = new mongoose.Types.ObjectId();
  base.modelIds.push(modelId.toString());
  const now = input.createdAt ?? new Date();
  await db().collection('models').insertOne({
    _id: modelId,
    providerId: new mongoose.Types.ObjectId(providerId),
    name: input.name,
    isCustom: true,
    isEnabled: true,
    sortOrder: input.sortOrder ?? 0,
    scope: 'user',
    pricing: null,
    tenantId: new mongoose.Types.ObjectId(input.tenantId),
    workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
    createdAt: now,
    updatedAt: now,
  });
  return { modelId: modelId.toString(), providerId, name: input.name, providerName };
}

async function seedSession(
  base: FixtureBase,
  input: { tenantId: string | null; workspaceId: string | null; userId?: string },
): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  base.sessionIds.push(_id.toString());
  const now = new Date();
  await db().collection('sessions').insertOne({
    _id,
    userId: input.userId ?? new mongoose.Types.ObjectId().toString(),
    tenantId: input.tenantId ? new mongoose.Types.ObjectId(input.tenantId) : null,
    workspaceId: input.workspaceId ? new mongoose.Types.ObjectId(input.workspaceId) : null,
    controllerId: new mongoose.Types.ObjectId(),
    controllerName: 'fake',
    acpServerType: 'opencode',
    status: 'idling',
    endedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  return _id.toString();
}

async function seedCloudHost(
  base: FixtureBase,
  input: { tenantId: string | null; resourceWorkspaceId: string | null; status?: string },
): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  base.hostIds.push(_id.toString());
  const now = new Date();
  await db().collection('cloudhosts').insertOne({
    _id,
    userId: new mongoose.Types.ObjectId(),
    tenantId: input.tenantId ? new mongoose.Types.ObjectId(input.tenantId) : null,
    resourceWorkspaceId: input.resourceWorkspaceId
      ? new mongoose.Types.ObjectId(input.resourceWorkspaceId)
      : null,
    name: `host-${_id.toString().slice(-6)}`,
    harnessKeys: ['opencode'],
    harnessTypes: ['OPENCODE'],
    status: input.status ?? 'RUNNING',
    controllerId: new mongoose.Types.ObjectId(),
    keyId: new mongoose.Types.ObjectId(),
    workspaceId: new mongoose.Types.ObjectId(),
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  return _id.toString();
}

async function mintScopedKeyForSession(
  base: FixtureBase,
  input: { sessionId: string; tenantId: string | null; name: string },
): Promise<string> {
  const minted = await mintKey({
    ownerType: input.tenantId ? 'tenant' : 'admin_user',
    ownerId: input.tenantId ?? 'admin-test',
    scope: 'session',
    sessionId: input.sessionId,
    name: input.name,
  });
  base.keyIds.push(minted.id);
  if (input.tenantId) {
    base.ownerIdsForKeys.push(input.tenantId);
    await fundTenant(input.tenantId);
  }
  return minted.secret;
}

async function mintScopedKeyForCloudHost(
  base: FixtureBase,
  input: { cloudHostId: string; tenantId: string | null; name: string },
): Promise<string> {
  const minted = await mintKey({
    ownerType: input.tenantId ? 'tenant' : 'admin_user',
    ownerId: input.tenantId ?? 'admin-test',
    scope: 'cloud_host',
    cloudHostId: input.cloudHostId,
    name: input.name,
  });
  base.keyIds.push(minted.id);
  if (input.tenantId) {
    base.ownerIdsForKeys.push(input.tenantId);
    await fundTenant(input.tenantId);
  }
  return minted.secret;
}

async function mintAccountKey(
  base: FixtureBase,
  input: { tenantId: string; name: string },
): Promise<string> {
  const minted = await mintKey({
    ownerType: 'tenant',
    ownerId: input.tenantId,
    name: input.name,
  });
  base.keyIds.push(minted.id);
  base.ownerIdsForKeys.push(input.tenantId);
  await fundTenant(input.tenantId);
  return minted.secret;
}

async function listModels(secret: string): Promise<{
  status: number;
  body: { object?: string; data?: Array<{ id: string; object?: string; owned_by?: string }>; error?: { code?: string } };
}> {
  const res = await fetch(`${ADMIN_HTTP}/v1/models`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  return { status: res.status, body: await res.json() };
}

async function chatCompletion(
  secret: string,
  model: string,
): Promise<{ status: number; body: { error?: { code?: string; message?: string }; choices?: unknown[] } }> {
  const res = await fetch(`${ADMIN_HTTP}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }),
  });
  return { status: res.status, body: await res.json() };
}

async function latestBillingCall(modelId: string) {
  return db()
    .collection('billingapicalls')
    .find({ modelId })
    .sort({ startedAt: -1, _id: -1 })
    .limit(1)
    .next();
}

describe('admin-api 模型网关作用域与同名解析（API-GW1~6）', () => {
  beforeAll(async () => {
    if (!HAS_ENV) return;
    await mongoose.connect(MONGODB_URI, {
      tlsAllowInvalidCertificates: true,
      serverSelectionTimeoutMS: 10_000,
    });
    await startUpstream();
  }, 30_000);

  afterAll(async () => {
    if (upstream) await new Promise<void>((resolve) => upstream!.close(() => resolve()));
    if (mongoose.connection.readyState === 1) await mongoose.disconnect();
  });

  it.skipIf(!HAS_ENV)(
    'API-GW1: session Key 作用域隔离与租户全局工作区共享 (需 MONGODB_URI 与 INTERNAL_API_TOKEN 与 CREDENTIAL_ENCRYPTION_KEY)',
    async () => {
      const base = newBase();
      try {
        const stamp = Date.now();
        const t = await seedTenantWorkspaces(base, `gw1a-${stamp}`);
        const u = await seedTenantWorkspaces(base, `gw1u-${stamp}`);
        await seedGlobalModel(base, { name: `gw-global-${stamp}` });
        const gModel = await seedUserModel(base, { name: `gw-g-${stamp}`, tenantId: t.tenantId, workspaceId: t.globalId });
        const w1Model = await seedUserModel(base, { name: `gw-w1-${stamp}`, tenantId: t.tenantId, workspaceId: t.w1 });
        const w2Model = await seedUserModel(base, { name: `gw-w2-${stamp}`, tenantId: t.tenantId, workspaceId: t.w2 });
        await seedUserModel(base, { name: `gw-u-${stamp}`, tenantId: u.tenantId, workspaceId: u.w1 });
        // 同名 global/user：global 优先且不重复
        const shadowSame = await seedUserModel(base, {
          name: `gw-global-${stamp}`,
          tenantId: t.tenantId,
          workspaceId: t.w1,
        });

        const w1Session = await seedSession(base, { tenantId: t.tenantId, workspaceId: t.w1 });
        const w2Session = await seedSession(base, { tenantId: t.tenantId, workspaceId: t.w2 });
        const noWsSession = await seedSession(base, { tenantId: t.tenantId, workspaceId: null });
        const noTenantSession = await seedSession(base, { tenantId: null, workspaceId: null });
        const w1Key = await mintScopedKeyForSession(base, {
          sessionId: w1Session,
          tenantId: t.tenantId,
          name: `gw1-w1-${stamp}`,
        });
        const w2Key = await mintScopedKeyForSession(base, {
          sessionId: w2Session,
          tenantId: t.tenantId,
          name: `gw1-w2-${stamp}`,
        });
        const noWsKey = await mintScopedKeyForSession(base, {
          sessionId: noWsSession,
          tenantId: t.tenantId,
          name: `gw1-nows-${stamp}`,
        });
        const noTenantKey = await mintScopedKeyForSession(base, {
          sessionId: noTenantSession,
          tenantId: null,
          name: `gw1-notenant-${stamp}`,
        });

        const w1List = await listModels(w1Key);
        expect(w1List.status).toBe(200);
        expect(w1List.body.object).toBe('list');
        const w1Data = w1List.body.data ?? [];
        const w1Ids = w1Data.map((m) => m.id);
        expect(w1Ids).toContain(`gw-global-${stamp}`);
        expect(w1Ids).toContain(gModel.name);
        expect(w1Ids).toContain(w1Model.name);
        expect(w1Ids).not.toContain(w2Model.name);
        expect(w1Ids).not.toContain(`gw-u-${stamp}`);
        expect(new Set(w1Ids).size).toBe(w1Ids.length);
        const globalEntry = w1Data.find((m) => m.id === `gw-global-${stamp}`)!;
        expect(globalEntry.owned_by).toBe('Agent Gear');
        const w1Entry = w1Data.find((m) => m.id === w1Model.name)!;
        expect(w1Entry.owned_by).toBe(w1Model.providerName);
        expect(w1Entry.object).toBe('model');

        const w2Data = (await listModels(w2Key)).body.data ?? [];
        const w2Ids = w2Data.map((m) => m.id);
        expect(w2Ids).toContain(gModel.name);
        expect(w2Ids).toContain(w2Model.name);
        expect(w2Ids).not.toContain(w1Model.name);
        expect(w2Ids).not.toContain(`gw-u-${stamp}`);

        for (const key of [noWsKey, noTenantKey]) {
          const data = (await listModels(key)).body.data ?? [];
          const ids = data.map((m) => m.id);
          expect(ids).toContain(`gw-global-${stamp}`);
          expect(ids).not.toContain(gModel.name);
          expect(ids).not.toContain(w1Model.name);
          expect(ids).not.toContain(w2Model.name);
          expect(ids).not.toContain(`gw-u-${stamp}`);
        }
        expect(shadowSame.modelId).toBeTruthy();
      } finally {
        await cleanupBase(base);
      }
    },
  );

  it.skipIf(!HAS_ENV)(
    'API-GW2: cloud_host Key 使用 tenantId+resourceWorkspaceId 推导作用域并与 account 隔离 (需 MONGODB_URI 与 INTERNAL_API_TOKEN 与 CREDENTIAL_ENCRYPTION_KEY)',
    async () => {
      const base = newBase();
      try {
        const stamp = Date.now();
        const t = await seedTenantWorkspaces(base, `gw2-${stamp}`);
        const globalModel = await seedGlobalModel(base, { name: `gw2-global-${stamp}` });
        const freeGlobal = await seedGlobalModel(base, { name: `gw2-global-free-${stamp}`, pricing: 'free' });
        const gModel = await seedUserModel(base, { name: `gw2-g-${stamp}`, tenantId: t.tenantId, workspaceId: t.globalId });
        const w1Model = await seedUserModel(base, { name: `gw2-w1-${stamp}`, tenantId: t.tenantId, workspaceId: t.w1 });
        const w2Model = await seedUserModel(base, { name: `gw2-w2-${stamp}`, tenantId: t.tenantId, workspaceId: t.w2 });

        const hostW1 = await seedCloudHost(base, { tenantId: t.tenantId, resourceWorkspaceId: t.w1 });
        const hostNoWs = await seedCloudHost(base, { tenantId: t.tenantId, resourceWorkspaceId: null });
        const hostNoTenant = await seedCloudHost(base, { tenantId: null, resourceWorkspaceId: null });
        const hostW2 = await seedCloudHost(base, { tenantId: t.tenantId, resourceWorkspaceId: t.w2 });
        const w1Key = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostW1,
          tenantId: t.tenantId,
          name: `gw2-w1-${stamp}`,
        });
        const noWsKey = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostNoWs,
          tenantId: t.tenantId,
          name: `gw2-nows-${stamp}`,
        });
        const noTenantKey = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostNoTenant,
          tenantId: null,
          name: `gw2-notenant-${stamp}`,
        });
        const w2Key = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostW2,
          tenantId: t.tenantId,
          name: `gw2-w2-${stamp}`,
        });
        const accountKey = await mintAccountKey(base, {
          tenantId: t.tenantId,
          name: `gw2-account-${stamp}`,
        });

        const w1Ids = ((await listModels(w1Key)).body.data ?? []).map((m) => m.id);
        expect(w1Ids).toContain(globalModel.name);
        expect(w1Ids).toContain(freeGlobal.name);
        expect(w1Ids).toContain(gModel.name);
        expect(w1Ids).toContain(w1Model.name);
        expect(w1Ids).not.toContain(w2Model.name);

        const w2Ids = ((await listModels(w2Key)).body.data ?? []).map((m) => m.id);
        expect(w2Ids).toContain(globalModel.name);
        expect(w2Ids).toContain(w2Model.name);
        expect(w2Ids).not.toContain(w1Model.name);

        for (const key of [noWsKey, noTenantKey]) {
          const ids = ((await listModels(key)).body.data ?? []).map((m) => m.id);
          expect(ids).toContain(globalModel.name);
          expect(ids).toContain(freeGlobal.name);
          expect(ids).not.toContain(gModel.name);
          expect(ids).not.toContain(w1Model.name);
          expect(ids).not.toContain(w2Model.name);
        }

        const accountIds = ((await listModels(accountKey)).body.data ?? []).map((m) => m.id);
        expect(accountIds).toContain(globalModel.name);
        expect(accountIds).not.toContain(freeGlobal.name);
        expect(accountIds).not.toContain(gModel.name);
        expect(accountIds).not.toContain(w1Model.name);
        expect(accountIds).not.toContain(w2Model.name);
        const nonRunningHost = await seedCloudHost(base, {
          tenantId: t.tenantId,
          resourceWorkspaceId: t.w1,
          status: 'STOPPED',
        });
        const stoppedKey = await mintScopedKeyForCloudHost(base, {
          cloudHostId: nonRunningHost,
          tenantId: t.tenantId,
          name: `gw2-stopped-${stamp}`,
        });
        expect((await listModels(stoppedKey)).status).toBe(401);
      } finally {
        await cleanupBase(base);
      }
    },
  );

  it.skipIf(!HAS_ENV)(
    'API-GW3: /v1/chat/completions 作用域命中和跨工作区同名不串用 (需 MONGODB_URI 与 INTERNAL_API_TOKEN 与 CREDENTIAL_ENCRYPTION_KEY)',
    async () => {
      const base = newBase();
      try {
        const stamp = Date.now();
        const t = await seedTenantWorkspaces(base, `gw3-${stamp}`);
        const globalModel = await seedGlobalModel(base, { name: `gw3-global-${stamp}` });
        const gModel = await seedUserModel(base, { name: `gw3-g-${stamp}`, tenantId: t.tenantId, workspaceId: t.globalId });
        const w1Model = await seedUserModel(base, { name: `gw3-w1-${stamp}`, tenantId: t.tenantId, workspaceId: t.w1 });
        const w2Model = await seedUserModel(base, { name: `gw3-w2-${stamp}`, tenantId: t.tenantId, workspaceId: t.w2 });
        const sameName = `gw3-same-${stamp}`;
        const w1Same = await seedUserModel(base, { name: sameName, tenantId: t.tenantId, workspaceId: t.w1 });
        const w2Same = await seedUserModel(base, { name: sameName, tenantId: t.tenantId, workspaceId: t.w2 });

        const hostW1 = await seedCloudHost(base, { tenantId: t.tenantId, resourceWorkspaceId: t.w1 });
        const hostW2 = await seedCloudHost(base, { tenantId: t.tenantId, resourceWorkspaceId: t.w2 });
        const w1Key = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostW1,
          tenantId: t.tenantId,
          name: `gw3-w1-${stamp}`,
        });
        const w2Key = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostW2,
          tenantId: t.tenantId,
          name: `gw3-w2-${stamp}`,
        });
        const w1Session = await seedSession(base, { tenantId: t.tenantId, workspaceId: t.w1 });
        const w1SessionKey = await mintScopedKeyForSession(base, {
          sessionId: w1Session,
          tenantId: t.tenantId,
          name: `gw3-session-${stamp}`,
        });
        const accountKey = await mintAccountKey(base, {
          tenantId: t.tenantId,
          name: `gw3-account-${stamp}`,
        });

        for (const [key, model, expected] of [
          [w1Key, w1Model.name, w1Model],
          [w1SessionKey, w1Model.name, w1Model],
          [w1Key, gModel.name, gModel],
          [w1Key, globalModel.name, globalModel],
        ] as const) {
          upstreamRequests.length = 0;
          const res = await chatCompletion(key, model);
          expect(res.status).toBe(200);
          const call = await latestBillingCall(expected.modelId);
          expect(call, `billing call for ${model}`).toBeTruthy();
          expect(upstreamRequests.some((r) => r.url.includes(expected.providerId))).toBe(true);
        }

        const denied = await chatCompletion(w1Key, w2Model.name);
        expect(denied.status).toBe(404);
        expect(openAiError(denied.body)?.code).toBe('model_not_found');
        expect(await latestBillingCall(w2Model.modelId)).toBeFalsy();

        upstreamRequests.length = 0;
        const w1SameRes = await chatCompletion(w1Key, sameName);
        expect(w1SameRes.status).toBe(200);
        expect((await latestBillingCall(w1Same.modelId))?.modelId).toBe(w1Same.modelId);
        expect(upstreamRequests.some((r) => r.url.includes(w1Same.providerId))).toBe(true);

        upstreamRequests.length = 0;
        const w2SameRes = await chatCompletion(w2Key, sameName);
        expect(w2SameRes.status).toBe(200);
        expect((await latestBillingCall(w2Same.modelId))?.modelId).toBe(w2Same.modelId);
        expect(upstreamRequests.some((r) => r.url.includes(w2Same.providerId))).toBe(true);
        expect(upstreamRequests.some((r) => r.url.includes(w1Same.providerId))).toBe(false);

        for (const name of [w1Model.name, sameName]) {
          const accountRes = await chatCompletion(accountKey, name);
          expect(accountRes.status).toBe(404);
          expect(openAiError(accountRes.body)?.code).toBe('model_not_found');
          expect(JSON.stringify(accountRes.body)).not.toContain(upstreamBase);
          expect(JSON.stringify(accountRes.body)).not.toContain('sk-upstream');
        }
        expect(upstreamRequests.some((r) => r.url.includes(w2Model.providerId))).toBe(false);
      } finally {
        await cleanupBase(base);
      }
    },
  );

  it.skipIf(!HAS_ENV)(
    'API-GW4: 同名解析 global 不可调用遮蔽 user 不回退；禁用 global 不遮蔽 user；user 首条不可用不回退 (需 MONGODB_URI 与 INTERNAL_API_TOKEN 与 CREDENTIAL_ENCRYPTION_KEY)',
    async () => {
      const base = newBase();
      try {
        const stamp = Date.now();
        const t = await seedTenantWorkspaces(base, `gw4-${stamp}`);
        const hostW1 = await seedCloudHost(base, { tenantId: t.tenantId, resourceWorkspaceId: t.w1 });
        const cloudKey = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostW1,
          tenantId: t.tenantId,
          name: `gw4-cloud-${stamp}`,
        });
        const session = await seedSession(base, { tenantId: t.tenantId, workspaceId: t.w1 });
        const sessionKey = await mintScopedKeyForSession(base, {
          sessionId: session,
          tenantId: t.tenantId,
          name: `gw4-session-${stamp}`,
        });

        const shadowName = `gw4-shadow-${stamp}`;
        const shadowGlobal = await seedGlobalModel(base, { name: shadowName, providerEnabled: false });
        const shadowUser = await seedUserModel(base, { name: shadowName, tenantId: t.tenantId, workspaceId: t.w1 });

        const freeShadowName = `gw4-free-shadow-${stamp}`;
        const freeShadowGlobal = await seedGlobalModel(base, { name: freeShadowName, pricing: 'incomplete' });
        const freeShadowUser = await seedUserModel(base, { name: freeShadowName, tenantId: t.tenantId, workspaceId: t.w1 });

        const offName = `gw4-off-${stamp}`;
        const offGlobal = await seedGlobalModel(base, { name: offName });
        // 禁用 global
        await db().collection('models').updateOne(
          { _id: new mongoose.Types.ObjectId(offGlobal.modelId) },
          { $set: { isEnabled: false } },
        );
        const offUser = await seedUserModel(base, { name: offName, tenantId: t.tenantId, workspaceId: t.w1 });

        const multiName = `gw4-multi-${stamp}`;
        const multiFirst = await seedUserModel(base, {
          name: multiName,
          tenantId: t.tenantId,
          workspaceId: t.w1,
          sortOrder: 0,
          providerEnabled: false,
        });
        const multiSecond = await seedUserModel(base, {
          name: multiName,
          tenantId: t.tenantId,
          workspaceId: t.w1,
          sortOrder: 1,
        });

        const tieName = `gw4-tie-${stamp}`;
        const tieFirst = await seedUserModel(base, {
          name: tieName,
          tenantId: t.tenantId,
          workspaceId: t.w1,
          sortOrder: 0,
          createdAt: new Date('2025-01-01T00:00:00Z'),
        });
        const tieSecond = await seedUserModel(base, {
          name: tieName,
          tenantId: t.tenantId,
          workspaceId: t.w1,
          sortOrder: 0,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        });

        const ids = ((await listModels(cloudKey)).body.data ?? []).map((m) => m.id);
        expect(ids).not.toContain(shadowName);
        expect(ids).not.toContain(freeShadowName);
        expect(ids).toContain(offName);
        expect(ids).not.toContain(multiName);
        expect(ids).toContain(tieName);

        const shadowRes = await chatCompletion(cloudKey, shadowName);
        expect(shadowRes.status).toBe(404);
        expect(openAiError(shadowRes.body)?.code).toBe('model_not_found');
        expect(await latestBillingCall(shadowUser.modelId)).toBeFalsy();
        expect(shadowGlobal.modelId).toBeTruthy();

        const freeShadowRes = await chatCompletion(cloudKey, freeShadowName);
        expect(freeShadowRes.status).toBe(400);
        expect(openAiError(freeShadowRes.body)?.code).toBe('model_not_priced');
        expect(await latestBillingCall(freeShadowUser.modelId)).toBeFalsy();
        expect(freeShadowGlobal.modelId).toBeTruthy();

        upstreamRequests.length = 0;
        expect((await chatCompletion(cloudKey, offName)).status).toBe(200);
        expect((await latestBillingCall(offUser.modelId))?.modelId).toBe(offUser.modelId);
        expect((await chatCompletion(sessionKey, offName)).status).toBe(200);

        const multiRes = await chatCompletion(cloudKey, multiName);
        expect(multiRes.status).toBe(404);
        expect(openAiError(multiRes.body)?.code).toBe('model_not_found');
        expect(await latestBillingCall(multiSecond.modelId)).toBeFalsy();
        expect(multiFirst.modelId).toBeTruthy();

        upstreamRequests.length = 0;
        expect((await chatCompletion(cloudKey, tieName)).status).toBe(200);
        expect((await latestBillingCall(tieFirst.modelId))?.modelId).toBe(tieFirst.modelId);
        expect(await latestBillingCall(tieSecond.modelId)).toBeFalsy();
      } finally {
        await cleanupBase(base);
      }
    },
  );

  it.skipIf(!HAS_ENV)(
    'API-GW5: global 定价与 provider.isEnabled 缺省（!== false）口径在列表与调用一致 (需 MONGODB_URI 与 INTERNAL_API_TOKEN 与 CREDENTIAL_ENCRYPTION_KEY)',
    async () => {
      const base = newBase();
      try {
        const stamp = Date.now();
        const t = await seedTenantWorkspaces(base, `gw5-${stamp}`);
        const hostW1 = await seedCloudHost(base, { tenantId: t.tenantId, resourceWorkspaceId: t.w1 });
        const key = await mintScopedKeyForCloudHost(base, {
          cloudHostId: hostW1,
          tenantId: t.tenantId,
          name: `gw5-${stamp}`,
        });

        const billable = await seedGlobalModel(base, { name: `gw5-billable-${stamp}`, pricing: 'complete' });
        const free = await seedGlobalModel(base, { name: `gw5-free-${stamp}`, pricing: 'free' });
        const missing = await seedGlobalModel(base, { name: `gw5-missing-${stamp}`, pricing: 'missing' });
        const incomplete = await seedGlobalModel(base, { name: `gw5-incomplete-${stamp}`, pricing: 'incomplete' });
        const providerOff = await seedGlobalModel(base, { name: `gw5-provider-off-${stamp}`, providerEnabled: false });
        const providerDefault = await seedGlobalModel(base, {
          name: `gw5-provider-default-${stamp}`,
          omitProviderEnabled: true,
        });
        const userDefault = await seedUserModel(base, {
          name: `gw5-user-default-${stamp}`,
          tenantId: t.tenantId,
          workspaceId: t.w1,
          omitProviderEnabled: true,
        });

        // 安全回归：当前工作区 user 模型绑定其他工作区/其他租户 provider 时不得列出/调用
        const otherTenant = await seedTenantWorkspaces(base, `gw5-other-${stamp}`);
        const crossWsProviderId = await seedProvider(base, {
          scope: 'user',
          tenantId: t.tenantId,
          workspaceId: t.w2,
          name: `gw5-cross-ws-provider-${stamp}`,
        });
        const crossWsModel = await seedUserModel(base, {
          name: `gw5-cross-ws-${stamp}`,
          tenantId: t.tenantId,
          workspaceId: t.w1,
          providerId: crossWsProviderId,
        });
        const crossTenantProviderId = await seedProvider(base, {
          scope: 'user',
          tenantId: otherTenant.tenantId,
          workspaceId: otherTenant.w1,
          name: `gw5-cross-tenant-provider-${stamp}`,
        });
        const crossTenantModel = await seedUserModel(base, {
          name: `gw5-cross-tenant-${stamp}`,
          tenantId: t.tenantId,
          workspaceId: t.w1,
          providerId: crossTenantProviderId,
        });

        const ids = ((await listModels(key)).body.data ?? []).map((m) => m.id);
        for (const callable of [billable, free, providerDefault, userDefault]) {
          expect(ids).toContain(callable.name);
        }
        for (const unavailable of [
          missing,
          incomplete,
          providerOff,
          crossWsModel,
          crossTenantModel,
        ]) {
          expect(ids).not.toContain(unavailable.name);
        }

        for (const cross of [crossWsModel, crossTenantModel]) {
          upstreamRequests.length = 0;
          const res = await chatCompletion(key, cross.name);
          expect(res.status, cross.name).toBe(404);
          expect(openAiError(res.body)?.code).toBe('model_not_found');
          expect(upstreamRequests, cross.name).toHaveLength(0);
          expect(await latestBillingCall(cross.modelId), cross.name).toBeFalsy();
        }

        for (const callable of [billable, free, providerDefault, userDefault]) {
          const res = await chatCompletion(key, callable.name);
          expect(res.status, callable.name).toBe(200);
        }
        for (const unpriced of [missing, incomplete]) {
          const res = await chatCompletion(key, unpriced.name);
          expect(res.status, unpriced.name).toBe(400);
          expect(openAiError(res.body)?.code).toBe('model_not_priced');
        }
        const offRes = await chatCompletion(key, providerOff.name);
        expect(offRes.status).toBe(404);
        expect(openAiError(offRes.body)?.code).toBe('model_not_found');
      } finally {
        await cleanupBase(base);
      }
    },
  );

  it.skipIf(!HAS_ENV)(
    'API-GW6: account Key 列表/调用/401/计费归因零回归 (需 MONGODB_URI 与 INTERNAL_API_TOKEN 与 CREDENTIAL_ENCRYPTION_KEY)',
    async () => {
      const base = newBase();
      try {
        const stamp = Date.now();
        const t = await seedTenantWorkspaces(base, `gw6-${stamp}`);
        const accountKey = await mintAccountKey(base, {
          tenantId: t.tenantId,
          name: `gw6-account-${stamp}`,
        });
        const billable = await seedGlobalModel(base, { name: `gw6-billable-${stamp}`, pricing: 'complete' });
        const free = await seedGlobalModel(base, { name: `gw6-free-${stamp}`, pricing: 'free' });
        const missing = await seedGlobalModel(base, { name: `gw6-missing-${stamp}`, pricing: 'missing' });
        const incomplete = await seedGlobalModel(base, { name: `gw6-incomplete-${stamp}`, pricing: 'incomplete' });
        const providerOff = await seedGlobalModel(base, { name: `gw6-provider-off-${stamp}`, providerEnabled: false });
        const userModel = await seedUserModel(base, { name: `gw6-user-${stamp}`, tenantId: t.tenantId, workspaceId: t.w1 });

        const list = await listModels(accountKey);
        expect(list.status).toBe(200);
        const data = list.body.data ?? [];
        const ids = data.map((m) => m.id);
        expect(ids).toContain(billable.name);
        for (const excluded of [free.name, missing.name, incomplete.name, providerOff.name, userModel.name]) {
          expect(ids).not.toContain(excluded);
        }
        expect(data.every((m) => m.owned_by === 'Agent Gear')).toBe(true);

        const okRes = await chatCompletion(accountKey, billable.name);
        expect(okRes.status).toBe(200);
        await expect
          .poll(async () => Boolean(await latestBillingCall(billable.modelId)), { timeout: 10_000 })
          .toBe(true);
        const call = await latestBillingCall(billable.modelId);
        expect(call?.billable).toBe(true);
        expect(call?.modelName).toBe(billable.name);

        for (const unpriced of [missing, incomplete]) {
          const res = await chatCompletion(accountKey, unpriced.name);
          expect(res.status).toBe(400);
          expect(openAiError(res.body)?.code).toBe('model_not_priced');
        }
        const userRes = await chatCompletion(accountKey, userModel.name);
        expect(userRes.status).toBe(404);
        expect(openAiError(userRes.body)?.code).toBe('model_not_found');

        // 401 回归：结束会话 / 非 RUNNING 云容器
        const endedSession = await seedSession(base, { tenantId: t.tenantId, workspaceId: t.w1 });
        await db().collection('sessions').updateOne(
          { _id: new mongoose.Types.ObjectId(endedSession) },
          { $set: { status: 'ended', endedAt: new Date() } },
        );
        const endedKey = await mintScopedKeyForSession(base, {
          sessionId: endedSession,
          tenantId: t.tenantId,
          name: `gw6-ended-${stamp}`,
        });
        const endedRes = await listModels(endedKey);
        expect(endedRes.status).toBe(401);
        expect(endedRes.body.error?.code).toBe('invalid_api_key');

        const stoppedHost = await seedCloudHost(base, {
          tenantId: t.tenantId,
          resourceWorkspaceId: t.w1,
          status: 'STOPPED',
        });
        const stoppedKey = await mintScopedKeyForCloudHost(base, {
          cloudHostId: stoppedHost,
          tenantId: t.tenantId,
          name: `gw6-stopped-${stamp}`,
        });
        const stoppedRes = await listModels(stoppedKey);
        expect(stoppedRes.status).toBe(401);
        expect(stoppedRes.body.error?.code).toBe('invalid_api_key');
      } finally {
        await cleanupBase(base);
      }
    },
  );
});
