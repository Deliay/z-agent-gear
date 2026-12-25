import { config } from '../../config/index.js';
import { NotificationOutbox } from '../../models/notification-outbox.js';
import {
  sessionReviewModelRef,
  sessionInteractionModelRef,
  todoItemModelRef,
  workflowInstanceModelRef,
} from './reference-models.js';
import { isQuietHoursActive, nextQuietHoursEnd } from './quiet-hours.js';
import {
  DELIVERY_REASONS,
  IM_DELIVERY_CHANNELS,
  INTERACTION_WINDOWS_MS,
  LEASE_MS,
  MAX_DELIVERY_ATTEMPTS,
  NOTIFICATION_EVENT_TYPES,
  RETRY_DELAYS_MS,
  type DeliveryOutcome,
  type OutboxDeliveryChannel,
} from './types.js';
import type { NotificationCategory } from '../../models/notification-preferences.js';
import type {
  NotificationPreferencesView,
} from './preferences-service.js';
import type { NotificationEventEnvelope } from './types.js';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'notification-worker' });

export interface OutboxDeliveryDoc {
  channel: OutboxDeliveryChannel;
  targetId: unknown;
  status: 'PENDING' | 'DELIVERED' | 'FAILED' | 'SKIPPED' | 'DEAD_LETTER';
  attempts: number;
  nextRetryAt?: Date | null;
  lastError?: string | null;
  deliveredAt?: Date | null;
}

export interface OutboxDoc {
  _id: unknown;
  tenantId: unknown;
  userId: unknown;
  workspaceId?: unknown;
  category: NotificationCategory;
  payload: NotificationEventEnvelope;
  status: 'PENDING' | 'DELIVERED' | 'DEAD_LETTER';
  attempts: number;
  nextRetryAt: Date | null;
  deliveries: OutboxDeliveryDoc[];
  claimedAt?: Date | null;
  claimedBy?: string | null;
  save?: () => Promise<unknown>;
}

export interface ChannelTarget {
  _id?: unknown;
  [key: string]: unknown;
}

export interface ImBindingTarget extends ChannelTarget {
  status?: string;
  platform?: string;
  appConnectionId?: unknown;
  connection?: ChannelTarget | null;
}

export interface NotificationDispatchDeps {
  preferences: NotificationPreferencesView;
  subscriptions: ChannelTarget[];
  webhooks: ChannelTarget[];
  /** IM 目标绑定（含 ACTIVE 与连接状态；planDeliveries 只对 ACTIVE+启用未删连接生成投递） */
  imBindings?: ImBindingTarget[];
  connectionById?: Map<string, ChannelTarget>;
  webActive: boolean;
  sendPush: (envelope: NotificationEventEnvelope, subscription: ChannelTarget) => Promise<DeliveryOutcome>;
  sendWebhook: (envelope: NotificationEventEnvelope, endpoint: ChannelTarget) => Promise<DeliveryOutcome>;
  sendIm?: (envelope: NotificationEventEnvelope, target: ChannelTarget) => Promise<DeliveryOutcome>;
  now?: Date;
}

type ReferenceState =
  | { state: 'ok'; expiresAt?: Date | null }
  | { state: 'resolved'; reason: string; expiresAt?: Date | null };

