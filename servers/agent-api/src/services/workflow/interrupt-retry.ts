import { WorkflowInstance } from '../../models/workflow-instance.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { sessionService } from '../session.js';
import { SessionCommandFencedError } from '../session.js';
import { armSessionIdleWaiter, cancelSessionIdleWaiters } from '../session-idle-waiter.js';
import { todoService } from '../todo-service.js';
import { isReentrantLockError } from '../keyed-mutex.js';
import { workflowEngine, type WorkflowInstanceDoc, type WorkflowNodeDoc } from './engine.js';
import { initialModeModel, loadNodeConfig } from './node-config.js';
import { FALLBACK_PROMPT, IDLE_NUDGE_PROMPT } from './prompts.js';
import {
  epochMatchFilter,
  evaluateNodeFence,
  fenceLogFields,
  normalizeEpochValue,
  normalizeRetryCount,
  normalizeSessionId,
  type AbandonReason,
} from './execution-fence.js';
import { nodeSessionGate } from './node-session-gate.js';
import { runWithInstanceSystemWorkspace } from './workflow-system-workspace.js';
import { runWithWorkspace } from '../workspace-context.js';

const logger = rootLogger.child({ component: 'workflow-interrupt-retry' });

/** 中断来源：ENDED=会话结束（resume 后重发兜底提示词）/ IDLED=turn 结束空闲（重发停滞提醒） */
export type InterruptionTrigger = 'ENDED' | 'IDLED';

/** 自动重试次数上限（PRD 4.1：最多 10 次，约 2 小时窗口） */
export const INTERRUPT_RETRY_MAX = 10;

/** 单次重试「等待会话空闲」的截止时间（5 分钟） */
export const INTERRUPT_RETRY_IDLE_TIMEOUT_MS = 5 * 60_000;

/** 退避封顶（分钟） */
const INTERRUPT_RETRY_BACKOFF_CAP_MINUTES = 30;

/** 重入锁延迟重试上限（防御性分支，正常链路在实例锁外调用） */
const REENTRANT_RETRY_MAX = 3;
const REENTRANT_RETRY_BASE_MS = 100;

export interface RetryExecutionContext {
  instanceId: string;
  nodeId: string;
  sessionId: string | null;
  executionEpoch: number;
  trigger: InterruptionTrigger;
  retryCount: number;
}

export type ScheduleRetryResult =
  | { status: 'scheduled'; executionEpoch: number }
  | { status: 'exhausted' }
  | { status: 'skipped' }
  | { status: 'abandoned' };

/**
 * 第 N 次重试的延迟：0/1/2/4/8/16/30/30/30/30 分钟。
 * N≤1 → 0（首次立即执行）；N>10 收敛为封顶 30 分钟。
 */
export function interruptRetryDelayMs(retryNo: number): number {
  if (!Number.isFinite(retryNo) || retryNo <= 1) return 0;
  const normalized = Math.min(Math.trunc(retryNo), INTERRUPT_RETRY_MAX);
  return Math.min(2 ** (normalized - 2), INTERRUPT_RETRY_BACKOFF_CAP_MINUTES) * 60_000;
}

function triggerOf(node: WorkflowNodeDoc): InterruptionTrigger {
  return node.retryTrigger === 'IDLED' ? 'IDLED' : 'ENDED';
}

async function runInInstanceWorkspace<T>(
  instanceId: string,
  fallback: T,
  fn: () => Promise<T>,
): Promise<T> {
  const result = await runWithInstanceSystemWorkspace(instanceId, () => fn());
  if (result && typeof result === 'object' && 'exists' in (result as Record<string, unknown>)) {
    if ((result as { exists?: boolean }).exists === false) return fallback;
  }
  return result as T;
}

async function loadInstance(instanceId: string): Promise<WorkflowInstanceDoc | null> {
  // 受控 unscoped 读：实例可能为存量缺失 resourceWorkspaceId，系统上下文回退后仍按 _id 读取
  const resolved = await runWithWorkspace(undefined, async () => {
    const query = (WorkflowInstance as any).findById(instanceId);
    if (query && typeof query.lean === 'function') return await query.lean();
    if (query && typeof query.then === 'function') return await query;
    return query;
  });
  return (resolved ?? null) as WorkflowInstanceDoc | null;
}

