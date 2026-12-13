import { NotificationPreferences, NOTIFICATION_CATEGORIES } from '../../models/notification-preferences.js';
import type { NotificationCategory } from '../../models/notification-preferences.js';
import { getWorkspaceContext } from '../workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { badUserInput } from './errors.js';
import { isValidHhMm, isValidTimeZone } from './quiet-hours.js';
import type { SuppressionMode } from '../../models/notification-preferences.js';

const log = rootLogger.child({ component: 'notification-outbox' });

export const DEFAULT_QUIET_HOURS = {
  enabled: false,
  startTime: '22:00',
  endTime: '08:00',
  timezone: 'Asia/Shanghai',
} as const;

export const DEFAULT_WEB_ACTIVE_SUPPRESSION = {
  mode: 'DELAY' as SuppressionMode,
  delaySeconds: 60,
};

export interface NotificationCategorySetting {
  category: NotificationCategory;
  enabled: boolean;
}

export interface NotificationPreferencesView {
  categories: NotificationCategorySetting[];
  quietHours: { enabled: boolean; startTime: string; endTime: string; timezone: string };
  webActiveSuppression: { mode: SuppressionMode; delaySeconds: number };
}

export interface NotificationPreferencesInput {
  categories: NotificationCategorySetting[];
  quietHours: { enabled: boolean; startTime: string; endTime: string; timezone: string };
  webActiveSuppression: { mode: SuppressionMode; delaySeconds: number };
}

function defaultCategories(): NotificationCategorySetting[] {
  return NOTIFICATION_CATEGORIES.map((category) => ({ category, enabled: true }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 归一化偏好读模型：
 * - 全部类别恒返回且顺序稳定（缺失类别补默认开启）；
 * - 嵌套子文档空对象（Mongoose 物化陷阱）补默认值。
 */
export function normalizePreferences(raw: Record<string, unknown> | null | undefined): NotificationPreferencesView {
  const rawCategories = Array.isArray(raw?.categories) ? (raw!.categories as Array<Record<string, unknown>>) : [];
  const enabledByCategory = new Map<string, boolean>();
  for (const entry of rawCategories) {
    if (entry && typeof entry.category === 'string') {
      enabledByCategory.set(entry.category, entry.enabled !== false);
    }
  }
  const categories = NOTIFICATION_CATEGORIES.map((category) => ({
    category,
    enabled: enabledByCategory.get(category) ?? true,
  }));

  const quiet = isPlainObject(raw?.quietHours) ? raw!.quietHours : {};
  const quietHours = {
    enabled: quiet.enabled === true,
    startTime: typeof quiet.startTime === 'string' && quiet.startTime ? quiet.startTime : DEFAULT_QUIET_HOURS.startTime,
    endTime: typeof quiet.endTime === 'string' && quiet.endTime ? quiet.endTime : DEFAULT_QUIET_HOURS.endTime,
    timezone:
      typeof quiet.timezone === 'string' && quiet.timezone ? quiet.timezone : DEFAULT_QUIET_HOURS.timezone,
  };

  const suppression = isPlainObject(raw?.webActiveSuppression) ? raw!.webActiveSuppression : {};
  const mode = suppression.mode;
  const webActiveSuppression = {
    mode:
      mode === 'OFF' || mode === 'DELAY' || mode === 'SUPPRESS'
        ? mode
        : DEFAULT_WEB_ACTIVE_SUPPRESSION.mode,
    delaySeconds:
      typeof suppression.delaySeconds === 'number' && Number.isFinite(suppression.delaySeconds)
        ? suppression.delaySeconds
        : DEFAULT_WEB_ACTIVE_SUPPRESSION.delaySeconds,
  };

  return { categories, quietHours, webActiveSuppression };
}

function validateInput(input: NotificationPreferencesInput): NotificationPreferencesInput {
  if (!input || !Array.isArray(input.categories)) {
    throw badUserInput(`categories must cover all ${NOTIFICATION_CATEGORIES.length} notification categories`);
  }
  const seen = new Set<string>();
  for (const entry of input.categories) {
    if (!entry || typeof entry.category !== 'string' || !(NOTIFICATION_CATEGORIES as readonly string[]).includes(entry.category)) {
      throw badUserInput('categories contains an unknown notification category');
    }
    if (seen.has(entry.category)) {
      throw badUserInput(`categories must cover all ${NOTIFICATION_CATEGORIES.length} notification categories without duplicates`);
    }
    seen.add(entry.category);
  }
  if (seen.size !== NOTIFICATION_CATEGORIES.length) {
    throw badUserInput(`categories must cover all ${NOTIFICATION_CATEGORIES.length} notification categories without duplicates`);
  }

  const quietHours = input.quietHours;
  if (!quietHours) throw badUserInput('quietHours is required');
  if (!isValidHhMm(quietHours.startTime)) throw badUserInput('quietHours.startTime must be HH:mm');
  if (!isValidHhMm(quietHours.endTime)) throw badUserInput('quietHours.endTime must be HH:mm');
  if (!isValidTimeZone(quietHours.timezone)) throw badUserInput('quietHours.timezone must be a valid IANA timezone');

  const suppression = input.webActiveSuppression;
  if (!suppression) throw badUserInput('webActiveSuppression is required');
  if (!['OFF', 'DELAY', 'SUPPRESS'].includes(suppression.mode)) {
    throw badUserInput('webActiveSuppression.mode is invalid');
  }
  if (
    !Number.isInteger(suppression.delaySeconds) ||
    suppression.delaySeconds < 10 ||
    suppression.delaySeconds > 600
  ) {
    throw badUserInput('webActiveSuppression.delaySeconds must be between 10 and 600');
  }

  return {
    categories: NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      enabled: input.categories.find((entry) => entry.category === category)!.enabled === true,
    })),
    quietHours: { ...quietHours },
    webActiveSuppression: { ...suppression },
  };
}

