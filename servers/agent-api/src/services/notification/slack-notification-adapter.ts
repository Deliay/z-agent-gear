import type { NotificationChannelAdapter } from './channel-adapter.js';
import type { NotificationEventEnvelope, DeliveryOutcome } from './types.js';
import { decryptConnectionCredentials } from '../im/im-app-connection-service.js';
import { getImPlatformClient } from '../im/im-platform-registry.js';
import { prepareImAdapterMessage } from './im-adapter-support.js';
import { mapImPlatformSendResult } from './im-adapter-outcome.js';

export class SlackNotificationAdapter implements NotificationChannelAdapter<Record<string, unknown>> {
  readonly channel = 'SLACK' as const;

  async send(event: NotificationEventEnvelope, target: Record<string, unknown>): Promise<DeliveryOutcome> {
    const built = await prepareImAdapterMessage(event, target);
    if (!built.ok) return { status: 'SKIPPED' as const, reason: built.reason as never };
    const { prepared } = built;
    const credentials = decryptConnectionCredentials(prepared.connection as never);
    const blocks: Array<Record<string, unknown>> = [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${prepared.rendered.title}*\n${prepared.rendered.summary}`,
        },
      },
    ];
    const useBlocks =
      prepared.actions.length > 0 &&
      prepared.actions.length <= 10 &&
      prepared.actions.every((action) => action.token.length < 1900);
    if (useBlocks) {
      blocks.push({
        type: 'actions',
        block_id: 'zag_im_actions',
        elements: prepared.actions.slice(0, 10).map((action) => ({
          type: 'button',
          action_id: action.id,
          text: { type: 'plain_text', text: action.label },
          value: JSON.stringify({ at: action.token }),
        })),
      });
    }
    if (prepared.shortCommandsText) {
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: prepared.shortCommandsText },
      });
    }
    if (prepared.rendered.deepLink) {
      blocks.push({
        type: 'context',
        elements: [
          { type: 'mrkdwn', text: `<${prepared.rendered.deepLink}|查看详情>` },
        ],
      });
    }
    const result = await getImPlatformClient('SLACK').sendMessage(
      prepared.connection as never,
      credentials,
      {
        externalUserId: String(target.externalUserId),
        text: useBlocks ? prepared.textMessage : prepared.textMessage,
        ...(useBlocks ? { card: { blocks } } : {}),
      },
    );
    return mapImPlatformSendResult(result);
  }
}

export const slackNotificationAdapter = new SlackNotificationAdapter();
