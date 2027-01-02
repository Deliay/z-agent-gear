import { config } from '../../config/index.js';
import {
  IM_CONNECTION_MODES,
  type ImConnectionMode,
  type ImPlatform,
} from '../../models/im-app-connection.js';
import { IM_ERRORS, createImError } from './im-errors.js';

export const IM_BINDING_METHODS_BY_PLATFORM: Record<ImPlatform, Array<'LINK_CODE' | 'OAUTH' | 'QR'>> = {
  SLACK: ['LINK_CODE', 'OAUTH'],
  FEISHU: ['LINK_CODE', 'OAUTH'],
  QQ: ['LINK_CODE'],
  WECOM: ['LINK_CODE'],
  WECHAT: ['QR'],
};

export const PLATFORM_MODES: Record<ImPlatform, ImConnectionMode[]> = {
  SLACK: ['EVENTS_API', 'SOCKET_MODE'],
  FEISHU: ['WEBHOOK', 'LONG_CONNECTION'],
  QQ: ['WEBHOOK', 'WEBSOCKET'],
  WECOM: ['WECOM_WS', 'WEBHOOK'],
  WECHAT: ['ILINK_POLLING'],
};

export const PLATFORM_DISPLAY_NAMES: Record<ImPlatform, string> = {
  SLACK: 'Slack',
  FEISHU: '飞书',
  QQ: 'QQ',
  WECOM: '企业微信',
  WECHAT: '个人微信',
};

export const CREDENTIAL_KEYS: Record<ImPlatform, string[]> = {
  SLACK: ['botToken', 'signingSecret', 'appToken', 'clientSecret'],
  FEISHU: ['appSecret', 'verificationToken', 'encryptKey'],
  QQ: ['appSecret'],
  WECOM: ['corpSecret', 'token', 'encodingAesKey'],
  WECHAT: [],
};

export const PUBLIC_CONFIG_KEYS: Record<ImPlatform, string[]> = {
  SLACK: ['clientId'],
  FEISHU: ['appId'],
  QQ: ['appId', 'publicKey', 'interactiveButtons'],
  WECOM: ['corpId', 'agentId'],
  WECHAT: [],
};

export const REQUIRED_PUBLIC_CONFIG_KEYS: Record<ImPlatform, string[]> = {
  SLACK: [],
  FEISHU: ['appId'],
  QQ: ['appId'],
  WECOM: ['corpId', 'agentId'],
  WECHAT: [],
};

/** 按实际配置判断 OAuth 是否可用（Slack 必须有 clientId + clientSecret；飞书有 appId + appSecret） */
export function isOAuthConfigured(
  platform: ImPlatform,
  publicConfig: Record<string, unknown> | null | undefined,
  credentials: string[] | Record<string, string> | null | undefined,
): boolean {
  const has = (key: string): boolean => {
    if (Array.isArray(credentials)) return credentials.includes(key);
    if (!credentials || typeof credentials !== 'object') return false;
    return Boolean(credentials[key] && String(credentials[key]).trim());
  };
  if (platform === 'SLACK') {
    return Boolean(String(publicConfig?.clientId ?? '').trim()) && has('clientSecret');
  }
  if (platform === 'FEISHU') {
    return Boolean(String(publicConfig?.appId ?? '').trim()) && has('appSecret');
  }
  return false;
}

export function requiredCredentialKeys(platform: ImPlatform, mode: ImConnectionMode): string[] {
  switch (platform) {
    case 'SLACK':
      return mode === 'SOCKET_MODE'
        ? ['botToken', 'signingSecret', 'appToken']
        : ['botToken', 'signingSecret'];
    case 'FEISHU':
      return ['appSecret', 'verificationToken'];
    case 'QQ':
      return ['appSecret'];
    case 'WECOM':
      return ['corpSecret', 'token', 'encodingAesKey'];
    case 'WECHAT':
      return [];
    default:
      return [];
  }
}

export function assertPlatformMode(platform: ImPlatform, mode: ImConnectionMode): void {
  if (!PLATFORM_MODES[platform]?.includes(mode)) {
    throw createImError(IM_ERRORS.invalidConnectionMode);
  }
}