async function updateInstance(
  filter: Record<string, unknown>,
  update: Record<string, unknown>,
): Promise<{ modifiedCount?: number } | null> {
  // 受控 unscoped 写：仅后台重试链路使用，按 _id/sessionId/epoch 条件闸门兜底
  return runWithWorkspace(undefined, async () =>
    ((await (WorkflowInstance as any).updateOne(filter, update)) ?? null) as { modifiedCount?: number } | null,
  );
}

async function classifyFenceReason(args: {
  instanceId: string;
  nodeId: string;
  sessionId: string | null;
  executionEpoch: number;
  retryPhase?: string | null;
}): Promise<AbandonReason> {
  const instance = await loadInstance(args.instanceId);
  if (args.sessionId && sessionService.isControlledStop?.(args.sessionId) === true) {
    return 'controlled_stop';
  }
  const result = evaluateNodeFence({
    instance,
    nodeId: args.nodeId,
    expectation: {
      executionEpoch: args.executionEpoch,
      sessionId: args.sessionId,
      statuses: ['RUNNING', 'REWORK'],
      ...(args.retryPhase !== undefined ? { retryPhase: args.retryPhase } : {}),
    },
  });
  return result.ok ? 'phase_changed' : result.reason;
}

/**
 * 排期一次中断重试（字段级 CAS，携带并推进 executionEpoch）。
 */
export async function scheduleInterruptionRetry(args: {
  instanceId: string;
  nodeId: string;
  sessionId: string | null;
  trigger: InterruptionTrigger;
  expectedPhase?: null | 'RECONNECTING';
  executionEpoch: number;
}): Promise<ScheduleRetryResult> {
  return runInInstanceWorkspace(args.instanceId, { status: 'skipped' } as ScheduleRetryResult, async () => {
    const { instanceId, nodeId, sessionId, trigger } = args;
    const expectedPhase = args.expectedPhase ?? null;
    const expectedEpoch = normalizeEpochValue(args.executionEpoch);

    type GateResult =
      | { kind: 'gate'; result: ScheduleRetryResult; nextCount?: number }
      | { kind: 'exhaust'; retryCount: number };

    const gateResult = await nodeSessionGate.runExclusive(instanceId, nodeId, async (): Promise<GateResult> => {
      const instance = await loadInstance(instanceId);
      const fenceCheck = evaluateNodeFence({
        instance,
        nodeId,
        expectation: {
          executionEpoch: expectedEpoch,
          sessionId,
          statuses: ['RUNNING', 'REWORK'],
          retryPhase: expectedPhase,
        },
      });
      if (!fenceCheck.ok) {
        logger.info(
          {
            ...fenceLogFields({
              workflowInstanceId: instanceId,
              nodeId,
              sessionId,
              executionEpoch: expectedEpoch,
              stage: 'schedule',
              reason: fenceCheck.reason,
            }),
            event: 'retry-schedule-skipped',
            expectedEpoch,
          },
          'interrupt retry schedule skipped by fence',
        );
        if (
          (fenceCheck.reason === 'epoch_mismatch' || fenceCheck.reason === 'session_changed') &&
          fenceCheck.currentEpoch !== undefined &&
          fenceCheck.currentEpoch !== expectedEpoch
        ) {
          logger.info(
            {
              event: 'retry-abandoned-manual-takeover',
              workflowInstanceId: instanceId,
              nodeId,
              sessionId,
              executionEpoch: expectedEpoch,
              newExecutionEpoch: fenceCheck.currentEpoch,
              stage: 'schedule',
              reason: fenceCheck.reason,
            },
            'interrupt retry schedule abandoned after manual takeover/new epoch',
          );
        }
        return { kind: 'gate', result: { status: 'skipped' } };
      }
      const node = fenceCheck.node;
      const currentCount = normalizeRetryCount(node.retryCount);
      if (currentCount >= INTERRUPT_RETRY_MAX) {
        return { kind: 'exhaust', retryCount: currentCount };
      }
      const nextCount = currentCount + 1;
      const nextEpoch = expectedEpoch + 1;
      const nextRetryAt = new Date(Date.now() + interruptRetryDelayMs(nextCount));
      const update = await updateInstance(
        {
          _id: instanceId,
          deletedAt: null,
          nodes: {
            $elemMatch: {
              nodeId,
              sessionId: normalizeSessionId(sessionId),
              status: { $in: ['RUNNING', 'REWORK'] },
              executionEpoch: epochMatchFilter(expectedEpoch),
              retryPhase: expectedPhase,
              retryCount: currentCount === 0 ? { $in: [0, null] } : currentCount,
            },
          },
        },
        {
          $set: {
            'nodes.$.retryCount': nextCount,
            'nodes.$.nextRetryAt': nextRetryAt,
            'nodes.$.retryPhase': 'SCHEDULED',
            'nodes.$.retryTrigger': trigger,
            'nodes.$.retryDeadlineAt': null,
            'nodes.$.executionEpoch': nextEpoch,
          },
        },
      );
      if (!update?.modifiedCount) {
        logger.info(
          {
            event: 'retry-schedule-skipped',
            workflowInstanceId: instanceId,
            nodeId,
            sessionId,
            expectedEpoch,
            executionEpoch: expectedEpoch,
            stage: 'schedule',
          },
          'interrupt retry schedule skipped by CAS',
        );
        return { kind: 'gate', result: { status: 'skipped' } };
      }
      logger.info(
        {
          event: 'retry-scheduled',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId,
          executionEpoch: nextEpoch,
          retryCount: nextCount,
          delayMs: interruptRetryDelayMs(nextCount),
          trigger,
        },
        'interrupt retry scheduled',
      );
      return { kind: 'gate', result: { status: 'scheduled', executionEpoch: nextEpoch }, nextCount };
    });

    if (gateResult.kind === 'exhaust') {
      const exhausted = await exhaustInterruptionRetry({
        instanceId,
        nodeId,
        sessionId,
        retryCount: gateResult.retryCount,
        executionEpoch: expectedEpoch,
      });
      return { status: exhausted.applied || exhausted.deferred ? 'exhausted' : 'abandoned' };
    }

    const result = gateResult.result;
    if (result.status === 'scheduled' && gateResult.nextCount === 1) {
      void workflowEngine
        .runOutsideTransitionLock(instanceId, () =>
          executeScheduledRetry(instanceId, nodeId, {
            executionEpoch: result.executionEpoch,
            sessionId: normalizeSessionId(sessionId),
          }),
        )
        .catch((err) => {
          logger.warn({ event: 'retry-immediate-failed', workflowInstanceId: instanceId, nodeId, err }, 'immediate interrupt retry failed');
        });
    }
    return result;
  });
}

