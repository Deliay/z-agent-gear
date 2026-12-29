import type { DeliveryOutcome, NotificationEventEnvelope, OutboxDeliveryChannel } from './types.js';

/**
 * 渠道适配器抽象（Slack / 飞书后续 #579 实现同一接口即可挂入扇出）。
 * `recipientConfig` 为渠道专属目标文档（Web Push 订阅 / Webhook 端点 / IM 成员绑定）。
 */
export interface NotificationChannelAdapter<TRecipient> {
  channel: OutboxDeliveryChannel;
  send(event: NotificationEventEnvelope, recipient: TRecipient): Promise<DeliveryOutcome>;
}
