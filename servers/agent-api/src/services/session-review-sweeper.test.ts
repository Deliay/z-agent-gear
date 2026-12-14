import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./session-review-service.js', () => ({
  getMcpReviewTimeoutMs: vi.fn(() => 30_000),
  sessionReviewService: {
    sweepExpiredReviews: vi.fn(),
  },
}));

import {
  resetSessionReviewSweeperForTest,
  startSessionReviewSweeper,
  stopSessionReviewSweeper,
} from './session-review-sweeper.js';
import { getMcpReviewTimeoutMs, sessionReviewService } from './session-review-service.js';

/**
 * T-RLH31~32：后台扫描调度（启动即扫 / interval=0 不周期 / 正数周期 / 单飞 / 异常 / stop）。
 * 只验证调度行为，状态机由 SessionReviewService 单测覆盖。
 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('session-review-sweeper（T-RLH31~32）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSessionReviewSweeperForTest();
    vi.mocked(getMcpReviewTimeoutMs).mockReturnValue(30_000);
    vi.mocked(sessionReviewService.sweepExpiredReviews).mockResolvedValue({
      scanned: 0,
      cancelled: 0,
    });
  });

  afterEach(() => {
    resetSessionReviewSweeperForTest();
    vi.useRealTimers();
  });

  it('T-RLH31 启动立即扫一次；intervalMs=0 不再周期', async () => {
    vi.useFakeTimers();
    startSessionReviewSweeper({ intervalMs: 0, batchSize: 50 });
    await vi.advanceTimersByTimeAsync(0);

    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(1);
    const call = vi.mocked(sessionReviewService.sweepExpiredReviews).mock.calls[0][0];
    expect(call.limit).toBe(50);
    expect(call.cutoff.getTime()).toBe(Date.now() - 30_000);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(1);
  });

  it('T-RLH31 正数周期触发；stop 清理定时器', async () => {
    vi.useFakeTimers();
    startSessionReviewSweeper({ intervalMs: 1_000, batchSize: 200 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(2);

    stopSessionReviewSweeper();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(2);
  });

  it('T-RLH32 单飞：重叠 tick 跳过，不并发扫描', async () => {
    vi.useFakeTimers();
    let release: (value: { scanned: number; cancelled: number }) => void = () => undefined;
    vi.mocked(sessionReviewService.sweepExpiredReviews).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    startSessionReviewSweeper({ intervalMs: 100, batchSize: 200 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(1);

    // 第一轮尚未完成时再触发两轮 → 均被单飞跳过
    await vi.advanceTimersByTimeAsync(200);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(1);

    release({ scanned: 1, cancelled: 0 });
    await vi.advanceTimersByTimeAsync(100);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(2);
  });

  it('T-RLH32 异常只告警不抛出，下一轮继续', async () => {
    vi.useFakeTimers();
    vi.mocked(sessionReviewService.sweepExpiredReviews).mockRejectedValueOnce(
      new Error('mongo blip'),
    );

    startSessionReviewSweeper({ intervalMs: 100, batchSize: 200 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(1);

    vi.mocked(sessionReviewService.sweepExpiredReviews).mockResolvedValue({
      scanned: 0,
      cancelled: 0,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(sessionReviewService.sweepExpiredReviews).toHaveBeenCalledTimes(2);
  });
});
