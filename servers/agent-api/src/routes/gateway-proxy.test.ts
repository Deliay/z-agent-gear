import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

const hoisted = vi.hoisted(() => {
  const handlers: Array<(channel: string, message: string) => void> = [];
  const subscriber = {
    subscribe: vi.fn().mockResolvedValue('OK'),
    on: vi.fn((event: string, cb: (channel: string, message: string) => void) => {
      if (event === 'message') handlers.push(cb);
    }),
    off: vi.fn((event: string, cb: (channel: string, message: string) => void) => {
      if (event !== 'message') return;
      const idx = handlers.indexOf(cb);
      if (idx >= 0) handlers.splice(idx, 1);
    }),
    unsubscribe: vi.fn().mockResolvedValue('OK'),
    disconnect: vi.fn(),
  };
  const redis = {
    duplicate: vi.fn(() => subscriber),
    publish: vi.fn(async (_channel: string, _message: string) => 1),
  };
  return { handlers, subscriber, redis };
});

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(() => hoisted.redis),
}));

vi.mock('../services/auth.js', () => ({
  verifyToken: vi.fn(),
}));

vi.mock('../models/user.js', () => ({
  User: { findById: vi.fn() },
}));
vi.mock('../models/controller.js', () => ({
  Controller: { findOne: vi.fn() },
}));
vi.mock('../models/gateway.js', () => ({
  Gateway: { findOne: vi.fn() },
}));
vi.mock('../models/workspace.js', () => ({
  Workspace: { findById: vi.fn(), findOne: vi.fn() },
}));
vi.mock('../models/tenant-member.js', () => ({
  TenantMember: { findOne: vi.fn() },
}));
vi.mock('../models/workspace-member.js', () => ({
  WorkspaceMember: { findOne: vi.fn() },
}));

import { verifyToken } from '../services/auth.js';
import { User } from '../models/user.js';
import { Controller } from '../models/controller.js';
import { Gateway } from '../models/gateway.js';
import { Workspace } from '../models/workspace.js';
import { TenantMember } from '../models/tenant-member.js';
import { WorkspaceMember } from '../models/workspace-member.js';
import { config } from '../config/index.js';
import { signGatewayPreviewToken } from '../services/gateway-preview-token.js';
import {
  authenticateExpressUser,
  gatewayProxyRouter,
  RESPONSE_CHANNEL,
} from './gateway-proxy.js';

const USER_A = '000000000000000000000001';
const TENANT_A = '000000000000000000000002';
const WS_NORMAL = '000000000000000000000003';
const WS_GLOBAL = '000000000000000000000007';
const CTRL_ID = '000000000000000000000004';
const USER_B = '000000000000000000000009';
const TENANT_B = '000000000000000000000010';

let server: Server;
let baseUrl: string;

type Handler = (filter: Record<string, unknown>) => unknown;
function setLean(target: ReturnType<typeof vi.fn>, resolve: Handler) {
  target.mockImplementation((filter: Record<string, unknown>) => ({
    lean: async () => resolve(filter),
    select: () => ({ lean: async () => resolve(filter) }),
  }));
}

const state = {
  users: new Map<string, Record<string, unknown>>(),
  controller: null as Record<string, unknown> | null,
  tenantMembers: new Map<string, Record<string, unknown>>(),
  workspaceMembers: new Set<string>(),
  workspaces: new Map<string, Record<string, unknown>>(),
  gateway: null as Record<string, unknown> | null,
};

function resetAuthMocks() {
  vi.mocked(verifyToken).mockImplementation((token: string) => {
    if (token === 'token-a') return { userId: USER_A } as never;
    if (token === 'token-b') return { userId: USER_B } as never;
    throw new Error('invalid token');
  });
  vi.mocked(User.findById).mockImplementation((id: unknown) => ({
    select: vi.fn().mockResolvedValue(state.users.get(String(id)) ?? null),
  }) as never);
}

