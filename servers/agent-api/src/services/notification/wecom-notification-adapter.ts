import type { NotificationChannelAdapter } from './channel-adapter.js';
import type { NotificationEventEnvelope, DeliveryOutcome } from './types.js';
import { decryptConnectionCredentials } from '../im/im-app-connection-service.js';
import { getImPlatformClient } from '../im/im-platform-registry.js';
import { prepareImAdapterMessage } from './im-adapter-support.js';
import { mapImPlatformSendResult } from './im-adapter-outcome.js';

export class WecomNotificationAdapter implements NotificationChannelAdapter<Record<string, unknown>> {
  readonly channel = 'WECOM' as const;

  async send(event: NotificationEventEnvelope, target: Record<string, unknown>): Promise<DeliveryOutcome> {
    const built = await prepareImAdapterMessage(event, target);
    if (!built.ok) return { status: 'SKIPPED' as const, reason: built.reason as never };
    const { prepared } = built;
    const credentials = decryptConnectionCredentials(prepared.connection as never);
    const useCardActions =
      prepared.actions.length > 0 &&
      prepared.actions.length <= 6 &&
      prepared.actions.every((action) => JSON.stringify({ at: action.token }).length <= 1000);
    const templateCard: Record<string, unknown> = {
      card_type: useCardActions ? 'button_interaction' : 'text_notice',
      main_title: {
        title: prepared.rendered.title,
        desc: prepared.rendered.summary,
      },
      sub_title_text: prepared.rendered.deepLink,
      ...(useCardActions
        ? {
            button_list: prepared.actions.map((action) => ({
              text: action.label,
              style: action.id === 'approve' ? 1 : 2,
              key: JSON.stringify({ at: action.token }),
            })),
          }
        : {}),
      ...(prepared.shortCommandsText ? { sub_title_text: `${prepared.rendered.deepLink}\n${prepared.shortCommandsText}` } : {}),
    };
    const result = await getImPlatformClient('WECOM').sendMessage(
      prepared.connection as never,
      credentials,
      {
        externalUserId: String(target.externalUserId),
        text: prepared.textMessage,
        card: useCardActions ? templateCard : null,
      },
    );
    return mapImPlatformSendResult(result);
  }
}

export const wecomNotificationAdapter = new WecomNotificationAdapter();
