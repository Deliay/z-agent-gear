import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { getRedisClient } from '../middleware/redis.js';
import {
  ResourceScopeRelayService,
  RESOURCE_SCOPE_RESULT_PREFIX,
  RESOURCE_SCOPE_RESULT_TTL_SECONDS,
  RESOURCE_SCOPE_STATUS_CHANNEL,
} from './resource-scope-relay.js';
import { createTestLogger, type TestLogger } from '../observability/testing.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/resource-scope-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  scopeId: string;
  controllerId: string;
  requestIds: Record<string, string>;
  commands: Record<string, Record<string, unknown>>;
  events: Record<string, Record<string, unknown>>;
  result: Record<string, unknown> & { keyPrefix: string; ttlSeconds: number };
  status: Record<string, Record<string, unknown>>;
};

const mockRedis = {
  set: vi.fn().mockResolvedValue('OK'),
  publish: vi.fn().mockResolvedValue(1),
};

function createSocket(id = 'controller-socket-1') {
  return {
    id,
    emit: vi.fn(),
    disconnect: vi.fn(),
  };
}

function parsePublished(channel: string) {
  const calls = mockRedis.publish.mock.calls.filter((call) => call[0] === channel);
  const last = calls[calls.length - 1];
  return last ? (JSON.parse(last[1] as string) as Record<string, unknown>) : null;
}

function parseResultWrite(key: string) {
  const call = mockRedis.set.mock.calls.find((c) => c[0] === key);
  return call ? (JSON.parse(call[1] as string) as Record<string, unknown>) : null;
}

