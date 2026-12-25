import { AutomationError, AUTOMATION_ERROR_CODES } from './errors.js';
import {
  isValidTimeZone,
  localDateTimeParts,
  zonedWallTimeToUtc,
} from '../notification/quiet-hours.js';

/** 标准 5 段 Cron 最小相邻间隔（秒） */
export const CRON_MIN_INTERVAL_SECONDS = 300;
/** 最小间隔校验的相邻触发点检查数量 */
export const CRON_MIN_INTERVAL_SAMPLE_POINTS = 51;
const MAX_LOOKAHEAD_DAYS = 366 * 60;

interface CronFields {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
}

export interface CronPreviewResult {
  valid: boolean;
  error: string | null;
  nextRuns: string[];
  minIntervalSeconds: number | null;
}

function invalidCron(detail?: string): never {
  throw new AutomationError(
    AUTOMATION_ERROR_CODES.invalidCron,
    detail ? `invalid cron expression: ${detail}` : undefined,
  );
}

function parseNumberToken(token: string, label: string): number {
  if (!/^\d+$/.test(token)) invalidCron(`${label} must be numeric`);
  return Number(token);
}

function parseField(
  raw: string,
  min: number,
  max: number,
  label: string,
  mapValue?: (value: number) => number,
): number[] {
  if (!raw) invalidCron(`empty ${label} field`);
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    if (!part) invalidCron(`empty ${label} list item`);
    const stepParts = part.split('/');
    if (stepParts.length > 2) invalidCron(`invalid step in ${label}`);
    const base = stepParts[0]!;
    const stepRaw = stepParts[1];
    let step = 1;
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw)) invalidCron(`invalid step in ${label}`);
      step = Number(stepRaw);
      if (step <= 0) invalidCron(`step must be positive in ${label}`);
    }

    let start: number;
    let end: number;
    if (base === '*') {
      start = min;
      end = max;
    } else if (base.includes('-')) {
      const range = base.split('-');
      if (range.length !== 2) invalidCron(`invalid range in ${label}`);
      start = parseNumberToken(range[0]!, label);
      end = parseNumberToken(range[1]!, label);
      if (start < min || end > max || start > end) {
        invalidCron(`${label} range out of bounds`);
      }
    } else {
      start = parseNumberToken(base, label);
      end = stepRaw !== undefined ? max : start;
      if (start < min || start > max) invalidCron(`${label} out of bounds`);
    }
    if (stepRaw !== undefined && base !== '*' && !base.includes('-')) {
      // 单值 + 步长（如 5/10）：按标准语义从该值起步到上界
      end = max;
    }
    for (let value = start; value <= end; value += step) {
      const mapped = mapValue ? mapValue(value) : value;
      values.add(mapped);
    }
  }
  if (values.size === 0) invalidCron(`empty ${label} field`);
  return [...values].sort((a, b) => a - b);
}

/** 解析严格 5 段 Cron（拒绝 6 段、宏、越界、非法语法）。 */
export function parseCronExpression(expr: string): CronFields {
  if (typeof expr !== 'string') invalidCron('expression must be a string');
  const trimmed = expr.trim();
  if (!trimmed) invalidCron('empty expression');
  if (trimmed.startsWith('@')) invalidCron('macros are not supported');
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) invalidCron('expected exactly 5 fields');
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
  return {
    minutes: parseField(minute, 0, 59, 'minute'),
    hours: parseField(hour, 0, 23, 'hour'),
    daysOfMonth: parseField(dom, 1, 31, 'day-of-month'),
    months: parseField(month, 1, 12, 'month'),
    daysOfWeek: parseField(dow, 0, 7, 'day-of-week', (value) => (value === 7 ? 0 : value)),
    domRestricted: dom !== '*',
    dowRestricted: dow !== '*',
  };
}

function assertTimeZone(timezone: string): void {
  if (!isValidTimeZone(timezone)) {
    throw new AutomationError(AUTOMATION_ERROR_CODES.invalidTimezone);
  }
}

function dayMatches(fields: CronFields, year: number, month: number, day: number): boolean {
  if (!fields.months.includes(month)) return false;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const domMatch = fields.daysOfMonth.includes(day);
  const dowMatch = fields.daysOfWeek.includes(weekday);
  if (fields.domRestricted && fields.dowRestricted) return domMatch || dowMatch;
  return domMatch && dowMatch;
}

