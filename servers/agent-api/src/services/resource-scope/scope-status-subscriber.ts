import type Redis from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { resourceScopeService } from './service.js';

const log = rootLogger.child({ component: 'resource-scope-status-subscriber' });
const CHANNEL = 'scope:status';

type Payload = Record<string, unknown>;

function safeString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export class ScopeStatusSubscriber {
  private subscriber: Redis | null = null;

  /** 导出事件处理便于单测直接调用 */
  async handleMessage(raw: string): Promise<void> {
    let payload: Payload;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') return;
      payload = parsed as Payload;
    } catch {
      log.warn({ event: 'scope_status_invalid_json' }, 'invalid scope status event');
      return;
    }
    const eventName =
      safeString(payload.event) ?? safeString(payload.type) ?? safeString(payload.eventType) ?? '';
    const controllerId = safeString(payload.controllerId);
    const isAdopted =
      eventName === 'scope:adopted' ||
      eventName === 'adopted' ||
      (Array.isArray(payload.scopes) &&
        !safeString(payload.requestId) &&
        !safeString(payload.scopeId));
    if (isAdopted) {
      if (!controllerId) {
        log.warn({ event: 'scope_adopted_missing_controller' }, 'scope adopted event missing controllerId');
        return;
      }
      const scopes = Array.isArray(payload.scopes)
        ? (payload.scopes as Array<Record<string, unknown>>)
        : [];
      try {
        await resourceScopeService.onControllerAdopted(controllerId, scopes as never);
        log.info(
          { controllerId, scopeCount: scopes.length },
          'resource-scope-adopted-reconcile',
        );
      } catch (err) {
        log.error({ err, controllerId }, 'scope adopted reconcile failed');
      }
      return;
    }
    // 结果事件仅记录元数据日志（结果权威源仍是 scope:result:{requestId}）
    log.debug(
      {
        event: eventName || undefined,
        controllerId,
        scopeId: safeString(payload.scopeId),
        requestId: safeString(payload.requestId),
        success: typeof payload.success === 'boolean' ? payload.success : undefined,
        errorCode: safeString(payload.error),
      },
      'scope status event received',
    );
  }

  async start(): Promise<void> {
    if (this.subscriber) return;
    const subscriber = getRedisClient().duplicate();
    this.subscriber = subscriber;
    await subscriber.subscribe(CHANNEL).catch((err: unknown) => {
      log.error({ err, channel: CHANNEL }, 'failed to subscribe to scope status channel');
    });
    subscriber.on('message', (channel: string, message: string) => {
      if (channel !== CHANNEL) return;
      void this.handleMessage(message).catch((err: unknown) => {
        log.error({ err }, 'scope status message handler failed');
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.subscriber) return;
    const subscriber = this.subscriber;
    this.subscriber = null;
    try {
      await subscriber.unsubscribe(CHANNEL);
    } catch {
      // ignore
    }
    subscriber.disconnect();
  }
}

export const scopeStatusSubscriber = new ScopeStatusSubscriber();
