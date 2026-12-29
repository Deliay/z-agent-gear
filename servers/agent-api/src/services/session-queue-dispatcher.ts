import { SessionQueuedPrompt } from '../models/session-queued-prompt.js';
import { Session } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { sessionService } from './session.js';
import { assertSessionChatWritable } from './session-write-guard.js';
import { normalizeSessionRuntimeKind } from '../models/session.js';
import { hostedRunner } from './bot/hosted-runner.js';
import { checkpointService, CheckpointError } from './checkpoint-service.js';
import { sessionQueueService, mapQueuedPrompt, type QueuedPromptRecord } from './session-queue.js';
import { resolveSessionWorkspaceByDoc } from './session-workspace.js';
import { runWithWorkspace } from './workspace-context.js';
import { logger as rootLogger } from '../observability/logger.js';
import type { SessionStatusEvent } from './session.js';

const logger = rootLogger.child({ component: 'session-queue' });

/** `DISPATCHING` 滞留阈值：超过即进入自愈复查（崩溃/重启后最迟 60s 收敛） */
export const DISPATCH_STALE_MS = 60_000;
/** 在途派发门控 TTL：状态回写窗口兜底（超时视为可再次派发） */
export const DISPATCH_IN_FLIGHT_TTL_MS = 10_000;
/** 幂等键近窗解析条数（崩溃窗口亚秒级 + 一轮一条，50 条充分） */
export const DISPATCH_IDEMPOTENCY_WINDOW = 50;
/** 连续派发失败上限（达到即终态取消） */
export const DISPATCH_MAX_ATTEMPTS = 3;

export type DispatchTrigger = 'idle' | 'explicit' | 'enqueue' | 'steer';

function truncateError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.slice(0, 500);
}

export class SessionQueueDispatcher {
  /** 在途派发门控（进程内 Map；单实例部署约束同 keyed-mutex） */
  private readonly inFlight = new Map<string, number>();

  /** 是否处于在途门控（含 10s TTL 兜底） */
  isGated(sessionId: string): boolean {
    const since = this.inFlight.get(sessionId);
    if (since === undefined) return false;
    if (Date.now() - since >= DISPATCH_IN_FLIGHT_TTL_MS) {
      this.inFlight.delete(sessionId);
      return false;
    }
    return true;
  }

  /** 置位在途门控（派发成功后调用） */
  markInFlight(sessionId: string): void {
    this.inFlight.set(sessionId, Date.now());
  }

  /** 任一状态事件解除门控（running/idling/ended/disconnected/removed） */
  releaseGate(sessionId: string): void {
    this.inFlight.delete(sessionId);
  }

  /** 清空进程内状态（会话 removed / 测试） */
  reset(sessionId?: string): void {
    if (sessionId) this.inFlight.delete(sessionId);
    else this.inFlight.clear();
  }

  /**
   * 派发冻结入口：`running | requires_action → idle` 边沿（`promptCompleted:true`）。
   * 同一串行段内「滞留复查 → 门控 → 状态/可写 → CAS 认领 → 下发 → 成功删除/失败回退」，
   * 每次消费机会至多认领一条。
   */
  async onIdleEdge(sessionId: string): Promise<void> {
    await this.tryDispatch(sessionId, 'idle');
  }

  /** 显式入口（`dispatchQueuedPrompt` / 空闲态入队/纠偏后置）：返回被认领项快照（未派发为 null） */
  async tryDispatch(sessionId: string, trigger: DispatchTrigger): Promise<Record<string, unknown> | null> {
    // G7 在途写拦截：回滚持锁期间拒绝队列派发（防回滚中被并发改盘）
    if (await checkpointService.isRevertInProgress(sessionId)) {
      if (trigger === 'idle') {
        logger.info({ event: 'session-queue-dispatch-skipped', sessionId, trigger }, 'queued prompt dispatch skipped: revert in progress');
        return null;
      }
      throw new CheckpointError('revert in progress', 'REVERT_IN_PROGRESS');
    }
    return sessionQueueService.runExclusive(sessionId, () => this.dispatchWithinLock(sessionId, trigger));
  }

