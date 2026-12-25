import type { NotificationChannelAdapter } from './channel-adapter.js';
import type { NotificationEventEnvelope, DeliveryOutcome } from './types.js';
import { slackNotificationAdapter } from './slack-notification-adapter.js';
import { feishuNotificationAdapter } from './feishu-notification-adapter.js';
import { qqNotificationAdapter } from './qq-notification-adapter.js';
import { wechatNotificationAdapter } from './wechat-notification-adapter.js';
import { wecomNotificationAdapter } from './wecom-notification-adapter.js';

const ADAPTERS: Record<string, NotificationChannelAdapter<Record<string, unknown>>> = {
  SLACK: slackNotificationAdapter,
  FEISHU: feishuNotificationAdapter,
  QQ: qqNotificationAdapter,
  WECHAT: wechatNotificationAdapter,
  WECOM: wecomNotificationAdapter,
};

export function getImNotificationAdapter(platform: string): NotificationChannelAdapter<Record<string, unknown>> | null {
  return ADAPTERS[platform] ?? null;
}

export async function sendImNotification(
  event: NotificationEventEnvelope,
  target: Record<string, unknown>,
): Promise<DeliveryOutcome> {
  const platform = String(target.platform ?? '');
  const adapter = getImNotificationAdapter(platform);
  if (!adapter) {
    return { status: 'SKIPPED', reason: 'im-platform-rejected' as never };
  }
  return adapter.send(event, target);
}

export {
  slackNotificationAdapter,
  feishuNotificationAdapter,
  qqNotificationAdapter,
  wechatNotificationAdapter,
  wecomNotificationAdapter,
};
