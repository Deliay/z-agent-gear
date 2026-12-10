import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  NOTIFICATION_PRESENCE_KEY_PREFIX,
  NOTIFICATION_SSE_KEY_PREFIX,
  PRESENCE_TTL_SECONDS,
} from './types.js';

const log = rootLogger.child({ component: 'notification-outbox' });

export function presenceKey(userId: string): string {
  return `${NOTIFICATION_PRESENCE_KEY_PREFIX}:${userId}`;
}

export function sseKey(userId: string): string {
  return `${NOTIFICATION_SSE_KEY_PREFIX}:${userId}`;
}

/**
 * 在线活跃 / SSE 活跃（双 Redis 键，跨副本无状态一致）。
 *
 * - `notification:sse:{userId}`：由 `session-sse` 用户级连接建立时 SET，30s 心跳续约，
 *   最后一个连接断开 DEL——**替代本进程 `userConnections` 内存表**作为抑制判定输入；
 * - `notification:presence:{userId}`：仅由前端 `touchNotificationActivity` 写入；
 * - `isWebActive` 只读 Redis（两键 EXISTS 同时为 1），绝不读本进程连接表。
 */
export class PresenceService {
  async markSseActive(userId: string): Promise<void> {
    try {
      await getRedisClient().set(sseKey(userId), 'v', 'EX', PRESENCE_TTL_SECONDS);
    } catch (err) {
      log.warn({ err, userId }, 'mark SSE active failed');
    }
  }

  async renewSse(userId: string): Promise<void> {
    await this.markSseActive(userId);
  }

  async clearSse(userId: string): Promise<void> {
    try {
      await getRedisClient().del(sseKey(userId));
    } catch (err) {
      log.warn({ err, userId }, 'clear SSE active failed');
    }
  }

  async touchActivity(userId: string, visible: boolean): Promise<void> {
    try {
      if (visible) {
        await getRedisClient().set(presenceKey(userId), 'v', 'EX', PRESENCE_TTL_SECONDS);
      } else {
        await getRedisClient().del(presenceKey(userId));
      }
    } catch (err) {
      log.warn({ err, userId, visible }, 'touch notification activity failed');
    }
  }

  async isWebActive(userId: string): Promise<boolean> {
    try {
      const [presence, sse] = await Promise.all([
        getRedisClient().exists(presenceKey(userId)),
        getRedisClient().exists(sseKey(userId)),
      ]);
      return presence === 1 && sse === 1;
    } catch (err) {
      // Redis 异常视为离席：宁可多推一次，也不静默漏推
      log.warn({ err, userId }, 'read notification presence failed');
      return false;
    }
  }
}

export const presenceService = new PresenceService();
