import { Session } from '../../models/session.js';
import { WorkgroupMember } from '../../models/workgroup-member.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { KeyedMutex } from '../keyed-mutex.js';
import { sessionQueueService } from '../session-queue.js';
import { sessionQueueSteeringService } from '../session-queue-steering.js';
import { sessionQueueDispatcher, type DispatchTrigger } from '../session-queue-dispatcher.js';
import {
  resolveSessionWorkspaceByDoc,
  type SessionWorkspaceResolution,
} from '../session-workspace.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { CheckpointError } from '../checkpoint-service.js';
import { trace } from '@opentelemetry/api';
import { buildMessageNotification } from './workgroup-prompts.js';
import { planDelivery, type DeliveryAction } from './message-delivery.js';
import type { WorkgroupMessageDelivery } from '../../models/workgroup-message.js';

const logger = rootLogger.child({ component: 'workgroup-message-dispatch' });

/**
 * 工作组消息投递编排（唯一实际投递点，提案 §5.1）。
 *
 * - 判决纯函数在 `message-delivery.ts`；本模块只做 IO 编排；
 * - 实际注入一律复用会话域待发队列 / 纠偏服务（不复制队列实现）；
 * - 同一接收者经进程内 `KeyedMutex` 串行保序，接收者之间并行；
 * - `REVERT_IN_PROGRESS`（回滚持锁）归类为「已入队、延迟派发」info，不计失败；
 * - 失败仅告警，不向发送方抛错（消息已落库）。
 */

/** 同一接收者串行保序（与既有 dispatchMutex 同 key 口径） */
const dispatchMutex = new KeyedMutex();

export interface WorkgroupDispatchTarget {
  memberSlug: string;
  sessionId: string;
}

export interface WorkgroupDispatchMessage {
  messageId: string;
  slug: string;
  subject: string;
  description: string;
  receiverSlugs: string[];
}

export type WorkgroupDispatchOutcome = 'queued' | 'interrupted' | 'skipped' | 'failed' | 'deferred';

export interface WorkgroupDispatchResult {
  memberSlug: string;
  sessionId: string | null;
  action: DeliveryAction | 'ERROR';
  outcome: WorkgroupDispatchOutcome;
  reason?: string;
  error?: string;
}

/** 可注入依赖（单测替身；生产默认实现见 `defaultDeps`） */
export interface WorkgroupDispatchDeps {
  findTargets(params: {
    workgroupId: string;
    senderSlug: string;
    receiverSlugs: string[];
  }): Promise<WorkgroupDispatchTarget[]>;
  findSession(sessionId: string): Promise<Record<string, unknown> | null>;
  resolveWorkspace(session: Record<string, unknown>): Promise<SessionWorkspaceResolution>;
  runWithWorkspace<T>(
    workspace: WorkspaceContext | undefined,
    fn: () => Promise<T>,
  ): Promise<T>;
  enqueue(sessionId: string, userId: string, input: { content: string }): Promise<unknown>;
  steer(sessionId: string, userId: string, input: { content: string }): Promise<unknown>;
  dispatch(sessionId: string, trigger: DispatchTrigger): Promise<unknown>;
  buildNotification?: (input: {
    senderSlug: string;
    subject: string;
    description: string;
    messageId: string;
    slug: string;
  }) => string;
}

function errorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}

function isRevertInProgress(err: unknown): boolean {
  if (err instanceof CheckpointError) return err.code === 'REVERT_IN_PROGRESS';
  return Boolean(
    err &&
      typeof err === 'object' &&
      (err as { code?: unknown }).code === 'REVERT_IN_PROGRESS',
  );
}

/** 生产依赖：全量复用会话域既有服务与模型 */
export const defaultDispatchDeps: WorkgroupDispatchDeps = {
  async findTargets({ workgroupId, senderSlug, receiverSlugs }) {
    const members = await WorkgroupMember.find({ workgroupId })
      .select('slug kind state sessionId')
      .lean();
    const receiverSet = new Set(receiverSlugs);
    const broadcast = receiverSlugs.length === 0;
    return members
      .filter((member) => {
        const slug = String(member.slug);
        if (slug === senderSlug) return false;
        if (member.kind === 'HUMAN') return false;
        if (member.state !== 'ACTIVE') return false;
        if (!member.sessionId) return false;
        return broadcast || receiverSet.has(slug);
      })
      .map((member) => ({
        memberSlug: String(member.slug),
        sessionId: String(member.sessionId),
      }));
  },
  async findSession(sessionId) {
    const session = await Session.findById(sessionId)
      .select('status userId workspaceId tenantId')
      .lean();
    return (session as Record<string, unknown> | null) ?? null;
  },
  resolveWorkspace: resolveSessionWorkspaceByDoc,
  runWithWorkspace,
  enqueue: (sessionId, userId, input) => sessionQueueService.enqueue(sessionId, userId, input),
  steer: (sessionId, userId, input) => sessionQueueSteeringService.steer(sessionId, userId, input),
  dispatch: (sessionId, trigger) => sessionQueueDispatcher.tryDispatch(sessionId, trigger),
};

/**
 * 落库后投递（fire-and-forget 调用方保证不阻塞发送方）。
 * 返回每个目标的判决与结果，供可观测性与单测断言。
 */
