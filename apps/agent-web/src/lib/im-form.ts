import type {
  BotImChannelBindingData,
  CreateBotImChannelBindingInputData,
  CreateImAppConnectionInputData,
  ImAppConnectionData,
  ImChannelRouteType,
  ImChannelTestResultData,
  ImConnectivityTestResultData,
  ImConnectionMode,
  ImCredentialInputData,
  ImPlatform,
  UpdateBotImChannelBindingInputData,
  UpdateImAppConnectionInputData,
} from '@/graphql/types';
import { imChannelTestErrorMessage, imConnectivityErrorMessage } from './im-errors';

export const IM_CONNECTION_NAME_MAX = 64;
export const IM_CHANNEL_ID_MAX = 256;

/** 平台 → 合法接入模式矩阵（与 `servers/agent-api/src/services/im/im-platform-config.ts` 对齐）。 */
export const IM_PLATFORM_MODES: Record<ImPlatform, ImConnectionMode[]> = {
  SLACK: ['EVENTS_API', 'SOCKET_MODE'],
  FEISHU: ['WEBHOOK', 'LONG_CONNECTION'],
  QQ: ['WEBHOOK', 'WEBSOCKET'],
  WECOM: ['WECOM_WS', 'WEBHOOK'],
  WECHAT: ['ILINK_POLLING'],
};

export interface ImCredentialFieldDef {
  key: string;
  label: string;
  required: boolean;
}

export interface ImPublicConfigFieldDef {
  key: string;
  label: string;
  required: boolean;
  type: 'text' | 'boolean';
  placeholder?: string;
  hint?: string;
}

export interface ImAppConnectionFormValues {
  platform: ImPlatform;
  name: string;
  mode: ImConnectionMode;
  enabled: boolean;
  credentials: Record<string, string>;
  publicConfig: Record<string, string | boolean>;
}

export interface ImChannelBindingFormValues {
  appConnectionId: string;
  routeType: ImChannelRouteType;
  channelId: string;
  channelName: string;
  defaultDm: boolean;
  enabled: boolean;
  redactSensitiveContent: boolean;
}

export function imModesForPlatform(platform: ImPlatform): ImConnectionMode[] {
  return IM_PLATFORM_MODES[platform] ?? [];
}

export function imCredentialFieldsFor(
  platform: ImPlatform,
  mode: ImConnectionMode,
): ImCredentialFieldDef[] {
  switch (platform) {
    case 'SLACK':
      return [
        { key: 'botToken', label: 'Bot Token', required: true },
        { key: 'signingSecret', label: 'Signing Secret', required: true },
        { key: 'appToken', label: 'App Token', required: mode === 'SOCKET_MODE' },
        { key: 'clientSecret', label: 'Client Secret', required: false },
      ];
    case 'FEISHU':
      return [
        { key: 'appSecret', label: 'App Secret', required: true },
        { key: 'verificationToken', label: 'Verification Token', required: true },
        { key: 'encryptKey', label: 'Encrypt Key', required: false },
      ];
    case 'QQ':
      return [{ key: 'appSecret', label: 'App Secret', required: true }];
    case 'WECOM':
      return [
        { key: 'corpSecret', label: 'Corp Secret', required: true },
        { key: 'token', label: '回调 Token', required: true },
        { key: 'encodingAesKey', label: 'Encoding AES Key', required: true },
      ];
    case 'WECHAT':
    default:
      return [];
  }
}

export function imPublicConfigFieldsFor(platform: ImPlatform): ImPublicConfigFieldDef[] {
  switch (platform) {
    case 'SLACK':
      return [
        { key: 'clientId', label: 'Client ID（OAuth 绑定可选）', required: false, type: 'text' },
      ];
    case 'FEISHU':
      return [
        { key: 'appId', label: 'App ID', required: true, type: 'text', placeholder: 'cli_xxx' },
      ];
    case 'QQ':
      return [
        { key: 'appId', label: 'App ID', required: true, type: 'text' },
        {
          key: 'publicKey',
          label: '回调公钥（Ed25519，可选）',
          required: false,
          type: 'text',
          placeholder: '留空自动派生',
          hint: '留空时自动使用 App Secret 按 QQ 官方规范派生 Ed25519 公钥',
        },
        {
          key: 'interactiveButtons',
          label: '启用交互按钮（需平台支持）',
          required: false,
          type: 'boolean',
        },
      ];
    case 'WECOM':
      return [
        { key: 'corpId', label: 'Corp ID', required: true, type: 'text' },
        { key: 'agentId', label: 'Agent ID', required: true, type: 'text' },
      ];
    case 'WECHAT':
    default:
      return [];
  }
}

