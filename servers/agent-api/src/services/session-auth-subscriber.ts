import type { Redis } from 'ioredis';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { sessionSSEService } from './session-sse.js';

/**
 * `session:auth` 通道（controller-api → agent-api，认证状态领域事件）。
 * 发布侧形态见 controller-api `services/acp-auth-service.ts`（同形接口 + 注释互指，不建共享包）。
 */
export const SESSION_AUTH_CHANNEL = 'session:auth';

const logger = rootLogger.child({ component: 'session-auth-subscriber' });

interface SessionAuthEventData {
  sessionId?: string;
  event?: 'auth:required' | 'auth:changed' | string;
  authRequired?: boolean;
  authMethods?: Array<Record<string, unknown>>;
  error?: string;
  _meta?: unknown;
}

/**
 * 订阅 `session:auth` → SSE 推送（D3：`broadcastXxx` 命名族，只推目标会话连接）。
 * 连接建立初态由 GraphQL `Session.authRequired/authMethods` 兜底（D14），本订阅只作增量推送。
 */
export class SessionAuthSubscriberService {
  private subscriber: Redis | null = null;

  start(): void {
    if (this.subscriber) return;

    const redis = getRedisClient();
    this.subscriber = redis.duplicate();

    this.subscriber.subscribe(SESSION_AUTH_CHANNEL, (err) => {
      if (err) {
        logger.error({ err, channel: SESSION_AUTH_CHANNEL }, 'failed to subscribe to session:auth channel');
        return;
      }
      logger.info({}, 'subscribed to session:auth channel');
    });

    this.subscriber.on('message', async (channel: string, message: string) => {
      if (channel !== SESSION_AUTH_CHANNEL) return;
      try {
        const data = JSON.parse(message) as SessionAuthEventData;
        await withSpan(
          `${SESSION_AUTH_CHANNEL} handle`,
          { 'messaging.destination.name': channel, sessionId: data.sessionId, event: data.event },
          async () => {
            this.handle(data);
          },
          { parent: extractTraceparent(data._meta) },
        );
      } catch (err) {
        logger.error({ err, channel }, 'error handling session:auth message');
      }
    });
  }

  private handle(data: SessionAuthEventData): void {
    if (!data.sessionId) {
      logger.warn({ event: data.event ?? null }, 'session:auth without sessionId, skip');
      return;
    }
    if (data.event === 'auth:required') {
      const authMethods = Array.isArray(data.authMethods) ? data.authMethods : [];
      sessionSSEService.broadcastAuthRequired(data.sessionId, authMethods);
      return;
    }
    if (data.event === 'auth:changed') {
      sessionSSEService.broadcastAuthChanged(
        data.sessionId,
        data.authRequired === true,
        typeof data.error === 'string' && data.error.length > 0 ? data.error : undefined,
      );
      return;
    }
    logger.warn({ event: data.event ?? null, sessionId: data.sessionId }, 'session:auth with unknown event, skip');
  }

  stop(): void {
    if (this.subscriber) {
      this.subscriber.unsubscribe();
      this.subscriber.quit();
      this.subscriber = null;
    }
  }
}

export const sessionAuthSubscriberService = new SessionAuthSubscriberService();
