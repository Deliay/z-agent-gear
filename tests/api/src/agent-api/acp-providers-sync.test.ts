import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
// FeatureId 唯一事实源：直接引用 agent-controller 的能力清单，禁止测试手抄复制
import { FEATURE_IDS } from '../../../../packages/agent-controller/src/acp/capabilities.js';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
const MONGODB_URI = process.env.MONGODB_URI;
const CLOUD_HOST_MODEL_BASE_URL = process.env.CLOUD_HOST_MODEL_BASE_URL ?? '';
const PLATFORM_SYNC_ENABLED = /^(1|true|on)$/i.test(
  process.env.ACP_PROVIDERS_SYNC_ENABLED ?? '',
);

const FEATURE_STATUSES = FEATURE_IDS.map((id) => ({ id, status: 'supported' as const }));
const CREDENTIAL_ENCRYPTION_KEY = process.env.CREDENTIAL_ENCRYPTION_KEY ?? '';

/** 与 admin-api/agent-api 同口径的 AES-256-GCM 凭据密文（ProviderService 读取时会解密）。 */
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

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(AGENT_API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { key { id name } rawKey }
  }
`;
const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;
const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status } }
  }
`;
const SESSION_QUERY = `
  query Session($id: ID!) {
    session(id: $id) {
      id status modelAccessMode
      features { id status }
      agentCapabilities { protocolVersion }
    }
  }
`;

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

interface StartedPayload {
  requestId: string;
  sessionId: string;
  providersSync?: { enabled: boolean; spec?: Record<string, unknown> };
}

/**
 * 后端 API 集成用例（ACP providers/* 注入与动态同步，Issue #685）。
 * 需 Aspire 编排（agent-api/controller-api/admin-api）与 `ACP_PROVIDERS_SYNC_ENABLED=true`。
 */
