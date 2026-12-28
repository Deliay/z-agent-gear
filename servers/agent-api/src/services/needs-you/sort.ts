import type { NeedsYouItem, NeedsYouKind } from './types.js';

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 无截止组紧迫度（数值越小越紧急） */
export function urgencyRank(kind: NeedsYouKind): number {
  switch (kind) {
    case 'WORKGROUP_STALLED':
      return 0;
    case 'WORKFLOW_HUMAN_NODE':
      return 1;
    case 'SESSION_REVIEW':
      return 2;
    default:
      return 3;
  }
}

/** expiresAt <= now 或非法时间视为过期；无截止不算过期 */
export function isExpired(item: Pick<NeedsYouItem, 'expiresAt'>, now: Date = new Date()): boolean {
  if (!item.expiresAt) return false;
  const parsed = Date.parse(item.expiresAt);
  if (!Number.isFinite(parsed)) return true;
  return parsed <= now.getTime();
}

/**
 * 统一排序：有截止组在前按 expiresAt 升序；无截止组按紧迫度 →
 * createdAt 升序（等待更久优先）→ key 升序。
 */
export function compareNeedsYouItems(a: NeedsYouItem, b: NeedsYouItem): number {
  const timeA = parseTime(a.expiresAt);
  const timeB = parseTime(b.expiresAt);
  const hasA = timeA !== null;
  const hasB = timeB !== null;
  if (hasA !== hasB) return hasA ? -1 : 1;
  if (hasA && hasB && timeA !== timeB) return timeA - timeB;

  if (!hasA && !hasB) {
    const rankDiff = urgencyRank(a.kind) - urgencyRank(b.kind);
    if (rankDiff !== 0) return rankDiff;
    const createdA = parseTime(a.createdAt);
    const createdB = parseTime(b.createdAt);
    if (createdA !== createdB) {
      if (createdA === null) return 1;
      if (createdB === null) return -1;
      return createdA - createdB;
    }
  }
  return a.key.localeCompare(b.key);
}
