import { randomBytes } from 'node:crypto';
import type { Logger as PinoLogger } from 'pino';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { config } from '../config/index.js';
import type { CallbackOutboxRecord, CallbackOutboxRepository } from './callback-outbox-repository.js';
import { computeBackoffMs, truncateLastError } from './callback-delivery.js';
import type { AgentApiClient, TerminalStorageState } from './agent-api-client.js';
import type { AdminBillingClient } from './admin-billing-client.js';

/** claim 单批上限（与计划 §3.2.1 一致）。 */
export const CALLBACK_OUTBOX_CLAIM_LIMIT = 50;
/** 默认积压告警阈值（最老待投递年龄 > 120s）。 */
export const CALLBACK_BACKLOG_ALERT_THRESHOLD_MS = 120_000;

export interface CallbackOutboxRelayStats {
  claimed: number;
  delivered: number;
  failed: number;
  deadLettered: number;
  skipped: number;
  pendingCount: number;
  oldestAgeMs: number;
  deadLetterCount: number;
}

export interface CallbackOutboxDispatcherOptions {
  repository: CallbackOutboxRepository;
  agentApiClient: Pick<AgentApiClient, 'deliverReadyOnce' | 'deliverTerminalOnce'>;
  adminBillingClient: Pick<AdminBillingClient, 'deliverRevokeByHostOnce'>;
  logger?: ObservationLogger | Pick<PinoLogger, 'debug' | 'info' | 'warn' | 'error'>;
  intervalMs?: number;
  leaseMs?: number;
  maxAttempts?: number;
  backoffMaxMs?: number;
  now?: () => Date;
  random?: () => number;
  backlogAlertThresholdMs?: number;
  claimantId?: string;
}

const EMPTY_STATS: CallbackOutboxRelayStats = {
  claimed: 0,
  delivered: 0,
  failed: 0,
  deadLettered: 0,
  skipped: 0,
  pendingCount: 0,
  oldestAgeMs: 0,
  deadLetterCount: 0,
};

export class CallbackOutboxDispatcher {
  private readonly repository: CallbackOutboxRepository;
  private readonly agentApiClient: Pick<AgentApiClient, 'deliverReadyOnce' | 'deliverTerminalOnce'>;
  private readonly adminBillingClient: Pick<AdminBillingClient, 'deliverRevokeByHostOnce'>;
  private readonly logger: ObservationLogger;
  private readonly intervalMs: number;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;
  private readonly backoffMaxMs: number;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly backlogAlertThresholdMs: number;
  private readonly claimantId: string;

  private running = false;
  private started = false;
  private stopping = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(options: CallbackOutboxDispatcherOptions) {
    this.repository = options.repository;
    this.agentApiClient = options.agentApiClient;
    this.adminBillingClient = options.adminBillingClient;
    this.logger =
      options.logger ??
      (rootLogger.child({ component: 'callback-outbox-dispatcher' }) as unknown as ObservationLogger);
    this.intervalMs = options.intervalMs ?? config.callbackPollIntervalMs;
    this.leaseMs = options.leaseMs ?? config.callbackLeaseMs;
    this.maxAttempts = options.maxAttempts ?? config.callbackMaxAttempts;
    this.backoffMaxMs = options.backoffMaxMs ?? config.callbackBackoffMaxMs;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? Math.random;
    this.backlogAlertThresholdMs =
      options.backlogAlertThresholdMs ?? CALLBACK_BACKLOG_ALERT_THRESHOLD_MS;
    this.claimantId =
      options.claimantId ?? `cloud-controller:${process.pid}:${randomBytes(4).toString('hex')}`;
  }

