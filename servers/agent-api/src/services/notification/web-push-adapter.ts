import {
  generateRequestDetails as defaultGenerateRequestDetails,
  setVapidDetails,
} from 'web-push';
import { config } from '../../config/index.js';
import { PushSubscription } from '../../models/push-subscription.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  DELIVERY_REASONS,
  INTERACTION_WINDOWS_MS,
  INTERACTIVE_CATEGORIES,
  type DeliveryOutcome,
  type NotificationEventEnvelope,
} from './types.js';
import type { NotificationChannelAdapter } from './channel-adapter.js';

const log = rootLogger.child({ component: 'notification-push' });

const MAX_PUSH_PAYLOAD_BYTES = 4096;
const PUSH_TIMEOUT_MS = 10_000;
const STATUS_TTL_SECONDS = 300;

export interface PushSubscriptionTarget {
  _id: unknown;
  endpoint?: string;
  keys?: { p256dh?: string; auth?: string };
}

export type GenerateRequestDetails = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: Record<string, unknown>,
) => { method: string; endpoint: string; headers: Record<string, string>; body: Buffer | Uint8Array };

export interface WebPushAdapterDeps {
  generateRequestDetails?: GenerateRequestDetails;
  request?: (url: string, init: RequestInit) => Promise<Response>;
  deleteSubscription?: (target: PushSubscriptionTarget) => Promise<void>;
  now?: () => Date;
}

function ttlSeconds(event: NotificationEventEnvelope, now: Date): number {
  const windowMs = INTERACTION_WINDOWS_MS[event.category] ?? STATUS_TTL_SECONDS * 1000;
  const occurredAt = Date.parse(event.occurredAt);
  if (!Number.isFinite(occurredAt)) return Math.floor(windowMs / 1000);
  const remaining = Math.ceil((occurredAt + windowMs - now.getTime()) / 1000);
  return Math.max(1, Math.min(remaining, Math.floor(windowMs / 1000)));
}