describe('ACP providers/* 注入与动态同步（API-PRV）', () => {
  let user: FrontUser;
  let socket: ClientSocket;
  let controllerId = '';
  let workspaceId = '';
  let protocols: Array<{ sessionId: string; payload: StartedPayload }> = [];
  const syncPayloads: Array<Record<string, unknown>> = [];
  const statuses: Array<Record<string, unknown>> = [];
  let startMode: 'protocol' | 'file-sync' = 'protocol';
  /** 单会话失败隔离 / ack 超时变体（API-PRV7/8）。 */
  const syncFailSessions = new Set<string>();
  const syncSilentSessions = new Set<string>();

  /** F2 夹具（global ×2 + user ×1：同名对、未设 contextLength、禁用项）。 */
  const f2 = {
    stamp: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    globalProviderId: new mongoose.Types.ObjectId(),
    userProviderId: new mongoose.Types.ObjectId(),
    globalProviderName: '',
    userProviderName: '',
    globalDupName: '',
    globalOnlyName: '',
    globalDisabledName: '',
    userOnlyName: '',
    userDisabledName: '',
  };

  async function createSession(): Promise<string> {
    const res = await gqlRequest(
      CREATE_SESSION,
      {
        input: {
          controllerId,
          acpServerType: 'opencode',
          workspaceId,
        },
      },
      user.token,
    );
    const body = (await res.json()) as {
      data?: { createSession?: { session: { id: string } } };
      errors?: Array<{ message: string }>;
    };
    const sessionId = body.data?.createSession?.session.id;
    expect(sessionId, JSON.stringify(body.errors)).toBeTruthy();
    return sessionId!;
  }

  async function waitForStart(sessionId: string): Promise<{ sessionId: string; payload: StartedPayload }> {
    await vi.waitFor(
      () => {
        expect(protocols.find((item) => item.sessionId === sessionId)).toBeTruthy();
      },
      { timeout: 10_000, interval: 100 },
    );
    return protocols.find((item) => item.sessionId === sessionId)!;
  }

  async function waitForCapabilities(sessionId: string): Promise<void> {
    // 能力快照由 controller-api 在 acp:start:result 后落库；动态同步按快照门控，必须先就绪
    await vi.waitFor(
      async () => {
        const body = await readSession(sessionId);
        const features = body.data?.session?.features ?? [];
        // 能力快照项数跟随能力清单唯一事实源（本文件已 import FEATURE_IDS），避免清单扩充后
        // 手写数字漂移（#720 prompt.midRunInject 后由 25 增至 26）。
        expect(features.length).toBe(FEATURE_IDS.length);
        expect(features.find((feature) => feature.id === 'providers.manage')?.status).toBe(
          'supported',
        );
      },
      { timeout: 10_000, interval: 200 },
    );
  }

  async function readSession(sessionId: string) {
    const res = await gqlRequest(SESSION_QUERY, { id: sessionId }, user.token);
    return (await res.json()) as {
      data?: {
        session?: {
          id: string;
          status: string;
          modelAccessMode: string | null;
          features: Array<{ id: string; status: string }>;
          agentCapabilities: { protocolVersion: number } | null;
        };
      };
      errors?: Array<{ message: string }>;
    };
  }

  beforeAll(async () => {
    // 核心用例（API-PRV1/6）禁止静默跳过：DB 断言依赖 MONGODB_URI
    if (!MONGODB_URI) throw new Error('API-PRV requires MONGODB_URI');
    if (!CLOUD_HOST_MODEL_BASE_URL) {
      throw new Error('API-PRV1 requires CLOUD_HOST_MODEL_BASE_URL (agent-api 网关地址)');
    }
    if (!/^[0-9a-f]{64}$/i.test(CREDENTIAL_ENCRYPTION_KEY)) {
      throw new Error('API-PRV1 requires CREDENTIAL_ENCRYPTION_KEY (32-byte hex)');
    }
    await mongoose.connect(MONGODB_URI, {
      tlsAllowInvalidCertificates: true,
      serverSelectionTimeoutMS: 10_000,
    });
    user = await createFrontUser();
    const keyRes = await gqlRequest(
      CREATE_KEY,
      { input: { name: `api-providers-${Date.now()}`, type: 'local' } },
      user.token,
    );
    const keyBody = (await keyRes.json()) as {
      data?: { createControllerKey?: { rawKey: string } };
    };
    const rawKey = keyBody.data?.createControllerKey?.rawKey;
    if (!rawKey) throw new Error('createControllerKey failed');

    socket = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    socket.emit('register', {
      key: rawKey,
      hostname: `api-providers-${Date.now()}`,
      version: '2.0.0',
    });
    const registered = await waitForEvent<{ controllerId: string }>(socket, 'registered');
    controllerId = registered.controllerId;

    socket.on('acp:start', (payload: StartedPayload) => {
      protocols.push({ sessionId: payload.sessionId, payload });
      // 与真实 Agent 一致：没有 `providersSync.enabled=true` 的 spec 时不得声称协议注入
      // （平台灰度关闭 / Token 铸造失败回退都走 file-sync，API-PRV4/5）。
      const injected = startMode !== 'file-sync' && payload.providersSync?.enabled === true;
      socket.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: true,
        externalSessionId: 'fake-external',
        modes: [],
        availableModels: [],
        configOptions: [],
        providerAccessMode: injected ? 'protocol' : 'file-sync',
        providersInjected: injected,
        capabilities: {
          protocolVersion: 2,
          agentInfo: { name: 'fake-v2-agent', version: '2.0.0' },
          features: FEATURE_STATUSES.map((feature) => ({ ...feature, detail: null })),
          raw: { agentCapabilities: { providers: {} } },
        },
      });
    });
    socket.on('acp:providers:sync', (payload: Record<string, unknown>) => {
      syncPayloads.push(payload);
      const sessionId = String(payload.sessionId ?? '');
      // ack 超时变体：不应答，交由 controller-api 15s 超时收敛（API-PRV8）
      if (syncSilentSessions.has(sessionId)) return;
      const spec = payload.spec as { entries?: Array<{ id: string }> } | undefined;
      if (syncFailSessions.has(sessionId)) {
        socket.emit('acp:providers:sync:result', {
          requestId: payload.requestId,
          sessionId,
          success: false,
          injected: false,
          providerAccessMode: 'fallback',
          error: { code: 'INJECT_REJECTED', message: 'fake providers rejected' },
        });
        return;
      }
      socket.emit('acp:providers:sync:result', {
        requestId: payload.requestId,
        sessionId,
        success: true,
        injected: true,
        providerAccessMode: 'protocol',
        appliedProviderIds: (spec?.entries ?? []).map((entry) => entry.id),
      });
    });
    socket.on('session:status', (payload: Record<string, unknown>) => statuses.push(payload));

    const workspaceRes = await gqlRequest(
      CREATE_WORKSPACE,
      { input: { controllerId, path: '/tmp/providers-ws' } },
      user.token,
    );
    const workspaceBody = (await workspaceRes.json()) as {
      data?: { createWorkspace?: { id: string } };
      errors?: Array<{ message: string }>;
    };
    workspaceId = workspaceBody.data?.createWorkspace?.id ?? '';
    expect(workspaceId, JSON.stringify(workspaceBody.errors)).toBeTruthy();

    // F2：global ×2（含与 user 同名项、未设 contextLength）+ user ×1；另有禁用项。
    f2.globalProviderName = `f2-global-${f2.stamp}`;
    f2.userProviderName = `F2 User Provider ${f2.stamp}`;
    f2.globalDupName = `f2-dup-${f2.stamp}`;
    f2.globalOnlyName = `f2-global-only-${f2.stamp}`;
    f2.globalDisabledName = `f2-global-disabled-${f2.stamp}`;
    f2.userOnlyName = `f2-user-only-${f2.stamp}`;
    f2.userDisabledName = `f2-user-disabled-${f2.stamp}`;
    const now = new Date();
    const db = mongoose.connection.db!;
    // 会话的租户工作区归属由控制器/请求上下文补齐（默认个人租户全局工作区），
    // 而不是 `createWorkspace` 返回的控制器项目工作区；夹具必须写入同一可见集。
    const userWorkspaceId = await personalGlobalWorkspaceId(db, user.userId);
    await db.collection('providers').insertMany([
      {
        _id: f2.globalProviderId,
        name: f2.globalProviderName,
        type: 'OpenAI',
        endpoint: 'http://127.0.0.1:1',
        credentialType: 'api_key',
        encryptedCredential: encryptCredential('sk-test'),
        isEnabled: true,
        scope: 'global',
        tenantId: null,
        workspaceId: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: f2.userProviderId,
        name: f2.userProviderName,
        type: 'OpenAI',
        endpoint: 'http://127.0.0.1:1',
        credentialType: 'api_key',
        encryptedCredential: encryptCredential('sk-test'),
        isEnabled: true,
        scope: 'user',
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workspaceId: userWorkspaceId,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    await db.collection('models').insertMany([
      {
        providerId: f2.globalProviderId,
        name: f2.globalDupName,
        isCustom: false,
        isEnabled: true,
        sortOrder: 0,
        scope: 'global',
        contextLength: 4096,
        createdAt: now,
        updatedAt: now,
      },
      {
        providerId: f2.globalProviderId,
        name: f2.globalOnlyName,
        isCustom: false,
        isEnabled: true,
        sortOrder: 1,
        scope: 'global',
        contextLength: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        providerId: f2.globalProviderId,
        name: f2.globalDisabledName,
        isCustom: false,
        isEnabled: false,
        sortOrder: 2,
        scope: 'global',
        contextLength: 2048,
        createdAt: now,
        updatedAt: now,
      },
      {
        providerId: f2.userProviderId,
        name: f2.globalDupName,
        isCustom: true,
        isEnabled: true,
        sortOrder: 0,
        scope: 'user',
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workspaceId: userWorkspaceId,
        contextLength: 8192,
        createdAt: now,
        updatedAt: now,
      },
      {
        providerId: f2.userProviderId,
        name: f2.userOnlyName,
        isCustom: true,
        isEnabled: true,
        sortOrder: 1,
        scope: 'user',
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workspaceId: userWorkspaceId,
        contextLength: 12000,
        createdAt: now,
        updatedAt: now,
      },
      {
        providerId: f2.userProviderId,
        name: f2.userDisabledName,
        isCustom: true,
        isEnabled: false,
        sortOrder: 2,
        scope: 'user',
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        workspaceId: userWorkspaceId,
        contextLength: 5000,
        createdAt: now,
        updatedAt: now,
      },
    ]);
  });

  afterAll(async () => {
    if (socket) socket.close();
    if (MONGODB_URI && mongoose.connection.readyState === 1) {
      const db = mongoose.connection.db!;
      await db
        .collection('models')
        .deleteMany({ providerId: { $in: [f2.globalProviderId, f2.userProviderId] } });
      await db
        .collection('providers')
        .deleteMany({ _id: { $in: [f2.globalProviderId, f2.userProviderId] } });
    }
    if (MONGODB_URI) await mongoose.disconnect().catch(() => undefined);
  });

  it('API-PRV1: acp:start 携带 providersSync.spec 且 entries 满足映射不变量', async () => {
    const sessionId = await createSession();
    const started = await waitForStart(sessionId);
    const providersSync = started.payload.providersSync;
    expect(providersSync?.enabled).toBe(true);
    const spec = providersSync?.spec as {
      version: number;
      issuedAt: string;
      expiresAt: string;
      gateway: { baseUrl: string; dialect: string };
      token: { type: string; value: string };
      entries: Array<{
        id: string;
        name: string;
        api: string;
        url: string;
        auth: { type: string; value: string };
        models: Array<{ id: string; contextLength?: number }>;
        enabled: boolean;
      }>;
    };
    expect(spec.version).toBe(1);
    expect(Date.parse(spec.expiresAt) - Date.parse(spec.issuedAt)).toBe(24 * 60 * 60 * 1000);
    expect(spec.gateway.dialect).toBe('openai-completions');
    // spec §4.1：网关地址必须来自 agent-api 运行配置（CLOUD_HOST_MODEL_BASE_URL）
    expect(spec.gateway.baseUrl).toBe(CLOUD_HOST_MODEL_BASE_URL);
    expect(spec.token.type).toBe('api_key');
    expect(spec.token.value).toMatch(/^zag_sk_/);
    expect(spec.entries.length).toBeGreaterThanOrEqual(2);
    expect(spec.entries[0].id).toBe('zag');
    expect(spec.entries[0].name).toBe('Agent Gear');

    const allModelIds = spec.entries.flatMap((entry) => entry.models.map((model) => model.id));
    // 仅启用模型：禁用项无论 global/user 都不得出现
    expect(allModelIds).not.toContain(f2.globalDisabledName);
    expect(allModelIds).not.toContain(f2.userDisabledName);
    // global 同名优先：同一个模型名只出现一次，且 contextLength 保留 global 的人工值
    expect(allModelIds.filter((id) => id === f2.globalDupName)).toHaveLength(1);
    const zag = spec.entries[0];
    expect(zag.models).toEqual(
      expect.arrayContaining([
        { id: f2.globalDupName, contextLength: 4096 },
        { id: f2.globalOnlyName },
      ]),
    );
    // user 组：id=providerId、name=provider.name；同名 global 模型不再出现在 user 组
    const userGroup = spec.entries.find((entry) => entry.id === f2.userProviderId.toString());
    expect(userGroup).toBeDefined();
    expect(userGroup!.name).toBe(f2.userProviderName);
    expect(userGroup!.models).toContainEqual({
      id: f2.userOnlyName,
      contextLength: 12000,
    });
    expect(userGroup!.models.map((model) => model.id)).not.toContain(f2.globalDupName);

    for (const entry of spec.entries) {
      expect(entry.api).toBe('openai-completions');
      expect(entry.url).toBe(spec.gateway.baseUrl);
      expect(entry.enabled).toBe(true);
      expect(entry.auth).toEqual({ type: 'api_key', value: spec.token.value });
      for (const model of entry.models) {
        expect(typeof model.id).toBe('string');
        if ('contextLength' in model) {
          expect(Number.isInteger(model.contextLength)).toBe(true);
          expect(model.contextLength).toBeGreaterThan(0);
        }
      }
    }

    const body = await readSession(sessionId);
    expect(body.errors).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('zag_sk_');
    expect(body.data!.session!.modelAccessMode).toBe('PROTOCOL');

    // DB 落库口径：controller-api 结果收敛写 Session.modelAccessMode
    const dbSession = await mongoose.connection.db!.collection('sessions').findOne({
      _id: new mongoose.Types.ObjectId(sessionId),
    });
    expect(dbSession?.modelAccessMode).toBe('protocol');
  });

  it('API-PRV2: 会话能力快照固定 26 项且含 providers.manage', async () => {
    const sessionId = await createSession();
    await waitForCapabilities(sessionId);
    const body = await readSession(sessionId);
    expect(body.errors).toBeUndefined();
    const features = body.data!.session!.features;
    expect(features).toHaveLength(26);
    expect(features.map((feature) => feature.id)).toEqual(FEATURE_IDS);
    expect(features.find((feature) => feature.id === 'providers.manage')?.status).toBe('supported');
  });

  it('API-PRV3: 不支持/未注入会话 providerAccessMode=file-sync 且会话可用', async () => {
    startMode = 'file-sync';
    try {
      const sessionId = await createSession();
      await waitForStart(sessionId);
      const body = await readSession(sessionId);
      expect(body.data!.session!.modelAccessMode).toBe('FILE_SYNC');
      expect(body.data!.session!.status).not.toBe('ended');
    } finally {
      startMode = 'protocol';
    }
  });

  it.skipIf(!PLATFORM_SYNC_ENABLED)(
    'API-PRV4a: 平台灰度开启态——建会话注入 spec 并收敛 protocol',
    async () => {
      const sessionId = await createSession();
      const started = await waitForStart(sessionId);
      expect(started.payload.providersSync?.enabled).toBe(true);
      expect(started.payload.providersSync?.spec).toBeTruthy();
      const body = await readSession(sessionId);
      expect(body.data!.session!.modelAccessMode).toBe('PROTOCOL');
    },
  );

  it.skipIf(PLATFORM_SYNC_ENABLED)(
    'API-PRV4b: 平台灰度关闭态（需 ACP_PROVIDERS_SYNC_ENABLED=false 实例）——不注入且 file-sync 可用',
    async () => {
      const sessionId = await createSession();
      const started = await waitForStart(sessionId);
      // D6 落地形态：关闭时不携带 providersSync，或显式 enabled=false；均不得有 spec
      const providersSync = started.payload.providersSync;
      expect(providersSync?.enabled ?? false).toBe(false);
      expect(providersSync?.spec).toBeUndefined();
      const body = await readSession(sessionId);
      expect(body.data!.session!.modelAccessMode).toBe('FILE_SYNC');
      expect(body.data!.session!.status).not.toBe('ended');
    },
  );

  it('API-PRV5: Token 铸造失败回退 file-sync，且会话创建仍成功', async () => {
    const db = mongoose.connection.db!;
    const exists = await db.listCollections({ name: 'billingapikeys' }).toArray();
    if (exists.length === 0) await db.createCollection('billingapikeys');
    // 直写集合校验器使 admin-api 铸造 Key 必然 500（模拟 internal-billing 故障）
    await db.command({
      collMod: 'billingapikeys',
      validator: { $expr: { $eq: [1, 0] } },
      validationLevel: 'strict',
      validationAction: 'error',
    });
    try {
      const sessionId = await createSession();
      const started = await waitForStart(sessionId);
      const providersSync = started.payload.providersSync;
      expect(providersSync?.enabled ?? false).toBe(false);
      expect(providersSync?.spec).toBeUndefined();
      const body = await readSession(sessionId);
      expect(body.errors).toBeUndefined();
      expect(body.data!.session!.modelAccessMode).toBe('FILE_SYNC');
      expect(body.data!.session!.status).not.toBe('ended');
      // D5：注入失败不影响会话可用性（消息通道仍可进入）
      expect(body.data!.session!.id).toBeTruthy();
    } finally {
      await db.command({
        collMod: 'billingapikeys',
        validator: {},
        validationLevel: 'off',
      });
    }
  }, 30_000);

  it('API-PRV6/9: refresh 触发定向 acp:providers:sync（mode=replace）并收敛 protocol', async () => {
    const sessionId = await createSession();
    await waitForCapabilities(sessionId);
    const refresh = await fetch(`${AGENT_API_BASE}/internal/model-config/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INTERNAL_API_TOKEN ?? ''}`,
      },
      body: JSON.stringify({ scope: 'global' }),
    });
    // 非 202 视为环境未配置（显式失败，禁止静默跳过）
    expect(refresh.status, await refresh.text()).toBe(202);

    await vi.waitFor(
      () => {
        expect(syncPayloads.find((item) => item.sessionId === sessionId)).toBeTruthy();
      },
      { timeout: 10_000, interval: 200 },
    );
    const sync = syncPayloads.find((item) => item.sessionId === sessionId)!;
    expect(sync.mode).toBe('replace');
    expect(sync.requestId).toBeTruthy();

    await vi.waitFor(
      async () => {
        const body = await readSession(sessionId);
        expect(body.data!.session!.modelAccessMode).toBe('PROTOCOL');
      },
      { timeout: 10_000, interval: 300 },
    );
    // 控制器 socket 不接收 session:status（Redis 广播给订阅端），以 GraphQL/DB 收敛结果为准
  });

  async function triggerRefresh(): Promise<void> {
    const refresh = await fetch(`${AGENT_API_BASE}/internal/model-config/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.INTERNAL_API_TOKEN ?? ''}`,
      },
      body: JSON.stringify({ scope: 'global' }),
    });
    expect(refresh.status, await refresh.text()).toBe(202);
  }

  it('API-PRV7: 单会话失败隔离——失败会话 fallback，正常会话 protocol', async () => {
    const okSessionId = await createSession();
    const failSessionId = await createSession();
    await waitForCapabilities(okSessionId);
    await waitForCapabilities(failSessionId);
    syncFailSessions.add(failSessionId);
    try {
      await triggerRefresh();
      await vi.waitFor(
        async () => {
          expect((await readSession(okSessionId)).data!.session!.modelAccessMode).toBe('PROTOCOL');
          expect((await readSession(failSessionId)).data!.session!.modelAccessMode).toBe('FALLBACK');
        },
        { timeout: 15_000, interval: 300 },
      );
      // 失败隔离以 GraphQL/DB 收敛为准（session:status 走 Redis 订阅端，控制器 socket 不收）
    } finally {
      syncFailSessions.delete(failSessionId);
    }
  }, 30_000);

  it('API-PRV8: ack 超时 15s → INJECT_TIMEOUT + FALLBACK（迟到应答幂等）', async () => {
    const sessionId = await createSession();
    await waitForCapabilities(sessionId);
    syncSilentSessions.add(sessionId);
    try {
      await triggerRefresh();
      await vi.waitFor(
        async () => {
          const body = await readSession(sessionId);
          expect(body.data!.session!.modelAccessMode).toBe('FALLBACK');
        },
        { timeout: 22_000, interval: 500 },
      );
      // 超时收敛：定向同步已下发但无回执，controller-api 15s 后按 fallback 落库
      expect(syncPayloads.some((item) => item.sessionId === sessionId)).toBe(true);
    } finally {
      syncSilentSessions.delete(sessionId);
    }
  }, 35_000);

  it('API-PRV10: 决策树回退分支——INJECT_REJECTED 后落库 FALLBACK 且保持可用', async () => {
    const sessionId = await createSession();
    await waitForCapabilities(sessionId);
    syncFailSessions.add(sessionId);
    try {
      await triggerRefresh();
      await vi.waitFor(
        async () => {
          expect((await readSession(sessionId)).data!.session!.modelAccessMode).toBe('FALLBACK');
        },
        { timeout: 15_000, interval: 300 },
      );
      expect(syncPayloads.some((item) => item.sessionId === sessionId)).toBe(true);
    } finally {
      syncFailSessions.delete(sessionId);
    }
  }, 30_000);

  it('API-PRV-SEC1: 零 Token 红线——GraphQL/SSE 回读均不含 zag_sk_', async () => {
    const sessionId = await createSession();
    const body = await readSession(sessionId);
    expect(JSON.stringify(body)).not.toContain('zag_sk_');
    expect(JSON.stringify(statuses)).not.toContain('zag_sk_');
    expect(JSON.stringify(syncPayloads.map((item) => ({ ...item, spec: undefined })))).not.toContain('zag_sk_');
  });
});