  /** 单轮投递（供定时循环与单测直接调用；不抛出）。 */
  async relayOnce(): Promise<CallbackOutboxRelayStats> {
    if (this.running) return { ...EMPTY_STATS };
    this.running = true;
    try {
      const runNow = this.now();
      const records = await this.repository.claim(
        CALLBACK_OUTBOX_CLAIM_LIMIT,
        this.claimantId,
        this.leaseMs,
        runNow,
      );
      let delivered = 0;
      let failed = 0;
      let deadLettered = 0;
      let skipped = 0;

      for (const record of records) {
        const recordNow = this.now();
        try {
          const outcome = await this.processRecord(record, recordNow);
          if (outcome === 'delivered') delivered += 1;
          else if (outcome === 'failed') failed += 1;
          else if (outcome === 'dead-letter') deadLettered += 1;
          else if (outcome === 'skipped') skipped += 1;
        } catch (err) {
          // 单条异常隔离，不影响其他记录。
          this.logger.error(
            {
              event: 'process-record-failed',
              eventId: record.eventId,
              eventType: record.eventType,
              hostId: record.hostId,
              containerId: record.containerId,
              err,
            },
            'callback outbox record processing failed',
          );
        }
      }

      const stats = await this.repository.getStats(this.now());
      const result: CallbackOutboxRelayStats = {
        claimed: records.length,
        delivered,
        failed,
        deadLettered,
        skipped,
        pendingCount: stats.pendingCount,
        oldestAgeMs: stats.oldestAgeMs,
        deadLetterCount: stats.deadLetterCount,
      };
      if (records.length > 0) {
        this.logger.info(
          {
            event: 'relay-round',
            claimed: result.claimed,
            delivered: result.delivered,
            failed: result.failed,
            deadLettered: result.deadLettered,
            skipped: result.skipped,
            pendingCount: result.pendingCount,
            oldestAgeMs: result.oldestAgeMs,
            deadLetterCount: result.deadLetterCount,
          },
          'callback outbox relay round',
        );
      }
      if (result.oldestAgeMs > this.backlogAlertThresholdMs) {
        this.logger.warn(
          {
            event: 'backlog-alert',
            pendingCount: result.pendingCount,
            oldestAgeMs: result.oldestAgeMs,
            deadLetterCount: result.deadLetterCount,
          },
          'callback outbox backlog exceeded threshold',
        );
      }
      return result;
    } catch (err) {
      this.logger.error({ event: 'relay-tick-failed', err }, 'callback outbox relay tick failed');
      return { ...EMPTY_STATS };
    } finally {
      this.running = false;
    }
  }

  private async processRecord(
    record: CallbackOutboxRecord,
    now: Date,
  ): Promise<'delivered' | 'failed' | 'dead-letter' | 'skipped'> {
    // 顺序屏障仅约束 agent-api：同 (target,hostId) 存在更早未投递记录时释放认领并对齐重试时间。
    if (record.target === 'agent-api') {
      const earlier = await this.repository.findEarlierPending(
        'agent-api',
        record.hostId,
        record,
      );
      if (earlier) {
        const alignedAt = new Date(
          Math.max(earlier.nextAttemptAt.getTime(), now.getTime()),
        );
        await this.repository.releaseWithAlignment(
          record.eventId,
          alignedAt,
          this.claimantId,
        );
        this.logger.debug(
          {
            event: 'barrier-wait',
            eventId: record.eventId,
            eventType: record.eventType,
            hostId: record.hostId,
            earlierEventId: earlier.eventId,
            earlierEventType: earlier.eventType,
            nextAttemptAt: alignedAt.toISOString(),
          },
          'callback waits for earlier event on same host',
        );
        return 'skipped';
      }
    }

    let delivery: { ok: true } | { ok: false; retryable: boolean; status?: number; error: string };
    try {
      delivery = await this.deliver(record);
    } catch (err) {
      delivery = {
        ok: false,
        retryable: true,
        error: truncateLastError(
          err instanceof Error ? err.message : String(err),
        ),
      };
    }

    if (delivery.ok) {
      await this.repository.markDelivered(record.eventId, now);
      this.logger.debug(
        {
          event: 'delivered',
          eventId: record.eventId,
          eventType: record.eventType,
          hostId: record.hostId,
          containerId: record.containerId,
        },
        'callback delivered',
      );
      return 'delivered';
    }

    const attempts = record.attempts + 1;
    const dead = !delivery.retryable || attempts >= this.maxAttempts;
    const lastError = truncateLastError(delivery.error);
    if (dead) {
      await this.repository.markRetry(
        record.eventId,
        { attempts, nextAttemptAt: now, lastError, failed: true },
        now,
      );
      this.logger.error(
        {
          event: 'dead-letter',
          eventId: record.eventId,
          eventType: record.eventType,
          target: record.target,
          hostId: record.hostId,
          containerId: record.containerId,
          attempts,
          status: delivery.status ?? null,
          err: { message: lastError },
        },
        'callback dead-lettered',
      );
      return 'dead-letter';
    }

    const delayMs = computeBackoffMs(attempts, this.backoffMaxMs, this.random);
    const nextAttemptAt = new Date(now.getTime() + delayMs);
    await this.repository.markRetry(
      record.eventId,
      { attempts, nextAttemptAt, lastError, failed: false },
      now,
    );
    this.logger.warn(
      {
        event: 'deliver-failed',
        eventId: record.eventId,
        eventType: record.eventType,
        target: record.target,
        hostId: record.hostId,
        containerId: record.containerId,
        attempts,
        status: delivery.status ?? null,
        nextAttemptAt: nextAttemptAt.toISOString(),
        err: { message: lastError },
      },
      'callback delivery failed, will retry',
    );
    return 'failed';
  }

