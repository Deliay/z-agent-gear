import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  findOneAndUpdate: vi.fn(),
  updateOne: vi.fn(),
  findOne: vi.fn(),
  readSensitive: vi.fn(),
  routeEvent: vi.fn(),
}));

vi.mock('../../models/im-inbound-event.js', () => ({
  ImInboundEvent: {
    findOneAndUpdate: (...args: unknown[]) => ({ lean: () => mocks.findOneAndUpdate(...args) }),
    updateOne: (...args: unknown[]) => mocks.updateOne(...args),
    findOne: (...args: unknown[]) => mocks.findOne(...args),
  },
}));
vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: {
    findOne: () => ({ lean: async () => ({ _id: 'c1', enabled: true, deletedAt: null, platform: 'SLACK', tenantId: 't1', userId: 'u1' }) }),
  },
}));
vi.mock('./im-inbound-service.js', () => ({
  IM_INBOUND_STREAM: 'im:inbound',
  IM_INBOUND_CONSUMER_GROUP: 'im-inbound-workers',
  readImInboundSensitive: (...args: unknown[]) => mocks.readSensitive(...args),
  deleteImInboundSensitive: async () => undefined,
}));

import { ImInboundWorker, IM_INBOUND_CLAIM_LEASE_MS, IM_INBOUND_HEARTBEAT_MS } from './im-inbound-worker.js';

const redis = () => ({ get: async () => null, set: async () => 'OK', eval: async () => 1 } as never);
const claimedAt = new Date('2026-01-01T00:00:00Z');

describe('ImInboundWorker claim fencing / sidecar / lease', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readSensitive.mockResolvedValue({ text: '/help' });
    mocks.routeEvent.mockResolvedValue({ status: 'DONE' });
    mocks.updateOne.mockResolvedValue({ modifiedCount: 1 });
  });

  it('认领租约显著大于 Bot 唤醒超时并配置心跳间隔；逐条认领写入唯一 claim token', async () => {
    expect(IM_INBOUND_CLAIM_LEASE_MS).toBeGreaterThanOrEqual(600_000);
    expect(IM_INBOUND_HEARTBEAT_MS).toBeLessThanOrEqual(30_000);
    mocks.findOneAndUpdate.mockResolvedValueOnce({
      _id: 'e1', status: 'PROCESSING', claimedAt, claimedBy: 'worker-1:token-a', attempts: 0,
      payload: { platform: 'SLACK', eventKind: 'MESSAGE', sensitiveSidecarRequired: true }, appConnectionId: 'c1',
    }).mockResolvedValueOnce(null);
    const worker = new ImInboundWorker({ redis, router: { routeEvent: mocks.routeEvent } });
    const processed = await worker.processDue(new Date('2026-01-01T00:01:00Z'));
    expect(processed).toBe(1);
    const claimUpdate = mocks.findOneAndUpdate.mock.calls[0][1];
    expect(claimUpdate.$set.claimedBy).toMatch(/^im-inbound-/);
    // 首次 updateOne 为副作用前条件续租（而非无条件终态更新）
    expect(mocks.updateOne.mock.calls[0][0]).toMatchObject({
      _id: 'e1', status: 'PROCESSING', claimedBy: 'worker-1:token-a',
    });
    expect(mocks.routeEvent).toHaveBeenCalledTimes(1);
  });

  it('副作用前复核 claim 所有权失败（失锁）时跳过路由/发送，不执行重复副作用', async () => {
    mocks.findOneAndUpdate.mockResolvedValueOnce({
      _id: 'e2', status: 'PROCESSING', claimedAt, claimedBy: 'old-worker:token-x', attempts: 0,
      payload: { platform: 'SLACK', eventKind: 'MESSAGE', sensitiveSidecarRequired: true }, appConnectionId: 'c1',
    }).mockResolvedValueOnce(null);
    mocks.updateOne.mockResolvedValue({ modifiedCount: 0 });
    const worker = new ImInboundWorker({ redis, router: { routeEvent: mocks.routeEvent } });
    await worker.processDue(new Date('2026-01-01T00:01:00Z'));
    expect(mocks.routeEvent).not.toHaveBeenCalled();
    expect(mocks.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ claimedBy: 'old-worker:token-x' }),
      expect.objectContaining({ $set: expect.objectContaining({ claimedAt: expect.any(Date) }) }),
    );
  });

  it('应有敏感内容但 Redis sidecar 缺失时按可重试失败处理（不清空 DONE）', async () => {
    mocks.readSensitive.mockResolvedValue(null);
    mocks.findOneAndUpdate.mockResolvedValueOnce({
      _id: 'e3', status: 'PROCESSING', claimedAt, claimedBy: 'worker-1:token-c', attempts: 0,
      payload: { platform: 'SLACK', eventKind: 'MESSAGE', sensitiveSidecarRequired: true }, appConnectionId: 'c1',
    }).mockResolvedValueOnce(null);
    const worker = new ImInboundWorker({ redis, router: { routeEvent: mocks.routeEvent } });
    await worker.processDue(new Date('2026-01-01T00:01:00Z'));
    expect(mocks.routeEvent).not.toHaveBeenCalled();
    const failureCall = mocks.updateOne.mock.calls.find(
      (call) => (call[1] as { $set?: { status?: string } })?.$set?.status === 'FAILED',
    );
    expect(failureCall).toBeTruthy();
    expect((failureCall![1] as { $set: Record<string, unknown> }).$set).toMatchObject({
      lastErrorCode: 'IM_INBOUND_SENSITIVE_UNAVAILABLE',
      attempts: 1,
    });
  });

  it('终态更新带 claimedBy/claimedAt 条件（并发重认领后旧 Worker 不覆盖新状态）', async () => {
    mocks.findOneAndUpdate.mockResolvedValueOnce({
      _id: 'e4', status: 'PROCESSING', claimedAt, claimedBy: 'worker-1:token-d', attempts: 0,
      payload: { platform: 'SLACK', eventKind: 'MESSAGE', sensitiveSidecarRequired: true }, appConnectionId: 'c1',
    }).mockResolvedValueOnce(null);
    const worker = new ImInboundWorker({ redis, router: { routeEvent: mocks.routeEvent } });
    await worker.processDue(new Date('2026-01-01T00:01:00Z'));
    const terminalCall = mocks.updateOne.mock.calls.find(
      (call) => (call[1] as { $set?: { status?: string } })?.$set?.status === 'DONE',
    );
    expect(terminalCall).toBeTruthy();
    expect(terminalCall![0]).toMatchObject({
      _id: 'e4', status: 'PROCESSING', claimedBy: 'worker-1:token-d',
    });
    expect((terminalCall![0] as { claimedAt?: unknown }).claimedAt).toBeInstanceOf(Date);
  });
});
