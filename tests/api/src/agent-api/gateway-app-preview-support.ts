import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { WebSocket, WebSocketServer } from 'ws';
import {
  AGENT_API_BASE,
  CONTROLLER_API_URL,
  gql,
  HAS_MONGO as CONTROL_PLANE_HAS_MONGO,
  mongoDb,
  personalWorkspaceId,
  redis,
  waitFor,
} from '../support/control-plane.js';
import { createFrontUser } from '../support/front-users.js';

export { AGENT_API_BASE, CONTROLLER_API_URL, gql, mongoDb, personalWorkspaceId, redis, waitFor };
export { createFrontUser };

export const HAS_MONGO = CONTROL_PLANE_HAS_MONGO;
export const HAS_REDIS = Boolean(process.env.REDIS_URL);

export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 255]);
export const STREAM_BODY = 'stream-ok';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function getUnusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
  });
}

export async function addTeamMemberByUsername(
  adminToken: string,
  workspaceHeader: string,
  tenantId: string,
  username: string,
  role: 'admin' | 'developer',
): Promise<{ id: string; username: string }> {
  const res = await gql<{ addTenantMember: { id: string; username: string; role: string } }>(
    `mutation AddTenantMember($tenantId: ID!, $username: String!, $role: TenantRole) {
      addTenantMember(tenantId: $tenantId, username: $username, role: $role) { id username role }
    }`,
    { tenantId, username, role },
    adminToken,
    { 'x-workspace-id': workspaceHeader },
  );
  if (res.errors?.length) throw new Error(`addTenantMember failed: ${res.errors[0].message}`);
  return res.data!.addTenantMember;
}

export async function addWorkspaceMemberByUserId(
  adminToken: string,
  workspaceId: string,
  userId: string,
): Promise<void> {
  const res = await gql<{ addTenantWorkspaceMember: { id: string } }>(
    `mutation AddWorkspaceMember($workspaceId: ID!, $userId: ID!) {
      addTenantWorkspaceMember(workspaceId: $workspaceId, userId: $userId) { id }
    }`,
    { workspaceId, userId },
    adminToken,
    { 'x-workspace-id': workspaceId },
  );
  if (res.errors?.length) throw new Error(`addTenantWorkspaceMember failed: ${res.errors[0].message}`);
}

// ---------------------------------------------------------------------------
// Fake controller（modern / legacy）
// ---------------------------------------------------------------------------

export interface GatewayFakeController {
  controllerId: string;
  rawKey: string;
  client: ClientSocket;
  mode: 'modern' | 'legacy';
  createEvents: Array<{ tunnelId: string; port: number; at: number; raw: Record<string, any> }>;
  dataEvents: Array<{ requestId: string; path: string; at: number }>;
  timeline: Array<{ type: 'data' | 'response'; requestId: string; at: number }>;
  stop(): void;
  reconnect(): Promise<void>;
}

export interface RegisterGatewayFakeControllerOptions {
  token: string;
  mode: 'modern' | 'legacy';
  workspaceId?: string;
  hostname?: string;
  responseDelayMs?: number;
}

function waitForSocketEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 10_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for controller event ${event}`));
    }, timeoutMs);
    const handler = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };
    socket.once(event, handler);
  });
}

function normalizeHeaders(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === 'string') out[key.toLowerCase()] = value;
    else if (Array.isArray(value)) out[key.toLowerCase()] = value.filter((item): item is string => typeof item === 'string');
  }
  return out;
}

function buildLegacyHttpResponse(pathWithQuery: string): string {
  const pathname = new URL(pathWithQuery, 'http://localhost').pathname;
  let body = 'ok';
  if (pathname.startsWith('/echo-id/')) {
    body = decodeURIComponent(pathname.slice('/echo-id/'.length).split('/')[0] ?? 'id') || 'id';
  }
  return `HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

