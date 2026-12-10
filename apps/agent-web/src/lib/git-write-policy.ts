/**
 * Git 写操作可用性（PRD 3.5/4.2）：会话只读（资源失效/共享等）或已结束时，
 * 保留变更查看能力，但暂存/提交/推送/PR/AI 生成一律禁用。
 */
export function isGitWriteDisabled(
  readOnly: boolean | null | undefined,
  sessionStatus: string | null | undefined,
): boolean {
  return Boolean(readOnly) || sessionStatus === 'ended';
}