/**
 * 执行一次已到期的重试（调度器与「首次立即」共用）。
 */
export async function executeScheduledRetry(
  instanceId: string,
  nodeId: string,
  expected?: { executionEpoch: number; sessionId: string | null },
): Promise<void> {
  await runInInstanceWorkspace(instanceId, undefined as void, async () => {
    const startedAt = Date.now();
    // claim CAS（含 expected 缺省时的预读/占位）与快照读取统一在节点会话闸门短临界区内完成
    const claimResult = await nodeSessionGate.runExclusive(instanceId, nodeId, async () => {
      let expectedEpoch = expected ? normalizeEpochValue(expected.executionEpoch) : undefined;
      let expectedSessionId = expected ? normalizeSessionId(expected.sessionId) : undefined;
      if (expected === undefined) {
        const pre = await loadInstance(instanceId);
        const preNode = pre?.nodes?.find((item) => item.nodeId === nodeId);
        if (!pre || pre.deletedAt || !preNode) return null;
        expectedEpoch = normalizeEpochValue(preNode.executionEpoch);
        expectedSessionId = normalizeSessionId(preNode.sessionId);
      }
      if (expectedEpoch === undefined) return null;
      const now = new Date();
      const claimed = await updateInstance(
        {
          _id: instanceId,
          deletedAt: null,
          nodes: {
            $elemMatch: {
              nodeId,
              status: { $in: ['RUNNING', 'REWORK'] },
              retryPhase: 'SCHEDULED',
              nextRetryAt: { $lte: now },
              ...(expectedSessionId !== undefined ? { sessionId: expectedSessionId } : {}),
              executionEpoch: epochMatchFilter(expectedEpoch),
            },
          },
        },
        {
          $set: {
            'nodes.$.retryPhase': 'RECONNECTING',
            'nodes.$.retryDeadlineAt': new Date(now.getTime() + INTERRUPT_RETRY_IDLE_TIMEOUT_MS),
            'nodes.$.executionEpoch': expectedEpoch + 1,
          },
        },
      );
      if (!claimed?.modifiedCount) return null; // 单赢家

      const claimedEpoch = expectedEpoch + 1;
      const instance = await loadInstance(instanceId);
      if (!instance || instance.deletedAt) return null;
      const node = instance.nodes.find((item) => item.nodeId === nodeId);
      if (!node) return null;
      return { instance, node, claimedEpoch };
    });
    if (!claimResult) return;
    const { instance, node, claimedEpoch } = claimResult;

    const sessionId = normalizeSessionId(node.sessionId);
    const trigger = triggerOf(node);

    if (sessionId && sessionService.isControlledStop?.(sessionId) === true) {
      // 等待器取消不持闸门；cancelInterruptionRetry 内部自行获取节点闸门做条件 CAS
      cancelSessionIdleWaiters({ sessionId, executionEpoch: claimedEpoch });
      await cancelInterruptionRetry({
        instanceId,
        nodeId,
        sessionId,
        executionEpoch: claimedEpoch,
      });
      logger.info(
        {
          event: 'retry-abandoned-fenced',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId,
          executionEpoch: claimedEpoch,
          stage: 'controlled-stop',
          reason: 'controlled_stop',
        },
        'interrupt retry abandoned: controlled stop',
      );
      return;
    }

    const ctx: RetryExecutionContext = {
      instanceId,
      nodeId,
      sessionId,
      executionEpoch: claimedEpoch,
      trigger,
      retryCount: normalizeRetryCount(node.retryCount),
    };

    let result: PipelineResult = { outcome: 'retry' };
    if (!sessionId) {
      logger.info({ event: 'retry-step', step: 'session-missing', workflowInstanceId: instanceId, nodeId }, 'interrupt retry session id missing');
    } else {
      try {
        result = await runRetryPipeline(instance, node, sessionId, trigger, ctx);
      } catch (err) {
        logger.warn(
          { event: 'retry-pipeline-failed', workflowInstanceId: instanceId, nodeId, sessionId, executionEpoch: claimedEpoch, err },
          'interrupt retry pipeline failed',
        );
        result = { outcome: 'retry' };
      }
    }

    if (result.outcome === 'success' && sessionId) {
      const nextEpoch = claimedEpoch + 1;
      // success 清理调度 CAS 同样置于节点会话闸门短临界区，避免与人工重启/转移交错
      const clearedOutcome = await nodeSessionGate.runExclusive(instanceId, nodeId, async () => {
        const cleared = await updateInstance(
          {
            _id: instanceId,
            deletedAt: null,
            nodes: {
              $elemMatch: {
                nodeId,
                sessionId,
                status: { $in: ['RUNNING', 'REWORK'] },
                retryPhase: 'RECONNECTING',
                executionEpoch: epochMatchFilter(claimedEpoch),
              },
            },
          },
          {
            $set: {
              'nodes.$.retryPhase': null,
              'nodes.$.nextRetryAt': null,
              'nodes.$.retryDeadlineAt': null,
              'nodes.$.retryTrigger': null,
              'nodes.$.executionEpoch': nextEpoch,
            },
          },
        );
        if (!cleared?.modifiedCount) {
          const reason = await classifyFenceReason({
            instanceId,
            nodeId,
            sessionId,
            executionEpoch: claimedEpoch,
            retryPhase: 'RECONNECTING',
          });
          return { cleared: false, reason };
        }
        return { cleared: true as const };
      });
      if (!clearedOutcome.cleared) {
        logger.info(
          {
            event: 'retry-abandoned-fenced',
            workflowInstanceId: instanceId,
            nodeId,
            sessionId,
            executionEpoch: claimedEpoch,
            stage: 'clear',
            reason: clearedOutcome.reason,
          },
          'interrupt retry clear schedule skipped by fence',
        );
        return;
      }
      logger.info(
        {
          event: 'retry-executed',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId,
          executionEpoch: nextEpoch,
          retryCount: ctx.retryCount,
          trigger,
          durationMs: Date.now() - startedAt,
        },
        'interrupt retry executed',
      );
      return;
    }

    if (result.outcome === 'abandon') {
      logger.info(
        {
          event: 'retry-abandoned-fenced',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId,
          executionEpoch: claimedEpoch,
          stage: 'pipeline',
          reason: result.reason,
          durationMs: Date.now() - startedAt,
        },
        'interrupt retry abandoned safely',
      );
      if (result.reason === 'epoch_mismatch' || result.reason === 'session_changed') {
        const latest = await loadInstance(instanceId);
        const latestNode = latest?.nodes?.find((item) => item.nodeId === nodeId);
        const newExecutionEpoch = latestNode
          ? normalizeEpochValue(latestNode.executionEpoch)
          : undefined;
        logger.info(
          {
            event: 'retry-abandoned-manual-takeover',
            workflowInstanceId: instanceId,
            nodeId,
            sessionId,
            executionEpoch: claimedEpoch,
            ...(newExecutionEpoch !== undefined ? { newExecutionEpoch } : {}),
            stage: 'pipeline',
            reason: result.reason,
            durationMs: Date.now() - startedAt,
          },
          'interrupt retry abandoned after manual takeover/new epoch',
        );
      }
      if (result.reason === 'controlled_stop' && sessionId) {
        await cancelInterruptionRetry({
          instanceId,
          nodeId,
          sessionId,
          executionEpoch: claimedEpoch,
        });
      }
      return;
    }

    // 业务失败：只有当前代次/会话/阶段仍有效时才可重排
    const scheduled = await scheduleInterruptionRetry({
      instanceId,
      nodeId,
      sessionId,
      trigger,
      expectedPhase: 'RECONNECTING',
      executionEpoch: claimedEpoch,
    });
    if (scheduled.status === 'exhausted') {
      logger.warn(
        { event: 'retry-exhausted', workflowInstanceId: instanceId, nodeId, sessionId, executionEpoch: claimedEpoch, retryCount: ctx.retryCount },
        'interrupt retry exhausted',
      );
    } else if (scheduled.status === 'scheduled') {
      logger.warn(
        { event: 'retry-failed', workflowInstanceId: instanceId, nodeId, sessionId, executionEpoch: scheduled.executionEpoch, result: scheduled.status },
        'interrupt retry failed, rescheduled',
      );
    } else {
      const reason = await classifyFenceReason({
        instanceId,
        nodeId,
        sessionId,
        executionEpoch: claimedEpoch,
        retryPhase: 'RECONNECTING',
      });
      logger.info(
        {
          event: 'retry-reschedule-suppressed',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId,
          executionEpoch: claimedEpoch,
          reason,
        },
        'interrupt retry reschedule suppressed by fence',
      );
    }
  });
}

