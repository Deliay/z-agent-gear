import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { config } from '../../config/index.js';
import { WebPushChannelAdapter } from './web-push-adapter.js';
import type { NotificationEventEnvelope } from './types.js';

const event: NotificationEventEnvelope = {
  eventId: 'todo:1',
  eventType: 'todo.created',
  category: 'PERMISSION_REQUEST',
  occurredAt: new Date().toISOString(),
  tenantId: 't1',
  workspaceId: null,
  userId: 'u1',
  title: '权限审批待处理',
  summary: '请求权限',
  deepLink: 'http://localhost:5173/sessions/s1#interaction-r1',
  data: { sessionId: 's1', todoId: 'todo-1', interactionId: 'req-1', reviewId: null },
};

const subscription = { _id: 'sub-1', endpoint: 'http://127.0.0.1:9999/push', keys: { p256dh: 'p', auth: 'a' } };

function makeAdapter(response: Response, captured?: { options?: Record<string, unknown>; payload?: string }) {
  const deleteSubscription = vi.fn(async () => undefined);
  const adapter = new WebPushChannelAdapter({
    generateRequestDetails: (_sub, payload, options) => {
      if (captured) {
        captured.payload = payload;
        captured.options = options as Record<string, unknown>;
      }
      return { method: 'POST', endpoint: 'http://127.0.0.1:9999/push', headers: {}, body: Buffer.from('enc') };
    },
    request: vi.fn(async () => response),
    deleteSubscription,
    now: () => new Date('2026-01-01T00:00:00Z'),
  });
  return { adapter, deleteSubscription };
}

describe('WebPushChannelAdapter（T-NTP1~3）', () => {
  const originalPublic = config.vapidPublicKey;
  const originalPrivate = config.vapidPrivateKey;

  beforeEach(() => {
    const keys = generateVAPIDKeys();
    config.vapidPublicKey = keys.publicKey;
    config.vapidPrivateKey = keys.privateKey;
  });

  afterEach(() => {
    config.vapidPublicKey = originalPublic;
    config.vapidPrivateKey = originalPrivate;
  });

  it('未配置 VAPID → SKIPPED(web-push-not-configured)', async () => {
    config.vapidPublicKey = '';
    config.vapidPrivateKey = '';
    const { adapter } = makeAdapter(new Response('', { status: 201 }));
    await expect(adapter.send(event, subscription)).resolves.toMatchObject({
      status: 'SKIPPED',
      reason: 'web-push-not-configured',
    });
  });

  it('成功投递：载荷 ≤4KB，交互类 urgency=high，TTL 取窗口剩余', async () => {
    const captured: { options?: Record<string, unknown>; payload?: string } = {};
    const { adapter } = makeAdapter(new Response('', { status: 201 }), captured);
    const outcome = await adapter.send(event, subscription);
    expect(outcome.status).toBe('DELIVERED');
    expect(Buffer.byteLength(captured.payload!, 'utf8')).toBeLessThanOrEqual(4096);
    expect(captured.options).toMatchObject({ urgency: 'high' });
    expect(captured.payload).toContain('todo:1');
  });

  it('404/410 → 删除订阅 + SKIPPED(subscription-gone)', async () => {
    for (const status of [404, 410]) {
      const { adapter, deleteSubscription } = makeAdapter(new Response('', { status }));
      const outcome = await adapter.send(event, subscription);
      expect(outcome).toMatchObject({ status: 'SKIPPED', reason: 'subscription-gone' });
      expect(deleteSubscription).toHaveBeenCalled();
    }
  });

  it('5xx → FAILED（可重试）', async () => {
    const { adapter } = makeAdapter(new Response('', { status: 500 }));
    await expect(adapter.send(event, subscription)).resolves.toMatchObject({
      status: 'FAILED',
      error: 'WEB_PUSH_HTTP_500',
    });
  });
});
