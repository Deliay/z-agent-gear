import { describe, it, expect, vi, beforeEach } from 'vitest';

const refs = vi.hoisted(() => ({
  todoExists: true,
  todoExpiresAt: null as Date | null,
  reviewExists: true,
  interactionStatus: 'PENDING' as string,
}));

vi.mock('./reference-models.js', () => ({
  todoItemModelRef: () => ({
    findById: () => ({
      lean: async () =>
        refs.todoExists ? { resolution: null, expiresAt: refs.todoExpiresAt ?? undefined } : null,
    }),
  }),
  sessionReviewModelRef: () => ({
    findById: () => ({ lean: async () => (refs.reviewExists ? { status: 'PENDING' } : null) }),
  }),
  sessionInteractionModelRef: () => ({
    findOne: () => ({ lean: async () => ({ status: refs.interactionStatus }) }),
  }),
}));

vi.mock('../../models/notification-outbox.js', () => ({
  NotificationOutbox: {
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn(),
  },
}));

import { NotificationOutbox } from '../../models/notification-outbox.js';
import { NotificationOutboxService, type OutboxDoc } from './outbox-service.js';
import { DELIVERY_REASONS } from './types.js';
import { DEFAULT_QUIET_HOURS, type NotificationPreferencesView } from './preferences-service.js';

const NOW = new Date('2026-01-01T12:00:00Z');

function prefs(overrides: Partial<NotificationPreferencesView> = {}): NotificationPreferencesView {
  return {
    categories: [
      'PERMISSION_REQUEST',
      'ELICITATION_REQUEST',
      'HARNESS_LOGIN_REQUEST',
      'WORKFLOW_INTERVENTION',
      'SESSION_COMPLETED',
      'SESSION_FAILED',
      'SESSION_DISCONNECTED',
      'SESSION_REVIEW_REQUESTED',
    ].map((category) => ({ category: category as never, enabled: true })),
    quietHours: { ...DEFAULT_QUIET_HOURS },
    webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
    ...overrides,
  };
}

