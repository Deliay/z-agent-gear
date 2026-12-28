import { WorkflowInstance } from '../../models/workflow-instance.js';
import { runWithWorkspace } from '../workspace-context.js';
import {
  evaluateNodeFence,
  normalizeEpochValue,
  normalizeSessionId,
  type AbandonReason,
} from './execution-fence.js';
import type { WorkflowInstanceDoc } from './engine.js';

export type SessionCommandAction = 'resume' | 'addMessage' | 'close';

export type ActiveRetrySessionCommandFence = {
  mode: 'active-retry';
  instanceId: string;
  nodeId: string;
  sessionId: string;
  executionEpoch: number;
  requireRetryPhase?: 'RECONNECTING' | null;
};

export type RetireSessionCommandFence = {
  mode: 'retire';
  instanceId: string;
  nodeId: string;
  oldSessionId: string;
  expectedEpoch: number;
};

export type WorkflowBoundSessionCommandFence = {
  mode: 'workflow-bound';
  instanceId: string;
  nodeId: string;
  sessionId: string;
};

export type SessionCommandFence =
  | ActiveRetrySessionCommandFence
  | RetireSessionCommandFence
  | WorkflowBoundSessionCommandFence;

export interface SessionCommandFenceDecision {
  allowed: boolean;
  reason?: AbandonReason;
  currentEpoch?: number;
  currentSessionId?: string | null;
}

/**
 * 内部围栏查询必须脱离调用方请求工作区上下文读取实例，避免请求 ALS 注入过滤/租户错配；
 * 该读取只用于准入判定，不向调用方返回实例数据，不扩大跨工作区访问面。
 */
export async function loadInstanceForFence(instanceId: string): Promise<WorkflowInstanceDoc | null> {
  if (!instanceId) return null;
  const doc = await runWithWorkspace(undefined, async () =>
    await (WorkflowInstance as any).findById(instanceId).lean(),
  );
  return (doc ?? null) as WorkflowInstanceDoc | null;
}

function denied(
  reason: AbandonReason,
  current?: { currentEpoch?: number; currentSessionId?: string | null },
): SessionCommandFenceDecision {
  return {
    allowed: false,
    reason,
    ...(current?.currentEpoch !== undefined ? { currentEpoch: current.currentEpoch } : {}),
    ...(current?.currentSessionId !== undefined ? { currentSessionId: current.currentSessionId } : {}),
  };
}

/**
 * 判定一条会话命令是否准入（只读，不写库、不下发命令）。
 * - active-retry：严格校验 epoch/session/status/RUNNING|REWORK/retryPhase
 * - retire：阶段一已解绑旧会话后仍允许受控关闭；校验 epoch 与旧会话解绑语义
 * - workflow-bound：仅校验实例未删 + 节点存在 + 当前绑定 sessionId；不按状态限制
 */
export async function evaluateSessionCommandFence(
  input:
    | { fence: SessionCommandFence; action: SessionCommandAction }
    | {
        workflowBound: { instanceId?: unknown; nodeId?: unknown };
        sessionId: string;
        action: SessionCommandAction;
      },
  maybeAction?: SessionCommandAction,
): Promise<SessionCommandFenceDecision> {
  const fence = 'fence' in input ? input.fence : undefined;
  const action = ('action' in input ? input.action : maybeAction) as SessionCommandAction;

  if (fence) {
    if (fence.mode === 'active-retry') {
      if (action === 'close') {
        // active-retry close 同样走准入
      }
      const instance = await loadInstanceForFence(fence.instanceId);
      const result = evaluateNodeFence({
        instance,
        nodeId: fence.nodeId,
        expectation: {
          executionEpoch: fence.executionEpoch,
          sessionId: fence.sessionId,
          statuses: ['RUNNING', 'REWORK'],
          ...(fence.requireRetryPhase !== undefined
            ? { retryPhase: fence.requireRetryPhase }
            : {}),
        },
      });
      if (result.ok) return { allowed: true };
      return denied(result.reason, {
        currentEpoch: result.currentEpoch,
        currentSessionId: result.currentSessionId,
      });
    }
    if (fence.mode === 'retire') {
      const instance = await loadInstanceForFence(fence.instanceId);
      if (!instance || instance.deletedAt) return denied('instance_deleted');
      const node = (instance.nodes ?? []).find((item) => item.nodeId === fence.nodeId);
      if (!node) return denied('node_not_active');
      const currentEpoch = normalizeEpochValue(node.executionEpoch);
      const currentSessionId = normalizeSessionId(node.sessionId);
      if (currentEpoch !== normalizeEpochValue(fence.expectedEpoch)) {
        return denied('epoch_mismatch', { currentEpoch, currentSessionId });
      }
      const oldSessionId = normalizeSessionId(fence.oldSessionId);
      if (currentSessionId !== null && currentSessionId !== oldSessionId) {
        return denied('session_changed', { currentEpoch, currentSessionId });
      }
      return { allowed: true };
    }
    if (fence.mode === 'workflow-bound') {
      return evaluateWorkflowBoundAdmission(fence.instanceId, fence.nodeId, fence.sessionId);
    }
  }

  if ('workflowBound' in input) {
    if (action === 'close') return { allowed: true };
    const instanceId =
      input.workflowBound.instanceId !== undefined && input.workflowBound.instanceId !== null
        ? String(input.workflowBound.instanceId)
        : '';
    const nodeId =
      input.workflowBound.nodeId !== undefined && input.workflowBound.nodeId !== null
        ? String(input.workflowBound.nodeId)
        : '';
    if (!instanceId || !nodeId) return { allowed: true };
    return evaluateWorkflowBoundAdmission(instanceId, nodeId, input.sessionId);
  }

  return { allowed: true };
}

export async function evaluateWorkflowBoundAdmission(
  instanceId: string,
  nodeId: string,
  sessionId: string,
): Promise<SessionCommandFenceDecision> {
  const instance = await loadInstanceForFence(instanceId);
  if (!instance || instance.deletedAt) return denied('instance_deleted');
  const node = (instance.nodes ?? []).find((item) => item.nodeId === nodeId);
  if (!node) return denied('node_not_active');
  const currentSessionId = normalizeSessionId(node.sessionId);
  if (currentSessionId !== normalizeSessionId(sessionId)) {
    return denied('session_changed', {
      currentEpoch: normalizeEpochValue(node.executionEpoch),
      currentSessionId,
    });
  }
  return { allowed: true };
}

/** 供 SessionService 调用的统一入口（返回判定结果，不抛业务错误；由 session.ts 映射文案） */
export async function assertSessionCommandAdmitted(
  fence: SessionCommandFence | undefined,
  action: SessionCommandAction,
  fallback?: {
    workflowBound?: { instanceId?: unknown; nodeId?: unknown };
    sessionId: string;
  },
): Promise<SessionCommandFenceDecision> {
  if (fence) return evaluateSessionCommandFence({ fence, action });
  if (fallback?.workflowBound) {
    return evaluateSessionCommandFence({
      workflowBound: fallback.workflowBound,
      sessionId: fallback.sessionId,
      action,
    });
  }
  return { allowed: true };
}
