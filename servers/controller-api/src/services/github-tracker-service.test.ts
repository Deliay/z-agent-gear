import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../middleware/redis.js', () => ({ getRedisClient: vi.fn() }));
vi.mock('../models/controller.js', () => ({ Controller: { findById: vi.fn() } }));
vi.mock('./session.js', () => ({ sessionService: { getSocketId: vi.fn() } }));

import { getRedisClient } from '../middleware/redis.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';
import { GitHubTrackerRelayService } from './github-tracker-service.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/github-tracker-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  requests: Record<string, Record<string, unknown>>;
  results: Record<string, unknown>;
};

const redisMock = { set: vi.fn().mockResolvedValue('OK') };
const socket = { emit: vi.fn() };
const io = { sockets: { sockets: new Map() } };

function requestPayload(name: string): Record<string, unknown> {
  const { type: _type, requestId: _requestId, controllerId: _controllerId, ...rest } =
    fixture.requests[name];
  return rest;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRedisClient).mockReturnValue(redisMock as never);
  vi.mocked(Controller.findById).mockReturnValue({
    lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', keyId: { toString: () => 'key-1' } }),
  } as never);
  vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-123');
  io.sockets.sockets.clear();
  io.sockets.sockets.set('socket-123', socket as never);
});

describe('GitHubTrackerRelayService.handleTracker', () => {
  it('白名单校验通过后转发控制器 socket（含 controllerId/requestId/_meta），五个 action 共享 fixture 可用', async () => {
    const service = new GitHubTrackerRelayService();
    service.start(io as never);
    await service.handleTracker('ght-issue-list', 'ctrl-1', requestPayload('issue_list'));
    expect(socket.emit).toHaveBeenCalledWith(
      'github:tracker',
      expect.objectContaining({
        requestId: 'ght-issue-list',
        controllerId: 'ctrl-1',
        path: '/home/fake/project',
        action: 'issue_list',
        repoFullName: 'owner/repo',
        state: 'open',
        labels: ['bug', 'p1'],
        page: 1,
        perPage: 20,
        _meta: {},
      }),
    );
    expect(Controller.findById).toHaveBeenCalledWith('ctrl-1');
    expect(sessionService.getSocketId).toHaveBeenCalledWith('key-1');
    expect(redisMock.set).not.toHaveBeenCalled();

    socket.emit.mockClear();
    await service.handleTracker('ght-pr-detail', 'ctrl-1', requestPayload('pr_detail'));
    expect(socket.emit).toHaveBeenCalledWith(
      'github:tracker',
      expect.objectContaining({ action: 'pr_detail', number: 42, _meta: {} }),
    );
    socket.emit.mockClear();
    await service.handleTracker('ght-check-log', 'ctrl-1', requestPayload('check_log_job'));
    expect(socket.emit).toHaveBeenCalledWith(
      'github:tracker',
      expect.objectContaining({
        action: 'check_log',
        checkRunId: '9001',
        jobId: '123',
        runId: '77',
      }),
    );

    socket.emit.mockClear();
    await service.handleTracker('ght-label-list', 'ctrl-1', requestPayload('label_list'));
    expect(socket.emit).toHaveBeenCalledWith(
      'github:tracker',
      expect.objectContaining({
        type: 'github:tracker',
        requestId: 'ght-label-list',
        controllerId: 'ctrl-1',
        path: '/home/fake/project',
        action: 'label_list',
        repoFullName: 'owner/repo',
        _meta: {},
      }),
    );
    const emittedLabelPayload = socket.emit.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(emittedLabelPayload).sort()).toEqual(
      ['_meta', 'action', 'controllerId', 'path', 'repoFullName', 'requestId', 'type'],
    );
  });

  it('未知字段/非法 action/缺 number/非法 page/labels/check_log 缺 id → 即时写 INVALID_PAYLOAD EX 60，不转发', async () => {
    const service = new GitHubTrackerRelayService();
    service.start(io as never);
    const invalidPayloads: Array<Record<string, unknown>> = [
      requestPayload('invalid_payload'),
      { ...requestPayload('issue_list'), action: 'issue_delete' },
      { ...requestPayload('issue_detail'), number: undefined },
      { ...requestPayload('issue_list'), page: 0 },
      { ...requestPayload('issue_list'), perPage: 51 },
      { ...requestPayload('issue_list'), labels: Array.from({ length: 11 }, (_, i) => `l${i}`) },
      { ...requestPayload('issue_list'), state: 'pending' },
      { ...requestPayload('check_log'), checkRunId: undefined, jobId: undefined },
    ];
    for (let index = 0; index < invalidPayloads.length; index += 1) {
      await service.handleTracker(`bad-${index}`, 'ctrl-1', invalidPayloads[index]);
    }
    expect(socket.emit).not.toHaveBeenCalled();
    expect(redisMock.set).toHaveBeenCalledTimes(invalidPayloads.length);
    for (let index = 0; index < invalidPayloads.length; index += 1) {
      expect(redisMock.set).toHaveBeenCalledWith(
        `github:tracker:bad-${index}`,
        JSON.stringify({ success: false, code: 'INVALID_PAYLOAD', error: 'invalid payload' }),
        'EX',
        60,
      );
    }
  });

  it('未注入 io / 控制器缺失 / 控制器离线/socket 缺失 → 即时写 GH_UNAVAILABLE，不抛异常', async () => {
    const notStarted = new GitHubTrackerRelayService();
    await notStarted.handleTracker('req-1', 'ctrl-1', requestPayload('issue_list'));
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-1',
      JSON.stringify({ success: false, code: 'GH_UNAVAILABLE', error: 'github cli unavailable' }),
      'EX',
      60,
    );

    redisMock.set.mockClear();
    const service = new GitHubTrackerRelayService();
    service.start(io as never);
    vi.mocked(Controller.findById).mockReturnValueOnce({ lean: vi.fn().mockResolvedValue(null) } as never);
    await service.handleTracker('req-2', 'ctrl-missing', requestPayload('issue_list'));
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-2',
      expect.stringContaining('"GH_UNAVAILABLE"'),
      'EX',
      60,
    );

    redisMock.set.mockClear();
    vi.mocked(sessionService.getSocketId).mockResolvedValueOnce(null);
    await service.handleTracker('req-3', 'ctrl-1', requestPayload('issue_list'));
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-3',
      expect.stringContaining('"GH_UNAVAILABLE"'),
      'EX',
      60,
    );
    expect(socket.emit).not.toHaveBeenCalled();
  });
});

