import { describe, it, expect, afterEach } from 'vitest';
import { CliHookServer } from './cli-hook-server.js';
import { createTestLogger } from './observability/testing.js';

let server: CliHookServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

describe('cli-hook-server 本地回环服务', () => {
  it('204 接受 + 400 非法 JSON/schema + 401 错令牌 + 404 未知路由/解绑', async () => {
    const events: unknown[] = [];
    server = new CliHookServer({ logger: createTestLogger().logger, onStatus: (e) => { events.push(e); return true; } });
    const { ZAG_HOOK_ENDPOINT: endpoint, ZAG_HOOK_TOKEN: token } = await server.bindSession({ sessionId: 's1', ptyId: 's1:p' });
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cli-hook\/[a-f0-9]{32}$/);
    const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    expect((await post(endpoint, { status: 'running' })).status).toBe(204);
    expect((await post(endpoint, '{bad')).status).toBe(400);
    expect((await post(endpoint, { status: 'busy' })).status).toBe(400);
    expect((await post(endpoint, { status: 'idle' }, { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await post(endpoint, { status: 'idle' })).status).toBe(204);
    expect(events.length).toBe(2);
    expect(typeof (events[0] as { seq: number }).seq).toBe('number');
    server.unbindSession('s1');
    expect((await post(endpoint, { status: 'idle' })).status).toBe(404);
  });

  it('控制字符清洗截断、seq 单调校验、429 限流与断连 pending 补报', async () => {
    let online = false;
    const events: Array<{ message?: string | null; status: string }> = [];
    server = new CliHookServer({
      logger: createTestLogger().logger,
      rateLimitPerMinute: 2,
      onStatus: (e) => { if (!online) return false; events.push(e); return true; },
    });
    const { ZAG_HOOK_ENDPOINT: endpoint, ZAG_HOOK_TOKEN: token } = await server.bindSession({ sessionId: 's2', ptyId: 's2:p' });
    const post = (body: unknown) => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    expect((await post({ status: 'needs_attention', message: '请确认\u0007继续', seq: 2 })).status).toBe(204);
    expect((await post({ status: 'running', seq: 1 })).status).toBe(400);
    expect((await post({ status: 'idle', seq: 3 })).status).toBe(429);
    online = true;
    expect(await server.flushPendingStatuses()).toBe(1);
    expect(events[0]).toMatchObject({ status: 'needs_attention', message: '请确认 继续' });
  });
});
