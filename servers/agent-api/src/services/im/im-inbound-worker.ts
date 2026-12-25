import crypto from 'node:crypto';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { ImInboundEvent } from '../../models/im-inbound-event.js';
import { ImAppConnection } from '../../models/im-app-connection.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  IM_INBOUND_CONSUMER_GROUP,
  IM_INBOUND_STREAM,
  deleteImInboundSensitive,
  readImInboundSensitive,
} from './im-inbound-service.js';
import { IM_INTERNAL_REASONS } from './im-errors.js';

const log = rootLogger.child({ component: 'im-inbound-worker' });

export const IM_INBOUND_WORKER_TICK_MS = 30_000;
export const IM_INBOUND_BATCH_SIZE = 50;
// 认领租约显著大于 Bot 自动唤醒/处理超时（默认 180s），并配合处理中心跳续租
export const IM_INBOUND_CLAIM_LEASE_MS = 600_000;
export const IM_INBOUND_HEARTBEAT_MS = 15_000;
export const IM_INBOUND_MAX_ATTEMPTS = 4;
export const IM_INBOUND_RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 120_000] as const;

function isOwnedUpdate(result: { matchedCount?: number; modifiedCount?: number } | null | undefined): boolean {
  if (!result) return false;
  // 同毫秒续租可能 matched=1/modified=0；必须按 matchedCount 判定持有权
  return (result.matchedCount ?? result.modifiedCount ?? 0) > 0;
}

export interface ImMessageRouterPort {
  routeEvent(
    event: Record<string, unknown>,
    connection: Record<string, unknown>,
  ): Promise<{ status: 'DONE' | 'SKIPPED'; errorCode?: string | null }>;
}

export interface ImInboundWorkerDeps {
  redis?: () => Redis;
  router?: ImMessageRouterPort;
  now?: () => Date;
}

export class ImInboundWorker {
  readonly workerId = `im-inbound-${process.env.HOSTNAME ?? 'local'}-${process.pid}`;
  private readonly redisFactory: () => Redis;
  private readonly nowFn: () => Date;
  private consumer: Redis | null = null;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(private readonly deps: ImInboundWorkerDeps = {}) {
    this.redisFactory = deps.redis ?? (() => getRedisClient().duplicate());
    this.nowFn = deps.now ?? (() => new Date());
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.consumer = this.redisFactory();
    try {
      await this.consumer.xgroup(
        'CREATE',
        IM_INBOUND_STREAM,
        IM_INBOUND_CONSUMER_GROUP,
        '$',
        'MKSTREAM',
      );
    } catch (err) {
      if (!String((err as Error)?.message ?? '').includes('BUSYGROUP')) {
        log.warn({ err }, 'im inbound consumer group setup failed');
      }
    }
    this.loopPromise = this.consumeLoop();
    this.timer = setInterval(() => {
      void this.tick().catch((err: unknown) => log.error({ err }, 'im inbound worker tick failed'));
    }, IM_INBOUND_WORKER_TICK_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.consumer) {
      this.consumer.disconnect();
      this.consumer = null;
    }
    await this.loopPromise?.catch(() => undefined);
    this.loopPromise = null;
  }

