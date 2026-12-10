/**
 * 免打扰时段纯函数（无 IO，便于单测 T-NTS5）。
 *
 * - `HH:mm` 格式（00:00-23:59），支持跨零点（如 22:00 → 08:00）；
 * - 生效时区取用户偏好的 IANA `timezone`（PR #738 评审项 2）：服务端按用户时区判定，
 *   同一时刻不同时区的结果可以不同；
 * - 命中口径：`start <= local < end`，跨零点为 `local >= start || local < end`。
 */

export interface QuietHoursLike {
  enabled: boolean;
  startTime: string;
  endTime: string;
  timezone: string;
}

const HH_MM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidHhMm(value: string): boolean {
  return typeof value === 'string' && HH_MM_RE.test(value);
}

/** 校验 IANA 时区（`Intl.DateTimeFormat` 抛 RangeError 即非法） */
export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function parseHhMm(value: string): { hour: number; minute: number } | null {
  if (!HH_MM_RE.test(value)) return null;
  const [hour, minute] = value.split(':').map(Number);
  return { hour: hour as number, minute: minute as number };
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = partsFormatterCache.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  partsFormatterCache.set(timeZone, formatter);
  return formatter;
}

/** 取指定时刻在目标时区的本地日期时间分量 */
export function localDateTimeParts(at: Date, timeZone: string): LocalDateTimeParts {
  const parts = partsFormatter(timeZone).formatToParts(at);
  const read = (type: string): number => {
    const entry = parts.find((part) => part.type === type);
    return entry ? Number(entry.value) : 0;
  };
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
    second: read('second'),
  };
}

/** 目标时区在 `at` 时刻相对 UTC 的偏移（毫秒） */
function timeZoneOffsetMs(timeZone: string, at: Date): number {
  const local = localDateTimeParts(at, timeZone);
  const asUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
  // 去掉毫秒，避免亚秒误差参与偏移计算
  return asUtc - (at.getTime() - (at.getTime() % 1000));
}

/**
 * 把「目标时区的墙上时间」转换为 UTC 瞬时。
 *
 * 采用「先猜一次 → 用猜得时刻的偏移修正」两轮收敛；DST 边界与常规用例均正确。
 */
export function zonedWallTimeToUtc(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let offset = timeZoneOffsetMs(timeZone, new Date(wallAsUtc));
  let instant = wallAsUtc - offset;
  offset = timeZoneOffsetMs(timeZone, new Date(instant));
  instant = wallAsUtc - offset;
  return new Date(instant);
}

export function isQuietHoursActive(quietHours: QuietHoursLike, at: Date = new Date()): boolean {
  if (!quietHours?.enabled) return false;
  const start = parseHhMm(quietHours.startTime);
  const end = parseHhMm(quietHours.endTime);
  if (!start || !end || !isValidTimeZone(quietHours.timezone)) return false;

  const local = localDateTimeParts(at, quietHours.timezone);
  const localMinutes = local.hour * 60 + local.minute;
  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;

  // 起止相同视为零长度时段（不抑制）；跨零点单独判断
  if (startMinutes === endMinutes) return false;
  if (startMinutes < endMinutes) {
    return localMinutes >= startMinutes && localMinutes < endMinutes;
  }
  return localMinutes >= startMinutes || localMinutes < endMinutes;
}

/** 免打扰时段结束的下一个瞬时（顺延目标时刻） */
export function nextQuietHoursEnd(quietHours: QuietHoursLike, at: Date = new Date()): Date {
  const end = parseHhMm(quietHours.endTime);
  if (!end || !isValidTimeZone(quietHours.timezone)) {
    return new Date(at.getTime());
  }
  const local = localDateTimeParts(at, quietHours.timezone);
  const candidates: Date[] = [];
  for (const dayOffset of [-1, 0, 1, 2]) {
    candidates.push(
      zonedWallTimeToUtc(
        quietHours.timezone,
        local.year,
        local.month,
        local.day + dayOffset,
        end.hour,
        end.minute,
      ),
    );
  }
  const upcoming = candidates
    .filter((candidate) => candidate.getTime() > at.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
  return upcoming[0] ?? new Date(at.getTime());
}
