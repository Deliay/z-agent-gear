import { runWithWorkspace } from '../workspace-context.js';
import { workspaceService } from '../workspace-service.js';

export { assertBotSessionOwned, isBotSessionOwnedBy } from './session-ownership.js';

/**
 * 受控窄系统写边界：仅包裹托管 Bot 会话的 `Session` 行自身创建/状态迁移/元数据写入，
 * 函数返回即退出。禁止包裹工具执行、Bot/记忆/项目文件写入。
 */
export async function runWithSessionStoreContext<T>(
  workspaceId: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  const sysContext = await workspaceService.systemWorkspaceContext(workspaceId);
  // 关键：在存储物化上下文中 await 回调结果。Mongoose Query 是惰性 thenable，
  // 若只同步调用 fn 后把 Query 交给外层 await，pre hooks 会在上下文退出后执行而丢失 sysContext。
  return runWithWorkspace(sysContext, async () => await fn());
}
