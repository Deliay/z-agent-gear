import { describe, expect, it, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../models/controller.js', () => ({
  Controller: {
    findById: vi.fn(),
  },
}));

vi.mock('./session.js', () => ({
  sessionService: {
    getSocketId: vi.fn(),
  },
}));

import { GatewayRelayService, RESPONSE_CHANNEL, WS_S2C_CHANNEL } from './gateway-relay.js';
import { getRedisClient } from '../middleware/redis.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';
import { config } from '../config/index.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/port-forward-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  modernHttpRequest: Record<string, any>;
  modernHttpResponse: Record<string, any>;
  wsOpen: Record<string, any>;
  wsOpened: Record<string, any>;
  wsData: Record<string, any>;
  wsClose: Record<string, any>;
};

function createMockSocket(id = 'socket-123') {
  return { emit: vi.fn(), id };
}

function createMockIO() {
  return {
    sockets: {
      sockets: new Map<string, ReturnType<typeof createMockSocket>>(),
    },
  };
}

function createMockRedis() {
  const handlers: Array<(channel: string, message: string) => void> = [];
  const redis = {
    publish: vi.fn().mockResolvedValue(1),
    subscribe: vi.fn(),
    on: vi.fn((event: string, handler: (channel: string, message: string) => void) => {
      if (event === 'message') handlers.push(handler);
    }),
    duplicate: vi.fn(() => redis),
    _handlers: handlers,
    _emit: (channel: string, payload: Record<string, unknown>) => {
      const text = JSON.stringify(payload);
      for (const handler of [...handlers]) handler(channel, text);
    },
  };
  return redis;
}

function published(redis: ReturnType<typeof createMockRedis>, channel: string): Array<Record<string, any>> {
  return redis.publish.mock.calls
    .filter((call) => call[0] === channel)
    .map((call) => JSON.parse(call[1] as string));
}

async function waitForValue<T>(fn: () => T | undefined | null | false, timeoutMs = 1500): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timeout waiting for condition');
}

