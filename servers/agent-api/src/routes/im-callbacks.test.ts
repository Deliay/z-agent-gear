import express from 'express';
import { createServer, type Server } from 'node:http';
import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  findOne: vi.fn(),
}));

vi.mock('../models/im-app-connection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/im-app-connection.js')>();
  return {
    ...actual,
    ImAppConnection: { findOne: (query: unknown) => ({ lean: () => mocks.findOne(query) }) },
  };
});
vi.mock('../services/im/im-inbound-service.js', () => ({
  imInboundService: { accept: vi.fn(), recordActionCallback: vi.fn() },
}));
vi.mock('../services/im/im-health-service.js', () => ({
  imHealthService: { markEvent: vi.fn() },
}));

import { imCallbacksRouter } from './im-callbacks.js';
import { encrypt } from '../services/crypto.js';

function startApp(): Promise<{ server: Server; url: string }> {
  const app = express();
  app.use('/api', imCallbacksRouter);
  const server = createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const CONNECTION_ID = '507f1f77bcf86cd799439011';

describe('im-callbacks fail-closed 与模式约束', () => {
  let appServer: Server;
  let baseUrl: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    const started = await startApp();
    appServer = started.server;
    baseUrl = started.url;
  });

  afterEach(async () => {
    await closeServer(appServer);
  });

  it('Slack 凭据解密失败/缺失时返回 401（禁止空 signingSecret HMAC 伪造）', async () => {
    mocks.findOne.mockResolvedValue({
      _id: CONNECTION_ID, platform: 'SLACK', mode: 'EVENTS_API', enabled: true, deletedAt: null,
      credentialsEncrypted: null,
    });
    const raw = JSON.stringify({ type: 'event_callback' });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = 'v0=' + crypto.createHmac('sha256', '').update(`v0:${ts}:${raw}`).digest('hex');
    const res = await fetch(`${baseUrl}/api/im/${CONNECTION_ID}/slack/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-slack-signature': sig, 'x-slack-request-timestamp': ts },
      body: raw,
    });
    expect(res.status).toBe(401);
  });

  it('飞书 verificationToken 缺失/占位 token 被拒绝返回 401', async () => {
    mocks.findOne.mockResolvedValue({
      _id: CONNECTION_ID, platform: 'FEISHU', mode: 'WEBHOOK', enabled: true, deletedAt: null,
      credentialsEncrypted: encrypt(JSON.stringify({ appSecret: 'x' })),
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const raw = JSON.stringify({ token: 'placeholder', challenge: 'x', type: 'url_verification' });
    const res = await fetch(`${baseUrl}/api/im/${CONNECTION_ID}/feishu/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-lark-request-timestamp': ts,
        'x-lark-request-nonce': 'n',
        'x-lark-signature': crypto.createHash('sha256').update(`${ts}n${raw}`).digest('hex'),
      },
      body: raw,
    });
    expect(res.status).toBe(401);
  });

  it('回调路由校验连接 mode：SOCKET_MODE 连接不可调用 /slack/events', async () => {
    const socketConnection = {
      _id: CONNECTION_ID, platform: 'SLACK', mode: 'SOCKET_MODE', enabled: true, deletedAt: null,
      credentialsEncrypted: encrypt(JSON.stringify({ botToken: 'b', signingSecret: 's', appToken: 'a' })),
    };
    mocks.findOne.mockImplementation(async (query: Record<string, unknown>) =>
      query?.mode === 'SOCKET_MODE' ? socketConnection : null,
    );
    const res = await fetch(`${baseUrl}/api/im/${CONNECTION_ID}/slack/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'event_callback' }),
    });
    expect(res.status).toBe(401);
    expect(mocks.findOne).toHaveBeenCalledWith(expect.objectContaining({ mode: 'EVENTS_API' }));
  });

  it('未捕获异常返回脱敏 500（无堆栈/内部信息）', async () => {
    mocks.findOne.mockRejectedValue(new Error('db secrets internal'));
    const res = await fetch(`${baseUrl}/api/im/${CONNECTION_ID}/slack/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain('"ok":false');
    expect(text).not.toContain('db secrets internal');
  });
});
