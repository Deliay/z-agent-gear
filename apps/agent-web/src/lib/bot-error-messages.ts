/**
 * Bot 域服务端错误码/文案 → 简体中文可读提示唯一映射。
 *
 * 白名单逐字对齐 `contracts/bot.graphql` 头部错误码/文案清单与
 * `servers/agent-api/src/graphql/resolvers/bot.ts` 错误透传口径；
 * 未知错误统一中文兜底，不透出内部堆栈或英文内部文案。
 */

const ERROR_MESSAGES: Array<[prefix: string, message: string]> = [
  ['Not authenticated', '未登录，请重新登录后重试'],
  ['workspace not found', '工作区不存在或无权访问'],
  ['global workspace is read-only', '全局工作区为只读，无法执行写操作'],
  ['WORKSPACE_READ_ONLY', '全局工作区为只读，无法执行该操作'],
  ['Bot not found', 'Bot 不存在或无权访问'],
  ['Bot slug already exists', '短标识已被占用，请更换后重试'],
  ['invalid bot slug', '短标识格式不正确：仅允许小写字母、数字与连字符，长度 1~64，且需以字母或数字开头'],
  ['invalid bot name', 'Bot 名称无效：长度需为 1~64 个字符'],
  ['invalid bot description', 'Bot 描述超出长度限制'],
  ['invalid bot avatar', '头像地址格式无效'],
  ['invalid bot soul', '人设内容超出长度限制'],
  ['invalid tool group:', '工具组无效：'],
  ['project bot requires controller and working directory', '项目 Bot 必须绑定控制器与工作目录'],
  ['workspace bot hosted runtime must not bind controller', '服务端托管的工作区 Bot 不应绑定控制器'],
  ['workspace bot requires controller and working directory', '控制器运行的工作区 Bot 必须绑定控制器与工作目录'],
  ['REPO_WRITE_CONFIRMATION_REQUIRED', '请先确认将人设与长期记忆写入项目仓库 .zag/bots/ 目录'],
  ['controller not found', '控制器不存在或无权访问'],
  ['working directory not found', '工作目录不存在或无权访问'],
  ['harness not available:', 'Harness 不可用：'],
  ['model not found', '模型不存在或无权访问'],
  ['bot memory not found', 'Bot 记忆不存在'],
  ['workspace bot memory not supported for project bot', '项目 Bot 不支持工作区独立记忆'],
  ['project bot memory not supported for workspace bot', '工作区 Bot 不支持项目 Bot 记忆'],
  ['MEMORY_VERSION_CONFLICT', '记忆已被更新，请刷新后重试'],
  ['memory content too large', '记忆内容超过上限（200,000 字符）'],
  ['memory version not found', '目标记忆版本不存在'],
  ['distill proposal expired', '提炼预览已过期，请重新生成预览'],
  ['distill proposal mismatch', '提炼预览与当前内容不一致，请重新生成预览'],
  ['CONTROLLER_OFFLINE', '控制器离线，请启动控制器后重试'],
  ['controller offline', '控制器离线，请启动控制器后重试'],
  ['unsupported controller version', '控制器版本过旧，请升级 agent-gear 后重试'],
  ['CLOUD_HOST_WAKE_IN_PROGRESS', '云电脑唤醒中，请稍后重试'],
  ['CLOUD_HOST_WAKE_FAILED', '云电脑唤醒失败，请稍后重试'],
  ['WORKING_DIRECTORY_NOT_FOUND', '工作目录不存在或无权访问'],
  ['CONTROLLER_NOT_FOUND', '控制器不存在或无权访问'],
  ['HARNESS_NOT_AVAILABLE', 'Harness 不可用，请检查控制器配置'],
  ['session is ended', '会话已结束，请重新打开 Bot 对话'],
  ['Session not found', '会话不存在或无权访问'],
  ['workspace is not empty', '工作区非空，无法删除'],
  ['INSUFFICIENT_BALANCE', '账户余额不足或账户不可用，请充值或联系管理员后重试'],
  ['MODEL_UNAVAILABLE', '模型不可用，请检查模型配置后重试'],
  ['MODEL_NOT_FOUND', '当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型'],
  ['MODEL_NOT_PRICED', '当前模型尚未配置完整定价，请联系管理员补全后重试'],
  ['bot memory tool unavailable', '当前 Bot 不支持记忆工具'],
  ['sha256_mismatch', '记忆文件已被修改，请刷新后重试'],
  ['not found', '资源不存在或无权访问'],
  ['permission denied', '没有权限执行该操作'],
  ['file too large', '文件超出大小限制'],
  ['path out of bounds', '文件路径超出允许范围'],
  ['invalid slug', '短标识格式不正确'],
  ['invalid file', '仅支持 SOUL.md 与 MEMORY.md'],
];

export function extractBotErrorRaw(error: unknown): string {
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
  const causeMessage = extractBotErrorRaw(candidate.cause);
  if (causeMessage) return causeMessage;
  if (typeof candidate.networkError?.message === 'string') return candidate.networkError.message;
  return '';
}

export function mapBotErrorMessage(rawMessage: string): string | null {
  const message = rawMessage.trim();
  if (!message) return null;
  for (const [prefix, mapped] of ERROR_MESSAGES) {
    if (message === prefix) return mapped;
    if (message.startsWith(prefix)) {
      if (prefix.endsWith(':') || prefix.endsWith(':')) {
        const detail = message.slice(prefix.length).trim();
        return detail ? `${mapped}${detail}` : mapped;
      }
      return mapped;
    }
  }
  return null;
}

/** 从任意 Apollo/GraphQL/网络错误提取中文可读提示。 */
export function botErrorMessage(error: unknown, fallback = '操作失败，请重试'): string {
  const raw = extractBotErrorRaw(error);
  if (!raw) return fallback;
  const mapped = mapBotErrorMessage(raw);
  if (mapped) return mapped;
  // 已是中文的浅层提示（如前端本地校验错误）保留原文
  if (/[\u4e00-\u9fff]/.test(raw)) return raw;
  return fallback;
}

/** `openBotSession` payload 错误码/文案映射（优先 errorCode 白名单）。 */
export function botOpenSessionErrorMessage(
  errorCode: string | null | undefined,
  errorMessage?: string | null,
): string {
  if (errorCode) {
    const mapped = mapBotErrorMessage(errorCode);
    if (mapped) return mapped;
  }
  if (errorMessage && errorMessage.trim()) {
    const mapped = mapBotErrorMessage(errorMessage);
    if (mapped) return mapped;
  }
  return '打开 Bot 会话失败，请稍后重试';
}
