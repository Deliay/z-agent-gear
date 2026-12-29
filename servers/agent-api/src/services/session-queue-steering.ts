import { GraphQLError } from 'graphql';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { sessionService, type SessionStatusEvent } from './session.js';
import { Session } from '../models/session.js';
import { normalizeSessionRuntimeKind } from '../models/session.js';
import { hostedRunner } from './bot/hosted-runner.js';
import { type MessageAttachmentInput, type PromptPartInput } from './prompt-content.js';
import { sessionQueueService, QUEUE_ERROR_MESSAGES } from './session-queue.js';
import { sessionQueueDispatcher } from './session-queue-dispatcher.js';

const logger = rootLogger.child({ component: 'session-queue' });

/** 安全中断后等待 idle 边沿的中转时限：超时重发一次 acp:cancel */
export const STEER_TIMEOUT_MS = 30_000;
/** 二次超时放弃：保留 STEER 项于队首并提示（不卡死、不丢内容） */
export const STEER_GIVEUP_MS = 60_000;

interface SteeringTimers {
  retry: NodeJS.Timeout;
  giveup: NodeJS.Timeout;
}

export interface SteerInput {
  content?: string | null;
  parts?: PromptPartInput[];
  attachments?: MessageAttachmentInput[];
  queuedPromptId?: string | null;
}

/**
 * 运行中纠偏（Steering）编排（一期通用兜底：安全中断 → idle 边沿 → 优先续发）。
 *
 * - 会话 `idling`：新建/提升 STEER 项后直接后置派发（不经中断）；
 * - `running`（含 requires_action）：下发 `acp:cancel`（与 `cancelGeneration` 同链路，不新增特权），
 *   等待 `idle` 边沿自然优先消费；
 * - 超时兜底：30s 未见 idle 重发一次中断、60s 二次超时保留 STEER 项于队首并推送
 *   `queue:error(steer_timeout)`；
 * - 在途复用：每会话单例 timer，后续 `steerSession` 仅追加/提升 STEER 项，不重复下发中断、
 *   不重建/覆盖 timer（零泄露）；进程重启 timer 丢失由 `PENDING+STEER` 自愈。
 */
export class SessionQueueSteeringService {
  private readonly timers = new Map<string, SteeringTimers>();

  /** 是否处于在途中断（同一会话复用，不重复下发 acp:cancel） */
  isCancelling(sessionId: string): boolean {
    return this.timers.has(sessionId);
  }

  async steer(
    sessionId: string,
    userId: string,
    input: SteerInput,
  ): Promise<Record<string, unknown>> {
    const targetId = typeof input.queuedPromptId === 'string' ? input.queuedPromptId.trim() : '';
    const hasContent = typeof input.content === 'string' && input.content.trim().length > 0;
    const hasParts = (input.parts?.length ?? 0) > 0 || (input.attachments?.length ?? 0) > 0;
    if (!targetId && !hasContent && !hasParts) {
      throw new GraphQLError(QUEUE_ERROR_MESSAGES.provideContentOrId, {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }

    const item = targetId
      ? await sessionQueueService.promoteToSteer(sessionId, userId, targetId)
      : await sessionQueueService.createSteer(sessionId, userId, {
        content: input.content,
        parts: input.parts,
        attachments: input.attachments,
      });

    const status = await sessionService.getSessionStatusRaw(sessionId);
    if (status === 'idling') {
      // D16：Mutation 内 await 后置派发，返回本次项派发后快照
      return sessionQueueDispatcher.settleAfterMutation(
        sessionId,
        String(item.id ?? ''),
        item,
        'steer',
      );
    }

    if (status === 'running') {
      await this.beginCancel(sessionId);
    }
    // 其它状态（creating/connecting/disconnected/ended）：保留 PENDING，不中断
    return item;
  }

  /** 发起/复用在途安全中断（每会话单例 timer） */
  private async beginCancel(sessionId: string): Promise<void> {
    if (this.timers.has(sessionId)) return;

    const retry = setTimeout(() => {
      logger.warn(
        { event: 'session-queue-steer-retry', sessionId },
        'steer idle edge not observed in time, resend cancel',
      );
      void this.dispatchCancelCommand(sessionId).catch((err: unknown) => {
        logger.warn({ event: 'session-queue-steer-retry-failed', sessionId, err }, 'resend cancel failed');
      });
    }, STEER_TIMEOUT_MS);
    retry.unref?.();

    const giveup = setTimeout(() => {
      this.clearTimers(sessionId);
      logger.error(
        { event: 'session-queue-steer-timeout', sessionId },
        'steer idle edge timeout, keep steer item at queue head',
      );
      void this.publishTimeout(sessionId);
    }, STEER_GIVEUP_MS);
    giveup.unref?.();

    this.timers.set(sessionId, { retry, giveup });

    try {
      await this.dispatchCancelCommand(sessionId);
      logger.info({ event: 'session-queue-steer-started', sessionId }, 'steer cancel dispatched');
    } catch (err) {
      // 下发失败：释放 timer，避免误报超时；STEER 项仍保留 PENDING 由轮次结束自愈消费
      this.clearTimers(sessionId);
      throw err;
    }
  }

  private async dispatchCancelCommand(sessionId: string): Promise<void> {
    const doc = await Session.findById(sessionId).select('runtimeKind').lean().catch(() => null);
    if (normalizeSessionRuntimeKind(doc?.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      await hostedRunner.publishCancel(sessionId, 'steer');
      return;
    }
    await publish('session:command', { type: 'acp:cancel', sessionId });
  }

  private async publishTimeout(sessionId: string): Promise<void> {
    try {
      await sessionQueueService.publishChanged(sessionId);
      await sessionQueueService.publishError(sessionId, {
        queuedPromptId: null,
        kind: 'steer_timeout',
        message: '纠偏中断超时，该条已保留在队首，将随本轮结束优先发送',
      });
    } catch (err) {
      logger.warn({ event: 'session-queue-steer-timeout-publish-failed', sessionId, err }, 'publish steer timeout failed');
    }
  }

  /** 状态事件接线：idle 边沿/终态清除在途 timer（不泄露） */
  noteSessionStatus(event: SessionStatusEvent): void {
    if (event.protocolMode === 'PTY_CLI') return;
    if (!this.timers.has(event.sessionId)) return;
    if (
      event.status === 'idling'
      || event.status === 'ended'
      || event.status === 'disconnected'
      || event.status === 'removed'
    ) {
      this.clearTimers(event.sessionId);
    }
  }

  private clearTimers(sessionId: string): void {
    const timers = this.timers.get(sessionId);
    if (!timers) return;
    clearTimeout(timers.retry);
    clearTimeout(timers.giveup);
    this.timers.delete(sessionId);
  }

  /** 进程内状态清理（会话 removed / 测试） */
  reset(sessionId?: string): void {
    if (sessionId) this.clearTimers(sessionId);
    else {
      for (const key of [...this.timers.keys()]) this.clearTimers(key);
    }
  }
}

export const sessionQueueSteeringService = new SessionQueueSteeringService();