  /**
   * 调用方已持有同会话串行段时使用（队列服务空闲态后置派发）。
   * 不可在未持锁场景直接调用（会绕过滞留复查/上限计数的原子可见性）。
   */
  async dispatchWithinLock(
    sessionId: string,
    trigger: DispatchTrigger,
  ): Promise<Record<string, unknown> | null> {
    await this.recoverWithinLock(sessionId);

    if (this.isGated(sessionId)) return null;

    const session = (await Session.findById(sessionId).lean()) as Record<string, unknown> | null;
    if (!session || session.status !== 'idling') return null;
    if (String(session.protocolMode ?? 'ACP') === 'PTY_CLI') return null;
    if (!(await this.isWritable(session))) return null;

    const claimed = (await SessionQueuedPrompt.findOneAndUpdate(
      { sessionId, status: 'PENDING' },
      { $set: { status: 'DISPATCHING' } },
      { sort: { mode: -1, createdAt: 1, _id: 1 }, new: true },
    ).lean()) as QueuedPromptRecord | null;
    if (!claimed) return null;

    const queuedPromptId = String(claimed._id ?? '');
    await sessionQueueService.publishChanged(sessionId);

    const parts = Array.isArray(claimed.parts) ? (claimed.parts as never[]) : [];
    const startedAt = Date.now();
    let messageId = '';
    try {
      const saved = await sessionService.addMessage(sessionId, {
        direction: 'input',
        type: 'text',
        content: typeof claimed.content === 'string' ? claimed.content : '',
        ...(parts.length > 0 ? { parts } : {}),
        queuedPromptId,
      }, {
        workspaceId: session.workspaceId ? String(session.workspaceId) : null,
        runtimeKind: (session.runtimeKind as string | null | undefined) ?? null,
      });
      messageId = String((saved as { id?: unknown; _id?: unknown }).id ?? (saved as { _id?: unknown })._id ?? '');
    } catch (err) {
      await this.failClaimed(sessionId, claimed, err);
      return null;
    }

    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      void hostedRunner
        .enqueueTurn(sessionId, messageId, { initiatorUserId: String(session.userId) })
        .catch(() => undefined);
    }

