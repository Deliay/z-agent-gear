/**
 * IM 域服务端错误码/文案 → 简体中文可读提示唯一映射。
 *
 * 白名单逐字对齐 `contracts/im-integration.graphql` 头部错误码/文案清单；
 * 未知错误统一中文兜底，不透出内部堆栈或英文内部文案。
 */

const ERROR_MESSAGES: Array<[prefix: string, message: string]> = [
  ['Not authenticated', '未登录，请重新登录后重试'],
  ['workspace not found', '工作区不存在或无权访问'],
  ['global workspace is read-only', '全局工作区为只读，无法执行写操作'],
  ['IM_ADMIN_REQUIRED', '仅租户管理员可管理 IM 集成'],
  ['Im connection not found', 'IM 接入不存在或无权访问'],
  ['IM_INVALID_CONNECTION_MODE', '当前平台不支持所选接入模式'],
  ['IM_INVALID_CONFIGURATION', 'IM 接入配置无效，请检查后重试'],
  ['im credentials required', '请填写该平台模式所需的凭据'],
  ['im credential key invalid', '存在无效的凭据键名'],
  ['Im connection not enabled', 'IM 接入未启用'],
  ['IM_CONNECTIVITY_TEST_FAILED', '连通性测试失败，请检查接入配置'],
  ['IM_LINK_CODE_INVALID', '绑定码无效或已过期'],
  ['IM_BINDING_NOT_FOUND', 'IM 账号绑定不存在或无权访问'],
  ['IM_BINDING_CONFLICT', '该 IM 账号已绑定其他用户'],
  ['BOT_IM_CHANNEL_CONFLICT', '该路由已绑定到其他 Bot，或默认私聊已被占用'],
  ['Bot not found', 'Bot 不存在或无权访问'],
  ['IM_WECHAT_DM_ONLY', '个人微信仅支持私聊路由'],
  ['IM_PUBLIC_CHANNEL_REDACTION_REQUIRED', '公开频道/群组必须开启敏感内容脱敏'],
  ['IM_CHANNEL_ID_INVALID', '频道/私聊标识无效'],
  ['IM_WORKSPACE_ACCESS_DENIED', '无权访问该工作区'],
  ['im channel binding not found', 'IM 频道绑定不存在或无权访问'],
  ['IM_CHANNEL_TEST_FAILED', '测试消息发送失败'],
  ['IM_QR_AUTH_NOT_FOUND', '扫码授权会话不存在或无权访问'],
  ['IM_QR_AUTH_EXPIRED', '二维码已过期，请重新生成'],
  ['IM_OAUTH_NOT_SUPPORTED', '该平台不支持 OAuth 绑定'],
  ['IM_PLATFORM_MISMATCH', '平台不匹配，请确认绑定目标与平台一致'],
  ['IM_NOT_SUPPORTED', '当前操作不受支持'],
  ['WORKSPACE_READ_ONLY', '全局工作区为只读，无法执行写操作'],
  ['permission denied', '没有权限执行该操作'],
  ['not found', '资源不存在或无权访问'],
];

export function extractImErrorRaw(error: unknown): string {
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return '';
  const candidate = error as {
    message?: unknown;
    graphQLErrors?: Array<{ message?: unknown; extensions?: { code?: unknown } }>;
    networkError?: { message?: unknown } | null;
    cause?: unknown;
  };
  if (Array.isArray(candidate.graphQLErrors)) {
    for (const item of candidate.graphQLErrors) {
      if (typeof item?.message === 'string' && item.message.trim()) return item.message;
      const code = item?.extensions?.code;
      if (typeof code === 'string' && code.trim()) return code;
    }
  }
  if (typeof candidate.message === 'string' && candidate.message.trim()) {
    return candidate.message;
  }
  const causeMessage = extractImErrorRaw(candidate.cause);
  if (causeMessage) return causeMessage;
  if (typeof candidate.networkError?.message === 'string') return candidate.networkError.message;
  return '';
}

export function mapImErrorMessage(rawMessage: string): string | null {
  const message = rawMessage.trim();
  if (!message) return null;
  for (const [prefix, mapped] of ERROR_MESSAGES) {
    if (message === prefix || message.startsWith(prefix)) return mapped;
  }
  return null;
}

/** 从任意 Apollo/GraphQL/网络错误提取中文可读提示。 */
export function imErrorMessage(error: unknown, fallback = '操作失败，请重试'): string {
  const raw = extractImErrorRaw(error);
  if (!raw) return fallback;
  const mapped = mapImErrorMessage(raw);
  if (mapped) return mapped;
  // 已是中文的浅层提示（如服务端返回的详细说明或前端本地校验错误）保留原文
  if (/[\u4e00-\u9fff]/.test(raw)) return raw;
  return fallback;
}

/** 连通性测试结果（`ImConnectivityTestResult`）→ 中文提示（脱敏，不展示 token）。 */
export function imConnectivityErrorMessage(
  errorCode: string | null | undefined,
  errorMessage?: string | null,
  fallback = '连通性测试失败，请检查接入配置',
): string {
  if (errorMessage && errorMessage.trim()) {
    return imErrorMessage(errorMessage, fallback);
  }
  if (errorCode && errorCode.trim()) {
    return imErrorMessage(errorCode, fallback);
  }
  return fallback;
}

/** 频道测试结果（`ImChannelTestResult`）→ 中文提示。 */
export function imChannelTestErrorMessage(
  errorCode: string | null | undefined,
  errorMessage?: string | null,
  fallback = '测试消息发送失败',
): string {
  if (errorMessage && errorMessage.trim()) {
    return imErrorMessage(errorMessage, fallback);
  }
  if (errorCode && errorCode.trim()) {
    return imErrorMessage(errorCode, fallback);
  }
  return fallback;
}

/**
 * 个人微信扫码弹窗 `startWechatQrAuth` 失败提示。
 *
 * `IM_QR_AUTH_NOT_FOUND` 在 start 阶段语义为申请/渲染二维码失败，使用扫码专用文案；
 * 其余错误（如 `Im connection not enabled`）沿用全局映射。
 */
export function wechatQrStartErrorMessage(
  error: unknown,
  fallback = '生成授权二维码失败，请稍后重试',
): string {
  if (extractImErrorRaw(error).includes('IM_QR_AUTH_NOT_FOUND')) return fallback;
  return imErrorMessage(error, fallback);
}

/**
 * 个人微信扫码弹窗 `FAILED` 终态 `errorCode` 提示。
 *
 * `IM_CONNECTIVITY_TEST_FAILED` 在扫码场景映射为「授权失败，请重新生成二维码」，
 * 不改变全局 `imErrorMessage` 对管理员连通性测试的固定文案。
 */
export function wechatQrFailureMessage(
  errorCode: string | null | undefined,
  fallback = '授权失败，请重新生成二维码',
): string {
  if (errorCode === 'IM_CONNECTIVITY_TEST_FAILED') return '授权失败，请重新生成二维码';
  return imErrorMessage(errorCode, fallback);
}
