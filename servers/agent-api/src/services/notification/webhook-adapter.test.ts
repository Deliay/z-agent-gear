import { describe, it, expect, vi, beforeEach } from 'vitest';
import dns from 'node:dns';

vi.mock('../../models/webhook-endpoint.js', () => ({
  WebhookEndpoint: {
    updateOne: vi.fn().mockResolvedValue({}),
  },
}));

import { WebhookEndpoint } from '../../models/webhook-endpoint.js';
import { encrypt } from '../crypto.js';
import { WebhookChannelAdapter, signWebhookBody } from './webhook-adapter.js';
import type { NotificationEventEnvelope } from './types.js';

const SECRET = 'super-secret-123';

const event: NotificationEventEnvelope = {
  eventId: 'todo:1',
  eventType: 'todo.created',
  category: 'PERMISSION_REQUEST',
  occurredAt: '2026-01-01T00:00:00.000Z',
  tenantId: 't1',
  workspaceId: 'w1',
  userId: 'u1',
  title: '权限审批待处理',
  summary: '请求权限',
  deepLink: 'http://localhost:5173/sessions/s1#interaction-r1',
  data: { sessionId: 's1', todoId: 'todo-1', interactionId: 'req-1', reviewId: null },
};

function endpoint(url = 'https://hook.example/path') {
  return { _id: 'wh-1', url, secretEncrypted: encrypt(SECRET) };
}

function makeAdapter(response: Response) {
  const request = vi.fn(async () => response);
  const adapter = new WebhookChannelAdapter({ request, now: () => new Date('2026-01-01T00:00:00Z') });
  return { adapter, request };
}

describe('WebhookChannelAdapter（T-NTH1~5）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);
  });

  it('HMAC 覆盖原始字节 + 三请求头 + 脱敏载荷', async () => {
    const { adapter, request } = makeAdapter(new Response('', { status: 200 }));
    const outcome = await adapter.send(event, endpoint());
    expect(outcome).toMatchObject({ status: 'DELIVERED', statusCode: 200 });

    const [url, init] = request.mock.calls[0] as unknown as [string, Record<string, any>];
    expect(url).toBe('https://hook.example/path');
    const headers = init.headers as Record<string, string>;
    expect(headers['User-Agent']).toBe('zag-notification/1');
    expect(headers['X-ZAG-Event']).toBe('todo.created');
    expect(headers['X-ZAG-Delivery']).toBe('todo:1');

    const body = init.body as Buffer;
    expect(headers['X-ZAG-Signature-256']).toBe(signWebhookBody(SECRET, body));
    // 改一字节即验签失败
    const tampered = Buffer.from(body);
    tampered[0] = tampered[0]! ^ 0xff;
    expect(signWebhookBody(SECRET, tampered)).not.toBe(headers['X-ZAG-Signature-256']);

    const payload = JSON.parse(body.toString('utf8')) as Record<string, any>;
    expect(Object.keys(payload).sort()).toEqual(
      ['category', 'data', 'deepLink', 'eventId', 'eventType', 'occurredAt', 'summary', 'tenantId', 'title', 'workspaceId'].sort(),
    );
    expect(Object.keys(payload.data).sort()).toEqual(['interactionId', 'reviewId', 'sessionId', 'todoId']);
    expect(JSON.stringify(payload)).not.toContain('code');
    expect(init.redirect).toBe('manual');
  });

  it('410 → 自动停用端点 + SKIPPED(endpoint-gone)', async () => {
    const { adapter } = makeAdapter(new Response('', { status: 410 }));
    await expect(adapter.send(event, endpoint())).resolves.toMatchObject({
      status: 'SKIPPED',
      reason: 'endpoint-gone',
    });
    expect(WebhookEndpoint.updateOne).toHaveBeenCalledWith(
      { _id: 'wh-1' },
      expect.objectContaining({ $set: expect.objectContaining({ enabled: false }) }),
    );
  });

  it('3xx 不跟随 → FAILED（可重试）', async () => {
    const { adapter } = makeAdapter(new Response('', { status: 302 }));
    await expect(adapter.send(event, endpoint())).resolves.toMatchObject({
      status: 'FAILED',
      error: 'WEBHOOK_REDIRECT_NOT_FOLLOWED_302',
    });
  });

  it('5xx → FAILED', async () => {
    const { adapter } = makeAdapter(new Response('', { status: 500 }));
    await expect(adapter.send(event, endpoint())).resolves.toMatchObject({
      status: 'FAILED',
      error: 'WEBHOOK_HTTP_500',
    });
  });

  it('发送前 SSRF 复检：内网地址 FAILED 且不发起连接', async () => {
    const { adapter, request } = makeAdapter(new Response('', { status: 200 }));
    const outcome = await adapter.send(event, endpoint('http://10.0.0.1/p'));
    expect(outcome).toMatchObject({ status: 'FAILED', error: 'WEBHOOK_URL_FORBIDDEN' });
    expect(request).not.toHaveBeenCalled();
  });

  it('网络错误 → FAILED（不确定按可重试）', async () => {
    const request = vi.fn(async () => {
      throw new Error('ECONNRESET');
    });
    const adapter = new WebhookChannelAdapter({ request });
    await expect(adapter.send(event, endpoint())).resolves.toMatchObject({
      status: 'FAILED',
      error: 'ECONNRESET',
    });
  });
});


describe('Webhook 白名单不含 needsYouKey（#894）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
    ] as never);
  });

  it('含 needsYouKey 的 envelope 输出字段/数据白名单逐字不变', async () => {
    const withKey: NotificationEventEnvelope = {
      ...event,
      data: {
        ...event.data,
        needsYouKey: 'permission:req-1',
      },
    };
    const { adapter, request } = makeAdapter(new Response('', { status: 200 }));
    await expect(adapter.send(withKey, endpoint())).resolves.toMatchObject({ status: 'DELIVERED' });
    const [, init] = request.mock.calls[0] as unknown as [string, Record<string, any>];
    const body = init.body as Buffer;
    const payload = JSON.parse(body.toString('utf8')) as Record<string, any>;
    expect(Object.keys(payload).sort()).toEqual(
      ['category', 'data', 'deepLink', 'eventId', 'eventType', 'occurredAt', 'summary', 'tenantId', 'title', 'workspaceId'].sort(),
    );
    expect(Object.keys(payload.data).sort()).toEqual(['interactionId', 'reviewId', 'sessionId', 'todoId']);
    expect(body.toString('utf8')).not.toContain('needsYouKey');
    expect(payload.deepLink).toBe(event.deepLink);
  });
});
