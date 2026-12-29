import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AutomationCronScheduler } from './cron-scheduler.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-automation-cron-scheduler-test'));
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
const db = () => mongoose.connection.db!;

async function seedCronTrigger(nextRunAt: Date, overrides: Record<string, unknown> = {}) {
  const id = new mongoose.Types.ObjectId();
  await db().collection('automationtriggers').insertOne({
    _id: id,
    tenantId: new mongoose.Types.ObjectId(),
    workspaceId: new mongoose.Types.ObjectId(),
    createdByUserId: new mongoose.Types.ObjectId(),
    name: 'cron-trigger',
    kind: 'CRON',
    enabled: true,
    targetKind: 'SESSION',
    targetConfig: {},
    cronExpr: '*/15 * * * *',
    timezone: 'UTC',
    nextRunAt,
    payloadTemplate: null,
    dedupeKeyExpr: null,
    dedupeWindowSec: 0,
    cooldownSec: 0,
    lastTriggeredAt: null,
    lastRunStatus: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  return id;
}

describe('AutomationCronScheduler 多副本 CAS 与 Misfire', () => {
  beforeEach(async () => {
    await db().collection('automationtriggers').deleteMany({});
  });

  it('两个副本并发 tick：单文档 CAS 仅 1 次执行，nextRunAt 推进至未来', async () => {
    const now = new Date('2026-12-25T10:00:30.000Z');
    const scheduledAt = new Date(now.getTime() - 5000);
    const id = await seedCronTrigger(scheduledAt);
    const execute = vi.fn().mockResolvedValue({ status: 'SUCCEEDED' });
    const deps = {
      executor: { execute },
      now: () => now,
      graceMs: 120_000,
      pollIntervalMs: 0,
    };
    const replicaA = new AutomationCronScheduler(deps as never);
    const replicaB = new AutomationCronScheduler(deps as never);
    await Promise.all([replicaA.tick(), replicaB.tick()]);
    expect(execute).toHaveBeenCalledTimes(1);
    const trigger = await db().collection('automationtriggers').findOne({ _id: id });
    const next = trigger?.nextRunAt as Date;
    expect(next).toBeInstanceOf(Date);
    expect(next.getTime()).toBeGreaterThan(now.getTime());
    expect((next.toISOString())).toBe('2026-12-25T10:15:00.000Z');
    expect(execute.mock.calls[0]![0]).toMatchObject({ source: 'CRON', previousLastTriggeredAt: null });
  });

  it('超过 2 分钟宽限窗口的 Misfire：仅推进 nextRunAt，跳过执行 0 补发', async () => {
    const now = new Date('2026-12-25T10:00:30.000Z');
    const scheduledAt = new Date(now.getTime() - 300_000);
    const id = await seedCronTrigger(scheduledAt, { lastTriggeredAt: new Date('2026-12-20T00:00:00.000Z') });
    const execute = vi.fn();
    const scheduler = new AutomationCronScheduler({
      executor: { execute },
      now: () => now,
      graceMs: 120_000,
      pollIntervalMs: 0,
    } as never);
    await scheduler.tick();
    expect(execute).not.toHaveBeenCalled();
    const trigger = await db().collection('automationtriggers').findOne({ _id: id });
    expect((trigger?.nextRunAt as Date).getTime()).toBeGreaterThan(now.getTime());
    expect((trigger?.lastTriggeredAt as Date).toISOString()).toBe('2026-12-20T00:00:00.000Z');
  });

  it('pollIntervalMs=0 禁用启动定时器', () => {
    const scheduler = new AutomationCronScheduler({ executor: { execute: vi.fn() }, pollIntervalMs: 0 } as never);
    expect(() => scheduler.start()).not.toThrow();
    scheduler.stop();
  });
});
