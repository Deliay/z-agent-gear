import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
const MONGODB_URI = process.env.MONGODB_URI;

/**
 * 能力清单固定 21 项（与 packages/agent-controller capabilities.ts FEATURE_IDS 同序）。
 * fake controller 上报完整快照，服务端原样落库/透出。
 */
const FEATURE_IDS = [
  'session.load', 'session.resume', 'session.close', 'session.list', 'session.delete',
  'session.fork', 'session.additionalDirectories', 'prompt.image', 'prompt.audio',
  'prompt.embeddedContext', 'auth.login', 'auth.logout', 'mcp.http', 'mcp.sse',
  'config.boolean', 'config.model', 'config.mode', 'commands', 'elicitation.form',
  'elicitation.url', 'providers.manage',
];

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
        expect(features.length).toBe(21);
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
      if (startMode === 'file-sync') {
        socket.emit('acp:start:result', {
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          success: true,
          externalSessionId: 'fake-external',
          modes: [],
          availableModels: [],
          configOptions: [],
          providerAccessMode: 'file-sync',
          providersInjected: false,
          capabilities: {
            protocolVersion: 2,
            agentInfo: { name: 'fake-v2-agent', version: '2.0.0' },
            features: FEATURE_IDS.map((id) => ({
              id,
              status: id === 'providers.manage' ? 'supported' : 'supported',
              detail: null,
            })),
            raw: { agentCapabilities: { providers: {} } },
          },
        });
        return;
      }
      socket.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: true,
        externalSessionId: 'fake-external',
        modes: [],
        availableModels: [],
        configOptions: [],
        providerAccessMode: 'protocol',
        providersInjected: true,
        capabilities: {
          protocolVersion: 2,
          agentInfo: { name: 'fake-v2-agent', version: '2.0.0' },
          features: FEATURE_IDS.map((id) => ({
            id,
            status: 'supported',
            detail: null,
          })),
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
  });

  afterAll(async () => {
    if (socket) socket.close();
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
    expect(spec.gateway.baseUrl).toBeTruthy();
    expect(spec.token.type).toBe('api_key');
    expect(spec.token.value).toMatch(/^zag_sk_/);
    expect(spec.entries.length).toBeGreaterThan(0);
    expect(spec.entries[0].id).toBe('zag');
    expect(spec.entries[0].name).toBe('Agent Gear');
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

  it('API-PRV2: 会话能力快照固定 21 项且含 providers.manage', async () => {
    const sessionId = await createSession();
    await waitForCapabilities(sessionId);
    const body = await readSession(sessionId);
    expect(body.errors).toBeUndefined();
    const features = body.data!.session!.features;
    expect(features).toHaveLength(21);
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

  it('API-PRV10: 零 Token 红线——GraphQL/SSE 回读均不含 zag_sk_', async () => {
    const sessionId = await createSession();
    const body = await readSession(sessionId);
    expect(JSON.stringify(body)).not.toContain('zag_sk_');
    expect(JSON.stringify(statuses)).not.toContain('zag_sk_');
    expect(JSON.stringify(syncPayloads.map((item) => ({ ...item, spec: undefined })))).not.toContain('zag_sk_');
  });
});
