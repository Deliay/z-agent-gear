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


describe('WebPushChannelAdapter needsYouKey / 同源深链（#894）', () => {
  const originalPublic = config.vapidPublicKey;
  const originalPrivate = config.vapidPrivateKey;
  const originalFrontend = config.frontendUrl;

  beforeEach(() => {
    const keys = generateVAPIDKeys();
    config.vapidPublicKey = keys.publicKey;
    config.vapidPrivateKey = keys.privateKey;
    config.frontendUrl = 'http://localhost:5173/';
  });

  afterEach(() => {
    config.vapidPublicKey = originalPublic;
    config.vapidPrivateKey = originalPrivate;
    config.frontendUrl = originalFrontend;
  });

  function sendAndCapture(eventOverride: Partial<NotificationEventEnvelope>) {
    const captured: { payload?: string } = {};
    const { adapter } = makeAdapter(new Response('', { status: 201 }), captured);
    const full = { ...event, ...eventOverride, data: eventOverride.data ?? event.data };
    return adapter.send(full, subscription).then(() => JSON.parse(captured.payload!) as Record<string, any>);
  }

  it('有 needsYouKey：服务端统一构造同源 URL 并编码 focus/workspaceId，保留既有字段', async () => {
    const payload = await sendAndCapture({
      workspaceId: 'ws 1/2',
      data: {
        sessionId: 's1',
        todoId: 'todo-1',
        interactionId: 'req/1',
        reviewId: null,
        needsYouKey: 'permission:req/1',
      },
    });
    expect(payload.url).toBe(
      `http://localhost:5173/needs-you?focus=${encodeURIComponent('permission:req/1')}&workspaceId=${encodeURIComponent('ws 1/2')}`,
    );
    expect(payload.needsYouKey).toBe('permission:req/1');
    expect(payload.workspaceId).toBe('ws 1/2');
    expect(payload).toMatchObject({
      eventId: 'todo:1',
      category: 'PERMISSION_REQUEST',
      title: '权限审批待处理',
      body: '请求权限',
      todoId: 'todo-1',
      reviewId: null,
    });
    expect(payload.url.startsWith('http://localhost:5173/')).toBe(true);
    expect(payload.url).not.toContain(event.deepLink);
  });

  it('无 workspaceId：不带 workspaceId 查询参数；无 needsYouKey：url 完全沿用 deepLink', async () => {
    const withKey = await sendAndCapture({
      workspaceId: null,
      data: { ...event.data, needsYouKey: 'review:r-1' },
    });
    expect(withKey.url).toBe(
      `http://localhost:5173/needs-you?focus=${encodeURIComponent('review:r-1')}`,
    );
    expect(withKey.workspaceId).toBeNull();

    const withoutKey = await sendAndCapture({ workspaceId: null, data: { ...event.data } });
    expect(withoutKey.url).toBe(event.deepLink);
    expect(withoutKey.needsYouKey).toBeNull();
    expect(withoutKey.workspaceId).toBeNull();
  });

  it('超过 4096 字节仅截断 body，保留 url/needsYouKey/workspaceId 与其余字段', async () => {
    const payload = await sendAndCapture({
      workspaceId: 'ws-1',
      summary: '长摘要'.repeat(5000),
      data: { ...event.data, needsYouKey: 'permission:req-1' },
    });
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThanOrEqual(4096);
    expect(payload.url).toBe(
      `http://localhost:5173/needs-you?focus=${encodeURIComponent('permission:req-1')}&workspaceId=ws-1`,
    );
    expect(payload.needsYouKey).toBe('permission:req-1');
    expect(payload.workspaceId).toBe('ws-1');
    expect(payload.eventId).toBe('todo:1');
    expect(payload.body.length).toBeLessThan('长摘要'.repeat(5000).length);
  });
});
