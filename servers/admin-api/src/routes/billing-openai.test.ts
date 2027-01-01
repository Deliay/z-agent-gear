import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import { Model } from '../models/model.js';
import { Provider } from '../models/provider.js';
import { BillingApiCall } from '../models/billing-api-call.js';
import { BillingAccount } from '../models/billing-account.js';
import { accountService } from '../services/billing/account-service.js';
import { apiKeyService } from '../services/billing/api-key-service.js';
import { paymentService } from '../services/billing/payment.js';
import { encrypt } from '../services/crypto.js';
import {
  applyAnthropicUsage,
  createBillingOpenAiRouter,
  estimateCost,
  estimatePromptTextTokens,
  estimateRequestTokens,
  finalizeCost,
  resolveUsageFallback,
} from './billing-openai.js';
import { tokenCostCents } from '../services/billing/money.js';
import { splitAbortedInput } from '../services/billing/usage-split.js';
import { createTestLogger } from '../observability/testing.js';
import { connectTestDb, clearTestDb, disconnectTestDb } from '../services/billing/testing/mongo.js';
import type { BillingEventMessage } from '../services/billing/mq/publisher.js';

/** 静音 logger（无断言路径注入）。 */
const silentLogger = createTestLogger('billing-gateway').logger;

interface PublisherMock {
  enqueue: ReturnType<typeof vi.fn>;
  events: BillingEventMessage[];
}

let upstream: Server;
let upstreamUrl = '';
let upstreamMode: 'complete' | 'hang' | 'delay' = 'complete';
let upstreamHeaders: Record<string, string | string[] | undefined> = {};
let gateway: Server;
let gatewayUrl = '';
let apiKeySecret = '';
let publisher: PublisherMock;
let defaultTenantId = '';
let defaultGlobalWorkspaceId = '';
let defaultWorkspaceId = '';

async function seedDefaultWorkspaces(): Promise<void> {
  defaultTenantId = new mongoose.Types.ObjectId().toString();
  defaultGlobalWorkspaceId = new mongoose.Types.ObjectId().toString();
  defaultWorkspaceId = new mongoose.Types.ObjectId().toString();
  const now = new Date();
  await mongoose.connection.db!.collection('workspaces').insertMany([
    {
      _id: new mongoose.Types.ObjectId(defaultGlobalWorkspaceId),
      tenantId: new mongoose.Types.ObjectId(defaultTenantId),
      name: '全局工作区',
      type: 'global',
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: new mongoose.Types.ObjectId(defaultWorkspaceId),
      tenantId: new mongoose.Types.ObjectId(defaultTenantId),
      name: 'default-workspace',
      type: 'normal',
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
  ]);
}

function startUpstream(): Promise<void> {
  return new Promise((resolve) => {
    upstream = createServer((req, res) => {
      upstreamHeaders = req.headers;
      if (upstreamMode === 'hang') return; // 保持连接不响应，供客户端中断测试
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        // 可控延迟：供「进行中请求不因后续禁用中断」用例
        setTimeout(
          () => {
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                id: 'chatcmpl-test',
                object: 'chat.completion',
                created: 0,
                model: 'test-model',
                choices: [
                  { index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' },
                ],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
              }),
            );
          },
          upstreamMode === 'delay' ? 300 : 0,
        );
      });
    });
    upstream.listen(0, '127.0.0.1', () => {
      upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
      resolve();
    });
  });
}

async function seedProviderAndModel(): Promise<void> {
  const provider = await Provider.create({
    name: `p-${Date.now()}`,
    type: 'OpenAI',
    endpoint: upstreamUrl,
    encryptedCredential: encrypt('sk-test'),
    isEnabled: true,
    scope: 'global',
  });
  await Model.create({
    providerId: provider._id,
    name: 'test-model',
    isEnabled: true,
    scope: 'global',
    pricing: {
      inputPerMillion: 100,
      cachedInputPerMillion: 0,
      outputPerMillion: 100,
      isBillable: true,
    },
  });
}

async function seedAccountWithKey(): Promise<string> {
  const account = await accountService.getOrCreate(
    'front_user',
    new mongoose.Types.ObjectId().toString(),
    'gateway-user',
  );
  await paymentService.recharge({
    accountId: account.id,
    amountCents: 1_000_000,
    idempotentKey: `seed:${account.id}`,
    bizId: `seed:${account.id}`,
  });
  const created = await apiKeyService.create({
    accountId: account.id,
    ownerType: 'front_user',
    ownerId: 'gateway-user',
    name: 'k',
  });
  return created.secret;
}