export async function registerGatewayFakeController(
  options: RegisterGatewayFakeControllerOptions,
): Promise<GatewayFakeController> {
  const headers: Record<string, string> = {};
  if (options.workspaceId) headers['x-workspace-id'] = options.workspaceId;
  const keyRes = await gql<{ createControllerKey: { rawKey: string; key: { id: string } } }>(
    `mutation CreateGatewayKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) { key { id name } rawKey }
    }`,
    {
      input: {
        name: `gwapi-${options.mode}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'local',
      },
    },
    options.token,
    headers,
  );
  if (keyRes.errors?.length) {
    throw new Error(`createControllerKey failed: ${keyRes.errors[0].message}`);
  }
  const rawKey = keyRes.data!.createControllerKey.rawKey;

  const createEvents: GatewayFakeController['createEvents'] = [];
  const dataEvents: GatewayFakeController['dataEvents'] = [];
  const timeline: GatewayFakeController['timeline'] = [];

  const state: {
    client: ClientSocket;
    controllerId: string;
    localWs: Map<string, WebSocket>;
    stopped: boolean;
  } = {
    client: null as unknown as ClientSocket,
    controllerId: '',
    localWs: new Map(),
    stopped: false,
  };

  const responseDelayMs = options.responseDelayMs ?? 0;

  function attachHandlers(socket: ClientSocket): void {
    socket.on('port-forward:create', (payload: { tunnelId: string; port: number }) => {
      createEvents.push({ tunnelId: payload.tunnelId, port: payload.port, at: Date.now(), raw: payload });
      if (options.mode === 'legacy') {
        socket.emit('port-forward:created', { tunnelId: payload.tunnelId, success: true });
      }
    });

    socket.on('port-forward:data', (payload: { tunnelId: string; data: string }) => {
      let parsed: Record<string, any>;
      try {
        parsed = JSON.parse(Buffer.from(payload.data, 'base64').toString('utf8'));
      } catch {
        return;
      }
      if (parsed.type !== 'http-request' || options.mode !== 'legacy') return;
      const requestId = String(parsed.requestId);
      const requestPath = String(parsed.path ?? '/');
      const receivedAt = Date.now();
      dataEvents.push({ requestId, path: requestPath, at: receivedAt });
      timeline.push({ type: 'data', requestId, at: receivedAt });
      setTimeout(() => {
        if (state.stopped) return;
        const rawHttp = buildLegacyHttpResponse(requestPath);
        const responseJson = JSON.stringify({
          type: 'http-response',
          requestId,
          body: Buffer.from(rawHttp).toString('base64'),
        });
        timeline.push({ type: 'response', requestId, at: Date.now() });
        socket.emit('port-forward:data', {
          tunnelId: payload.tunnelId,
          data: Buffer.from(responseJson).toString('base64'),
        });
      }, responseDelayMs);
    });

    // Modern concurrent HTTP
    socket.on('port-forward:http:request', (payload: {
      requestId: string;
      port: number;
      method: string;
      path: string;
      headers?: Record<string, string | string[]>;
      body?: string;
    }) => {
      if (options.mode !== 'modern') return;
      const bodyBuffer = payload.body ? Buffer.from(payload.body, 'base64') : undefined;
      const outgoingHeaders: Record<string, string | string[]> = { ...(payload.headers ?? {}) };
      delete (outgoingHeaders as Record<string, unknown>).host;
      delete (outgoingHeaders as Record<string, unknown>).connection;
      if (bodyBuffer) outgoingHeaders['content-length'] = String(bodyBuffer.byteLength);
      else if (payload.method === 'GET' || payload.method === 'HEAD') {
        delete outgoingHeaders['content-length'];
        delete outgoingHeaders['content-type'];
      }
      const respondError = () => {
        const body = Buffer.from(JSON.stringify({ error: 'Bad gateway' })).toString('base64');
        socket.emit('port-forward:http:response', {
          requestId: payload.requestId,
          statusCode: 502,
          headers: { 'content-type': 'application/json' },
          body,
          error: 'Bad gateway',
        });
      };
      let settled = false;
      const finishError = () => {
        if (settled) return;
        settled = true;
        respondError();
      };
      let req: http.ClientRequest;
      try {
        req = http.request(
          {
            host: '127.0.0.1',
            port: payload.port,
            method: payload.method,
            path: payload.path,
            headers: outgoingHeaders,
          },
          (res) => {
            const chunks: Buffer[] = [];
            let total = 0;
            let aborted = false;
            res.on('data', (chunk: Buffer | string) => {
              if (aborted) return;
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              total += buf.byteLength;
              if (total > 20 * 1024 * 1024) {
                aborted = true;
                res.destroy();
                req.destroy();
                finishError();
                return;
              }
              chunks.push(buf);
            });
            res.on('end', () => {
              if (settled || aborted) return;
              settled = true;
              socket.emit('port-forward:http:response', {
                requestId: payload.requestId,
                statusCode: res.statusCode ?? 502,
                headers: normalizeHeaders(res.headers),
                body: Buffer.concat(chunks).toString('base64'),
              });
            });
            res.on('error', finishError);
          },
        );
      } catch {
        finishError();
        return;
      }
      req.on('error', finishError);
      req.setTimeout(30_000, () => {
        req.destroy();
        finishError();
      });
      if (bodyBuffer) req.write(bodyBuffer);
      req.end();
    });

    // Modern WS / HMR
    socket.on('port-forward:ws:open', (payload: {
      streamId: string;
      port: number;
      path: string;
      headers?: Record<string, string | string[]>;
      protocols?: string[];
    }) => {
      if (options.mode !== 'modern') return;
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(payload.headers ?? {})) {
        const lower = key.toLowerCase();
        if (
          lower === 'host' ||
          lower === 'connection' ||
          lower === 'upgrade' ||
          lower.startsWith('sec-websocket-')
        ) {
          continue;
        }
        if (typeof value === 'string') headers[key] = value;
      }
      let local: WebSocket;
      try {
        local = new WebSocket(
          `ws://127.0.0.1:${payload.port}${payload.path}`,
          payload.protocols && payload.protocols.length > 0 ? payload.protocols : undefined,
          { headers },
        );
      } catch {
        socket.emit('port-forward:ws:opened', {
          streamId: payload.streamId,
          accepted: false,
          statusCode: 502,
          error: 'Bad gateway',
        });
        return;
      }
      let settled = false;
      const fail = (statusCode = 502, error = 'Bad gateway') => {
        if (settled) return;
        settled = true;
        state.localWs.delete(payload.streamId);
        try {
          local.terminate();
        } catch {
          // ignore
        }
        socket.emit('port-forward:ws:opened', {
          streamId: payload.streamId,
          accepted: false,
          statusCode,
          error,
        });
      };
      local.on('open', () => {
        settled = true;
        state.localWs.set(payload.streamId, local);
        socket.emit('port-forward:ws:opened', {
          streamId: payload.streamId,
          accepted: true,
          headers: local.protocol ? { 'sec-websocket-protocol': local.protocol } : {},
        });
      });
      local.on('unexpected-response', (_req, res) => {
        res.resume();
        fail(res.statusCode && res.statusCode >= 400 ? 502 : 502, 'Bad gateway');
      });
      local.on('message', (data, isBinary) => {
        let buffer: Buffer;
        if (Array.isArray(data)) buffer = Buffer.concat(data.map((item) => Buffer.from(item)));
        else if (Buffer.isBuffer(data)) buffer = data;
        else buffer = Buffer.from(data as ArrayBuffer);
        socket.emit('port-forward:ws:data', {
          streamId: payload.streamId,
          data: buffer.toString('base64'),
          isBinary: Boolean(isBinary),
        });
      });
      local.on('error', () => {
        if (!settled) fail(502, 'Bad gateway');
      });
      local.on('close', (code, reason) => {
        if (!settled) {
          fail(502, 'Bad gateway');
          return;
        }
        state.localWs.delete(payload.streamId);
        socket.emit('port-forward:ws:close', {
          streamId: payload.streamId,
          code,
          reason: reason ? reason.toString() : '',
        });
      });
    });

    socket.on('port-forward:ws:data', (payload: { streamId: string; data: string; isBinary?: boolean }) => {
      const local = state.localWs.get(payload.streamId);
      if (!local || local.readyState !== WebSocket.OPEN) return;
      try {
        local.send(Buffer.from(payload.data, 'base64'), { binary: Boolean(payload.isBinary) });
      } catch {
        // ignore
      }
    });

    socket.on('port-forward:ws:close', (payload: { streamId: string; code?: number; reason?: string }) => {
      const local = state.localWs.get(payload.streamId);
      if (!local) return;
      state.localWs.delete(payload.streamId);
      try {
        local.close(payload.code ?? 1000, payload.reason ?? '');
      } catch {
        local.terminate();
      }
    });
  }

  async function connectAndRegister(): Promise<{ socket: ClientSocket; controllerId: string }> {
    const socket = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    attachHandlers(socket);
    const registered = waitForSocketEvent<{ controllerId: string }>(socket, 'registered', 10_000);
    socket.emit('register', {
      key: rawKey,
      hostname: options.hostname ?? `gwapi-${options.mode}-${Date.now()}`,
      version: '2.18.0',
      ...(options.mode === 'modern'
        ? { gatewayCapabilities: { concurrentHttp: true, wsProxy: true } }
        : {}),
    });
    const data = await registered;
    return { socket, controllerId: data.controllerId };
  }

  const first = await connectAndRegister();
  state.client = first.socket;
  state.controllerId = first.controllerId;

  const fake: GatewayFakeController = {
    get client() {
      return state.client;
    },
    set client(value: ClientSocket) {
      state.client = value;
    },
    controllerId: state.controllerId,
    rawKey,
    mode: options.mode,
    createEvents,
    dataEvents,
    timeline,
    stop() {
      state.stopped = true;
      for (const local of state.localWs.values()) {
        try {
          local.terminate();
        } catch {
          // ignore
        }
      }
      state.localWs.clear();
      try {
        state.client?.disconnect();
      } catch {
        // ignore
      }
    },
    async reconnect() {
      try {
        state.client?.disconnect();
      } catch {
        // ignore
      }
      await sleep(120);
      const next = await connectAndRegister();
      state.client = next.socket;
      fake.client = next.socket;
      if (next.controllerId !== fake.controllerId) {
        // key 绑定同一 Controller 行（findOneAndUpdate { keyId }），正常应保持同一 id
        throw new Error(`controller id changed on reconnect: ${fake.controllerId} -> ${next.controllerId}`);
      }
    },
  };
  return fake;
}