export function validateCredentialKeys(
  platform: ImPlatform,
  credentials: Array<{ key: string; secret: string }> | null | undefined,
): void {
  const allowed = new Set(CREDENTIAL_KEYS[platform]);
  const seen = new Set<string>();
  const entries = credentials ?? [];
  // 第一轮：先完成全部 key 校验（非空/白名单/去重），确保含 botSecret/未知键的
  // 混合提交（即使前项 secret 空白）稳定命中 im credential key invalid。
  for (const entry of entries) {
    const key = String(entry?.key ?? '');
    if (!key || !allowed.has(key) || seen.has(key)) {
      throw createImError(IM_ERRORS.credentialKeyInvalid);
    }
    seen.add(key);
  }
  // 第二轮：再校验全部 secret 非空白。
  for (const entry of entries) {
    if (!String(entry?.secret ?? '').trim()) {
      throw createImError(IM_ERRORS.credentialsRequired);
    }
  }
}

export function assertRequiredCredentials(
  platform: ImPlatform,
  mode: ImConnectionMode,
  credentialsMap: Record<string, string>,
): void {
  for (const key of requiredCredentialKeys(platform, mode)) {
    if (!credentialsMap[key] || !String(credentialsMap[key]).trim()) {
      throw createImError(IM_ERRORS.credentialsRequired);
    }
  }
}

export function validatePublicConfig(
  platform: ImPlatform,
  rawPublicConfig: unknown,
): Record<string, unknown> {
  if (rawPublicConfig === null || rawPublicConfig === undefined) {
    rawPublicConfig = {};
  }
  if (typeof rawPublicConfig !== 'object' || Array.isArray(rawPublicConfig)) {
    throw createImError(IM_ERRORS.invalidConfiguration);
  }
  const configObject = { ...(rawPublicConfig as Record<string, unknown>) };
  const allowed = new Set(PUBLIC_CONFIG_KEYS[platform]);
  for (const key of Object.keys(configObject)) {
    if (!allowed.has(key)) throw createImError(IM_ERRORS.invalidConfiguration);
  }
  for (const [key, value] of Object.entries(configObject)) {
    if (value === null || value === undefined || value === '') {
      delete configObject[key];
      continue;
    }
    if (typeof value === 'boolean') continue;
    if (typeof value !== 'string' && typeof value !== 'number') {
      throw createImError(IM_ERRORS.invalidConfiguration);
    }
    if (typeof value === 'string' && value.length > 1024) {
      throw createImError(IM_ERRORS.invalidConfiguration);
    }
  }
  for (const key of REQUIRED_PUBLIC_CONFIG_KEYS[platform]) {
    if (configObject[key] === undefined || configObject[key] === null || configObject[key] === '') {
      throw createImError(IM_ERRORS.invalidConfiguration);
    }
  }
  return configObject;
}

export interface ImPlatformCapabilities {
  nativeThread: boolean;
  editMessage: boolean;
  interactiveButtons: boolean;
  templateCard: boolean;
  supportsCards: boolean;
  supportsOAuth: boolean;
  supportsLinkCode: boolean;
  supportsQrAuth: boolean;
  passiveWindow: boolean;
  activeQuota: boolean;
  requiresContextToken: boolean;
}

