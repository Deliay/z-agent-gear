import type { NotificationChannelAdapter } from './channel-adapter.js';
import type { NotificationEventEnvelope, DeliveryOutcome } from './types.js';
import { DELIVERY_REASONS } from './types.js';
import { getImPlatformClient } from '../im/im-platform-registry.js';
import { wechatContextService } from '../im/im-wechat-context.js';
import { prepareImAdapterMessage } from './im-adapter-support.js';
import { mapImPlatformSendResult } from './im-adapter-outcome.js';
import { decrypt } from '../crypto.js';

function decryptWechatCredential(encrypted: unknown): Record<string, string> {
  if (!encrypted || typeof encrypted !== 'object') return {};
  try {
    const parsed = JSON.parse(decrypt(encrypted as never)) as Record<string, unknown>;
    const result: Record<string, string> = {};
    if (typeof parsed.bot_token === 'string') result.botToken = parsed.bot_token;
    if (typeof parsed.botToken === 'string') result.botToken = parsed.botToken;
    return result;
  } catch {
    return {};
  }
}

export class WechatNotificationAdapter implements NotificationChannelAdapter<Record<string, unknown>> {
  readonly channel = 'WECHAT' as const;

  async send(event: NotificationEventEnvelope, target: Record<string, unknown>): Promise<DeliveryOutcome> {
    const built = await prepareImAdapterMessage(event, target);
    if (!built.ok) return { status: 'SKIPPED' as const, reason: built.reason as never };
    const { prepared } = built;
    const bindingId = String(target._id);
    const contextToken = await wechatContextService.get(bindingId);
    if (!contextToken) {
      return { status: 'SKIPPED', reason: DELIVERY_REASONS.wechatContextTokenMissing };
    }
    const credentials = decryptWechatCredential(target.wechatCredentialEncrypted);
    const result = await getImPlatformClient('WECHAT').sendMessage(
      prepared.connection as never,
      credentials,
      {
        externalUserId: String(target.externalUserId),
        channelId: String(target.externalUserId),
        text: prepared.textMessage,
        contextToken,
      },
    );
    if (!result.ok && result.errorKind === 'context_expired') {
      await wechatContextService.delete(bindingId);
    }
    return mapImPlatformSendResult(result);
  }
}

export const wechatNotificationAdapter = new WechatNotificationAdapter();