// ---------------------------------------------------------------------------
// Mock Dev Server（HTTP + WS / HMR）
// ---------------------------------------------------------------------------

export interface MockDevServer {
  port: number;
  baseUrl: string;
  html: string;
  requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; upgrade?: boolean }>;
  hmrRequests: Array<{ url: string; headers: http.IncomingHttpHeaders }>;
  wsCloseEvents: Array<{ url: string; code: number; reason: string }>;
  close(): Promise<void>;
}

export async function startMockDevServer(): Promise<MockDevServer> {
  const html =
    '<!doctype html><html><head><title>Mock App</title></head><body>' +
    '<main><h1 id="title" class="hero">Hello Preview</h1><p class="desc">Mock dev server</p>' +
    '<button id="pick-me" class="btn btn-primary">Pick me</button></main></body></html>';
  const requests: MockDevServer['requests'] = [];
  const hmrRequests: MockDevServer['hmrRequests'] = [];
  const wsCloseEvents: MockDevServer['wsCloseEvents'] = [];
  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Set<WebSocket>();

  const server = http.createServer((req, res) => {
    const urlStr = req.url ?? '/';
    requests.push({ method: req.method ?? 'GET', url: urlStr, headers: req.headers });
    const url = new URL(urlStr, 'http://localhost');
    const pathname = url.pathname;

    if (pathname === '/' || pathname === '/app/page' || pathname === '/html') {
      if (req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '9' });
        res.end('root-post');
        return;
      }
      const body = Buffer.from(html);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
        etag: '"v1"',
        'cache-control': 'public, max-age=3600',
        'content-length': String(body.byteLength),
      });
      res.end(body);
      return;
    }
    if (pathname === '/gzip-html') {
      const compressed = gzipSync(Buffer.from(html));
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-encoding': 'gzip',
        'content-length': String(compressed.byteLength),
      });
      res.end(compressed);
      return;
    }
    if (pathname === '/api/data') {
      const body = Buffer.from('{"ok":true}');
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(body.byteLength) });
      res.end(body);
      return;
    }
    if (pathname === '/api/stream') {
      const body = Buffer.from(STREAM_BODY);
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(body.byteLength) });
      res.end(body);
      return;
    }
    if (pathname === '/binary') {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': String(PNG_BYTES.byteLength),
        'set-cookie': ['a=1', 'b=2'],
      });
      res.end(PNG_BYTES);
      return;
    }
    if (pathname === '/echo' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const bodyText = Buffer.concat(chunks).toString('utf8');
        const out = Buffer.from(
          JSON.stringify({
            url: urlStr,
            contentType: req.headers['content-type'],
            body: bodyText,
          }),
        );
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(out.byteLength) });
        res.end(out);
      });
      return;
    }
    if (pathname === '/slow') {
      const ms = Number(url.searchParams.get('ms') ?? '0');
      const id = url.searchParams.get('id') ?? '';
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(Buffer.byteLength(id)) });
        res.end(id);
      }, Number.isFinite(ms) ? ms : 0);
      return;
    }
    if (pathname === '/huge') {
      const body = Buffer.alloc(21 * 1024 * 1024, 1);
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(body.byteLength),
      });
      res.end(body);
      return;
    }
    if (pathname.startsWith('/echo-id/')) {
      const id = decodeURIComponent(pathname.slice('/echo-id/'.length).split('/')[0] ?? 'id') || 'id';
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(Buffer.byteLength(id)) });
      res.end(id);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });

  server.on('upgrade', (req, socket, head) => {
    const urlStr = req.url ?? '/';
    const url = new URL(urlStr, 'http://localhost');
    requests.push({ method: 'GET', url: urlStr, headers: req.headers, upgrade: true });
    if (url.pathname !== '/hmr') {
      socket.destroy();
      return;
    }
    hmrRequests.push({ url: urlStr, headers: req.headers });
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, urlStr);
    });
  });

  wss.on('connection', (ws, req, reqUrl) => {
    sockets.add(ws);
    ws.on('message', (data, isBinary) => {
      ws.send(data, { binary: isBinary });
    });
    ws.on('close', (code, reason) => {
      sockets.delete(ws);
      wsCloseEvents.push({ url: String(reqUrl ?? req?.url ?? ''), code, reason: reason ? reason.toString() : '' });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    html,
    requests,
    hmrRequests,
    wsCloseEvents,
    async close() {
      for (const client of sockets) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      sockets.clear();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// ---------------------------------------------------------------------------
// WS Upgrade client helper
// ---------------------------------------------------------------------------

export interface RawWsUpgradeResult {
  upgraded: boolean;
  ws?: WebSocket;
  protocol?: string;
  statusCode?: number;
  body?: string;
  responseHeaders?: http.IncomingHttpHeaders;
}

export function openRawWsUpgrade(
  url: string,
  headers: Record<string, string> = {},
  protocols?: string[],
  timeoutMs = 12_000,
): Promise<RawWsUpgradeResult> {
  return new Promise((resolve) => {
    const ws = protocols && protocols.length > 0
      ? new WebSocket(url, protocols, { headers })
      : new WebSocket(url, { headers });
    let settled = false;
    const done = (result: RawWsUpgradeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      done({ upgraded: false, statusCode: 0, body: 'timeout' });
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }, timeoutMs);
    ws.on('open', () => {
      done({ upgraded: true, ws, protocol: ws.protocol });
    });
    ws.on('unexpected-response', (req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        done({
          upgraded: false,
          statusCode: res.statusCode,
          body: Buffer.concat(chunks).toString('utf8'),
          responseHeaders: res.headers,
        });
        req.destroy();
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      });
    });
    ws.on('error', () => {
      // unexpected-response 后也会触发 error；延迟确认无响应才返回错误
      setTimeout(() => {
        if (!settled) done({ upgraded: false, statusCode: 0, body: 'error' });
      }, 20);
    });
  });
}

// ---------------------------------------------------------------------------
// Session / MCP / controllers 辅助
// ---------------------------------------------------------------------------

const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id controllerId status } }
  }
