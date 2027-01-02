import express, { type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { ImAppConnection } from '../models/im-app-connection.js';
import { logger as rootLogger } from '../observability/logger.js';
import { runWithWorkspace } from '../services/workspace-context.js';
import { decryptConnectionCredentialsStrict } from '../services/im/im-app-connection-service.js';
import {
  normalizeImInboundEvent,
  type NormalizedImInboundEvent,
} from '../services/im/im-event-normalizer.js';
import { imInboundService } from '../services/im/im-inbound-service.js';
import { imActionService, type ImActionResult } from '../services/im/im-action-service.js';
import { imHealthService } from '../services/im/im-health-service.js';
import { IM_INTERNAL_REASONS } from '../services/im/im-errors.js';
import { resolveQqSecret, resolveQqVerificationPublicKey } from '../services/im/qq-secret.js';
import {
  buildQqOpCode13Response,
  buildWecomEncryptedReply,
  parseSlackPayload,
  verifyFeishuRequest,
  verifyQqSignature,
  verifySlackSignature,
  verifyWecomRequest,
} from '../services/im/im-verifiers/index.js';

const log = rootLogger.child({ component: 'im-webhook' });
const rawBodyParser = express.raw({ type: () => true, limit: '1mb' });

type RouteHandler = (req: Request, res: Response) => Promise<void>;

function safeRoute(handler: RouteHandler): express.RequestHandler {
  return (req, res) => {
    void handler(req, res).catch((err: unknown) => {
      log.warn(
        {
          method: req.method,
          path: req.path,
          statusCode: 500,
          errorType: err instanceof Error ? err.name : 'UnknownError',
        },
        'im callback handler failed',
      );
      if (!res.headersSent) {
        res.status(500).json({ ok: false });
      }
    });
  };
}

async function loadConnectionForCallback(
  connectionId: string,
  platform: string,
  expectedMode: string,
): Promise<Record<string, unknown> | null> {
  if (!mongoose.isValidObjectId(connectionId)) return null;
  return runWithWorkspace(undefined, async () => {
    const connection = await ImAppConnection.findOne({
      _id: connectionId,
      platform: platform as never,
      mode: expectedMode as never,
      deletedAt: null,
    } as never).lean();
    return (connection as unknown as Record<string, unknown>) ?? null;
  });
}

function strictConnectionCredentials(
  connection: Record<string, unknown>,
): Record<string, string> | null {
  try {
    return decryptConnectionCredentialsStrict(connection as never);
  } catch (err) {
    log.warn(
      {
        connectionId: String(connection._id ?? ''),
        platform: String(connection.platform ?? ''),
        statusCode: 401,
        reason: (err as Error).message === 'IM_CREDENTIALS_UNAVAILABLE' ? 'IM_CREDENTIALS_UNAVAILABLE' : 'IM_DECRYPT_FAILED',
      },
      'im callback credentials unavailable',
    );
    return null;
  }
}

function rawBuffer(req: Request): Buffer {
  return Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''), 'utf8');
}