function buildPayload(event: NotificationEventEnvelope): string {
  const needsYouKey = event.data.needsYouKey ?? null;
  const frontendBase = config.frontendUrl.replace(/\/+$/, '');
  const url = needsYouKey
    ? `${frontendBase}/needs-you?focus=${encodeURIComponent(needsYouKey)}${
        event.workspaceId ? `&workspaceId=${encodeURIComponent(event.workspaceId)}` : ''
      }`
    : event.deepLink;
  const basePayload = {
    eventId: event.eventId,
    category: event.category,
    title: event.title,
    url,
    todoId: event.data.todoId ?? null,
    reviewId: event.data.reviewId ?? null,
    needsYouKey,
    workspaceId: event.workspaceId ?? null,
  };
  const serialize = (body: string): string => JSON.stringify({ ...basePayload, body });
  const summary = event.summary ?? '';
  let serialized = serialize(summary);
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_PUSH_PAYLOAD_BYTES) return serialized;

  // 超过 4KB 仅截断 body，完整保留 url/needsYouKey/workspaceId 与既有字段
  let candidate = summary.slice(0, 500);
  serialized = serialize(candidate);
  if (Buffer.byteLength(serialized, 'utf8') <= MAX_PUSH_PAYLOAD_BYTES) return serialized;

  let low = 0;
  let high = candidate.length;
  let best = serialize('');
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const attempt = serialize(candidate.slice(0, mid));
    if (Buffer.byteLength(attempt, 'utf8') <= MAX_PUSH_PAYLOAD_BYTES) {
      best = attempt;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Web Push 适配器（web-push VAPID 真实加密链路）。
 *
 * - 未配置 VAPID → `SKIPPED('web-push-not-configured')`（前端据此降级）；
 * - 载荷 ≤ 4KB；交互类 `urgency=high`、状态类 `normal`；TTL 取事件窗口剩余；
 * - `404/410` → 静默删除订阅 + `SKIPPED('subscription-gone')`（不计失败、不重试）。
 *
 * 传输使用 `webpush.generateRequestDetails` 生成加密请求，再以 `fetch` 发送：既保留库内
 * RFC 8291 加密 / VAPID JWT，又允许本地/CI 的 http fake 接收方（`sendNotification` 硬编码
 * https 无法覆盖 http 端点，实现计划 R8）。
 */
export class WebPushChannelAdapter implements NotificationChannelAdapter<PushSubscriptionTarget> {
  readonly channel = 'WEB_PUSH' as const;

  private readonly generateRequestDetails: GenerateRequestDetails;
  private readonly request: (url: string, init: RequestInit) => Promise<Response>;
  private readonly deleteSubscription: (target: PushSubscriptionTarget) => Promise<void>;
  private readonly now: () => Date;
  private vapidConfigured = false;
  private vapidAttempted = false;

  constructor(deps: WebPushAdapterDeps = {}) {
    this.generateRequestDetails =
      deps.generateRequestDetails ??
      (defaultGenerateRequestDetails as unknown as GenerateRequestDetails);
    this.request = deps.request ?? ((url, init) => fetch(url, init));
    this.deleteSubscription =
      deps.deleteSubscription ??
      (async (target) => {
        await PushSubscription.deleteOne({ _id: target._id as never });
      });
    this.now = deps.now ?? (() => new Date());
  }

  isConfigured(): boolean {
    return Boolean(config.vapidPublicKey && config.vapidPrivateKey);
  }

  private configureVapid(): boolean {
    if (this.vapidAttempted) return this.vapidConfigured;
    this.vapidAttempted = true;
    if (!this.isConfigured()) {
      log.warn({}, 'VAPID keys not configured; Web Push delivery degraded');
      this.vapidConfigured = false;
      return false;
    }
    setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
    this.vapidConfigured = true;
    return true;
  }

  async send(event: NotificationEventEnvelope, subscription: PushSubscriptionTarget): Promise<DeliveryOutcome> {
    if (!this.configureVapid()) {
      return { status: 'SKIPPED', reason: DELIVERY_REASONS.webPushNotConfigured };
    }
    const p256dh = subscription.keys?.p256dh;
    const auth = subscription.keys?.auth;
    if (!subscription.endpoint || !p256dh || !auth) {
      await this.deleteSubscription(subscription);
      return { status: 'SKIPPED', reason: DELIVERY_REASONS.subscriptionGone };
    }

    const startedAt = Date.now();
    try {
      const now = this.now();
      const details = this.generateRequestDetails(
        { endpoint: subscription.endpoint, keys: { p256dh, auth } },
        buildPayload(event),
        {
          TTL: ttlSeconds(event, now),
          urgency: INTERACTIVE_CATEGORIES.has(event.category) ? 'high' : 'normal',
        },
      );
      const response = await this.request(details.endpoint, {
        method: details.method,
        headers: details.headers,
        body: details.body as unknown as BodyInit,
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });
      const durationMs = Date.now() - startedAt;
      if (response.ok) {
        await PushSubscription.updateOne(
          { _id: subscription._id as never },
          { $set: { lastUsedAt: this.now() } },
        ).catch((err: unknown) => log.warn({ err }, 'update push lastUsedAt failed'));
        return { status: 'DELIVERED', statusCode: response.status, durationMs };
      }
      if (response.status === 404 || response.status === 410) {
        await this.deleteSubscription(subscription);
        return { status: 'SKIPPED', reason: DELIVERY_REASONS.subscriptionGone, statusCode: response.status, durationMs };
      }
      return {
        status: 'FAILED',
        error: `WEB_PUSH_HTTP_${response.status}`,
        statusCode: response.status,
        durationMs,
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      const statusCode = (err as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await this.deleteSubscription(subscription);
        return { status: 'SKIPPED', reason: DELIVERY_REASONS.subscriptionGone, statusCode, durationMs };
      }
      return {
        status: 'FAILED',
        error: (err as Error)?.message || 'WEB_PUSH_SEND_FAILED',
        statusCode,
        durationMs,
      };
    }
  }
}

export const webPushChannelAdapter = new WebPushChannelAdapter();