type PipelineResult =
  | { outcome: 'success' }
  | { outcome: 'retry' }
  | { outcome: 'abandon'; reason: AbandonReason };

async function runRetryPipeline(
  instance: WorkflowInstanceDoc,
  node: WorkflowNodeDoc,
  sessionId: string,
  trigger: InterruptionTrigger,
  ctx: RetryExecutionContext,
): Promise<PipelineResult> {
  const userId = instance.userId.toString();
  const instanceId = instance._id.toString();
  const nodeId = node.nodeId;

  if (sessionService.isControlledStop?.(sessionId) === true) {
    return { outcome: 'abandon', reason: 'controlled_stop' };
  }

  // 恢复前检查 + close/resume 布防均在节点会话闸门短临界区内，等待空闲不持闸门
  type PreResult =
    | { kind: 'continue' }
    | { kind: 'retry' }
    | { kind: 'abandon'; reason: AbandonReason }
    | { kind: 'ready'; waiter: ReturnType<typeof armSessionIdleWaiter> };

  const pre = await nodeSessionGate.runExclusive(instanceId, nodeId, async (): Promise<PreResult> => {
    const fresh = await loadInstance(instanceId);
    const fenceCheck = evaluateNodeFence({
      instance: fresh,
      nodeId,
      expectation: {
        executionEpoch: ctx.executionEpoch,
        sessionId,
        statuses: ['RUNNING', 'REWORK'],
        retryPhase: 'RECONNECTING',
      },
    });
    if (!fenceCheck.ok) {
      cancelSessionIdleWaiters({ sessionId, executionEpoch: ctx.executionEpoch });
      return { kind: 'abandon', reason: fenceCheck.reason };
    }
    if (sessionService.isControlledStop?.(sessionId) === true) {
      return { kind: 'abandon', reason: 'controlled_stop' };
    }
    const status = await sessionService.getSessionStatusRaw(sessionId);
    if (!status) {
      logger.info({ event: 'retry-step', step: 'session-missing', workflowInstanceId: instanceId, nodeId, sessionId }, 'interrupt retry session doc missing');
      return { kind: 'retry' };
    }
    const fence = {
      mode: 'active-retry' as const,
      instanceId,
      nodeId,
      sessionId,
      executionEpoch: ctx.executionEpoch,
      requireRetryPhase: 'RECONNECTING' as const,
    };
    if (status !== 'ended' && status !== 'disconnected') {
      try {
        await sessionService.close(sessionId, userId, {
          suppressFallback: true,
          reason: 'workflow_interruption_retry',
          fence,
        });
      } catch (err) {
        if (err instanceof SessionCommandFencedError) {
          return { kind: 'abandon', reason: (err.reason as AbandonReason) ?? 'phase_changed' };
        }
        throw err;
      }
    }

    // 必须在 resume 之前布防：覆盖 close 侧 ended 与事件早到，并按 (sessionId, epoch) 作用域登记
    const waiter = armSessionIdleWaiter({
      sessionId,
      executionEpoch: ctx.executionEpoch,
      timeoutMs: INTERRUPT_RETRY_IDLE_TIMEOUT_MS,
    });

    let initial: { modeId?: string; modelId?: string } | undefined;
    try {
      const configuredNode = await loadNodeConfig(instance, node);
      initial = initialModeModel(configuredNode.agentConfig);
    } catch {
      /* ignore — retry must not be blocked by config lookup */
    }

    let resumed: { success: boolean; status: string; error?: string; fenced?: boolean };
    try {
      resumed = await sessionService.resume(sessionId, userId, initial, undefined, { fence });
    } catch (err) {
      waiter.cancel();
      if (err instanceof SessionCommandFencedError) {
        return { kind: 'abandon', reason: (err.reason as AbandonReason) ?? 'phase_changed' };
      }
      logger.warn({ event: 'retry-resume-threw', workflowInstanceId: instanceId, nodeId, sessionId, err }, 'resume threw during interrupt retry');
      return { kind: 'retry' };
    }
    logger.info(
      {
        event: 'retry-step',
        step: 'resumed',
        workflowInstanceId: instanceId,
        nodeId,
        sessionId,
        executionEpoch: ctx.executionEpoch,
        before: status,
        success: resumed.success,
        resumeStatus: resumed.status,
        error: resumed.error,
      },
      'interrupt retry resume issued',
    );
    if (!resumed.success) {
      waiter.cancel();
      if (resumed.fenced) {
        return { kind: 'abandon', reason: 'phase_changed' };
      }
      logger.info(
        { event: 'retry-step', step: 'resume-failed', workflowInstanceId: instanceId, nodeId, sessionId, status: resumed.status, error: resumed.error },
        'interrupt retry resume failed',
      );
      return { kind: 'retry' };
    }
    return { kind: 'ready', waiter };
  });

  if (pre.kind === 'abandon') {
    logger.info(
      {
        event: 'retry-abandoned-fenced',
        workflowInstanceId: instanceId,
        nodeId,
        sessionId,
        executionEpoch: ctx.executionEpoch,
        stage: 'pre-resume',
        reason: pre.reason,
      },
      'interrupt retry abandoned before resume',
    );
    return { outcome: 'abandon', reason: pre.reason };
  }
  if (pre.kind === 'retry') return { outcome: 'retry' };
  if (pre.kind === 'continue') return { outcome: 'retry' };
  const waiter = pre.waiter;

  const idleResult = await waiter.promise;
  if (idleResult === 'cancelled') {
    const reason = await nodeSessionGate.runExclusive(instanceId, nodeId, async () => {
      const classified = await classifyFenceReason({
        instanceId,
        nodeId,
        sessionId,
        executionEpoch: ctx.executionEpoch,
        retryPhase: 'RECONNECTING',
      });
      cancelSessionIdleWaiters({ sessionId, executionEpoch: ctx.executionEpoch });
      return classified;
    });
    return { outcome: 'abandon', reason };
  }

  return nodeSessionGate.runExclusive(instanceId, nodeId, async (): Promise<PipelineResult> => {
    const fresh = await loadInstance(instanceId);
    const fenceCheck = evaluateNodeFence({
      instance: fresh,
      nodeId,
      expectation: {
        executionEpoch: ctx.executionEpoch,
        sessionId,
        statuses: ['RUNNING', 'REWORK'],
        retryPhase: 'RECONNECTING',
      },
    });
    if (!fenceCheck.ok) {
      cancelSessionIdleWaiters({ sessionId, executionEpoch: ctx.executionEpoch });
      logger.info(
        {
          event: 'retry-abandoned-fenced',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId,
          executionEpoch: ctx.executionEpoch,
          stage: 'post-wait',
          reason: fenceCheck.reason,
        },
        'interrupt retry abandoned after wait',
      );
      return { outcome: 'abandon', reason: fenceCheck.reason };
    }
    if (sessionService.isControlledStop?.(sessionId) === true) {
      return { outcome: 'abandon', reason: 'controlled_stop' };
    }
    if (idleResult !== 'idle') {
      logger.info(
        { event: 'retry-step', step: 'idle-timeout', workflowInstanceId: instanceId, nodeId, sessionId, result: idleResult },
        'interrupt retry wait idle failed',
      );
      return { outcome: 'retry' };
    }
    const fence = {
      mode: 'active-retry' as const,
      instanceId,
      nodeId,
      sessionId,
      executionEpoch: ctx.executionEpoch,
      requireRetryPhase: 'RECONNECTING' as const,
    };
    try {
      await sessionService.addMessage(
        sessionId,
        {
          direction: 'input',
          type: 'text',
          content: trigger === 'IDLED' ? IDLE_NUDGE_PROMPT : FALLBACK_PROMPT,
        },
        undefined,
        { fence },
      );
    } catch (err) {
      if (err instanceof SessionCommandFencedError) {
        cancelSessionIdleWaiters({ sessionId, executionEpoch: ctx.executionEpoch });
        logger.info(
          {
            event: 'retry-send-fenced',
            workflowInstanceId: instanceId,
            nodeId,
            sessionId,
            executionEpoch: ctx.executionEpoch,
            reason: err.reason,
          },
          'interrupt retry send rejected by session command fence',
        );
        return { outcome: 'abandon', reason: (err.reason as AbandonReason) ?? 'phase_changed' };
      }
      throw err;
    }
    return { outcome: 'success' };
  });
}