  private async consumeLoop(): Promise<void> {
    while (this.running && this.consumer) {
      try {
        const result = (await this.consumer.xreadgroup(
          'GROUP',
          IM_INBOUND_CONSUMER_GROUP,
          this.workerId,
          'COUNT',
          String(IM_INBOUND_BATCH_SIZE),
          'BLOCK',
          '5000',
          'STREAMS',
          IM_INBOUND_STREAM,
          '>',
        )) as Array<[string, Array<[string, string[]]>]> | null;
        if (!result || result.length === 0) continue;
        const ids: string[] = [];
        for (const [, entries] of result) {
          for (const [id] of entries) ids.push(id);
        }
        if (ids.length === 0) continue;
        await this.processDue();
        if (ids.length > 0) {
          await this.consumer.xack(IM_INBOUND_STREAM, IM_INBOUND_CONSUMER_GROUP, ...ids);
        }
      } catch (err) {
        if (!this.running) break;
        log.warn({ err }, 'im inbound consume loop failed');
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  private async tick(): Promise<void> {
    await this.reclaimStale();
    await this.processDue();
  }

  private async reclaimStale(): Promise<void> {
    if (!this.consumer) return;
    try {
      const result = (await (this.consumer as unknown as {
        xautoclaim: (...args: unknown[]) => Promise<unknown>;
      }).xautoclaim(
        IM_INBOUND_STREAM,
        IM_INBOUND_CONSUMER_GROUP,
        this.workerId,
        60_000,
        '0-0',
        'COUNT',
        IM_INBOUND_BATCH_SIZE,
      )) as [string, Array<[string, string[]]>, unknown[]?];
      const ids = (result?.[1] ?? []).map(([id]) => id).filter(Boolean);
      if (ids.length > 0) {
        await this.consumer.xack(IM_INBOUND_STREAM, IM_INBOUND_CONSUMER_GROUP, ...ids);
      }
    } catch (err) {
      log.warn({ err }, 'im inbound XAUTOCLAIM failed');
    }
  }

  private getRedisClientForWorker(): Redis {
    return this.deps.redis ? this.deps.redis() : getRedisClient();
  }

  private claimFilter(event: Record<string, unknown>): Record<string, unknown> {
    return {
      _id: event._id,
      status: 'PROCESSING',
      claimedBy: event.claimedBy,
      claimedAt: event.claimedAt,
    };
  }

  private async claimOne(now: Date): Promise<Record<string, unknown> | null> {
    const leaseExpiry = new Date(now.getTime() - IM_INBOUND_CLAIM_LEASE_MS);
    const claimToken = `${this.workerId}:${crypto.randomBytes(8).toString('hex')}`;
    return (await ImInboundEvent.findOneAndUpdate(
      {
        nextRetryAt: { $lte: now },
        $or: [
          { status: 'PENDING' },
          { status: 'FAILED' },
          { status: 'PROCESSING', claimedAt: { $lte: leaseExpiry } },
        ],
      },
      { $set: { status: 'PROCESSING', claimedAt: now, claimedBy: claimToken } },
      { returnDocument: 'after', sort: { nextRetryAt: 1 } },
    ).lean()) as Record<string, unknown> | null;
  }

  /** 条件续租 claim：仅当前 claim token 持有者可延长 claimedAt；失败表示已被其它 Worker 重认领 */
  private async renewClaim(event: Record<string, unknown>, now: Date): Promise<boolean> {
    const updated = await ImInboundEvent.updateOne(
      this.claimFilter(event),
      { $set: { claimedAt: now } },
    );
    if (isOwnedUpdate(updated as { matchedCount?: number; modifiedCount?: number })) {
      event.claimedAt = now;
      return true;
    }
    return false;
  }

  async processDue(nowOverride?: Date): Promise<number> {
    let processed = 0;
    // 逐条认领并立即处理：每次认领/处理都取当前时钟；禁止复用 tick 起始 now 导致租约回填过期
    const useOverride = nowOverride !== undefined && !this.deps.now;
    for (let i = 0; i < IM_INBOUND_BATCH_SIZE; i += 1) {
      const claimNow = useOverride ? nowOverride : this.nowFn();
      const event = await this.claimOne(claimNow);
      if (!event) break;
      await this.processClaimedEvent(event);
      processed += 1;
    }
    return processed;
  }

  private async processClaimedEvent(event: Record<string, unknown>): Promise<void> {
    const eventId = String(event._id);
    let claimLost = false;
    let heartbeatPromise: Promise<void> | null = null;
    let heartbeat: NodeJS.Timeout | null = null;
    let heartbeatBusy = false;
    const heartbeatTick = async (): Promise<void> => {
      if (heartbeatBusy) return;
      heartbeatBusy = true;
      try {
        const ok = await this.renewClaim(event, this.nowFn());
        if (!ok) claimLost = true;
      } catch {
        claimLost = true;
      } finally {
        heartbeatBusy = false;
      }
    };
    const startHeartbeat = () => {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = setInterval(() => {
        // 串行化心跳续租：慢 Mongo 时不允许并发续租互相覆盖 claimedAt
        if (heartbeatBusy) return;
        heartbeatPromise = heartbeatTick();
      }, IM_INBOUND_HEARTBEAT_MS);
      heartbeat.unref?.();
    };
    const stopHeartbeat = async () => {
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      if (heartbeatPromise) {
        await heartbeatPromise.catch(() => undefined);
        heartbeatPromise = null;
      }
    };
    startHeartbeat();

    try {
      const connection = await ImAppConnection.findOne({
        _id: event.appConnectionId,
      }).lean();
      if (!connection || connection.deletedAt || !connection.enabled) {
        await stopHeartbeat();
        await this.markTerminal(event, 'SKIPPED', IM_INTERNAL_REASONS.IM_CONNECTION_DISABLED);
        return;
      }
      const sensitive = await readImInboundSensitive(eventId, () => this.getRedisClientForWorker());
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      if (payload.sensitiveSidecarRequired === true && !sensitive) {
        // 应有正文/动作载荷的 sidecar 缺失/淘汰：按可重试失败处理，禁止以空内容 DONE 丢失事件
        throw new Error(IM_INTERNAL_REASONS.IM_INBOUND_SENSITIVE_UNAVAILABLE);
      }
      if (claimLost) {
        log.warn({ inboundEventId: eventId }, 'im inbound claim lost before routing; skip side effects');
        return;
      }
      // 副作用前复核 claim 所有权（条件续租）；丢失则不执行路由/发送
      await stopHeartbeat();
      const stillOwned = await this.renewClaim(event, this.nowFn());
      if (!stillOwned) {
        log.warn({ inboundEventId: eventId }, 'im inbound claim lost before side effects');
        return;
      }
      // 路由/唤醒可能耗时超过租约：恢复心跳持续条件续租 claimedAt
      startHeartbeat();
      const router =
        this.deps.router ?? (await import('./im-message-router.js')).imMessageRouter;
      const outcome = await router.routeEvent(
        {
          ...payload,
          ...(sensitive ?? {}),
          _id: eventId,
          imUserBindingId: event.imUserBindingId,
        },
        connection as unknown as Record<string, unknown>,
      );
      await stopHeartbeat();
      if (claimLost) {
        log.warn({ inboundEventId: eventId }, 'im inbound claim lost during routing; skip terminal overwrite');
        return;
      }
      if (outcome.status === 'SKIPPED') {
        await this.markTerminal(event, 'SKIPPED', outcome.errorCode ?? null);
      } else {
        await this.markTerminal(event, 'DONE', null);
      }
    } catch (err) {
      await stopHeartbeat();
      const attempts = Number(event.attempts ?? 0) + 1;
      const code = this.sanitizeErrorCode(err);
      const errorNow = this.nowFn();
      if (attempts >= IM_INBOUND_MAX_ATTEMPTS) {
        const updated = await ImInboundEvent.updateOne(
          this.claimFilter(event),
          {
            $set: {
              status: 'DEAD_LETTER',
              attempts,
              lastErrorCode: code,
              processedAt: errorNow,
              claimedAt: null,
              claimedBy: null,
            },
          },
        );
        if (isOwnedUpdate(updated as { matchedCount?: number; modifiedCount?: number })) {
          await deleteImInboundSensitive(eventId, () => this.getRedisClientForWorker());
          log.error({ inboundEventId: eventId, attempts, errorCode: code }, 'im inbound dead-lettered');
        } else {
          log.warn({ inboundEventId: eventId }, 'im inbound claim lost before dead-letter update');
        }
      } else {
        const delay = IM_INBOUND_RETRY_DELAYS_MS[Math.min(attempts - 1, IM_INBOUND_RETRY_DELAYS_MS.length - 1)];
        const updated = await ImInboundEvent.updateOne(
          this.claimFilter(event),
          {
            $set: {
              status: 'FAILED',
              attempts,
              lastErrorCode: code,
              nextRetryAt: new Date(errorNow.getTime() + delay),
              claimedAt: null,
              claimedBy: null,
            },
          },
        );
        if (isOwnedUpdate(updated as { matchedCount?: number; modifiedCount?: number })) {
          log.warn({ inboundEventId: eventId, attempts, errorCode: code }, 'im inbound processing failed; retry scheduled');
        } else {
          log.warn({ inboundEventId: eventId }, 'im inbound claim lost before retry update');
        }
      }
    } finally {
      await stopHeartbeat();
    }
  }

  private sanitizeErrorCode(err: unknown): string {
    const message = err instanceof Error ? err.message : String(err);
    const known = Object.values(IM_INTERNAL_REASONS) as string[];
    if (known.includes(message)) return message;
    return 'IM_PROCESSING_FAILED';
  }

  private async markTerminal(
    event: Record<string, unknown>,
    status: 'DONE' | 'SKIPPED',
    errorCode: string | null,
  ): Promise<void> {
    const eventId = String(event._id);
    const terminalNow = this.nowFn();
    const updated = await ImInboundEvent.updateOne(
      this.claimFilter(event),
      {
        $set: {
          status,
          attempts: Number(event.attempts ?? 0) + 1,
          lastErrorCode: errorCode,
          processedAt: terminalNow,
          claimedAt: null,
          claimedBy: null,
        },
      },
    );
    if (isOwnedUpdate(updated as { matchedCount?: number; modifiedCount?: number })) {
      await deleteImInboundSensitive(eventId, () => this.getRedisClientForWorker());
    } else {
      log.warn({ inboundEventId: eventId, status }, 'im inbound claim lost before terminal update');
    }
  }

}

export const imInboundWorker = new ImInboundWorker();
