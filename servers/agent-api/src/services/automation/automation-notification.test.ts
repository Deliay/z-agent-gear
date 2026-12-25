import { describe, expect, it, vi, beforeEach } from 'vitest';

const outboxCreate = vi.fn();
const findMembership = vi.fn();
const findAdmins = vi.fn();
const xadd = vi.fn();

vi.mock('../../models/notification-outbox.js', () => ({
  NotificationOutbox: { create: (...args: unknown[]) => outboxCreate(...args) },
}));
vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({ xadd: (...args: unknown[]) => xadd(...args) }),
}));
vi.mock('../../models/tenant-member.js', () => ({
  TenantMember: {
    findOne: (...args: unknown[]) => ({ lean: async () => findMembership(...args) }),
    find: (...args: unknown[]) => {
      const query = {
        sort: () => query,
        limit: (n: number) => {
          query._limit = n;
          return query;
        },
        select: () => query,
        lean: async () => findAdmins(),
      } as { sort: () => unknown; limit: (n: number) => unknown; select: () => unknown; lean: () => Promise<unknown>; _limit?: number };
      return query;
    },
  },
}));

const { NotificationEventPublisher } = await import('../notification/event-publisher.js');
const { buildWebhookPayload } = await import('../notification/webhook-adapter.js');

describe('automation.run.failed 通知闭环', () => {
  const publisher = new NotificationEventPublisher();

  beforeEach(() => {
    vi.clearAllMocks();
    outboxCreate.mockImplementation(async (input: Record<string, unknown>) => ({
      _id: 'outbox1',
      ...input,
    }));
    findMembership.mockResolvedValue({ role: 'admin' });
    findAdmins.mockResolvedValue([]);
    xadd.mockResolvedValue('1-0');
  });

  it('正常态仅通知创建者：eventId=automation-run:<runId>、AUTOMATION_FAILED、深链与引用 id', async () => {
    await publisher.enqueueAutomationRunFailed({
      runId: 'run1',
      triggerId: 'trig1',
      triggerName: '每日巡检',
      tenantId: 'tenant1',
      workspaceId: 'ws1',
      createdByUserId: 'creator1',
      errorCode: 'TARGET_CONTROLLER_OFFLINE',
    });
    expect(outboxCreate).toHaveBeenCalledTimes(1);
    const created = outboxCreate.mock.calls[0]![0] as Record<string, any>;
    expect(created).toMatchObject({
      eventId: 'automation-run:run1',
      userId: 'creator1',
      eventType: 'automation.run.failed',
      category: 'AUTOMATION_FAILED',
    });
    expect(created.payload.title).toBe('自动化触发失败');
    expect(created.payload.summary).toContain('每日巡检');
    expect(created.payload.summary).toContain('目标控制器离线');
    expect(created.payload.summary.length).toBeLessThanOrEqual(200);
    expect(created.payload.deepLink).toContain('/workflows/automations?triggerId=trig1&runId=run1');
    expect(created.payload.data).toMatchObject({
      automationTriggerId: 'trig1',
      automationRunId: 'run1',
    });
  });

  it('创建者失权/移出：严禁通知原创建者，回退通知活跃 admin 且确定性幂等键', async () => {
    findMembership.mockResolvedValue(null);
    findAdmins.mockResolvedValue([{ userId: 'admin2' }, { userId: 'admin3' }]);
    await publisher.enqueueAutomationRunFailed({
      runId: 'run1',
      triggerId: 'trig1',
      triggerName: '每日巡检',
      tenantId: 'tenant1',
      workspaceId: 'ws1',
      createdByUserId: 'creator1',
      errorCode: 'AUTOMATION_ACTOR_PERMISSION_DENIED',
    });
    expect(outboxCreate).toHaveBeenCalledTimes(2);
    const calls = outboxCreate.mock.calls.map((call) => (call[0] as Record<string, any>));
    expect(calls.some((item) => item.userId === 'creator1')).toBe(false);
    expect(calls.map((item) => item.eventId)).toEqual([
      'automation-run:run1:admin:admin2',
      'automation-run:run1:admin:admin3',
    ]);

    outboxCreate.mockClear();
    findMembership.mockResolvedValue({ role: 'admin' });
    findAdmins.mockResolvedValue([{ userId: 'admin2' }]);
    await publisher.enqueueAutomationRunFailed({
      runId: 'run2',
      triggerId: 'trig1',
      triggerName: '每日巡检',
      tenantId: 'tenant1',
      createdByUserId: 'creator1',
      errorCode: 'AUTOMATION_ACTOR_PERMISSION_DENIED',
    });
    expect((outboxCreate.mock.calls[0]![0] as Record<string, any>).userId).toBe('admin2');
  });

  it('出站 Webhook 载荷仅在存在时附带 automationTriggerId / automationRunId', () => {
    const base = {
      eventId: 'automation-run:r1',
      eventType: 'automation.run.failed',
      category: 'AUTOMATION_FAILED',
      occurredAt: '2026-12-25T00:00:00.000Z',
      tenantId: 't1',
      workspaceId: 'w1',
      userId: 'u1',
      title: '自动化触发失败',
      summary: '触发器「x」执行失败：目标控制器离线',
      deepLink: 'http://localhost:5173/workflows/automations?triggerId=t&runId=r',
      data: { automationTriggerId: 't1', automationRunId: 'r1' },
    } as const;
    const payload = buildWebhookPayload(base as never);
    expect(payload.data).toMatchObject({ automationTriggerId: 't1', automationRunId: 'r1' });
    const plain = buildWebhookPayload({
      ...base,
      data: { sessionId: null, todoId: null, interactionId: null, reviewId: null },
    } as never);
    expect(plain.data).not.toHaveProperty('automationTriggerId');
    expect(plain.data).not.toHaveProperty('automationRunId');
  });
});
