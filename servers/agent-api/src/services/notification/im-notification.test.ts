import { describe, it, expect } from 'vitest';
import { NotificationOutboxService } from './outbox-service.js';
import { renderImNotification } from './im-notification-renderer.js';
import { DELIVERY_REASONS, NOTIFICATION_EVENT_TYPES, type NotificationEventEnvelope } from './types.js';

function envelope(overrides: Partial<NotificationEventEnvelope> = {}): NotificationEventEnvelope {
  return {
    eventId: 'evt-1',
    eventType: NOTIFICATION_EVENT_TYPES.todoCreated,
    category: 'PERMISSION_REQUEST',
    occurredAt: new Date().toISOString(),
    tenantId: 't1',
    workspaceId: 'w1',
    userId: 'u1',
    title: '权限审批待处理',
    summary: '请求调用 Bash 工具的执行权限',
    deepLink: 'http://localhost:5173/sessions/s1',
    data: { sessionId: 's1', interactionId: 'int-1' },
    ...overrides,
  };
}

const basePreferences = {
  categories: [],
  quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'UTC' },
  webActiveSuppression: { mode: 'OFF' as const, delaySeconds: 60 },
};

describe('IM notification renderer', () => {
  it('renders only real permission options into buttons and short commands', () => {
    const rendered = renderImNotification({
      event: envelope(),
      platform: 'SLACK',
      interaction: {
        options: [
          { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
          { optionId: 'allow_always', name: '始终允许', kind: 'allow_always' },
          { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
        ],
      },
    });
    expect(rendered.actions.map((a) => a.tokenAction)).toEqual(['allow_once', 'always', 'deny']);
    expect(rendered.shortCommands).toContain('/approve {{code}}');
    expect(rendered.shortCommands).toContain('/always {{code}}');
    expect(rendered.shortCommands).toContain('/deny {{code}}');
  });

  it('AI failure todo.created renders summary + deepLink only (no actions/commands)', () => {
    const rendered = renderImNotification({
      event: envelope({
        category: 'WORKFLOW_INTERVENTION',
        deepLink: 'http://localhost:5173/workflows/wf1',
        data: { workflowInstanceId: 'wf1', nodeId: 'n1', workflowNodeType: 'AI' },
      }),
      platform: 'SLACK',
    });
    expect(rendered.actions).toEqual([]);
    expect(rendered.shortCommands).toEqual([]);
    expect(rendered.deepLink).toContain('/workflows/wf1');
  });

  it('workflow HUMAN first node does not render reject; non-first node renders approve + reject', () => {
    const event = envelope({
      eventType: NOTIFICATION_EVENT_TYPES.humanPending,
      category: 'WORKFLOW_INTERVENTION',
      data: { workflowInstanceId: 'wf1', nodeId: 'n1', workflowNodeType: 'HUMAN' },
    });
    const first = renderImNotification({
      event,
      platform: 'SLACK',
      workflow: { nodeType: 'HUMAN', isFirstNode: true },
    });
    expect(first.actions.map((a) => a.tokenAction)).toEqual(['approve']);
    expect(first.shortCommands.some((c) => c.includes('/reject'))).toBe(false);
    const nonFirst = renderImNotification({
      event,
      platform: 'SLACK',
      workflow: { nodeType: 'HUMAN', isFirstNode: false },
    });
    expect(nonFirst.actions.map((a) => a.tokenAction)).toEqual(['approve', 'reject']);
    expect(nonFirst.shortCommands).toContain('/reject {{code}} <原因>');
  });
});

describe('NotificationOutboxService IM deliveries', () => {
  it('plans IM delivery only for ACTIVE binding with enabled non-deleted connection', async () => {
    const service = new NotificationOutboxService();
    const event = envelope({ data: {} });
    const now = new Date();
    const outbox = {
      _id: 'o1',
      tenantId: 't1',
      userId: 'u1',
      category: 'PERMISSION_REQUEST',
      payload: event,
      status: 'PENDING',
      attempts: 0,
      nextRetryAt: now,
      deliveries: [],
    } as never;
    const deliveries = await service.planDeliveries(outbox, {
      preferences: basePreferences as never,
      subscriptions: [],
      webhooks: [],
      imBindings: [
        { _id: 'b-active', status: 'ACTIVE', platform: 'SLACK', appConnectionId: 'c1', connection: { _id: 'c1', enabled: true, deletedAt: null } },
        { _id: 'b-revoked', status: 'REVOKED', platform: 'SLACK', appConnectionId: 'c1', connection: { _id: 'c1', enabled: true, deletedAt: null } },
        { _id: 'b-disabled-conn', status: 'ACTIVE', platform: 'FEISHU', appConnectionId: 'c2', connection: { _id: 'c2', enabled: false, deletedAt: null } },
      ],
      webActive: false,
      sendPush: async () => ({ status: 'DELIVERED' }),
      sendWebhook: async () => ({ status: 'DELIVERED' }),
      sendIm: async () => ({ status: 'DELIVERED' }),
      now,
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ channel: 'SLACK', targetId: 'b-active', status: 'PENDING' });
  });

  it('resolveTarget/delivery skips distinguish binding gone vs connection disabled (never endpoint-gone)', async () => {
    const service = new NotificationOutboxService();
    const now = new Date();
    const run = async (targetId: string, depsExtra: Record<string, unknown>) => {
      const outbox = {
        _id: 'o1',
        tenantId: 't1',
        userId: 'u1',
        category: 'PERMISSION_REQUEST',
        payload: envelope({ data: {} }),
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: now,
        deliveries: [{ channel: 'SLACK', targetId, status: 'PENDING', attempts: 0, nextRetryAt: now }],
        save: async () => undefined,
      } as never;
      await service.processOutbox(outbox, {
        preferences: basePreferences as never,
        subscriptions: [],
        webhooks: [],
        webActive: false,
        sendPush: async () => ({ status: 'DELIVERED' }),
        sendWebhook: async () => ({ status: 'DELIVERED' }),
        sendIm: async () => ({ status: 'DELIVERED' }),
        now,
        ...depsExtra,
      });
      return (outbox as { deliveries: Array<{ status: string; lastError?: string }> }).deliveries[0];
    };
    const revoked = await run('b1', {
      imBindings: [{ _id: 'b1', status: 'REVOKED', platform: 'SLACK', appConnectionId: 'c1' }],
    });
    expect(revoked).toMatchObject({ status: 'SKIPPED', lastError: DELIVERY_REASONS.imBindingGone });
    const disabled = await run('b2', {
      imBindings: [{ _id: 'b2', status: 'ACTIVE', platform: 'SLACK', appConnectionId: 'c2', connection: { _id: 'c2', enabled: false } }],
    });
    expect(disabled).toMatchObject({ status: 'SKIPPED', lastError: DELIVERY_REASONS.imConnectionDisabled });
  });
});
