/** 通知领域错误（GraphQL resolver 按 `.code` 映射 `extensions.code`） */
export class NotificationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'NotificationError';
    this.code = code;
  }
}

export const NOTIFICATION_ERROR_CODES = {
  badUserInput: 'BAD_USER_INPUT',
  webhookUrlForbidden: 'WEBHOOK_URL_FORBIDDEN',
  webhookEndpointNotFound: 'WEBHOOK_ENDPOINT_NOT_FOUND',
  webhookWriteForbidden: 'WEBHOOK_WRITE_FORBIDDEN',
  pushSubscriptionInvalid: 'PUSH_SUBSCRIPTION_INVALID',
} as const;

export function badUserInput(message: string): NotificationError {
  return new NotificationError(NOTIFICATION_ERROR_CODES.badUserInput, message);
}

export function webhookUrlForbidden(message = 'WEBHOOK_URL_FORBIDDEN'): NotificationError {
  return new NotificationError(NOTIFICATION_ERROR_CODES.webhookUrlForbidden, message);
}

export function webhookEndpointNotFound(): NotificationError {
  return new NotificationError(
    NOTIFICATION_ERROR_CODES.webhookEndpointNotFound,
    'Webhook endpoint not found',
  );
}

export function webhookWriteForbidden(message = 'Webhook endpoint is read-only in this workspace'): NotificationError {
  return new NotificationError(NOTIFICATION_ERROR_CODES.webhookWriteForbidden, message);
}

export function pushSubscriptionInvalid(message = 'Invalid push subscription'): NotificationError {
  return new NotificationError(NOTIFICATION_ERROR_CODES.pushSubscriptionInvalid, message);
}