function xmlField(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`).exec(xml);
  return match ? match[1] : null;
}

function actionMessage(result: ImActionResult): string {
  return result.deepLink ? `${result.message}\n${result.deepLink}` : result.message;
}

async function processActionEvent(
  connection: Record<string, unknown>,
  event: NormalizedImInboundEvent,
): Promise<ImActionResult> {
  const result = await imActionService.executeFromActionPayload(
    event as unknown as Record<string, unknown>,
    connection,
  );
  await imInboundService
    .recordActionCallback(connection as never, event, result.result)
    .catch(() => undefined);
  return result;
}

async function acceptMessageEvent(
  connection: Record<string, unknown>,
  event: NormalizedImInboundEvent,
): Promise<void> {
  if (event.eventKind === 'MESSAGE' || event.eventKind === 'OTHER') {
    // 持久化失败必须向平台返回 5xx 触发重试，不能吞错返回 200 ACK（防事件永久丢失）
    await imInboundService.accept(connection as never, event);
  }
}

export const imCallbacksRouter = express.Router();

// Slack Events (EVENTS_API only)
imCallbacksRouter.post('/im/:connectionId/slack/events', rawBodyParser, safeRoute(async (req, res) => {
  const started = Date.now();
  const connectionId = String(req.params.connectionId ?? '');
  const connection = await loadConnectionForCallback(connectionId, 'SLACK', 'EVENTS_API');
  if (!connection || !connection.enabled) {
    res.status(401).json({ ok: false });
    return;
  }
  const credentials = strictConnectionCredentials(connection);
  if (!credentials) {
    res.status(401).json({ ok: false });
    return;
  }
  const raw = rawBuffer(req);
  const verification = verifySlackSignature({
    rawBody: raw,
    signature: req.header('x-slack-signature') ?? undefined,
    timestamp: req.header('x-slack-request-timestamp') ?? undefined,
    signingSecret: credentials.signingSecret ?? '',
  });
  if (!verification.ok) {
    log.warn(
      { connectionId, platform: 'SLACK', reason: verification.reason, statusCode: 401, durationMs: Date.now() - started },
      'im slack signature verification failed',
    );
    res.status(401).json({ ok: false });
    return;
  }
  const payload = parseSlackPayload(raw, req.header('content-type'));
  if (payload.type === 'url_verification') {
    res.status(200).type('text/plain').send(String(payload.challenge ?? ''));
    return;
  }
  const events = normalizeImInboundEvent({ platform: 'SLACK', connectionId, payload });
  for (const event of events) await acceptMessageEvent(connection, event);
  await imHealthService.markEvent(connectionId);
  log.info({ connectionId, platform: 'SLACK', statusCode: 200, durationMs: Date.now() - started }, 'im slack event acknowledged');
  res.status(200).json({ ok: true });
}));

// Slack Interactions (EVENTS_API only, synchronous card update/toast)
imCallbacksRouter.post('/im/:connectionId/slack/interactions', rawBodyParser, safeRoute(async (req, res) => {
  const started = Date.now();
  const connectionId = String(req.params.connectionId ?? '');
  const connection = await loadConnectionForCallback(connectionId, 'SLACK', 'EVENTS_API');
  if (!connection || !connection.enabled) {
    res.status(401).json({ ok: false });
    return;
  }
  const credentials = strictConnectionCredentials(connection);
  if (!credentials) {
    res.status(401).json({ ok: false });
    return;
  }
  const raw = rawBuffer(req);
  const verification = verifySlackSignature({
    rawBody: raw,
    signature: req.header('x-slack-signature') ?? undefined,
    timestamp: req.header('x-slack-request-timestamp') ?? undefined,
    signingSecret: credentials.signingSecret ?? '',
  });
  if (!verification.ok) {
    res.status(401).json({ ok: false });
    return;
  }
  const payload = parseSlackPayload(raw, req.header('content-type'));
  const events = normalizeImInboundEvent({ platform: 'SLACK', connectionId, payload });
  const actionEvent = events.find((event) => event.eventKind === 'ACTION_CALLBACK');
  if (!actionEvent) {
    res.status(200).json({ ok: true });
    return;
  }
  const result = await processActionEvent(connection, actionEvent);
  log.info(
    { connectionId, platform: 'SLACK', result: result.result, statusCode: 200, durationMs: Date.now() - started },
    'im slack interaction handled',
  );
  const updatedBlocks = (result.updatedCard?.blocks as unknown[]) ?? [{ type: 'section', text: { type: 'mrkdwn', text: actionMessage(result) } }];
  res.status(200).json({
    ok: true,
    result: result.result,
    text: actionMessage(result),
    replace_original: true,
    blocks: updatedBlocks,
  });
}));

// Feishu Events (WEBHOOK only)
imCallbacksRouter.post('/im/:connectionId/feishu/events', rawBodyParser, safeRoute(async (req, res) => {
  const started = Date.now();
  const connectionId = String(req.params.connectionId ?? '');
  const connection = await loadConnectionForCallback(connectionId, 'FEISHU', 'WEBHOOK');
  if (!connection || !connection.enabled) {
    res.status(401).json({ code: 401, msg: 'unauthorized' });
    return;
  }
  const credentials = strictConnectionCredentials(connection);
  if (!credentials) {
    res.status(401).json({ code: 401, msg: 'unauthorized' });
    return;
  }
  const raw = rawBuffer(req);
  const verification = verifyFeishuRequest({
    rawBody: raw,
    headers: req.headers as Record<string, string | string[] | undefined>,
    verificationToken: credentials.verificationToken ?? '',
    encryptKey: credentials.encryptKey,
  });
  if (!verification.ok) {
    log.warn(
      { connectionId, platform: 'FEISHU', reason: verification.reason, statusCode: 401, durationMs: Date.now() - started },
      'im feishu verification failed',
    );
    res.status(401).json({ code: 401, msg: 'unauthorized' });
    return;
  }
  const payload = verification.payload ?? {};
  if (payload.type === 'url_verification' || payload.challenge) {
    res.status(200).json({ challenge: payload.challenge });
    return;
  }
  const events = normalizeImInboundEvent({ platform: 'FEISHU', connectionId, payload });
  const actionEvent = events.find((event) => event.eventKind === 'ACTION_CALLBACK');
  if (actionEvent) {
    const result = await processActionEvent(connection, actionEvent);
    res.status(200).json({
      toast: { type: result.result === 'handled' ? 'success' : 'info', content: actionMessage(result) },
      ...(result.updatedCard ? { card: result.updatedCard } : {}),
    });
    return;
  }
  for (const event of events) await acceptMessageEvent(connection, event);
  await imHealthService.markEvent(connectionId);
  log.info({ connectionId, platform: 'FEISHU', statusCode: 200, durationMs: Date.now() - started }, 'im feishu event acknowledged');
  res.status(200).json({ code: 0 });
}));

// Feishu Card Callback (WEBHOOK only; supports v1/v2 card action + url_verification challenge)
imCallbacksRouter.post('/im/:connectionId/feishu/card-callback', rawBodyParser, safeRoute(async (req, res) => {
  const started = Date.now();
  const connectionId = String(req.params.connectionId ?? '');
  const connection = await loadConnectionForCallback(connectionId, 'FEISHU', 'WEBHOOK');
  if (!connection || !connection.enabled) {
    res.status(401).json({ code: 401, msg: 'unauthorized' });
    return;
  }
  const credentials = strictConnectionCredentials(connection);
  if (!credentials) {
    res.status(401).json({ code: 401, msg: 'unauthorized' });
    return;
  }
  const raw = rawBuffer(req);
  const verification = verifyFeishuRequest({
    rawBody: raw,
    headers: req.headers as Record<string, string | string[] | undefined>,
    verificationToken: credentials.verificationToken ?? '',
    encryptKey: credentials.encryptKey,
  });
  if (!verification.ok) {
    res.status(401).json({ code: 401, msg: 'unauthorized' });
    return;
  }
  const payload = verification.payload ?? {};
  if (payload.type === 'url_verification' || payload.challenge) {
    res.status(200).json({ challenge: payload.challenge });
    return;
  }
  const events = normalizeImInboundEvent({ platform: 'FEISHU', connectionId, payload });
  const actionEvent = events.find((event) => event.eventKind === 'ACTION_CALLBACK');
  if (!actionEvent) {
    res.status(200).json({ code: 0 });
    return;
  }
  const result = await processActionEvent(connection, actionEvent);
  log.info(
    { connectionId, platform: 'FEISHU', result: result.result, statusCode: 200, durationMs: Date.now() - started },
    'im feishu card callback handled',
  );
  res.status(200).json({
    toast: { type: result.result === 'handled' ? 'success' : 'info', content: actionMessage(result) },
    ...(result.updatedCard ? { card: result.updatedCard } : {}),
  });
}));

// QQ Events (WEBHOOK only)
imCallbacksRouter.post('/im/:connectionId/qq/events', rawBodyParser, safeRoute(async (req, res) => {
  const started = Date.now();
  const connectionId = String(req.params.connectionId ?? '');
  const connection = await loadConnectionForCallback(connectionId, 'QQ', 'WEBHOOK');
  if (!connection || !connection.enabled) {
    res.status(401).json({ ok: false });
    return;
  }
  const credentials = strictConnectionCredentials(connection);
  if (!credentials) {
    res.status(401).json({ ok: false });
    return;
  }
  const raw = rawBuffer(req);
  const publicConfig = (connection.publicConfig ?? {}) as Record<string, unknown>;
  const effectiveSecret = resolveQqSecret(credentials);
  const publicKey = resolveQqVerificationPublicKey(publicConfig, effectiveSecret);
  const verification = verifyQqSignature({
    rawBody: raw,
    signature: req.header('x-signature-ed25519') ?? undefined,
    timestamp: req.header('x-signature-timestamp') ?? undefined,
    publicKey,
  });
  if (!verification.ok) {
    log.warn(
      { connectionId, platform: 'QQ', reason: verification.reason, statusCode: 401, durationMs: Date.now() - started },
      'im qq signature verification failed',
    );
    res.status(401).json({ ok: false });
    return;
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
  } catch {
    res.status(200).json({ ok: true });
    return;
  }
  if (payload.op === 13) {
    if (!effectiveSecret) {
      log.warn(
        {
          connectionId,
          platform: 'QQ',
          reason: 'IM_CREDENTIALS_UNAVAILABLE',
          statusCode: 401,
          durationMs: Date.now() - started,
        },
        'im qq opcode13 credentials unavailable',
      );
      res.status(401).json({ ok: false });
      return;
    }
    const response = buildQqOpCode13Response(payload, effectiveSecret);
    res.status(200).json(response ?? {});
    return;
  }
  const events = normalizeImInboundEvent({ platform: 'QQ', connectionId, payload });
  const actionEvent = events.find((event) => event.eventKind === 'ACTION_CALLBACK');
  if (actionEvent) {
    const result = await processActionEvent(connection, actionEvent);
    res.status(200).json({
      ok: true,
      result: result.result,
      text: actionMessage(result),
      ...(result.updatedCard ? { updatedCard: result.updatedCard } : {}),
    });
    return;
  }
  for (const event of events) await acceptMessageEvent(connection, event);
  await imHealthService.markEvent(connectionId);
  res.status(200).json({ ok: true });
}));

// WeCom GET URL verification (WEBHOOK only)
imCallbacksRouter.get('/im/:connectionId/wecom/events', safeRoute(async (req, res) => {
  const connectionId = String(req.params.connectionId ?? '');
  const connection = await loadConnectionForCallback(connectionId, 'WECOM', 'WEBHOOK');
  if (!connection || !connection.enabled) {
    res.status(401).send('unauthorized');
    return;
  }
  const credentials = strictConnectionCredentials(connection);
  if (!credentials) {
    res.status(401).send('unauthorized');
    return;
  }
  const echostr = String(req.query.echostr ?? req.query.EchoStr ?? '');
  const verification = verifyWecomRequest({
    token: credentials.token ?? '',
    encodingAesKey: credentials.encodingAesKey ?? '',
    msgSignature: String(req.query.msg_signature ?? ''),
    timestamp: String(req.query.timestamp ?? ''),
    nonce: String(req.query.nonce ?? ''),
    encrypt: echostr,
  });
  if (!verification.ok) {
    res.status(401).send('unauthorized');
    return;
  }
  res.status(200).type('text/plain').send(verification.message ?? '');
}));

// WeCom POST events (WEBHOOK only; 5s quick ACK + encrypted XML)
imCallbacksRouter.post('/im/:connectionId/wecom/events', rawBodyParser, safeRoute(async (req, res) => {
  const started = Date.now();
  const connectionId = String(req.params.connectionId ?? '');
  const connection = await loadConnectionForCallback(connectionId, 'WECOM', 'WEBHOOK');
  if (!connection || !connection.enabled) {
    res.status(401).send('unauthorized');
    return;
  }
  const credentials = strictConnectionCredentials(connection);
  if (!credentials) {
    res.status(401).send('unauthorized');
    return;
  }
  const raw = rawBuffer(req);
  const rawText = raw.toString('utf8');
  let encrypt: string | null = null;
  try {
    const json = JSON.parse(rawText) as Record<string, unknown>;
    encrypt = typeof json.Encrypt === 'string' ? json.Encrypt : typeof json.encrypt === 'string' ? json.encrypt : null;
  } catch {
    encrypt = xmlField(rawText, 'Encrypt');
  }
  const msgSignature =
    (typeof req.query.msg_signature === 'string' && req.query.msg_signature) ||
    xmlField(rawText, 'MsgSignature') ||
    '';
  const timestamp =
    (typeof req.query.timestamp === 'string' && req.query.timestamp) ||
    xmlField(rawText, 'TimeStamp') ||
    '';
  const nonce =
    (typeof req.query.nonce === 'string' && req.query.nonce) ||
    xmlField(rawText, 'Nonce') ||
    '';
  if (!encrypt) {
    res.status(401).send('unauthorized');
    return;
  }
  const verification = verifyWecomRequest({
    token: credentials.token ?? '',
    encodingAesKey: credentials.encodingAesKey ?? '',
    msgSignature,
    timestamp,
    nonce,
    encrypt,
  });
  if (!verification.ok) {
    log.warn(
      { connectionId, platform: 'WECOM', reason: verification.reason, statusCode: 401, durationMs: Date.now() - started },
      'im wecom verification failed',
    );
    res.status(401).send('unauthorized');
    return;
  }
  const decrypted = verification.message ?? '';
  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(decrypted);
    payload = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : { _xml: decrypted };
  } catch {
    payload = { _xml: decrypted };
  }
  const events = normalizeImInboundEvent({ platform: 'WECOM', connectionId, payload });
  const actionEvent = events.find((event) => event.eventKind === 'ACTION_CALLBACK');
  const encryptReply = (plaintext: string): string => {
    const nowSec = String(Math.floor(Date.now() / 1000));
    const replyNonce = Math.random().toString(36).slice(2, 10);
    const reply = buildWecomEncryptedReply(plaintext, {
      token: credentials.token ?? '',
      encodingAesKey: credentials.encodingAesKey ?? '',
      timestamp: nowSec,
      nonce: replyNonce,
      receiveId: String((connection.publicConfig as Record<string, unknown> | undefined)?.corpId ?? ''),
    });
    return `<xml><Encrypt><![CDATA[${reply.encrypt}]]></Encrypt><MsgSignature><![CDATA[${reply.msgSignature}]]></MsgSignature><TimeStamp>${reply.timestamp}</TimeStamp><Nonce><![CDATA[${reply.nonce}]]></Nonce></xml>`;
  };
  if (actionEvent) {
    const result = await processActionEvent(connection, actionEvent);
    const body = JSON.stringify({
      result: result.result,
      message: actionMessage(result),
      ...(result.updatedCard ? { template_card: result.updatedCard } : {}),
    });
    res.status(200).type('application/xml').send(encryptReply(body));
    return;
  }
  for (const event of events) await acceptMessageEvent(connection, event);
  await imHealthService.markEvent(connectionId);
  res.status(200).type('application/xml').send(encryptReply(''));
}));

export { IM_INTERNAL_REASONS };
