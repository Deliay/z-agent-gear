import { describe, it, expect, vi } from 'vitest';
import {
  CallbackOutboxDispatcher,
  type CallbackOutboxDispatcherOptions,
  type CallbackOutboxRelayStats,
} from './callback-outbox-dispatcher.js';
import {
  InMemoryCallbackOutboxRepository,
  type CallbackOutboxEnqueueInput,
} from './callback-outbox-repository.js';

function createLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function setup(
  seed: CallbackOutboxEnqueueInput[] = [],
  overrides: Partial<CallbackOutboxDispatcherOptions> = {},
) {
  const repo = new InMemoryCallbackOutboxRepository(seed);
  const agentApiClient = {
    deliverReadyOnce: vi.fn().mockResolvedValue({ ok: true }),
    deliverTerminalOnce: vi.fn().mockResolvedValue({ ok: true }),
  };
  const adminBillingClient = {
    deliverRevokeByHostOnce: vi.fn().mockResolvedValue({ ok: true }),
  };
  const logger = createLogger();
  const dispatcher = new CallbackOutboxDispatcher({
    repository: repo,
    agentApiClient,
    adminBillingClient,
    logger,
    leaseMs: 30_000,
    intervalMs: 1000,
    maxAttempts: 3,
    backoffMaxMs: 60000,
    random: () => 0.5,
    claimantId: 'replica-a',
    ...overrides,
  });
  return { repo, agentApiClient, adminBillingClient, logger, dispatcher };
}

const T0 = new Date('2026-01-01T00:00:00.000Z');

