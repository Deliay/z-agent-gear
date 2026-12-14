import { logger } from '../observability/logger.js';
import { getMcpReviewTimeoutMs, sessionReviewService } from './session-review-service.js';

const log = logger.child({ component: 'session-review-sweeper' });

export interface SessionReviewSweeperOptions {
  /** 扫描周期（ms）：`0` = 仅启动时扫一次 */
  intervalMs: number;
  /** 单轮候选上限 */
  batchSize?: number;
}

let timer: NodeJS.Timeout | null = null;
let running = false;
let activeOptions: Required<SessionReviewSweeperOptions> | null = null;

async function sweepOnce(): Promise<void> {
  if (running) {
    log.debug('review.sweep.skipped');
    return;
  }
  running = true;
  const startedAt = Date.now();
  try {
    const options = activeOptions;
    const cutoff = new Date(Date.now() - getMcpReviewTimeoutMs());
    const result = await sessionReviewService.sweepExpiredReviews({
      cutoff,
      limit: options?.batchSize ?? 200,
    });
    const fields = {
      scanned: result.scanned,
      cancelled: result.cancelled,
      durationMs: Date.now() - startedAt,
    };
    if (result.cancelled > 0) log.info(fields, 'review.sweep');
    else log.debug(fields, 'review.sweep');
  } catch (err) {
    log.warn({ err }, 'review.sweep.failed');
  } finally {
    running = false;
  }
}

/**
 * 启动后台兜底扫描：启动即执行一次，`intervalMs > 0` 时周期执行。
 * 定时器 `unref`，不阻塞进程退出；单飞防重入，异常仅告警并等待下一轮。
 */
export function startSessionReviewSweeper(options: SessionReviewSweeperOptions): void {
  stopSessionReviewSweeper();
  activeOptions = {
    intervalMs: options.intervalMs,
    batchSize: options.batchSize ?? 200,
  };
  log.info(
    { intervalMs: activeOptions.intervalMs, batchSize: activeOptions.batchSize },
    'session review sweeper started',
  );
  void sweepOnce();
  if (options.intervalMs > 0) {
    timer = setInterval(() => {
      void sweepOnce();
    }, options.intervalMs);
    timer.unref?.();
  }
}

export function stopSessionReviewSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** 测试辅助：停止定时器并清理在途状态。 */
export function resetSessionReviewSweeperForTest(): void {
  stopSessionReviewSweeper();
  running = false;
  activeOptions = null;
}