export async function dispatchWorkgroupMessage(
  params: {
    workgroupId: string;
    senderSlug: string;
    message: WorkgroupDispatchMessage;
    delivery: WorkgroupMessageDelivery;
  },
  deps: WorkgroupDispatchDeps = defaultDispatchDeps,
): Promise<WorkgroupDispatchResult[]> {
  const { workgroupId, senderSlug, message, delivery } = params;
  const targets = await deps.findTargets({
    workgroupId,
    senderSlug,
    receiverSlugs: message.receiverSlugs,
  });
  // 链路属性（proposal §3.3 / plan §3.4）：判决模式与目标数，不新增 span
  trace.getActiveSpan()?.setAttributes({
    'workgroup.dispatch.mode': delivery,
    'workgroup.dispatch.targets': targets.length,
  });
  if (targets.length === 0) return [];

  const notification = (deps.buildNotification ?? buildMessageNotification)({
    senderSlug,
    subject: message.subject,
    description: message.description,
    messageId: message.messageId,
    slug: message.slug,
  });

  return Promise.all(
    targets.map(async (target) => {
      // 同一接收者串行保序；不同接收者并行（KeyedMutex 非可重入，不嵌套）
      return dispatchMutex.runExclusive(
        `workgroup-dispatch:${workgroupId}:${target.memberSlug}`,
        () =>
          dispatchToTarget({
            deps,
            target,
            notification,
            delivery,
            workgroupId,
            messageId: message.messageId,
          }),
      );
    }),
  );
}

async function dispatchToTarget(input: {
  deps: WorkgroupDispatchDeps;
  target: WorkgroupDispatchTarget;
  notification: string;
  delivery: WorkgroupMessageDelivery;
  workgroupId: string;
  messageId: string;
}): Promise<WorkgroupDispatchResult> {
  const { deps, target, notification, delivery, workgroupId, messageId } = input;
  const { memberSlug, sessionId } = target;
  const base = { memberSlug, sessionId, delivery, workgroupId, messageId } as const;

  const session = await deps.findSession(sessionId);
  if (!session) {
    logger.debug(
      {
        event: 'workgroup-message-dispatch-skipped',
        ...base,
        action: 'SKIP',
        reason: 'session-missing',
        sessionStatus: null,
      },
      'workgroup message dispatch skipped',
    );
    return { memberSlug, sessionId, action: 'SKIP', outcome: 'skipped', reason: 'session-missing' };
  }

  const plan = planDelivery({
    sessionStatus: session.status as string | undefined,
    delivery,
  });
  if (plan.action === 'SKIP') {
    logger.debug(
      {
        event: 'workgroup-message-dispatch-skipped',
        ...base,
        action: plan.action,
        reason: plan.reason,
        sessionStatus: session.status ?? null,
      },
      'workgroup message dispatch skipped',
    );
    return { memberSlug, sessionId, action: plan.action, outcome: 'skipped', reason: plan.reason };
  }

  // 跨上下文：按会话文档还原工作区；以会话 userId 为归属主体（D9）
  const workspace = await deps.resolveWorkspace(session);
  if (workspace === null) {
    logger.warn(
      {
        event: 'workgroup-message-dispatch-skipped',
        ...base,
        action: plan.action,
        reason: 'workspace-inaccessible',
        sessionStatus: session.status ?? null,
      },
      'workgroup message dispatch skipped: workspace inaccessible',
    );
    return {
      memberSlug,
      sessionId,
      action: plan.action,
      outcome: 'skipped',
      reason: 'workspace-inaccessible',
    };
  }
  const ownerId = String(session.userId ?? '');
  if (!ownerId) {
    logger.warn(
      {
        event: 'workgroup-message-dispatch-skipped',
        ...base,
        action: plan.action,
        reason: 'session-owner-missing',
        sessionStatus: session.status ?? null,
      },
      'workgroup message dispatch skipped: session owner missing',
    );
    return {
      memberSlug,
      sessionId,
      action: plan.action,
      outcome: 'skipped',
      reason: 'session-owner-missing',
    };
  }

  try {
    await deps.runWithWorkspace(workspace, async () => {
      if (plan.action === 'STEER') {
        await deps.steer(sessionId, ownerId, { content: notification });
        return;
      }
      await deps.enqueue(sessionId, ownerId, { content: notification });
      if (plan.action === 'ENQUEUE_DISPATCH') {
        await deps.dispatch(sessionId, 'enqueue');
      }
    });
  } catch (err) {
    if (isRevertInProgress(err)) {
      // 已入队、回滚持锁延迟派发：info，不计 dispatch-failed（D24）
      logger.info(
        {
          event: 'workgroup-message-dispatch-deferred-revert',
          ...base,
          action: plan.action,
          reason: 'revert-in-progress',
          sessionStatus: session.status ?? null,
        },
        'workgroup message dispatch deferred: revert in progress',
      );
      return {
        memberSlug,
        sessionId,
        action: plan.action,
        outcome: 'deferred',
        reason: 'revert-in-progress',
      };
    }
    const error = errorMessage(err);
    logger.warn(
      {
        event: 'workgroup-message-dispatch-failed',
        ...base,
        action: plan.action,
        sessionStatus: session.status ?? null,
        code:
          err && typeof err === 'object'
            ? ((err as { code?: unknown }).code as string | undefined) ??
              ((err as { extensions?: { code?: unknown } }).extensions?.code as
                | string
                | undefined)
            : undefined,
        err,
      },
      'workgroup message dispatch failed',
    );
    return { memberSlug, sessionId, action: plan.action, outcome: 'failed', error };
  }

  const outcome: WorkgroupDispatchOutcome =
    plan.action === 'STEER' ? 'interrupted' : 'queued';
  logger.info(
    {
      event:
        plan.action === 'STEER'
          ? 'workgroup-message-dispatch-interrupted'
          : 'workgroup-message-dispatch-queued',
      ...base,
      action: plan.action,
      sessionStatus: session.status ?? null,
    },
    'workgroup message delivered',
  );
  return { memberSlug, sessionId, action: plan.action, outcome };
}