function isActiveRetryNode(node: { status?: unknown; retryPhase?: unknown }): boolean {
  const statusActive = node.status === 'RUNNING' || node.status === 'REWORK';
  const phaseActive = node.retryPhase === 'SCHEDULED' || node.retryPhase === 'RECONNECTING';
  return statusActive && phaseActive;
}

function logCancelInterruptionRetrySkipped(args: {
  instanceId: string;
  nodeId: string;
  sessionId: string | null;
  executionEpoch?: number;
  reason: string;
}): void {
  logger.info(
    {
      event: 'retry-cancel-skipped',
      workflowInstanceId: args.instanceId,
      nodeId: args.nodeId,
      sessionId: normalizeSessionId(args.sessionId),
      ...(args.executionEpoch !== undefined ? { executionEpoch: args.executionEpoch } : {}),
      reason: args.reason,
    },
    'interrupt retry cancel skipped by fence',
  );
}

/**
 * 清除指定节点/会话的中断自动重试排期并复位 retryCount（受控关闭抑制专用）。
 *
 * 条件写必须同时守卫 status∈[RUNNING,REWORK] 且 retryPhase∈[SCHEDULED,RECONNECTING]：
 * 引擎转移预保存 hook 期间 DB 仍可能是旧状态/旧 sessionId，但节点并非活动重试，
 * 此时取消必须零写、不推进 executionEpoch，避免破坏引擎转移快照产生间隙冲突。
 */
