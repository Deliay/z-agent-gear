import mongoose from 'mongoose';
import { Session } from '../../models/session.js';
import { AcpMessage } from '../../models/acp-message.js';

/**
 * 成员运行态读模型（Issue #761 / 提案 §4.1、§5.3；Issue #762 扩展模型/模式字段）。
 *
 * 唯一事实源：`Session.status` / `Session.currentModelId` / `currentModeId` /
 * `availableModels` / `modes` / `acpServerType` 与 `Acpmessage.createdAt`，**只读时 join、不落库**。
 * 批量装配固定 2 次查询（会话事实 1 次 + 最新活动时间 1 次），与工作组/成员数量无关；
 * 未请求运行态的选择集不调用本模块 → 零额外聚合查询。
 */

/** 自动推进上限（服务端单一来源策略；不暴露到契约/前端） */
export const MEMBER_RUNTIME_MAX_IDLE_ACTIONS = 2;

export interface MemberRuntimeModelOption {
  id: string;
  name: string;
  provider?: string;
}

export interface MemberRuntimeModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface MemberRuntimeSnapshot {
  sessionStatus: string | null;
  lastSessionActivityAt: string | null;
  /** 会话行是否存在（区分「无会话/行缺失」→ null 与「协商清单为空」→ []） */
  hasSession: boolean;
  currentModelId: string | null;
  currentModeId: string | null;
  /** 会话协商得到的可选模型清单；会话行缺失为 null，存在但清单为空为 [] */
  availableModels: MemberRuntimeModelOption[] | null;
  /** 会话协商得到的可选模式清单；口径同上 */
  modes: MemberRuntimeModeOption[] | null;
  /** 会话侧 harness（供服务层按 会话 → 成员快照 → 组默认 回退） */
  acpServerType: string | null;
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

function normalizeModels(value: unknown): MemberRuntimeModelOption[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => typeof item.id === 'string')
    .map((item) => ({
      id: String(item.id),
      name: typeof item.name === 'string' && item.name ? item.name : String(item.id),
      ...(typeof item.provider === 'string' ? { provider: item.provider } : {}),
    }));
}

function normalizeModes(value: unknown): MemberRuntimeModeOption[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => typeof item.id === 'string')
    .map((item) => ({
      id: String(item.id),
      name: typeof item.name === 'string' && item.name ? item.name : String(item.id),
      ...(typeof item.description === 'string' ? { description: item.description } : {}),
    }));
}

function emptySnapshot(): MemberRuntimeSnapshot {
  return {
    sessionStatus: null,
    lastSessionActivityAt: null,
    hasSession: false,
    currentModelId: null,
    currentModeId: null,
    availableModels: null,
    modes: null,
    acpServerType: null,
  };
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
      .select('status currentModelId currentModeId availableModels modes acpServerType')
      .lean(),
    AcpMessage.aggregate<{ _id: mongoose.Types.ObjectId; last: Date | null }>([
      { $match: { sessionId: { $in: objectIds } } },
      { $group: { _id: '$sessionId', last: { $max: '$createdAt' } } },
    ]),
  ]);

  const runtime = new Map<string, MemberRuntimeSnapshot>();
  for (const id of uniqueIds) {
    runtime.set(id, emptySnapshot());
  }
  for (const session of sessions as Array<{
    _id: unknown;
    status?: string;
    currentModelId?: string | null;
    currentModeId?: string | null;
    availableModels?: unknown;
    modes?: unknown;
    acpServerType?: string | null;
  }>) {
    const key = String(session._id);
    const entry = runtime.get(key) ?? emptySnapshot();
    entry.hasSession = true;
    entry.sessionStatus = typeof session.status === 'string' ? session.status : null;
    entry.currentModelId =
      typeof session.currentModelId === 'string' ? session.currentModelId : null;
    entry.currentModeId = typeof session.currentModeId === 'string' ? session.currentModeId : null;
    entry.availableModels = normalizeModels(session.availableModels);
    entry.modes = normalizeModes(session.modes);
    entry.acpServerType =
      typeof session.acpServerType === 'string' ? session.acpServerType : null;
    runtime.set(key, entry);
  }
  for (const activity of activities) {
    const key = String(activity._id);
    const entry = runtime.get(key) ?? emptySnapshot();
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
 *
 * 注意：模型/模式字段不在本函数内派生（它们需要组默认参与回退），由服务层装配阶段计算。
 */
export function applyMemberRuntime(
  member: { kind?: string | null; sessionId?: unknown },
  runtime: Map<string, MemberRuntimeSnapshot>,
  idleActionCount: number,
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
