import type { QuickJumpKind } from '../graphql/types';
import { isInternalRoute } from './workbench-layout';
import { logger } from './logger';

/**
 * 最近访问本地存储（提案 §4.3 / 实现方案 F14）。
 *
 * key: `zag:quick-jump-recents:v1:<userId>:<workspaceId>`，按用户+工作区隔离；
 * 仅保存展示元信息（kind/id/title/subtitle/route/visitedAt），不存正文/令牌。
 */

export const QUICK_JUMP_RECENTS_KEY_PREFIX = 'zag:quick-jump-recents:v1';
export const MAX_RECENT_VISITS = 10;

export interface RecentVisit {
  kind: QuickJumpKind;
  id: string;
  title: string;
  subtitle?: string | null;
  route: string;
  visitedAt: string;
}

export const QUICK_JUMP_KINDS: readonly QuickJumpKind[] = [
  'SESSION',
  'BOT',
  'CONTROLLER',
  'WORKING_DIRECTORY',
  'WORKFLOW_INSTANCE',
  'WORKGROUP',
  'KNOWLEDGE_BASE_DOCUMENT',
];

const QUICK_JUMP_KIND_SET = new Set<string>(QUICK_JUMP_KINDS);

export function quickJumpRecentsKey(userId: string, workspaceId: string): string {
  return `${QUICK_JUMP_RECENTS_KEY_PREFIX}:${userId}:${workspaceId}`;
}

function isQuickJumpKind(value: unknown): value is QuickJumpKind {
  return typeof value === 'string' && QUICK_JUMP_KIND_SET.has(value);
}

function isValidRecentVisit(value: unknown): value is RecentVisit {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<RecentVisit>;
  return (
    isQuickJumpKind(item.kind) &&
    typeof item.id === 'string' &&
    item.id.trim().length > 0 &&
    typeof item.title === 'string' &&
    item.title.trim().length > 0 &&
    typeof item.route === 'string' &&
    isInternalRoute(item.route) &&
    typeof item.visitedAt === 'string' &&
    !Number.isNaN(Date.parse(item.visitedAt)) &&
    (item.subtitle === undefined || item.subtitle === null || typeof item.subtitle === 'string')
  );
}

/** 去重（kind:id，保留最新）并按 visitedAt 倒序取前 10 条。 */
export function normalizeRecentVisits(visits: unknown): RecentVisit[] {
  if (!Array.isArray(visits)) return [];
  const byKey = new Map<string, RecentVisit>();
  for (const raw of visits) {
    if (!isValidRecentVisit(raw)) continue;
    const key = `${raw.kind}:${raw.id}`;
    const existing = byKey.get(key);
    if (!existing || Date.parse(raw.visitedAt) > Date.parse(existing.visitedAt)) {
      byKey.set(key, {
        kind: raw.kind,
        id: raw.id,
        title: raw.title,
        subtitle: raw.subtitle ?? null,
        route: raw.route,
        visitedAt: raw.visitedAt,
      });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => Date.parse(b.visitedAt) - Date.parse(a.visitedAt))
    .slice(0, MAX_RECENT_VISITS);
}

export function readRecentVisits(userId: string, workspaceId: string): RecentVisit[] {
  if (!userId || !workspaceId || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(quickJumpRecentsKey(userId, workspaceId));
    if (!raw) return [];
    return normalizeRecentVisits(JSON.parse(raw));
  } catch (error) {
    logger.warn({ err: error }, 'quick jump recents read failed');
    return [];
  }
}

export function writeRecentVisits(userId: string, workspaceId: string, visits: RecentVisit[]): void {
  if (!userId || !workspaceId || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      quickJumpRecentsKey(userId, workspaceId),
      JSON.stringify(normalizeRecentVisits(visits)),
    );
  } catch (error) {
    logger.warn({ err: error }, 'quick jump recents write failed');
  }
}

export function recordRecentVisit(
  userId: string,
  workspaceId: string,
  visit: Omit<RecentVisit, 'visitedAt'> & { visitedAt?: string },
  now: Date = new Date(),
): RecentVisit[] {
  if (!userId || !workspaceId) return [];
  if (!isInternalRoute(visit.route) || !isQuickJumpKind(visit.kind)) return readRecentVisits(userId, workspaceId);
  const entry: RecentVisit = {
    kind: visit.kind,
    id: visit.id,
    title: visit.title,
    subtitle: visit.subtitle ?? null,
    route: visit.route,
    visitedAt: visit.visitedAt ?? now.toISOString(),
  };
  const current = readRecentVisits(userId, workspaceId).filter(
    (item) => !(item.kind === entry.kind && item.id === entry.id),
  );
  const next = normalizeRecentVisits([entry, ...current]);
  writeRecentVisits(userId, workspaceId, next);
  return next;
}

export function clearRecentVisits(userId: string, workspaceId: string): void {
  if (!userId || !workspaceId || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(quickJumpRecentsKey(userId, workspaceId));
  } catch {
    // 忽略存储异常
  }
}

/**
 * 可补记最近访问的详情路由识别（MainLayout 在拿到页面标题时补记）。
 * 仅识别会话 / Bot / 工作流 / 工作组 / 知识库文档。
 */
export const RECENT_VISIT_ROUTES: ReadonlyArray<{
  kind: QuickJumpKind;
  pattern: RegExp;
}> = [
  { kind: 'SESSION', pattern: /^\/sessions\/([^/?#]+)\/?$/ },
  { kind: 'BOT', pattern: /^\/bots\/([^/?#]+)\/?$/ },
  { kind: 'WORKFLOW_INSTANCE', pattern: /^\/workflows\/([^/?#]+)\/?$/ },
  { kind: 'WORKGROUP', pattern: /^\/workgroups\/([^/?#]+)\/?$/ },
  { kind: 'KNOWLEDGE_BASE_DOCUMENT', pattern: /^\/knowledge-bases\/([^/?#]+)\/(.+)$/ },
];

export function recentVisitTargetFromPath(
  pathname: string,
): { kind: QuickJumpKind; id: string } | null {
  for (const { kind, pattern } of RECENT_VISIT_ROUTES) {
    const match = pattern.exec(pathname);
    if (!match) continue;
    try {
      if (kind === 'KNOWLEDGE_BASE_DOCUMENT') {
        const kbId = decodeURIComponent(match[1] || '');
        const decoded = decodeURIComponent(match[2] || '');
        if (!kbId) return null;
        const path = decoded.startsWith('/') ? decoded : `/${decoded}`;
        return { kind, id: `${kbId}:${path}` };
      }
      const id = decodeURIComponent(match[1]);
      return id ? { kind, id } : null;
    } catch {
      // 畸形百分比编码（URIError）安全忽略，不记录最近访问
      return null;
    }
  }
  return null;
}