function publishBodyText(body: Buffer | string): string {
  return typeof body === 'string' ? body : body.toString('utf8');
}

async function waitForCommand(timeoutMs = 1500): Promise<{ requestId: string; command: Record<string, any> }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const calls = hoisted.redis.publish.mock.calls.filter((call) => call[0] === 'port-forward:command');
    if (calls.length > 0) {
      const body = JSON.parse(publishBodyText(calls[calls.length - 1]![1] as string));
      return { requestId: body.requestId, command: body };
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timeout waiting for port-forward:command publish');
}

function deliverResponse(
  requestId: string,
  payload: { statusCode?: number; headers?: Record<string, string | string[]>; body?: Buffer | string },
): void {
  const bodyBase64 = Buffer.isBuffer(payload.body)
    ? payload.body.toString('base64')
    : payload.body !== undefined
      ? Buffer.from(payload.body).toString('base64')
      : '';
  for (const handler of [...hoisted.handlers]) {
    handler(
      RESPONSE_CHANNEL,
      JSON.stringify({
        requestId,
        statusCode: payload.statusCode ?? 200,
        headers: payload.headers ?? {},
        body: bodyBase64,
      }),
    );
  }
}

async function waitForPublish(timeoutMs = 1500) {
  return waitForCommand(timeoutMs);
}

beforeAll(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: { export: () => {}, shutdown: () => Promise.resolve() } as never })] }));
  const app = express();
  app.use(cookieParser());
  app.use('/api', gatewayProxyRouter);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.handlers.length = 0;
  state.users = new Map([
    [USER_A, { _id: { toString: () => USER_A }, username: 'userA', tenantId: { toString: () => TENANT_A } }],
    [USER_B, { _id: { toString: () => USER_B }, username: 'userB', tenantId: { toString: () => TENANT_B } }],
  ]);
  state.controller = {
    _id: CTRL_ID,
    userId: USER_A,
    tenantId: TENANT_A,
    workspaceId: WS_NORMAL,
    status: 'online',
  };
  state.tenantMembers = new Map([
    [`${TENANT_A}:${USER_A}`, { tenantId: TENANT_A, userId: USER_A, role: 'developer' }],
    [`${TENANT_B}:${USER_B}`, { tenantId: TENANT_B, userId: USER_B, role: 'developer' }],
  ]);
  state.workspaceMembers = new Set([`${WS_NORMAL}:${USER_A}`]);
  state.workspaces = new Map([
    [WS_NORMAL, { _id: WS_NORMAL, tenantId: TENANT_A, type: 'normal' }],
  ]);
  state.gateway = {
    _id: 'gw1',
    controllerId: CTRL_ID,
    name: 'app-main',
    port: 5173,
    status: 'active',
    tenantId: TENANT_A,
  };
  resetAuthMocks();
  setLean(vi.mocked(Controller.findOne), () => state.controller);
  setLean(vi.mocked(Gateway.findOne), () => state.gateway);
  setLean(vi.mocked(TenantMember.findOne), (filter) =>
    state.tenantMembers.get(`${String(filter.tenantId)}:${String(filter.userId)}`) ?? null,
  );
  setLean(vi.mocked(WorkspaceMember.findOne), (filter) =>
    state.workspaceMembers.has(`${String(filter.workspaceId)}:${String(filter.userId)}`)
      ? { workspaceId: filter.workspaceId, userId: filter.userId }
      : null,
  );
  vi.mocked(Workspace.findById).mockImplementation((id: unknown) => ({
    lean: async () => state.workspaces.get(String(id)) ?? null,
  }) as never);
  setLean(vi.mocked(Workspace.findOne), (filter) => {
    for (const ws of state.workspaces.values()) {
      if (String(ws.tenantId) === String(filter.tenantId) && ws.type === filter.type) return ws;
    }
    return null;
  });
  hoisted.redis.publish.mockResolvedValue(1);
  config.gatewayMaxResponseBytes = 20 * 1024 * 1024;
});

