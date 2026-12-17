/**
 * 「检测到项目工作流模板」提示的会话内记忆（模块级 Set<workingDirectoryId>）。
 *
 * 语义：同一页面会话内，某个工作目录已自动提示过一次（含用户选择「取消」）后
 * 不再自动弹出；页面刷新后允许再次提示。手动「重新检测」与设置区块常驻入口不受影响。
 */
const promptedWorkingDirectoryIds = new Set<string>()

export function hasPromptedRepoWorkflow(workingDirectoryId: string): boolean {
  return promptedWorkingDirectoryIds.has(workingDirectoryId)
}

export function markRepoWorkflowPrompted(workingDirectoryId: string): void {
  promptedWorkingDirectoryIds.add(workingDirectoryId)
}

/** 仅用于测试/会话重置 */
export function resetRepoWorkflowPrompted(): void {
  promptedWorkingDirectoryIds.clear()
}
