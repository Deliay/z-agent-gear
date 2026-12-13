import { Session } from '../../models/session.js';
import { Workgroup } from '../../models/workgroup.js';
import {
  WorkgroupMember,
  HUMAN_SLUG,
  ORCHESTRATOR_SLUG,
} from '../../models/workgroup-member.js';
import { WorkgroupMessage } from '../../models/workgroup-message.js';
import { AcpMessage } from '../../models/acp-message.js';
import { sessionService, type SessionStatusEvent } from '../session.js';
import { notificationEventPublisher } from '../notification/event-publisher.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  MEMBER_RUNTIME_MAX_IDLE_ACTIONS,
  loadMemberRuntime,
} from './member-runtime.js';
import {
  buildContinueNudge,
  buildIdleAlertNotice,
  buildIdleEscalation,
} from './workgroup-prompts.js';

const logger = rootLogger.child({ component: 'workgroup-idle-detector' });

/** 同一会话空闲边沿防抖窗口（固定 8s；重复事件重置同一 timer） */
export const IDLE_DEBOUNCE_MS = 8_000;
/** 自动推进上限与读模型共用单一来源 */
export const IDLE_ACTION_MAX = MEMBER_RUNTIME_MAX_IDLE_ACTIONS;

/** 可投递告警的编排者会话状态（disconnected/ended/缺失 → 跳过注入但仍升级） */
const ALERT_DELIVERABLE_STATUSES = new Set(['connecting', 'idling', 'running']);

interface PendingIdleCheck {
  timer: NodeJS.Timeout;
  /** 事件到达时的最新 input 消息 `_id`；null = 当时无 input 基线 */
  inputCursor: string | null;
  /** 本批事件中最大的 statusSeq（缺省 null） */
  latestStatusSeq: number | null;
}

const pending = new Map<string, PendingIdleCheck>();
/** 每个会话最近一次「防抖执行完成」的 statusSeq（非入队时更新，避免吞掉同窗口事件） */
const lastHandledStatusSeq = new Map<string, number>();

function isIdleEdge(event: SessionStatusEvent): boolean {
  return event.status === 'idling' && event.promptCompleted === true;
}

async function latestInputMessage(sessionId: string): Promise<{
  id: string;
  createdAt: Date | null;
} | null> {
  const message = await AcpMessage.findOne({ sessionId, direction: 'input' })
    .sort({ _id: -1 })
    .select('_id createdAt')
    .lean();
  if (!message) return null;
  const createdAt = (message as { createdAt?: unknown }).createdAt;
  return {
    id: String((message as { _id: unknown })._id),
    createdAt: createdAt instanceof Date ? createdAt : null,
  };
}

/**
 * 上线可观测性：默认 LOG_LEVEL=info 下也必须能看到「异常类跳过」的分布
 * （new-input-pending / no-turn-baseline / capped），其余预期跳过保持 debug。
 */
const INFO_SKIP_REASONS = new Set(['new-input-pending', 'no-turn-baseline', 'capped']);

function skip(event: string, sessionId: string, reason: string, extra: Record<string, unknown> = {}) {
  const level = INFO_SKIP_REASONS.has(reason) ? 'info' : 'debug';
  logger[level](
    { event, sessionId, reason, ...extra },
    'workgroup idle skipped',
  );
}

/**
 * 订阅 `session:status` 多监听通道（不占用 `onSessionIdled` 单槽位）：
 * 仅处理 `idling && promptCompleted` 边沿，按会话 8s 防抖后执行判定。
 */
export function startWorkgroupIdleDetector(options: { debounceMs?: number } = {}): () => void {
  const debounceMs = options.debounceMs ?? IDLE_DEBOUNCE_MS;
  const unsubscribe = sessionService.onSessionStatus((event) =>
    scheduleIdleCheck(event, debounceMs),
  );
  return () => {
    unsubscribe();
    for (const entry of pending.values()) clearTimeout(entry.timer);
    pending.clear();
  };
}

/**
 * 记录空闲边沿并重置同一会话的防抖 timer。
 *
 * `statusSeq` 去重只在**防抖真正执行后**更新（评审注意项 2）：窗口内重复/递增事件
 * 只重置 timer，不会在入队阶段吞掉后续回合边沿；`typeof statusSeq === 'number'`
 * 显式判空，缺失信封按「无序号」处理（仍由 8s 防抖 + CAS 去重）。
 */