`;

const DELETE_SESSION = `
  mutation DeleteSession($id: ID!) { deleteSession(id: $id) }
`;

export interface SessionFixture {
  sessionId: string;
  workspaceId: string;
  mcpToken: string;
}

export async function createSessionForController(
  controller: GatewayFakeController,
  token: string,
  controllerId: string,
  options: { workspaceHeaders?: Record<string, string>; workspacePath?: string } = {},
): Promise<SessionFixture> {
  const headers = options.workspaceHeaders ?? {};
  const wsRes = await gql<{ createWorkspace: { id: string } }>(
    CREATE_WORKSPACE,
    {
      input: {
        controllerId,
        path: options.workspacePath ?? `/tmp/gwapi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      },
    },
    token,
    headers,
  );
  if (wsRes.errors?.length || !wsRes.data?.createWorkspace?.id) {
    throw new Error(`createWorkspace failed: ${JSON.stringify(wsRes.errors ?? wsRes.data)}`);
  }
  const workspaceId = wsRes.data.createWorkspace.id;
  const startEvent = waitForSocketEvent<Record<string, any>>(controller.client, 'acp:start', 15_000);
  const sessionRes = await gql<{ createSession: { session: { id: string } } }>(
    CREATE_SESSION,
    {
      input: {
        controllerId,
        workspaceId,
        acpServerType: 'opencode',
        mcpServerIds: [],
      },
    },
    token,
    headers,
  );
  if (sessionRes.errors?.length || !sessionRes.data?.createSession?.session?.id) {
    throw new Error(`createSession failed: ${JSON.stringify(sessionRes.errors ?? sessionRes.data)}`);
  }
  const sessionId = sessionRes.data.createSession.session.id;
  const start = await startEvent;
  const mcpToken = String(start.mcpEndpoint?.token ?? '');
  controller.client.emit('acp:start:result', {
    requestId: start.requestId,
    sessionId,
    success: true,
    externalSessionId: `ext_gwapi_${Date.now()}`,
  });
  await sleep(350);
  return { sessionId, workspaceId, mcpToken };
}

