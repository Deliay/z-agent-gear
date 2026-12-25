import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { RecordingExporter } from '../observability/recording-exporter.js';

const hoisted = vi.hoisted(() => {
  const handlers: Array<(channel: string, message: string) => void> = [];
  const subscriber = {
    subscribe: vi.fn().mockResolvedValue('OK'),
    on: vi.fn((event: string, cb: (channel: string, message: string) => void) => {
      if (event === 'message') handlers.push(cb);
    }),
    off: vi.fn(),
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

vi.mock('../services/gateway-auth.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/gateway-auth.js')>();
  return {
    ...actual,
    authenticateGatewayRequest: vi.fn(),
    authorizeControllerGatewayAccess: vi.fn(),
  };
});

import { config } from '../config/index.js';
import {
  GatewayAccessError,
  authenticateGatewayRequest,
  authorizeControllerGatewayAccess,
  type GatewayAuthorizationGrant,
} from '../services/gateway-auth.js';
import {
  WS_C2S_CHANNEL,
  WS_S2C_CHANNEL,
  handleGatewayWsUpgrade,
} from './gateway-ws-proxy.js';

const CTRL_ID = 'ctrl1';
const NAME = 'app-main';
const mem = new RecordingExporter();

let server: http.Server;
let baseUrl: string;
let basePort: number;
const grants: GatewayAuthorizationGrant = {
  controller: { id: CTRL_ID, userId: 'user1', tenantId: 'tenant1', workspaceId: 'ws1' },
  gateway: { id: 'gw1', controllerId: CTRL_ID, name: NAME, port: 5173, status: 'active', tenantId: 'tenant1' },
  preview: null,
};

function publishedOn(channel: string, from = 0): Array<Record<string, any>> {
  return hoisted.redis.publish.mock.calls
    .slice(from)
    .filter((call) => call[0] === channel)
    .map((call) => JSON.parse(call[1] as string));
}

async function waitForPublish(
  channel: string,
  predicate: (payload: Record<string, any>) => boolean = () => true,
  from = 0,
  timeoutMs = 1500,
): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = publishedOn(channel, from).find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timeout waiting for publish on ${channel}`);
}

function emitS2c(payload: Record<string, unknown>): void {
  for (const handler of [...hoisted.handlers]) {
    handler(WS_S2C_CHANNEL, JSON.stringify(payload));
  }
}

interface OpenResult {
  ws?: WebSocket;
  statusCode?: number;
  body?: string;
  reason?: string;
  headers?: Record<string, string | string[] | undefined>;
}

function openWs(
  path: string,
  options: {
    headers?: Record<string, string>;
    protocols?: string[];
  } = {},
): Promise<OpenResult> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${baseUrl}${path}`, options.protocols, {
      headers: options.headers ?? {},
    });
    let settled = false;
    const done = (value: OpenResult) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    ws.on('open', () => {
      done({ ws });
    });
    ws.on('unexpected-response', (req, res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        done({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
          reason: res.statusMessage,
        });
        req.destroy();
        ws.terminate();
      });
    });
    ws.on('error', (err: Error) => {
      // 如果已经收到 unexpected-response，不用重复 resolve；否则也返回错误状态（保留错误文案供协议拒绝断言）
      setTimeout(() => done({ statusCode: 0, body: err?.message ?? 'error' }), 20);
    });
    setTimeout(() => done({ statusCode: 0, body: 'timeout' }), 2000);
  });
}

