import type { DeliveryOutcome, NotificationEventEnvelope } from './types.js';

/**
 * 渠道适配器抽象（Slack / 飞书后续 #579 实现同一接口即可挂入扇出）。
 * `recipientConfig` 为渠道专属目标文档（Web Push 订阅 / Webhook 端点）。
 */
export interface NotificationChannelAdapter<TRecipient> {
  channel: 'WEB_PUSH' | 'WEBHOOK';
  send(event: NotificationEventEnvelope, recipient: TRecipient): Promise<DeliveryOutcome>;
}
