import { NOTIFICATION_COPY } from './notification-labels';

interface GraphQLErrorLike {
  message?: string;
  extensions?: { code?: string };
}

interface ApolloErrorLike {
  message?: string;
  graphQLErrors?: GraphQLErrorLike[];
  networkError?: { message?: string } | null;
}

function asErrorLike(error: unknown): ApolloErrorLike | null {
  return error && typeof error === 'object' ? (error as ApolloErrorLike) : null;
}

export function notificationErrorCode(error: unknown): string | null {
  const code = asErrorLike(error)?.graphQLErrors?.[0]?.extensions?.code;
  return typeof code === 'string' ? code : null;
}

/**
 * 通知域错误码 → 用户可读中文文案（与 servers/agent-api/src/services/notification/errors.ts 同源）。
 * 未知错误原样透出服务端 message，避免吞掉可用排查信息。
 */
export function notificationErrorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  const like = asErrorLike(error);
  const code = notificationErrorCode(error);
  const serverMessage = like?.graphQLErrors?.[0]?.message ?? like?.message ?? '';

  switch (code) {
    case 'WEBHOOK_URL_FORBIDDEN':
      return '回调地址指向内网或环回等危险目标，已被拦截（防 SSRF）';
    case 'WEBHOOK_ENDPOINT_NOT_FOUND':
      return 'Webhook 不存在或无权访问';
    case 'WEBHOOK_WRITE_FORBIDDEN':
      return '当前工作区为只读，无法修改工作区级 Webhook';
    case 'PUSH_SUBSCRIPTION_INVALID':
      return '推送订阅无效，请重新授权浏览器推送';
    case 'BAD_USER_INPUT':
      return serverMessage || NOTIFICATION_COPY.saveFailure;
    default:
      if (serverMessage === 'Not authenticated') return '登录状态已失效，请重新登录';
      return serverMessage || fallback;
  }
}
