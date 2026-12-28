import type { WorkflowInstanceDoc, WorkflowNodeDoc } from './engine.js';

/** 节点执行代次默认值（存量缺失/null/非法读取归一为 0） */
export const WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH = 0;

export type AbandonReason =
  | 'epoch_mismatch'
  | 'session_changed'
  | 'phase_changed'
  | 'node_not_active'
  | 'controlled_stop'
  | 'instance_deleted';

export interface FenceExpectation {
  executionEpoch: number;
  sessionId?: string | null;
  statuses?: string[];
  retryPhase?: string | null;
  retryCount?: number;
  allowDeleted?: false;
}

export interface FenceSuccess {
  ok: true;
  node: WorkflowNodeDoc;
}

export interface FenceFailure {
  ok: false;
  reason: AbandonReason;
  currentEpoch?: number;
  currentSessionId?: string | null;
}

export type FenceResult = FenceSuccess | FenceFailure;

const DEFAULT_ACTIVE_STATUSES = ['RUNNING', 'REWORK'];

/** 归一节点/数值执行代次：合法非负整数原样返回，其余（缺失/null/负数/小数/NaN）归一 0 */
export function normalizeExecutionEpoch(nodeOrValue: { executionEpoch?: unknown } | unknown): number {
  const raw =
    nodeOrValue && typeof nodeOrValue === 'object' && 'executionEpoch' in (nodeOrValue as object)
      ? (nodeOrValue as { executionEpoch?: unknown }).executionEpoch
      : nodeOrValue;
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0
    ? raw
    : WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH;
}

/** 下一执行代次（不修改节点） */
export function nextExecutionEpoch(node: { executionEpoch?: unknown }): number {
  return normalizeExecutionEpoch(node) + 1;
}

/** 原地推进节点执行代次并返回新值 */
export function advanceExecutionEpoch(node: { executionEpoch?: unknown }): number {
  const next = nextExecutionEpoch(node);
  (node as { executionEpoch?: number }).executionEpoch = next;
  return next;
}

/** 数值型快照归一（缺少快照时按 0） */
export function normalizeEpochValue(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH;
}

/** 代次匹配过滤器：0 兼容存量缺失/null */
export function epochMatchFilter(expectedEpoch: number): number | { $in: Array<number | null> } {
  return normalizeEpochValue(expectedEpoch) === 0 ? { $in: [0, null] } : normalizeEpochValue(expectedEpoch);
}

export function normalizeSessionId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

export function normalizeRetryCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function normalizeRetryPhase(value: unknown): string | null {
  return value === 'SCHEDULED' || value === 'RECONNECTING' ? value : null;
}

/**
 * 统一节点围栏判定（只读纯函数，不产生任何 DB 写）。
 * 判定顺序：实例缺失/已删 → 节点缺失/状态非预期 → epoch → session → retryPhase → retryCount。
 */
export function evaluateNodeFence(input: {
  instance: WorkflowInstanceDoc | null | undefined;
  nodeId: string;
  expectation: FenceExpectation;
}): FenceResult {
  const { instance, nodeId, expectation } = input;
  if (!instance || instance.deletedAt) {
    return { ok: false, reason: 'instance_deleted' };
  }
  const node = instance.nodes.find((item) => item.nodeId === nodeId);
  if (!node) {
    return { ok: false, reason: 'node_not_active' };
  }
  const currentEpoch = normalizeExecutionEpoch(node);
  const currentSessionId = normalizeSessionId(node.sessionId);
  const allowedStatuses = expectation.statuses ?? DEFAULT_ACTIVE_STATUSES;
  if (!allowedStatuses.includes(node.status)) {
    return { ok: false, reason: 'node_not_active', currentEpoch, currentSessionId };
  }
  if (currentEpoch !== normalizeEpochValue(expectation.executionEpoch)) {
    return { ok: false, reason: 'epoch_mismatch', currentEpoch, currentSessionId };
  }
  if (
    expectation.sessionId !== undefined &&
    normalizeSessionId(expectation.sessionId) !== currentSessionId
  ) {
    return { ok: false, reason: 'session_changed', currentEpoch, currentSessionId };
  }
  if (
    expectation.retryPhase !== undefined &&
    normalizeRetryPhase(expectation.retryPhase) !== normalizeRetryPhase(node.retryPhase)
  ) {
    return { ok: false, reason: 'phase_changed', currentEpoch, currentSessionId };
  }
  if (
    expectation.retryCount !== undefined &&
    normalizeRetryCount(node.retryCount) !== normalizeRetryCount(expectation.retryCount)
  ) {
    return { ok: false, reason: 'phase_changed', currentEpoch, currentSessionId };
  }
  return { ok: true, node };
}

/** 条件更新 filter 构造器：所有 CAS 共用同一匹配构造，禁止调用方手写不一致条件 */
export function buildNodeCasElemMatch(
  nodeId: string,
  expectation: FenceExpectation,
): Record<string, unknown> {
  const conditions: Record<string, unknown> = {
    nodeId,
    executionEpoch: epochMatchFilter(expectation.executionEpoch),
  };
  if (expectation.sessionId !== undefined) {
    conditions.sessionId = normalizeSessionId(expectation.sessionId);
  }
  if (expectation.statuses !== undefined) {
    conditions.status = { $in: expectation.statuses };
  }
  if (expectation.retryPhase !== undefined) {
    conditions.retryPhase = normalizeRetryPhase(expectation.retryPhase);
  }
  if (expectation.retryCount !== undefined) {
    const count = normalizeRetryCount(expectation.retryCount);
    conditions.retryCount = count === 0 ? { $in: [0, null] } : count;
  }
  return conditions;
}

export function buildNodeCasFilter(
  instanceId: string,
  nodeId: string,
  expectation: FenceExpectation,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: instanceId,
    deletedAt: null,
    ...extra,
    nodes: { $elemMatch: buildNodeCasElemMatch(nodeId, expectation) },
  };
}

/** 结构化日志白名单字段（不含消息正文/凭据） */
export function fenceLogFields(input: {
  workflowInstanceId?: string;
  nodeId?: string;
  sessionId?: string | null;
  executionEpoch?: number;
  stage?: string;
  reason?: AbandonReason;
  newExecutionEpoch?: number;
  durationMs?: number;
}): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (input.workflowInstanceId !== undefined) fields.workflowInstanceId = input.workflowInstanceId;
  if (input.nodeId !== undefined) fields.nodeId = input.nodeId;
  if (input.sessionId !== undefined) fields.sessionId = input.sessionId;
  if (input.executionEpoch !== undefined) fields.executionEpoch = input.executionEpoch;
  if (input.stage !== undefined) fields.stage = input.stage;
  if (input.reason !== undefined) fields.reason = input.reason;
  if (input.newExecutionEpoch !== undefined) fields.newExecutionEpoch = input.newExecutionEpoch;
  if (input.durationMs !== undefined) fields.durationMs = input.durationMs;
  return fields;
}