describe('GatewayRelayService (Issue #891)', () => {
  let service: GatewayRelayService;
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockIO: ReturnType<typeof createMockIO>;
  let mockRedis: ReturnType<typeof createMockRedis>;
  let testLog: TestLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedis = createMockRedis();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockSocket = createMockSocket();
    mockIO = createMockIO();
    mockIO.sockets.sockets.set('socket-123', mockSocket);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
      }),
    } as never);
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-123');
    testLog = createTestLogger();
    service = new GatewayRelayService(testLog.logger);
    config.gatewayMaxResponseBytes = 20 * 1024 * 1024;
    config.gatewayWsMaxPerController = 16;
  });

  it('silently ignores proxy:request and ws open on replicas not holding the controller socket', async () => {
    service.start(mockIO as never);
    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-1',
      controllerId: 'ctrl-other',
      port: 3000,
      path: '/',
      method: 'GET',
      headers: {},
    });
    mockRedis._emit('port-forward:ws:c2s', {
      ...fixture.wsOpen,
      controllerId: 'ctrl-other',
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockRedis.publish).not.toHaveBeenCalled();
    expect(mockSocket.emit).not.toHaveBeenCalled();
  });

  it('modern concurrent HTTP: independent requestIds relay out of order without cross-talk, preserving multi-value headers', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: true,
      wsProxy: true,
    });

    const requests = [
      { ...fixture.modernHttpRequest, requestId: 'req-a', path: '/slow?id=A' },
      { ...fixture.modernHttpRequest, requestId: 'req-b', path: '/slow?id=B' },
      { ...fixture.modernHttpRequest, requestId: 'req-c', path: '/slow?id=C' },
    ];
    for (const request of requests) {
      mockRedis._emit('port-forward:command', {
        type: 'proxy:request',
        controllerId: 'ctrl-1',
        ...request,
      });
    }

    await waitForValue(() => {
      const emitted = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:http:request');
      return emitted.length >= 3 ? emitted : null;
    });
    const emitted = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:http:request');
    expect(emitted.map((c: any[]) => c[1].requestId)).toEqual(['req-a', 'req-b', 'req-c']);
    expect(emitted[0]![1]).toMatchObject({
      port: 3000,
      method: 'POST',
      path: '/slow?id=A',
      headers: { 'content-type': 'application/json' },
      body: fixture.modernHttpRequest.body,
    });
    expect(emitted[0]![1]._meta).toBeDefined();

    // 乱序回包：先 C 再 A 再 B
    await service.handleHttpResponse('ctrl-1', mockSocket as never, {
      ...fixture.modernHttpResponse,
      requestId: 'req-c',
      headers: { ...fixture.modernHttpResponse.headers, 'set-cookie': ['a=1', 'b=2'] },
      body: Buffer.from('C').toString('base64'),
    });
    await service.handleHttpResponse('ctrl-1', mockSocket as never, {
      ...fixture.modernHttpResponse,
      requestId: 'req-a',
      body: Buffer.from('A').toString('base64'),
    });
    await service.handleHttpResponse('ctrl-1', mockSocket as never, {
      ...fixture.modernHttpResponse,
      requestId: 'req-b',
      body: Buffer.from('B').toString('base64'),
    });

    const responses = published(mockRedis, RESPONSE_CHANNEL);
    expect(responses.map((r) => r.requestId)).toEqual(['req-c', 'req-a', 'req-b']);
    expect(responses[0]).toMatchObject({
      statusCode: 200,
      headers: { 'content-type': 'application/json', 'set-cookie': ['a=1', 'b=2'] },
      body: Buffer.from('C').toString('base64'),
    });
    expect(responses[0]._meta).toBeDefined();
    expect(Buffer.from(responses[1].body, 'base64').toString()).toBe('A');
    expect(Buffer.from(responses[2].body, 'base64').toString()).toBe('B');

    // 未知 requestId / 旧 socket 回包被忽略
    await service.handleHttpResponse('ctrl-1', mockSocket as never, {
      ...fixture.modernHttpResponse,
      requestId: 'unknown',
    });
    expect(published(mockRedis, RESPONSE_CHANNEL)).toHaveLength(3);
  });

  it('modern HTTP rejects responses over gatewayMaxResponseBytes with 502', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: true,
      wsProxy: true,
    });
    config.gatewayMaxResponseBytes = 8;
    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-big',
      controllerId: 'ctrl-1',
      port: 3000,
      path: '/huge',
      method: 'GET',
      headers: {},
    });
    await waitForValue(() => mockSocket.emit.mock.calls.some((c: any[]) => c[1]?.requestId === 'req-big'));
    await service.handleHttpResponse('ctrl-1', mockSocket as never, {
      requestId: 'req-big',
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.alloc(9, 1).toString('base64'),
    });
    const responses = published(mockRedis, RESPONSE_CHANNEL);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ requestId: 'req-big', statusCode: 502 });
    expect(Buffer.from(responses[0].body, 'base64').toString()).toContain('error');
  });

  it('legacy fallback: on-demand tunnel creation + per-tunnel FIFO serialization without cross-talk', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: false,
      wsProxy: false,
    });

    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-A',
      controllerId: 'ctrl-1',
      port: 8080,
      path: '/echo-id/A',
      method: 'GET',
      headers: {},
    });
    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-B',
      controllerId: 'ctrl-1',
      port: 8080,
      path: '/echo-id/B',
      method: 'GET',
      headers: {},
    });
    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-C',
      controllerId: 'ctrl-1',
      port: 8080,
      path: '/echo-id/C',
      method: 'GET',
      headers: {},
    });

    // 按需自动补建隧道（1 次）
    const createCall = await waitForValue(() => {
      const calls = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:create');
      return calls.length > 0 ? calls[0] : null;
    });
    expect(createCall![1]).toMatchObject({ port: 8080 });
    expect(createCall![1]._meta).toBeDefined();
    const tunnelId = createCall![1].tunnelId as string;
    service.handleTunnelCreated(tunnelId, true);

    const decodeDataCall = (call: any[]) => {
      expect(call[0]).toBe('port-forward:data');
      const json = JSON.parse(Buffer.from(call[1].data as string, 'base64').toString('utf8'));
      expect(json.type).toBe('http-request');
      return json as { requestId: string; path: string };
    };
    const nextData = async () => {
      const calls = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:data');
      return calls;
    };

    let dataCalls = await waitForValue(() => {
      const calls = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:data');
      return calls.length >= 1 ? calls : null;
    });
    expect(decodeDataCall(dataCalls[0]!)).toMatchObject({ requestId: 'req-A', path: '/echo-id/A' });

    // 首个响应前不得发送后续请求（严格 FIFO 串行）
    await new Promise((r) => setTimeout(r, 30));
    expect((await nextData()).length).toBe(1);

    const respondLegacy = async (requestId: string, bodyText: string) => {
      const rawHttp = `HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ${Buffer.byteLength(bodyText)}\r\n\r\n${bodyText}`;
      const payload = Buffer.from(JSON.stringify({
        type: 'http-response',
        requestId,
        body: Buffer.from(rawHttp).toString('base64'),
      }));
      await service.handleTunnelData(tunnelId, payload);
    };

    await respondLegacy('req-A', 'A');
    dataCalls = await waitForValue(() => {
      const calls = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:data');
      return calls.length >= 2 ? calls : null;
    });
    expect(decodeDataCall(dataCalls[1]!)).toMatchObject({ requestId: 'req-B', path: '/echo-id/B' });

    await respondLegacy('req-B', 'B');
    dataCalls = await waitForValue(() => {
      const calls = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:data');
      return calls.length >= 3 ? calls : null;
    });
    expect(decodeDataCall(dataCalls[2]!)).toMatchObject({ requestId: 'req-C', path: '/echo-id/C' });

    await respondLegacy('req-C', 'C');

    const responses = await waitForValue(() => {
      const list = published(mockRedis, RESPONSE_CHANNEL);
      return list.length >= 3 ? list : null;
    });
    expect(responses.map((r) => r.requestId)).toEqual(['req-A', 'req-B', 'req-C']);
    expect(responses.map((r) => Buffer.from(r.body, 'base64').toString('utf8'))).toEqual(['A', 'B', 'C']);
    expect(responses[0]).toMatchObject({ statusCode: 200, headers: { 'content-type': 'text/plain' } });
  });

  it('legacy tunnel creation failure returns 502 to pending request without hanging queue', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: false,
      wsProxy: false,
    });
    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-fail',
      controllerId: 'ctrl-1',
      port: 8080,
      path: '/',
      method: 'GET',
      headers: {},
    });
    const createCall = await waitForValue(() => {
      const calls = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:create');
      return calls[0] ? calls[0] : null;
    });
    service.handleTunnelCreated(createCall![1].tunnelId as string, false, 'ECONNREFUSED');
    const responses = await waitForValue(() => {
      const list = published(mockRedis, RESPONSE_CHANNEL);
      return list.length >= 1 ? list : null;
    });
    expect(responses[0]).toMatchObject({ requestId: 'req-fail', statusCode: 502 });
  });

  it('old agent-gear (wsProxy=false) immediately publishes 501 WS_PROXY_UNSUPPORTED', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: false,
      wsProxy: false,
    });
    mockRedis._emit('port-forward:ws:c2s', fixture.wsOpen);
    const s2c = await waitForValue(() => {
      const list = published(mockRedis, WS_S2C_CHANNEL);
      return list.length >= 1 ? list : null;
    });
    expect(s2c[0]).toMatchObject({
      type: 'opened',
      streamId: fixture.wsOpen.streamId,
      accepted: false,
      statusCode: 501,
      error: 'WS_PROXY_UNSUPPORTED',
    });
    expect(mockSocket.emit).not.toHaveBeenCalled();
  });

  it('modern wsProxy=true relays open/data/close through one-way Redis channels and socket events', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: true,
      wsProxy: true,
    });
    mockRedis._emit('port-forward:ws:c2s', fixture.wsOpen);

    const openCall = await waitForValue(() => {
      const calls = mockSocket.emit.mock.calls.filter((c: any[]) => c[0] === 'port-forward:ws:open');
      return calls[0] ? calls[0] : null;
    });
    expect(openCall![1]).toMatchObject({
      streamId: fixture.wsOpen.streamId,
      port: fixture.wsOpen.port,
      path: fixture.wsOpen.path,
      headers: fixture.wsOpen.headers,
      protocols: fixture.wsOpen.protocols,
    });
    expect(openCall![1]._meta).toBeDefined();

    await service.handleWsOpened('ctrl-1', mockSocket as never, {
      ...fixture.wsOpened,
      streamId: fixture.wsOpen.streamId,
    });
    expect(published(mockRedis, WS_S2C_CHANNEL)[0]).toMatchObject({
      type: 'opened',
      streamId: fixture.wsOpen.streamId,
      accepted: true,
      headers: { 'sec-websocket-protocol': 'vite-hmr' },
    });

    mockRedis._emit('port-forward:ws:c2s', {
      type: 'data',
      streamId: fixture.wsOpen.streamId,
      controllerId: 'ctrl-1',
      ...fixture.wsData,
    });
    await waitForValue(() =>
      mockSocket.emit.mock.calls.find((c: any[]) => c[0] === 'port-forward:ws:data'),
    );
    expect(mockSocket.emit.mock.calls.find((c: any[]) => c[0] === 'port-forward:ws:data')![1]).toEqual({
      streamId: fixture.wsOpen.streamId,
      data: fixture.wsData.data,
      isBinary: false,
    });

    await service.handleWsData('ctrl-1', mockSocket as never, {
      streamId: fixture.wsOpen.streamId,
      data: Buffer.from('pong').toString('base64'),
      isBinary: false,
    });
    expect(published(mockRedis, WS_S2C_CHANNEL).at(-1)).toMatchObject({
      type: 'data',
      streamId: fixture.wsOpen.streamId,
      data: Buffer.from('pong').toString('base64'),
      isBinary: false,
    });

    mockRedis._emit('port-forward:ws:c2s', {
      type: 'close',
      streamId: fixture.wsOpen.streamId,
      controllerId: 'ctrl-1',
      code: 1000,
      reason: 'bye',
    });
    await waitForValue(() =>
      mockSocket.emit.mock.calls.find((c: any[]) => c[0] === 'port-forward:ws:close'),
    );
    await service.handleWsClose('ctrl-1', mockSocket as never, {
      streamId: fixture.wsOpen.streamId,
      code: 1000,
      reason: 'bye',
    });
    expect(published(mockRedis, WS_S2C_CHANNEL).at(-1)).toMatchObject({
      type: 'close',
      streamId: fixture.wsOpen.streamId,
      code: 1000,
      reason: 'bye',
    });
  });

  it('controller disconnect cascade cleans pending HTTP, legacy tunnels and active WS streams', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: true,
      wsProxy: true,
    });
    // 挂起 modern HTTP
    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-pending',
      controllerId: 'ctrl-1',
      port: 3000,
      path: '/',
      method: 'GET',
      headers: {},
    });
    // 活跃 WS
    mockRedis._emit('port-forward:ws:c2s', fixture.wsOpen);
    await waitForValue(() => mockSocket.emit.mock.calls.some((c: any[]) => c[0] === 'port-forward:ws:open'));

    service.unregisterControllerSocket('ctrl-1', mockSocket as never);
    await waitForValue(() => published(mockRedis, RESPONSE_CHANNEL).some((r) => r.requestId === 'req-pending'));
    expect(published(mockRedis, RESPONSE_CHANNEL).find((r) => r.requestId === 'req-pending')).toMatchObject({
      statusCode: 502,
    });
    const closeMsg = published(mockRedis, WS_S2C_CHANNEL).find((m) => m.type === 'close');
    expect(closeMsg).toMatchObject({
      streamId: fixture.wsOpen.streamId,
      code: 1011,
      reason: 'controller_disconnected',
    });

    // 注销后新请求被静默忽略
    mockRedis.publish.mockClear();
    mockRedis._emit('port-forward:command', {
      type: 'proxy:request',
      requestId: 'req-after',
      controllerId: 'ctrl-1',
      port: 3000,
      path: '/',
      method: 'GET',
      headers: {},
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('tunnel:close supports both tunnelId and { controllerId, port } matching tunnels and ws streams', async () => {
    service.start(mockIO as never);
    service.registerControllerSocket('ctrl-1', mockSocket as never, {
      concurrentHttp: false,
      wsProxy: true,
    });
    await (service as any).handleTunnelCreate('ctrl-1', fixture.wsOpen.port);
    const tunnelId = [...(service as any).tunnels.keys()][0] as string;
    expect(tunnelId).toBeTruthy();

    mockRedis._emit('port-forward:ws:c2s', fixture.wsOpen);
    await waitForValue(() => mockSocket.emit.mock.calls.some((c: any[]) => c[0] === 'port-forward:ws:open'));

    mockRedis._emit('port-forward:command', {
      type: 'tunnel:close',
      controllerId: 'ctrl-1',
      port: fixture.wsOpen.port,
    });
    await waitForValue(() => published(mockRedis, WS_S2C_CHANNEL).some((m) => m.type === 'close'));
    expect((service as any).tunnels.has(tunnelId)).toBe(false);
    expect(published(mockRedis, WS_S2C_CHANNEL).find((m) => m.type === 'close')).toMatchObject({
      streamId: fixture.wsOpen.streamId,
    });
    expect(mockSocket.emit.mock.calls.some((c: any[]) => c[0] === 'port-forward:ws:close')).toBe(true);
  });
});
