/**
 * 轮次级回滚错误文案单一来源（#721）。
 *
 * 契约口径：服务端错误码/内部错误不直接透出给用户；白名单命中给中文可读文案，
 * 已本地化的中文错误可透传，其余统一中文兜底（避免 `internal error` / `Session not found`
 * 等英文原文泄露到界面）。
 */

export const REVERT_ERROR_MESSAGES: Record<string, string> = {
  'checkpoint not found': '快照不存在或已被清理，请刷新后重试。',
  'checkpoint is not revertible': '该快照不支持回滚。',
  'checkpoint has no turn message': '该轮次缺少原始消息，无法回填；可手动输入后重新发送。',
  'Session not found': '会话不存在或无权访问。',
  'session is ended': '会话已结束，无法回滚。',
  'session is not idling': '会话正在运行，请稍后再试。',
  'checkpoint preview unavailable': '预览不可用（控制器离线或超时），无法安全回滚。',
  'workspace is shared by other active sessions': '当前工作目录被其他活跃会话共享，请改用 Worktree 会话。',
  'revert in progress': '回滚正在进行中，请稍候。',
  'undo is only available for code-only revert': '该回滚不支持撤销。',
};

const CJK_REGEX = /[\u4e00-\u9fff]/;

/**
 * 错误文本 → 用户可读文案。
 * - 白名单命中：返回固定中文文案；
 * - 已是中文（后端本地化错误）：原文透传；
 * - 未知英文/内部错误：返回 fallback，绝不回显原文。
 */
export function mapRevertErrorText(
  message: string | null | undefined,
  fallback = '回滚失败，请稍后重试。',
): string {
  if (!message) return fallback;
  const mapped = REVERT_ERROR_MESSAGES[message];
  if (mapped) return mapped;
  if (CJK_REGEX.test(message)) return message;
  return fallback;
}

/** GraphQL/Mutation 抛错 → 用户可读文案 */
export function getRevertErrorMessage(error: unknown): string {
  const message = error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : '';
  return mapRevertErrorText(message);
}

/** `RevertCheckpointPayload.error`（payload.success=false）→ 用户可读文案 */
export function getRevertPayloadErrorMessage(error: string | null | undefined): string {
  return mapRevertErrorText(error, '回滚失败，代码已自动恢复到回滚前状态。');
}
