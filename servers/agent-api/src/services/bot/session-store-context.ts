import { runWithWorkspace } from '../workspace-context.js';
import { workspaceService } from '../workspace-service.js';
import { BOT_ERRORS, createBotError } from './bot-errors.js';

/**
 * 受控窄系统写边界：仅包裹托管 Bot 会话的 `Session` 行自身创建/状态迁移/元数据写入，
 * 函数返回即退出。禁止包裹工具执行、Bot/记忆/项目文件写入。
 */
export async function runWithSessionStoreContext<T>(
  workspaceId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const sysContext = await workspaceService.systemWorkspaceContext(workspaceId);
  return runWithWorkspace(sysContext, fn);
}

/**
 * 强制校验 Bot 会话个人归属（覆盖 HOSTED_TOOL_LOOP、PROJECT、WORKSPACE+CONTROLLER）。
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