describe('resource-scope-relay（T-WFRS-CTL2）', () => {
  let testLog: TestLogger;
  let relay: ResourceScopeRelayService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockRedis.set.mockResolvedValue('OK');
    mockRedis.publish.mockResolvedValue(1);
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    testLog = createTestLogger('resource-scope-relay');
    relay = new ResourceScopeRelayService(testLog.logger);
  });

  it('scope:init 白名单字段定向 emit（与 fixture 同形）', async () => {
    const socket = createSocket();
    relay.registerControllerSocket(fixture.controllerId, socket as never);

    await relay.handleCommand({
      ...fixture.commands.scopeInit,
      unexpected: 'ignored',
      cwd: '/secret/path',
    });

    expect(socket.emit).toHaveBeenCalledTimes(1);
    const [event, payload] = socket.emit.mock.calls[0] as [string, Record<string, unknown>];
    expect(event).toBe('scope:init');
    expect(payload).toMatchObject({
      type: 'scope:init',
      requestId: fixture.requestIds.init,
      controllerId: fixture.controllerId,
      scopeId: fixture.scopeId,
      generation: 1,
    });
    expect(payload).not.toHaveProperty('unexpected');
    expect(payload).not.toHaveProperty('cwd');
    expect(mockRedis.set).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('scope:release 透传可选 generation（缺失时不下发）', async () => {
    const socket = createSocket();
    relay.registerControllerSocket(fixture.controllerId, socket as never);

    await relay.handleCommand(fixture.commands.scopeReleaseWithoutGeneration);
    const [, payload] = socket.emit.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload).toMatchObject({
      type: 'scope:release',
      requestId: fixture.requestIds.release,
      controllerId: fixture.controllerId,
      scopeId: fixture.scopeId,
    });
    expect(payload).not.toHaveProperty('generation');
  });

  it('scope:reconcile desired 白名单校验并剥离额外字段', async () => {
    const socket = createSocket();
    relay.registerControllerSocket(fixture.controllerId, socket as never);

    const desired = (fixture.commands.scopeReconcile.desired as Array<Record<string, unknown>>).map((entry) => ({
      ...entry,
      secret: 'ignored',
    }));
    await relay.handleCommand({ ...fixture.commands.scopeReconcile, desired });

    const [event, payload] = socket.emit.mock.calls[0] as [string, Record<string, unknown>];
    expect(event).toBe('scope:reconcile');
    expect(payload).toMatchObject({
      type: 'scope:reconcile',
      requestId: fixture.requestIds.reconcile,
      controllerId: fixture.controllerId,
    });
    expect(payload.desired).toEqual(fixture.commands.scopeReconcile.desired);
  });

  it('非法 scopeId（非 ObjectId hex）拒绝：不 emit，写失败结果键 EX 60 + 发布 scope:status', async () => {
    const socket = createSocket();
    relay.registerControllerSocket(fixture.controllerId, socket as never);

    await relay.handleCommand({
      type: 'scope:init',
      requestId: fixture.requestIds.invalid,
      controllerId: fixture.controllerId,
      scopeId: '../../etc',
      generation: 1,
    });

    expect(socket.emit).not.toHaveBeenCalled();
    expect(mockRedis.set).toHaveBeenCalledWith(
      `${RESOURCE_SCOPE_RESULT_PREFIX}${fixture.requestIds.invalid}`,
      expect.any(String),
      'EX',
      RESOURCE_SCOPE_RESULT_TTL_SECONDS,
    );
    expect(RESOURCE_SCOPE_RESULT_TTL_SECONDS).toBe(60);
    const result = parseResultWrite(`${fixture.result.keyPrefix}${fixture.requestIds.invalid}`);
    expect(result).toEqual({
      requestId: fixture.requestIds.invalid,
      success: false,
      error: 'INVALID_SCOPE_ID',
    });

    const envelope = parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL);
    expect(envelope).toMatchObject({
      controllerId: fixture.controllerId,
      requestId: fixture.requestIds.invalid,
      success: false,
      error: 'INVALID_SCOPE_ID',
    });
    expect(envelope).not.toHaveProperty('scopeId');
    expect(envelope?._meta).toBeTypeOf('object');
  });

  it('非法 generation / desired action 写失败结果键与状态事件', async () => {
    const socket = createSocket();
    relay.registerControllerSocket(fixture.controllerId, socket as never);

    await relay.handleCommand({
      type: 'scope:init',
      requestId: 'req-bad-gen',
      controllerId: fixture.controllerId,
      scopeId: fixture.scopeId,
      generation: '1',
    });
    await relay.handleCommand({
      type: 'scope:reconcile',
      requestId: 'req-bad-desired',
      controllerId: fixture.controllerId,
      desired: [{ scopeId: fixture.scopeId, generation: 1, action: 'DROP' }],
    });

    expect(socket.emit).not.toHaveBeenCalled();
    expect(parseResultWrite('scope:result:req-bad-gen')).toMatchObject({
      requestId: 'req-bad-gen',
      scopeId: fixture.scopeId,
      success: false,
      error: 'INVALID_PAYLOAD',
    });
    expect(parseResultWrite('scope:result:req-bad-desired')).toMatchObject({
      requestId: 'req-bad-desired',
      success: false,
      error: 'INVALID_PAYLOAD',
    });
    expect(mockRedis.publish).toHaveBeenCalledTimes(2);
  });

  it('离线控制器：写失败结果键 EX 60 + 发布 scope:status 错误信封（含 controllerId/scopeId/requestId）', async () => {
    const command = {
      ...fixture.commands.scopeRelease,
      requestId: fixture.requestIds.offline,
    };
    await relay.handleCommand(command);

    expect(mockRedis.set).toHaveBeenCalledWith(
      `scope:result:${fixture.requestIds.offline}`,
      expect.any(String),
      'EX',
      60,
    );
    expect(parseResultWrite(`scope:result:${fixture.requestIds.offline}`)).toEqual({
      requestId: fixture.requestIds.offline,
      scopeId: fixture.scopeId,
      success: false,
      error: 'CONTROLLER_OFFLINE',
    });
    expect(parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)).toMatchObject({
      event: 'scope:release:result',
      controllerId: fixture.controllerId,
      scopeId: fixture.scopeId,
      requestId: fixture.requestIds.offline,
      success: false,
      error: 'CONTROLLER_OFFLINE',
    });
  });

  it('命令 traceparent 透传到下发事件与失败状态信封', async () => {
    const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const socket = createSocket();
    relay.registerControllerSocket(fixture.controllerId, socket as never);

    await relay.handleCommand({
      ...fixture.commands.scopeInit,
      _meta: { traceparent },
    });
    const [, payload] = socket.emit.mock.calls[0] as [string, { _meta?: { traceparent?: string } }];
    expect(payload._meta?.traceparent).toBe(traceparent);

    await relay.handleCommand({
      ...fixture.commands.scopeInit,
      requestId: fixture.requestIds.offline,
      controllerId: fixture.controllerId,
      _meta: { traceparent },
    });
    relay.unregisterControllerSocket(fixture.controllerId, socket as never);
    await relay.handleCommand({
      ...fixture.commands.scopeInit,
      requestId: fixture.requestIds.offline,
      controllerId: fixture.controllerId,
      _meta: { traceparent },
    });
    const envelope = parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL);
    expect((envelope?._meta as Record<string, unknown>)?.traceparent).toBe(traceparent);
  });

  it('scope:init:result 成功：写结果键 EX 60 + 发布 scope:status 信封（含 runtime）', async () => {
    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:init:result',
      fixture.events.scopeInitResult,
    );

    expect(mockRedis.set).toHaveBeenCalledWith(
      `scope:result:${fixture.requestIds.init}`,
      expect.any(String),
      'EX',
      60,
    );
    const result = parseResultWrite(`scope:result:${fixture.requestIds.init}`);
    expect(result).toMatchObject(fixture.result.initSuccess as Record<string, unknown>);
    expect(result).not.toHaveProperty('extra');

    const envelope = parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL);
    expect(envelope).toMatchObject({
      ...fixture.status.initSuccessEnvelope,
    });
    expect((envelope?._meta as Record<string, unknown>)).toBeTypeOf('object');
    // 日志仅记录元数据，不打印宿主路径/proxySocket
    const serializedLogs = JSON.stringify(testLog.records);
    expect(serializedLogs).not.toContain('/home/worker/.zag');
    expect(serializedLogs).not.toContain('docker.sock');
  });

  it('scope:init:result 失败与畸形 scopeId 归一为失败回执', async () => {
    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:init:result',
      fixture.events.scopeInitResultFailure,
    );
    expect(parseResultWrite(`scope:result:${fixture.requestIds.init}`)).toEqual({
      requestId: fixture.requestIds.init,
      scopeId: fixture.scopeId,
      success: false,
      error: 'CGROUP_UNAVAILABLE',
    });
    expect(parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)).toMatchObject({
      controllerId: fixture.controllerId,
      scopeId: fixture.scopeId,
      requestId: fixture.requestIds.init,
      success: false,
      error: 'CGROUP_UNAVAILABLE',
    });

    await relay.handleControllerEvent(fixture.controllerId, 'scope:init:result', {
      requestId: 'req-bad-scope-result',
      scopeId: '../escape',
      success: true,
    });
    expect(parseResultWrite('scope:result:req-bad-scope-result')).toMatchObject({
      requestId: 'req-bad-scope-result',
      success: false,
      error: 'INVALID_PAYLOAD',
    });
  });

  it('scope:release:result 成功/部分失败 details 透传；SCOPE_NOT_FOUND 归一幂等成功且省略 error', async () => {
    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:release:result',
      fixture.events.scopeReleaseResult,
    );
    const releaseResult = parseResultWrite(`scope:result:${fixture.requestIds.release}`);
    expect(releaseResult).toMatchObject({
      requestId: fixture.requestIds.release,
      scopeId: fixture.scopeId,
      success: true,
      details: fixture.status.releaseSuccessEnvelope.details,
    });
    expect(releaseResult).not.toHaveProperty('controllerId');
    expect(parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)).toMatchObject(
      fixture.status.releaseSuccessEnvelope,
    );

    mockRedis.set.mockClear();
    mockRedis.publish.mockClear();
    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:release:result',
      fixture.events.scopeReleaseResultPartialFailure,
    );
    const partial = parseResultWrite(`scope:result:${fixture.requestIds.release}`);
    expect(partial).toMatchObject({
      requestId: fixture.requestIds.release,
      scopeId: fixture.scopeId,
      success: false,
      error: 'SCOPE_RELEASE_FAILED',
      details: fixture.events.scopeReleaseResultPartialFailure.details,
    });

    mockRedis.set.mockClear();
    mockRedis.publish.mockClear();
    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:release:result',
      fixture.events.scopeReleaseResultNotFound,
    );
    const notFound = parseResultWrite(`scope:result:${fixture.requestIds.release}`);
    expect(notFound).toEqual({
      requestId: fixture.requestIds.release,
      scopeId: fixture.scopeId,
      success: true,
    });
    const notFoundEnvelope = parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL);
    expect(notFoundEnvelope).toMatchObject({
      controllerId: fixture.controllerId,
      scopeId: fixture.scopeId,
      requestId: fixture.requestIds.release,
      success: true,
    });
    expect(notFoundEnvelope).not.toHaveProperty('error');
  });

  it('scope:reconcile:result 写结果键并发布状态信封（保留 scopes 列表）', async () => {
    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:reconcile:result',
      fixture.events.scopeReconcileResult,
    );

    expect(parseResultWrite(`scope:result:${fixture.requestIds.reconcile}`)).toMatchObject({
      requestId: fixture.requestIds.reconcile,
      scopes: fixture.events.scopeReconcileResult.scopes,
      success: true,
    });
    expect(parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)).toMatchObject({
      event: 'scope:reconcile:result',
      controllerId: fixture.controllerId,
      requestId: fixture.requestIds.reconcile,
      success: true,
      scopes: fixture.events.scopeReconcileResult.scopes,
    });
  });

  it('scope:adopted 发布状态事件信封（保留 scopes 列表）；不写结果键', async () => {
    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:adopted',
      fixture.events.scopeAdopted,
    );

    expect(mockRedis.set).not.toHaveBeenCalled();
    expect(parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)).toMatchObject(
      fixture.status.adoptedEnvelope,
    );

    mockRedis.publish.mockClear();
    await relay.handleControllerEvent(fixture.controllerId, 'scope:adopted', fixture.events.scopeAdoptedEmpty);
    expect(parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)).toMatchObject({
      event: 'scope:adopted',
      controllerId: fixture.controllerId,
      scopes: [],
      success: true,
    });
  });

  it('非法/未知事件与缺失 requestId 的结果不入库、不发布', async () => {
    await relay.handleControllerEvent(fixture.controllerId, 'scope:unknown', {});
    await relay.handleControllerEvent(fixture.controllerId, 'scope:init:result', { scopeId: fixture.scopeId, success: true });
    await relay.handleControllerEvent(fixture.controllerId, 'scope:adopted', { scopes: 'not-array' });
    await relay.handleControllerEvent(fixture.controllerId, 'scope:adopted', null);

    expect(mockRedis.set).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  it('unregister 仅在映射仍归属该 socket 时删除（旧连接不误删新连接）', async () => {
    const first = createSocket('sock-1');
    const second = createSocket('sock-2');
    relay.registerControllerSocket(fixture.controllerId, first as never);
    relay.registerControllerSocket(fixture.controllerId, second as never);

    relay.unregisterControllerSocket(fixture.controllerId, first as never);
    await relay.handleCommand(fixture.commands.scopeInit);
    expect(second.emit).toHaveBeenCalledTimes(1);
    expect(first.emit).not.toHaveBeenCalled();

    relay.unregisterControllerSocket(fixture.controllerId, second as never);
    await relay.handleCommand(fixture.commands.scopeInit);
    expect(second.emit).toHaveBeenCalledTimes(1);
    expect(parseResultWrite(`scope:result:${fixture.requestIds.init}`)).toMatchObject({
      success: false,
      error: 'CONTROLLER_OFFLINE',
    });
  });

  it('结果日志仅记录安全错误码，不打印命令输出/宿主路径/未知字段', async () => {
    await relay.handleControllerEvent(fixture.controllerId, 'scope:release:result', {
      requestId: fixture.requestIds.release,
      scopeId: fixture.scopeId,
      success: false,
      error: 'failed at /home/worker/.zag/workflow-scopes/secret output',
      details: { cgroupKilled: false },
    });
    const serialized = JSON.stringify(testLog.records);
    expect(serialized).not.toContain('/home/worker');
    expect(serialized).not.toContain('secret');
    expect(testLog.records.some((r) => r.event === 'scope.result' && r.success === false)).toBe(true);
  });

  it('scope:*:result 透传原命令 _meta.traceparent（无 OTel SDK 时保留 _meta）', async () => {
    const socket = createSocket();
    relay.registerControllerSocket(fixture.controllerId, socket as never);
    const traceparent = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;
    await relay.handleCommand({
      ...fixture.commands.scopeInit,
      _meta: { traceparent },
    });
    mockRedis.publish.mockClear();

    await relay.handleControllerEvent(
      fixture.controllerId,
      'scope:init:result',
      fixture.events.scopeInitResult,
    );
    const envelope = parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL);
    expect((envelope?._meta as Record<string, unknown>)?.traceparent).toBe(traceparent);
  });

  it('命令 traceparent 消费即删且 TTL 过期后不再透传', async () => {
    vi.useFakeTimers();
    try {
      const socket = createSocket();
      relay.registerControllerSocket(fixture.controllerId, socket as never);
      const traceparent = `00-${'c'.repeat(32)}-${'d'.repeat(16)}-01`;
      await relay.handleCommand({
        ...fixture.commands.scopeRelease,
        _meta: { traceparent },
      });
      mockRedis.publish.mockClear();
      await relay.handleControllerEvent(
        fixture.controllerId,
        'scope:release:result',
        fixture.events.scopeReleaseResult,
      );
      expect(
        (parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)?._meta as Record<string, unknown>)?.traceparent,
      ).toBe(traceparent);

      // 同 requestId 第二次结果不再沿用已消费的 traceparent
      mockRedis.publish.mockClear();
      await relay.handleControllerEvent(
        fixture.controllerId,
        'scope:release:result',
        fixture.events.scopeReleaseResult,
      );
      expect(
        (parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)?._meta as Record<string, unknown>)?.traceparent,
      ).toBeUndefined();

      // TTL 过期清理
      await relay.handleCommand({
        ...fixture.commands.scopeInit,
        requestId: fixture.requestIds.offline,
        controllerId: fixture.controllerId,
        _meta: { traceparent },
      });
      mockRedis.publish.mockClear();
      vi.advanceTimersByTime(61_000);
      await relay.handleControllerEvent(
        fixture.controllerId,
        'scope:init:result',
        { ...fixture.events.scopeInitResult, requestId: fixture.requestIds.offline },
      );
      expect(
        (parsePublished(RESOURCE_SCOPE_STATUS_CHANNEL)?._meta as Record<string, unknown>)?.traceparent,
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
