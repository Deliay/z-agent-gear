import { Session } from '../../models/session.js';
import { WorkgroupMember } from '../../models/workgroup-member.js';
import { sessionService, type SessionStatusEvent } from '../session.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { workgroupMemberStateMutex } from './member-state-lock.js';

const logger = rootLogger.child({ component: 'workgroup-member-status-sync' });

/**
 * 成员会话意外中断 → Dashboard 异常同步（PRD 3.5 / 审核 P2-1）。
 *
 * - 仅处理 `ended` / `removed`（disconnected 可重连，不判异常）；
 * - 仅当会话带工作组标记且成员仍为 `ACTIVE` 时 CAS 置 `FAILED`（受控销毁/归档已先置
 *   `DESTROYED`，CAS 不会覆盖；重复事件幂等）；
 * - 监听失败只告警，不影响会话状态主链路。
 */
export function workgroupMemberStatusSync(event: SessionStatusEvent): Promise<void> {
  return handleStatusEvent(event).catch((err: unknown) => {
    logger.warn(
      { event: 'workgroup-member-status-sync-failed', sessionId: event.sessionId, err },
      'workgroup member status sync failed',
    );
  });
}

async function handleStatusEvent(event: SessionStatusEvent): Promise<void> {
  if (event.status !== 'ended' && event.status !== 'removed') return;
  const session = await Session.findById(event.sessionId)
    .select('workgroupInstanceId workgroupMemberId')
    .lean();
  if (!(session as { workgroupInstanceId?: unknown } | null)?.workgroupInstanceId) return;
  const memberId = (session as { workgroupMemberId?: unknown } | null)?.workgroupMemberId;
  if (!memberId) return;

  const member = await WorkgroupMember.findById(memberId).select('kind workgroupId').lean();
  // @人类 无会话（防御性跳过，正常不会携带 workgroupMemberId）
  if (member?.kind === 'HUMAN') return;

  const reason =
    event.status === 'removed'
      ? `成员会话已被移除${event.error ? `（${event.error}）` : ''}`
      : `成员会话意外结束${event.error ? `（${event.error}）` : ''}`;
  // 与恢复钩子共用成员级锁：ended 先到则恢复钩子随后读到终态跳过；恢复钩子先到则此处回写 FAILED
  await workgroupMemberStateMutex.runExclusive(String(memberId), async () => {
    // sessionId 作用域 CAS（评审 F5）：旧会话迟到 ended/removed 与重试后的新成员 sessionId
    // 必然失配 → 幂等无副作用，不会误杀重试后的新成员。
    const updated = await WorkgroupMember.updateOne(
      { _id: memberId, state: 'ACTIVE', sessionId: event.sessionId },
      { $set: { state: 'FAILED', failReason: reason } },
    );
    if (updated.modifiedCount === 0) {
      logger.warn(
        {
          event: 'workgroup-member-state-cas-conflict',
          sessionId: event.sessionId,
          memberId: String(memberId),
          workgroupId: (member as { workgroupId?: unknown } | null)?.workgroupId
            ? String((member as { workgroupId: unknown }).workgroupId)
            : null,
          from: 'ACTIVE',
          to: 'FAILED',
          reason,
        },
        'workgroup member status sync skipped: state or session scope changed',
      );
    }
  });
}

/** 注册到会话状态通用通道；返回注销函数（服务启动时调用一次） */
export function startWorkgroupMemberStatusSync(): () => void {
  return sessionService.onSessionStatus((event) => workgroupMemberStatusSync(event));
}
