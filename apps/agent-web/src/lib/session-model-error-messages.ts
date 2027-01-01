import { mapBotErrorMessage } from './bot-error-messages';

const SESSION_MODEL_ERROR_CODES = new Set([
  'MODEL_NOT_FOUND',
  'MODEL_NOT_PRICED',
  'INSUFFICIENT_BALANCE',
  'MODEL_UNAVAILABLE',
]);

/**
 * 托管会话模型错误分类（AcpMessage.type='error'.content.text）展示映射。
 * 仅精确匹配四类分类返回中文提示，其余文本原样返回（不命中前缀/不套用兜底）。
 */
export function formatSessionModelError(raw: string): string {
  const code = raw.trim();
  if (!SESSION_MODEL_ERROR_CODES.has(code)) return raw;
  return mapBotErrorMessage(code) ?? raw;
}
