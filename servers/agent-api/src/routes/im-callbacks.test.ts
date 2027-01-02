import express from 'express';
import { createServer, type Server } from 'node:http';
import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  findOne: vi.fn(),
  inboundAccept: vi.fn(),
  recordActionCallback: vi.fn(),
}));

vi.mock('../models/im-app-connection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/im-app-connection.js')>();
  return {
    ...actual,
    ImAppConnection: { findOne: (query: unknown) => ({ lean: () => mocks.findOne(query) }) },
  };
});
vi.mock('../services/im/im-inbound-service.js', () => ({
  imInboundService: {
    accept: (...args: unknown[]) => mocks.inboundAccept(...args),
    recordActionCallback: (...args: unknown[]) => mocks.recordActionCallback(...args),
  },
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

function qqV2PrivateKey(secret: string) {
  const bytes = Buffer.from(secret.trim(), 'utf8');
  const seed = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 1) seed[i] = bytes[i % bytes.length];
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  return crypto.createPrivateKey({
    key: Buffer.concat([prefix, seed]),
    format: 'der',
    type: 'pkcs8',
  });
}

function qqV2PublicKeyRaw(secret: string): string {
  const pub = crypto.createPublicKey(qqV2PrivateKey(secret));
  const der = pub.export({ format: 'der', type: 'spki' }) as Buffer;
  return Buffer.from(der.subarray(der.length - 32)).toString('base64');
}

function qqV2PublicKeyObject(secret: string): crypto.KeyObject {
  return crypto.createPublicKey({
    key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(qqV2PublicKeyRaw(secret), 'base64'),
    ]),
    format: 'der',
    type: 'spki',
  });
}

function signQqPayload(
  secret: string,
  payload: Record<string, unknown>,
  options: { timestamp?: string; badSignature?: boolean; omitSignature?: boolean; omitTimestamp?: boolean } = {},
): { rawBody: Buffer; headers: Record<string, string> } {
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature = options.badSignature
    ? '0'.repeat(128)
    : crypto
        .sign(null, Buffer.concat([Buffer.from(timestamp, 'utf8'), rawBody]), qqV2PrivateKey(secret))
        .toString('hex');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (!options.omitSignature) headers['x-signature-ed25519'] = signature;
  if (!options.omitTimestamp) headers['x-signature-timestamp'] = timestamp;
  return { rawBody, headers };
}

function qqConnection(
  credentials: Record<string, string>,
  publicConfig: Record<string, unknown> = { appId: 'app-1' },
): Record<string, unknown> {
  return {
    _id: CONNECTION_ID,
    platform: 'QQ',
    mode: 'WEBHOOK',
    enabled: true,
    deletedAt: null,
    publicConfig,
    credentialsEncrypted: encrypt(JSON.stringify(credentials)),
  };
}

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

