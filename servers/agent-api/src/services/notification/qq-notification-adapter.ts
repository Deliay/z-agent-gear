import type { Redis } from 'ioredis';
import type { NotificationChannelAdapter } from './channel-adapter.js';
import type { NotificationEventEnvelope, DeliveryOutcome } from './types.js';
import { DELIVERY_REASONS } from './types.js';
import { getRedisClient } from '../../middleware/redis.js';
import { decryptConnectionCredentials } from '../im/im-app-connection-service.js';
import { getImPlatformClient } from '../im/im-platform-registry.js';
import { prepareImAdapterMessage } from './im-adapter-support.js';
import { mapImPlatformSendResult } from './im-adapter-outcome.js';

export const QQ_ACTIVE_DAILY_QUOTA = 20;
export const QQ_PASSIVE_WINDOW_TTL_SECONDS = 300;

function qqDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10).replace(/-/g, '');
}

function nextUtcMidnightSeconds(now = new Date()): number {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return Math.max(60, Math.floor((next.getTime() - now.getTime()) / 1000));
}

export class QqNotificationAdapter implements NotificationChannelAdapter<Record<string, unknown>> {
  readonly channel = 'QQ' as const;

  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  async send(event: NotificationEventEnvelope, target: Record<string, unknown>): Promise<DeliveryOutcome> {
    const built = await prepareImAdapterMessage(event, target);
    if (!built.ok) return { status: 'SKIPPED' as const, reason: built.reason as never };
    const { prepared } = built;
    const credentials = decryptConnectionCredentials(prepared.connection as never);
    const connectionId = String(prepared.connection._id ?? target.appConnectionId ?? '');
    const client = getImPlatformClient('QQ');
    const chatKey = String(target.externalUserId ?? '');
    const redis = this.redisFactory();
    const passiveKey = `im:qq:passive:${connectionId}:${chatKey}`;

    let passive: { msgId?: string; seq?: number } | null = null;
    try {
      const raw = await redis.get(passiveKey);
      if (raw) passive = JSON.parse(raw) as { msgId?: string; seq?: number };
    } catch {
      passive = null;
    }

    const useButtons = prepared.interactiveButtons && prepared.actions.length > 0;
    const card = useButtons
      ? {
          buttons: prepared.actions.map((action) => ({
            label: action.label,
            data: JSON.stringify({ at: action.token }),
          })),
        }
      : null;
    const textValue = useButtons ? prepared.rendered.summary : prepared.textMessage;

    if (passive?.msgId) {
      passive.seq = (passive.seq ?? 0) + 1;
      try {
        await redis.set(
          passiveKey,
          JSON.stringify(passive),
          'EX',
          QQ_PASSIVE_WINDOW_TTL_SECONDS,
        );
      } catch {
        // ignore cache failure
      }
      const result = await client.sendMessage(prepared.connection as never, credentials, {
        externalUserId: chatKey,
        channelId: chatKey,
        text: textValue,
        card,
        replyToMessageId: passive.msgId,
        msgSeq: passive.seq,
        passive: true,
      });
      if (!result.ok && result.errorKind === 'passive_window_expired') {
        return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqPassiveWindowExpired };
      }
      return mapImPlatformSendResult(result);
    }

    // 被动窗口失效 → 主动消息（消耗每日配额）
    const quotaKey = `im:qq:quota:${connectionId}:${qqDateKey()}`;
    try {
      const currentRaw = await redis.get(quotaKey);
      const current = Number(currentRaw ?? 0);
      if (Number.isFinite(current) && current >= QQ_ACTIVE_DAILY_QUOTA) {
        return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqActiveQuotaExhausted };
      }
      const next = await redis.incr(quotaKey);
      await redis.expire(quotaKey, nextUtcMidnightSeconds());
      if (Number(next) > QQ_ACTIVE_DAILY_QUOTA) {
        return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqActiveQuotaExhausted };
      }
    } catch {
      return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqActiveQuotaExhausted };
    }
    const result = await client.sendMessage(prepared.connection as never, credentials, {
      externalUserId: chatKey,
      channelId: chatKey,
      text: textValue,
      card,
      active: true,
    });
    return mapImPlatformSendResult(result);
  }
}

export const qqNotificationAdapter = new QqNotificationAdapter();