export function getPlatformCapabilities(platform: ImPlatform): ImPlatformCapabilities {
  switch (platform) {
    case 'SLACK':
      return {
        nativeThread: true,
        editMessage: true,
        interactiveButtons: true,
        templateCard: false,
        supportsCards: true,
        supportsOAuth: true,
        supportsLinkCode: true,
        supportsQrAuth: false,
        passiveWindow: false,
        activeQuota: false,
        requiresContextToken: false,
      };
    case 'FEISHU':
      return {
        nativeThread: true,
        editMessage: true,
        interactiveButtons: true,
        templateCard: false,
        supportsCards: true,
        supportsOAuth: true,
        supportsLinkCode: true,
        supportsQrAuth: false,
        passiveWindow: false,
        activeQuota: false,
        requiresContextToken: false,
      };
    case 'QQ':
      return {
        nativeThread: false,
        editMessage: false,
        interactiveButtons: true,
        templateCard: false,
        supportsCards: true,
        supportsOAuth: false,
        supportsLinkCode: true,
        supportsQrAuth: false,
        passiveWindow: true,
        activeQuota: true,
        requiresContextToken: false,
      };
    case 'WECOM':
      return {
        nativeThread: false,
        editMessage: true,
        interactiveButtons: true,
        templateCard: true,
        supportsCards: true,
        supportsOAuth: false,
        supportsLinkCode: true,
        supportsQrAuth: false,
        passiveWindow: false,
        activeQuota: false,
        requiresContextToken: false,
      };
    case 'WECHAT':
      return {
        nativeThread: false,
        editMessage: false,
        interactiveButtons: false,
        templateCard: false,
        supportsCards: false,
        supportsOAuth: false,
        supportsLinkCode: false,
        supportsQrAuth: true,
        passiveWindow: false,
        activeQuota: false,
        requiresContextToken: true,
      };
    default:
      return {
        nativeThread: false,
        editMessage: false,
        interactiveButtons: false,
        templateCard: false,
        supportsCards: false,
        supportsOAuth: false,
        supportsLinkCode: false,
        supportsQrAuth: false,
        passiveWindow: false,
        activeQuota: false,
        requiresContextToken: false,
      };
  }
}

export function isCallbackMode(platform: ImPlatform, mode: ImConnectionMode): boolean {
  return (
    (platform === 'SLACK' && mode === 'EVENTS_API') ||
    (platform === 'FEISHU' && mode === 'WEBHOOK') ||
    (platform === 'QQ' && mode === 'WEBHOOK') ||
    (platform === 'WECOM' && mode === 'WEBHOOK')
  );
}

export interface ImCallbackEndpoint {
  purpose: string;
  url: string;
}

export function buildCallbackEndpoints(
  connection: { _id?: unknown; id?: string; platform: ImPlatform; mode: ImConnectionMode },
): ImCallbackEndpoint[] {
  const id = String(connection._id ?? connection.id ?? '');
  const base = config.publicBaseUrl.replace(/\/+$/, '');
  const oauthEndpoint = getPlatformCapabilities(connection.platform).supportsOAuth
    ? [{ purpose: 'OAUTH_CALLBACK', url: `${base}/api/im/oauth/${id}/callback` }]
    : [];
  if (connection.platform === 'SLACK' && connection.mode === 'EVENTS_API') {
    return [
      { purpose: 'EVENTS', url: `${base}/api/im/${id}/slack/events` },
      { purpose: 'INTERACTIONS', url: `${base}/api/im/${id}/slack/interactions` },
      ...oauthEndpoint,
    ];
  }
  if (connection.platform === 'FEISHU' && connection.mode === 'WEBHOOK') {
    return [
      { purpose: 'EVENTS', url: `${base}/api/im/${id}/feishu/events` },
      { purpose: 'CARD_CALLBACK', url: `${base}/api/im/${id}/feishu/card-callback` },
      ...oauthEndpoint,
    ];
  }
  if (connection.platform === 'QQ' && connection.mode === 'WEBHOOK') {
    return [{ purpose: 'EVENTS', url: `${base}/api/im/${id}/qq/events` }];
  }
  if (connection.platform === 'WECOM' && connection.mode === 'WEBHOOK') {
    return [{ purpose: 'EVENTS', url: `${base}/api/im/${id}/wecom/events` }];
  }
  return [];
}

export function buildOAuthCallbackUrl(connectionId: string): string {
  const base = config.publicBaseUrl.replace(/\/+$/, '');
  return `${base}/api/im/oauth/${connectionId}/callback`;
}

export function platformSupportsMode(platform: ImPlatform, mode: string): boolean {
  return (IM_CONNECTION_MODES as readonly string[]).includes(mode) && PLATFORM_MODES[platform]?.includes(mode as ImConnectionMode);
}

export function assertPlatformCapability(
  platform: ImPlatform,
  capability: 'supportsOAuth' | 'supportsLinkCode' | 'supportsQrAuth',
): void {
  if (!getPlatformCapabilities(platform)[capability]) {
    throw createImError(
      capability === 'supportsOAuth' ? IM_ERRORS.oauthNotSupported : IM_ERRORS.notSupported,
    );
  }
}
