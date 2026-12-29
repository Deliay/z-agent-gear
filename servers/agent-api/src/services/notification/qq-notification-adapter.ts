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
export const QQ_QUOTA_TIME_ZONE = 'Asia/Shanghai';

const RESERVE_QUOTA_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current >= tonumber(ARGV[1]) then return -1 end
local nextValue = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], ARGV[2])
return nextValue
`;
const RELEASE_QUOTA_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current <= 0 then return 0 end
return redis.call('DECR', KEYS[1])
`;

export function qqQuotaDateKey(now = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: QQ_QUOTA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}${get('month')}${get('day')}`;
}

/** 北京时间（UTC+8）次日零点剩余秒数，平台配额按自然日重置 */
export function nextQqQuotaResetSeconds(now = new Date()): number {
  const shifted = new Date(now.getTime() + 8 * 3600 * 1000);
  const nextMidnightShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() + 1,
    0,
    0,
    0,
  );
  const nextMidnightUtcMs = nextMidnightShifted - 8 * 3600 * 1000;
  return Math.max(60, Math.floor((nextMidnightUtcMs - now.getTime()) / 1000));
}

export class QqNotificationAdapter implements NotificationChannelAdapter<Record<string, unknown>> {
  readonly channel = 'QQ' as const;

  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  async send(event: NotificationEventEnvelope, target: Record<string, unknown>): Promise<DeliveryOutcome> {
    const built = await prepareImAdapterMessage(event, target);
    if (!built.ok) return { status: 'SKIPPED', reason: built.reason as never };
    const { prepared } = built;
    const credentials = decryptConnectionCredentials(prepared.connection as never);
    const connectionId = String(prepared.connection._id ?? target.appConnectionId ?? '');
    const client = getImPlatformClient('QQ');
    const chatKey = String(target.externalUserId ?? '');
    const redis = this.redisFactory();
    const passiveKey = `im:qq:passive:${connectionId}:${chatKey}`;
    const quotaKey = `im:qq:quota:${connectionId}:${qqQuotaDateKey()}`;

    const useButtons =
      prepared.interactiveButtons &&
      prepared.actions.length > 0 &&
      prepared.actions.length <= 5 &&
      prepared.actions.every((action) => JSON.stringify({ at: action.token }).length <= 1000);
    const card = useButtons
      ? {
          buttons: prepared.actions.map((action) => ({
            label: action.label,
            data: JSON.stringify({ at: action.token }),
          })),
        }
      : null;
    // 无论是否带按钮，文本必须保留标题/摘要/深链/短码，避免启用按钮时丢失深链与短码降级
    const textValue = prepared.textMessage;

    let passive: { msgId?: string; seq?: number } | null = null;
    try {
      const raw = await redis.get(passiveKey);
      if (raw) passive = JSON.parse(raw) as { msgId?: string; seq?: number };
    } catch {
      passive = null;
    }

    if (passive?.msgId) {
      passive.seq = (passive.seq ?? 0) + 1;
      try {
        await redis.set(passiveKey, JSON.stringify(passive), 'EX', QQ_PASSIVE_WINDOW_TTL_SECONDS);
      } catch {
        // ignore cache failure
      }
      const result = await client.sendMessage(prepared.connection as never, credentials, {
        externalUserId: chatKey,
        text: textValue,
        card,
        replyToMessageId: passive.msgId,
        msgSeq: passive.seq,
        passive: true,
      });
      if (result.ok) return mapImPlatformSendResult(result);
      if (result.errorKind !== 'passive_window_expired') {
        return mapImPlatformSendResult(result);
      }
      // 被动窗口失效 → 按提案 §5.4 尝试主动消息并消耗每日配额
    }

    // 主动消息：Lua 原子检查配额 + 递增（避免 GET+INCR 竞态）
    try {
      const reserved = Number(
        await redis.eval(
          RESERVE_QUOTA_LUA,
          1,
          quotaKey,
          String(QQ_ACTIVE_DAILY_QUOTA),
          String(nextQqQuotaResetSeconds()),
        ),
      );
      if (reserved < 0) {
        return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqActiveQuotaExhausted };
      }
    } catch {
      return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqActiveQuotaExhausted };
    }

    const result = await client.sendMessage(prepared.connection as never, credentials, {
      externalUserId: chatKey,
      text: textValue,
      card,
      active: true,
    });
    const outcome = mapImPlatformSendResult(result);
    if (outcome.status !== 'DELIVERED') {
      // 瞬时失败/明确拒绝不消耗配额：回滚计数（仅扣减本次预占）
      try {
        await redis.eval(RELEASE_QUOTA_LUA, 1, quotaKey);
      } catch {
        // ignore rollback failure
      }
    }
    return outcome;
  }
}

export const qqNotificationAdapter = new QqNotificationAdapter();
