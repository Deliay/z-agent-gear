import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { IM_CONNECTION_STATUSES, type ImConnectionStatus } from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'im-gateway' });
export const IM_HEALTH_TTL_SECONDS = 120;

export interface ImHealthState {
  status: ImConnectionStatus;
  lastEventAt: string | null;
  lastErrorCode: string | null;
  updatedAt: string | null;
}

export function healthKey(connectionId: string): string {
  return `im:connection:health:${connectionId}`;
}

export class ImHealthService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  async set(
    connectionId: string,
    state: Partial<ImHealthState> & { status: ImConnectionStatus },
  ): Promise<void> {
    const payload: ImHealthState = {
      status: state.status,
      lastEventAt: state.lastEventAt ?? null,
      lastErrorCode: state.lastErrorCode ?? null,
      updatedAt: new Date().toISOString(),
    };
    try {
      await this.redisFactory().set(
        healthKey(connectionId),
        JSON.stringify(payload),
        'EX',
        IM_HEALTH_TTL_SECONDS,
      );
    } catch (err) {
      log.warn({ err, connectionId }, 'im health write failed');
    }
  }

  async get(connection: {
    _id?: unknown;
    id?: string;
    enabled?: boolean;
    deletedAt?: unknown;
    platform?: string;
  }): Promise<ImHealthState> {
    const connectionId = String(connection._id ?? connection.id ?? '');
    if (connection.enabled === false || connection.deletedAt) {
      return { status: 'DISABLED', lastEventAt: null, lastErrorCode: null, updatedAt: null };
    }
    try {
      const raw = await this.redisFactory().get(healthKey(connectionId));
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ImHealthState>;
        const status = IM_CONNECTION_STATUSES.includes(parsed.status as ImConnectionStatus)
          ? (parsed.status as ImConnectionStatus)
          : 'DISCONNECTED';
        return {
          status,
          lastEventAt: parsed.lastEventAt ?? null,
          lastErrorCode: parsed.lastErrorCode ?? null,
          updatedAt: parsed.updatedAt ?? null,
        };
      }
    } catch (err) {
      log.debug({ err, connectionId }, 'im health read failed; fallback');
    }
    if (connection.platform === 'WECHAT') {
      try {
        const active = await ImUserBinding.countDocuments({
          appConnectionId: connectionId,
          status: 'ACTIVE',
          platform: 'WECHAT',
        });
        return {
          status: active > 0 ? 'CONNECTED' : 'DISCONNECTED',
          lastEventAt: null,
          lastErrorCode: null,
          updatedAt: null,
        };
      } catch {
        return { status: 'DISCONNECTED', lastEventAt: null, lastErrorCode: null, updatedAt: null };
      }
    }
    return { status: 'DISCONNECTED', lastEventAt: null, lastErrorCode: null, updatedAt: null };
  }

  async markEvent(connectionId: string, errorCode: string | null = null): Promise<void> {
    const previous = await this.rawState(connectionId);
    await this.set(connectionId, {
      status: errorCode ? 'ERROR' : (previous?.status ?? 'CONNECTED'),
      lastEventAt: new Date().toISOString(),
      lastErrorCode: errorCode,
    });
  }

  private async rawState(connectionId: string): Promise<ImHealthState | null> {
    try {
      const raw = await this.redisFactory().get(healthKey(connectionId));
      return raw ? (JSON.parse(raw) as ImHealthState) : null;
    } catch {
      return null;
    }
  }
}

export const imHealthService = new ImHealthService();
