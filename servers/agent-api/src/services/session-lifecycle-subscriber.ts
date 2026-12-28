import type { Redis } from 'ioredis';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { sessionService } from './session.js';
import { billingClient } from './billing-client.js';
import { sessionQueueDispatcher } from './session-queue-dispatcher.js';
import { sessionQueueSteeringService } from './session-queue-steering.js';
import { notificationStatusNotifier } from './notification/status-notifier.js';
import { todoService } from './todo-service.js';
import { Session } from '../models/session.js';
import { terminalTakeoverService } from './terminal-takeover.js';

const SESSION_STATUS_CHANNEL = 'session:status';

const logger = rootLogger.child({ component: 'session-lifecycle-subscriber' });

/**
 * 会话生命周期事件订阅（工作流编排感知层 + 待发队列边沿派发）。
 *
 * controller-api 直接写 Mongo 并 publish `session:status`，agent-api 需要
 * 在服务启动时持续感知两类事件（不能依赖 SSE 连接是否存在）：
 * - `removed`：start/resume 失败被清理 → 通知编排器升级节点失败（SESSION_START_FAILED）；
 * - `idling` + `promptCompleted`：turn 结束 → 工作流节点会话停滞检测 + 待发队列 FIFO 派发；
 * - 裸 `idling`（无 `promptCompleted`，resume 真正完成）：仅 `DISPATCHING` 滞留复查，
 *   **绝不自动派发 `PENDING`**（PRD 功能点 5 / 实现计划 D14）。
 */
export class SessionLifecycleSubscriber {
  private subscriber: Redis | null = null;