function outbox(overrides: Partial<OutboxDoc> = {}): OutboxDoc {
  return {
    _id: 'outbox-1',
    tenantId: 'tenant-1',
    userId: 'user-1',
    workspaceId: null,
    category: 'PERMISSION_REQUEST',
    status: 'PENDING',
    attempts: 0,
    nextRetryAt: NOW,
    deliveries: [],
    payload: {
      eventId: 'todo:todo-1',
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      occurredAt: NOW.toISOString(),
      tenantId: 'tenant-1',
      workspaceId: null,
      userId: 'user-1',
      title: '权限审批待处理',
      summary: '请求权限',
      deepLink: 'http://localhost:5173/sessions/s1',
      data: { sessionId: 's1', todoId: 'todo-1', interactionId: 'req-1', reviewId: null },
    },
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const subscription = { _id: 'sub-1', endpoint: 'https://push.example/1' };
const webhook = {
  _id: 'wh-1',
  eventCategories: ['PERMISSION_REQUEST'],
  url: 'https://hook.example/1',
};

describe('NotificationOutboxService', () => {
  const service = new NotificationOutboxService();

  beforeEach(() => {
    vi.clearAllMocks();
    refs.todoExists = true;
    refs.todoExpiresAt = null;
    refs.reviewExists = true;
    refs.interactionStatus = 'PENDING';
  });

  it('首次扇出：每个「渠道 × 目标」一条 delivery', async () => {
    const deliveries = await service.planDeliveries(outbox(), {
      preferences: prefs(),
      subscriptions: [subscription],
      webhooks: [webhook],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries).toHaveLength(2);
    expect(deliveries[0]).toMatchObject({ channel: 'WEB_PUSH', targetId: 'sub-1', status: 'PENDING' });
    expect(deliveries[1]).toMatchObject({ channel: 'WEBHOOK', targetId: 'wh-1', status: 'PENDING' });
  });

  it('事件开关关闭：全渠道 SKIPPED(preference-off)（API-NT22）', async () => {
    const disabled = prefs({
      categories: prefs().categories.map((entry) => ({ ...entry, enabled: false })),
    });
    const deliveries = await service.planDeliveries(outbox(), {
      preferences: disabled,
      subscriptions: [subscription],
      webhooks: [webhook],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries.map((entry) => entry.status)).toEqual(['SKIPPED', 'SKIPPED']);
    expect(deliveries.map((entry) => entry.lastError)).toEqual([
      DELIVERY_REASONS.preferenceOff,
      DELIVERY_REASONS.preferenceOff,
    ]);
  });

  it('免打扰：Push 顺延至时段结束，Webhook 立即投递', async () => {
    const quiet = prefs({
      quietHours: { enabled: true, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
    });
    const doc = outbox();
    doc.payload.occurredAt = '2026-01-01T14:50:00.000Z'; // 10 分钟前，仍在 15min 窗口内
    // 2026-01-01T15:00Z = 上海 23:00 → 命中
    const deliveries = await service.planDeliveries(doc, {
      preferences: quiet,
      subscriptions: [subscription],
      webhooks: [webhook],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: new Date('2026-01-01T15:00:00Z'),
    });
    const push = deliveries.find((entry) => entry.channel === 'WEB_PUSH')!;
    const hook = deliveries.find((entry) => entry.channel === 'WEBHOOK')!;
    expect(push.nextRetryAt?.toISOString()).toBe('2026-01-02T00:00:00.000Z');
    expect(hook.nextRetryAt?.toISOString()).toBe('2026-01-01T15:00:00.000Z');
  });

  it('免打扰 + 事件已过窗口：Push SKIPPED(quiet-hours-expired)', async () => {
    const quiet = prefs({
      quietHours: { enabled: true, startTime: '00:00', endTime: '23:59', timezone: 'UTC' },
    });
    const stale = outbox();
    stale.payload.occurredAt = new Date(NOW.getTime() - 20 * 60 * 1000).toISOString(); // 审批窗口 15min
    const deliveries = await service.planDeliveries(stale, {
      preferences: quiet,
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries[0]).toMatchObject({
      status: 'SKIPPED',
      lastError: DELIVERY_REASONS.quietHoursExpired,
    });
  });

  it('免打扰 + TodoItem.expiresAt 已过期（D11 优先用 expiresAt）→ Push SKIPPED', async () => {
    const quiet = prefs({
      quietHours: { enabled: true, startTime: '00:00', endTime: '23:59', timezone: 'UTC' },
    });
    const fresh = outbox(); // occurredAt 现在（固定窗口内）
    refs.todoExpiresAt = new Date(NOW.getTime() - 60_000);
    const deliveries = await service.planDeliveries(fresh, {
      preferences: quiet,
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries[0]).toMatchObject({
      status: 'SKIPPED',
      lastError: DELIVERY_REASONS.quietHoursExpired,
    });
  });

  it('消解对 Webhook 同样生效（已响应 → SKIPPED）', async () => {
    refs.todoExists = false; // 引用删除
    const deliveries = await service.planDeliveries(outbox(), {
      preferences: prefs(),
      subscriptions: [],
      webhooks: [webhook],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries[0]).toMatchObject({ status: 'SKIPPED', lastError: DELIVERY_REASONS.referenceGone });
  });

  it('聚合 attempts 取各 delivery 最大尝试次数', async () => {
    const doc = outbox();
    await service.processOutbox(doc, {
      preferences: prefs(),
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn().mockResolvedValue({ status: 'FAILED', error: 'boom' }),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(doc.attempts).toBe(1);
    expect(doc.deliveries[0]?.attempts).toBe(1);
  });

  it('在线抑制 SUPPRESS：Push SKIPPED(web-active)，Webhook 仍需投递', async () => {
    const suppress = prefs({ webActiveSuppression: { mode: 'SUPPRESS', delaySeconds: 60 } });
    const deliveries = await service.planDeliveries(outbox(), {
      preferences: suppress,
      subscriptions: [subscription],
      webhooks: [webhook],
      webActive: true,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries[0]).toMatchObject({ status: 'SKIPPED', lastError: DELIVERY_REASONS.webActive });
    expect(deliveries[1]).toMatchObject({ status: 'PENDING' });
  });

  it('在线抑制 DELAY：Push 顺延 delaySeconds', async () => {
    const delay = prefs({ webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } });
    const deliveries = await service.planDeliveries(outbox(), {
      preferences: delay,
      subscriptions: [subscription],
      webhooks: [],
      webActive: true,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries[0]?.nextRetryAt?.toISOString()).toBe(new Date(NOW.getTime() + 60_000).toISOString());
    expect(deliveries[0]?.lastError).toBe(DELIVERY_REASONS.webActiveDelayed);
  });

  it('消解：引用文档删除 / 非 PENDING → SKIPPED', async () => {
    refs.todoExists = false;
    const deliveries = await service.planDeliveries(outbox(), {
      preferences: prefs(),
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(deliveries[0]).toMatchObject({ status: 'SKIPPED', lastError: DELIVERY_REASONS.referenceGone });

    refs.todoExists = true;
    refs.interactionStatus = 'ACCEPTED';
    const notPending = await service.planDeliveries(outbox(), {
      preferences: prefs(),
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(notPending[0]).toMatchObject({ status: 'SKIPPED', lastError: DELIVERY_REASONS.notPending });
  });

  it('无任何渠道目标：直接收敛 DELIVERED（不悬挂 PENDING）', async () => {
    const doc = outbox();
    await service.processOutbox(doc, {
      preferences: prefs(),
      subscriptions: [],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(doc.status).toBe('DELIVERED');
    expect(doc.nextRetryAt).toBeNull();
    expect(doc.save).toHaveBeenCalled();
  });

  it('退避重试与死信：第 4 次失败 → DEAD_LETTER，聚合 DEAD_LETTER', async () => {
    const doc = outbox();
    const sendPush = vi.fn().mockResolvedValue({ status: 'FAILED', error: 'boom' });
    const deps = {
      preferences: prefs(),
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush,
      sendWebhook: vi.fn(),
      now: NOW,
    };
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await service.processOutbox(doc, deps);
      expect(doc.deliveries[0]?.attempts).toBe(attempt);
      if (attempt < 4) {
        expect(doc.deliveries[0]?.status).toBe('FAILED');
        expect(doc.deliveries[0]?.nextRetryAt).toBeInstanceOf(Date);
        doc.deliveries[0]!.nextRetryAt = NOW; // 免等待
      }
    }
    expect(doc.deliveries[0]?.status).toBe('DEAD_LETTER');
    expect(doc.status).toBe('DEAD_LETTER');
    expect(sendPush).toHaveBeenCalledTimes(4);
  });

  it('全部终态且无死信 → 聚合 DELIVERED 并释放租约', async () => {
    const doc = outbox({
      deliveries: [
        { channel: 'WEB_PUSH', targetId: 'sub-1', status: 'DELIVERED', attempts: 1 },
        { channel: 'WEBHOOK', targetId: 'wh-1', status: 'SKIPPED', attempts: 1, lastError: 'x' },
      ],
    });
    service.converge(doc);
    expect(doc.status).toBe('DELIVERED');
    expect(doc.nextRetryAt).toBeNull();
    expect(doc.claimedAt).toBeNull();
  });

  it('claimDue：租约期内同单不可二次认领（查询含租约条件）', async () => {
    vi.mocked(NotificationOutbox.findOneAndUpdate).mockReturnValue({
      lean: async () => null,
    } as never);
    await service.claimDue(NOW, 10, 'worker-1');
    const [filter, , options] = vi.mocked(NotificationOutbox.findOneAndUpdate).mock.calls[0] as unknown as [
      Record<string, any>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(filter).toMatchObject({ status: 'PENDING', nextRetryAt: { $lte: NOW } });
    expect(filter.$or).toEqual([
      { claimedAt: null },
      { claimedAt: { $lt: expect.any(Date) } },
    ]);
    expect(options).toMatchObject({ new: true, sort: { nextRetryAt: 1 } });
  });
});


describe('Outbox payload.data.needsYouKey 回归（#894）', () => {
  it('JSON 扩展键保留且引用消解判定不变（PENDING ok → ACCEPTED not-pending）', async () => {
    const service = new NotificationOutboxService();
    const doc = outbox();
    doc.payload.data = { ...doc.payload.data, needsYouKey: 'permission:req-1' };
    const first = await service.planDeliveries(doc, {
      preferences: prefs(),
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(first[0]).toMatchObject({ status: 'PENDING', channel: 'WEB_PUSH' });
    expect(doc.payload.data.needsYouKey).toBe('permission:req-1');

    refs.interactionStatus = 'ACCEPTED';
    const second = await service.planDeliveries(doc, {
      preferences: prefs(),
      subscriptions: [subscription],
      webhooks: [],
      webActive: false,
      sendPush: vi.fn(),
      sendWebhook: vi.fn(),
      now: NOW,
    });
    expect(second[0]).toMatchObject({
      status: 'SKIPPED',
      lastError: DELIVERY_REASONS.notPending,
    });
  });
});