describe('GitHubTrackerRelayService.handleTrackerResult', () => {
  it('成功结果原样限制安全字段写入 Redis EX 60（共享协议 fixture 结果）；控制字段/未知字段被忽略', async () => {
    const service = new GitHubTrackerRelayService();
    const fixtureResult = fixture.results.issue_list as Record<string, unknown>;
    await service.handleTrackerResult('req-ok', {
      requestId: 'req-ok',
      ...fixtureResult,
      code: 'SHOULD_BE_IGNORED',
      evil: 'x',
    } as never);
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-ok',
      JSON.stringify(fixtureResult),
      'EX',
      60,
    );

    redisMock.set.mockClear();
    const fixtureLabelResult = fixture.results.label_list as Record<string, unknown>;
    await service.handleTrackerResult('req-label-ok', {
      requestId: 'req-label-ok',
      ...fixtureLabelResult,
    } as never);
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-label-ok',
      JSON.stringify(fixtureLabelResult),
      'EX',
      60,
    );
  });

  it('失败结果归一安全 code/error（不泄漏 gh 原文，共享 fixture 错误码），限流保留 retryAfterSeconds；超大 data 拒绝', async () => {
    const service = new GitHubTrackerRelayService();
    const fixtureErrors = fixture.results.errors as Record<string, Record<string, unknown>>;
    const fixtureRate = fixtureErrors.GH_RATE_LIMITED;
    await service.handleTrackerResult('req-fail', {
      ...fixtureRate,
      error: 'gh stderr SECRET_TOKEN=abc',
    });
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-fail',
      JSON.stringify(fixtureRate),
      'EX',
      60,
    );

    redisMock.set.mockClear();
    await service.handleTrackerResult('req-fail-2', {
      success: false,
      code: 'NOT_A_REAL_CODE',
      error: 'raw stderr',
    });
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-fail-2',
      JSON.stringify({ success: false, code: 'GH_UNAVAILABLE', error: 'github cli unavailable' }),
      'EX',
      60,
    );

    redisMock.set.mockClear();
    await service.handleTrackerResult('req-huge', {
      success: true,
      data: { blob: 'x'.repeat(1024 * 1024 + 10) },
    });
    expect(redisMock.set).toHaveBeenCalledWith(
      'github:tracker:req-huge',
      expect.stringContaining('"INVALID_PAYLOAD"'),
      'EX',
      60,
    );
  });
});
