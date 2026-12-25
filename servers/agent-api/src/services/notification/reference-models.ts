import { TodoItem } from '../../models/todo-item.js';
import { SessionReview } from '../../models/session-review.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';

/**
 * 消解判定所需的引用模型（单点导出，便于 outbox-service 单测整体替换）。
 * 独立文件避免 `models → services` 方向的循环依赖。
 */
export function todoItemModelRef() {
  return TodoItem;
}

export function sessionReviewModelRef() {
  return SessionReview;
}

export function sessionInteractionModelRef() {
  return SessionInteraction;
}

export function workflowInstanceModelRef() {
  return WorkflowInstance;
}
