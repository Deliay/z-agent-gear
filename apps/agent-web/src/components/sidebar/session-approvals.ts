import type { TodoItemData } from '@/graphql/types';

/**
 * 会话「待介入」/ 移动端待审批横幅的数据判定（D-01 / D-05 / D-12）。
 *
 * 数据源统一为 `HOME_OVERVIEW.todos`（与 TodoListPanel / PendingElicitationBanner 同源）；
 * 会话卡「待介入」只认权限审批与 elicitation（工作流人工介入没有 sessionId）。
 */

/** 会落到具体会话的待处理审批类型 */
const SESSION_APPROVAL_TODO_TYPES = new Set(['permission_request', 'elicitation_request']);

/**
 * 移动端置顶横幅口径：仅权限 / elicitation。
 * `workflow_intervention` 无 resolution/expiresAt（不会自动收敛），不能计入常驻横幅。
 */
const BANNER_APPROVAL_TODO_TYPES = new Set(['permission_request', 'elicitation_request']);

function isExpired(todo: TodoItemData, now: number): boolean {
  if (!todo.expiresAt) return false;
  const expiresAt = Date.parse(todo.expiresAt);
  return !Number.isNaN(expiresAt) && expiresAt <= now;
}

/** 是否仍等待人工裁决（已解决/已过期不计） */
export function isPendingApprovalTodo(todo: TodoItemData, now: number = Date.now()): boolean {
  if (!BANNER_APPROVAL_TODO_TYPES.has(todo.type)) return false;
  if (todo.resolution || todo.resolvedAt) return false;
  return !isExpired(todo, now);
}

/** 从待办中提取存在待处理权限/问询的会话 id 集合 */
export function pendingApprovalSessionIds(
  todos: TodoItemData[],
  now: number = Date.now(),
): Set<string> {
  const sessionIds = new Set<string>();
  for (const todo of todos) {
    if (!SESSION_APPROVAL_TODO_TYPES.has(todo.type)) continue;
    if (!isPendingApprovalTodo(todo, now)) continue;
    const sessionId =
      todo.type === 'permission_request'
        ? todo.data?.sessionId
        : todo.elicitationData?.sessionId;
    if (sessionId) sessionIds.add(sessionId);
  }
  return sessionIds;
}

/** 移动端横幅计数（权限 / elicitation） */
export function countPendingApprovals(todos: TodoItemData[], now: number = Date.now()): number {
  return todos.filter((todo) => isPendingApprovalTodo(todo, now)).length;
}