  start(): void {
    if (this.subscriber) return;

    this.subscriber = getRedisClient().duplicate();
    this.subscriber.subscribe(SESSION_STATUS_CHANNEL).catch((err: Error) => {
      logger.error({ err, channel: SESSION_STATUS_CHANNEL }, 'failed to subscribe to session status channel');
    });

    this.subscriber.on('message', async (_channel: string, message: string) => {
      let parsed: { sessionId?: string; status?: string; statusSeq?: number; promptCompleted?: boolean; promptStarted?: boolean; requiresAction?: boolean; error?: string; reason?: string; protocolMode?: string; cliAttention?: { seq: number; message?: string | null } | null; cliAttentionEdge?: 'entered' | 'left' | string; _meta?: unknown };
      try {
        parsed = JSON.parse(message);
      } catch {
        return;
      }
      if (!parsed.sessionId || !parsed.status) return;

      // 通用通道先于 handled 过滤：中断自动重试的空闲等待器需要裸 idling / ended / connecting 等全量事件。
      // 高频豁免：只记结构化日志，不逐条开 span。
      try {
        await sessionService.notifySessionStatus({
          sessionId: parsed.sessionId,
          status: parsed.status,
          promptCompleted: parsed.promptCompleted,
          error: parsed.error,
          ...(typeof parsed.statusSeq === 'number' ? { statusSeq: parsed.statusSeq } : {}),
          ...(typeof parsed.requiresAction === 'boolean' ? { requiresAction: parsed.requiresAction } : {}),
          ...(typeof parsed.reason === 'string' && parsed.reason ? { reason: parsed.reason } : {}),
        });
      } catch (err) {
        logger.error({ err, sessionId: parsed.sessionId, status: parsed.status }, 'failed to dispatch session status event');
      }

      // 外部通知入站（旁路；缺 statusSeq 由 notifier 跳过，既有 billing/idleEdge/queue 逻辑零变更）
      try {
        await notificationStatusNotifier.handleSessionStatus({
          sessionId: parsed.sessionId,
          status: parsed.status,
          ...(typeof parsed.statusSeq === 'number' ? { statusSeq: parsed.statusSeq } : {}),
          promptCompleted: parsed.promptCompleted,
          error: parsed.error,
        });
      } catch (err) {
        logger.error({ err, sessionId: parsed.sessionId, status: parsed.status }, 'failed to enqueue session status notification');
      }

      // 控制器离线/会话断连：释放活跃接管（只清理不恢复）
      if (parsed.status === 'disconnected' || parsed.status === 'ended') {
        try {
          const s = (await Session.findById(parsed.sessionId).select('terminalTakeoverActive').lean()) as { terminalTakeoverActive?: unknown } | null;
          if (s?.terminalTakeoverActive === true) {
            await terminalTakeoverService.releaseForControllerOffline(parsed.sessionId);
          }
        } catch (err) {
          logger.warn({ err, sessionId: parsed.sessionId }, 'takeover offline cleanup failed');
        }
      }
      // 轨道 B：cli_attention_request 待办创建/收敛旁路（异常不影响主链路）
      try {
        if (
          parsed.protocolMode === 'PTY_CLI' &&
          parsed.status === 'running' &&
          parsed.requiresAction === true &&
          parsed.cliAttentionEdge === 'entered' &&
          parsed.cliAttention &&
          Number.isFinite(parsed.cliAttention.seq)
        ) {
          const session = await Session.findById(parsed.sessionId).select('userId').lean();
          const userId = session?.userId ? String(session.userId) : null;
          if (userId) {
            await todoService.createCliAttentionTodo({
              userId,
              sessionId: parsed.sessionId,
              attentionSeq: parsed.cliAttention.seq,
              message: parsed.cliAttention.message ?? null,
            });
          }
        }
        if (
          parsed.cliAttentionEdge === 'left' ||
          ['idling', 'ended', 'removed', 'disconnected'].includes(parsed.status)
        ) {
          await todoService.resolveCliAttentionTodos({ sessionId: parsed.sessionId });
        }
      } catch (err) {
        logger.warn({ err, sessionId: parsed.sessionId }, 'cli attention todo side path failed');
      }

      // 队列运行时状态：任一状态事件解除在途派发门控；idle/终态清除 Steering 在途 timer
      const statusEvent = {
        sessionId: parsed.sessionId,
        status: parsed.status,
        promptCompleted: parsed.promptCompleted,
        protocolMode: parsed.protocolMode,
        error: parsed.error,
        ...(typeof parsed.statusSeq === 'number' ? { statusSeq: parsed.statusSeq } : {}),
        ...(typeof parsed.requiresAction === 'boolean' ? { requiresAction: parsed.requiresAction } : {}),
      };
      sessionQueueDispatcher.onSessionStatus(statusEvent);
      sessionQueueSteeringService.noteSessionStatus(statusEvent);

      // 会话终态 backstop：吊销会话级网关代理 Token（与 close/delete/endByController 双保险、幂等）
      if (parsed.status === 'ended' || parsed.status === 'removed') {
        billingClient.revokeApiKeysBySession(parsed.sessionId).catch((err: unknown) => {
          logger.warn({ event: 'providers-token-revoke-failed', sessionId: parsed.sessionId, err }, 'revoke session api keys failed');
        });
      }

      if (parsed.status === 'removed') {
        // 会话被移除：清理进程内派发/纠偏状态（门控、timer）
        sessionQueueDispatcher.reset(parsed.sessionId);
        sessionQueueSteeringService.reset(parsed.sessionId);
      }

      const idleEdge = parsed.status === 'idling' && parsed.promptCompleted === true;
      const bareIdling = parsed.status === 'idling' && parsed.promptCompleted !== true;
      const handled = parsed.status === 'removed' || idleEdge;
      if (!handled && !bareIdling) return;

      const parent = extractTraceparent(parsed._meta);
      await withSpan(
        `${SESSION_STATUS_CHANNEL} handle`,
        { 'messaging.destination.name': SESSION_STATUS_CHANNEL, sessionId: parsed.sessionId, status: parsed.status },
        async () => {
          try {
            if (parsed.status === 'removed') {
              await sessionService.notifySessionRemoved(parsed.sessionId as string);
            } else if (idleEdge) {
              await sessionService.notifySessionIdled(parsed.sessionId as string);
              // 轮次结束边沿：FIFO 认领并下发队首一条（STEER 优先），每次至多一条
              await sessionQueueDispatcher.onIdleEdge(parsed.sessionId as string);
            } else {
              // 裸 idling = resume 真正完成：仅滞留复查（补删/回退），绝不自动派发 PENDING
              await sessionQueueDispatcher.recoverStaleDispatching(parsed.sessionId as string);
            }
          } catch (err) {
            logger.error({ err, sessionId: parsed.sessionId, status: parsed.status }, 'failed to handle lifecycle event');
          }
        },
        { parent },
      );
    });
  }

  async stop(): Promise<void> {
    if (this.subscriber) {
      await this.subscriber.unsubscribe(SESSION_STATUS_CHANNEL);
      this.subscriber.disconnect();
      this.subscriber = null;
    }
  }
}

export const sessionLifecycleSubscriber = new SessionLifecycleSubscriber();
