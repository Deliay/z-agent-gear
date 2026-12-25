import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { ImInboundEvent } from '../../models/im-inbound-event.js';
import type { IImAppConnection, ImPlatform } from '../../models/im-app-connection.js';
import { injectTraceparent } from '../../observability/trace.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  inboundDedupeHash,
  sanitizeInboundPayload,
  type NormalizedImInboundEvent,
} from './im-event-normalizer.js';
import { wechatContextService } from './im-wechat-context.js';
import { imHealthService } from './im-health-service.js';

const log = rootLogger.child({ component: 'im-webhook' });

export const IM_INBOUND_STREAM = 'im:inbound';
export const IM_INBOUND_CONSUMER_GROUP = 'im-inbound-workers';
export const IM_DEDUPE_TTL_SECONDS = 600;

export function inboundDedupeKey(platform: ImPlatform, connectionId: string, eventId: string): string {
  return `im:dedupe:${platform}:${connectionId}:${inboundDedupeHash(eventId)}`;
}

export interface ImInboundAcceptResult {
  duplicate: boolean;
  eventId: string | null;
  status?: string;
}

export class ImInboundService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  async accept(
    connection: IImAppConnection | Record<string, unknown>,
    event: NormalizedImInboundEvent,
    options: { imUserBindingId?: string | null; contextToken?: string | null; status?: 'PENDING' | 'DONE'; processed?: boolean } = {},
  ): Promise<ImInboundAcceptResult> {
    const connectionId = String((connection as { _id?: unknown })._id);
    const tenantId = String((connection as { tenantId?: unknown }).tenantId);
    const userId = String((connection as { userId?: unknown }).userId);
    const platform = event.platform;
    const dedupeKey = inboundDedupeKey(platform, connectionId, event.externalEventId);

    try {
      const claimed = await this.redisFactory().set(dedupeKey, '1', 'EX', IM_DEDUPE_TTL_SECONDS, 'NX');
      if (claimed !== 'OK') {
        return { duplicate: true, eventId: event.externalEventId };
      }
    } catch (err) {
      log.warn({ err, connectionId, platform }, 'im inbound dedupe cache unavailable; relying on unique index');
    }

    let created;
    try {
      created = await ImInboundEvent.create({
        userId,
        tenantId,
        appConnectionId: connectionId,
        imUserBindingId: options.imUserBindingId ?? null,
        platform,
        externalEventId: event.externalEventId,
        eventKind: event.eventKind,
        payload: sanitizeInboundPayload(event),
        status: options.status ?? 'PENDING',
        attempts: 0,
        nextRetryAt: new Date(),
        lastErrorCode: null,
        processedAt: options.processed || options.status === 'DONE' ? new Date() : null,
      });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        return { duplicate: true, eventId: event.externalEventId };
      }
      throw err;
    }

    if (event.contextToken && options.imUserBindingId) {
      await wechatContextService.set(options.imUserBindingId, event.contextToken);
    }
    if (platform === 'QQ' && event.externalUserId && (event.qqMsgId || event.messageId)) {
      try {
        await this.redisFactory().set(
          `im:qq:passive:${connectionId}:${event.externalUserId}`,
          JSON.stringify({ msgId: event.qqMsgId ?? event.messageId, seq: 0 }),
          'EX',
          300,
        );
      } catch {
        // best-effort passive window cache
      }
    }
    await imHealthService.markEvent(connectionId);
    await this.publishWakeup(String(created._id));
    return { duplicate: false, eventId: event.externalEventId, status: String(created.status) };
  }

  async recordActionCallback(
    connection: IImAppConnection | Record<string, unknown>,
    event: NormalizedImInboundEvent,
    resultCode: string,
  ): Promise<ImInboundAcceptResult> {
    const connectionId = String((connection as { _id?: unknown })._id);
    const tenantId = String((connection as { tenantId?: unknown }).tenantId);
    const userId = String((connection as { userId?: unknown }).userId);
    try {
      const created = await ImInboundEvent.create({
        userId,
        tenantId,
        appConnectionId: connectionId,
        platform: event.platform,
        externalEventId: event.externalEventId,
        eventKind: 'ACTION_CALLBACK',
        payload: { ...sanitizeInboundPayload(event), resultCode },
        status: 'DONE',
        attempts: 1,
        nextRetryAt: new Date(),
        lastErrorCode: resultCode === 'handled' ? null : resultCode,
        processedAt: new Date(),
      });
      return { duplicate: false, eventId: event.externalEventId, status: 'DONE' };
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        return { duplicate: true, eventId: event.externalEventId };
      }
      log.warn({ err, connectionId }, 'im action callback audit record failed');
      return { duplicate: false, eventId: event.externalEventId };
    }
  }

  private async publishWakeup(inboundEventId: string): Promise<void> {
    try {
      const meta = JSON.stringify(injectTraceparent({}));
      await this.redisFactory().xadd(
        IM_INBOUND_STREAM,
        '*',
        'inboundEventId',
        inboundEventId,
        '_meta',
        meta,
      );
    } catch (err) {
      log.warn({ err, inboundEventId }, 'im inbound stream wakeup failed; relying on tick scan');
    }
  }
}

export const imInboundService = new ImInboundService();
