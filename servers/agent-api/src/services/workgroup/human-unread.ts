import { HUMAN_SLUG } from '../../models/workgroup-member.js';

/**
 * 人类未读口径单一来源（提案 §4.1 / 计划 D6）。
 *
 * 判定：`receiverSlugs` 含 `human` 或为空（广播），且 `senderSlug !== 'human'`，
 * 且没有 `(messageId, 'human')` 已读记录。
 */

export interface HumanUnreadMessageLike {
  _id?: unknown;
  id?: string;
  senderSlug?: string;
  sender?: string;
  receiverSlugs?: unknown;
  receivers?: unknown;
}

function messageIdOf(message: HumanUnreadMessageLike): string {
  return String(message.id ?? message._id ?? '');
}

function senderSlugOf(message: HumanUnreadMessageLike): string {
  return String(message.senderSlug ?? message.sender ?? '');
}

function receiverSlugsOf(message: HumanUnreadMessageLike): string[] {
  const raw = message.receiverSlugs ?? message.receivers ?? [];
  return Array.isArray(raw) ? raw.map(String) : [];
}

/** 人类未读候选消息的 Mongo 过滤条件（读取/全部已读共用，单一来源） */
export function humanUnreadMessageFilter(workgroupId: unknown): Record<string, unknown> {
  return {
    workgroupId,
    senderSlug: { $ne: HUMAN_SLUG },
    $or: [{ receiverSlugs: { $size: 0 } }, { receiverSlugs: HUMAN_SLUG }],
  };
}

/** 单条消息对 @人类 是否未读 */
export function isHumanUnread(
  message: HumanUnreadMessageLike,
  hasHumanRead: boolean,
): boolean {
  if (hasHumanRead) return false;
  if (senderSlugOf(message) === HUMAN_SLUG) return false;
  const receivers = receiverSlugsOf(message);
  return receivers.length === 0 || receivers.includes(HUMAN_SLUG);
}

/** 聚合人类未读数（`humanReadIds` 为已读消息 id 集合） */
export function countHumanUnread(
  messages: HumanUnreadMessageLike[],
  humanReadIds: Iterable<string>,
): number {
  const read = new Set(Array.from(humanReadIds, String));
  return messages.filter((message) => isHumanUnread(message, read.has(messageIdOf(message))))
    .length;
}

export interface HumanUnreadFlags {
  messageUnread: Map<string, boolean>;
  count: number;
}

/** 一次遍历同时产出单条标记与聚合计数（同一口径，避免双实现漂移） */
export function buildHumanUnreadFlags(
  messages: HumanUnreadMessageLike[],
  humanReadIds: Iterable<string>,
): HumanUnreadFlags {
  const read = new Set(Array.from(humanReadIds, String));
  const messageUnread = new Map<string, boolean>();
  let count = 0;
  for (const message of messages) {
    const unread = isHumanUnread(message, read.has(messageIdOf(message)));
    messageUnread.set(messageIdOf(message), unread);
    if (unread) count += 1;
  }
  return { messageUnread, count };
}