export async function scheduleIdleCheck(
  event: SessionStatusEvent,
  debounceMs: number = IDLE_DEBOUNCE_MS,
): Promise<void> {
  const sessionId = event.sessionId;
  // 会话终态即回收进程内状态，避免 lastHandledStatusSeq 在长进程中缓慢增长。
  if (event.status === 'ended' || event.status === 'removed') {
    const existing = pending.get(sessionId);
    if (existing) clearTimeout(existing.timer);
    pending.delete(sessionId);
    lastHandledStatusSeq.delete(sessionId);
    return;
  }
  if (!isIdleEdge(event)) return;
  const statusSeq = typeof event.statusSeq === 'number' ? event.statusSeq : null;
  if (statusSeq !== null) {
    const last = lastHandledStatusSeq.get(sessionId);
    if (last !== undefined && statusSeq <= last) {
      skip('workgroup-idle-skipped', sessionId, 'status-seq-handled', { statusSeq });
      return;
    }
  }

  const cursor = await latestInputMessage(sessionId);
  const existing = pending.get(sessionId);
  if (existing) clearTimeout(existing.timer);

  const latestStatusSeq =
    statusSeq === null
      ? (existing?.latestStatusSeq ?? null)
      : Math.max(statusSeq, existing?.latestStatusSeq ?? statusSeq);

  const entry: PendingIdleCheck = {
    inputCursor: cursor?.id ?? null,
    latestStatusSeq,
    timer: setTimeout(() => {
      void executeIdleCheck(sessionId, entry);
    }, debounceMs),
  };
  entry.timer.unref?.();
  pending.set(sessionId, entry);
}

/** 测试/运维用：立即执行某会话的待处理防抖检查（真实链路不使用） */
export async function flushIdleCheck(sessionId: string): Promise<void> {
  const entry = pending.get(sessionId);
  if (!entry) return;
  clearTimeout(entry.timer);
  await executeIdleCheck(sessionId, entry);
}

/** 测试用：清空进程内状态（不注册/注销监听） */
export function resetWorkgroupIdleDetectorState(): void {
  for (const entry of pending.values()) clearTimeout(entry.timer);
  pending.clear();
  lastHandledStatusSeq.clear();
}

async function executeIdleCheck(sessionId: string, entry: PendingIdleCheck): Promise<void> {
  pending.delete(sessionId);
  // 评审注意项 2：防抖真正执行后才推进 statusSeq 游标（入队时只重置 timer）。
  if (entry.latestStatusSeq !== null) {
    const last = lastHandledStatusSeq.get(sessionId);
    lastHandledStatusSeq.set(
      sessionId,
      last === undefined ? entry.latestStatusSeq : Math.max(last, entry.latestStatusSeq),
    );
  }
  try {
    await evaluateIdle(sessionId, entry);
  } catch (err) {
    logger.warn(
      { event: 'workgroup-idle-detector-failed', sessionId, err },
      'workgroup idle detection failed',
    );
  }
}

