import { sessionService, type SessionStatusEvent } from '../session.js';
import { resolveCompactCommand } from '../harness-config.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { config } from '../../config/index.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { AcpMessage } from '../../models/acp-message.js';
import { nodeSessionGate } from './node-session-gate.js';
import { runWithInstanceSystemWorkspace } from './workflow-system-workspace.js';
import { runWithWorkspace } from '../workspace-context.js';
import { scheduleInterruptionRetry } from './interrupt-retry.js';
import { normalizeExecutionEpoch } from './execution-fence.js';
import type { WorkflowInstanceDoc, WorkflowNodeDoc } from './engine.js';

const logger = rootLogger.child({ component: 'workflow-compact' });

export type CompactFlowPhase = 'AWAITING_COMPACT_IDLE' | 'AWAITING_FOLLOWUP_ACTIVITY';
export type CompactFlowKind = 'rework' | 'resume';

export interface CompactFlow {
  flowId: string;
  sessionId: string;
  /** 统一命名（契约 observability.md §2 字段字典）：不叫 instanceId */
  workflowInstanceId: string;
  nodeId: string;
  kind: CompactFlowKind;
  followUp: { content: string };
  phase: CompactFlowPhase;
  compactIdleObserved: boolean;
  followUpDispatched: boolean;
  activityObserved: boolean;
  compactIdleFallbackTimer: ReturnType<typeof setTimeout> | null;
  activityWatchdogTimer: ReturnType<typeof setTimeout> | null;
  flowTtlTimer: ReturnType<typeof setTimeout> | null;
  createdAt: Date;
  followUpDispatchedAt: Date | null;
}

export interface StartCompactFlowInput {
  sessionId: string;
  workflowInstanceId: string;
  nodeId: string;
  kind: CompactFlowKind;
  acpServerType: string;
  followUp: { content: string };
}

const PROMPT_PROOF_EXCLUDED_TYPES: Array<'notice' | 'compaction' | 'error' | 'permission_request'> = [
  'notice',
  'compaction',
  'error',
  'permission_request',
];

const flows = new Map<string, CompactFlow>();
let flowSeq = 0;

async function resolveLean<T>(queryOrValue: unknown): Promise<T | null> {
  let resolved = queryOrValue;
  if (resolved && typeof (resolved as { lean?: unknown }).lean === 'function') {
    resolved = await (resolved as { lean: () => Promise<T | null> }).lean();
  } else if (resolved && typeof (resolved as PromiseLike<unknown>).then === 'function') {
    resolved = await (resolved as PromiseLike<unknown>);
    if (resolved && typeof (resolved as { lean?: unknown }).lean === 'function') {
      resolved = await (resolved as { lean: () => Promise<T | null> }).lean();
    }
  }
  return (resolved ?? null) as T | null;
}

function isMissingWorkspace(result: unknown): result is { exists: false } {
  return Boolean(
    result &&
      typeof result === 'object' &&
      'exists' in (result as Record<string, unknown>) &&
      (result as { exists?: unknown }).exists === false,
  );
}

async function loadLatestInstance(workflowInstanceId: string): Promise<WorkflowInstanceDoc | null> {
  return runWithWorkspace(undefined, async () =>
    await resolveLean<WorkflowInstanceDoc>(
      WorkflowInstance.findOne({ _id: workflowInstanceId, deletedAt: null }),
    ),
  );
}

function findNode(
  instance: WorkflowInstanceDoc | null,
  nodeId: string,
): WorkflowNodeDoc | null {
  if (!instance) return null;
  return instance.nodes?.find((node) => node.nodeId === nodeId) ?? null;
}