export function emptyImAppConnectionForm(platform: ImPlatform = 'SLACK'): ImAppConnectionFormValues {
  const mode = imModesForPlatform(platform)[0] ?? 'EVENTS_API';
  return {
    platform,
    name: '',
    mode,
    enabled: true,
    credentials: {},
    publicConfig: {},
  };
}

export function imAppConnectionFormFromConnection(
  connection: ImAppConnectionData,
): ImAppConnectionFormValues {
  const publicConfig: Record<string, string | boolean> = {};
  if (connection.publicConfig && typeof connection.publicConfig === 'object') {
    for (const [key, value] of Object.entries(
      connection.publicConfig as Record<string, unknown>,
    )) {
      if (typeof value === 'string') publicConfig[key] = value;
      else if (typeof value === 'boolean') publicConfig[key] = value;
      else if (typeof value === 'number') publicConfig[key] = String(value);
    }
  }
  return {
    platform: connection.platform,
    name: connection.name,
    mode: connection.mode,
    enabled: connection.enabled,
    credentials: {},
    publicConfig,
  };
}

/**
 * 表单本地校验（服务端仍保留权威校验）。
 * 更新凭据时未填写的键保留旧值，已配置键由 `configuredCredentials` 提供。
 */
export function validateImAppConnectionForm(
  values: ImAppConnectionFormValues,
  options: { isEdit?: boolean; configuredCredentials?: string[] } = {},
): string | null {
  const name = values.name.trim();
  if (name.length < 1 || name.length > IM_CONNECTION_NAME_MAX) {
    return `接入名称需为 1-${IM_CONNECTION_NAME_MAX} 个字符`;
  }
  if (!imModesForPlatform(values.platform).includes(values.mode)) {
    return '当前平台不支持所选接入模式';
  }
  if (values.platform === 'WECHAT') return null;

  const configured = new Set(options.configuredCredentials ?? []);
  for (const field of imCredentialFieldsFor(values.platform, values.mode)) {
    if (!field.required) continue;
    const next = (values.credentials[field.key] ?? '').trim();
    if (next) continue;
    if (options.isEdit && configured.has(field.key)) continue;
    return `请填写必填凭据：${field.label}`;
  }
  for (const field of imPublicConfigFieldsFor(values.platform)) {
    if (!field.required || field.type === 'boolean') continue;
    const value = values.publicConfig[field.key];
    if (typeof value !== 'string' || !value.trim()) {
      return `请填写 ${field.label}`;
    }
  }
  return null;
}

function collectCredentials(
  values: ImAppConnectionFormValues,
): ImCredentialInputData[] {
  if (values.platform === 'WECHAT') return [];
  const fields = imCredentialFieldsFor(values.platform, values.mode);
  const list: ImCredentialInputData[] = [];
  for (const field of fields) {
    const secret = values.credentials[field.key] ?? '';
    if (secret.trim()) list.push({ key: field.key, secret });
  }
  return list;
}

function collectPublicConfig(values: ImAppConnectionFormValues): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const field of imPublicConfigFieldsFor(values.platform)) {
    const raw = values.publicConfig[field.key];
    if (field.type === 'boolean') {
      if (typeof raw === 'boolean') result[field.key] = raw;
      continue;
    }
    if (typeof raw === 'string' && raw.trim()) result[field.key] = raw.trim();
  }
  return result;
}

export function buildCreateImAppConnectionInput(
  values: ImAppConnectionFormValues,
): CreateImAppConnectionInputData {
  return {
    platform: values.platform,
    name: values.name.trim(),
    mode: values.mode,
    enabled: values.enabled,
    publicConfig: collectPublicConfig(values),
    credentials: collectCredentials(values),
  };
}

export function buildUpdateImAppConnectionInput(
  values: ImAppConnectionFormValues,
): UpdateImAppConnectionInputData {
  const input: UpdateImAppConnectionInputData = {
    name: values.name.trim(),
    mode: values.mode,
    enabled: values.enabled,
    publicConfig: collectPublicConfig(values),
  };
  const credentials = collectCredentials(values);
  if (credentials.length > 0) input.credentials = credentials;
  return input;
}

/** 路由能力矩阵：个人微信仅 DM；其余平台支持 DM/GROUP/CHANNEL。 */
export function allowedImRouteTypes(platform: ImPlatform): ImChannelRouteType[] {
  return platform === 'WECHAT' ? ['DM'] : ['DM', 'GROUP', 'CHANNEL'];
}

export function isImDefaultDmAllowed(routeType: ImChannelRouteType): boolean {
  return routeType === 'DM';
}

export function isImRedactionForced(routeType: ImChannelRouteType): boolean {
  return routeType === 'GROUP' || routeType === 'CHANNEL';
}

