import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { NotificationOutbox } from '../../models/notification-outbox.js';
import { PushSubscription } from '../../models/push-subscription.js';
import { WebhookEndpoint } from '../../models/webhook-endpoint.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { ImAppConnection } from '../../models/im-app-connection.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { withSpan } from '../../observability/trace.js';
import { notificationOutboxService, type OutboxDoc, type NotificationDispatchDeps } from './outbox-service.js';
import { notificationPreferencesService } from './preferences-service.js';
import { presenceService } from './presence-service.js';
import { webPushChannelAdapter } from './web-push-adapter.js';
import { webhookChannelAdapter } from './webhook-adapter.js';
import { sendImNotification } from './im-notification-adapter.js';
import {
  NOTIFICATION_CONSUMER_GROUP,
  NOTIFICATION_DISPATCH_STREAM,
  WORKER_BATCH_SIZE,
  WORKER_TICK_INTERVAL_MS,
} from './types.js';

const log = rootLogger.child({ component: 'notification-worker' });

type StreamReadResult = Array<[string, Array<[string, string[]]>]> | null;

export interface NotificationWorkerDeps {
  redis?: () => Redis;
  processDue?: (now?: Date) => Promise<number>;
  buildDispatchDeps?: (outbox: OutboxDoc) => Promise<NotificationDispatchDeps>;
}

/**
 * 通知投递 Worker。
 *
 * - `XGROUP CREATE ... MKSTREAM` 幂等（忽略 BUSYGROUP）→ `XREADGROUP COUNT 50 BLOCK 5000`；
 * - 消息仅作唤醒：真正的到期扫描以 Mongo `{status:'PENDING', nextRetryAt<=now}` 为事实源；
 * - 30s tick 兜底（Stream 丢失 / 积压不丢投递）；
 * - `XAUTOCLAIM` 回收 idle > 60s 的 pending 消息（多副本崩溃恢复）；
 * - 认领租约（`claimDue`）保证同一事件单同一时刻只被一个 Worker 处理。
 */
export class NotificationWorker {
  readonly workerId = `worker-${process.env.HOSTNAME ?? 'local'}-${process.pid}`;

