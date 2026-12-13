import mongoose from 'mongoose';
import { Session } from '../../models/session.js';
import { AcpMessage } from '../../models/acp-message.js';

/**
 * 成员运行态读模型（Issue #761 / 提案 §4.1、§5.3）。
 *
 * 唯一事实源：`Session.status` 与 `Acpmessage.createdAt`，**只读时 join、不落库**。
 * 批量装配固定 2 次查询（会话状态 1 次 + 最新活动时间 1 次），与工作组/成员数量无关；
 * 未请求运行态的选择集不调用本模块 → 零额外聚合查询。
 */

/** 自动推进上限（服务端单一来源策略；不暴露到契约/前端） */
export const MEMBER_RUNTIME_MAX_IDLE_ACTIONS = 2;

export interface MemberRuntimeSnapshot {
  sessionStatus: string | null;
  lastSessionActivityAt: string | null;
}

export interface MemberRuntimeFields {
  sessionStatus: string | null;
  lastSessionActivityAt: string | null;
  idleStalled: boolean;
}

function toObjectId(value: unknown): mongoose.Types.ObjectId | null {
  if (value instanceof mongoose.Types.ObjectId) return value;
  if (typeof value === 'string' && mongoose.isValidObjectId(value)) {
    return new mongoose.Types.ObjectId(value);
  }
  return null;
}

/**
 * 批量装配成员运行态。
 *
 * - 空数组 → 直接返回空 Map（零查询）；
 * - `sessions` 与 `acpmessages` 各一次批量查询；会话行缺失时 `sessionStatus=null`，
 *   但最新活动时间仍按消息事实返回。
 */
export async function loadMemberRuntime(
  sessionIds: string[],
): Promise<Map<string, MemberRuntimeSnapshot>> {
  const uniqueIds = Array.from(
    new Set(sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
  );
  if (uniqueIds.length === 0) return new Map();

  const objectIds = uniqueIds
    .map(toObjectId)
    .filter((id): id is mongoose.Types.ObjectId => id !== null);
  if (objectIds.length === 0) return new Map();

  const [sessions, activities] = await Promise.all([
    Session.find({ _id: { $in: objectIds } })
      .select('status')
      .lean(),
    AcpMessage.aggregate<{ _id: mongoose.Types.ObjectId; last: Date | null }>([
      { $match: { sessionId: { $in: objectIds } } },
      { $group: { _id: '$sessionId', last: { $max: '$createdAt' } } },
    ]),
  ]);

  const runtime = new Map<string, MemberRuntimeSnapshot>();
  for (const id of uniqueIds) {
    runtime.set(id, { sessionStatus: null, lastSessionActivityAt: null });
  }
  for (const session of sessions as Array<{ _id: unknown; status?: string }>) {
    const key = String(session._id);
    const entry = runtime.get(key) ?? { sessionStatus: null, lastSessionActivityAt: null };
    entry.sessionStatus = typeof session.status === 'string' ? session.status : null;
    runtime.set(key, entry);
  }
  for (const activity of activities) {
    const key = String(activity._id);
    const entry = runtime.get(key) ?? { sessionStatus: null, lastSessionActivityAt: null };
    entry.lastSessionActivityAt =
      activity.last instanceof Date ? activity.last.toISOString() : null;
    runtime.set(key, entry);
  }
  return runtime;
}

/**
 * 单成员运行态派生（纯函数）：
 * - HUMAN / 无会话 / 会话行缺失 → `null` / `null` / `false`；
 * - `idleStalled = count >= 上限 && sessionStatus === 'idling'`（派生状态，不落库）。
 */
export function applyMemberRuntime(
  member: { kind?: string | null; sessionId?: unknown },
  runtime: Map<string, MemberRuntimeSnapshot>,
  idleActionCount: number,
  _idleActionAt: Date | null,
): MemberRuntimeFields {
  if (member.kind === 'HUMAN' || !member.sessionId) {
    return { sessionStatus: null, lastSessionActivityAt: null, idleStalled: false };
  }
  const snapshot = runtime.get(String(member.sessionId));
  const sessionStatus = snapshot?.sessionStatus ?? null;
  const lastSessionActivityAt = snapshot?.lastSessionActivityAt ?? null;
  return {
    sessionStatus,
    lastSessionActivityAt,
    idleStalled: idleActionCount >= MEMBER_RUNTIME_MAX_IDLE_ACTIONS && sessionStatus === 'idling',
  };
}

/** 批量映射（HUMAN 不查询，直接空值） */
export function withRuntime<
  T extends { kind?: string | null; sessionId?: unknown; idleActionCount?: number | null; idleActionAt?: Date | null },
>(members: T[], runtime: Map<string, MemberRuntimeSnapshot>): Array<T & MemberRuntimeFields> {
  return members.map((member) => {
    const count = typeof member.idleActionCount === 'number' ? member.idleActionCount : 0;
    const idleActionAt = member.idleActionAt instanceof Date ? member.idleActionAt : null;
    return {
      ...member,
      ...applyMemberRuntime(member, runtime, count, idleActionAt),
    };
  });
}