afterEach(() => {
  config.gatewayMaxResponseBytes = 20 * 1024 * 1024;
});

function previewToken() {
  return signGatewayPreviewToken({
    userId: USER_A,
    tenantId: TENANT_A,
    workspaceId: WS_NORMAL,
    controllerId: CTRL_ID,
    gatewayName: 'app-main',
  });
}

describe('authenticateExpressUser', () => {
  it('returns id/username/tenantId for Bearer and cookie token', async () => {
    const fromHeader = await authenticateExpressUser({
      headers: { authorization: 'Bearer token-a' },
      cookies: {},
    } as never);
    expect(fromHeader).toEqual({ id: USER_A, username: 'userA', tenantId: TENANT_A });

    const fromCookie = await authenticateExpressUser({
      headers: {},
      cookies: { token: 'token-a' },
    } as never);
    expect(fromCookie?.id).toBe(USER_A);

    const fromRawCookie = await authenticateExpressUser({
      headers: { cookie: 'token=token-a' },
    } as never);
    expect(fromRawCookie?.id).toBe(USER_A);
  });

  it('returns null for anonymous / invalid token / non-Bearer header', async () => {
    expect(await authenticateExpressUser({ headers: {}, cookies: {} } as never)).toBeNull();
    expect(
      await authenticateExpressUser({ headers: { authorization: 'Bearer bad' }, cookies: {} } as never),
    ).toBeNull();
    expect(
      await authenticateExpressUser({ headers: { authorization: 'Basic abc' }, cookies: {} } as never),
    ).toBeNull();
  });
});

