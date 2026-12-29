import type {
  ImBindingMethod,
  ImChannelRouteType,
  ImConnectionMode,
  ImConnectionStatus,
  ImPlatform,
  ImUserBindingStatus,
  WechatQrAuthStatus,
} from '@/graphql/types';

export type ImBadgeTone = 'primary' | 'secondary' | 'info' | 'warning' | 'success' | 'destructive';

/** 平台展示顺序（与 PRD / 提案平台清单一致）。 */
export const IM_PLATFORM_ORDER: readonly ImPlatform[] = [
  'SLACK',
  'FEISHU',
  'QQ',
  'WECHAT',
  'WECOM',
];

export const IM_PLATFORM_LABELS: Record<ImPlatform, string> = {
  SLACK: 'Slack',
  FEISHU: '飞书',
  QQ: 'QQ',
  WECHAT: '个人微信',
  WECOM: '企业微信',
};

export const IM_CONNECTION_MODE_LABELS: Record<ImConnectionMode, string> = {
  EVENTS_API: 'Events API',
  SOCKET_MODE: 'Socket Mode',
  WEBHOOK: 'Webhook 回调',
  LONG_CONNECTION: '飞书长连接',
  WEBSOCKET: 'QQ WebSocket',
  WECOM_WS: '企业微信长连接',
  ILINK_POLLING: 'iLink 长轮询',
};

export const IM_CONNECTION_STATUS_LABELS: Record<ImConnectionStatus, string> = {
  DISABLED: '已停用',
  CONNECTING: '连接中',
  CONNECTED: '已连接',
  DISCONNECTED: '未连接',
  ERROR: '异常',
};

export const IM_CONNECTION_STATUS_TONE: Record<ImConnectionStatus, ImBadgeTone> = {
  DISABLED: 'secondary',
  CONNECTING: 'info',
  CONNECTED: 'success',
  DISCONNECTED: 'secondary',
  ERROR: 'destructive',
};

export const IM_ROUTE_TYPE_LABELS: Record<ImChannelRouteType, string> = {
  DM: '私聊',
  GROUP: '群组',
  CHANNEL: '频道',
};

export const IM_BINDING_METHOD_LABELS: Record<ImBindingMethod, string> = {
  LINK_CODE: '绑定码',
  OAUTH: 'OAuth 授权',
  QR: '扫码绑定',
};

export const IM_USER_BINDING_STATUS_LABELS: Record<ImUserBindingStatus, string> = {
  ACTIVE: '已绑定',
  REVOKED: '已解绑',
};

export const IM_USER_BINDING_STATUS_TONE: Record<ImUserBindingStatus, ImBadgeTone> = {
  ACTIVE: 'success',
  REVOKED: 'secondary',
};

export const WECHAT_QR_STATUS_LABELS: Record<WechatQrAuthStatus, string> = {
  PENDING: '等待扫码',
  SCANNED: '已扫码，等待确认',
  CONFIRMED: '已绑定',
  EXPIRED: '二维码已过期',
  FAILED: '授权失败',
};

export const WECHAT_QR_STATUS_TONE: Record<WechatQrAuthStatus, ImBadgeTone> = {
  PENDING: 'info',
  SCANNED: 'warning',
  CONFIRMED: 'success',
  EXPIRED: 'secondary',
  FAILED: 'destructive',
};

export const IM_ENDPOINT_PURPOSE_LABELS: Record<string, string> = {
  EVENTS: '事件回调',
  INTERACTIONS: '交互回调',
  CARD_CALLBACK: '卡片回调',
  OAUTH_CALLBACK: 'OAuth 回调',
};

/** 平台标签（未知值原样返回，避免契约扩展时显示空白）。 */
export function imPlatformLabel(platform: string): string {
  return IM_PLATFORM_LABELS[platform as ImPlatform] ?? platform;
}

export function imModeLabel(mode: string): string {
  return IM_CONNECTION_MODE_LABELS[mode as ImConnectionMode] ?? mode;
}

export function imConnectionStatusLabel(status: string): string {
  return IM_CONNECTION_STATUS_LABELS[status as ImConnectionStatus] ?? status;
}

export function imConnectionStatusTone(status: string): ImBadgeTone {
  return IM_CONNECTION_STATUS_TONE[status as ImConnectionStatus] ?? 'secondary';
}

export function imRouteTypeLabel(routeType: string): string {
  return IM_ROUTE_TYPE_LABELS[routeType as ImChannelRouteType] ?? routeType;
}

export function imBindingMethodLabel(method: string): string {
  return IM_BINDING_METHOD_LABELS[method as ImBindingMethod] ?? method;
}

export function imUserBindingStatusLabel(status: string): string {
  return IM_USER_BINDING_STATUS_LABELS[status as ImUserBindingStatus] ?? status;
}

export function imUserBindingStatusTone(status: string): ImBadgeTone {
  return IM_USER_BINDING_STATUS_TONE[status as ImUserBindingStatus] ?? 'secondary';
}

export function wechatQrStatusLabel(status: string): string {
  return WECHAT_QR_STATUS_LABELS[status as WechatQrAuthStatus] ?? status;
}

export function wechatQrStatusTone(status: string): ImBadgeTone {
  return WECHAT_QR_STATUS_TONE[status as WechatQrAuthStatus] ?? 'secondary';
}

export function imEndpointPurposeLabel(purpose: string): string {
  return IM_ENDPOINT_PURPOSE_LABELS[purpose] ?? purpose;
}

export function isWechatQrTerminal(status: WechatQrAuthStatus | string): boolean {
  return status === 'CONFIRMED' || status === 'EXPIRED' || status === 'FAILED';
}