  private readonly redisFactory: () => Redis;
  private consumer: Redis | null = null;
  private running = false;
  private loopPromise: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: NotificationWorkerDeps = {}) {
    this.redisFactory = deps.redis ?? (() => getRedisClient().duplicate());
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.consumer = this.redisFactory();
    await this.ensureGroup();
    this.loopPromise = this.consumeLoop();
    this.timer = setInterval(() => {
      void this.tick().catch((err: unknown) => {
        log.error({ err }, 'notification worker tick failed');
      });
    }, WORKER_TICK_INTERVAL_MS);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    await this.reclaimStale();
    await this.processDue();
  }

  /** 回收 idle > 60s 的 pending 消息（多副本崩溃恢复）；仅 ACK，处理以 Mongo 事实源为准 */
  private async reclaimStale(): Promise<void> {
    if (!this.consumer) return;
    try {
      const result = (await (this.consumer as unknown as {
        xautoclaim: (...args: unknown[]) => Promise<unknown>;
      }).xautoclaim(
        NOTIFICATION_DISPATCH_STREAM,
        NOTIFICATION_CONSUMER_GROUP,
        this.workerId,
        60_000,
        '0-0',
        'COUNT',
        WORKER_BATCH_SIZE,
      )) as [string, Array<[string, string[]]>, unknown[]?];
      const entries = result?.[1] ?? [];
      const ids = entries.map(([id]) => id).filter(Boolean);
      if (ids.length > 0) {
        await this.consumer.xack(NOTIFICATION_DISPATCH_STREAM, NOTIFICATION_CONSUMER_GROUP, ...ids);
        log.debug({ reclaimed: ids.length }, 'notification dispatch pending messages reclaimed');
      }
    } catch (err) {
      log.warn({ err }, 'notification dispatch XAUTOCLAIM failed');
    }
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

  private async ensureGroup(): Promise<void> {
    try {
      await this.consumer!.xgroup('CREATE', NOTIFICATION_DISPATCH_STREAM, NOTIFICATION_CONSUMER_GROUP, '$', 'MKSTREAM');
    } catch (err) {
      if (!String((err as Error)?.message ?? '').includes('BUSYGROUP')) {
        throw err;
      }
    }
  }

  private async consumeLoop(): Promise<void> {
    while (this.running) {
      try {
        const result = (await this.consumer!.xreadgroup(
          'GROUP',
          NOTIFICATION_CONSUMER_GROUP,
          this.workerId,
          'COUNT',
          WORKER_BATCH_SIZE,
          'BLOCK',
          5_000,
          'STREAMS',
          NOTIFICATION_DISPATCH_STREAM,
          '>',
        )) as StreamReadResult;

        if (!result || result.length === 0) continue;
        let messageCount = 0;
        const ids: string[] = [];
        for (const [, entries] of result) {
          for (const [id] of entries) {
            ids.push(id);
            messageCount += 1;
          }
        }
        if (messageCount === 0) continue;

        await withSpan(
          `${NOTIFICATION_DISPATCH_STREAM} batch`,
          { 'messaging.destination.name': NOTIFICATION_DISPATCH_STREAM, 'messaging.batch.message_count': messageCount },
          async () => {
            await this.processDue();
          },
        );

        if (ids.length > 0) {
          await this.consumer!.xack(NOTIFICATION_DISPATCH_STREAM, NOTIFICATION_CONSUMER_GROUP, ...ids);
        }
      } catch (err) {
        if (!this.running) break;
        log.error({ err }, 'notification worker consume failed');
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  /** 回收长时间未 ACK 的僵尸消息并处理到期事件单（tick 与测试复用） */
  async processDue(now: Date = new Date()): Promise<number> {
    const claimed = await notificationOutboxService.claimDue(now, WORKER_BATCH_SIZE, this.workerId);
    let processed = 0;
    for (const outbox of claimed) {
      try {
        const deps = await (this.deps.buildDispatchDeps ?? this.buildDispatchDeps.bind(this))(outbox);
        await notificationOutboxService.processOutbox(outbox, { ...deps, now });
        processed += 1;
      } catch (err) {
        log.error({ err, eventId: outbox.payload?.eventId }, 'process notification outbox failed');
        // 释放租约，交给下一轮重试（持久化失败不阻断其它事件单）
        await NotificationOutbox.updateOne(
          { _id: outbox._id as never },
          { $set: { claimedAt: null, claimedBy: null } },
        ).catch(() => undefined);
      }
    }
    return processed;
  }

  /** 构造事件单的派发上下文（偏好按 outbox.tenantId 显式读取，无 ALS 上下文） */
  async buildDispatchDeps(outbox: OutboxDoc): Promise<NotificationDispatchDeps> {
    const userId = String(outbox.userId);
    const tenantId = String(outbox.tenantId);
    const preferences = await notificationPreferencesService.get(userId, tenantId);

    const subscriptions = (await PushSubscription.find({ userId, tenantId }).lean()) as Array<
      Record<string, unknown>
    >;

    const webhookFilter: Record<string, unknown> = {
      enabled: true,
      tenantId,
      $or: [
        { scope: 'USER', userId, tenantId },
        ...(outbox.workspaceId
          ? [{ scope: 'WORKSPACE', workspaceId: outbox.workspaceId }]
          : []),
      ],
    };
    const webhooks = (await WebhookEndpoint.find(webhookFilter).lean()) as Array<
      Record<string, unknown>
    >;

    const webActive = await presenceService.isWebActive(userId);

    // IM 目标：同租户同用户 ACTIVE 绑定 + 对应连接（含停用/软删状态，供 resolveTarget 区分原因）
    const imBindingRows = (await ImUserBinding.find({
      tenantId,
      userId,
      status: 'ACTIVE',
    }).lean()) as Array<Record<string, unknown>>;
    const connectionIds = [...new Set(imBindingRows.map((b) => String(b.appConnectionId)))];
    const connectionRows = connectionIds.length
      ? ((await ImAppConnection.find({ _id: { $in: connectionIds }, tenantId }).lean()) as Array<
          Record<string, unknown>
        >)
      : [];
    const connectionById = new Map<string, Record<string, unknown>>(
      connectionRows.map((connection) => [String(connection._id), connection]),
    );
    const imBindings = imBindingRows.map((binding) => ({
      ...binding,
      connection: connectionById.get(String(binding.appConnectionId)) ?? null,
    }));

    return {
      preferences,
      subscriptions,
      webhooks,
      imBindings,
      connectionById,
      webActive,
      sendPush: (event, subscription) =>
        webPushChannelAdapter.send(event, {
          _id: subscription._id,
          endpoint: subscription.endpoint as string,
          keys: subscription.keys as { p256dh?: string; auth?: string },
        }),
      sendWebhook: (event, endpoint) =>
        webhookChannelAdapter.send(event, {
          _id: endpoint._id,
          url: endpoint.url as string,
          secretEncrypted: endpoint.secretEncrypted as never,
        }),
      sendIm: (event, target) => sendImNotification(event, target as Record<string, unknown>),
    };
  }
}

export const notificationWorker = new NotificationWorker();