export async function cancelInterruptionRetry(args: {
  instanceId: string;
  nodeId: string;
  sessionId: string | null;
  executionEpoch?: number;
}): Promise<void> {
  await runInInstanceWorkspace(args.instanceId, undefined as void, async () => {
    await nodeSessionGate.runExclusive(args.instanceId, args.nodeId, async () => {
      let expectedEpoch = args.executionEpoch;
      if (expectedEpoch === undefined) {
        const instance = await loadInstance(args.instanceId);
        if (!instance || instance.deletedAt) {
          logCancelInterruptionRetrySkipped({ ...args, reason: 'instance_missing' });
          return;
        }
        const node = instance.nodes?.find((item) => item.nodeId === args.nodeId);
        if (!node) {
          logCancelInterruptionRetrySkipped({ ...args, reason: 'node_missing' });
          return;
        }
        if (normalizeSessionId(node.sessionId) !== normalizeSessionId(args.sessionId)) {
          logCancelInterruptionRetrySkipped({ ...args, reason: 'session_changed' });
          return;
        }
        if (!isActiveRetryNode(node)) {
          logCancelInterruptionRetrySkipped({ ...args, reason: 'not_active_retry' });
          return;
        }
        expectedEpoch = normalizeEpochValue(node.executionEpoch);
      }
      const normalizedEpoch = normalizeEpochValue(expectedEpoch);
      const update = await updateInstance(
        {
          _id: args.instanceId,
          deletedAt: null,
          nodes: {
            $elemMatch: {
              nodeId: args.nodeId,
              status: { $in: ['RUNNING', 'REWORK'] },
              retryPhase: { $in: ['SCHEDULED', 'RECONNECTING'] },
              sessionId: normalizeSessionId(args.sessionId),
              executionEpoch: epochMatchFilter(normalizedEpoch),
            },
          },
        },
        {
          $set: {
            'nodes.$.retryCount': 0,
            'nodes.$.nextRetryAt': null,
            'nodes.$.retryPhase': null,
            'nodes.$.retryDeadlineAt': null,
            'nodes.$.retryTrigger': null,
            'nodes.$.executionEpoch': normalizedEpoch + 1,
          },
        },
      );
      if (update?.modifiedCount) {
        logger.debug(
          {
            event: 'execution-fence-advanced',
            workflowInstanceId: args.instanceId,
            nodeId: args.nodeId,
            executionEpoch: normalizedEpoch + 1,
            cause: 'cancel-interruption-retry',
          },
          'interrupt retry schedule cancelled',
        );
      } else {
        logCancelInterruptionRetrySkipped({
          ...args,
          executionEpoch: normalizedEpoch,
          reason: 'cas_mismatch',
        });
      }
    });
  });
}