/**
 * 通知偏好服务。
 *
 * `tenantId` 解析优先级：显式入参（GraphQL 取工作区上下文 / Worker 取 `outbox.tenantId`）→
 * 当前请求上下文 → `userId`（personal 租户口径）。**禁止依赖 `actorFilter`**（有上下文时
 * 返回空过滤，未挂 workspace 插件的集合会退化为无过滤，D5）。
 */
export class NotificationPreferencesService {
  resolveTenantId(userId: string, tenantId?: string | null): string {
    return tenantId ?? getWorkspaceContext()?.tenantId ?? userId;
  }

  /** 读取偏好；无文档返回默认值且**不落库** */
  async get(userId: string, tenantId?: string | null): Promise<NotificationPreferencesView> {
    const resolvedTenantId = this.resolveTenantId(userId, tenantId);
    const doc = await NotificationPreferences.findOne({ userId, tenantId: resolvedTenantId })
      .lean()
      .catch((err: unknown) => {
        log.error({ err, userId }, 'read notification preferences failed');
        return null;
      });
    return normalizePreferences(doc as Record<string, unknown> | null);
  }

  /** 全量更新偏好（校验 + upsert；并发 upsert 撞 E11000 回读一次收敛） */
  async update(
    userId: string,
    tenantId: string | null | undefined,
    input: NotificationPreferencesInput,
  ): Promise<NotificationPreferencesView> {
    const validated = validateInput(input);
    const resolvedTenantId = this.resolveTenantId(userId, tenantId);
    try {
      const doc = await NotificationPreferences.findOneAndUpdate(
        { userId, tenantId: resolvedTenantId },
        {
          $set: {
            userId,
            tenantId: resolvedTenantId,
            categories: validated.categories,
            quietHours: validated.quietHours,
            webActiveSuppression: validated.webActiveSuppression,
          },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true },
      ).lean();
      return normalizePreferences(doc as Record<string, unknown> | null);
    } catch (err) {
      // 并发 upsert 竞态：另一请求已插入同一 {tenantId,userId} → 回读一次
      if ((err as { code?: number }).code === 11000) {
        const doc = await NotificationPreferences.findOne({ userId, tenantId: resolvedTenantId }).lean();
        return normalizePreferences(doc as Record<string, unknown> | null);
      }
      throw err;
    }
  }

  isCategoryEnabled(prefs: NotificationPreferencesView, category: NotificationCategory): boolean {
    return prefs.categories.find((entry) => entry.category === category)?.enabled !== false;
  }
}

export const notificationPreferencesService = new NotificationPreferencesService();