describe('gateway proxy routes (Issue #891)', () => {
  it('serves zag-inspector.js only for authenticated users (200 / 401)', async () => {
    const anon = await fetch(`${baseUrl}/api/gateway-assets/zag-inspector.js`);
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: 'Not authenticated' });

    const bearer = await fetch(`${baseUrl}/api/gateway-assets/zag-inspector.js?v=1`, {
      headers: { Authorization: 'Bearer token-a' },
    });
    expect(bearer.status).toBe(200);
    expect(bearer.headers.get('content-type')).toContain('application/javascript');
    expect(bearer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(bearer.headers.get('cache-control')).toContain('private');
    const script = await bearer.text();
    expect(Buffer.byteLength(script, 'utf8')).toBeLessThanOrEqual(25 * 1024);
    expect(script).toContain('zag:setInspectMode');
    expect(script).toContain('history.replaceState');

    const cookie = await fetch(`${baseUrl}/api/gateway-assets/zag-inspector.js?v=1`, {
      headers: { Cookie: 'token=token-a' },
    });
    expect(cookie.status).toBe(200);
  });

  it('returns 302 for no-slash GET/HEAD after auth/authorize, preserving query; POST forwards root', async () => {
    const anon = await fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main`, { redirect: 'manual' });
    expect(anon.status).toBe(401);

    const crossTenant = await fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main`, {
      redirect: 'manual',
      headers: { Authorization: 'Bearer token-b' },
    });
    expect(crossTenant.status).toBe(403);
    expect(await crossTenant.json()).toEqual({ error: 'Forbidden' });

    const issued = previewToken();
    const redirect = await fetch(
      `${baseUrl}/api/gateway/${CTRL_ID}/app-main?foo=1&__zag_preview=1&__zag_pt=${issued.token}`,
      { redirect: 'manual', headers: { Authorization: 'Bearer token-a' } },
    );
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe(
      `/api/gateway/${CTRL_ID}/app-main/?foo=1&__zag_preview=1&__zag_pt=${issued.token}`,
    );

    const head = await fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main?a=2`, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { Authorization: 'Bearer token-a' },
    });
    expect(head.status).toBe(302);
    expect(head.headers.get('location')).toBe(`/api/gateway/${CTRL_ID}/app-main/?a=2`);

    const postPromise = fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-a', 'Content-Type': 'application/json' },
      body: '{"root":true}',
    });
    const { requestId, command } = await waitForPublish();
    expect(command.method).toBe('POST');
    expect(command.path).toBe('/');
    expect(Buffer.from(command.body, 'base64').toString('utf8')).toBe('{"root":true}');
    deliverResponse(requestId, { statusCode: 201, headers: { 'content-type': 'text/plain' }, body: 'ok' });
    const postRes = await postPromise;
    expect(postRes.status).toBe(201);
    expect(await postRes.text()).toBe('ok');
  });

  it('normal access passes through HTML bytes/headers with zero injection or rewriting', async () => {
    const html = '<!doctype html><html><body><main>hi</main></body></html>';
    const responsePromise = fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main/`, {
      headers: {
        Authorization: 'Bearer token-a',
        Cookie: 'token=token-a; app=1',
        'X-App-Header': 'keep-me',
      },
    });
    const { requestId, command } = await waitForPublish();
    expect(command.headers.authorization).toBeUndefined();
    expect(command.headers.cookie).toBe('app=1');
    expect(command.headers['x-app-header']).toBe('keep-me');
    deliverResponse(requestId, {
      statusCode: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
        etag: '"v1"',
        'cache-control': 'public, max-age=3600',
      },
      body: html,
    });
    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(html);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'self'; frame-ancestors 'none'");
    expect(res.headers.get('etag')).toBe('"v1"');
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('preview access injects script and rewrites security headers; strips internal params/headers', async () => {
    const html = '<!doctype html><html><body><main>hi</main></body></html>';
    const issued = previewToken();
    const responsePromise = fetch(
      `${baseUrl}/api/gateway/${CTRL_ID}/app-main/app/page?import&raw&q=a%20b&__zag_preview=1&__zag_pt=${issued.token}`,
      {
        headers: {
          Authorization: 'Bearer token-a',
          Cookie: 'token=token-a; app=1',
          'X-Zag-Preview': '1',
          'X-Zag-Preview-Token': issued.token,
          'X-Workspace-Id': WS_NORMAL,
          'X-App-Header': 'keep-me',
        },
      },
    );
    const { requestId, command } = await waitForPublish();
    expect(command.path).toBe('/app/page?import&raw&q=a%20b');
    expect(command.headers['x-zag-preview']).toBeUndefined();
    expect(command.headers['x-zag-preview-token']).toBeUndefined();
    expect(command.headers['x-workspace-id']).toBeUndefined();
    expect(command.headers.authorization).toBeUndefined();
    expect(command.headers.cookie).toBe('app=1');
    expect(command.headers['x-app-header']).toBe('keep-me');
    expect(command.headers.host).toBeUndefined();
    expect(command.headers['transfer-encoding']).toBeUndefined();
    expect(command.headers['accept-encoding']).toBe('identity');

    deliverResponse(requestId, {
      statusCode: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
        etag: '"v1"',
        'cache-control': 'public, max-age=3600',
      },
      body: html,
    });
    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(res.headers.get('x-frame-options')).toBeNull();
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src[^;]*'self'/);
    const text = await res.text();
    expect(text).toContain('data-zag-inspector="1"');
    expect(text).toContain(`data-zag-token="${issued.previewNonce}"`);
    expect(text).toContain(`data-zag-base-path="/api/gateway/${CTRL_ID}/app-main/"`);
    expect(Number(res.headers.get('content-length'))).toBe(Buffer.byteLength(text, 'utf8'));
  });

  it('preview access passes non-HTML bytes untouched and decompresses gzip HTML', async () => {
    const issued = previewToken();
    const jsonPromise = fetch(
      `${baseUrl}/api/gateway/${CTRL_ID}/app-main/api/data?__zag_preview=1&__zag_pt=${issued.token}`,
      { headers: { Authorization: 'Bearer token-a' } },
    );
    const first = await waitForPublish();
    const jsonBytes = Buffer.from('{"ok":true}');
    deliverResponse(first.requestId, {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: jsonBytes,
    });
    const jsonRes = await jsonPromise;
    hoisted.redis.publish.mockClear();
    const jsonText = await jsonRes.text();
    expect(jsonText).toBe('{"ok":true}');
    expect(jsonText).not.toContain('zag-inspector');

    hoisted.redis.publish.mockClear();
    const html = '<html><body>gz</body></html>';
    const gzipPromise = fetch(
      `${baseUrl}/api/gateway/${CTRL_ID}/app-main/gzip-html?__zag_preview=1&__zag_pt=${issued.token}`,
      { headers: { Authorization: 'Bearer token-a' } },
    );
    const second = await waitForPublish();
    deliverResponse(second.requestId, {
      statusCode: 200,
      headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
      body: gzipSync(Buffer.from(html)),
    });
    const gzipRes = await gzipPromise;
    expect(gzipRes.headers.get('content-encoding')).toBeNull();
    const text = await gzipRes.text();
    expect(text).not.toContain('Content-Encoding');
    expect(text).toContain('zag-inspector.js');
    expect(text).toContain('gz');
  });

  it('rejects forged preview token / mismatched workspace with 403', async () => {
    const issued = previewToken();
    const forged = await fetch(
      `${baseUrl}/api/gateway/${CTRL_ID}/app-main/?__zag_preview=1&__zag_pt=not-a-token`,
      { headers: { Authorization: 'Bearer token-a' } },
    );
    expect(forged.status).toBe(403);
    expect(await forged.json()).toEqual({ error: 'Invalid preview token' });

    const badWorkspace = await fetch(
      `${baseUrl}/api/gateway/${CTRL_ID}/app-main/?__zag_preview=1&__zag_pt=${issued.token}`,
      { headers: { Authorization: 'Bearer token-a', 'X-Workspace-Id': WS_GLOBAL } },
    );
    expect(badWorkspace.status).toBe(403);
  });

  it('preserves multi-value response headers and rejects > max response bytes with 502', async () => {
    const multiPromise = fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main/binary`, {
      headers: { Authorization: 'Bearer token-a' },
    });
    const first = await waitForPublish();
    deliverResponse(first.requestId, {
      statusCode: 200,
      headers: { 'content-type': 'image/png', 'set-cookie': ['a=1', 'b=2'] },
      body: Buffer.from([1, 2, 3, 255]),
    });
    const multiRes = await multiPromise;
    expect(multiRes.status).toBe(200);
    expect([...multiRes.headers.getSetCookie()]).toEqual(['a=1', 'b=2']);
    expect(Buffer.from(await multiRes.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 255]));

    hoisted.redis.publish.mockClear();
    config.gatewayMaxResponseBytes = 16;
    const hugePromise = fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main/huge`, {
      headers: { Authorization: 'Bearer token-a' },
    });
    const second = await waitForPublish();
    deliverResponse(second.requestId, {
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.alloc(17, 1),
    });
    const hugeRes = await hugePromise;
    expect(hugeRes.status).toBe(502);
    expect(await hugeRes.json()).toEqual({ error: 'Bad gateway' });
  });

  it('forwards POST JSON request body intact (express.json not pre-consuming stream)', async () => {
    const payload = '{"hello":"world","n":42}';
    const responsePromise = fetch(`${baseUrl}/api/gateway/${CTRL_ID}/app-main/echo?k=v`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-a', 'Content-Type': 'application/json' },
      body: payload,
    });
    const { requestId, command } = await waitForPublish();
    expect(command.path).toBe('/echo?k=v');
    expect(command.headers['content-type']).toBe('application/json');
    expect(command.headers.authorization).toBeUndefined();
    expect(Buffer.from(command.body, 'base64').toString('utf8')).toBe(payload);
    deliverResponse(requestId, {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ok: true }),
    });
    const res = await responsePromise;
    expect(res.status).toBe(200);
  });
});
