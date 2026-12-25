import express from 'express';
import { createServer, type Server } from 'node:http';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({ findOne: vi.fn() }));
vi.mock('../models/im-app-connection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/im-app-connection.js')>();
  return {
    ...actual,
    ImAppConnection: { findOne: (query: unknown) => ({ lean: () => mocks.findOne(query) }) },
  };
});
vi.mock('../services/im/im-user-binding-service.js', () => ({
  imUserBindingService: { consumeOAuthState: vi.fn(), bindViaOAuth: vi.fn() },
}));

import { imOauthRouter } from './im-oauth.js';

async function start(): Promise<{ server: Server; base: string }> {
  const app = express();
  app.use('/api', imOauthRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { server, base: `http://127.0.0.1:${port}` };
}

const CONN = '507f1f77bcf86cd799439011';

describe('im-oauth callback 错误重定向与校验', () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ server, base } = await start());
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('非法 connectionId / 不存在统一 302 脱敏错误码', async () => {
    const badId = await fetch(`${base}/api/im/oauth/not-an-id/callback?code=c&state=s`, { redirect: 'manual' });
    expect(badId.status).toBe(302);
    expect(badId.headers.get('location')).toContain('imBind=error');
    expect(badId.headers.get('location')).toContain('Im+connection+not+found');

    mocks.findOne.mockResolvedValue(null);
    const missing = await fetch(`${base}/api/im/oauth/${CONN}/callback?code=c&state=s`, { redirect: 'manual' });
    expect(missing.headers.get('location')).toContain('imBind=error');
  });

  it('停用接入 / 不支持 OAuth 平台 / 缺少 code state 均拒绝', async () => {
    mocks.findOne.mockResolvedValueOnce({
      _id: CONN, platform: 'SLACK', tenantId: 't1', enabled: false, deletedAt: null,
      publicConfig: {}, credentialsEncrypted: null,
    });
    const disabled = await fetch(`${base}/api/im/oauth/${CONN}/callback?code=c&state=s`, { redirect: 'manual' });
    expect(disabled.headers.get('location')).toContain('Im+connection+not+enabled');

    mocks.findOne.mockResolvedValueOnce({
      _id: CONN, platform: 'QQ', tenantId: 't1', enabled: true, deletedAt: null,
      publicConfig: { appId: 'a' }, credentialsEncrypted: null,
    });
    const unsupported = await fetch(`${base}/api/im/oauth/${CONN}/callback?code=c&state=s`, { redirect: 'manual' });
    expect(unsupported.headers.get('location')).toContain('IM_OAUTH_NOT_SUPPORTED');

    mocks.findOne.mockResolvedValue({
      _id: CONN, platform: 'SLACK', tenantId: 't1', enabled: true, deletedAt: null,
      publicConfig: {}, credentialsEncrypted: null,
    });
    const missingParams = await fetch(`${base}/api/im/oauth/${CONN}/callback`, { redirect: 'manual' });
    expect(missingParams.headers.get('location')).toContain('imBind=error');
  });
});
