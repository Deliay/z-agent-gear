import { getWorkspaceContext } from '../workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { NOTIFICATION_CATEGORIES } from '../../models/notification-preferences.js';
import {
  DEFAULT_QUIET_HOURS,
  DEFAULT_WEB_ACTIVE_SUPPRESSION,
  notificationPreferencesService,
  type NotificationPreferencesView,
} from './preferences-service.js';
import { pushSubscriptionService, type PushStatusView } from './push-service.js';
import { webhookEndpointService, type WebhookEndpointView } from './webhook-service.js';

const log = rootLogger.child({ component: 'notification-outbox' });

export interface NotificationSettingsView {
  preferences: NotificationPreferencesView;
  push: PushStatusView;
  webhooks: WebhookEndpointView[];
}

function defaultPreferences(): NotificationPreferencesView {
  return {
    categories: NOTIFICATION_CATEGORIES.map((category) => ({ category, enabled: true })),
    quietHours: { ...DEFAULT_QUIET_HOURS },
    webActiveSuppression: { ...DEFAULT_WEB_ACTIVE_SUPPRESSION },
  };
}

async function degrade<T>(branch: () => Promise<T>, fallback: T, label: string): Promise<T> {
  try {
    return await branch();
  } catch (err) {
    log.error({ err, branch: label }, 'notificationSettings branch degraded');
    return fallback;
  }
}

/**
 * 设置页通知聚合（偏好 + 推送状态 + Webhook 列表）。
 * 三分支独立降级：任一分支异常返回默认值，不拖垮整页（对齐 `settingsOverview` 范式）。
 * `tenantId` 取当前工作区上下文，无上下文回退 `userId`（personal 租户口径，D22）。
 */
export class NotificationSettingsService {
  async getNotificationSettings(userId: string): Promise<NotificationSettingsView> {
    const tenantId = getWorkspaceContext()?.tenantId ?? userId;
    const [preferences, push, webhooks] = await Promise.all([
      degrade(
        () => notificationPreferencesService.get(userId, tenantId),
        defaultPreferences(),
        'preferences',
      ),
      degrade<PushStatusView>(
        () => pushSubscriptionService.status(userId),
        { enabled: false, vapidPublicKey: null, subscriptions: [] },
        'push',
      ),
      degrade<WebhookEndpointView[]>(() => webhookEndpointService.list(userId), [], 'webhooks'),
    ]);
    return { preferences, push, webhooks };
  }
}

export const notificationSettingsService = new NotificationSettingsService();
