import { describe, it, expect } from 'vitest';
import {
  isQuietHoursActive,
  isValidHhMm,
  isValidTimeZone,
  localDateTimeParts,
  nextQuietHoursEnd,
} from './quiet-hours.js';

const SHANGHAI = { enabled: true, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' };
const UTC = { enabled: true, startTime: '22:00', endTime: '08:00', timezone: 'UTC' };

describe('quiet-hours（T-NTS5：跨零点 + 时区）', () => {
  it('跨零点命中：本地 23:00 属于 22:00-08:00', () => {
    // 2026-01-01T15:00Z = Asia/Shanghai 23:00
    expect(isQuietHoursActive(SHANGHAI, new Date('2026-01-01T15:00:00Z'))).toBe(true);
  });

  it('跨零点凌晨命中：本地 07:59 属于时段，08:00 起不命中（end 开区间）', () => {
    // 2026-01-01T23:59Z = 本地 07:59
    expect(isQuietHoursActive(SHANGHAI, new Date('2026-01-01T23:59:00Z'))).toBe(true);
    // 2026-01-02T00:00Z = 本地 08:00
    expect(isQuietHoursActive(SHANGHAI, new Date('2026-01-02T00:00:00Z'))).toBe(false);
  });

  it('按用户时区判定：同一时刻 Asia/Shanghai 命中而 UTC 不命中', () => {
    const at = new Date('2026-01-01T15:00:00Z');
    expect(isQuietHoursActive(SHANGHAI, at)).toBe(true);
    expect(isQuietHoursActive(UTC, at)).toBe(false);
  });

  it('非跨零点时段：09:00-18:00 本地 12:00 命中', () => {
    const day = { enabled: true, startTime: '09:00', endTime: '18:00', timezone: 'Asia/Shanghai' };
    // 本地 12:00 = 04:00Z
    expect(isQuietHoursActive(day, new Date('2026-01-01T04:00:00Z'))).toBe(true);
    expect(isQuietHoursActive(day, new Date('2026-01-01T14:00:00Z'))).toBe(false);
  });

  it('未启用 / 非法时区 / 非法时间 → 不抑制', () => {
    expect(isQuietHoursActive({ ...SHANGHAI, enabled: false }, new Date('2026-01-01T15:00:00Z'))).toBe(false);
    expect(isQuietHoursActive({ ...SHANGHAI, timezone: 'Mars/Base' }, new Date('2026-01-01T15:00:00Z'))).toBe(false);
    expect(isQuietHoursActive({ ...SHANGHAI, startTime: '25:00' }, new Date('2026-01-01T15:00:00Z'))).toBe(false);
  });

  it('nextQuietHoursEnd：本地 23:00 → 次日 08:00（按 Asia/Shanghai 换算为 UTC 00:00）', () => {
    const next = nextQuietHoursEnd(SHANGHAI, new Date('2026-01-01T15:00:00Z'));
    expect(next.toISOString()).toBe('2026-01-02T00:00:00.000Z');
  });

  it('nextQuietHoursEnd：本地 07:00 → 当日 08:00', () => {
    // 2026-01-01T23:00Z = 本地 07:00
    const next = nextQuietHoursEnd(SHANGHAI, new Date('2026-01-01T23:00:00Z'));
    expect(next.toISOString()).toBe('2026-01-02T00:00:00.000Z');
  });

  it('HH:mm 与时区校验', () => {
    expect(isValidHhMm('00:00')).toBe(true);
    expect(isValidHhMm('23:59')).toBe(true);
    expect(isValidHhMm('24:00')).toBe(false);
    expect(isValidHhMm('8:00')).toBe(false);
    expect(isValidTimeZone('Asia/Shanghai')).toBe(true);
    expect(isValidTimeZone('Mars/Base')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('localDateTimeParts 返回目标时区分量', () => {
    const parts = localDateTimeParts(new Date('2026-01-01T15:30:00Z'), 'Asia/Shanghai');
    expect(parts).toMatchObject({ year: 2026, month: 1, day: 1, hour: 23, minute: 30 });
  });
});
