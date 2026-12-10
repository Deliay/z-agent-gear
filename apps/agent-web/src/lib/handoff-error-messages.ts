/**
 * 跨 Harness 会话接力错误码 → 简体中文文案。
 *
 * 服务端错误码口径见技术方案 §3.4 / 实现计划 §3.3；未知错误统一中文兜底，
 * 不把英文内部文案透出给用户。
 */
export const HANDOFF_ERROR_MESSAGES: Record<string, string> = {
  'Session not found': '源会话不存在或无权访问',
  'session is ended': '会话已结束或只读，无法交接',
  HANDOFF_TARGET_UNAVAILABLE: '目标 Agent 当前不可用，请刷新后重试',
  HANDOFF_SOURCE_UNAVAILABLE: '源会话暂不可交接（上下文未就绪或无工作目录）',
  HANDOFF_SOURCE_UNSUPPORTED: '工作流节点会话与工作组角色会话不支持交接',
  HANDOFF_CONTEXT_DELIVERY_FAILED: '交接上下文送达失败，请稍后重试',
  BAD_USER_INPUT: '交接参数不合法，请检查后重试',
};

export const HANDOFF_ERROR_FALLBACK = '交接失败，请稍后重试';

/** 从 Apollo/Error 中提取错误码并映射为中文文案。 */
export function handoffErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return HANDOFF_ERROR_MESSAGES[message] ?? HANDOFF_ERROR_FALLBACK;
}