function parseDispatchedAt(message: Record<string, unknown> | undefined, fallback: Date): Date {
  const raw = message?.createdAt;
  if (typeof raw === 'string') {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw;
  return fallback;
}

function isActiveFlow(flow: CompactFlow): boolean {
  return flows.get(flow.sessionId) === flow;
}

type FollowUpGateOutcome =
  | { kind: 'stale' }
  | { kind: 'cleanup'; reason: string }
  | { kind: 'send_failed'; err: unknown; executionEpoch: number }
  | { kind: 'dispatched'; viaIdleFallback: boolean };

type IdleFallbackOutcome =
  | { kind: 'stale' }
  | { kind: 'cleanup'; reason: string; sessionStatus?: string }
  | { kind: 'reschedule'; deferredReason: 'running' | 'not_ready' | 'resume_in_flight'; sessionStatus?: string }
  | { kind: 'dispatch' };

type ActivityWatchdogOutcome =
  | { kind: 'stale' }
  | { kind: 'cleanup'; reason: string }
  | { kind: 'activity'; source: 'running' | 'requires_action' | 'assistant_output_proof' }
  | { kind: 'not_ready'; sessionStatus: string }
  | { kind: 'timeout'; executionEpoch: number; proofQueryMs: number };

class CompactCoordinator {
  /** 登记压缩流程并发送压缩指令（登记严格先于发送；失败清理并返回 false 供调用方降级） */
  async startCompactFlow(input: StartCompactFlowInput): Promise<boolean> {
    let command: string;
    try {
      command = await resolveCompactCommand(input.acpServerType);
    } catch (err) {
      logger.warn(
        {
          event: 'compact-failed',
          workflowInstanceId: input.workflowInstanceId,
          sessionId: input.sessionId,
          nodeId: input.nodeId,
          kind: input.kind,
          err,
        },
        'compact command resolution failed',
      );
      return false;
    }

    const existing = flows.get(input.sessionId);
    if (existing) {
      this.cancelFlow(existing, 'superseded', 'compact-flow-superseded');
    }

    const now = new Date();
    const flow: CompactFlow = {
      flowId: `compact-flow-${++flowSeq}`,
      sessionId: input.sessionId,
      workflowInstanceId: input.workflowInstanceId,
      nodeId: input.nodeId,
      kind: input.kind,
      followUp: { content: input.followUp.content },
      phase: 'AWAITING_COMPACT_IDLE',
      compactIdleObserved: false,
      followUpDispatched: false,
      activityObserved: false,
      compactIdleFallbackTimer: null,
      activityWatchdogTimer: null,
      flowTtlTimer: null,
      createdAt: now,
      followUpDispatchedAt: null,
    };
    flows.set(flow.sessionId, flow);
    this.scheduleFlowTtl(flow);
    this.scheduleIdleFallback(flow);

    try {
      await sessionService.addMessage(flow.sessionId, {
        direction: 'input',
        type: 'text',
        content: command,
      });
    } catch (err) {
      const active = isActiveFlow(flow);
      if (active) {
        this.disposeFlow(flow);
      }
      const replacement = flows.get(flow.sessionId) ?? null;
      logger.warn(
        {
          event: 'compact-failed',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          kind: flow.kind,
          replacementFlowId: replacement?.flowId ?? null,
          err,
        },
        'compact command dispatch failed',
      );
      // 等待 addMessage 期间流程若已被取消/取代，不返回 false 误降级直发旧提示词
      return active ? false : true;
    }

    if (!isActiveFlow(flow)) {
      const replacement = flows.get(flow.sessionId) ?? null;
      logger.warn(
        {
          event: 'compact-flow-stale-after-send',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          kind: flow.kind,
          replacementFlowId: replacement?.flowId ?? null,
          outcome: replacement ? 'superseded' : 'cancelled',
        },
        'compact flow no longer active after command send',
      );
      return true;
    }

    logger.info(
      {
        event: 'compact-flow-registered',
        workflowInstanceId: flow.workflowInstanceId,
        sessionId: flow.sessionId,
        nodeId: flow.nodeId,
        flowId: flow.flowId,
        kind: flow.kind,
        commandLength: command.length,
        followUpLength: flow.followUp.content.length,
      },
      'compact flow registered',
    );
    return true;
  }

  /**
   * 会话 promptCompleted→idling 路由（先于无锁 DB 状态守卫）：
   * - AWAITING_COMPACT_IDLE：消费本次压缩轮次空闲、经闸门复核后下发后续提示词，返回 true（抑制停滞重试）；
   * - AWAITING_FOLLOWUP_ACTIVITY：后续轮次 idle，清理流程并返回 false（交回既有停滞检测）。
   * 无论成功/失败/绑定失效，压缩轮次空闲均返回 true。
   */
  async handleSessionIdled(sessionId: string): Promise<boolean> {
    const flow = flows.get(sessionId);
    if (!flow) return false;
    if (flow.phase === 'AWAITING_FOLLOWUP_ACTIVITY') {
      this.cancelFlow(flow, 'followup_idle');
      return false;
    }
    this.clearIdleFallbackTimer(flow);
    try {
      await this.dispatchFollowUpFromCompactIdle(flow, { viaIdleFallback: false });
    } catch (err) {
      const current = flows.get(sessionId);
      if (current && current.flowId === flow.flowId) {
        this.disposeFlow(current);
      }
      logger.error(
        {
          event: 'compact-followup-handle-failed',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          err,
        },
        'compact follow-up dispatch failed unexpectedly',
      );
    }
    return true;
  }

  /**
   * `session:status` 事件路由（由 orchestrator 状态监听调用）：
   * - running（含 requiresAction）且处于活性观察阶段 → 观察到活动，取消观察并清理；
   * - 裸 idling（promptCompleted !== true）且处于压缩等待阶段 → 重置完整短兜底窗口；
   * - 其余忽略（promptCompleted idling 由 handleSessionIdled 处理）。
   */
  onSessionStatusEvent(event: SessionStatusEvent): void {
    const flow = flows.get(event.sessionId);
    if (!flow) return;
    if (event.status === 'running') {
      if (flow.phase === 'AWAITING_FOLLOWUP_ACTIVITY' && !flow.activityObserved) {
        flow.activityObserved = true;
        const source = event.requiresAction === true ? 'requires_action' : 'running';
        logger.info(
          {
            event: 'compact-activity-observed',
            source,
            workflowInstanceId: flow.workflowInstanceId,
            sessionId: flow.sessionId,
            nodeId: flow.nodeId,
            flowId: flow.flowId,
          },
          'compact follow-up activity observed',
        );
        this.cancelFlow(flow, 'activity_observed');
      }
      return;
    }
    if (event.status === 'idling' && event.promptCompleted !== true) {
      if (flow.phase === 'AWAITING_COMPACT_IDLE') {
        // 裁决 C3：冷唤醒裸 idling 重置完整短兜底窗口，不标记完成、不下发、不清理
        this.scheduleIdleFallback(flow);
      }
    }
  }

  /** 会话 ended：AWAITING_COMPACT_IDLE 且 resume 在途仅防御性延后；其余立即清理 */
  onSessionEnded(sessionId: string): void {
    const flow = flows.get(sessionId);
    if (!flow) return;
    if (flow.phase === 'AWAITING_COMPACT_IDLE' && sessionService.isResumeInFlight?.(sessionId) === true) {
      return;
    }
    this.cancelFlow(flow, 'session_ended');
  }

  onSessionRemoved(sessionId: string): void {
    const flow = flows.get(sessionId);
    if (!flow) return;
    this.cancelFlow(flow, 'session_removed');
  }

  onControlledStop(sessionId: string): void {
    const flow = flows.get(sessionId);
    if (!flow) return;
    this.cancelFlow(flow, 'controlled_stop');
  }

  cancelFlowBySession(sessionId: string, reason: string): void {
    const flow = flows.get(sessionId);
    if (!flow) return;
    this.cancelFlow(flow, reason);
  }

  cancelFlowsByInstance(workflowInstanceId: string, reason: string): void {
    const matching = [...flows.values()].filter(
      (flow) => flow.workflowInstanceId === workflowInstanceId,
    );
    for (const flow of matching) {
      this.cancelFlow(flow, reason);
    }
  }

  /** 读取会话当前活跃压缩流程所属实例（供编排层错误日志补齐 workflowInstanceId） */
  getWorkflowInstanceIdForSession(sessionId: string): string | null {
    return flows.get(sessionId)?.workflowInstanceId ?? null;
  }

  /** 仅测试使用：清空全部流程与定时器，重置流水号 */
  resetForTests(): void {
    for (const flow of [...flows.values()]) {
      this.disposeFlow(flow);
    }
    flows.clear();
    flowSeq = 0;
  }

  // ── 内部实现 ──

  private clearFlowTimers(flow: CompactFlow): void {
    if (flow.compactIdleFallbackTimer) {
      clearTimeout(flow.compactIdleFallbackTimer);
      flow.compactIdleFallbackTimer = null;
    }
    if (flow.activityWatchdogTimer) {
      clearTimeout(flow.activityWatchdogTimer);
      flow.activityWatchdogTimer = null;
    }
    if (flow.flowTtlTimer) {
      clearTimeout(flow.flowTtlTimer);
      flow.flowTtlTimer = null;
    }
  }

  private disposeFlow(flow: CompactFlow): void {
    this.clearFlowTimers(flow);
    if (flows.get(flow.sessionId) === flow) {
      flows.delete(flow.sessionId);
    }
  }

  private cancelFlow(
    flow: CompactFlow,
    reason: string,
    event: 'compact-flow-cancelled' | 'compact-flow-superseded' | 'compact-flow-expired' = 'compact-flow-cancelled',
  ): void {
    if (!isActiveFlow(flow)) return;
    this.disposeFlow(flow);
    logger.info(
      {
        event,
        workflowInstanceId: flow.workflowInstanceId,
        sessionId: flow.sessionId,
        nodeId: flow.nodeId,
        flowId: flow.flowId,
        reason,
      },
      'compact flow cleaned up',
    );
  }

  private clearIdleFallbackTimer(flow: CompactFlow): void {
    if (flow.compactIdleFallbackTimer) {
      clearTimeout(flow.compactIdleFallbackTimer);
      flow.compactIdleFallbackTimer = null;
    }
  }

  private clearActivityWatchdogTimer(flow: CompactFlow): void {
    if (flow.activityWatchdogTimer) {
      clearTimeout(flow.activityWatchdogTimer);
      flow.activityWatchdogTimer = null;
    }
  }

  private scheduleFlowTtl(flow: CompactFlow): void {
    if (flow.flowTtlTimer) {
      clearTimeout(flow.flowTtlTimer);
      flow.flowTtlTimer = null;
    }
    const timer = setTimeout(() => {
      flow.flowTtlTimer = null;
      if (!isActiveFlow(flow)) return;
      logger.warn(
        {
          event: 'compact-suppression-expired',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          reason: 'ttl_expired',
        },
        'compact flow ttl expired',
      );
      this.cancelFlow(flow, 'ttl_expired', 'compact-flow-expired');
    }, config.workflowCompactFlowTtlMs);
    timer.unref?.();
    flow.flowTtlTimer = timer;
  }

  private scheduleIdleFallback(flow: CompactFlow): void {
    this.clearIdleFallbackTimer(flow);
    const timer = setTimeout(() => {
      flow.compactIdleFallbackTimer = null;
      void this.reconcileIdleFallback(flow.sessionId, flow.flowId).catch((err) => {
        logger.error(
          {
            event: 'compact-idle-fallback',
            workflowInstanceId: flow.workflowInstanceId,
            sessionId: flow.sessionId,
            nodeId: flow.nodeId,
            flowId: flow.flowId,
            action: 'error',
            err,
          },
          'compact idle fallback reconcile failed',
        );
        // 兜底裁决异常（如等待闸门超时/瞬时 DB 抖动）不得清理流程丢失后续提示词；保留至 TTL 并重试
        if (isActiveFlow(flow) && flow.phase === 'AWAITING_COMPACT_IDLE') {
          this.scheduleIdleFallback(flow);
        }
      });
    }, config.workflowCompactIdleFallbackMs);
    timer.unref?.();
    flow.compactIdleFallbackTimer = timer;
  }

  private scheduleActivityWatchdog(flow: CompactFlow, delayMs: number): void {
    this.clearActivityWatchdogTimer(flow);
    const timer = setTimeout(() => {
      flow.activityWatchdogTimer = null;
      void this.reconcileActivityWatchdog(flow.sessionId, flow.flowId).catch((err) => {
        logger.error(
          {
            event: 'compact-watchdog-timeout',
            workflowInstanceId: flow.workflowInstanceId,
            sessionId: flow.sessionId,
            nodeId: flow.nodeId,
            flowId: flow.flowId,
            retryAction: 'error',
            err,
          },
          'compact activity watchdog reconcile failed',
        );
        if (isActiveFlow(flow) && flow.phase === 'AWAITING_FOLLOWUP_ACTIVITY') {
          this.scheduleActivityWatchdog(flow, config.workflowCompactIdleFallbackMs);
        }
      });
    }, delayMs);
    timer.unref?.();
    flow.activityWatchdogTimer = timer;
  }

  private async dispatchFollowUpFromCompactIdle(
    flow: CompactFlow,
    options: { viaIdleFallback: boolean },
  ): Promise<void> {
    if (!isActiveFlow(flow) || flow.phase !== 'AWAITING_COMPACT_IDLE') return;

    const result = await runWithInstanceSystemWorkspace(flow.workflowInstanceId, async () => {
      if (!isActiveFlow(flow) || flow.phase !== 'AWAITING_COMPACT_IDLE' || flow.followUpDispatched) {
        return { kind: 'stale' } as FollowUpGateOutcome;
      }
      return await nodeSessionGate.runDetached(flow.workflowInstanceId, flow.nodeId, () =>
        nodeSessionGate.runExclusive(flow.workflowInstanceId, flow.nodeId, async (): Promise<FollowUpGateOutcome> => {
        if (!isActiveFlow(flow) || flow.phase !== 'AWAITING_COMPACT_IDLE' || flow.followUpDispatched) {
          return { kind: 'stale' };
        }
        const instance = await loadLatestInstance(flow.workflowInstanceId);
        if (!instance || instance.deletedAt) {
          return { kind: 'cleanup', reason: 'instance_deleted' };
        }
        const node = findNode(instance, flow.nodeId);
        if (!node) return { kind: 'cleanup', reason: 'node_inactive' };
        if (String(node.sessionId ?? '') !== flow.sessionId) {
          return { kind: 'cleanup', reason: 'binding_changed' };
        }
        if (node.status !== 'RUNNING' && node.status !== 'REWORK') {
          return { kind: 'cleanup', reason: 'node_inactive' };
        }
        const executionEpoch = normalizeExecutionEpoch(node);
        const localSendAt = new Date();
        try {
          const mappedMessage = await sessionService.addMessage(
            flow.sessionId,
            { direction: 'input', type: 'text', content: flow.followUp.content },
            undefined,
            {
              fence: {
                mode: 'active-retry',
                instanceId: flow.workflowInstanceId,
                nodeId: flow.nodeId,
                sessionId: flow.sessionId,
                executionEpoch,
              },
            },
          );
          flow.followUpDispatched = true;
          flow.compactIdleObserved = true;
          flow.phase = 'AWAITING_FOLLOWUP_ACTIVITY';
          flow.followUpDispatchedAt = parseDispatchedAt(mappedMessage, localSendAt);
          return { kind: 'dispatched', viaIdleFallback: options.viaIdleFallback };
        } catch (err) {
          return { kind: 'send_failed', err, executionEpoch };
        }
        }),
      );
    });

    if (isMissingWorkspace(result)) {
      this.logIdleFallbackCleaned(flow, 'instance_deleted');
      this.cancelFlow(flow, 'instance_deleted');
      return;
    }
    const outcome = result as FollowUpGateOutcome;
    if (outcome.kind === 'stale') return;
    if (outcome.kind === 'cleanup') {
      if (options.viaIdleFallback) this.logIdleFallbackCleaned(flow, outcome.reason);
      this.cancelFlow(flow, outcome.reason);
      return;
    }
    if (outcome.kind === 'send_failed') {
      this.cancelFlow(flow, 'followup_send_failed');
      let retryAction = 'not_attempted';
      let retryError: unknown = null;
      try {
        const retried = await nodeSessionGate.runDetached(flow.workflowInstanceId, flow.nodeId, () =>
          scheduleInterruptionRetry({
            instanceId: flow.workflowInstanceId,
            nodeId: flow.nodeId,
            sessionId: flow.sessionId,
            trigger: 'IDLED',
            executionEpoch: outcome.executionEpoch,
          }),
        );
        retryAction = retried.status;
      } catch (err) {
        retryAction = 'error';
        retryError = err;
      }
      logger.warn(
        {
          event: 'compact-followup-send-failed',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          executionEpoch: outcome.executionEpoch,
          retryAction,
          err: outcome.err,
        },
        'compact follow-up send failed',
      );
      if (retryError) {
        logger.error(
          {
            event: 'compact-followup-send-failed',
            workflowInstanceId: flow.workflowInstanceId,
            sessionId: flow.sessionId,
            nodeId: flow.nodeId,
            flowId: flow.flowId,
            executionEpoch: outcome.executionEpoch,
            retryAction: 'error',
            err: retryError,
          },
          'compact follow-up retry trigger failed',
        );
      }
      return;
    }

    // dispatched：成功更新后的日志（不记录提示词正文）；观察窗口从实际下发时刻起算完整 20s
    this.clearIdleFallbackTimer(flow);
    if (isActiveFlow(flow)) {
      this.scheduleActivityWatchdog(flow, config.workflowCompactActivityWatchMs);
    }
    logger.info(
      {
        event: 'compact-followup-dispatched',
        workflowInstanceId: flow.workflowInstanceId,
        sessionId: flow.sessionId,
        nodeId: flow.nodeId,
        flowId: flow.flowId,
        phase: flow.phase,
        viaIdleFallback: outcome.viaIdleFallback,
        followUpDispatchedAt: flow.followUpDispatchedAt?.toISOString() ?? null,
      },
      'compact follow-up dispatched',
    );
    if (outcome.viaIdleFallback) {
      logger.info(
        {
          event: 'compact-idle-fallback',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          sessionStatus: 'idling',
          action: 'dispatched',
        },
        'compact idle fallback dispatched',
      );
    }
  }

  private logIdleFallbackCleaned(flow: CompactFlow, reason: string): void {
    logger.info(
      {
        event: 'compact-idle-fallback',
        workflowInstanceId: flow.workflowInstanceId,
        sessionId: flow.sessionId,
        nodeId: flow.nodeId,
        flowId: flow.flowId,
        action: 'cleaned',
        reason,
      },
      'compact idle fallback cleaned flow',
    );
  }

  private async reconcileIdleFallback(sessionId: string, expectedFlowId: string): Promise<void> {
    const flow = flows.get(sessionId);
    if (!flow || flow.flowId !== expectedFlowId || flow.phase !== 'AWAITING_COMPACT_IDLE') {
      return;
    }

    const result = await runWithInstanceSystemWorkspace(flow.workflowInstanceId, async (): Promise<IdleFallbackOutcome> => {
      if (!isActiveFlow(flow) || flow.flowId !== expectedFlowId || flow.phase !== 'AWAITING_COMPACT_IDLE') {
        return { kind: 'stale' };
      }
      // 与外层引擎转移互斥：等待引擎落库最新节点状态后再裁决，避免 startCompactFlow 的短兜底
      // 在引擎 hook 尚未 finalize 时读到旧状态（DONE/REJECT）误清理流程；runDetached 避免定时器
      // 继承闸门 ALS held 视图导致同上下文 re-entrant。
      return await nodeSessionGate.runDetached(flow.workflowInstanceId, flow.nodeId, () =>
        nodeSessionGate.runExclusive(flow.workflowInstanceId, flow.nodeId, async (): Promise<IdleFallbackOutcome> => {
          if (!isActiveFlow(flow) || flow.flowId !== expectedFlowId || flow.phase !== 'AWAITING_COMPACT_IDLE') {
            return { kind: 'stale' };
          }
          const instance = await loadLatestInstance(flow.workflowInstanceId);
          if (!instance || instance.deletedAt) {
            return { kind: 'cleanup', reason: 'instance_deleted' };
          }
          const node = findNode(instance, flow.nodeId);
          if (!node) return { kind: 'cleanup', reason: 'node_inactive' };
          if (String(node.sessionId ?? '') !== flow.sessionId) {
            return { kind: 'cleanup', reason: 'binding_changed' };
          }
          if (node.status !== 'RUNNING' && node.status !== 'REWORK') {
            return { kind: 'cleanup', reason: 'node_inactive' };
          }

          const status = await sessionService.getSessionStatusRaw(flow.sessionId);
          if (status === 'running') {
            return { kind: 'reschedule', deferredReason: 'running', sessionStatus: status };
          }
          if (status === 'idling') {
            return { kind: 'dispatch' };
          }
          if (status === 'creating' || status === 'connecting' || status === 'disconnected') {
            return { kind: 'reschedule', deferredReason: 'not_ready', sessionStatus: status };
          }
          if (status === 'ended') {
            if (sessionService.isResumeInFlight?.(flow.sessionId) === true) {
              return { kind: 'reschedule', deferredReason: 'resume_in_flight', sessionStatus: status };
            }
            return { kind: 'cleanup', reason: 'session_ended', sessionStatus: status };
          }
          if (status === null) {
            return { kind: 'cleanup', reason: 'session_missing' };
          }
          return { kind: 'reschedule', deferredReason: 'not_ready', sessionStatus: status };
        }),
      );
    });

    if (isMissingWorkspace(result)) {
      this.logIdleFallbackCleaned(flow, 'instance_deleted');
      this.cancelFlow(flow, 'instance_deleted');
      return;
    }
    const outcome = result as IdleFallbackOutcome;
    if (outcome.kind === 'stale') return;
    if (outcome.kind === 'cleanup') {
      if (outcome.sessionStatus) {
        logger.info(
          {
            event: 'compact-idle-fallback',
            workflowInstanceId: flow.workflowInstanceId,
            sessionId: flow.sessionId,
            nodeId: flow.nodeId,
            flowId: flow.flowId,
            sessionStatus: outcome.sessionStatus,
            action: 'cleaned',
            reason: outcome.reason,
          },
          'compact idle fallback cleaned flow',
        );
      } else {
        this.logIdleFallbackCleaned(flow, outcome.reason);
      }
      this.cancelFlow(flow, outcome.reason);
      return;
    }
    if (outcome.kind === 'reschedule') {
      if (!isActiveFlow(flow) || flow.phase !== 'AWAITING_COMPACT_IDLE') return;
      logger.info(
        {
          event: 'compact-idle-fallback',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          sessionStatus: outcome.sessionStatus ?? null,
          action: 'rescheduled',
          deferredReason: outcome.deferredReason,
        },
        'compact idle fallback rescheduled',
      );
      this.scheduleIdleFallback(flow);
      return;
    }
    if (outcome.kind === 'dispatch') {
      await this.dispatchFollowUpFromCompactIdle(flow, { viaIdleFallback: true });
    }
  }

  private async reconcileActivityWatchdog(sessionId: string, expectedFlowId: string): Promise<void> {
    const flow = flows.get(sessionId);
    if (!flow || flow.flowId !== expectedFlowId || flow.phase !== 'AWAITING_FOLLOWUP_ACTIVITY') {
      return;
    }
    const waitMs = flow.followUpDispatchedAt
      ? Date.now() - flow.followUpDispatchedAt.getTime()
      : 0;

    const result = await runWithInstanceSystemWorkspace(flow.workflowInstanceId, async () => {
      if (!isActiveFlow(flow) || flow.flowId !== expectedFlowId || flow.phase !== 'AWAITING_FOLLOWUP_ACTIVITY') {
        return { kind: 'stale' } as ActivityWatchdogOutcome;
      }
      return await nodeSessionGate.runDetached(flow.workflowInstanceId, flow.nodeId, () =>
        nodeSessionGate.runExclusive(flow.workflowInstanceId, flow.nodeId, async (): Promise<ActivityWatchdogOutcome> => {
        if (!isActiveFlow(flow) || flow.flowId !== expectedFlowId || flow.phase !== 'AWAITING_FOLLOWUP_ACTIVITY') {
          return { kind: 'stale' };
        }
        const instance = await loadLatestInstance(flow.workflowInstanceId);
        if (!instance || instance.deletedAt) {
          return { kind: 'cleanup', reason: 'instance_deleted' };
        }
        const node = findNode(instance, flow.nodeId);
        if (!node) return { kind: 'cleanup', reason: 'node_inactive' };
        if (String(node.sessionId ?? '') !== flow.sessionId) {
          return { kind: 'cleanup', reason: 'binding_changed' };
        }
        if (node.status !== 'RUNNING' && node.status !== 'REWORK') {
          return { kind: 'cleanup', reason: 'node_inactive' };
        }
        const executionEpoch = normalizeExecutionEpoch(node);
        const status = await sessionService.getSessionStatusRaw(flow.sessionId);
        if (status === 'running') {
          return { kind: 'activity', source: 'running' };
        }
        if (status === 'ended' || status === null) {
          return { kind: 'cleanup', reason: status === null ? 'session_missing' : 'session_ended' };
        }
        if (status === 'disconnected') {
          // 审核待确认 1 统一口径：disconnected 清理流程不额外重试
          return { kind: 'cleanup', reason: 'session_disconnected' };
        }
        if (status === 'creating' || status === 'connecting') {
          return { kind: 'not_ready', sessionStatus: status };
        }
        // status === 'idling'（或未知非就绪态）：先做只读 AcpMessage 主会话输出补证
        const proofStartedAt = Date.now();
        const proof = await AcpMessage.findOne({
          sessionId: flow.sessionId,
          direction: 'output',
          subagentId: null,
          createdAt: { $gt: flow.followUpDispatchedAt },
          type: { $nin: PROMPT_PROOF_EXCLUDED_TYPES },
        })
          .select('_id')
          .limit(1)
          .lean();
        const proofQueryMs = Date.now() - proofStartedAt;
        if (proof) {
          return { kind: 'activity', source: 'assistant_output_proof' };
        }
        return { kind: 'timeout', executionEpoch, proofQueryMs };
        }),
      );
    });

    if (isMissingWorkspace(result)) {
      this.cancelFlow(flow, 'instance_deleted');
      return;
    }
    const outcome = result as ActivityWatchdogOutcome;
    if (outcome.kind === 'stale') return;
    if (outcome.kind === 'cleanup') {
      this.cancelFlow(flow, outcome.reason);
      return;
    }
    if (outcome.kind === 'activity') {
      flow.activityObserved = true;
      logger.info(
        {
          event: 'compact-activity-observed',
          source: outcome.source,
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
        },
        'compact follow-up activity observed',
      );
      this.cancelFlow(flow, 'activity_observed');
      return;
    }
    if (outcome.kind === 'not_ready') {
      if (!isActiveFlow(flow) || flow.phase !== 'AWAITING_FOLLOWUP_ACTIVITY') return;
      // 未就绪：以短兜底间隔重新布防 watchdog 自身（不调用 reconcileIdleFallback，受 TTL 约束）
      this.scheduleActivityWatchdog(flow, config.workflowCompactIdleFallbackMs);
      return;
    }

    // timeout：先清理流程，再在释放闸门后告警并复用既有中断自动重试（携带闸门内捕获的 executionEpoch）
    this.cancelFlow(flow, 'watchdog_timeout');
    try {
      const retried = await nodeSessionGate.runDetached(flow.workflowInstanceId, flow.nodeId, () =>
        scheduleInterruptionRetry({
          instanceId: flow.workflowInstanceId,
          nodeId: flow.nodeId,
          sessionId: flow.sessionId,
          trigger: 'IDLED',
          executionEpoch: outcome.executionEpoch,
        }),
      );
      logger.warn(
        {
          event: 'compact-watchdog-timeout',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          waitMs,
          proofQueryMs: outcome.proofQueryMs,
          retryAction: retried.status,
        },
        'compact activity watchdog timeout',
      );
    } catch (err) {
      logger.error(
        {
          event: 'compact-watchdog-timeout',
          workflowInstanceId: flow.workflowInstanceId,
          sessionId: flow.sessionId,
          nodeId: flow.nodeId,
          flowId: flow.flowId,
          waitMs,
          proofQueryMs: outcome.proofQueryMs,
          retryAction: 'error',
          err,
        },
        'compact activity watchdog timeout retry trigger failed',
      );
    }
  }
}

export const compactCoordinator = new CompactCoordinator();

/** 测试辅助：读取当前活跃流程快照（仅用于单元测试断言内部阶段与定时器） */
export function getCompactFlowForTests(sessionId: string): CompactFlow | null {
  return flows.get(sessionId) ?? null;
}

export { CompactCoordinator };
