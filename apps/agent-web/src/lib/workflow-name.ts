/** 工作流实例名称长度上限（与服务端 WORKFLOW_NAME_MAX_LENGTH 同口径） */
export const WORKFLOW_NAME_MAX_LENGTH = 64

/**
 * 工作流实例名称校验（唯一来源：实例化弹窗与实例详情页重命名共用）。
 * 仅做前端提示，服务端为权威校验方。
 *
 * 返回错误文案；`null` 表示通过。文案保持既有用户可见口径。
 */
export function validateWorkflowName(raw: string): string | null {
  const name = raw.trim()
  if (!name) return '名称不能为空'
  if (name.length > WORKFLOW_NAME_MAX_LENGTH) {
    return `名称最多 ${WORKFLOW_NAME_MAX_LENGTH} 个字符`
  }
  return null
}

/**
 * 由 Issue 标题派生工作流默认实例名称（与后端 Issue #947 命名规则同口径）：
 * - trim 首尾空白；
 * - 空白标题回退为 `${repoFullName}#${issueNumber}`；
 * - 超过 64 字符取前 64 字符，不追加省略号。
 */
export function deriveIssueWorkflowName(
  repoFullName: string,
  issueNumber: number,
  issueTitle: string,
): string {
  const trimmedTitle = issueTitle.trim()
  const raw = trimmedTitle || `${repoFullName}#${issueNumber}`.trim()
  return raw.length > WORKFLOW_NAME_MAX_LENGTH ? raw.slice(0, WORKFLOW_NAME_MAX_LENGTH) : raw
}
