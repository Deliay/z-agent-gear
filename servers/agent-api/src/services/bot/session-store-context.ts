import { runWithWorkspace } from '../workspace-context.js';
import { workspaceService } from '../workspace-service.js';

export { assertBotSessionOwned, isBotSessionOwnedBy } from './session-ownership.js';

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