async function evaluateIdle(sessionId: string, entry: PendingIdleCheck): Promise<void> {
  const session = await Session.findById(sessionId)
    .select('_id status statusSeq workgroupInstanceId workgroupMemberId')
    .lean();
  const typedSession = session as
    | {
        _id?: unknown;
        status?: string;
        statusSeq?: number;
        workgroupInstanceId?: unknown;
        workgroupMemberId?: unknown;
      }
    | null;
  if (!typedSession?.workgroupInstanceId || !typedSession.workgroupMemberId) {
    skip('workgroup-idle-skipped', sessionId, 'not-workgroup-session');
    return;
  }
  if (typedSession.status !== 'idling') {
    skip('workgroup-idle-skipped', sessionId, 'not-idling', { status: typedSession.status });
    return;
  }
  // 防抖二次核验：回合已重启（statusSeq 前进）→ 旧空闲边沿不再处理。
  if (
    typeof typedSession.statusSeq === 'number' &&
    typeof entry.latestStatusSeq === 'number' &&
    typedSession.statusSeq > entry.latestStatusSeq
  ) {
    skip('workgroup-idle-skipped', sessionId, 'status-seq-advanced', {
      eventSeq: entry.latestStatusSeq,
      sessionSeq: typedSession.statusSeq,
    });
    return;
  }

  const workgroupId = String(typedSession.workgroupInstanceId);
  const memberId = String(typedSession.workgroupMemberId);
  const member = await WorkgroupMember.findById(memberId).lean();
  if (!member) {
    skip('workgroup-idle-skipped', sessionId, 'member-missing', { memberId });
    return;
  }
  if (member.kind === 'HUMAN' || member.slug === HUMAN_SLUG) {
    skip('workgroup-idle-skipped', sessionId, 'human-member');
    return;
  }
  if (member.slug === ORCHESTRATOR_SLUG || member.kind === 'ORCHESTRATOR') {
    skip('workgroup-idle-skipped', sessionId, 'orchestrator');
    return;
  }
  if (member.state !== 'ACTIVE') {
    skip('workgroup-idle-skipped', sessionId, 'member-not-active', { state: member.state });
    return;
  }
  if (String(member.workgroupId) !== workgroupId) {
    skip('workgroup-idle-skipped', sessionId, 'group-mismatch', { memberId });
    return;
  }
  if (!member.sessionId || String(member.sessionId) !== sessionId) {
    skip('workgroup-idle-skipped', sessionId, 'session-mismatch', { memberId });
    return;
  }

  const group = await Workgroup.findOne({
    _id: workgroupId,
    status: 'ACTIVE',
    archivedAt: null,
    deletedAt: null,
  })
    .select('_id name userId tenantId workspaceId')
    .lean();
  if (!group) {
    skip('workgroup-idle-skipped', sessionId, 'group-inactive', { workgroupId });
    return;
  }

  // 新输入守卫：与事件时刻记录的 input `_id` 游标比较（避免多节点时钟偏差）。
  const latestInput = await latestInputMessage(sessionId);
  if (entry.inputCursor === null) {
    skip('workgroup-idle-skipped', sessionId, 'no-turn-baseline', { workgroupId, memberId });
    return;
  }
  if (!latestInput || latestInput.id !== entry.inputCursor) {
    skip('workgroup-idle-skipped', sessionId, 'new-input-pending', {
      cursor: entry.inputCursor,
      latest: latestInput?.id ?? null,
    });
    return;
  }
  const baseline = latestInput.createdAt;
  if (!baseline) {
    skip('workgroup-idle-skipped', sessionId, 'no-turn-baseline', { workgroupId, memberId });
    return;
  }

  // 未汇报判定：自报时间或成员发出的群消息不早于回合基线。
  const statusUpdatedAt =
    member.statusUpdatedAt instanceof Date ? member.statusUpdatedAt : null;
  const reportedByStatus = statusUpdatedAt !== null && statusUpdatedAt >= baseline;
  const reportedByMessage = reportedByStatus
    ? false
    : Boolean(
        await WorkgroupMessage.exists({
          workgroupId,
          senderSlug: String(member.slug),
          createdAt: { $gte: baseline },
        }),
      );
  if (reportedByStatus || reportedByMessage) {
    const reset = await WorkgroupMember.updateOne(
      { _id: member._id, state: 'ACTIVE' },
      { $set: { idleActionCount: 0, idleActionAt: null } },
    );
    if (reset.modifiedCount > 0) {
      logger.info(
        {
          event: 'workgroup-idle-counter-reset',
          workgroupId,
          memberId,
          memberSlug: String(member.slug),
          reason: 'reported',
        },
        'workgroup idle counter reset',
      );
    }
    logger.debug(
      {
        event: 'workgroup-idle-skipped',
        sessionId,
        reason: 'reported',
        workgroupId,
        memberId,
        reportedBy: reportedByStatus ? 'status' : 'message',
      },
      'workgroup idle skipped',
    );
    return;
  }

  // CAS 唯一生效点：跨实例/跨重启都只有一个动作生效。
  //
  // 存量兼容（P1）：部署前的成员文档没有 `idleActionCount` / 值可能为 null，
  // MongoDB 的 `$lt` 比较不会命中「字段不存在」，因此不能用单一 `$lt` 过滤。
  // filter 显式放行 missing/null；update 用 pipeline 把缺失归一为 0 后 +1（`$inc` 遇 null 会报错）。
  const now = new Date();
  const updated = await WorkgroupMember.findOneAndUpdate(
    {
      _id: member._id,
      state: 'ACTIVE',
      $or: [
        { idleActionCount: { $lt: IDLE_ACTION_MAX } },
        { idleActionCount: { $exists: false } },
        { idleActionCount: null },
      ],
    },
    [
      {
        $set: {
          idleActionCount: { $add: [{ $ifNull: ['$idleActionCount', 0] }, 1] },
          idleActionAt: now,
        },
      },
    ],
    { returnDocument: 'after', updatePipeline: true },
  ).lean();
  if (!updated) {
    skip('workgroup-idle-skipped', sessionId, 'capped', { workgroupId, memberId });
    return;
  }

  const newCount =
    typeof (updated as { idleActionCount?: unknown }).idleActionCount === 'number'
      ? ((updated as { idleActionCount: number }).idleActionCount)
      : IDLE_ACTION_MAX;
  logger.info(
    {
      event: 'workgroup-idle-detected',
      workgroupId,
      memberId,
      memberSlug: String(member.slug),
      idleActionCount: newCount,
    },
    'workgroup idle detected',
  );

  if (newCount === 1) {
    try {
      await sessionService.addMessage(sessionId, {
        direction: 'input',
        type: 'text',
        content: buildContinueNudge(),
      });
      logger.info(
        { event: 'workgroup-idle-nudged', workgroupId, memberId, sessionId },
        'workgroup idle nudged member',
      );
    } catch (err) {
      logger.warn(
        { event: 'workgroup-idle-nudge-failed', workgroupId, memberId, sessionId, err },
        'workgroup idle nudge failed',
      );
    }
    return;
  }

  if (newCount >= IDLE_ACTION_MAX) {
    const idleActionAt =
      (updated as { idleActionAt?: unknown }).idleActionAt instanceof Date
        ? ((updated as { idleActionAt: Date }).idleActionAt)
        : now;

    // 告警与 Dashboard 同源：取该会话 MAX(acpmessages.createdAt)，而不是回合基线。
    const runtime = await loadMemberRuntime([sessionId]);
    const lastSessionActivityAt =
      runtime.get(sessionId)?.lastSessionActivityAt ?? null;

    // ① 编排者告警：可投递则注入，不可达跳过；②③ 不受影响。
    try {
      const orchestrator = await WorkgroupMember.findOne({
        workgroupId,
        slug: ORCHESTRATOR_SLUG,
        state: 'ACTIVE',
      })
        .select('_id sessionId')
        .lean();
      const orchestratorSessionId = orchestrator?.sessionId
        ? String(orchestrator.sessionId)
        : null;
      if (!orchestrator || !orchestratorSessionId) {
        logger.warn(
          { event: 'workgroup-idle-alert-undeliverable', workgroupId, memberId, reason: 'missing' },
          'workgroup idle alert undeliverable',
        );
      } else {
        const orchestratorSession = await Session.findById(orchestratorSessionId)
          .select('status')
          .lean();
        const status = (orchestratorSession as { status?: string } | null)?.status ?? null;
        if (!status || !ALERT_DELIVERABLE_STATUSES.has(status)) {
          logger.warn(
            {
              event: 'workgroup-idle-alert-undeliverable',
              workgroupId,
              memberId,
              orchestratorSessionId,
              status,
            },
            'workgroup idle alert undeliverable',
          );
        } else {
          await sessionService.addMessage(orchestratorSessionId, {
            direction: 'input',
            type: 'text',
            content: buildIdleAlertNotice({
              memberSlug: String(member.slug),
              memberSubject: String(member.subject),
              lastSessionActivityAt,
              idleActionCount: newCount,
              statusSubject: (member.statusSubject as string | null) ?? null,
              statusDescription: (member.statusDescription as string | null) ?? null,
            }),
          });
          logger.info(
            {
              event: 'workgroup-idle-alerted',
              workgroupId,
              memberId,
              orchestratorSessionId,
            },
            'workgroup idle alerted orchestrator',
          );
        }
      }
    } catch (err) {
      logger.warn(
        { event: 'workgroup-idle-alert-failed', workgroupId, memberId, err },
        'workgroup idle orchestrator alert failed',
      );
    }

    // ③ 升级到人：与 CAS 同一分支，不依赖编排者可用性；eventId 由本周期时间戳保证幂等。
    const escalation = buildIdleEscalation({
      workgroupName: String(group.name),
      memberSlug: String(member.slug),
      memberSubject: String(member.subject),
      idleActionCount: newCount,
    });
    const eventId = `workgroup-idle:${memberId}:${idleActionAt.getTime()}`;
    await notificationEventPublisher.enqueueWorkgroupIdleEscalated({
      eventId,
      workgroupId,
      workgroupName: String(group.name),
      userId: String(group.userId),
      tenantId: group.tenantId ? String(group.tenantId) : null,
      workspaceId: group.workspaceId ? String(group.workspaceId) : null,
      memberSlug: String(member.slug),
      title: escalation.title,
      summary: escalation.summary,
    });
    logger.info(
      {
        event: 'workgroup-idle-escalated',
        workgroupId,
        memberId,
        memberSlug: String(member.slug),
        eventId,
      },
      'workgroup idle escalated',
    );
  }
}
