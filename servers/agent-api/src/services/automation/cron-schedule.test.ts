import { describe, it, expect } from 'vitest';
import {
  assertValidCronSchedule,
  formatZonedIso,
  nextCronRun,
  parseCronExpression,
  previewCronSchedule,
} from './cron-schedule.js';
import { AutomationError } from './errors.js';

describe('cron-schedule 5 段 Cron 解析与时区预览', () => {
  const base = new Date('2026-12-25T00:00:00.000Z'); // Asia/Shanghai 2026-12-25 08:00

  it('解析标准 5 段语法并拒绝 6 段 / 宏 / 越界', () => {
    expect(() => parseCronExpression('*/15 9-17 * * 1-5')).not.toThrow();
    expect(() => parseCronExpression('*/5 * * * * *')).toThrowError(AutomationError);
    expect(() => parseCronExpression('@daily')).toThrowError(AutomationError);
    expect(() => parseCronExpression('60 * * * *')).toThrowError(AutomationError);
    expect(() => parseCronExpression('* 24 * * *')).toThrowError(AutomationError);
  });

  it('合法表达式返回未来 5 次带 +08:00 偏移 ISO 且 minInterval >= 300', () => {
    const result = previewCronSchedule('0 9 * * 1-5', 'Asia/Shanghai', 5, base);
    expect(result.valid).toBe(true);
    expect(result.error).toBeNull();
    expect(result.nextRuns).toHaveLength(5);
    expect(result.nextRuns[0]).toBe('2026-12-25T09:00:00+08:00');
    expect(result.nextRuns.every((item) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(item))).toBe(true);
    expect(result.minIntervalSeconds).toBeGreaterThanOrEqual(300);
  });

  it('非法时区 / 短周期 / 不均匀列表与跨小时边界被拒绝', () => {
    expect(previewCronSchedule('0 9 * * *', 'Mars/Olympus', 5, base).valid).toBe(false);
    expect(() => assertValidCronSchedule('0 9 * * *', 'Mars/Olympus', base)).toThrowError(
      expect.objectContaining({ code: 'AUTOMATION_INVALID_TIMEZONE' }),
    );
    for (const expr of ['*/2 * * * *', '0,3 * * * *', '58,1 * * * *']) {
      expect(() => assertValidCronSchedule(expr, 'UTC', base)).toThrowError(
        expect.objectContaining({ code: 'AUTOMATION_CRON_INTERVAL_TOO_SHORT' }),
      );
    }
    expect(() => assertValidCronSchedule('*/5 * * * * *', 'UTC', base)).toThrowError(
      expect.objectContaining({ code: 'AUTOMATION_INVALID_CRON' }),
    );
  });

  it('nextCronRun 严格晚于 after 且 DST 不存在墙上时刻确定性跳过', () => {
    const next = nextCronRun('*/15 * * * *', 'UTC', new Date('2026-12-25T00:07:00.000Z'));
    expect(next.toISOString()).toBe('2026-12-25T00:15:00.000Z');
    // 2026-03-08 02:00 America/New_York 不存在 → 跳过到 03-09 02:00 EDT
    const dst = nextCronRun('0 2 * * *', 'America/New_York', new Date('2026-03-07T12:00:00.000Z'));
    expect(formatZonedIso(dst, 'America/New_York')).toBe('2026-03-09T02:00:00-04:00');
  });

  it('formatZonedIso UTC 使用 Z', () => {
    expect(formatZonedIso(new Date('2026-12-25T00:15:00.000Z'), 'UTC')).toBe(
      '2026-12-25T00:15:00Z',
    );
  });
});
