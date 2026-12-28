import type { DeliveryOutcome } from './types.js';
import { DELIVERY_REASONS } from './types.js';
import type { ImPlatformSendResult } from '../im/im-platform-client.js';

export function mapImPlatformSendResult(result: ImPlatformSendResult): DeliveryOutcome {
  if (result.ok) {
    return { status: 'DELIVERED', statusCode: result.statusCode, durationMs: 0 };
  }
  if (result.errorKind === 'context_missing') {
    return { status: 'SKIPPED', reason: DELIVERY_REASONS.wechatContextTokenMissing };
  }
  if (result.errorKind === 'context_expired') {
    return { status: 'SKIPPED', reason: DELIVERY_REASONS.wechatContextTokenExpired };
  }
  if (result.errorKind === 'quota_exhausted') {
    return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqActiveQuotaExhausted };
  }
  if (result.errorKind === 'passive_window_expired') {
    return { status: 'SKIPPED', reason: DELIVERY_REASONS.qqPassiveWindowExpired };
  }
  if (result.errorKind === 'rejected' || !result.retryable) {
    return {
      status: 'SKIPPED',
      reason: DELIVERY_REASONS.imPlatformRejected,
      statusCode: result.statusCode,
    };
  }
  return {
    status: 'FAILED',
    error: result.errorCode ?? 'IM_PLATFORM_SEND_FAILED',
    statusCode: result.statusCode,
  };
}