export function resolveImChannelId(
  values: Pick<ImChannelBindingFormValues, 'routeType' | 'defaultDm' | 'channelId'>,
): string {
  if (values.routeType === 'DM' && values.defaultDm) return '*';
  return values.channelId.trim();
}

export function emptyImChannelBindingForm(
  appConnectionId = '',
  platform?: ImPlatform,
): ImChannelBindingFormValues {
  const routeType: ImChannelRouteType = 'DM';
  return {
    appConnectionId,
    routeType,
    channelId: '',
    channelName: '',
    defaultDm: platform === 'WECHAT',
    enabled: true,
    redactSensitiveContent: true,
  };
}

export function imChannelBindingFormFromBinding(
  binding: BotImChannelBindingData,
): ImChannelBindingFormValues {
  return {
    appConnectionId: binding.appConnectionId,
    routeType: binding.routeType,
    channelId: binding.channelId === '*' ? '' : binding.channelId,
    channelName: binding.channelName ?? '',
    defaultDm: binding.routeType === 'DM' && binding.channelId === '*',
    enabled: binding.enabled,
    redactSensitiveContent: binding.redactSensitiveContent,
  };
}

export function validateImChannelBindingForm(
  values: ImChannelBindingFormValues,
  options: {
    platform: ImPlatform;
    bindings?: BotImChannelBindingData[];
    editingId?: string | null;
  },
): string | null {
  if (!values.appConnectionId) return '请选择已启用的 IM 平台接入';
  if (options.platform === 'WECHAT' && values.routeType !== 'DM') {
    return '个人微信仅支持私聊路由';
  }
  if (!allowedImRouteTypes(options.platform).includes(values.routeType)) {
    return '当前平台不支持所选路由类型';
  }
  if (values.defaultDm && values.routeType !== 'DM') {
    return '默认私聊仅支持私聊路由';
  }
  if (isImRedactionForced(values.routeType) && !values.redactSensitiveContent) {
    return '公开频道/群组必须开启敏感内容脱敏';
  }
  const channelId = resolveImChannelId(values);
  if (!channelId) return '请填写频道/私聊标识';
  if (channelId.length > IM_CHANNEL_ID_MAX) {
    return `频道/私聊标识长度不能超过 ${IM_CHANNEL_ID_MAX} 个字符`;
  }
  if (channelId === '*' && values.routeType !== 'DM') {
    return '默认私聊（*）仅支持私聊路由';
  }
  if (channelId === '*') {
    const conflict = (options.bindings ?? []).some(
      (binding) =>
        binding.id !== options.editingId &&
        binding.appConnectionId === values.appConnectionId &&
        binding.routeType === 'DM' &&
        binding.channelId === '*',
    );
    if (conflict) return '该接入的默认私聊路由已被占用，请直接编辑已有绑定';
  }
  return null;
}

export function buildCreateBotImChannelBindingInput(
  values: ImChannelBindingFormValues,
): CreateBotImChannelBindingInputData {
  const channelName = values.channelName.trim();
  return {
    appConnectionId: values.appConnectionId,
    routeType: values.routeType,
    channelId: resolveImChannelId(values),
    channelName: channelName || null,
    enabled: values.enabled,
    redactSensitiveContent: isImRedactionForced(values.routeType)
      ? true
      : values.redactSensitiveContent,
  };
}

export function buildUpdateBotImChannelBindingInput(
  values: ImChannelBindingFormValues,
): UpdateBotImChannelBindingInputData {
  const channelName = values.channelName.trim();
  return {
    channelName: channelName || null,
    enabled: values.enabled,
    redactSensitiveContent: isImRedactionForced(values.routeType)
      ? true
      : values.redactSensitiveContent,
  };
}

export interface ImTestResultPresentation {
  ok: boolean;
  message: string;
  durationMs: number;
}

export function formatImConnectivityTestResult(
  result: ImConnectivityTestResultData,
): ImTestResultPresentation {
  if (result.success) {
    return {
      ok: true,
      message: result.errorMessage?.trim() || '连通性测试成功',
      durationMs: result.durationMs,
    };
  }
  return {
    ok: false,
    message: imConnectivityErrorMessage(result.errorCode, result.errorMessage),
    durationMs: result.durationMs,
  };
}

export function formatImChannelTestResult(
  result: ImChannelTestResultData,
): ImTestResultPresentation {
  if (result.success) {
    return {
      ok: true,
      message: result.errorMessage?.trim() || '测试消息已发送',
      durationMs: result.durationMs,
    };
  }
  return {
    ok: false,
    message: imChannelTestErrorMessage(result.errorCode, result.errorMessage),
    durationMs: result.durationMs,
  };
}