async function openAccepted(
  path = `/api/gateway/${CTRL_ID}/${NAME}/hmr?token=abc&__zag_preview=1`,
  headers: Record<string, string> = { Authorization: 'Bearer user-jwt' },
  protocols?: string[],
): Promise<{ ws: WebSocket; streamId: string; openPayload: Record<string, any>; from: number }> {
  const from = hoisted.redis.publish.mock.calls.length;
  const resultPromise = openWs(path, { headers, protocols });
  const openPayload = await waitForPublish(WS_C2S_CHANNEL, (p) => p.type === 'open', from);
  emitS2c({
    type: 'opened',
    streamId: openPayload.streamId,
    accepted: true,
    headers: { 'sec-websocket-protocol': protocols?.[0] },
  });
  const result = await resultPromise;
  if (!result.ws) throw new Error(`ws not opened: ${JSON.stringify(result)}`);
  return { ws: result.ws, streamId: openPayload.streamId, openPayload, from };
}


function rawUpgradeSocket(
  path: string,
  headers: Record<string, string> = {},
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(basePort, '127.0.0.1', () => {
      const headerLines = [
        `GET ${path} HTTP/1.1`,
        'Host: localhost',
        'Connection: Upgrade',
        'Upgrade: websocket',
        'Sec-WebSocket-Version: 13',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
        '',
        '',
      ];
      socket.write(headerLines.join('\r\n'));
      resolve(socket);
    });
    socket.on('error', () => {
      // resetAndDestroy 会在客户端侧触发 ECONNRESET；本次用例在服务端断言，客户端错误吞掉
    });
    socket.once('error', reject);
  });
}

function resetSocket(socket: net.Socket): void {
  if (typeof (socket as unknown as { resetAndDestroy?: () => void }).resetAndDestroy === 'function') {
    (socket as unknown as { resetAndDestroy: () => void }).resetAndDestroy();
  } else {
    socket.destroy();
  }
}

