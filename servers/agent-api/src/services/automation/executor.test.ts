import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AutomationExecutor } from './executor.js';
import { AutomationError } from './errors.js';
import type { AutomationTrafficGuard } from './traffic-guard.js';
import type { AutomationTargetDispatcher } from './dispatchers/types.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-automation-executor-test'));
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

async function seedTrigger(overrides: Record<string, unknown> = {}) {
  const tenantId = new mongoose.Types.ObjectId();
  const workspaceId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  await db().collection('workspaces').insertOne({
    _id: workspaceId,
    tenantId,
    name: '全局工作区',
    type: 'global',
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db().collection('tenantmembers').insertOne({
    tenantId,
    userId,
    role: 'admin',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const triggerId = new mongoose.Types.ObjectId();
  const trigger: Record<string, unknown> = {
    _id: triggerId,
    tenantId,
    workspaceId,
    createdByUserId: userId,
    updatedByUserId: null,
    name: '测试触发器',
    description: null,
    kind: 'WEBHOOK',
    enabled: true,
    targetKind: 'SESSION',
    targetConfig: {
      session: {
        controllerId: new mongoose.Types.ObjectId(),
        workingDirectoryId: new mongoose.Types.ObjectId(),
        acpServerType: 'opencode',
        initNewWorktree: false,
      },
    },
    cronExpr: null,
    timezone: null,
    nextRunAt: null,
    authMode: 'HMAC_SHA256',
    signatureHeader: 'X-ZAG-Signature-256',
    signatureFormat: 'SHA256_HEX_PREFIXED',
    webhookSecretHint: '...1234',
    rateLimitPerMinute: 30,
    payloadTemplate: '告警 {{payload.id}}',
    dedupeKeyExpr: 'k:{{payload.id}}',
    dedupeWindowSec: 300,
    cooldownSec: 0,
    lastTriggeredAt: null,
    lastRunStatus: null,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
  await db().collection('automationtriggers').insertOne(trigger);
  return { triggerId: String(triggerId), tenantId: String(tenantId), workspaceId: String(workspaceId), userId: String(userId), trigger };
}

function fakeGuard(overrides: Partial<Record<keyof AutomationTrafficGuard, unknown>> = {}) {
  return {
    acquireDedupe: vi.fn().mockResolvedValue({ state: 'ACQUIRED', redisKey: 'k' }),
    releaseDedupe: vi.fn().mockResolvedValue(undefined),
    acquireCooldown: vi.fn().mockResolvedValue({ state: 'ACQUIRED' }),
    ...overrides,
  } as unknown as AutomationTrafficGuard;
}

describe('AutomationExecutor 执行管线', () => {
  beforeEach(async () => {
    for (const name of ['workspaces', 'tenantmembers', 'automationtriggers', 'automationruns', 'notificationoutbox']) {
      await db().collection(name).deleteMany({});
    }
  });

  it('权限复核通过 → 渲染 → 派发成功 → 落库并更新 lastTriggeredAt', async () => {
    const seed = await seedTrigger();
    const dispatch = vi.fn().mockResolvedValue({ createdResourceType: 'SESSION', createdResourceId: new mongoose.Types.ObjectId().toString() });
    const notificationPublisher = { enqueueAutomationRunFailed: vi.fn() };
    const executor = new AutomationExecutor({
      trafficGuard: fakeGuard(),
      dispatchers: { SESSION: { dispatch } as unknown as AutomationTargetDispatcher },
      notificationPublisher,
    });
    const result = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: { id: 42 },
      headers: {},
      sourceSummary: 'Webhook push',
    });
    expect(result.status).toBe('SUCCEEDED');
    expect(result.createdResourceType).toBe('SESSION');
    expect(result.createdResourceId).toMatch(/^[a-f\d]{24}$/);
    expect(dispatch.mock.calls[0]![0].renderedPrompt).toBe('告警 42');
    expect(notificationPublisher.enqueueAutomationRunFailed).not.toHaveBeenCalled();
    const saved = await db().collection('automationruns').findOne({ _id: new mongoose.Types.ObjectId(result.runId) });
    expect(saved).toMatchObject({ status: 'SUCCEEDED', dedupeKey: 'k:42' });
    const trigger = await db().collection('automationtriggers').findOne({ _id: new mongoose.Types.ObjectId(seed.triggerId) });
    expect(trigger?.lastTriggeredAt).toBeInstanceOf(Date);
    expect(trigger?.lastRunStatus).toBe('SUCCEEDED');
  });

  it('幂等去重命中 → SKIPPED_DEDUPE，不派发不写 lastTriggeredAt', async () => {
    const seed = await seedTrigger();
    const dispatch = vi.fn();
    const guard = fakeGuard({
      acquireDedupe: vi.fn().mockResolvedValue({ state: 'DUPLICATE', redisKey: 'k' }),
    });
    const executor = new AutomationExecutor({
      trafficGuard: guard,
      dispatchers: { SESSION: { dispatch } as unknown as AutomationTargetDispatcher },
      notificationPublisher: { enqueueAutomationRunFailed: vi.fn() },
    });
    const result = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: { id: 42 },
      headers: {},
      sourceSummary: 'Webhook push',
    });
    expect(result.status).toBe('SKIPPED_DEDUPE');
    expect(dispatch).not.toHaveBeenCalled();
    expect(result.dedupeKey).toBe('k:42');
    const trigger = await db().collection('automationtriggers').findOne({ _id: new mongoose.Types.ObjectId(seed.triggerId) });
    expect(trigger?.lastTriggeredAt).toBeNull();
  });

  it('派发失败 → FAILED、释放去重锁、保留冷却锁并触发失败通知', async () => {
    const seed = await seedTrigger({ cooldownSec: 60 });
    const dispatch = vi.fn().mockRejectedValue(new AutomationError('TARGET_CONTROLLER_OFFLINE'));
    const guard = fakeGuard();
    const notificationPublisher = { enqueueAutomationRunFailed: vi.fn().mockResolvedValue(undefined) };
    const executor = new AutomationExecutor({
      trafficGuard: guard,
      dispatchers: { SESSION: { dispatch } as unknown as AutomationTargetDispatcher },
      notificationPublisher,
    });
    const result = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: { id: 42 },
      headers: {},
      sourceSummary: 'Webhook push',
    });
    expect(result.status).toBe('FAILED');
    expect(result.errorCode).toBe('TARGET_CONTROLLER_OFFLINE');
    expect(guard.releaseDedupe).toHaveBeenCalledWith(seed.triggerId, 'k:42');
    expect(notificationPublisher.enqueueAutomationRunFailed).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'TARGET_CONTROLLER_OFFLINE', triggerId: seed.triggerId }),
    );
  });

  it('创建者被移出租户 → 实时权限复核拒绝，不派发并通知管理员回退路径', async () => {
    const seed = await seedTrigger();
    await db().collection('tenantmembers').deleteMany({ userId: new mongoose.Types.ObjectId(seed.userId) });
    const dispatch = vi.fn();
    const notificationPublisher = { enqueueAutomationRunFailed: vi.fn().mockResolvedValue(undefined) };
    const executor = new AutomationExecutor({
      trafficGuard: fakeGuard(),
      dispatchers: { SESSION: { dispatch } as unknown as AutomationTargetDispatcher },
      notificationPublisher,
    });
    const result = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: {},
      headers: {},
      sourceSummary: 'Webhook push',
    });
    expect(result.status).toBe('FAILED');
    expect(result.errorCode).toBe('AUTOMATION_ACTOR_PERMISSION_DENIED');
    expect(dispatch).not.toHaveBeenCalled();
    expect(notificationPublisher.enqueueAutomationRunFailed).toHaveBeenCalled();
  });

  it('普通工作区非 admin 必须存在 WorkspaceMember，缺失时拒绝执行且不派发', async () => {
    const seed = await seedTrigger();
    const tenantObjectId = new mongoose.Types.ObjectId(seed.tenantId);
    const workspaceObjectId = new mongoose.Types.ObjectId(seed.workspaceId);
    const userObjectId = new mongoose.Types.ObjectId(seed.userId);
    const adminObjectId = new mongoose.Types.ObjectId();
    await db().collection('workspaces').updateOne(
      { _id: workspaceObjectId },
      { $set: { type: 'normal' } },
    );
    await db().collection('tenantmembers').updateOne(
      { tenantId: tenantObjectId, userId: userObjectId },
      { $set: { role: 'developer' } },
    );
    await db().collection('tenantmembers').insertOne({
      tenantId: tenantObjectId,
      userId: adminObjectId,
      role: 'admin',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const dispatch = vi.fn().mockResolvedValue({
      createdResourceType: 'SESSION',
      createdResourceId: new mongoose.Types.ObjectId().toString(),
    });
    const notificationPublisher = { enqueueAutomationRunFailed: vi.fn().mockResolvedValue(undefined) };
    const executor = new AutomationExecutor({
      trafficGuard: fakeGuard(),
      dispatchers: { SESSION: { dispatch } as unknown as AutomationTargetDispatcher },
      notificationPublisher,
    });
    const denied = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: { id: 1 },
      headers: {},
      sourceSummary: 'Webhook push',
    });
    expect(denied.status).toBe('FAILED');
    expect(denied.errorCode).toBe('AUTOMATION_ACTOR_PERMISSION_DENIED');
    expect(dispatch).not.toHaveBeenCalled();

    await db().collection('workspacemembers').insertOne({
      workspaceId: workspaceObjectId,
      tenantId: tenantObjectId,
      userId: userObjectId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const allowed = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: { id: 2 },
      headers: {},
      sourceSummary: 'Webhook push',
    });
    expect(allowed.status).toBe('SUCCEEDED');
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('自定义 signatureHeader：渲染与去重键均不泄露请求头明文密钥', async () => {
    const seed = await seedTrigger({
      signatureHeader: 'X-My-Token',
      payloadTemplate: '{{headers.x-my-token}}|{{payload.ok}}',
      dedupeKeyExpr: 'k:{{headers.x-my-token}}',
    });
    const dispatch = vi.fn().mockResolvedValue({
      createdResourceType: 'SESSION',
      createdResourceId: new mongoose.Types.ObjectId().toString(),
    });
    const executor = new AutomationExecutor({
      trafficGuard: fakeGuard(),
      dispatchers: { SESSION: { dispatch } as unknown as AutomationTargetDispatcher },
      notificationPublisher: { enqueueAutomationRunFailed: vi.fn() },
    });
    const result = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: { id: 42, ok: true },
      headers: { 'x-my-token': 'super-secret-token', 'x-custom': 'ok' },
      sourceSummary: 'Webhook push',
    });
    expect(result.status).toBe('SUCCEEDED');
    expect(result.renderedPrompt).toBe('|true');
    expect(result.dedupeKey).toBeNull();
    expect(JSON.stringify(dispatch.mock.calls[0]![0])).not.toContain('super-secret-token');
    const run = await db().collection('automationruns').findOne({ _id: new mongoose.Types.ObjectId(result.runId) });
    expect(run?.dedupeKey).toBeNull();
  });

  it('Redis 降级冷却回退：旧 lastTriggeredAt 在冷却窗口内跳过；Cron 旧快照 null 不误自锁', async () => {
    const seed = await seedTrigger({ cooldownSec: 60, lastTriggeredAt: null });
    const dispatch = vi.fn().mockResolvedValue({
      createdResourceType: 'SESSION',
      createdResourceId: new mongoose.Types.ObjectId().toString(),
    });
    const executor = new AutomationExecutor({
      trafficGuard: fakeGuard({
        acquireCooldown: vi.fn().mockResolvedValue({ state: 'REDIS_ERROR' }),
      }),
      dispatchers: { SESSION: { dispatch } as unknown as AutomationTargetDispatcher },
      notificationPublisher: { enqueueAutomationRunFailed: vi.fn() },
    });
    const ok = await executor.execute({
      trigger: seed.trigger as never,
      source: 'CRON',
      payload: {},
      headers: {},
      sourceSummary: 'Cron',
      previousLastTriggeredAt: null,
    });
    expect(ok.status).toBe('SUCCEEDED');

    const blocked = await executor.execute({
      trigger: seed.trigger as never,
      source: 'WEBHOOK',
      payload: {},
      headers: {},
      sourceSummary: 'Webhook',
      previousLastTriggeredAt: new Date(),
    });
    expect(blocked.status).toBe('SKIPPED_COOLDOWN');
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