describe('im-callbacks QQ 有效密钥与自动派生公钥', () => {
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

  async function postQq(payload: Record<string, unknown>, secret: string, options: Parameters<typeof signQqPayload>[2] = {}) {
    const signed = signQqPayload(secret, payload, options);
    return fetch(`${baseUrl}/api/im/${CONNECTION_ID}/qq/events`, {
      method: 'POST',
      headers: signed.headers,
      body: new Uint8Array(signed.rawBody),
    });
  }

  it('未配置 publicKey：用 appSecret 自动派生公钥验签，op=13 用有效密钥签名，事件入箱', async () => {
    const secret = 'abc';
    mocks.findOne.mockResolvedValue(qqConnection({ appSecret: secret }));
    const op13Payload = { op: 13, d: { plain_token: 'pt', event_ts: '1700000000' } };
    const opRes = await postQq(op13Payload, secret);
    expect(opRes.status).toBe(200);
    const opJson = (await opRes.json()) as { plain_token: string; signature: string };
    expect(opJson.plain_token).toBe('pt');
    expect(
      crypto.verify(
        null,
        Buffer.from('1700000000pt', 'utf8'),
        qqV2PublicKeyObject(secret),
        Buffer.from(opJson.signature, 'hex'),
      ),
    ).toBe(true);
    expect(JSON.stringify(opJson)).not.toContain(secret);
    mocks.inboundAccept.mockClear();

    const eventPayload = {
      op: 0, id: 'qq-evt-1', t: 'MESSAGE_CREATE',
      d: { id: 'm1', content: 'hi', author: { id: 'u1' }, channel_id: 'c1' },
    };
    const eventRes = await postQq(eventPayload, secret);
    expect(eventRes.status).toBe(200);
    await expect(eventRes.json()).resolves.toEqual({ ok: true });
    expect(mocks.inboundAccept).toHaveBeenCalledTimes(1);
  });

  it('非 ASCII/短 appSecret 自动派生验签通过', async () => {
    const secret = '密钥-🚀-secret';
    mocks.findOne.mockResolvedValue(qqConnection({ appSecret: secret }));
    const res = await postQq({ op: 13, d: { plain_token: 'pt-unicode', event_ts: '1700000001' } }, secret);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { signature: string };
    expect(
      crypto.verify(
        null,
        Buffer.from('1700000001pt-unicode', 'utf8'),
        qqV2PublicKeyObject(secret),
        Buffer.from(json.signature, 'hex'),
      ),
    ).toBe(true);
  });

  it('显式 publicKey 优先且失败不回退派生公钥；op=13 响应仍由有效密钥签名', async () => {
    const explicitSecret = 'explicit-key-secret';
    const effectiveSecret = 'effective-app-secret';
    mocks.findOne.mockResolvedValue(
      qqConnection(
        { appSecret: effectiveSecret },
        { appId: 'app-1', publicKey: qqV2PublicKeyRaw(explicitSecret) },
      ),
    );
    const eventPayload = {
      op: 0, id: 'qq-evt-explicit', t: 'MESSAGE_CREATE',
      d: { id: 'm1', content: 'hi', author: { id: 'u1' }, channel_id: 'c1' },
    };
    const explicitRes = await postQq(eventPayload, explicitSecret);
    expect(explicitRes.status).toBe(200);
    expect(mocks.inboundAccept).toHaveBeenCalled();

    const opRes = await postQq({ op: 13, d: { plain_token: 'pt-exp', event_ts: '1700000002' } }, explicitSecret);
    expect(opRes.status).toBe(200);
    const opJson = (await opRes.json()) as { signature: string };
    expect(
      crypto.verify(
        null,
        Buffer.from('1700000002pt-exp', 'utf8'),
        qqV2PublicKeyObject(effectiveSecret),
        Buffer.from(opJson.signature, 'hex'),
      ),
    ).toBe(true);
    expect(
      crypto.verify(
        null,
        Buffer.from('1700000002pt-exp', 'utf8'),
        qqV2PublicKeyObject(explicitSecret),
        Buffer.from(opJson.signature, 'hex'),
      ),
    ).toBe(false);

    mocks.inboundAccept.mockClear();
    const wrongEvent = await postQq(eventPayload, effectiveSecret);
    expect(wrongEvent.status).toBe(401);
    await expect(wrongEvent.json()).resolves.toEqual({ ok: false });
    const wrongOp = await postQq({ op: 13, d: { plain_token: 'pt-exp2', event_ts: '1700000003' } }, effectiveSecret);
    expect(wrongOp.status).toBe(401);
    mocks.inboundAccept.mockClear();
  });

  it('显式 publicKey + 无有效密钥：op=13 返回 401 且不写事件，普通事件仍可凭显式公钥验签', async () => {
    const explicitSecret = 'explicit-only-key';
    mocks.findOne.mockResolvedValue(
      qqConnection(
        { appSecret: '   ', botSecret: '  ' },
        { appId: 'app-1', publicKey: qqV2PublicKeyRaw(explicitSecret) },
      ),
    );
    const opRes = await postQq({ op: 13, d: { plain_token: 'pt-empty', event_ts: '1700000004' } }, explicitSecret);
    expect(opRes.status).toBe(401);
    await expect(opRes.json()).resolves.toEqual({ ok: false });
    mocks.inboundAccept.mockClear();

    const eventRes = await postQq(
      {
        op: 0, id: 'qq-evt-explicit-no-secret', t: 'MESSAGE_CREATE',
        d: { id: 'm2', content: 'hi', author: { id: 'u2' }, channel_id: 'c2' },
      },
      explicitSecret,
    );
    expect(eventRes.status).toBe(200);
    expect(mocks.inboundAccept).toHaveBeenCalled();
  });

  it('历史同时含 appSecret+botSecret 优先 appSecret；仅 botSecret 回退可用', async () => {
    const appSecret = 'history-app-secret';
    const botSecret = 'history-bot-secret';
    mocks.findOne.mockResolvedValue(qqConnection({ appSecret, botSecret }));
    const eventA = await postQq(
      { op: 0, id: 'qq-evt-hist-a', t: 'MESSAGE_CREATE', d: { id: 'm1', content: 'a', author: { id: 'u1' }, channel_id: 'c1' } },
      appSecret,
    );
    expect(eventA.status).toBe(200);
    mocks.inboundAccept.mockClear();
    const eventB = await postQq(
      { op: 0, id: 'qq-evt-hist-b', t: 'MESSAGE_CREATE', d: { id: 'm2', content: 'b', author: { id: 'u2' }, channel_id: 'c2' } },
      botSecret,
    );
    expect(eventB.status).toBe(401);
    mocks.inboundAccept.mockClear();

    mocks.findOne.mockResolvedValue(qqConnection({ botSecret }));
    const opRes = await postQq({ op: 13, d: { plain_token: 'pt-bot', event_ts: '1700000005' } }, botSecret);
    expect(opRes.status).toBe(200);
    const opJson = (await opRes.json()) as { signature: string };
    expect(
      crypto.verify(
        null,
        Buffer.from('1700000005pt-bot', 'utf8'),
        qqV2PublicKeyObject(botSecret),
        Buffer.from(opJson.signature, 'hex'),
      ),
    ).toBe(true);
    const fallbackEvent = await postQq(
      { op: 0, id: 'qq-evt-bot', t: 'MESSAGE_CREATE', d: { id: 'm3', content: 'c', author: { id: 'u3' }, channel_id: 'c3' } },
      botSecret,
    );
    expect(fallbackEvent.status).toBe(200);
    expect(mocks.inboundAccept).toHaveBeenCalled();
  });

  it('缺签名/错误签名/超窗返回 401 且不调用 accept；畸形 JSON 保持 200 ok', async () => {
    const secret = 'qq-fail-closed-secret';
    mocks.findOne.mockResolvedValue(qqConnection({ appSecret: secret }));
    const payload = {
      op: 0, id: 'qq-evt-fail', t: 'MESSAGE_CREATE',
      d: { id: 'm1', content: 'hi', author: { id: 'u1' }, channel_id: 'c1' },
    };
    const oldTs = String(Math.floor(Date.now() / 1000) - 600);
    for (const options of [
      { badSignature: true },
      { omitSignature: true },
      { omitTimestamp: true },
      { timestamp: oldTs },
    ]) {
      const res = await postQq(payload, secret, options);
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ ok: false });
    }
    mocks.inboundAccept.mockClear();

    const signed = signQqPayload(secret, { op: 0, id: 'malformed' });
    const malformedBody = Buffer.from('{not-json', 'utf8');
    const timestamp = String(Math.floor(Date.now() / 1000));
    const malformedSig = crypto
      .sign(null, Buffer.concat([Buffer.from(timestamp, 'utf8'), malformedBody]), qqV2PrivateKey(secret))
      .toString('hex');
    const malformed = await fetch(`${baseUrl}/api/im/${CONNECTION_ID}/qq/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-signature-ed25519': malformedSig,
        'x-signature-timestamp': timestamp,
      },
      body: new Uint8Array(malformedBody),
    });
    expect(malformed.status).toBe(200);
    await expect(malformed.json()).resolves.toEqual({ ok: true });
    expect(signed.rawBody.length).toBeGreaterThan(0);
    mocks.inboundAccept.mockClear();
  });
});
