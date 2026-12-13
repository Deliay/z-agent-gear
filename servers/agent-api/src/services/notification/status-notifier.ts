import { config } from '../../config/index.js';
import type { NotificationCategory } from '../../models/notification-preferences.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { notificationEventPublisher } from './event-publisher.js';
import { resolveSessionScope } from './session-scope.js';
import { NOTIFICATION_EVENT_TYPES } from './types.js';

const log = rootLogger.child({ component: 'notification-outbox' });

export interface SessionStatusNotificationEvent {
  sessionId: string;
  status: string;
  /** 会话内单调序号（由发布源头 controller-api 下发）；缺失 → 跳过入站（宁漏勿重） */
  statusSeq?: number;
  promptCompleted?: boolean;
  error?: string;
}

const TITLES: Partial<Record<NotificationCategory, string>> = {
  SESSION_COMPLETED: '会话已完成',
  SESSION_FAILED: '会话失败',
  SESSION_DISCONNECTED: '会话连接已断开',
};

/**
 * `session:status` → 通知入站分类器（实现计划 D2 / T-NTS3）。
 *
 * - `idling && promptCompleted === true` → `SESSION_COMPLETED`；
 * - `disconnected` → `SESSION_DISCONNECTED`；
 * - `ended && error` → `SESSION_FAILED`；
 * - `ended` 无 error（用户主动停止）/ `removed` / `connecting` / `running` / 裸 `idling` → 不入站；
 * - **缺 `statusSeq` 直接 warn 并跳过**：滚动升级窗口内旧信封不生成不稳定 eventId。
 */
export class NotificationStatusNotifier {
  classify(event: SessionStatusNotificationEvent): NotificationCategory | null {
    if (event.status === 'idling' && event.promptCompleted === true) return 'SESSION_COMPLETED';
    if (event.status === 'disconnected') return 'SESSION_DISCONNECTED';
    if (event.status === 'ended' && Boolean(event.error)) return 'SESSION_FAILED';
    return null;
  }

  async handleSessionStatus(event: SessionStatusNotificationEvent): Promise<void> {
    try {
      if (!event?.sessionId) return;
      if (typeof event.statusSeq !== 'number' || !Number.isFinite(event.statusSeq)) {
        log.warn(
          { sessionId: event.sessionId, status: event.status },
          'session.status without statusSeq skipped (awaiting controller-api upgrade)',
        );
        return;
      }

      const category = this.classify(event);
      if (!category) return;

      const scope = await resolveSessionScope(event.sessionId);
      if (!scope.tenantId || !scope.userId) return;
      const session = { userId: scope.userId };

      const title = scope.title ? `「${scope.title}」` : '';
      const summary =
        category === 'SESSION_COMPLETED'
          ? `会话${title}已完成`
          : category === 'SESSION_FAILED'
            ? `会话${title}执行失败`
            : `会话${title}连接已断开`;

      await notificationEventPublisher.enqueue({
        eventId: `session:${event.sessionId}:${event.status}:${event.statusSeq}`,
        eventType: NOTIFICATION_EVENT_TYPES.sessionStatus,
        category,
        tenantId: scope.tenantId,
        workspaceId: scope.workspaceId,
        userId: session.userId,
        title: TITLES[category] ?? '会话状态更新',
        summary,
        deepLink: `${config.frontendUrl.replace(/\/+$/, '')}/sessions/${event.sessionId}`,
        data: { sessionId: event.sessionId },
      });
    } catch (err) {
      log.error({ err, sessionId: event.sessionId }, 'handle session status notification failed');
    }
  }
}

export const notificationStatusNotifier = new NotificationStatusNotifier();
