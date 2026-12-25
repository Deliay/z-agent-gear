import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createHmac } from 'node:crypto';

const executeMock = vi.fn();
const rateLimitMock = vi.fn();
const auditMock = vi.fn();
const notifyFailedMock = vi.fn();

vi.mock('../services/automation/traffic-guard.js', () => ({
  automationTrafficGuard: {
    checkRateLimit: (...args: unknown[]) => rateLimitMock(...args),
    shouldWriteRateLimitedAudit: (...args: unknown[]) => auditMock(...args),
  },
}));
vi.mock('../services/automation/executor.js', () => ({
  automationExecutor: {
    execute: (...args: unknown[]) => executeMock(...args),
  },
}));
vi.mock('../services/notification/event-publisher.js', () => ({
  notificationEventPublisher: {
    enqueueAutomationRunFailed: (...args: unknown[]) => notifyFailedMock(...args),
  },
}));

const { automationWebhookRouter } = await import('./automation-webhook.js');
const { encryptWebhookSecret } = await import('../services/automation/webhook-auth.js');

let server: MongoMemoryServer;
let httpServer: Server;
let baseUrl: string;
const SECRET = 'zag_whsec_route_test_secret_1234';

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-automation-webhook-route-test'));
  const app = express();
  app.use('/api', automationWebhookRouter);
  app.use(express.json());
  await new Promise<void>((resolve) => {
    httpServer = app.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

async function insertTrigger(overrides: Record<string, unknown> = {}) {
  const id = new mongoose.Types.ObjectId();
  await db().collection('automationtriggers').insertOne({
    _id: id,
    tenantId: new mongoose.Types.ObjectId(),
    workspaceId: new mongoose.Types.ObjectId(),
    createdByUserId: new mongoose.Types.ObjectId(),
    name: 'route-trigger',
    kind: 'WEBHOOK',
    enabled: true,
    targetKind: 'SESSION',
    targetConfig: {
      session: {
        controllerId: new mongoose.Types.ObjectId(),
        workingDirectoryId: new mongoose.Types.ObjectId(),
        acpServerType: 'opencode',
        initNewWorktree: false,
      },
    },
    authMode: 'HMAC_SHA256',
    signatureHeader: 'X-ZAG-Signature-256',
    signatureFormat: 'SHA256_HEX_PREFIXED',
    webhookSecretEncrypted: encryptWebhookSecret(SECRET),
    webhookSecretHint: '...1234',
    rateLimitPerMinute: 30,
    dedupeWindowSec: 300,
    cooldownSec: 0,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  return String(id);
}

function sign(body: Buffer): string {
  return `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
}

async function post(triggerId: string, rawBody: Buffer, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}/api/webhooks/inbound/${triggerId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: new Uint8Array(rawBody),
  });
}

describe('POST /api/webhooks/inbound/:triggerId', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    for (const name of ['automationtriggers', 'automationruns']) {
      await db().collection(name).deleteMany({});
    }
    rateLimitMock.mockResolvedValue({ allowed: true, retryAfterSec: 0 });
    auditMock.mockResolvedValue(true);
    executeMock.mockResolvedValue({
      status: 'SUCCEEDED',
      runId: new mongoose.Types.ObjectId().toString(),
      createdResourceType: 'SESSION',
      createdResourceId: new mongoose.Types.ObjectId().toString(),
      errorCode: null,
    });
  });

  it('非法 ID / 不存在 / 签名错误统一 401 {"error":"unauthorized"} 且零 DB 写入', async () => {
    const body = Buffer.from('{"a":1}');
    const invalid = await post('not-an-id', body);
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toEqual({ error: 'unauthorized' });

    const missing = await post(new mongoose.Types.ObjectId().toString(), body);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: 'unauthorized' });

    const id = await insertTrigger();
    const badSig = await post(id, body, { 'X-ZAG-Signature-256': 'sha256=deadbeef' });
    expect(badSig.status).toBe(401);
    expect(await badSig.json()).toEqual({ error: 'unauthorized' });
    expect(await db().collection('automationruns').countDocuments({})).toBe(0);
  });

  it('原始字节验签通过返回 202 SUCCEEDED 并传入解析后的 payload', async () => {
    const id = await insertTrigger();
    const raw = Buffer.from('{\n  "id": 42,\n  "title": "hello"\n}', 'utf8');
    const res = await post(id, raw, { 'X-ZAG-Signature-256': sign(raw) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toMatchObject({ accepted: true, status: 'SUCCEEDED' });
    expect(body.runId).toBeTruthy();
    expect(executeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'WEBHOOK',
        payload: { id: 42, title: 'hello' },
      }),
    );
    // 篡改空白字节后旧签名失效
    const tampered = Buffer.from('{\n  "id": 42, \n  "title": "hello"\n}', 'utf8');
    const tamperedRes = await post(id, tampered, { 'X-ZAG-Signature-256': sign(raw) });
    expect(tamperedRes.status).toBe(401);
  });

  it('停用触发器返回 202 SKIPPED_DISABLED 并落库', async () => {
    const id = await insertTrigger({ enabled: false });
    const raw = Buffer.from('{}');
    const res = await post(id, raw, { 'X-ZAG-Signature-256': sign(raw) });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toMatchObject({ accepted: false, status: 'SKIPPED_DISABLED' });
    expect(await db().collection('automationruns').countDocuments({ status: 'SKIPPED_DISABLED' })).toBe(1);
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('非法 JSON 返回 400 invalid_json + runId，落库 FAILED 并入队失败通知', async () => {
    const id = await insertTrigger();
    const raw = Buffer.from('{not-json');
    const res = await post(id, raw, { 'X-ZAG-Signature-256': sign(raw) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ error: 'invalid_json' });
    expect(body.runId).toBeTruthy();
    const run = await db().collection('automationruns').findOne({ _id: new mongoose.Types.ObjectId(body.runId) });
    expect(run).toMatchObject({ status: 'FAILED', errorCode: 'WEBHOOK_INVALID_JSON' });
    expect(notifyFailedMock).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'WEBHOOK_INVALID_JSON', runId: body.runId }),
    );
  });

  it('空请求体按 {} 受理返回 202', async () => {
    const id = await insertTrigger();
    const raw = Buffer.alloc(0);
    const res = await post(id, raw, { 'X-ZAG-Signature-256': sign(raw) });
    expect(res.status).toBe(202);
    expect(executeMock.mock.calls[0]![0].payload).toEqual({});
  });

  it('限流超限返回 429 + Retry-After 且 60s 审计仅写 1 条', async () => {
    const id = await insertTrigger();
    rateLimitMock.mockResolvedValue({ allowed: false, retryAfterSec: 12 });
    auditMock.mockResolvedValue(false).mockResolvedValueOnce(true);
    const raw = Buffer.from('{}');
    const res1 = await post(id, raw, { 'X-ZAG-Signature-256': sign(raw) });
    expect(res1.status).toBe(429);
    expect(res1.headers.get('retry-after')).toBe('12');
    expect(await res1.json()).toEqual({ error: 'rate_limited', retryAfterSec: 12 });
    await post(id, raw, { 'X-ZAG-Signature-256': sign(raw) });
    expect(await db().collection('automationruns').countDocuments({ status: 'SKIPPED_RATE_LIMITED' })).toBe(1);
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('超过 256 KiB 请求体返回 413 payload_too_large 且不创建 AutomationRun', async () => {
    const id = await insertTrigger();
    const raw = Buffer.alloc(262_145, 0x20);
    const res = await post(id, raw, { 'X-ZAG-Signature-256': sign(raw) });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    expect(await db().collection('automationruns').countDocuments({})).toBe(0);
  });
});