export async function deleteSession(sessionId: string, token: string): Promise<void> {
  await gql(DELETE_SESSION, { id: sessionId }, token).catch(() => undefined);
}

export async function relayMcpJsonRpc(
  controller: GatewayFakeController,
  sessionId: string,
  mcpToken: string,
  serverName: string,
  body: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<{ status: number; body: Record<string, any> }> {
  const requestId = `mcpreq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.client.off('mcp:response', onResponse);
      reject(new Error(`MCP relay timeout for ${serverName}`));
    }, timeoutMs);
    const onResponse = (data: { requestId: string; status: number; body: Record<string, any> }) => {
      if (data.requestId !== requestId) return;
      clearTimeout(timer);
      controller.client.off('mcp:response', onResponse);
      resolve({ status: data.status, body: data.body });
    };
    controller.client.on('mcp:response', onResponse);
    controller.client.emit('mcp:request', {
      requestId,
      sessionId,
      serverName,
      token: mcpToken,
      body,
    });
  });
}

export async function unsetControllerWorkspaceId(controllerId: string): Promise<void> {
  const db = await mongoDb();
  if (!db) throw new Error('unsetControllerWorkspaceId requires MONGODB_URI');
  // 直写白名单：仅模拟历史存量个人控制器 workspaceId == null（本用例专属控制器）
  const result = await db.collection('controllers').updateOne(
    { _id: new (await import('mongoose')).default.Types.ObjectId(controllerId) },
    { $set: { workspaceId: null } },
  );
  if (result.matchedCount === 0) throw new Error(`controller ${controllerId} not found for legacy fixture`);
}

export async function controllerStatus(controllerId: string, token: string): Promise<string | undefined> {
  const res = await gql<{ controller: { status?: string } }>(
    'query ControllerStatus($id: ID!) { controller(id: $id) { status } }',
    { id: controllerId },
    token,
  );
  return res.data?.controller?.status;
}

export function createGatewayPreviewTokenGql(
  token: string,
  variables: { sessionId?: string; controllerId: string; gatewayName: string },
  workspaceId?: string,
): Promise<{ data?: { createGatewayPreviewToken?: Record<string, any> }; errors?: Array<{ message: string; extensions?: { code?: string } }> }> {
  const headers: Record<string, string> = {};
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  return gql(
    `mutation CreateGatewayPreviewToken($sessionId: ID, $controllerId: ID!, $gatewayName: String!) {
      createGatewayPreviewToken(sessionId: $sessionId, controllerId: $controllerId, gatewayName: $gatewayName) {
        token previewNonce basePath endpoint expiresAt
      }
    }`,
    variables,
    token,
    headers,
  );
}

export function gatewayApiUrl(controllerId: string, name: string, subPath = ''): string {
  return `${AGENT_API_BASE}/api/gateway/${controllerId}/${name}${subPath}`;
}

export { AGENT_API_BASE as AGENT_API_ORIGIN };