/** 枚举严格晚于 `after` 的后续触发时刻（本地墙上时间 + IANA 时区）。 */
function computeMatches(fields: CronFields, timezone: string, after: Date, count: number): Date[] {
  const results: Date[] = [];
  const seen = new Set<number>();
  const local = localDateTimeParts(after, timezone);
  const startDateUtc = Date.UTC(local.year, local.month - 1, local.day);

  for (let dayOffset = 0; dayOffset < MAX_LOOKAHEAD_DAYS && results.length < count; dayOffset += 1) {
    const date = new Date(startDateUtc + dayOffset * 86_400_000);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    if (!dayMatches(fields, year, month, day)) continue;

    for (const hour of fields.hours) {
      for (const minute of fields.minutes) {
        const instant = zonedWallTimeToUtc(timezone, year, month, day, hour, minute);
        if (instant.getTime() <= after.getTime()) continue;
        if (seen.has(instant.getTime())) continue;
        // DST 不存在的墙上时刻会被映射到相邻真实时刻，必须验证本地分量仍匹配
        const check = localDateTimeParts(instant, timezone);
        if (
          check.year !== year ||
          check.month !== month ||
          check.day !== day ||
          check.hour !== hour ||
          check.minute !== minute
        ) {
          continue;
        }
        seen.add(instant.getTime());
        results.push(instant);
      }
    }
  }
  return results.sort((a, b) => a.getTime() - b.getTime());
}

/** 纯校验（语法 + IANA 时区）。 */
export function assertValidCronSyntax(expr: string, timezone: string): CronFields {
  const fields = parseCronExpression(expr);
  assertTimeZone(timezone);
  return fields;
}

/** 连续 50 个相邻间隔均须 ≥ 300s，返回最小间隔秒数。 */
export function assertValidCronInterval(
  fields: CronFields,
  timezone: string,
  base: Date = new Date(),
): number {
  const matches = computeMatches(fields, timezone, base, CRON_MIN_INTERVAL_SAMPLE_POINTS);
  if (matches.length < 2) {
    // 至少需要两个触发点才能计算间隔（例如永远不匹配的表达式已在 parse/day 层处理）
    throw new AutomationError(AUTOMATION_ERROR_CODES.cronIntervalTooShort);
  }
  let minInterval = Number.POSITIVE_INFINITY;
  for (let i = 1; i < matches.length; i += 1) {
    const diff = (matches[i]!.getTime() - matches[i - 1]!.getTime()) / 1000;
    if (diff < CRON_MIN_INTERVAL_SECONDS) {
      throw new AutomationError(AUTOMATION_ERROR_CODES.cronIntervalTooShort);
    }
    if (diff < minInterval) minInterval = diff;
  }
  return minInterval;
}

/** 调度器用：计算严格晚于 `after` 的下一次触发时刻。 */
export function nextCronRun(expr: string, timezone: string, after: Date = new Date()): Date {
  const fields = assertValidCronSyntax(expr, timezone);
  const [next] = computeMatches(fields, timezone, after, 1);
  if (!next) invalidCron('no upcoming run');
  return next;
}

/** 将 Date 格式化为目标时区带偏移的 ISO 8601 字符串（UTC 用 `Z`）。 */
export function formatZonedIso(date: Date, timezone: string): string {
  const parts = localDateTimeParts(date, timezone);
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  const wallAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const offsetMinutes = Math.round((wallAsUtc - date.getTime()) / 60_000);
  const base = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`;
  if (offsetMinutes === 0) return `${base}Z`;
  const sign = offsetMinutes > 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${base}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** 创建/更新保存期强校验：语法、时区、最小周期。 */
export function assertValidCronSchedule(
  expr: string,
  timezone: string,
  base: Date = new Date(),
): { minIntervalSeconds: number } {
  const fields = assertValidCronSyntax(expr, timezone);
  const minIntervalSeconds = assertValidCronInterval(fields, timezone, base);
  return { minIntervalSeconds };
}

/** 预览：非法输入返回 valid=false（不抛错），合法返回未来 count 次带时区偏移 ISO 字符串。 */
export function previewCronSchedule(
  cronExpr: string,
  timezone: string,
  count = 5,
  base: Date = new Date(),
): CronPreviewResult {
  const safeCount = Number.isInteger(count) ? Math.min(10, Math.max(1, count)) : 5;
  try {
    const fields = assertValidCronSyntax(cronExpr, timezone);
    const minIntervalSeconds = assertValidCronInterval(fields, timezone, base);
    const runs = computeMatches(fields, timezone, base, safeCount);
    return {
      valid: true,
      error: null,
      nextRuns: runs.map((run) => formatZonedIso(run, timezone)),
      minIntervalSeconds,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { valid: false, error: message, nextRuns: [], minIntervalSeconds: null };
  }
}
