/**
 * 交互式 PTY 终端错误码 / 文案单一出处（Issue #725）。
 *
 * 契约见 `contracts/pty-websocket.md` §4：`pty:error.code` 与 `connect_error.message`
 * 均按本表映射为面向用户的中文提示；组件不得散落硬编码文案。
 */

/** 服务端 `pty:error` 错误码（契约冻结口径） */
export type PtyErrorCode =
  | 'TOKEN_INVALID'
  | 'SESSION_MISMATCH'
  | 'PTY_LIMIT_SESSION'
  | 'PTY_LIMIT_CONTROLLER'
  | 'PTY_UNAVAILABLE'
  | 'PTY_NOT_FOUND'
  | 'SPAWN_FAILED'
  | 'RATE_LIMITED'
  | 'OUTPUT_DROPPED'
  | 'IDLE_TIMEOUT';

export const PTY_ERROR_MESSAGES: Record<PtyErrorCode, string> = {
  TOKEN_INVALID: '终端连接凭证已失效，请重新开启终端',
  SESSION_MISMATCH: '终端会话不匹配，请重新开启终端',
  PTY_LIMIT_SESSION: '当前会话最多同时开启 2 个终端',
  PTY_LIMIT_CONTROLLER: '当前控制器的终端数量已达上限，请稍后再试',
  PTY_UNAVAILABLE: '当前控制器不支持交互式终端',
  PTY_NOT_FOUND: '终端已结束',
  SPAWN_FAILED: '终端启动失败，请重试',
  RATE_LIMITED: '输入过快，部分内容已丢弃',
  OUTPUT_DROPPED: '输出可能缺失',
  IDLE_TIMEOUT: '长时间无输入，终端已自动回收，可重新开启',
};

const FALLBACK_ERROR_MESSAGE = '终端连接异常，请重试';

/** `pty:error.code` → 用户文案（未知码回落通用文案） */
export function ptyErrorMessage(code: string | null | undefined): string {
  if (code && Object.prototype.hasOwnProperty.call(PTY_ERROR_MESSAGES, code)) {
    return PTY_ERROR_MESSAGES[code as PtyErrorCode];
  }
  return FALLBACK_ERROR_MESSAGE;
}

/** `pty:exit.reason` → 用户文案（自然退出返回 null，无额外提示） */
export function ptyExitReasonMessage(reason: string | null | undefined): string | null {
  if (!reason) return null;
  if (reason === 'idle_timeout') return PTY_ERROR_MESSAGES.IDLE_TIMEOUT;
  if (reason === 'session_ended') return '会话已结束，终端已关闭';
  if (reason === 'controller_disconnected') return '控制器连接已断开，终端已关闭';
  return null;
}

/**
 * 令牌签发 GraphQL 错误 → 用户文案（服务端逐字文案为事实源，见提案 §3.1）。
 * 白名单外统一通用文案，不透传内部错误细节。
 */
export function ptyTokenErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('session is ended')) return '会话已结束，无法开启终端';
  if (message.includes('pty is not available')) return '当前控制器不支持交互式终端';
  if (message.includes('pty endpoint is not configured')) return '终端服务未配置，请联系管理员';
  if (message.includes('Session not found')) return '会话不存在或无权访问';
  return '终端开启失败，请重试';
}

/** 进程退出展示：优先退出码，其次信号，均缺失时显示「已退出」 */
export function ptyExitLabel(exitCode: number | null | undefined, signal: string | null | undefined): string {
  if (typeof exitCode === 'number') return `退出码 ${exitCode}`;
  if (signal) return `信号 ${signal}`;
  return '已退出';
}
