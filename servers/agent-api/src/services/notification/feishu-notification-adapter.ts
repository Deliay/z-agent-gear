import type { NotificationChannelAdapter } from './channel-adapter.js';
import type { NotificationEventEnvelope, DeliveryOutcome } from './types.js';
import { decryptConnectionCredentials } from '../im/im-app-connection-service.js';
import { getImPlatformClient } from '../im/im-platform-registry.js';
import { prepareImAdapterMessage } from './im-adapter-support.js';
import { mapImPlatformSendResult } from './im-adapter-outcome.js';

export class FeishuNotificationAdapter implements NotificationChannelAdapter<Record<string, unknown>> {
  readonly channel = 'FEISHU' as const;

  async send(event: NotificationEventEnvelope, target: Record<string, unknown>): Promise<DeliveryOutcome> {
    const built = await prepareImAdapterMessage(event, target);
    if (!built.ok) return { status: 'SKIPPED' as const, reason: built.reason as never };
    const { prepared } = built;
    const credentials = decryptConnectionCredentials(prepared.connection as never);
    const elements: Array<Record<string, unknown>> = [
      {
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `**${prepared.rendered.title}**\n${prepared.rendered.summary}`,
        },
      },
    ];
    if (prepared.rendered.deepLink) {
      elements.push({
        tag: 'div',
        text: { tag: 'lark_md', content: `[查看详情](${prepared.rendered.deepLink})` },
      });
    }
    if (prepared.actions.length > 0) {
      elements.push({
        tag: 'action',
        actions: prepared.actions.slice(0, 10).map((action) => ({
          tag: 'button',
          text: { tag: 'plain_text', content: action.label },
          type: action.id === 'approve' || action.tokenAction.startsWith('allow') ? 'primary' : 'default',
          value: { at: action.token },
        })),
      });
      if (prepared.shortCommandsText) {
        elements.push({
          tag: 'note',
          elements: [{ tag: 'plain_text', content: prepared.shortCommandsText }],
        });
      }
    } else if (prepared.shortCommandsText) {
      elements.push({
        tag: 'div',
        text: { tag: 'lark_md', content: prepared.shortCommandsText },
      });
    }
    const card = {
      config: { wide_screen_mode: true },
      header: {
        title: { tag: 'plain_text', content: prepared.rendered.title },
      },
      elements,
    };
    const result = await getImPlatformClient('FEISHU').sendMessage(
      prepared.connection as never,
      credentials,
      {
        externalUserId: String(target.externalUserId),
        channelId: String(target.externalUserId),
        text: prepared.rendered.summary,
        card: prepared.actions.length > 0 ? card : null,
      },
    );
    return mapImPlatformSendResult(result);
  }
}

export const feishuNotificationAdapter = new FeishuNotificationAdapter();