function referenceKey(id: unknown): string | null {
  return id === null || id === undefined ? null : String(id);
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/**
 * 消解判定（投递前复查）：对应 Todo 已响应 / Interaction 非 PENDING / Review 非 PENDING / 引用已删除。
 * 引用文档删除与已消解都视为「无需再打扰」；存在 `TodoItem.expiresAt` 时一并返回作为时效窗口（D11）。
 */
export async function resolveReferenceState(envelope: NotificationEventEnvelope): Promise<ReferenceState> {
  const reviewId = referenceKey(envelope.data?.reviewId);
  if (reviewId) {
    const review = await sessionReviewModelRef().findById(reviewId).lean().catch(() => null);
    if (!review) return { state: 'resolved', reason: DELIVERY_REASONS.referenceGone };
    if ((review as { status?: string }).status !== 'PENDING') {
      return { state: 'resolved', reason: DELIVERY_REASONS.notPending };
    }
    return { state: 'ok' };
  }

  const todoId = referenceKey(envelope.data?.todoId);
  let expiresAt: Date | null = null;
  if (todoId) {
    const todo = (await todoItemModelRef().findById(todoId).lean().catch(() => null)) as
      | { resolution?: unknown; expiresAt?: unknown }
      | null;
    if (!todo) return { state: 'resolved', reason: DELIVERY_REASONS.referenceGone };
    expiresAt = toDate(todo.expiresAt);
    if (todo.resolution) return { state: 'resolved', reason: DELIVERY_REASONS.resolved, expiresAt };
  }

  const interactionId = referenceKey(envelope.data?.interactionId);
  if (interactionId) {
    const interaction = await sessionInteractionModelRef()
      .findOne({ interactionId })
      .lean()
      .catch(() => null);
    if (interaction && (interaction as { status?: string }).status !== 'PENDING') {
      return { state: 'resolved', reason: DELIVERY_REASONS.notPending, expiresAt };
    }
  }

  // HUMAN 待审批消解仅对 workflow.human.pending 生效；AI 失败介入 todo.created 不进入此分支
  const isHumanPending =
    envelope.eventType === NOTIFICATION_EVENT_TYPES.humanPending ||
    (envelope.data?.workflowNodeType === 'HUMAN' && Boolean(envelope.data?.workflowInstanceId));
  const workflowInstanceId = referenceKey(envelope.data?.workflowInstanceId);
  const nodeId = referenceKey(envelope.data?.nodeId);
  if (isHumanPending && workflowInstanceId && nodeId) {
    const instance = (await workflowInstanceModelRef()
      .findOne({ _id: workflowInstanceId, tenantId: envelope.tenantId, deletedAt: null })
      .lean()
      .catch(() => null)) as
      | {
          nodes?: Array<{ nodeId?: string; type?: string; status?: string }>;
          archivedAt?: Date | null;
          finishedAt?: Date | null;
        }
      | null;
    if (!instance) return { state: 'resolved', reason: DELIVERY_REASONS.referenceGone };
    const node = instance.nodes?.find((n) => String(n.nodeId) === nodeId);
    if (!node) return { state: 'resolved', reason: DELIVERY_REASONS.referenceGone };
    if (
      node.type !== 'HUMAN' ||
      instance.archivedAt ||
      instance.finishedAt ||
      (node.status !== 'READY' && node.status !== 'RUNNING')
    ) {
      return { state: 'resolved', reason: DELIVERY_REASONS.notPending };
    }
  }

  return { state: 'ok', expiresAt };
}

function isTerminal(delivery: OutboxDeliveryDoc): boolean {
  return delivery.status === 'DELIVERED' || delivery.status === 'SKIPPED' || delivery.status === 'DEAD_LETTER';
}

export function nextDueAt(deliveries: OutboxDeliveryDoc[]): Date | null {
  const due = deliveries
    .filter((delivery) => delivery.status === 'PENDING' || delivery.status === 'FAILED')
    .map((delivery) => (delivery.nextRetryAt ? new Date(delivery.nextRetryAt).getTime() : Number.POSITIVE_INFINITY));
  if (due.length === 0) return null;
  const min = Math.min(...due);
  return Number.isFinite(min) ? new Date(min) : new Date();
}

function eventDeadline(envelope: NotificationEventEnvelope, expiresAt?: Date | null): number {
  if (expiresAt) return expiresAt.getTime();
  const occurredAt = Date.parse(envelope.occurredAt);
  if (!Number.isFinite(occurredAt)) return Number.POSITIVE_INFINITY;
  const window =
    envelope.eventType === NOTIFICATION_EVENT_TYPES.humanPending
      ? config.humanNodeNotificationWindowMs
      : (INTERACTION_WINDOWS_MS[envelope.category] ?? 5 * 60 * 1000);
  return occurredAt + window;
}

function withinEventWindow(envelope: NotificationEventEnvelope, now: Date, expiresAt?: Date | null): boolean {
  return now.getTime() <= eventDeadline(envelope, expiresAt);
}

/**
 * 通知出站调度服务：认领租约、首次扇出、派发时刻过滤、退避重试 / 死信、聚合状态收敛。
 *
 * 多副本安全：`claimDue` 用 `findOneAndUpdate` 抢占 `claimedAt/claimedBy`（LEASE_MS 超时可重认领）；
 * 幂等：`eventId` 唯一索引 + delivery 终态收敛（已终态永不二次发送）。
 */
export class NotificationOutboxService {
  /** 认领到期事件单（多副本安全） */
  async claimDue(now: Date, limit: number, workerId: string): Promise<OutboxDoc[]> {
    const claimed: OutboxDoc[] = [];
    const leaseExpiry = new Date(now.getTime() - LEASE_MS);
    for (let index = 0; index < limit; index += 1) {
      const doc = (await NotificationOutbox.findOneAndUpdate(
        {
          status: 'PENDING',
          nextRetryAt: { $lte: now },
          $or: [{ claimedAt: null }, { claimedAt: { $lt: leaseExpiry } }],
        },
        { $set: { claimedAt: now, claimedBy: workerId } },
        { new: true, sort: { nextRetryAt: 1 } },
      ).lean()) as OutboxDoc | null;
      if (!doc) break;
      claimed.push(doc);
    }
    return claimed;
  }

  /** 首次扇出：每个「渠道 × 目标」一条 delivery（已存在则不重复生成） */
  async planDeliveries(outbox: OutboxDoc, deps: NotificationDispatchDeps): Promise<OutboxDeliveryDoc[]> {
    const now = deps.now ?? new Date();
    const envelope = outbox.payload;
    const categoryEnabled = deps.preferences.categories.find(
      (entry) => entry.category === envelope.category,
    )?.enabled !== false;

    const reference = categoryEnabled
      ? await resolveReferenceState(envelope)
      : { state: 'ok' as const, expiresAt: null };
    const quietActive = isQuietHoursActive(deps.preferences.quietHours, now);
    const quietEnd = quietActive ? nextQuietHoursEnd(deps.preferences.quietHours, now) : null;
    const suppression = deps.preferences.webActiveSuppression;
    const expiresAt = reference.expiresAt;

    const deliveries: OutboxDeliveryDoc[] = [];

    for (const subscription of deps.subscriptions) {
      const delivery: OutboxDeliveryDoc = {
        channel: 'WEB_PUSH',
        targetId: subscription._id,
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: now,
      };
      if (!categoryEnabled) {
        delivery.status = 'SKIPPED';
        delivery.lastError = DELIVERY_REASONS.preferenceOff;
      } else if (reference.state === 'resolved') {
        delivery.status = 'SKIPPED';
        delivery.lastError = reference.reason;
      } else if (quietActive && quietEnd) {
        if (!withinEventWindow(envelope, now, expiresAt)) {
          delivery.status = 'SKIPPED';
          delivery.lastError = DELIVERY_REASONS.quietHoursExpired;
        } else {
          delivery.nextRetryAt = quietEnd;
        }
      } else if (deps.webActive) {
        if (suppression.mode === 'SUPPRESS') {
          delivery.status = 'SKIPPED';
          delivery.lastError = DELIVERY_REASONS.webActive;
        } else if (suppression.mode === 'DELAY') {
          delivery.nextRetryAt = new Date(now.getTime() + suppression.delaySeconds * 1000);
          delivery.lastError = DELIVERY_REASONS.webActiveDelayed;
        }
      }
      deliveries.push(delivery);
    }

    for (const webhook of deps.webhooks) {
      const subscribed = Array.isArray(webhook.eventCategories)
        ? (webhook.eventCategories as string[])
        : [];
      // 端点未订阅该类别：不生成 delivery（不是「跳过」，而是本就无投递义务）
      if (subscribed.length > 0 && !subscribed.includes(envelope.category)) continue;
      const delivery: OutboxDeliveryDoc = {
        channel: 'WEBHOOK',
        targetId: webhook._id,
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: now,
      };
      if (!categoryEnabled) {
        delivery.status = 'SKIPPED';
        delivery.lastError = DELIVERY_REASONS.preferenceOff;
      } else if (reference.state === 'resolved') {
        // 消解对所有渠道生效（已响应/非 PENDING/引用删除）；免打扰与在线抑制仍仅人类渠道
        delivery.status = 'SKIPPED';
        delivery.lastError = reference.reason;
      }
      deliveries.push(delivery);
    }

    // IM 目标：仅 ACTIVE 绑定且对应连接启用未软删生成 delivery（targetId = ImUserBinding._id）
    for (const binding of deps.imBindings ?? []) {
      if ((binding.status ?? 'ACTIVE') !== 'ACTIVE') continue;
      const connectionId = referenceKey(binding.appConnectionId);
      const connection = binding.connection ?? deps.connectionById?.get(connectionId ?? '') ?? null;
      if (!connection || connection.enabled === false || connection.deletedAt) continue;
      const platform = String(binding.platform ?? '');
      if (!IM_DELIVERY_CHANNELS.has(platform)) continue;
      const delivery: OutboxDeliveryDoc = {
        channel: platform as OutboxDeliveryChannel,
        targetId: binding._id,
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: now,
      };
      if (!categoryEnabled) {
        delivery.status = 'SKIPPED';
        delivery.lastError = DELIVERY_REASONS.preferenceOff;
      } else if (reference.state === 'resolved') {
        delivery.status = 'SKIPPED';
        delivery.lastError = reference.reason;
      } else if (quietActive && quietEnd) {
        if (!withinEventWindow(envelope, now, expiresAt)) {
          delivery.status = 'SKIPPED';
          delivery.lastError = DELIVERY_REASONS.quietHoursExpired;
        } else {
          delivery.nextRetryAt = quietEnd;
        }
      } else if (deps.webActive) {
        if (suppression.mode === 'SUPPRESS') {
          delivery.status = 'SKIPPED';
          delivery.lastError = DELIVERY_REASONS.webActive;
        } else if (suppression.mode === 'DELAY') {
          delivery.nextRetryAt = new Date(now.getTime() + suppression.delaySeconds * 1000);
          delivery.lastError = DELIVERY_REASONS.webActiveDelayed;
        }
      }
      deliveries.push(delivery);
    }

    return deliveries;
  }

  /** 处理一张已认领事件单（扇出 + 逐 delivery 投递 + 收敛 + 释放租约） */
  async processOutbox(outbox: OutboxDoc, deps: NotificationDispatchDeps): Promise<void> {
    const now = deps.now ?? new Date();
    if (!outbox.deliveries || outbox.deliveries.length === 0) {
      outbox.deliveries = await this.planDeliveries(outbox, deps);
    }

    if (outbox.deliveries.length === 0) {
      // 无任何渠道目标：无事可做，直接收敛
      outbox.status = 'DELIVERED';
      outbox.attempts = 0;
      outbox.nextRetryAt = null;
      await this.persist(outbox);
      return;
    }

    for (const delivery of outbox.deliveries) {
      if (delivery.status !== 'PENDING' && delivery.status !== 'FAILED') continue;
      const dueAt = delivery.nextRetryAt ? new Date(delivery.nextRetryAt).getTime() : 0;
      if (dueAt > now.getTime()) continue;

      const resolvedTarget = this.resolveTarget(delivery, deps);
      if (resolvedTarget.kind === 'gone') {
        delivery.status = 'SKIPPED';
        delivery.lastError = resolvedTarget.reason;
        continue;
      }
      const target = resolvedTarget.target;

      // 派发时刻复查（偏好即时生效；消解 / 免打扰 / 在线抑制在顺延后可能变化）
      const gate = await this.evaluatePushGate(outbox, delivery, deps, now);
      if (gate.kind === 'skip') {
        delivery.status = 'SKIPPED';
        delivery.lastError = gate.reason;
        continue;
      }
      if (gate.kind === 'defer') {
        delivery.status = 'PENDING';
        delivery.nextRetryAt = gate.at;
        delivery.lastError = gate.marker ?? null;
        continue;
      }

      const outcome = await this.dispatch(outbox.payload, delivery, target, deps);
      this.applyOutcome(outbox, delivery, outcome, now);
    }

    // 聚合 attempts = 各 delivery 尝试次数最大值（领域模型「聚合投递轮次」语义）
    const aggregateAttempts = outbox.deliveries.reduce(
      (max, delivery) => Math.max(max, delivery.attempts ?? 0),
      0,
    );
    outbox.attempts = Math.max(outbox.attempts ?? 0, aggregateAttempts);

    this.converge(outbox);
    await this.persist(outbox);
  }

  private async evaluatePushGate(
    outbox: OutboxDoc,
    delivery: OutboxDeliveryDoc,
    deps: NotificationDispatchDeps,
    now: Date,
  ): Promise<
    | { kind: 'send' }
    | { kind: 'skip'; reason: string }
    | { kind: 'defer'; at: Date; marker?: string }
  > {
    const categoryEnabled = deps.preferences.categories.find(
      (entry) => entry.category === outbox.category,
    )?.enabled !== false;
    // 事件开关作用面为全渠道（API-NT22）；Webhook 不受免打扰 / 在线抑制影响，但同样执行消解判定。
    if (!categoryEnabled) return { kind: 'skip', reason: DELIVERY_REASONS.preferenceOff };

    const reference = await resolveReferenceState(outbox.payload);
    if (reference.state === 'resolved') return { kind: 'skip', reason: reference.reason };
    if (delivery.channel === 'WEBHOOK') return { kind: 'send' };

    if (isQuietHoursActive(deps.preferences.quietHours, now)) {
      if (!withinEventWindow(outbox.payload, now, reference.expiresAt)) {
        return { kind: 'skip', reason: DELIVERY_REASONS.quietHoursExpired };
      }
      return { kind: 'defer', at: nextQuietHoursEnd(deps.preferences.quietHours, now) };
    }

    if (deps.webActive) {
      const suppression = deps.preferences.webActiveSuppression;
      if (suppression.mode === 'SUPPRESS') {
        return { kind: 'skip', reason: DELIVERY_REASONS.webActive };
      }
      if (suppression.mode === 'DELAY') {
        // 延迟窗口已过（上一轮已按 DELAY 顺延）→ 放行；否则继续顺延（用 lastError 标记区分初始到期）
        const scheduled = delivery.nextRetryAt ? new Date(delivery.nextRetryAt) : null;
        if (
          delivery.lastError === DELIVERY_REASONS.webActiveDelayed &&
          scheduled &&
          scheduled.getTime() <= now.getTime()
        ) {
          return { kind: 'send' };
        }
        return {
          kind: 'defer',
          at: new Date(now.getTime() + suppression.delaySeconds * 1000),
          marker: DELIVERY_REASONS.webActiveDelayed,
        };
      }
    }

    return { kind: 'send' };
  }

  private applyOutcome(
    outbox: OutboxDoc,
    delivery: OutboxDeliveryDoc,
    outcome: DeliveryOutcome,
    now: Date,
  ): void {
    delivery.attempts = (delivery.attempts ?? 0) + 1;
    if (outcome.status === 'DELIVERED') {
      delivery.status = 'DELIVERED';
      delivery.deliveredAt = now;
      delivery.nextRetryAt = null;
      delivery.lastError = null;
      return;
    }
    if (outcome.status === 'SKIPPED') {
      delivery.status = 'SKIPPED';
      delivery.lastError = outcome.reason;
      delivery.nextRetryAt = null;
      log.debug(
        { eventId: outbox.payload.eventId, channel: delivery.channel, reason: outcome.reason },
        'notification delivery skipped',
      );
      return;
    }

    // FAILED：第 4 次失败进入死信；nextRetryAt 同步按退避表排布（终态不再消费）
    delivery.lastError = outcome.error;
    const delay = RETRY_DELAYS_MS[Math.min(delivery.attempts - 1, RETRY_DELAYS_MS.length - 1)];
    delivery.nextRetryAt = new Date(now.getTime() + delay);
    if (delivery.attempts >= MAX_DELIVERY_ATTEMPTS) {
      delivery.status = 'DEAD_LETTER';
      log.error(
        { eventId: outbox.payload.eventId, channel: delivery.channel, attempts: delivery.attempts },
        'notification delivery dead-lettered',
      );
    } else {
      delivery.status = 'FAILED';
    }
  }

  private async dispatch(
    envelope: NotificationEventEnvelope,
    delivery: OutboxDeliveryDoc,
    target: ChannelTarget,
    deps: NotificationDispatchDeps,
  ): Promise<DeliveryOutcome> {
    if (delivery.channel === 'WEB_PUSH') return deps.sendPush(envelope, target);
    if (delivery.channel === 'WEBHOOK') return deps.sendWebhook(envelope, target);
    if (!deps.sendIm) {
      return { status: 'FAILED', error: 'im-adapter-unavailable' };
    }
    return deps.sendIm(envelope, target);
  }

  resolveTarget(
    delivery: OutboxDeliveryDoc,
    deps: NotificationDispatchDeps,
  ): { kind: 'ok'; target: ChannelTarget } | { kind: 'gone'; reason: string } {
    const targetId = referenceKey(delivery.targetId);
    if (!targetId) {
      if (delivery.channel === 'WEB_PUSH') {
        return { kind: 'gone', reason: DELIVERY_REASONS.subscriptionGone };
      }
      if (delivery.channel === 'WEBHOOK') {
        return { kind: 'gone', reason: DELIVERY_REASONS.endpointGone };
      }
      return { kind: 'gone', reason: DELIVERY_REASONS.imBindingGone };
    }
    if (delivery.channel === 'WEB_PUSH') {
      const found = deps.subscriptions.find((candidate) => referenceKey(candidate._id) === targetId);
      return found
        ? { kind: 'ok', target: found }
        : { kind: 'gone', reason: DELIVERY_REASONS.subscriptionGone };
    }
    if (delivery.channel === 'WEBHOOK') {
      const found = deps.webhooks.find((candidate) => referenceKey(candidate._id) === targetId);
      return found
        ? { kind: 'ok', target: found }
        : { kind: 'gone', reason: DELIVERY_REASONS.endpointGone };
    }
    const binding = (deps.imBindings ?? []).find((candidate) => referenceKey(candidate._id) === targetId);
    if (!binding || (binding.status ?? 'ACTIVE') !== 'ACTIVE') {
      return { kind: 'gone', reason: DELIVERY_REASONS.imBindingGone };
    }
    const connectionId = referenceKey(binding.appConnectionId);
    const connection = binding.connection ?? deps.connectionById?.get(connectionId ?? '') ?? null;
    if (!connection || connection.enabled === false || connection.deletedAt) {
      return { kind: 'gone', reason: DELIVERY_REASONS.imConnectionDisabled };
    }
    return { kind: 'ok', target: binding };
  }

  /** 聚合状态收敛：全部终态 → DELIVERED / DEAD_LETTER；否则保持 PENDING 并排下一次 */
  converge(outbox: OutboxDoc): void {
    if (outbox.deliveries.every(isTerminal)) {
      outbox.status = outbox.deliveries.some((delivery) => delivery.status === 'DEAD_LETTER')
        ? 'DEAD_LETTER'
        : 'DELIVERED';
      outbox.nextRetryAt = null;
    } else {
      outbox.status = 'PENDING';
      outbox.nextRetryAt = nextDueAt(outbox.deliveries) ?? new Date();
    }
    outbox.claimedAt = null;
    outbox.claimedBy = null;
  }

  async settleDelivery(
    outbox: OutboxDoc,
    targetId: unknown,
    outcome: DeliveryOutcome,
    now: Date = new Date(),
  ): Promise<void> {
    const delivery = outbox.deliveries.find(
      (entry) => referenceKey(entry.targetId) === referenceKey(targetId),
    );
    if (!delivery) return;
    this.applyOutcome(outbox, delivery, outcome, now);
    this.converge(outbox);
    await this.persist(outbox);
  }

  private async persist(outbox: OutboxDoc): Promise<void> {
    if (typeof outbox.save === 'function') {
      await outbox.save();
      return;
    }
    await NotificationOutbox.updateOne(
      { _id: outbox._id },
      {
        $set: {
          deliveries: outbox.deliveries,
          status: outbox.status,
          attempts: outbox.attempts,
          nextRetryAt: outbox.nextRetryAt,
          claimedAt: outbox.claimedAt ?? null,
          claimedBy: outbox.claimedBy ?? null,
        },
      },
    );
  }
}

export const notificationOutboxService = new NotificationOutboxService();
