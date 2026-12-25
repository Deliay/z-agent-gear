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

export function wechatBindingHealthKey(bindingId: string): string {
  return `im:wechat:binding:health:${bindingId}`;
}

export class ImHealthService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  async set(
    connectionId: string,
    state: Partial<ImHealthState> & { status: ImConnectionStatus },
  ): Promise<void> {
    const key = healthKey(connectionId);
    const previous = await this.readState(key);
    const payload: ImHealthState = {
      status: state.status,
      lastEventAt:
        state.lastEventAt !== undefined ? state.lastEventAt : (previous?.lastEventAt ?? null),
      lastErrorCode:
        state.lastErrorCode !== undefined ? state.lastErrorCode : (previous?.lastErrorCode ?? null),
      updatedAt: new Date().toISOString(),
    };
    try {
      await this.redisFactory().set(key, JSON.stringify(payload), 'EX', IM_HEALTH_TTL_SECONDS);
    } catch (err) {
      log.warn({ err, connectionId }, 'im health write failed');
    }
  }

  /** 个人微信按 bindingId 写入独立 poller 健康状态（不覆盖同连接其它成员，且保留未提供字段） */
  async setWechatBinding(
    bindingId: string,
    state: Partial<ImHealthState> & { status: ImConnectionStatus },
  ): Promise<void> {
    const key = wechatBindingHealthKey(bindingId);
    const previous = await this.readState(key);
    const payload: ImHealthState = {
      status: state.status,
      lastEventAt:
        state.lastEventAt !== undefined ? state.lastEventAt : (previous?.lastEventAt ?? null),
      lastErrorCode:
        state.lastErrorCode !== undefined ? state.lastErrorCode : (previous?.lastErrorCode ?? null),
      updatedAt: new Date().toISOString(),
    };
    try {
      await this.redisFactory().set(key, JSON.stringify(payload), 'EX', IM_HEALTH_TTL_SECONDS);
    } catch (err) {
      log.warn({ err, bindingId }, 'im wechat binding health write failed');
    }
  }

  async clearWechatBinding(bindingId: string): Promise<void> {
    try {
      await this.redisFactory().del(wechatBindingHealthKey(bindingId));
    } catch {
      // best-effort
    }
  }

  private async readState(key: string): Promise<ImHealthState | null> {
    try {
      const raw = await this.redisFactory().get(key);
      if (!raw) return null;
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
    } catch {
      return null;
    }
  }

  private async aggregateWechat(connectionId: string): Promise<ImHealthState> {
    const bindings = await ImUserBinding.find({
      appConnectionId: connectionId,
      status: 'ACTIVE',
      platform: 'WECHAT',
    })
      .select('_id')
      .lean()
      .catch(() => [] as Array<{ _id?: unknown }>);
    if (bindings.length === 0) {
      return { status: 'DISABLED', lastEventAt: null, lastErrorCode: null, updatedAt: null };
    }
    const states: ImHealthState[] = [];
    for (const binding of bindings) {
      const state = await this.readState(wechatBindingHealthKey(String(binding._id)));
      if (state) states.push(state);
    }
    if (states.length === 0) {
      return { status: 'DISCONNECTED', lastEventAt: null, lastErrorCode: null, updatedAt: null };
    }
    const pick = (status: ImConnectionStatus) => states.some((s) => s.status === status);
    let status: ImConnectionStatus = 'DISCONNECTED';
    if (pick('CONNECTED')) status = 'CONNECTED';
    else if (pick('CONNECTING')) status = 'CONNECTING';
    else if (pick('ERROR')) status = 'ERROR';
    const sortedByUpdated = [...states]
      .filter((s) => s.updatedAt)
      .sort((a, b) => Date.parse(String(b.updatedAt)) - Date.parse(String(a.updatedAt)));
    const sortedByEvent = [...states]
      .filter((s) => s.lastEventAt)
      .sort((a, b) => Date.parse(String(b.lastEventAt)) - Date.parse(String(a.lastEventAt)));
    return {
      status,
      lastEventAt: sortedByEvent[0]?.lastEventAt ?? null,
      lastErrorCode: sortedByUpdated.find((s) => s.lastErrorCode)?.lastErrorCode ?? null,
      updatedAt: sortedByUpdated[0]?.updatedAt ?? null,
    };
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
    if (connection.platform === 'WECHAT') {
      try {
        return await this.aggregateWechat(connectionId);
      } catch (err) {
        log.debug({ err, connectionId }, 'im wechat health aggregate failed; fallback');
        return { status: 'DISCONNECTED', lastEventAt: null, lastErrorCode: null, updatedAt: null };
      }
    }
    const state = await this.readState(healthKey(connectionId));
    return (
      state ?? { status: 'DISCONNECTED', lastEventAt: null, lastErrorCode: null, updatedAt: null }
    );
  }

  async markEvent(connectionId: string, errorCode: string | null = null): Promise<void> {
    const previous = await this.readState(healthKey(connectionId));
    await this.set(connectionId, {
      status: errorCode ? 'ERROR' : (previous?.status ?? 'CONNECTED'),
      lastEventAt: new Date().toISOString(),
      lastErrorCode: errorCode,
    });
  }
}

export const imHealthService = new ImHealthService();