beforeAll(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(
    new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter: mem })] }),
  );
  server = http.createServer((_req, res) => {
    res.end('ok');
  });
  server.on('upgrade', (req, socket, head) => {
    void handleGatewayWsUpgrade(req, socket, head).catch(() => {
      socket.destroy();
    });
  });
  server.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  basePort = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${basePort}`;
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.redis.publish.mockImplementation(async () => 1);
  vi.mocked(authenticateGatewayRequest).mockResolvedValue({
    id: 'user1',
    username: 'userA',
    tenantId: 'tenant1',
  });
  vi.mocked(authorizeControllerGatewayAccess).mockResolvedValue(grants);
  config.gatewayWsHandshakeTimeoutMs = 5000;
  config.gatewayWsIdleTimeoutMs = 600_000;
  config.gatewayWsMaxPerController = 16;
});

afterEach(() => {
  config.gatewayWsHandshakeTimeoutMs = 5000;
  config.gatewayWsIdleTimeoutMs = 600_000;
  config.gatewayWsMaxPerController = 16;
});

describe('gateway ws proxy (Issue #891)', () => {
  it('returns false for non-target paths', async () => {
    const fakeSocket = { write: vi.fn(), destroy: vi.fn(), destroyed: false } as any;
    const matched = await handleGatewayWsUpgrade(
      { url: '/other-path', headers: {} } as any,
      fakeSocket,
      Buffer.alloc(0),
    );
    expect(matched).toBe(false);
    expect(hoisted.redis.publish).not.toHaveBeenCalled();
  });

  it('rejects anonymous (401), forbidden (403), gateway not found (404)', async () => {
    vi.mocked(authenticateGatewayRequest).mockResolvedValueOnce(null);
    const anon = await openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`);
    expect(anon.statusCode).toBe(401);
    expect(JSON.parse(anon.body!)).toEqual({ error: 'Not authenticated' });

    vi.mocked(authorizeControllerGatewayAccess).mockRejectedValueOnce(
      new GatewayAccessError(403, 'Forbidden', 'tenant_mismatch'),
    );
    const forbidden = await openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`);
    expect(forbidden.statusCode).toBe(403);
    expect(JSON.parse(forbidden.body!)).toEqual({ error: 'Forbidden' });

    vi.mocked(authorizeControllerGatewayAccess).mockRejectedValueOnce(
      new GatewayAccessError(404, 'Gateway not found or not active', 'gateway_not_found'),
    );
    const missing = await openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`);
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body!)).toEqual({ error: 'Gateway not found or not active' });
    expect(hoisted.redis.publish).not.toHaveBeenCalled();
  });

  it('rejects old agent-gear immediately with 501 WS_PROXY_UNSUPPORTED, preserves raw query and strips platform credentials', async () => {
    const from = hoisted.redis.publish.mock.calls.length;
    const promise = openWs(
      `/api/gateway/${CTRL_ID}/${NAME}/hmr?token=abc&import&raw&q=a%20b&__zag_preview=1&__zag_pt=secret`,
      {
        headers: {
          Authorization: 'Bearer user-jwt',
          Cookie: 'token=user-jwt; app=1',
          'X-Zag-Preview': '1',
          'X-Zag-Preview-Token': 'secret',
          'Sec-WebSocket-Protocol': 'vite-hmr',
        },
        protocols: ['vite-hmr'],
      },
    );
    const openPayload = await waitForPublish(WS_C2S_CHANNEL, (p) => p.type === 'open', from);
    expect(openPayload).toMatchObject({
      type: 'open',
      controllerId: CTRL_ID,
      port: 5173,
      path: '/hmr?token=abc&import&raw&q=a%20b',
      protocols: ['vite-hmr'],
    });
    expect(openPayload.headers['x-zag-preview']).toBeUndefined();
    expect(openPayload.headers['x-zag-preview-token']).toBeUndefined();
    expect(openPayload.headers.cookie).toBe('app=1');
    expect(openPayload.headers.authorization).toBeUndefined();
    expect(openPayload.headers.host).toBeUndefined();
    expect(openPayload.headers['transfer-encoding']).toBeUndefined();
    expect(openPayload._meta?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);

    const startedAt = Date.now();
    emitS2c({
      type: 'opened',
      streamId: openPayload.streamId,
      accepted: false,
      statusCode: 501,
      error: 'WS_PROXY_UNSUPPORTED',
    });
    const result = await promise;
    expect(Date.now() - startedAt).toBeLessThan(1500);
    expect(result.statusCode).toBe(501);
    expect(result.headers?.['x-zag-error']).toBe('WS_PROXY_UNSUPPORTED');
    expect(result.body).toContain('WS_PROXY_UNSUPPORTED');
  });

  it('returns 502 when handshake times out (offline controller)', async () => {
    config.gatewayWsHandshakeTimeoutMs = 40;
    const result = await openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`, {
      headers: { Authorization: 'Bearer user-jwt' },
    });
    expect(result.statusCode).toBe(502);
    expect(JSON.parse(result.body!)).toEqual({ error: 'Bad gateway' });
  });

  it('relays 101 bidirectional text/binary frames, protocol negotiation and symmetric close', async () => {
    const { ws, streamId, openPayload, from } = await openAccepted(
      `/api/gateway/${CTRL_ID}/${NAME}/hmr?token=abc&__zag_preview=1`,
      { Authorization: 'Bearer user-jwt' },
      ['vite-hmr'],
    );
    expect(ws.protocol).toBe('vite-hmr');

    const inbound: Array<{ data: Buffer; isBinary: boolean }> = [];
    ws.on('message', (data, isBinary) => {
      inbound.push({ data: Buffer.from(data as Buffer), isBinary });
    });

    ws.send('{"type":"ping"}');
    ws.send(Buffer.from([0, 1, 2, 255]));
    const dataMessages = await (async () => {
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        const msgs = publishedOn(WS_C2S_CHANNEL, from).filter(
          (p) => p.type === 'data' && p.streamId === streamId,
        );
        if (msgs.length >= 2) return msgs;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error('timeout waiting for c2s data');
    })();
    expect(Buffer.from(dataMessages[0]!.data, 'base64').toString('utf8')).toBe('{"type":"ping"}');
    expect(dataMessages[0]!.isBinary).toBe(false);
    expect(Buffer.from(dataMessages[1]!.data, 'base64')).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(dataMessages[1]!.isBinary).toBe(true);

    emitS2c({
      type: 'data',
      streamId,
      data: Buffer.from('{"type":"pong"}').toString('base64'),
      isBinary: false,
    });
    emitS2c({
      type: 'data',
      streamId,
      data: Buffer.from([9, 8, 7]).toString('base64'),
      isBinary: true,
    });
    await vi.waitFor(() => {
      expect(inbound.length).toBeGreaterThanOrEqual(2);
    });
    expect(inbound[0]!.data.toString('utf8')).toBe('{"type":"pong"}');
    expect(inbound[0]!.isBinary).toBe(false);
    expect(inbound[1]!.data).toEqual(Buffer.from([9, 8, 7]));
    expect(inbound[1]!.isBinary).toBe(true);

    const closeWait = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    ws.close(1000, 'bye');
    const closeMsg = await waitForPublish(
      WS_C2S_CHANNEL,
      (p) => p.type === 'close' && p.streamId === streamId,
      from,
    );
    expect(closeMsg.code).toBe(1000);
    emitS2c({ type: 'close', streamId, code: 1000, reason: 'bye' });
    await closeWait;
  });

  it('enforces per-controller concurrent limit and releases quota on close', async () => {
    config.gatewayWsMaxPerController = 2;
    const first = await openAccepted();
    const second = await openAccepted();
    const third = await openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`, {
      headers: { Authorization: 'Bearer user-jwt' },
    });
    expect(third.statusCode).toBe(429);
    expect(JSON.parse(third.body!)).toEqual({ error: 'Too many connections' });

    first.ws.close();
    await vi.waitFor(() => {
      expect(hoisted.redis.publish.mock.calls.some((call) => {
        if (call[0] !== WS_C2S_CHANNEL) return false;
        const payload = JSON.parse(call[1] as string);
        return payload.type === 'close' && payload.streamId === first.streamId;
      })).toBe(true);
    });
    const fourth = await openAccepted();
    expect(fourth.ws.readyState).toBe(WebSocket.OPEN);
    second.ws.close();
    fourth.ws.close();
  });

  it('recycles idle ws connections after idle timeout', async () => {
    config.gatewayWsIdleTimeoutMs = 60;
    const { ws, streamId, from } = await openAccepted();
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    const code = await closed;
    expect([1000, 1001, 1006]).toContain(code);
    const closeMsg = await waitForPublish(
      WS_C2S_CHANNEL,
      (p) => p.type === 'close' && p.streamId === streamId,
      from,
    );
    expect(closeMsg.reason).toBe('idle_timeout');
  });

  it('returns 502 and releases concurrency quota when s2c close arrives during pending WS handshake', async () => {
    config.gatewayWsMaxPerController = 1;
    const from = hoisted.redis.publish.mock.calls.length;
    const pendingPromise = openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`, {
      headers: { Authorization: 'Bearer user-jwt' },
    });
    const openPayload = await waitForPublish(WS_C2S_CHANNEL, (p) => p.type === 'open', from);
    emitS2c({
      type: 'close',
      streamId: openPayload.streamId,
      controllerId: CTRL_ID,
      code: 1011,
      reason: 'controller_disconnected',
    });
    const result = await pendingPromise;
    expect(result.statusCode).toBe(502);
    expect(JSON.parse(result.body!)).toEqual({ error: 'Bad gateway' });

    // 配额释放：max=1 下新连接可再次完成握手
    const next = await openAccepted();
    expect(next.ws.readyState).toBe(WebSocket.OPEN);
    next.ws.close(1000);
    await new Promise((r) => setTimeout(r, 30));
  });

  it('propagates upstream-selected subprotocol (second of multiple) via handleProtocols', async () => {
    const from = hoisted.redis.publish.mock.calls.length;
    const resultPromise = openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`, {
      headers: { Authorization: 'Bearer user-jwt' },
      protocols: ['proto-a', 'proto-b'],
    });
    const openPayload = await waitForPublish(WS_C2S_CHANNEL, (p) => p.type === 'open', from);
    expect(openPayload.protocols).toEqual(['proto-a', 'proto-b']);
    emitS2c({
      type: 'opened',
      streamId: openPayload.streamId,
      accepted: true,
      headers: { 'sec-websocket-protocol': 'proto-b' },
    });
    const result = await resultPromise;
    expect(result.ws).toBeDefined();
    expect(result.ws!.protocol).toBe('proto-b');
    result.ws!.close(1000);
    await new Promise((r) => setTimeout(r, 30));
  });

  it('does not echo any requested subprotocol when upstream rejects protocol negotiation', async () => {
    const from = hoisted.redis.publish.mock.calls.length;
    const resultPromise = openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`, {
      headers: { Authorization: 'Bearer user-jwt' },
      protocols: ['proto-a'],
    });
    const openPayload = await waitForPublish(WS_C2S_CHANNEL, (p) => p.type === 'open', from);
    emitS2c({
      type: 'opened',
      streamId: openPayload.streamId,
      accepted: true,
      headers: {},
    });
    const result = await resultPromise;
    expect(result.ws).toBeUndefined();
    expect(result.body ?? '').toMatch(/subprotocol/i);
    await new Promise((r) => setTimeout(r, 30));
  });

  it('propagates traceparent pointer in c2s open payload via gateway.ws.open span', async () => {
    const beforeSpans = mem.spans.length;
    const from = hoisted.redis.publish.mock.calls.length;
    const resultPromise = openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`, {
      headers: { Authorization: 'Bearer user-jwt' },
    });
    const openPayload = await waitForPublish(WS_C2S_CHANNEL, (p) => p.type === 'open', from);
    const traceparent = openPayload._meta?.traceparent as string | undefined;
    expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
    const [, traceId, spanId] = /^00-([0-9a-f]{32})-([0-9a-f]{16})-/.exec(traceparent!)!;
    const span = mem.spans.slice(beforeSpans).find((item) => item.name === 'gateway.ws.open');
    expect(span).toBeDefined();
    expect(span!.spanContext().traceId).toBe(traceId);
    expect(span!.spanContext().spanId).toBe(spanId);

    emitS2c({
      type: 'opened',
      streamId: openPayload.streamId,
      accepted: false,
      statusCode: 501,
      error: 'WS_PROXY_UNSUPPORTED',
    });
    const result = await resultPromise;
    expect(result.statusCode).toBe(501);
  });

  it('handshake timeout also notifies controller close and releases concurrency quota', async () => {
    config.gatewayWsHandshakeTimeoutMs = 40;
    config.gatewayWsMaxPerController = 1;
    const from = hoisted.redis.publish.mock.calls.length;
    const result = await openWs(`/api/gateway/${CTRL_ID}/${NAME}/hmr`, {
      headers: { Authorization: 'Bearer user-jwt' },
    });
    expect(result.statusCode).toBe(502);
    const openPayload = publishedOn(WS_C2S_CHANNEL, from).find((p) => p.type === 'open');
    expect(openPayload).toBeDefined();
    const closeMsg = await waitForPublish(
      WS_C2S_CHANNEL,
      (p) => p.type === 'close' && p.streamId === openPayload!.streamId,
      from,
    );
    expect(closeMsg).toMatchObject({
      type: 'close',
      streamId: openPayload!.streamId,
      code: 1001,
      reason: 'handshake_timeout',
    });
    const next = await openAccepted();
    expect(next.ws.readyState).toBe(WebSocket.OPEN);
    next.ws.close(1000);
    await new Promise((r) => setTimeout(r, 30));
  });

  it('binds socket error guard before async auth: raw Upgrade + RST during auth causes no uncaughtException and releases quota', async () => {
    config.gatewayWsMaxPerController = 1;
    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => { uncaught.push(err); };
    process.on('uncaughtException', onUncaught);
    try {
      vi.mocked(authenticateGatewayRequest).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve({
          id: 'user1',
          username: 'userA',
          tenantId: 'tenant1',
        }), 80)),
      );
      const from = hoisted.redis.publish.mock.calls.length;
      const socket = await rawUpgradeSocket(`/api/gateway/${CTRL_ID}/${NAME}/hmr`);
      await new Promise((r) => setTimeout(r, 10));
      resetSocket(socket);
      await new Promise((r) => setTimeout(r, 150));
      expect(uncaught).toEqual([]);
      expect(publishedOn(WS_C2S_CHANNEL, from)).toHaveLength(0);

      vi.mocked(authenticateGatewayRequest).mockResolvedValue({
        id: 'user1',
        username: 'userA',
        tenantId: 'tenant1',
      });
      const next = await openAccepted();
      expect(next.ws.readyState).toBe(WebSocket.OPEN);
      next.ws.close(1000);
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('client RST during pending handshake cleans stream, notifies controller close, ignores late s2c opened and frees quota', async () => {
    config.gatewayWsMaxPerController = 1;
    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => { uncaught.push(err); };
    process.on('uncaughtException', onUncaught);
    try {
      const from = hoisted.redis.publish.mock.calls.length;
      const rawSocket = await rawUpgradeSocket(
        `/api/gateway/${CTRL_ID}/${NAME}/hmr`,
        { Authorization: 'Bearer user-jwt' },
      );
      const openPayload = await waitForPublish(WS_C2S_CHANNEL, (p) => p.type === 'open', from);
      expect(openPayload.streamId).toBeTruthy();
      resetSocket(rawSocket);
      const closeMsg = await waitForPublish(
        WS_C2S_CHANNEL,
        (p) => p.type === 'close' && p.streamId === openPayload.streamId,
        from,
      );
      expect(closeMsg).toMatchObject({
        type: 'close',
        streamId: openPayload.streamId,
        reason: 'client_disconnected',
      });

      // 迟到的 s2c opened/close 不得重新创建孤儿 stream 或崩溃
      emitS2c({
        type: 'opened',
        streamId: openPayload.streamId,
        accepted: true,
        headers: { 'sec-websocket-protocol': 'vite-hmr' },
      });
      emitS2c({ type: 'close', streamId: openPayload.streamId, code: 1000, reason: 'late' });
      await new Promise((r) => setTimeout(r, 60));
      expect(uncaught).toEqual([]);

      // max=1 下新连接仍可完成握手，证明配额已释放
      const next = await openAccepted();
      expect(next.ws.readyState).toBe(WebSocket.OPEN);
      next.ws.close(1000);
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('raw Upgrade + RST while authorization is in-flight is safe and rejects no stream', async () => {
    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => { uncaught.push(err); };
    process.on('uncaughtException', onUncaught);
    try {
      vi.mocked(authorizeControllerGatewayAccess).mockImplementationOnce(
        () => new Promise((resolve, reject) => setTimeout(() => reject(
          new GatewayAccessError(403, 'Forbidden', 'tenant_mismatch'),
        ), 80)),
      );
      const from = hoisted.redis.publish.mock.calls.length;
      const socket = await rawUpgradeSocket(
        `/api/gateway/${CTRL_ID}/${NAME}/hmr`,
        { Authorization: 'Bearer user-jwt' },
      );
      await new Promise((r) => setTimeout(r, 10));
      resetSocket(socket);
      await new Promise((r) => setTimeout(r, 150));
      expect(uncaught).toEqual([]);
      expect(publishedOn(WS_C2S_CHANNEL, from)).toHaveLength(0);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

});

// Keep WebSocketServer reference used for typing clarity
void WebSocketServer;