  private async deliver(
    record: CallbackOutboxRecord,
  ): Promise<{ ok: true } | { ok: false; retryable: boolean; status?: number; error: string }> {
    if (record.target === 'agent-api') {
      if (record.eventType === 'cloud-host.ready') {
        return this.agentApiClient.deliverReadyOnce(record.hostId);
      }
      if (record.eventType === 'cloud-host.terminal') {
        const payload = record.payload ?? {};
        const status = payload.status === 'failed' ? 'failed' : 'stopped';
        const reason = typeof payload.reason === 'string' ? payload.reason : undefined;
        const storage =
          payload.storage && typeof payload.storage === 'object'
            ? (payload.storage as TerminalStorageState)
            : null;
        return this.agentApiClient.deliverTerminalOnce(
          record.hostId,
          status,
          reason,
          storage,
        );
      }
      return { ok: false, retryable: false, error: `unsupported eventType: ${record.eventType}` };
    }
    if (record.target === 'admin-api') {
      if (record.eventType === 'billing.revoke-by-host') {
        const payload = record.payload ?? {};
        const cloudHostId =
          typeof payload.cloudHostId === 'string' && payload.cloudHostId
            ? payload.cloudHostId
            : record.hostId;
        return this.adminBillingClient.deliverRevokeByHostOnce(cloudHostId);
      }
      return { ok: false, retryable: false, error: `unsupported eventType: ${record.eventType}` };
    }
    return { ok: false, retryable: false, error: `unsupported target: ${String(record.target)}` };
  }

  /** 启动：立即异步跑首轮，随后按 intervalMs 周期调度（unref）。 */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopping = false;
    this.scheduleNext(0);
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.inFlight = this.runLoop();
    }, delayMs);
    this.timer.unref?.();
  }

  private async runLoop(): Promise<void> {
    try {
      await this.relayOnce();
    } finally {
      this.inFlight = null;
      if (!this.stopping) this.scheduleNext(this.intervalMs);
    }
  }

  /** 停机有界排空：停止调度并等待在途轮次（超时保留租约由后续实例认领）。 */
  async stop(timeoutMs: number = this.leaseMs): Promise<void> {
    this.stopping = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const pending = this.inFlight;
    if (pending) {
      await Promise.race([
        pending.catch(() => undefined),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.max(0, timeoutMs));
          timer.unref?.();
        }),
      ]);
    }
    this.started = false;
  }
}
