import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { GatewayManager } from './gateway.js';
import { createTestLogger } from './observability/testing.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../contracts/fixtures/port-forward-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  modernHttpRequest: Record<string, any>;
  modernHttpResponse: Record<string, any>;
  wsOpen: Record<string, any>;
  wsOpened: Record<string, any>;
  wsData: Record<string, any>;
  wsClose: Record<string, any>;
};

let server: http.Server;
let port: number;
const wsUrls: string[] = [];
const serverWsClients: WebSocket[] = [];
const wss = new WebSocketServer({ noServer: true });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 255]);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/echo' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(Buffer.from(c)));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          url: req.url,
          contentType: req.headers['content-type'],
          body: Buffer.concat(chunks).toString('utf8'),
        }));
      });
      return;
    }
    if (url.pathname === '/slow') {
      const ms = Number(url.searchParams.get('ms') ?? 0);
      const id = url.searchParams.get('id') ?? '';
      setTimeout(() => {
        res.setHeader('content-type', 'text/plain');
        res.end(id);
      }, ms);
      return;
    }
    if (url.pathname === '/binary') {
      res.setHeader('content-type', 'image/png');
      res.setHeader('set-cookie', ['a=1', 'b=2']);
      res.end(PNG);
      return;
    }
    if (url.pathname === '/chunked') {
      res.setHeader('content-type', 'text/plain');
      res.write('chunk-1-');
      setTimeout(() => {
        res.write('chunk-2');
        res.end();
      }, 10);
      return;
    }
    if (url.pathname === '/huge') {
      res.setHeader('content-type', 'application/octet-stream');
      res.end(Buffer.alloc(2048, 7));
      return;
    }
    if (url.pathname === '/headers') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.headers));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/hmr') {
      socket.destroy();
      return;
    }
    wsUrls.push(req.url ?? '');
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });
  wss.on('connection', (ws) => {
    serverWsClients.push(ws);
    ws.on('message', (data, isBinary) => {
      ws.send(data, { binary: isBinary });
    });
  });
  server.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  for (const client of serverWsClients) {
    try {
      client.terminate();
    } catch {
      // ignore
    }
  }
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function createServerSocket() {
  const handlers = new Map<string, (data: any) => void>();
  const socket = {
    emit: vi.fn((event: string, payload: any) => {
      handlers.get(event)?.(payload);
    }),
    on: vi.fn((event: string, cb: (data: any) => void) => {
      handlers.set(event, cb);
    }),
  };
  return socket;
}

function waitForEmit(
  socket: ReturnType<typeof createServerSocket>,
  event: string,
  predicate: (payload: any) => boolean = () => true,
  timeoutMs = 3000,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    const check = () => {
      const matches = socket.emit.mock.calls.filter((call: any[]) => call[0] === event && predicate(call[1]));
      if (matches.length > 0) {
        clearTimeout(timer);
        resolve(matches[0]![1]);
        return true;
      }
      return false;
    };
    if (check()) return;
    // 轮询等待（fake emit 记录在 mock calls）
    const interval = setInterval(() => {
      if (check()) clearInterval(interval);
    }, 5);
    setTimeout(() => clearInterval(interval), timeoutMs);
  });
}

function waitForResponse(
  socket: ReturnType<typeof createServerSocket>,
  requestId: string,
  timeoutMs = 3000,
): Promise<any> {
  return waitForEmit(
    socket,
    'port-forward:http:response',
    (payload) => payload.requestId === requestId,
    timeoutMs,
  );
}

function createManager(overrides: ConstructorParameters<typeof GatewayManager>[1] = {}) {
  const testLog = createTestLogger('gateway');
  return new GatewayManager(testLog.logger, overrides);
}

