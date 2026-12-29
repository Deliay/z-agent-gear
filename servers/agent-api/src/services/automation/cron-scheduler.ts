import { config } from '../../config/index.js';
import { AutomationTrigger } from '../../models/automation-trigger.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { withSpan } from '../../observability/trace.js';
import { runWithWorkspace } from '../workspace-context.js';
import { nextCronRun } from './cron-schedule.js';
import { automationExecutor, type AutomationExecutor, type AutomationTriggerDocLike } from './executor.js';

export interface AutomationCronSchedulerDeps {
  executor?: Pick<AutomationExecutor, 'execute'>;
  now?: () => Date;
  pollIntervalMs?: number;
  graceMs?: number;
  batchSize?: number;
  concurrency?: number;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      await worker(items[index]!).catch(() => undefined);
    }
  });
  await Promise.all(workers);
}

/** 多副本安全 Cron 调度器：30s 扫描到期触发器，MongoDB 单文档原子 CAS 抢占 nextRunAt。 */
export class AutomationCronScheduler {
  private readonly executor: Pick<AutomationExecutor, 'execute'>;
  private readonly now: () => Date;
  private readonly pollIntervalMs: number;
  private readonly graceMs: number;
  private readonly batchSize: number;
  private readonly concurrency: number;
  private timer?: ReturnType<typeof setInterval>;
  private tickRunning = false;
  private readonly log = rootLogger.child({ component: 'automation-cron' });

  constructor(deps: AutomationCronSchedulerDeps = {}) {
    this.executor = deps.executor ?? automationExecutor;
    this.now = deps.now ?? (() => new Date());
    this.pollIntervalMs = deps.pollIntervalMs ?? config.automationCronPollIntervalMs;
    this.graceMs = deps.graceMs ?? config.automationCronMisfireGraceMs;
    this.batchSize = deps.batchSize ?? config.automationCronBatchSize;
    this.concurrency = deps.concurrency ?? config.automationCronConcurrency;
  }

  start(): void {
    if (this.timer) return;
    if (this.pollIntervalMs <= 0) {
      this.log.info({ pollIntervalMs: this.pollIntervalMs }, 'automation cron scheduler disabled');
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    this.log.info({ pollIntervalMs: this.pollIntervalMs }, 'automation cron scheduler started');
    void this.tick();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async tick(): Promise<void> {
    if (this.tickRunning) return;
    this.tickRunning = true;
    try {
      await runWithWorkspace(undefined, async () => {
        const now = this.now();
        const candidates = (await AutomationTrigger.find({
          kind: 'CRON',
          enabled: true,
          deletedAt: null,
          nextRunAt: { $lte: now },
        })
          .sort({ nextRunAt: 1 })
          .limit(this.batchSize)
          .lean()) as Array<Record<string, any>>;
        if (candidates.length === 0) return;
        this.log.debug({ candidates: candidates.length }, 'automation cron scan');
        await runWithConcurrency(candidates, this.concurrency, (candidate) =>
          this.processCandidate(candidate),
        );
      });
    } catch (err) {
      this.log.error({ err }, 'automation cron tick failed');
    } finally {
      this.tickRunning = false;
    }
  }

  private async processCandidate(candidate: Record<string, any>): Promise<void> {
    const triggerId = String(candidate._id);
    const scheduledAt = candidate.nextRunAt instanceof Date
      ? candidate.nextRunAt
      : candidate.nextRunAt
        ? new Date(candidate.nextRunAt)
        : null;
    if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) return;
    if (!candidate.cronExpr || !candidate.timezone) {
      this.log.warn({ triggerId }, 'automation cron candidate missing schedule, skip');
      return;
    }
    const now = this.now();
    let newNext: Date;
    try {
      newNext = nextCronRun(String(candidate.cronExpr), String(candidate.timezone), now);
    } catch (err) {
      this.log.error({ err, triggerId }, 'automation cron next run computation failed');
      return;
    }
    const claimed = (await AutomationTrigger.findOneAndUpdate(
      {
        _id: candidate._id,
        kind: 'CRON',
        enabled: true,
        deletedAt: null,
        nextRunAt: scheduledAt,
      },
      { $set: { nextRunAt: newNext } },
      { returnDocument: 'before' },
    ).lean()) as Record<string, any> | null;
    if (!claimed) return;

    const lateMs = now.getTime() - scheduledAt.getTime();
    if (lateMs > this.graceMs) {
      this.log.warn(
        {
          triggerId,
          scheduledAt: scheduledAt.toISOString(),
          lateMs,
          graceMs: this.graceMs,
        },
        'automation.cron.misfire_skipped',
      );
      return;
    }

    try {
      await withSpan(
        'automation.cron.execute',
        {
          'automation.trigger_id': triggerId,
          'automation.kind': 'CRON',
          'automation.target_kind': String(claimed.targetKind ?? ''),
        },
        async (span) => {
          const result = await this.executor.execute({
            trigger: claimed as unknown as AutomationTriggerDocLike,
            source: 'CRON',
            payload: {},
            headers: {},
            sourceSummary: `Cron 计划 ${scheduledAt.toISOString()}`,
            scheduledAt,
            previousLastTriggeredAt: claimed.lastTriggeredAt ?? null,
            now,
          });
          span.setAttribute('automation.run_status', result.status);
        },
      );
    } catch (err) {
      this.log.error({ err, triggerId }, 'automation cron execution failed');
    }
  }
}

export const automationCronScheduler = new AutomationCronScheduler();
