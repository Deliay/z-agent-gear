import crypto from 'node:crypto';
import { Agent } from 'undici';
import { WebhookEndpoint } from '../../models/webhook-endpoint.js';
import { decrypt, type EncryptedData } from '../crypto.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  DELIVERY_REASONS,
  type DeliveryOutcome,
  type NotificationEventEnvelope,
} from './types.js';
import type { NotificationChannelAdapter } from './channel-adapter.js';
import { assertSafeWebhookUrl, boundLookup, isWebhookUrlForbiddenError } from './webhook-security.js';

const log = rootLogger.child({ component: 'notification-webhook' });

const REQUEST_TIMEOUT_MS = 10_000;
const USER_AGENT = 'zag-notification/1';
const SIGNATURE_HEADER = 'X-ZAG-Signature-256';
const EVENT_HEADER = 'X-ZAG-Event';
const DELIVERY_HEADER = 'X-ZAG-Delivery';

export interface WebhookEndpointTarget {
  _id: unknown;
  url?: string;
  secretEncrypted?: EncryptedData;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface WebhookAdapterDeps {
  request?: (url: string, init: Record<string, unknown>) => Promise<Response>;
  now?: () => Date;
}

/** Webhook 出站脱敏载荷（键集冻结，见 `contracts/notification-webhook.md` §2） */
export function buildWebhookPayload(event: NotificationEventEnvelope): Record<string, unknown> {
  return {
    eventId: event.eventId,
    eventType: event.eventType,
    category: event.category,
    occurredAt: event.occurredAt,
    tenantId: event.tenantId,
    workspaceId: event.workspaceId ?? null,
    title: event.title,
    summary: event.summary,
    deepLink: event.deepLink,
    data: {
      sessionId: event.data.sessionId ?? null,
      todoId: event.data.todoId ?? null,
      interactionId: event.data.interactionId ?? null,
      reviewId: event.data.reviewId ?? null,
      ...(event.data.automationTriggerId
        ? { automationTriggerId: event.data.automationTriggerId }
        : {}),
      ...(event.data.automationRunId ? { automationRunId: event.data.automationRunId } : {}),
    },
  };
}

export function signWebhookBody(secret: string, rawBody: Buffer): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

async function updateLastDelivery(
  endpointId: unknown,
  status: string,
  at: Date,
): Promise<void> {
  await WebhookEndpoint.updateOne(
    { _id: endpointId as never },
    { $set: { lastDeliveryAt: at, lastDeliveryStatus: status } },
  ).catch((err: unknown) => log.warn({ err }, 'update webhook last delivery failed'));
}

/**
 * Webhook 渠道适配器（HMAC-SHA256 原始字节签名 + SSRF 双重校验 + 3xx 不跟随）。
 *
 * 失败分类不对称原则：**不确定按可重试**（网络错误 / 超时 / 4xx / 5xx / 3xx → FAILED）；
 * `410 Gone` → 自动停用端点 + `SKIPPED('endpoint-gone')`（不重试）。
 */
export class WebhookChannelAdapter implements NotificationChannelAdapter<WebhookEndpointTarget> {
  readonly channel = 'WEBHOOK' as const;

  private readonly request: (url: string, init: Record<string, unknown>) => Promise<Response>;
  private readonly now: () => Date;

  constructor(deps: WebhookAdapterDeps = {}) {
    this.request =
      deps.request ??
      ((url, init) => fetch(url, init as RequestInit) as unknown as Promise<Response>);
    this.now = deps.now ?? (() => new Date());
  }

  async send(event: NotificationEventEnvelope, endpoint: WebhookEndpointTarget): Promise<DeliveryOutcome> {
    const startedAt = Date.now();
    if (!endpoint.url || !endpoint.secretEncrypted) {
      return { status: 'SKIPPED', reason: DELIVERY_REASONS.endpointGone };
    }

    try {
      // 发送前二次校验（防 DNS rebinding / 配置被篡改）
      const target = await assertSafeWebhookUrl(endpoint.url);
      const secret = decrypt(endpoint.secretEncrypted);
      const payload = buildWebhookPayload(event);
      const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
      const signature = signWebhookBody(secret, rawBody);

      const dispatcher = new Agent({
        connect: { lookup: boundLookup(target.addresses) as never },
      });
      const response = await this.request(target.url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
          [SIGNATURE_HEADER]: signature,
          [EVENT_HEADER]: event.eventType,
          [DELIVERY_HEADER]: event.eventId,
        },
        body: rawBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        dispatcher,
      });
      const durationMs = Date.now() - startedAt;
      const at = this.now();

      if (response.status >= 200 && response.status < 300) {
        await updateLastDelivery(endpoint._id, 'DELIVERED', at);
        return { status: 'DELIVERED', statusCode: response.status, durationMs };
      }
      if (response.status === 410) {
        await WebhookEndpoint.updateOne(
          { _id: endpoint._id as never },
          { $set: { enabled: false, lastDeliveryAt: at, lastDeliveryStatus: 'SKIPPED' } },
        ).catch((err: unknown) => log.warn({ err }, 'disable webhook endpoint failed'));
        return {
          status: 'SKIPPED',
          reason: DELIVERY_REASONS.endpointGone,
          statusCode: response.status,
          durationMs,
        };
      }
      if (response.status >= 300 && response.status < 400) {
        await updateLastDelivery(endpoint._id, 'FAILED', at);
        return {
          status: 'FAILED',
          error: `WEBHOOK_REDIRECT_NOT_FOLLOWED_${response.status}`,
          statusCode: response.status,
          durationMs,
        };
      }
      await updateLastDelivery(endpoint._id, 'FAILED', at);
      return {
        status: 'FAILED',
        error: `WEBHOOK_HTTP_${response.status}`,
        statusCode: response.status,
        durationMs,
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const at = this.now();
      await updateLastDelivery(endpoint._id, 'FAILED', at);
      return {
        status: 'FAILED',
        error: isWebhookUrlForbiddenError(err)
          ? 'WEBHOOK_URL_FORBIDDEN'
          : (err as Error)?.name === 'TimeoutError' || (err as Error)?.name === 'AbortError'
            ? 'WEBHOOK_TIMEOUT'
            : (err as Error)?.message || 'WEBHOOK_SEND_FAILED',
        durationMs,
      };
    }
  }
}

export const webhookChannelAdapter = new WebhookChannelAdapter();
