import { describe, it, expect } from 'vitest';
import {
  InMemoryCallbackOutboxRepository,
  type CallbackOutboxEnqueueInput,
} from './callback-outbox-repository.js';

const base = (overrides: Partial<CallbackOutboxEnqueueInput> = {}): CallbackOutboxEnqueueInput => ({
  eventId: 'cloud-host.ready:h1:c1',
  target: 'agent-api',
  eventType: 'cloud-host.ready',
  hostId: 'h1',
  containerId: 'c1',
  payload: {},
  ...overrides,
});

describe('CallbackOutboxRepository (in-memory equivalent)', () => {
  it('enqueue is idempotent on duplicate eventId', async () => {
    const repo = new InMemoryCallbackOutboxRepository();
    expect(await repo.enqueue(base())).toBe(true);
    expect(await repo.enqueue(base())).toBe(false);
    expect(repo.all()).toHaveLength(1);
  });

  it('claim respects lease, excludes failed/delivered and re-claims expired leases', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const repo = new InMemoryCallbackOutboxRepository([
      base({ eventId: 'e1', createdAt: now, nextAttemptAt: now }),
      base({ eventId: 'e2', createdAt: now, nextAttemptAt: now }),
      base({ eventId: 'e3', createdAt: now, nextAttemptAt: new Date(now.getTime() + 60_000) }),
    ]);
    const first = await repo.claim(10, 'replica-a', 30_000, now);
    expect(first.map((r) => r.eventId)).toEqual(['e1', 'e2']);
    expect(first.every((r) => r.claimedBy === 'replica-a')).toBe(true);

    // lease 内不可被重复认领
    const second = await repo.claim(10, 'replica-b', 30_000, new Date(now.getTime() + 10_000));
    expect(second).toHaveLength(0);

    // 过期后可被重新认领
    const expired = new Date(now.getTime() + 31_000);
    const third = await repo.claim(10, 'replica-b', 30_000, expired);
    expect(third.map((r) => r.eventId)).toEqual(['e1', 'e2']);
    expect(third.every((r) => r.claimedBy === 'replica-b')).toBe(true);
  });

  it('order barrier picks earlier event by createdAt, priority (ready before terminal), then _id', async () => {
    const repo = new InMemoryCallbackOutboxRepository();
    const t = new Date('2026-01-01T00:00:00.000Z');
    // 先插 terminal（_id 更小），再插同毫秒 ready：ready 仍应视为更早
    await repo.enqueue(
      base({
        eventId: 'cloud-host.terminal:h1:c1',
        eventType: 'cloud-host.terminal',
        containerId: 'c1',
        createdAt: t,
      }),
    );
    await repo.enqueue(base({ eventId: 'cloud-host.ready:h1:c2', containerId: 'c2', createdAt: t }));
    const claimed = await repo.claim(10, 'a', 30_000, t);
    const terminal = claimed.find((r) => r.eventType === 'cloud-host.terminal')!;
    const ready = claimed.find((r) => r.eventType === 'cloud-host.ready')!;
    const earlier = await repo.findEarlierPending('agent-api', 'h1', terminal);
    expect(earlier?.eventId).toBe('cloud-host.ready:h1:c2');
    // ready 自身没有更早的 ready（terminal 优先级更晚）
    expect(await repo.findEarlierPending('agent-api', 'h1', ready)).toBeNull();
    // 同毫秒同优先级按 _id 顺序
    await repo.enqueue(base({ eventId: 'cloud-host.ready:h1:c1', containerId: 'c1', createdAt: t }));
    const all = await repo.claim(10, 'b', 30_000, t);
    const readyC1 = all.find((r) => r.eventId === 'cloud-host.ready:h1:c1')!;
    expect((await repo.findEarlierPending('agent-api', 'h1', readyC1))?.eventId).toBe(
      'cloud-host.ready:h1:c2',
    );
  });

  it('admin-api records never participate in order barrier', async () => {
    const repo = new InMemoryCallbackOutboxRepository();
    const t = new Date();
    await repo.enqueue(
      base({
        eventId: 'cloud-host.terminal:h1:c1',
        eventType: 'cloud-host.terminal',
        createdAt: t,
      }),
    );
    const revoke = await repo.enqueue(
      base({
        eventId: 'billing.revoke-by-host:h1:c2',
        target: 'admin-api',
        eventType: 'billing.revoke-by-host',
        containerId: 'c2',
        payload: { cloudHostId: 'h1' },
        createdAt: new Date(t.getTime() - 1000),
      }),
    );
    expect(revoke).toBe(true);
    const claimed = await repo.claim(10, 'a', 30_000, t);
    const revokeRecord = claimed.find((r) => r.target === 'admin-api')!;
    expect(await repo.findEarlierPending('admin-api', 'h1', revokeRecord)).toBeNull();
  });

  it('markDelivered CAS and markRetry clears claim; releaseWithAlignment aligns nextAttemptAt', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const repo = new InMemoryCallbackOutboxRepository([
      base({ eventId: 'e1', createdAt: now, nextAttemptAt: now }),
    ]);
    await repo.claim(10, 'a', 30_000, now);

    const aligned = new Date(now.getTime() + 5000);
    expect(await repo.releaseWithAlignment('e1', aligned, 'a')).toBe(true);
    expect(await repo.releaseWithAlignment('e1', aligned, 'a')).toBe(false);
    let record = repo.all()[0]!;
    expect(record.claimedAt).toBeNull();
    expect(record.claimedBy).toBeNull();
    expect(record.attempts).toBe(0);
    expect(record.nextAttemptAt).toEqual(aligned);

    await repo.claim(10, 'b', 30_000, aligned);
    const next = new Date(aligned.getTime() + 1000);
    expect(
      await repo.markRetry(
        'e1',
        { attempts: 2, nextAttemptAt: next, lastError: 'boom', failed: false },
        aligned,
      ),
    ).toBe(true);
    record = repo.all()[0]!;
    expect(record.attempts).toBe(2);
    expect(record.lastError).toBe('boom');
    expect(record.claimedBy).toBeNull();

    expect(await repo.markDelivered('e1', next)).toBe(true);
    expect(await repo.markDelivered('e1', next)).toBe(false);
    record = repo.all()[0]!;
    expect(record.delivered).toBe(true);
    expect(record.deliveredAt).toEqual(next);
    expect(record.claimedAt).toBeNull();

    // 死信隔离
    await repo.enqueue(base({ eventId: 'e2', createdAt: now, nextAttemptAt: now }));
    await repo.claim(10, 'c', 30_000, now);
    expect(
      await repo.markRetry(
        'e2',
        { attempts: 1, nextAttemptAt: now, lastError: '404', failed: true },
        now,
      ),
    ).toBe(true);
    expect(repo.all().find((r) => r.eventId === 'e2')?.failed).toBe(true);
  });

  it('getStats aggregates pending count, oldest age and dead letters', async () => {
    const now = new Date('2026-01-01T00:05:00.000Z');
    const repo = new InMemoryCallbackOutboxRepository([
      base({ eventId: 'pending-1', createdAt: new Date(now.getTime() - 10_000) }),
      base({ eventId: 'pending-2', createdAt: new Date(now.getTime() - 120_000) }),
      base({ eventId: 'delivered-1', createdAt: new Date(now.getTime() - 300_000) }),
      base({ eventId: 'failed-1', createdAt: new Date(now.getTime() - 400_000) }),
    ]);
    await repo.markDelivered('delivered-1', now);
    await repo.markRetry(
      'failed-1',
      { attempts: 1, nextAttemptAt: now, lastError: 'bad', failed: true },
      now,
    );
    const stats = await repo.getStats(now);
    expect(stats.pendingCount).toBe(2);
    expect(stats.oldestPendingCreatedAt?.getTime()).toBe(now.getTime() - 120_000);
    expect(stats.oldestAgeMs).toBe(120_000);
    expect(stats.deadLetterCount).toBe(1);
  });
});