    await SessionQueuedPrompt.deleteOne({ _id: claimed._id, sessionId, status: 'DISPATCHING' });
    await sessionQueueService.publishChanged(sessionId);
    this.markInFlight(sessionId);
    logger.info(
      {
        event: 'session-queue-dispatched',
        sessionId,
        queuedPromptId,
        trigger,
        durationMs: Date.now() - startedAt,
        attempt: Number(claimed.attempts ?? 0),
      },
      'queued prompt dispatched',
    );
    return mapQueuedPrompt({ ...claimed, status: 'DISPATCHING' }, { summary: false });
  }

  /** 失败收敛：回退 PENDING（attempts+1）或 ≥3 终态 CANCELLED + queue:error(dispatch_failed) */
  private async failClaimed(
    sessionId: string,
    claimed: QueuedPromptRecord,
    err: unknown,
  ): Promise<void> {
    const queuedPromptId = String(claimed._id ?? '');
    const attempts = Number(claimed.attempts ?? 0) + 1;
    if (attempts >= DISPATCH_MAX_ATTEMPTS) {
      const message = truncateError(err);
      await SessionQueuedPrompt.updateOne(
        { _id: claimed._id, sessionId, status: 'DISPATCHING' },
        { $set: { status: 'CANCELLED', attempts, error: message } },
      );
      await sessionQueueService.publishChanged(sessionId);
      await sessionQueueService.publishError(sessionId, {
        queuedPromptId,
        kind: 'dispatch_failed',
        message: '队列消息自动发送失败，已取消该条（3 次未成功）',
      });
      logger.error(
        { event: 'session-queue-dispatch-cancelled', sessionId, queuedPromptId, attempts, err },
        'queued prompt dispatch failed terminally',
      );
      return;
    }
    await SessionQueuedPrompt.updateOne(
      { _id: claimed._id, sessionId, status: 'DISPATCHING' },
      { $set: { status: 'PENDING', attempts } },
    );
    await sessionQueueService.publishChanged(sessionId);
    logger.warn(
      { event: 'session-queue-dispatch-retry', sessionId, queuedPromptId, attempts, err },
      'queued prompt dispatch failed, rolled back to pending',
    );
  }

  /**
   * 恢复链路独立入口（D14）：仅做 `DISPATCHING` 滞留复查（补删/回退 + 通知），
   * **绝不认领/派发 `PENDING`**——恢复后仅提示「继续发送 / 清空队列」，不自动派发。
   *
   * 挂接点：裸 `idling`（resume 真正完成）与队列读路径入口。
   */
  async recoverStaleDispatching(sessionId: string): Promise<void> {
    await sessionQueueService.runExclusive(sessionId, () => this.recoverWithinLock(sessionId));
  }

  /** 滞留复查（调用方需持有同会话串行段） */
  async recoverWithinLock(sessionId: string): Promise<void> {
    const staleBefore = new Date(Date.now() - DISPATCH_STALE_MS);
    const stale = (await SessionQueuedPrompt.find({
      sessionId,
      status: 'DISPATCHING',
      updatedAt: { $lt: staleBefore },
    }).lean()) as QueuedPromptRecord[];
    if (stale.length === 0) return;

    let changed = false;
    for (const doc of stale) {
      const queuedPromptId = String(doc._id ?? '');
      const dispatched = await this.hasDispatchedMessage(sessionId, queuedPromptId);
      if (dispatched) {
        // 已落库：视为已派发，补删队列项（不重发）
        await SessionQueuedPrompt.deleteOne({ _id: doc._id, sessionId, status: 'DISPATCHING' });
        changed = true;
        logger.info(
          { event: 'session-queue-stale-reconciled', sessionId, queuedPromptId },
          'stale dispatching prompt reconciled as dispatched',
        );
        continue;
      }
      const attempts = Number(doc.attempts ?? 0) + 1;
      if (attempts >= DISPATCH_MAX_ATTEMPTS) {
        await SessionQueuedPrompt.updateOne(
          { _id: doc._id, sessionId, status: 'DISPATCHING' },
          { $set: { status: 'CANCELLED', attempts, error: 'dispatch interrupted' } },
        );
        await sessionQueueService.publishError(sessionId, {
          queuedPromptId,
          kind: 'dispatch_failed',
          message: '队列消息自动发送失败，已取消该条（3 次未成功）',
        });
      } else {
        await SessionQueuedPrompt.updateOne(
          { _id: doc._id, sessionId, status: 'DISPATCHING' },
          { $set: { status: 'PENDING', attempts } },
        );
      }
      changed = true;
      logger.warn(
        { event: 'session-queue-stale-rolled-back', sessionId, queuedPromptId, attempts },
        'stale dispatching prompt rolled back',
      );
    }
    if (changed) await sessionQueueService.publishChanged(sessionId);
  }

  /**
   * 幂等键核对：近窗解析 `acpmessages.metadata`（Mixed 实存 JSON 字符串，D1）。
   * 命中即「addMessage 已成功、deleteOne 前崩溃」，补删不重发。
   */
  private async hasDispatchedMessage(sessionId: string, queuedPromptId: string): Promise<boolean> {
    const rows = (await AcpMessage.find({ sessionId, direction: 'input' })
      .sort({ createdAt: -1 })
      .limit(DISPATCH_IDEMPOTENCY_WINDOW)
      .lean()) as Array<{ metadata?: unknown }>;
    return rows.some((row) => {
      let metadata = row.metadata;
      if (typeof metadata === 'string') {
        try {
          metadata = JSON.parse(metadata);
        } catch {
          return false;
        }
      }
      return (
        Boolean(metadata) &&
        typeof metadata === 'object' &&
        (metadata as { queuedPromptId?: unknown }).queuedPromptId === queuedPromptId
      );
    });
  }

  /** 后台可写判定（D13）：会话 `workspaceId` 非空时经 `runWithWorkspace` 还原团队上下文 */
  private async isWritable(session: Record<string, unknown>): Promise<boolean> {
    const sessionId = String(session._id ?? '');
    const userId = String(session.userId ?? '');
    if (!sessionId || !userId) return false;
    const workspace = await resolveSessionWorkspaceByDoc(session);
    if (workspace === null) return false;
    try {
      await runWithWorkspace(workspace, () =>
        assertSessionChatWritable(sessionId, userId),
      );
      return true;
    } catch (err) {
      logger.debug(
        { event: 'session-queue-not-writable', sessionId, err },
        'session queue dispatch skipped: session not writable',
      );
      return false;
    }
  }

  /**
   * Mutation 后置派发收敛（D16）：在 Mutation 内 await 完成，返回**本次操作项**的快照——
   * 被认领 → 认领快照（DISPATCHING，随后移除）；未被认领（含认领了其它队首/门控中）→ PENDING。
   */
  async settleAfterMutation(
    sessionId: string,
    itemId: string,
    before: Record<string, unknown>,
    trigger: DispatchTrigger = 'enqueue',
  ): Promise<Record<string, unknown>> {
    const claimed = await this.tryDispatch(sessionId, trigger);
    if (claimed && String(claimed.id ?? '') === itemId) return claimed;
    const current = await SessionQueuedPrompt.findOne({ _id: itemId, sessionId }).lean();
    if (current) return mapQueuedPrompt(current as QueuedPromptRecord, { summary: false });
    return { ...before, status: 'PENDING' };
  }

  /** 状态事件接线：解除在途门控（steering timer 清理见 session-queue-steering） */
  onSessionStatus(event: SessionStatusEvent): void {
    if (
      event.status === 'running'
      || event.status === 'idling'
      || event.status === 'ended'
      || event.status === 'disconnected'
      || event.status === 'removed'
    ) {
      this.releaseGate(event.sessionId);
    }
  }
}

export const sessionQueueDispatcher = new SessionQueueDispatcher();
