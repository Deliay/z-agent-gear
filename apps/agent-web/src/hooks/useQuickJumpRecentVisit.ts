import { useEffect } from 'react';
import type { QuickJumpKind } from '../graphql/types';
import * as workspaceStoreModule from '../stores/workspace';
import { recordRecentVisit } from '../lib/quick-jump-recents';

export interface QuickJumpRecentVisitTarget {
  kind: QuickJumpKind;
  id: string;
  title?: string | null;
  subtitle?: string | null;
  /** 缺省使用当前 pathname（不含 query/hash） */
  route?: string;
}

type WorkspaceStoreHook = () => { current?: { id?: string | null } | null };
let workspaceStoreHook: WorkspaceStoreHook | undefined;
try {
  workspaceStoreHook = (workspaceStoreModule as unknown as { useWorkspaceStore?: WorkspaceStoreHook }).useWorkspaceStore;
} catch {
  // 隔离测试可能部分 mock workspace 模块（不含 useWorkspaceStore）；回退持久化工作区读取
  workspaceStoreHook = undefined;
}

function readLocalAuthUserId(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem('auth_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id ? parsed.id : null;
  } catch {
    return null;
  }
}

function readFallbackWorkspaceId(userId: string): string {
  if (!userId || typeof localStorage === 'undefined') return '';
  try {
    return localStorage.getItem(`zag:current-workspace:${userId}`) ?? '';
  } catch {
    return '';
  }
}

/**
 * 详情页/路由补记最近访问：仅当标题已知（非空）且用户+当前工作区就绪时写入；
 * 未知标题、不可见工作区或无登录用户不记录，避免污染最近访问与跨用户泄露。
 */
export function useQuickJumpRecentVisit(
  target: QuickJumpRecentVisitTarget | null,
  options?: { userId?: string | null },
): void {
  const userId = options?.userId || readLocalAuthUserId() || '';
  const workspaceId = workspaceStoreHook
    ? workspaceStoreHook().current?.id ?? ''
    : readFallbackWorkspaceId(userId);
  const kind = target?.kind ?? null;
  const id = target?.id ?? '';
  const title = target?.title?.trim() ?? '';
  const subtitle = target?.subtitle ?? null;
  const route = target?.route ?? (typeof window !== 'undefined' ? window.location.pathname : '');

  useEffect(() => {
    if (!userId || !workspaceId || !kind || !id || !title || !route) return;
    recordRecentVisit(userId, workspaceId, {
      kind,
      id,
      title,
      subtitle,
      route,
    });
  }, [userId, workspaceId, kind, id, title, subtitle, route]);
}