describe('CallbackOutboxDispatcher', () => {
  it('delivers ready and marks delivered with clean lease/lastError', async () => {
    const { repo, agentApiClient, logger, dispatcher } = setup(
      [
        {
          eventId: 'cloud-host.ready:h1:c1',
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: 'h1',
          containerId: 'c1',
          payload: {},
          createdAt: T0,
          nextAttemptAt: T0,
        },
      ],
      { now: () => T0 },
    );
    const stats = await dispatcher.relayOnce();
    expect(stats.delivered).toBe(1);
    expect(agentApiClient.deliverReadyOnce).toHaveBeenCalledWith('h1');
    const record = repo.all()[0]!;
    expect(record.delivered).toBe(true);
    expect(record.deliveredAt).toEqual(T0);
    expect(record.claimedAt).toBeNull();
    expect(record.claimedBy).toBeNull();
    expect(record.attempts).toBe(0);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('delivers terminal snapshot payload including reason/storage and revoke payload separately', async () => {
    const { agentApiClient, adminBillingClient, dispatcher } = setup(
      [
        {
          eventId: 'cloud-host.terminal:h1:c1',
          target: 'agent-api',
          eventType: 'cloud-host.terminal',
          hostId: 'h1',
          containerId: 'c1',
          payload: {
            status: 'failed',
            reason: 'boom',
            storage: { id: 's1', archiveStatus: 'pending', archiveId: 'a1', archiveSkipped: true },
          },
          createdAt: T0,
          nextAttemptAt: T0,
        },
        {
          eventId: 'billing.revoke-by-host:h1:c1',
          target: 'admin-api',
          eventType: 'billing.revoke-by-host',
          hostId: 'h1',
          containerId: 'c1',
          payload: { cloudHostId: 'h1' },
          createdAt: new Date(T0.getTime() + 1),
          nextAttemptAt: T0,
        },
      ],
      { now: () => T0 },
    );
    await dispatcher.relayOnce();
    expect(agentApiClient.deliverTerminalOnce).toHaveBeenCalledWith('h1', 'failed', 'boom', {
      id: 's1',
      archiveStatus: 'pending',
      archiveId: 'a1',
      archiveSkipped: true,
    });
    expect(adminBillingClient.deliverRevokeByHostOnce).toHaveBeenCalledWith('h1');
  });

  it('retries retryable failure with deterministic exponential backoff and dead-letters at maxAttempts', async () => {
    let now = new Date(T0);
    const { repo, agentApiClient, dispatcher } = setup(
      [
        {
          eventId: 'cloud-host.ready:h1:c1',
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: 'h1',
          containerId: 'c1',
          payload: {},
          createdAt: T0,
          nextAttemptAt: T0,
        },
      ],
      { now: () => now, maxAttempts: 2, random: () => 0.5 },
    );
    agentApiClient.deliverReadyOnce.mockResolvedValueOnce({
      ok: false,
      retryable: true,
      status: 503,
      error: 'HTTP 503',
    });
    let stats = await dispatcher.relayOnce();
    expect(stats.failed).toBe(1);
    let record = repo.all()[0]!;
    expect(record.attempts).toBe(1);
    expect(record.failed).toBe(false);
    expect(record.nextAttemptAt.getTime()).toBe(now.getTime() + 1000);
    expect(record.lastError).toBe('HTTP 503');
    expect(record.claimedBy).toBeNull();

    // 未到 nextAttemptAt 不认领
    now = new Date(T0.getTime() + 500);
    stats = await dispatcher.relayOnce();
    expect(stats.claimed).toBe(0);

    now = new Date(T0.getTime() + 2000);
    agentApiClient.deliverReadyOnce.mockResolvedValueOnce({
      ok: false,
      retryable: true,
      status: 503,
      error: 'still down',
    });
    stats = await dispatcher.relayOnce();
    expect(stats.deadLettered).toBe(1);
    record = repo.all()[0]!;
    expect(record.failed).toBe(true);
    expect(record.attempts).toBe(2);
    expect(record.lastError).toBe('still down');

    // 死信不再重试
    now = new Date(T0.getTime() + 100000);
    stats = await dispatcher.relayOnce();
    expect(stats.claimed).toBe(0);
  });

  it('non-retryable 4xx dead-letters immediately without blocking other records or targets', async () => {
    const { repo, agentApiClient, adminBillingClient, dispatcher } = setup(
      [
        {
          eventId: 'bad',
          target: 'agent-api',
          eventType: 'cloud-host.terminal',
          hostId: 'missing',
          containerId: 'c1',
          payload: { status: 'stopped' },
          createdAt: T0,
          nextAttemptAt: T0,
        },
        {
          eventId: 'revoke',
          target: 'admin-api',
          eventType: 'billing.revoke-by-host',
          hostId: 'missing',
          containerId: 'c2',
          payload: { cloudHostId: 'missing' },
          createdAt: new Date(T0.getTime() + 1),
          nextAttemptAt: T0,
        },
        {
          eventId: 'good',
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: 'h-good',
          containerId: 'c3',
          payload: {},
          createdAt: new Date(T0.getTime() + 2),
          nextAttemptAt: T0,
        },
      ],
      { now: () => T0 },
    );
    agentApiClient.deliverTerminalOnce.mockResolvedValueOnce({
      ok: false,
      retryable: false,
      status: 404,
      error: 'agent-api terminal failed: HTTP 404',
    });
    const stats = await dispatcher.relayOnce();
    expect(stats.deadLettered).toBe(1);
    expect(stats.delivered).toBe(2);
    const bad = repo.all().find((r) => r.eventId === 'bad')!;
    expect(bad.failed).toBe(true);
    expect(bad.attempts).toBe(1);
    expect(bad.lastError).toContain('404');
    expect(adminBillingClient.deliverRevokeByHostOnce).toHaveBeenCalledWith('missing');
    expect(agentApiClient.deliverReadyOnce).toHaveBeenCalledWith('h-good');
  });

  it('order barrier: terminal waits for ready even when terminal _id is smaller; admin-api independent', async () => {
    let now = new Date(T0);
    const { repo, agentApiClient, adminBillingClient, dispatcher } = setup(
      [],
      { now: () => now, maxAttempts: 5, random: () => 0.5, claimantId: 'replica-a' },
    );
    // 先插 terminal（_id 更小），再插同毫秒 ready（未来到期），再插 admin revoke（到期）
    await repo.enqueue({
      eventId: 'cloud-host.terminal:h1:c1',
      target: 'agent-api',
      eventType: 'cloud-host.terminal',
      hostId: 'h1',
      containerId: 'c1',
      payload: { status: 'stopped' },
      createdAt: T0,
      nextAttemptAt: T0,
    });
    await repo.enqueue({
      eventId: 'cloud-host.ready:h1:c2',
      target: 'agent-api',
      eventType: 'cloud-host.ready',
      hostId: 'h1',
      containerId: 'c2',
      payload: {},
      createdAt: T0,
      nextAttemptAt: new Date(T0.getTime() + 60_000),
    });
    await repo.enqueue({
      eventId: 'billing.revoke-by-host:h1:c3',
      target: 'admin-api',
      eventType: 'billing.revoke-by-host',
      hostId: 'h1',
      containerId: 'c3',
      payload: { cloudHostId: 'h1' },
      createdAt: T0,
      nextAttemptAt: T0,
    });

    // 首轮：terminal 被屏障释放并对齐 ready.nextAttemptAt（>=now），admin revoke 独立投递
    let stats = await dispatcher.relayOnce();
    expect(adminBillingClient.deliverRevokeByHostOnce).toHaveBeenCalledWith('h1');
    expect(agentApiClient.deliverTerminalOnce).not.toHaveBeenCalled();
    expect(agentApiClient.deliverReadyOnce).not.toHaveBeenCalled();
    const terminalDuringBarrier = repo.all().find((r) => r.eventId.startsWith('cloud-host.terminal'))!;
    expect(terminalDuringBarrier.attempts).toBe(0);
    expect(terminalDuringBarrier.claimedAt).toBeNull();
    expect(terminalDuringBarrier.nextAttemptAt.getTime()).toBe(T0.getTime() + 60_000);

    // 到同时到期时：ready 先投递，随后 terminal 投递
    now = new Date(T0.getTime() + 60_000);
    stats = await dispatcher.relayOnce();
    expect(stats.delivered).toBeGreaterThanOrEqual(1);
    // 该轮可能先认领 terminal 并二次屏障释放（或已命令），再认领 ready；下一轮完成 terminal
    if (!repo.all().find((r) => r.eventId.startsWith('cloud-host.terminal'))!.delivered) {
      await dispatcher.relayOnce();
    }
    const readyRecord = repo.all().find((r) => r.eventId.startsWith('cloud-host.ready'))!;
    const terminalRecord = repo.all().find((r) => r.eventId.startsWith('cloud-host.terminal'))!;
    expect(readyRecord.delivered).toBe(true);
    expect(terminalRecord.delivered).toBe(true);
    expect(readyRecord.deliveredAt!.getTime()).toBeLessThanOrEqual(
      terminalRecord.deliveredAt!.getTime(),
    );
    expect(agentApiClient.deliverReadyOnce).toHaveBeenCalledWith('h1');
    expect(agentApiClient.deliverTerminalOnce).toHaveBeenCalledWith(
      'h1',
      'stopped',
      undefined,
      null,
    );
  });

  it('reclaims expired lease left by a dead replica (restart redelivery)', async () => {
    const repo = new InMemoryCallbackOutboxRepository([
      {
        eventId: 'cloud-host.ready:h1:c1',
        target: 'agent-api',
        eventType: 'cloud-host.ready',
        hostId: 'h1',
        containerId: 'c1',
        payload: {},
        createdAt: T0,
        nextAttemptAt: T0,
      },
    ]);
    // 旧副本在 T0 认领后宕机（租约 30s 未续期）
    await repo.claim(10, 'dead-replica', 30_000, T0);

    const agentApiClient = {
      deliverReadyOnce: vi.fn().mockResolvedValue({ ok: true }),
      deliverTerminalOnce: vi.fn().mockResolvedValue({ ok: true }),
    };
    // 租约内不重复认领
    const insideLease = new CallbackOutboxDispatcher({
      repository: repo,
      agentApiClient,
      adminBillingClient: { deliverRevokeByHostOnce: vi.fn() },
      logger: createLogger(),
      now: () => new Date(T0.getTime() + 10_000),
      leaseMs: 30_000,
      claimantId: 'new-replica',
    });
    expect((await insideLease.relayOnce()).claimed).toBe(0);

    // 租约过期后被新副本重新认领并成功投递
    const afterLease = new CallbackOutboxDispatcher({
      repository: repo,
      agentApiClient,
      adminBillingClient: { deliverRevokeByHostOnce: vi.fn() },
      logger: createLogger(),
      now: () => new Date(T0.getTime() + 31_000),
      leaseMs: 30_000,
      claimantId: 'new-replica',
    });
    const stats = await afterLease.relayOnce();
    expect(stats.claimed).toBe(1);
    expect(stats.delivered).toBe(1);
    const record = repo.all()[0]!;
    expect(record.delivered).toBe(true);
    expect(record.claimedAt).toBeNull();
    expect(record.claimedBy).toBeNull();
    expect(record.attempts).toBe(0);
  });

  it('isolates record processing exceptions and aggregates round logs without per-record info', async () => {
    let now = new Date(T0);
    const { repo, agentApiClient, logger, dispatcher } = setup(
      [
        {
          eventId: 'c1',
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: 'h1',
          containerId: 'c1',
          payload: {},
          createdAt: T0,
          nextAttemptAt: T0,
        },
        {
          eventId: 'c2',
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: 'h2',
          containerId: 'c2',
          payload: {},
          createdAt: new Date(T0.getTime() + 1),
          nextAttemptAt: T0,
        },
      ],
      { now: () => now },
    );
    agentApiClient.deliverReadyOnce
      .mockRejectedValueOnce(new Error('network exploded'))
      .mockResolvedValueOnce({ ok: true });

    const stats = await dispatcher.relayOnce();
    expect(stats.failed).toBe(1);
    expect(stats.delivered).toBe(1);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalled();
    const failedRecord = repo.all().find((r) => r.eventId === 'c1')!;
    expect(failedRecord.attempts).toBe(1);
    expect(failedRecord.lastError).toContain('network exploded');
    expect(repo.all().find((r) => r.eventId === 'c2')!.delivered).toBe(true);
    void now;
  });

  it('start runs immediately and stop drains bounded in-flight round', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { agentApiClient, dispatcher } = setup(
      [
        {
          eventId: 'cloud-host.ready:h1:c1',
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: 'h1',
          containerId: 'c1',
          payload: {},
          createdAt: T0,
          nextAttemptAt: new Date(0),
        },
      ],
      { now: () => new Date(), intervalMs: 100000 },
    );
    agentApiClient.deliverReadyOnce.mockImplementation(async () => {
      await pending;
      return { ok: true };
    });
    dispatcher.start();
    await vi.waitFor(() => expect(agentApiClient.deliverReadyOnce).toHaveBeenCalledTimes(1));
    const stopStarted = Date.now();
    await dispatcher.stop(20);
    expect(Date.now() - stopStarted).toBeLessThan(2000);
    release();
  });

  it('backlog-alert warns when oldest pending exceeds threshold', async () => {
    const now = new Date(T0.getTime() + 200_000);
    const { logger, dispatcher } = setup(
      [
        {
          eventId: 'cloud-host.ready:h1:c1',
          target: 'agent-api',
          eventType: 'cloud-host.ready',
          hostId: 'h1',
          containerId: 'c1',
          payload: {},
          createdAt: T0,
          nextAttemptAt: new Date(T0.getTime() + 500_000),
        },
      ],
      { now: () => now, backlogAlertThresholdMs: 120_000 },
    );
    const stats: CallbackOutboxRelayStats = await dispatcher.relayOnce();
    expect(stats.pendingCount).toBe(1);
    expect(stats.oldestAgeMs).toBe(200_000);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'backlog-alert', pendingCount: 1 }),
      expect.any(String),
    );
  });
});