/** 只读模型口径：cloudhosts 由 agent-api 写入，网关测试用原生集合插入。 */
async function seedCloudHost(input: {
  status?: string;
  userId?: string;
  tenantId?: string | null;
  resourceWorkspaceId?: string | null;
} = {}): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  const tenantId = input.tenantId === undefined ? defaultTenantId : input.tenantId;
  const resourceWorkspaceId =
    input.resourceWorkspaceId === undefined ? defaultWorkspaceId : input.resourceWorkspaceId;
  await mongoose.connection.db!.collection('cloudhosts').insertOne({
    _id,
    userId: input.userId ?? new mongoose.Types.ObjectId().toString(),
    tenantId: tenantId ? new mongoose.Types.ObjectId(tenantId) : null,
    resourceWorkspaceId: resourceWorkspaceId ? new mongoose.Types.ObjectId(resourceWorkspaceId) : null,
    controllerId: new mongoose.Types.ObjectId(),
    status: input.status ?? 'RUNNING',
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return _id.toString();
}

async function seedWorkspace(input: {
  tenantId?: string;
  type: 'normal' | 'global';
  name: string;
}): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  await mongoose.connection.db!.collection('workspaces').insertOne({
    _id,
    tenantId: new mongoose.Types.ObjectId(input.tenantId ?? defaultTenantId),
    name: input.name,
    type: input.type,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return _id.toString();
}

/** 云电脑运行专用 Key：账号需有余额（系统模型仍走预扣费检查）。 */
async function seedCloudHostKey(cloudHostId?: string): Promise<{ secret: string; cloudHostId: string }> {
  const userId = new mongoose.Types.ObjectId().toString();
  const hostId = cloudHostId ?? (await seedCloudHost({ userId }));
  if (cloudHostId) {
    await mongoose.connection.db!.collection('cloudhosts').updateOne(
      { _id: new mongoose.Types.ObjectId(cloudHostId) },
      { $set: { userId: new mongoose.Types.ObjectId(userId) } },
    );
  }
  const account = await accountService.getOrCreate(
    'front_user',
    userId,
    'cloud-host-user',
  );
  await paymentService.recharge({
    accountId: account.id,
    amountCents: 1_000_000,
    idempotentKey: `seed-host:${account.id}`,
    bizId: `seed-host:${account.id}`,
  });
  const created = await apiKeyService.createCloudHostScopedKey({
    accountId: account.id,
    ownerType: 'front_user',
    ownerId: userId,
    name: 'host-key',
    cloudHostId: hostId,
  });
  return { secret: created.secret, cloudHostId: hostId };
}

/** 用户自定义模型（scope=user，无定价）。每次使用独立 provider 避免 (providerId,name) 唯一冲突。 */
async function seedCustomModel(
  name: string,
  options: {
    isEnabled?: boolean;
    sortOrder?: number;
    providerEnabled?: boolean;
    tenantId?: string;
    workspaceId?: string;
  } = {},
): Promise<{ providerId: string; modelId: string }> {
  const tenantId = options.tenantId ?? defaultTenantId;
  const workspaceId = options.workspaceId ?? defaultWorkspaceId;
  const provider = await Provider.create({
    name: `p-user-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    type: 'OpenAI',
    endpoint: upstreamUrl,
    encryptedCredential: encrypt('sk-test'),
    isEnabled: options.providerEnabled ?? true,
    scope: 'user',
    tenantId,
    workspaceId,
  });
  const model = await Model.create({
    providerId: provider._id,
    name,
    isCustom: true,
    isEnabled: options.isEnabled ?? true,
    sortOrder: options.sortOrder ?? 0,
    scope: 'user',
    pricing: null,
    tenantId,
    workspaceId,
  });
  return { providerId: provider._id.toString(), modelId: model._id.toString() };
}

/** 全局模型（可禁用/可指定供应商状态与定价），默认复用 beforeEach 已建的全局 provider。 */
async function seedGlobalModel(
  name: string,
  options: {
    isEnabled?: boolean;
    providerEnabled?: boolean;
    pricing?: 'complete' | 'missing' | 'incomplete' | 'free';
  } = {},
): Promise<void> {
  const provider =
    options.providerEnabled === undefined
      ? (await Provider.findOne({ scope: 'global' }))!
      : await Provider.create({
          name: `p-global-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
          type: 'OpenAI',
          endpoint: upstreamUrl,
          encryptedCredential: encrypt('sk-test'),
          isEnabled: options.providerEnabled,
          scope: 'global',
        });
  const pricing =
    options.pricing === 'missing'
      ? null
      : options.pricing === 'incomplete'
        ? {
            inputPerMillion: 0,
            cachedInputPerMillion: 0,
            outputPerMillion: 0,
            isBillable: true,
          }
        : options.pricing === 'free'
          ? {
              inputPerMillion: 0,
              cachedInputPerMillion: 0,
              outputPerMillion: 0,
              isBillable: false,
            }
          : {
              inputPerMillion: 100,
              cachedInputPerMillion: 0,
              outputPerMillion: 100,
              isBillable: true,
            };
  await Model.create({
    providerId: provider._id,
    name,
    isCustom: false,
    isEnabled: options.isEnabled ?? true,
    scope: 'global',
    pricing,
  });
}

describe('billing-openai gateway（R3/R6：完成/中断计费事实）', () => {
  beforeAll(async () => {
    await connectTestDb();
    await startUpstream();
    publisher = {
      // 记录事件并默认成功。
      enqueue: vi.fn(async (event: BillingEventMessage) => {
        publisher.events.push(event);
      }),
      events: [],
    };
    const app = express();
    app.use(express.json());
    app.use('/v1', createBillingOpenAiRouter({ publisher, logger: silentLogger }));
    await new Promise<void>((resolve) => {
      gateway = app.listen(0, '127.0.0.1', () => {
        gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
        resolve();
      });
    });
  }, 60000);

  afterAll(async () => {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await disconnectTestDb();
  });

  beforeEach(async () => {
    await clearTestDb();
    publisher.events = [];
    publisher.enqueue.mockClear();
    upstreamMode = 'complete';
    upstreamHeaders = {};
    await seedDefaultWorkspaces();
    await seedProviderAndModel();
    apiKeySecret = await seedAccountWithKey();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function callGateway(init: RequestInit = {}): Promise<Response> {
    return fetch(`${gatewayUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKeySecret}`,
      },
      body: JSON.stringify({ model: 'test-model', messages: [{ role: 'user', content: 'hi' }] }),
      ...init,
    });
  }

  async function callWithKey(secret: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(`${gatewayUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify(body),
    });
  }

  async function listModels(secret: string): Promise<Response> {
    return fetch(`${gatewayUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${secret}` },
    });
  }

  async function waitForCall(): Promise<{ billable?: boolean; cost?: number; cloudHostId?: unknown; status: string }> {
    let call: { billable?: boolean; cost?: number; cloudHostId?: unknown; status: string } | null = null;
    await vi.waitFor(async () => {
      const doc = await BillingApiCall.findOne({});
      expect(doc?.status).toBe('completed');
      call = doc as never;
    });
    return call!;
  }

  it('正常完成：投递 model_call.completed，调用记录 status=completed', async () => {
    const res = await callGateway();
    expect(res.status).toBe(200);
    await res.json();

    // finalize 是异步事件投递 + 落库，等待其完成
    await vi.waitFor(() => {
      expect(publisher.events.some((e) => e.eventType === 'model_call.completed')).toBe(true);
    });
    expect(publisher.events.some((e) => e.eventType === 'model_call.aborted')).toBe(false);
    await vi.waitFor(async () => {
      const call = await BillingApiCall.findOne({});
      expect(call?.status).toBe('completed');
    });
  });

  it('透传下游请求头到上游（x-opencode-session），但不透传客户端凭据', async () => {
    const res = await callGateway({
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKeySecret}`,
        'x-opencode-session': 'ses-regression-1',
      },
    });
    expect(res.status).toBe(200);
    await res.json();

    expect(upstreamHeaders['x-opencode-session']).toBe('ses-regression-1');
    // 上游只应看到供应商凭据，不得收到网关 API Key。
    expect(upstreamHeaders['authorization']).toBe('Bearer sk-test');
    expect(upstreamHeaders['authorization']).not.toContain(apiKeySecret);
  });

  it('R3：finalize 落库失败不把完成调用翻转为 aborted、不投双事件', async () => {
    // 第一次落库失败、重试成功（finalize 内部原地重试）。
    const real = BillingApiCall.updateOne.bind(BillingApiCall);
    const spy = vi.spyOn(BillingApiCall, 'updateOne');
    spy.mockImplementationOnce(() => Promise.reject(new Error('mongo down')) as never);
    spy.mockImplementation(real as never);

    const res = await callGateway();
    expect(res.status).toBe(200);
    await res.json();

    await vi.waitFor(() => {
      expect(publisher.events.some((e) => e.eventType === 'model_call.completed')).toBe(true);
    });
    // 不得因 finalize 失败而投递 aborted 事件
    expect(publisher.events.some((e) => e.eventType === 'model_call.aborted')).toBe(false);
    await vi.waitFor(async () => {
      const call = await BillingApiCall.findOne({});
      expect(call?.status).toBe('completed');
    });
  });

  it('R10-14: stream 非布尔值 / 空 messages 直接 400，不打上游', async () => {
    const badStream = await callGateway({
      body: JSON.stringify({
        model: 'test-model',
        messages: [{ role: 'user', content: 'hi' }],
        stream: 'true',
      }),
    });
    expect(badStream.status).toBe(400);

    const emptyMessages = await callGateway({
      body: JSON.stringify({ model: 'test-model', messages: [] }),
    });
    expect(emptyMessages.status).toBe(400);
  });

  it('R6：客户端中断 → 投递 model_call.aborted，调用记录 status=aborted', async () => {
    upstreamMode = 'hang';
    const controller = new AbortController();
    const pending = callGateway({ signal: controller.signal }).catch(() => undefined);
    // 等请求进入上游挂起后再中断
    await new Promise((resolve) => setTimeout(resolve, 250));
    controller.abort();
    await pending;

    await vi.waitFor(
      () => {
        expect(publisher.events.some((e) => e.eventType === 'model_call.aborted')).toBe(true);
      },
      { timeout: 5000 },
    );
    expect(publisher.events.some((e) => e.eventType === 'model_call.completed')).toBe(false);
    await vi.waitFor(async () => {
      const call = await BillingApiCall.findOne({});
      expect(call?.status).toBe('aborted');
    });
  });

  it('T-AB5: finalize(aborted) 落库成本按 20/80 拆分直算，事件 payload 仍为实际用量', async () => {
    // 缓存单价显著低于输入单价，拆分口径与全价口径必然可区分
    await Model.updateOne(
      { name: 'test-model' },
      {
        $set: {
          pricing: {
            inputPerMillion: 1000,
            cachedInputPerMillion: 100,
            outputPerMillion: 1000,
            isBillable: true,
          },
        },
      },
    );
    upstreamMode = 'hang';
    // 60KB prompt（< express.json 默认 100kb 上限）：估算输入 60k token，拆分与全价口径可区分
    const prompt = 'x'.repeat(60_000);
    const controller = new AbortController();
    const pending = callGateway({
      signal: controller.signal,
      body: JSON.stringify({ model: 'test-model', messages: [{ role: 'user', content: prompt }] }),
    }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 250));
    controller.abort();
    await pending;

    await vi.waitFor(
      () => {
        expect(publisher.events.some((e) => e.eventType === 'model_call.aborted')).toBe(true);
      },
      { timeout: 5000 },
    );
    const abortedEvent = publisher.events.find((e) => e.eventType === 'model_call.aborted')!;
    const payload = abortedEvent.payload as {
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
    };
    // 事件载荷保持实际用量（网关未上报缓存段 → 0）
    expect(payload.cachedInputTokens).toBe(0);

    const expectedSplitCost =
      tokenCostCents(splitAbortedInput(payload.inputTokens).nonCachedTokens, 1000) +
      tokenCostCents(splitAbortedInput(payload.inputTokens).cachedTokens, 100) +
      tokenCostCents(payload.outputTokens, 1000);
    const fullPriceCost =
      tokenCostCents(payload.inputTokens, 1000) + tokenCostCents(payload.outputTokens, 1000);

    const call = await (async () => {
      let doc: { cost?: number; status?: string; inputTokens?: number; cachedInputTokens?: number } | null =
        null;
      await vi.waitFor(async () => {
        const found = await BillingApiCall.findOne({});
        expect(found?.status).toBe('aborted');
        doc = found as never;
      });
      return doc!;
    })();
    // 折后成本与管线同口径（拆分唯一源），且低于全价口径
    expect(call.cost).toBe(expectedSplitCost);
    expect(call.cost).toBeLessThan(fullPriceCost);
    // 落库三段仍是实际用量
    expect(call.inputTokens).toBe(payload.inputTokens);
    expect(call.cachedInputTokens).toBe(payload.cachedInputTokens);
  }, 20000);

  // ===== Phase 2：cloud_host Key 模型范围 / 分流 / 归因 =====

  it('T-BK9: 云电脑 /v1/models = global enabled ∪ user enabled（含自定义、不含禁用）', async () => {
    const { secret } = await seedCloudHostKey();
    await seedCustomModel('custom-model');
    await seedGlobalModel('disabled-global', { isEnabled: false });
    await seedCustomModel('disabled-user', { isEnabled: false });

    const res = await listModels(secret);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { object: string; data: Array<{ id: string }> };
    expect(body.object).toBe('list');
    const ids = body.data.map((item) => item.id);
    expect(ids).toContain('test-model');
    expect(ids).toContain('custom-model');
    expect(ids).not.toContain('disabled-global');
    expect(ids).not.toContain('disabled-user');
    // 同名去重（global 优先）
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('B-7: 云电脑 /v1/models 与调用口径一致 — 不列禁用供应商/未定价/定价不完整 global，自定义可无定价', async () => {
    const { secret } = await seedCloudHostKey();
    await seedCustomModel('custom-unpriced');
    await seedCustomModel('custom-disabled-provider', { providerEnabled: false });
    await seedGlobalModel('global-disabled-provider', { providerEnabled: false });
    await seedGlobalModel('global-unpriced', { pricing: 'missing' });
    await seedGlobalModel('global-incomplete', { pricing: 'incomplete' });
    await seedGlobalModel('global-free', { pricing: 'free' });

    const res = await listModels(secret);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: string }> };
    const ids = body.data.map((item) => item.id);

    // 调用可成功的模型才列出（避免列出后 /chat/completions 400/404）
    expect(ids).toContain('test-model');
    expect(ids).toContain('custom-unpriced');
    expect(ids).toContain('global-free');
    expect(ids).not.toContain('custom-disabled-provider');
    expect(ids).not.toContain('global-disabled-provider');
    expect(ids).not.toContain('global-unpriced');
    expect(ids).not.toContain('global-incomplete');
  });

  it('R2-8: 存量缺 scope 模型按 user 口径列出且可调用', async () => {
    const { secret } = await seedCloudHostKey();
    const provider = await Provider.create({
      name: `p-legacy-${Date.now()}`,
      type: 'OpenAI',
      endpoint: upstreamUrl,
      encryptedCredential: encrypt('sk-test'),
      isEnabled: true,
      scope: 'user',
      tenantId: defaultTenantId,
      workspaceId: defaultWorkspaceId,
    });
    // 模拟历史存量：绕过 Mongoose 默认 scope=user，直接写缺省 scope 字段文档。
    await Model.collection.insertOne({
      providerId: provider._id,
      name: 'legacy-no-scope',
      isCustom: true,
      isEnabled: true,
      sortOrder: 0,
      tenantId: new mongoose.Types.ObjectId(defaultTenantId),
      workspaceId: new mongoose.Types.ObjectId(defaultWorkspaceId),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const list = await listModels(secret);
    const ids = ((await list.json()) as { data: Array<{ id: string }> }).data.map((m) => m.id);
    expect(ids).toContain('legacy-no-scope');

    const call = await callWithKey(secret, {
      model: 'legacy-no-scope',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(call.status).toBe(200);
  });

  it('R2-9: 账号 Key /v1/models 排除禁用供应商的 global 模型', async () => {
    await seedGlobalModel('account-disabled-provider', { providerEnabled: false });
    const res = await listModels(apiKeySecret);
    expect(res.status).toBe(200);
    const ids = ((await res.json()) as { data: Array<{ id: string }> }).data.map((m) => m.id);
    expect(ids).not.toContain('account-disabled-provider');
  });

  it('T-BK10: 账号 /v1/models 回归 — 仅返回定价完整的 global 模型', async () => {
    await seedCustomModel('custom-model');
    const res = await listModels(apiKeySecret);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: string }> };
    expect(body.data.map((item) => item.id)).toEqual(['test-model']);
  });

  it('T-CL5: /v1/models 下发 context_length（account 与 cloud_host 两口径）', async () => {
    await Model.updateOne({ scope: 'global', name: 'test-model' }, { $set: { contextLength: 200000 } });
    const { secret } = await seedCloudHostKey();

    for (const key of [apiKeySecret, secret]) {
      const res = await listModels(key);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        data: Array<{ id: string; context_length?: number }>;
      };
      const entry = body.data.find((item) => item.id === 'test-model');
      expect(entry).toBeDefined();
      expect(entry!.context_length).toBe(200000);
    }
  });

  it('T-CL6: 未设置或清空后 /v1/models 省略 context_length 字段', async () => {
    const { secret } = await seedCloudHostKey();
    await Model.updateOne({ scope: 'global', name: 'test-model' }, { $set: { contextLength: 128000 } });

    // 清空后立即消失（无缓存）
    await Model.updateOne({ scope: 'global', name: 'test-model' }, { $set: { contextLength: null } });

    for (const key of [apiKeySecret, secret]) {
      const res = await listModels(key);
      const body = (await res.json()) as { data: Array<Record<string, unknown>> };
      const entry = body.data.find((item) => item.id === 'test-model');
      expect(entry).toBeDefined();
      expect('context_length' in entry!).toBe(false);
    }
  });

  it('T-OWN1: /v1/models 的 owned_by — global=Agent Gear、user=供应商名、account=Agent Gear', async () => {
    const { secret } = await seedCloudHostKey();
    const userProviderName = `User Provider ${Date.now()}`;
    const userProvider = await Provider.create({
      name: userProviderName,
      type: 'OpenAI',
      endpoint: upstreamUrl,
      encryptedCredential: encrypt('sk-test'),
      isEnabled: true,
      scope: 'user',
      tenantId: defaultTenantId,
      workspaceId: defaultWorkspaceId,
    });
    await Model.create({
      providerId: userProvider._id,
      name: 'user-owned-model',
      isCustom: true,
      isEnabled: true,
      scope: 'user',
      tenantId: defaultTenantId,
      workspaceId: defaultWorkspaceId,
    });
    // 悬空 providerId（供应商已不存在）：不列出
    await Model.collection.insertOne({
      providerId: new mongoose.Types.ObjectId(),
      name: 'dangling-provider-model',
      isCustom: true,
      isEnabled: true,
      sortOrder: 0,
      scope: 'user',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // 同名 global 优先（user 同名不重复出现，owned_by 跟随 global）
    await seedCustomModel('test-model');
    // 全局同名存在但供应商禁用：占位后不回退到同名 user 模型
    await seedGlobalModel('blocked-name', { providerEnabled: false });
    await seedCustomModel('blocked-name');

    const body = (await (await listModels(secret)).json()) as {
      data: Array<{ id: string; owned_by: string }>;
    };
    const byId = new Map(body.data.map((entry) => [entry.id, entry]));
    expect(byId.get('test-model')?.owned_by).toBe('Agent Gear');
    expect(byId.get('user-owned-model')?.owned_by).toBe(userProviderName);
    expect(byId.has('dangling-provider-model')).toBe(false);
    expect(byId.has('blocked-name')).toBe(false);

    // account Key 分支恒 Agent Gear
    const accountBody = (await (await listModels(apiKeySecret)).json()) as {
      data: Array<{ id: string; owned_by: string }>;
    };
    expect(accountBody.data.find((entry) => entry.id === 'test-model')?.owned_by).toBe('Agent Gear');
    expect(accountBody.data.every((entry) => entry.owned_by === 'Agent Gear')).toBe(true);
  });

  it('T-OWN2: 禁用模型 → /chat/completions 404 model_not_found；重新启用恢复', async () => {
    const { secret } = await seedCloudHostKey();
    await Model.updateOne({ scope: 'global', name: 'test-model' }, { $set: { isEnabled: false } });

    const disabled = await callWithKey(secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(disabled.status).toBe(404);
    const errorBody = (await disabled.json()) as { error?: { code?: string } };
    expect(errorBody.error?.code).toBe('model_not_found');

    // 列表同步消失（即时生效，无缓存）
    const list = (await (await listModels(secret)).json()) as { data: Array<{ id: string }> };
    expect(list.data.map((entry) => entry.id)).not.toContain('test-model');

    await Model.updateOne({ scope: 'global', name: 'test-model' }, { $set: { isEnabled: true } });
    const restored = await callWithKey(secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(restored.status).toBe(200);
    await restored.json();
  });

  it('T-OWN2: global 同名模型禁用时回退到同名 user 模型', async () => {
    const { secret } = await seedCloudHostKey();
    await Model.updateOne({ scope: 'global', name: 'test-model' }, { $set: { isEnabled: false } });
    await seedCustomModel('test-model');

    const res = await callWithKey(secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res.status).toBe(200);
    await res.json();
  });

  it('T-OWN2: 进行中的请求不因后续禁用中断', async () => {
    upstreamMode = 'delay';
    const pending = callGateway();
    // 等上游已接收请求（模型解析/预扣费已完成）后再禁用
    await vi.waitFor(() => expect(Object.keys(upstreamHeaders).length).toBeGreaterThan(0));
    await Model.updateOne({ scope: 'global', name: 'test-model' }, { $set: { isEnabled: false } });

    const res = await pending;
    expect(res.status).toBe(200);
    await res.json();

    // 后续新请求立即 404
    const after = await callGateway();
    expect(after.status).toBe(404);
  });

  it('T-BK11: 系统模型调用 — 计量/outbox、cloudHostId 归因、billable=true', async () => {
    const { secret, cloudHostId } = await seedCloudHostKey();
    const res = await callWithKey(secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res.status).toBe(200);
    await res.json();

    const call = await waitForCall();
    expect(call.billable).toBe(true);
    expect(String(call.cloudHostId)).toBe(cloudHostId);
    await vi.waitFor(() => {
      expect(publisher.events.some((e) => e.eventType === 'model_call.completed')).toBe(true);
    });
  });

  it('T-BK12/T-BK13: 自定义模型无定价 → 代转发成功、不记账（billable=false,cost=0）、无 outbox', async () => {
    const { secret, cloudHostId } = await seedCloudHostKey();
    await seedCustomModel('custom-model');

    const res = await callWithKey(secret, {
      model: 'custom-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: Array<{ message: { content: string } }> };
    expect(body.choices[0].message.content).toBe('hi');

    const call = await waitForCall();
    expect(call.billable).toBe(false);
    expect(call.cost).toBe(0);
    expect(String(call.cloudHostId)).toBe(cloudHostId);
    expect(publisher.events).toHaveLength(0);
  });

  it('T-BK14: 同名系统/自定义模型 → 系统模型优先并计费', async () => {
    const { secret } = await seedCloudHostKey();
    // 独立 provider 上建同名用户模型（无定价）
    await seedCustomModel('test-model');

    const res = await callWithKey(secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res.status).toBe(200);
    await res.json();

    const call = await waitForCall();
    expect(call.billable).toBe(true);
    await vi.waitFor(() => {
      expect(publisher.events.some((e) => e.eventType === 'model_call.completed')).toBe(true);
    });
  });

  it('T-BK15: 不存在/禁用模型 → 404 model_not_found；账号 Key 不可用自定义模型', async () => {
    const { secret } = await seedCloudHostKey();
    await seedCustomModel('disabled-user', { isEnabled: false });

    const missing = await callWithKey(secret, {
      model: 'does-not-exist',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('model_not_found');

    const disabled = await callWithKey(secret, {
      model: 'disabled-user',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(disabled.status).toBe(404);

    // 账号 Key 仍只解析系统模型
    await seedCustomModel('account-custom');
    const accountCall = await callWithKey(apiKeySecret, {
      model: 'account-custom',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(accountCall.status).toBe(404);
  });

  it('T-BK5: 云电脑非 RUNNING 时网关直接 401（含 /models）', async () => {
    const startingHost = await seedCloudHost({ status: 'STARTING' });
    const { secret } = await seedCloudHostKey(startingHost);
    expect((await listModels(secret)).status).toBe(401);
    const res = await callWithKey(secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res.status).toBe(401);
  });

  it('T-PRVGW1: session Key 复用 cloud_host 模型口径并写入 BillingApiCall/outbox sessionId', async () => {
    const tenantId = new mongoose.Types.ObjectId().toString();
    const sessionId = new mongoose.Types.ObjectId();
    await mongoose.connection.db!.collection('sessions').insertOne({
      _id: sessionId,
      userId: 'session-user',
      tenantId: new mongoose.Types.ObjectId(tenantId),
      status: 'idling',
      endedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await seedProviderAndModel();
    const account = await accountService.getOrCreate('tenant', tenantId);
    await paymentService.recharge({
      accountId: account.id,
      amountCents: 1_000_000,
      idempotentKey: `seed-session:${account.id}`,
      bizId: `seed-session:${account.id}`,
    });
    const { secret } = await apiKeyService.createSessionScopedKey({
      accountId: account.id,
      ownerType: 'tenant',
      ownerId: tenantId,
      name: 'session:gw-test',
      sessionId: sessionId.toString(),
    });

    expect((await listModels(secret)).status).toBe(200);
    const res = await callWithKey(secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res.status).toBe(200);
    await res.json();

    const call = await waitForCall();
    expect(String(call.sessionId)).toBe(sessionId.toString());
    await vi.waitFor(() => {
      const event = publisher.events.find((e) => e.eventType === 'model_call.completed');
      expect(event).toBeTruthy();
      expect((event!.payload as { sessionId?: string }).sessionId).toBe(sessionId.toString());
    });
    // 终态后即时失效
    await mongoose.connection.db!.collection('sessions').updateOne(
      { _id: sessionId },
      { $set: { status: 'ended', endedAt: new Date() } },
    );
    expect((await listModels(secret)).status).toBe(401);
  });

  // ===== 作用域隔离 / 同名解析 / 缺省启用（Issue #942） =====

  it('fail-closed 作用域缺失：仅返回/调用 global 模型，不查用户模型', async () => {
    const { secret } = await seedCloudHostKey();
    await seedCustomModel('scoped-user-model');
    const bareHostId = await seedCloudHost({
      status: 'RUNNING',
      tenantId: null,
      resourceWorkspaceId: null,
    });
    const bare = await seedCloudHostKey(bareHostId);
    const ids = ((await (await listModels(bare.secret)).json()) as { data: Array<{ id: string }> }).data.map(
      (m) => m.id,
    );
    expect(ids).toContain('test-model');
    expect(ids).not.toContain('scoped-user-model');

    const call = await callWithKey(bare.secret, {
      model: 'scoped-user-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(call.status).toBe(404);
    expect(((await call.json()) as { error: { code: string } }).error.code).toBe('model_not_found');

    const globalCall = await callWithKey(bare.secret, {
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(globalCall.status).toBe(200);
    await globalCall.json();
  });

  it('租户当前工作区 ∪ 租户全局工作区：跨工作区同名/独占模型隔离', async () => {
    const w2 = await seedWorkspace({ tenantId: defaultTenantId, type: 'normal', name: 'w2' });
    const otherTenant = new mongoose.Types.ObjectId().toString();
    const otherGlobal = await seedWorkspace({ tenantId: otherTenant, type: 'global', name: '全局工作区' });
    await seedCustomModel('w1-only');
    await seedCustomModel('w2-only', { workspaceId: w2 });
    await seedCustomModel('shared-global', { workspaceId: defaultGlobalWorkspaceId });
    await seedCustomModel('other-tenant-model', {
      tenantId: otherTenant,
      workspaceId: otherGlobal,
    });

    const { secret } = await seedCloudHostKey();
    const w1Ids = ((await (await listModels(secret)).json()) as { data: Array<{ id: string }> }).data.map(
      (m) => m.id,
    );
    expect(w1Ids).toContain('test-model');
    expect(w1Ids).toContain('w1-only');
    expect(w1Ids).toContain('shared-global');
    expect(w1Ids).not.toContain('w2-only');
    expect(w1Ids).not.toContain('other-tenant-model');

    const w2HostId = await seedCloudHost({ status: 'RUNNING', resourceWorkspaceId: w2 });
    const w2Key = await seedCloudHostKey(w2HostId);
    const w2Ids = ((await (await listModels(w2Key.secret)).json()) as { data: Array<{ id: string }> }).data.map(
      (m) => m.id,
    );
    expect(w2Ids).toContain('w2-only');
    expect(w2Ids).toContain('shared-global');
    expect(w2Ids).not.toContain('w1-only');

    const denied = await callWithKey(secret, {
      model: 'w2-only',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(denied.status).toBe(404);
    await (await listModels(secret)).json();
  });

  it('同名解析：不可调用 global 遮蔽 user 不回退；已禁用 global 回退 user', async () => {
    const { secret } = await seedCloudHostKey();
    await seedGlobalModel('shadow-disabled-provider', { providerEnabled: false });
    await seedCustomModel('shadow-disabled-provider');
    await seedGlobalModel('shadow-unpriced', { pricing: 'missing' });
    await seedCustomModel('shadow-unpriced');
    await seedGlobalModel('off-global', { isEnabled: false });
    await seedCustomModel('off-global');

    const ids = ((await (await listModels(secret)).json()) as { data: Array<{ id: string }> }).data.map(
      (m) => m.id,
    );
    expect(ids).not.toContain('shadow-disabled-provider');
    expect(ids).not.toContain('shadow-unpriced');
    expect(ids).toContain('off-global');

    const blocked = await callWithKey(secret, {
      model: 'shadow-disabled-provider',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(blocked.status).toBe(404);
    expect(((await blocked.json()) as { error: { code: string } }).error.code).toBe('model_not_found');

    const unpriced = await callWithKey(secret, {
      model: 'shadow-unpriced',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(unpriced.status).toBe(400);
    expect(((await unpriced.json()) as { error: { code: string } }).error.code).toBe('model_not_priced');

    const offGlobalCall = await callWithKey(secret, {
      model: 'off-global',
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(offGlobalCall.status).toBe(200);
    await offGlobalCall.json();
  });

  it('provider.isEnabled 缺省按启用（!== false），global 非计费有 pricing 可列可调', async () => {
    const { secret } = await seedCloudHostKey();
    const now = new Date();
    const rawGlobalProviderId = new mongoose.Types.ObjectId();
    await mongoose.connection.db!.collection('providers').insertOne({
      _id: rawGlobalProviderId,
      name: `raw-global-${Date.now()}`,
      type: 'OpenAI',
      endpoint: upstreamUrl,
      credentialType: 'api_key',
      encryptedCredential: encrypt('sk-test'),
      scope: 'global',
      tenantId: null,
      workspaceId: null,
      createdAt: now,
      updatedAt: now,
    });
    await mongoose.connection.db!.collection('models').insertOne({
      providerId: rawGlobalProviderId,
      name: 'raw-free-global',
      isCustom: false,
      isEnabled: true,
      sortOrder: 0,
      scope: 'global',
      pricing: {
        inputPerMillion: 0,
        cachedInputPerMillion: 0,
        outputPerMillion: 0,
        isBillable: false,
      },
      tenantId: null,
      workspaceId: null,
      createdAt: now,
      updatedAt: now,
    });

    const rawUserProviderId = new mongoose.Types.ObjectId();
    await mongoose.connection.db!.collection('providers').insertOne({
      _id: rawUserProviderId,
      name: `raw-user-${Date.now()}`,
      type: 'OpenAI',
      endpoint: upstreamUrl,
      credentialType: 'api_key',
      encryptedCredential: encrypt('sk-test'),
      scope: 'user',
      tenantId: new mongoose.Types.ObjectId(defaultTenantId),
      workspaceId: new mongoose.Types.ObjectId(defaultWorkspaceId),
      createdAt: now,
      updatedAt: now,
    });
    await mongoose.connection.db!.collection('models').insertOne({
      providerId: rawUserProviderId,
      name: 'raw-user-model',
      isCustom: true,
      isEnabled: true,
      sortOrder: 0,
      scope: 'user',
      pricing: null,
      tenantId: new mongoose.Types.ObjectId(defaultTenantId),
      workspaceId: new mongoose.Types.ObjectId(defaultWorkspaceId),
      createdAt: now,
      updatedAt: now,
    });

    const ids = ((await (await listModels(secret)).json()) as { data: Array<{ id: string }> }).data.map(
      (m) => m.id,
    );
    expect(ids).toContain('raw-free-global');
    expect(ids).toContain('raw-user-model');

    for (const name of ['raw-free-global', 'raw-user-model']) {
      const res = await callWithKey(secret, {
        model: name,
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(res.status).toBe(200);
      await res.json();
    }
  });
});

/** 建议 15：缺失用量兜底（纯函数锚定）。 */
describe('resolveUsageFallback（缺失用量兜底）', () => {
  it('两段都为 0：input 用请求 prompt，output 用文本估算（无文本则用请求上限）', () => {
    const a = resolveUsageFallback({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, 10, 100, '', false);
    expect(a.estimated).toBe(true);
    expect(a.usage.inputTokens).toBe(10);
    expect(a.usage.outputTokens).toBe(100);
    const b = resolveUsageFallback({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, 10, 100, 'abcdefgh', false);
    expect(b.usage.outputTokens).toBe(2);
  });

  it('input 有值、output=0 且已产生文本 → 按文本估算 output（不再少计为 0）', () => {
    const r = resolveUsageFallback({ inputTokens: 10, cachedInputTokens: 0, outputTokens: 0 }, 10, 100, 'abcdefgh', false);
    expect(r.estimated).toBe(true);
    expect(r.usage.inputTokens).toBe(10);
    expect(r.usage.outputTokens).toBe(2);
  });

  it('input=0 但 output 有值 → 仅补 input', () => {
    const r = resolveUsageFallback({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 5 }, 10, 100, '', false);
    expect(r.estimated).toBe(true);
    expect(r.usage.inputTokens).toBe(10);
    expect(r.usage.outputTokens).toBe(5);
  });

  it('两段都有值 → 不估算', () => {
    const r = resolveUsageFallback({ inputTokens: 8, cachedInputTokens: 0, outputTokens: 5 }, 10, 100, 'abcdefgh', false);
    expect(r.estimated).toBe(false);
    expect(r.usage).toMatchObject({ inputTokens: 8, outputTokens: 5 });
  });
});

/** R10-1：预检估算必须构成实际费用上界。 */
describe('finalizeCost（网关成本口径）', () => {
  const pricing = {
    inputPerMillion: 1000,
    cachedInputPerMillion: 100,
    outputPerMillion: 1000,
    isBillable: true,
  };

  it('T-AB5: aborted 输入按 20/80 拆分、输出全价，低于全价口径', () => {
    const cost = finalizeCost(
      'aborted',
      { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 1_000_000 },
      pricing,
    );
    // 200k×1000 + 800k×100 + 1M×1000 = 1,280,000,000 / 1e6 → 1280 分
    expect(cost).toBe(1280);
    expect(cost).toBeLessThan(
      finalizeCost(
        'completed',
        { inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 1_000_000 },
        pricing,
      ),
    );
  });

  it('T-AB5: completed 成本口径零变化（实际缓存段计价）', () => {
    expect(
      finalizeCost(
        'completed',
        { inputTokens: 1_000_000, cachedInputTokens: 100_000, outputTokens: 1_000_000 },
        pricing,
      ),
    ).toBe(1910);
  });
});

describe('网关预检估算上界（R10-1）', () => {
  const pricing = {
    inputPerMillion: 100,
    cachedInputPerMillion: 50,
    outputPerMillion: 100,
    isBillable: true,
  };
  const maxOutputTokens = 200;

  function assertEstimateUpperBound(
    messages: unknown[],
    actualInputTokens: number,
    actualOutputTokens: number,
    actualCachedTokens = 0,
    tools?: unknown,
  ) {
    const estimatedTokens = estimateRequestTokens(messages, tools);
    expect(estimatedTokens).toBeGreaterThanOrEqual(actualInputTokens);
    const estimated = estimateCost(pricing, estimatedTokens, maxOutputTokens);
    const actual = tokenCostCents(
      Math.max(0, actualInputTokens - actualCachedTokens),
      pricing.inputPerMillion,
    ) +
      tokenCostCents(actualCachedTokens, pricing.cachedInputPerMillion) +
      tokenCostCents(actualOutputTokens, pricing.outputPerMillion);
    expect(estimated).toBeGreaterThanOrEqual(actual);
  }

  it('CJK 文本不再按 len/4 低估（默认 1 token/UTF-8 字节）', () => {
    expect(estimatePromptTextTokens('中文')).toBe(6);
    const messages = [{ role: 'user', content: '中'.repeat(2000) }];
    expect(estimateRequestTokens(messages)).toBeGreaterThanOrEqual(6000);
    // 实际中文 usage 约 2000 input tokens，估算仍应 >= 实际。
    assertEstimateUpperBound(messages, 2000, 100);
  });

  it('多模态（image/audio）非文本块估算不为 0，且 >= 实际用量', () => {
    const messages = [
      {
        role: 'user',
        content: [
          { type: 'text', text: '描述这张图' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
        ],
      },
    ];
    expect(estimateRequestTokens(messages)).toBeGreaterThanOrEqual(4096);
    assertEstimateUpperBound(messages, 1500, 200);
  });

  it('tool_calls 参数计入估算，且 >= 实际用量', () => {
    const messages = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'lookup', arguments: JSON.stringify({ q: '中'.repeat(500) }) },
          },
        ],
      },
    ];
    expect(estimateRequestTokens(messages)).toBeGreaterThanOrEqual(1500);
    assertEstimateUpperBound(messages, 1200, 50);
  });

  it('R11-4: 超大图片/音频按序列化体积高估，不低于固定常量', () => {
    const bigData = 'A'.repeat(20_000);
    const image = [
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${bigData}` } }],
      },
    ];
    expect(estimateRequestTokens(image)).toBeGreaterThan(8192);
    assertEstimateUpperBound(image, 20_000, 10);
  });

  it('R11-6: legacy functions 定义计入估算', () => {
    const functions = [
      { name: 'lookup', description: '中'.repeat(1000), parameters: { type: 'object' } },
    ];
    const messages = [{ role: 'user', content: 'hi' }];
    const withFunctions = estimateRequestTokens(messages, undefined, functions);
    const withoutFunctions = estimateRequestTokens(messages);
    expect(withFunctions).toBeGreaterThan(withoutFunctions);
    expect(withFunctions).toBeGreaterThanOrEqual(3000);
  });

  it('Anthropic usage 归一化：input 包含 cache read/creation，cached ⊆ input（R10-9）', () => {
    const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    applyAnthropicUsage(usage, {
      input_tokens: 200,
      output_tokens: 30,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 50,
    });
    expect(usage).toEqual({ inputTokens: 1250, cachedInputTokens: 1000, outputTokens: 30 });
  });
});