describe('GatewayManager modern HTTP (Issue #891)', () => {
  it('handles concurrent requests out of order without cross-talk (query/POST/binary/multi-value headers/chunked)', async () => {
    const manager = createManager();
    const socket = createServerSocket();

    const slowRequests = [
      { id: '1', ms: 160 },
      { id: '2', ms: 80 },
      { id: '3', ms: 30 },
      { id: '4', ms: 10 },
      { id: '5', ms: 120 },
    ];
    const startedAt = Date.now();
    for (const item of slowRequests) {
      manager.handleHttpRequest(
        {
          ...fixture.modernHttpRequest,
          requestId: `req-${item.id}`,
          port,
          method: 'GET',
          path: `/slow?ms=${item.ms}&id=${item.id}`,
          body: undefined,
          headers: {},
        },
        socket as never,
      );
    }
    const responses = await Promise.all(
      slowRequests.map((item) => waitForResponse(socket, `req-${item.id}`)),
    );
    expect(Date.now() - startedAt).toBeLessThan(400);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    for (let i = 0; i < slowRequests.length; i++) {
      expect(Buffer.from(responses[i].body, 'base64').toString('utf8')).toBe(slowRequests[i]!.id);
    }

    // POST JSON exact body + url/query/content-type
    manager.handleHttpRequest(
      {
        ...fixture.modernHttpRequest,
        requestId: 'req-post',
        port,
        method: 'POST',
        path: '/echo?k=v',
      },
      socket as never,
    );
    const postRes = await waitForResponse(socket, 'req-post');
    expect(postRes.statusCode).toBe(200);
    const echo = JSON.parse(Buffer.from(postRes.body, 'base64').toString('utf8'));
    expect(echo).toEqual({
      url: '/echo?k=v',
      contentType: 'application/json',
      body: Buffer.from(fixture.modernHttpRequest.body, 'base64').toString('utf8'),
    });

    // binary PNG + multi set-cookie + chunked
    manager.handleHttpRequest(
      {
        requestId: 'req-bin',
        port,
        method: 'GET',
        path: '/binary',
        headers: {},
      },
      socket as never,
    );
    const binRes = await waitForResponse(socket, 'req-bin');
    expect(Buffer.from(binRes.body, 'base64')).toEqual(PNG);
    expect(binRes.headers['set-cookie']).toEqual(['a=1', 'b=2']);

    manager.handleHttpRequest(
      { requestId: 'req-chunk', port, method: 'GET', path: '/chunked', headers: {} },
      socket as never,
    );
    const chunkRes = await waitForResponse(socket, 'req-chunk');
    expect(Buffer.from(chunkRes.body, 'base64').toString()).toBe('chunk-1-chunk-2');

    // P3: transfer-encoding must be stripped when body becomes content-length
    manager.handleHttpRequest(
      {
        requestId: 'req-headers',
        port,
        method: 'POST',
        path: '/headers',
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        body: Buffer.from('{"hello":"world"}').toString('base64'),
      },
      socket as never,
    );
    const headerRes = await waitForResponse(socket, 'req-headers');
    const seenHeaders = JSON.parse(Buffer.from(headerRes.body, 'base64').toString('utf8'));
    expect(seenHeaders['transfer-encoding']).toBeUndefined();
    expect(seenHeaders['content-length']).toBe(String(Buffer.byteLength('{"hello":"world"}')));
    expect(seenHeaders['content-type']).toBe('application/json');
  });

  it('returns 502 when response exceeds configured limit or connection refused', async () => {
    const manager = createManager({ maxResponseBytes: 1024 });
    const socket = createServerSocket();

    manager.handleHttpRequest(
      { requestId: 'req-huge', port, method: 'GET', path: '/huge', headers: {} },
      socket as never,
    );
    const huge = await waitForResponse(socket, 'req-huge');
    expect(huge.statusCode).toBe(502);

    manager.handleHttpRequest(
      { requestId: 'req-dead', port: 1, method: 'GET', path: '/', headers: {} },
      socket as never,
    );
    const dead = await waitForResponse(socket, 'req-dead');
    expect(dead.statusCode).toBe(502);
  });

  it('closes in-flight HTTP requests on closeAll', async () => {
    const manager = createManager({ httpRequestTimeoutMs: 10_000 });
    const socket = createServerSocket();
    manager.handleHttpRequest(
      { requestId: 'req-long', port, method: 'GET', path: '/slow?ms=5000&id=late', headers: {} },
      socket as never,
    );
    await new Promise((r) => setTimeout(r, 20));
    manager.closeAll();
    expect(socket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:http:response')).toHaveLength(0);
  });
});

describe('GatewayManager modern WebSocket (Issue #891)', () => {
  it('opens local ws with subprotocol, relays text/binary frames, propagates close and cleans up closeAll', async () => {
    const manager = createManager();
    const socket = createServerSocket();
    const streamId = fixture.wsOpen.streamId;

    manager.handleWsOpen(
      {
        streamId,
        port,
        path: fixture.wsOpen.path,
        headers: fixture.wsOpen.headers,
        protocols: fixture.wsOpen.protocols,
      },
      socket as never,
    );
    const opened = await waitForEmit(
      socket,
      'port-forward:ws:opened',
      (p) => p.streamId === streamId,
    );
    expect(opened).toMatchObject({
      streamId,
      accepted: true,
      headers: { 'sec-websocket-protocol': 'vite-hmr' },
    });
    expect(wsUrls.at(-1)).toBe(fixture.wsOpen.path);

    manager.handleWsData({
      streamId,
      data: Buffer.from('{"type":"ping"}').toString('base64'),
      isBinary: false,
    });
    const textEcho = await waitForEmit(
      socket,
      'port-forward:ws:data',
      (p) => p.streamId === streamId && Buffer.from(p.data, 'base64').toString() === '{"type":"ping"}',
    );
    expect(textEcho.isBinary).toBe(false);

    manager.handleWsData({
      streamId,
      data: Buffer.from([0, 1, 2, 255]).toString('base64'),
      isBinary: true,
    });
    const binEcho = await waitForEmit(
      socket,
      'port-forward:ws:data',
      (p) => p.streamId === streamId && Buffer.from(p.data, 'base64').equals(Buffer.from([0, 1, 2, 255])),
    );
    expect(binEcho.isBinary).toBe(true);

    manager.handleWsClose({ streamId, code: 1000, reason: 'bye' });
    const closed = await waitForEmit(
      socket,
      'port-forward:ws:close',
      (p) => p.streamId === streamId,
    );
    expect(closed).toMatchObject({ streamId, code: 1000, reason: 'bye' });
    expect(manager.handshakeInFlight()).toBe(0);

    // closeAll terminates active ws
    const streamId2 = 'stream-close-all';
    manager.handleWsOpen(
      { streamId: streamId2, port, path: fixture.wsOpen.path, protocols: ['vite-hmr'] },
      socket as never,
    );
    await waitForEmit(socket, 'port-forward:ws:opened', (p) => p.streamId === streamId2);
    manager.closeAll();
    await expect(waitForEmit(socket, 'port-forward:ws:close', (p) => p.streamId === streamId2, 300)).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 20));
    expect(manager.handshakeInFlight()).toBe(0);
  });

  it('reports accepted:false 502 when upstream WS port is unreachable', async () => {
    const manager = createManager({ wsHandshakeTimeoutMs: 500 });
    const socket = createServerSocket();
    manager.handleWsOpen(
      { streamId: 'stream-dead', port: 1, path: '/hmr', protocols: ['vite-hmr'] },
      socket as never,
    );
    const opened = await waitForEmit(
      socket,
      'port-forward:ws:opened',
      (p) => p.streamId === 'stream-dead',
    );
    expect(opened).toMatchObject({ accepted: false, statusCode: 502, error: 'Bad gateway' });
  });
});