/**
 * 重试用尽：锁内条件转移 `retryExhausted` + 仅实际生效后创建人工介入待办。
 */
export async function exhaustInterruptionRetry(args: {
  instanceId: string;
  nodeId: string;
  sessionId: string | null;
  retryCount: number;
  executionEpoch: number;
  attempt?: number;
}): Promise<{ applied: boolean; deferred?: boolean }> {
  return runInInstanceWorkspace(args.instanceId, { applied: false } as { applied: boolean; deferred?: boolean }, async () => {
    const { instanceId, nodeId, sessionId, retryCount, executionEpoch } = args;
    const attempt = args.attempt ?? 0;
    const reason = `中断自动重试 ${retryCount} 次仍未推进，需要人工介入`;
    let result: { applied: true; node: unknown } | { applied: false; reason: AbandonReason };
    try {
      result = await workflowEngine.transitionFenced(instanceId, nodeId, 'retryExhausted', {
        reason,
        expectedEpoch: executionEpoch,
        expectedSessionId: normalizeSessionId(sessionId),
      });
    } catch (err) {
      if (isReentrantLockError(err)) {
        if (attempt >= REENTRANT_RETRY_MAX) {
          logger.warn(
            { event: 'retry-exhausted-deferred-exhausted', workflowInstanceId: instanceId, nodeId, attempt },
            'retryExhausted deferred retry exhausted',
          );
          return { applied: false };
        }
        const delay = REENTRANT_RETRY_BASE_MS * 2 ** attempt;
        const timer = setTimeout(() => {
          void workflowEngine
            .runOutsideTransitionLock(instanceId, () =>
              exhaustInterruptionRetry({ ...args, attempt: attempt + 1 }),
            )
            .catch((retryErr: unknown) => {
              logger.warn(
                { event: 'retry-exhausted-deferred-failed', workflowInstanceId: instanceId, nodeId, attempt: attempt + 1, err: retryErr },
                'retryExhausted deferred retry failed',
              );
            });
        }, delay);
        timer.unref?.();
        return { applied: false, deferred: true };
      }
      logger.warn({ event: 'retry-exhausted-transition-failed', workflowInstanceId: instanceId, nodeId, err }, 'retryExhausted transition failed');
      return { applied: false };
    }

    if (!result.applied) {
      logger.info(
        {
          event: 'retry-abandoned-fenced',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId,
          executionEpoch,
          stage: 'retry_exhausted',
          reason: result.reason,
        },
        'retryExhausted transition skipped by fence',
      );
      return { applied: false };
    }

    try {
      const instance = (await loadInstance(instanceId)) as unknown as
        | (WorkflowInstanceDoc & { name: string })
        | null;
      const node = instance?.nodes.find((item) => item.nodeId === nodeId);
      if (!instance || !node) {
        logger.warn({ event: 'retry-exhausted-todo-skipped', workflowInstanceId: instanceId, nodeId }, 'retry exhausted todo skipped: instance/node missing');
        return { applied: true };
      }
      await todoService.createWorkflowInterventionTodo({
        userId: instance.userId.toString(),
        instanceId,
        instanceName: instance.name,
        nodeId,
        nodeName: node.name,
        sessionId: sessionId ?? '',
        reason,
      });
    } catch (err) {
      logger.warn({ event: 'retry-exhausted-todo-failed', workflowInstanceId: instanceId, nodeId, err }, 'retry exhausted todo failed');
    }
    return { applied: true };
  });
}
