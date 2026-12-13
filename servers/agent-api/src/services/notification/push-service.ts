import { config } from '../../config/index.js';
import { PushSubscription } from '../../models/push-subscription.js';
import { getWorkspaceContext, userOwnedFilter } from '../workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { pushSubscriptionInvalid } from './errors.js';
import { webPushChannelAdapter } from './web-push-adapter.js';
import type { NotificationEventEnvelope } from './types.js';

const log = rootLogger.child({ component: 'notification-push' });

export interface RegisterPushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime?: string | null;
}

export interface PushSubscriptionInfoView {
  id: string;
  userAgent: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PushStatusView {
  enabled: boolean;
  vapidPublicKey: string | null;
  subscriptions: PushSubscriptionInfoView[];
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function validateSubscription(input: RegisterPushSubscriptionInput): void {
  if (!input?.endpoint || !input.keys?.p256dh || !input.keys?.auth) {
    throw pushSubscriptionInvalid('endpoint and keys are required');
  }
  try {
    const url = new URL(input.endpoint);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol');
  } catch {
    throw pushSubscriptionInvalid('endpoint must be an http(s) URL');
  }
}

function mapSubscription(doc: Record<string, unknown>): PushSubscriptionInfoView {
  return {
    id: String(doc._id),
    userAgent: typeof doc.userAgent === 'string' ? doc.userAgent : null,
    createdAt: toIso(doc.createdAt) ?? new Date(0).toISOString(),
    lastUsedAt: toIso(doc.lastUsedAt),
  };
}

/**
 * Web Push 订阅服务。
 *
 * `endpoint` 全局唯一 + **按 endpoint upsert 归属迁移**（跨账号切换不撞 E11000，PR #738 评审项 5）：
 * 同一浏览器端点仅属于当前登录并显式开启推送的用户；原用户注销因 `{endpoint,userId}` 不匹配 no-op。
 */
export class PushSubscriptionService {
  private resolveTenantId(userId: string): string {
    return getWorkspaceContext()?.tenantId ?? userId;
  }

  async register(
    userId: string,
    input: RegisterPushSubscriptionInput,
    userAgent?: string | null,
  ): Promise<PushSubscriptionInfoView> {
    validateSubscription(input);
    const tenantId = this.resolveTenantId(userId);
    const existing = await PushSubscription.findOne({ endpoint: input.endpoint }).lean();
    if (existing && String((existing as { userId?: unknown }).userId) !== String(userId)) {
      log.warn(
        { endpoint: input.endpoint.slice(0, 64), previousUserId: String((existing as { userId?: unknown }).userId), userId },
        'push subscription ownership migrated to current user',
      );
    }

    const expiration = input.expirationTime ? new Date(input.expirationTime) : null;
    const doc = await PushSubscription.findOneAndUpdate(
      { endpoint: input.endpoint },
      {
        $set: {
          userId,
          tenantId,
          keys: { p256dh: input.keys.p256dh, auth: input.keys.auth },
          expirationTime: expiration && !Number.isNaN(expiration.getTime()) ? expiration : null,
          userAgent: userAgent ?? null,
        },
        $setOnInsert: { lastUsedAt: null },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).lean();
    return mapSubscription(doc as Record<string, unknown>);
  }

  async unregister(userId: string, endpoint: string): Promise<boolean> {
    if (!endpoint) return false;
    const result = await PushSubscription.deleteOne({ endpoint, ...userOwnedFilter(userId) });
    if ((result.deletedCount ?? 0) > 0) return true;
    // 归属不匹配 no-op：端点仍归属他人（不泄露归属，但调用语义保持成功）
    return (await PushSubscription.countDocuments({ endpoint })) > 0;
  }

  async list(userId: string): Promise<PushSubscriptionInfoView[]> {
    const docs = await PushSubscription.find({ ...userOwnedFilter(userId) })
      .sort({ createdAt: -1 })
      .lean();
    return (docs as Record<string, unknown>[]).map(mapSubscription);
  }

  async status(userId: string): Promise<PushStatusView> {
    const subscriptions = await this.list(userId);
    const vapidReady = Boolean(config.vapidPublicKey && config.vapidPrivateKey);
    return {
      enabled: subscriptions.length > 0,
      vapidPublicKey: vapidReady ? config.vapidPublicKey : null,
      subscriptions,
    };
  }

  /** 向本人全部有效订阅发送测试推送（失败不影响返回，汇总是否至少成功一条） */
  async sendTest(userId: string): Promise<boolean> {
    const docs = (await PushSubscription.find({ ...userOwnedFilter(userId) }).lean()) as Record<
      string,
      unknown
    >[];
    if (docs.length === 0) return false;
    const now = new Date();
    const event: NotificationEventEnvelope = {
      eventId: `test:${userId}:${now.getTime()}`,
      eventType: 'todo.created',
      category: 'SESSION_COMPLETED',
      occurredAt: now.toISOString(),
      tenantId: this.resolveTenantId(userId),
      workspaceId: null,
      userId,
      title: '测试通知',
      summary: '这是一条来自 ZeroAsh Agent Gear 的测试推送',
      deepLink: `${config.frontendUrl.replace(/\/+$/, '')}/settings`,
      data: { sessionId: null, todoId: null, interactionId: null, reviewId: null },
    };
    let delivered = false;
    for (const doc of docs) {
      const outcome = await webPushChannelAdapter.send(event, {
        _id: doc._id,
        endpoint: doc.endpoint as string,
        keys: doc.keys as { p256dh?: string; auth?: string },
      });
      delivered = delivered || outcome.status === 'DELIVERED';
    }
    return delivered;
  }
}

export const pushSubscriptionService = new PushSubscriptionService();
