import { BOT_ERRORS, createBotError } from './bot-errors.js';

/**
 * Bot 会话个人归属判定（叶子模块：不依赖 workspace-service，供会话服务与受控写边界复用）。
 * 非 Bot 会话恒为 true；Bot 会话必须由发起用户本人持有。
 */
export function isBotSessionOwnedBy(
  session: { botId?: unknown; userId?: unknown },
  userId: string,
): boolean {
  if (session.botId == null) return true;
  return String(session.userId) === String(userId);
}

export function assertBotSessionOwned(
  session: { botId?: unknown; userId?: unknown },
  userId: string,
): void {
  if (!isBotSessionOwnedBy(session, userId)) {
    throw createBotError(BOT_ERRORS.sessionNotFound);
  }
}
