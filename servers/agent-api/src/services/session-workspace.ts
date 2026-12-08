import { Session } from '../models/session.js';
import { resolveWorkspaceContext, type AuthenticatedUser } from '../middleware/auth.js';
import type { WorkspaceContext } from './workspace-context.js';

/** 会话工作区解析结果：undefined=历史一期会话（无 workspaceId，保持 userId 口径）；null=不可访问 */
export type SessionWorkspaceResolution = WorkspaceContext | null | undefined;

function actorFromSession(session: Record<string, unknown>): AuthenticatedUser {
  return {
    id: String(session.userId ?? ''),
    tenantId: String(session.tenantId ?? session.userId ?? ''),
    name: '',
  };
}

/**
 * 按会话文档反查工作区上下文（D13：后台链路 runWithWorkspace 上下文还原）。
 *
 * 无请求 ALS 的派发/复查入口（Redis 订阅回调、timer）用会话归属人身份反查工作区，
 * 再走与 GraphQL/SSE 完全一致的可访问性校验：
 * - 会话 `workspaceId` 为空（历史一期/个人存量）→ `undefined`，调用方保持 `{userId}` 口径；
 * - 工作区不存在/归属人非成员等 → `null`（调用方按不可派发处理，不泄露存在性）。
 */
export async function resolveSessionWorkspaceByDoc(
  session: Record<string, unknown>,
): Promise<SessionWorkspaceResolution> {
  const workspaceId = session.workspaceId ? String(session.workspaceId) : undefined;
  if (!workspaceId) return undefined;
  try {
    return await resolveWorkspaceContext(actorFromSession(session), workspaceId);
  } catch {
    return null;
  }
}

/**
 * 按会话 id 反查工作区上下文（SSE 入口与后台派发共用口径）。
 * 会话不存在 / id 非法 → `null`；无 `workspaceId` → `undefined`。
 */
export async function resolveSessionWorkspace(
  sessionId: string,
  user: AuthenticatedUser,
): Promise<SessionWorkspaceResolution> {
  let workspaceId: string | undefined;
  let session: Record<string, unknown> | null = null;
  try {
    const doc = await Session.findById(sessionId).select('workspaceId userId tenantId').lean();
    if (!doc) return null;
    session = doc as Record<string, unknown>;
    workspaceId = session.workspaceId ? String(session.workspaceId) : undefined;
  } catch {
    return null;
  }
  if (!workspaceId) return undefined;
  try {
    return await resolveWorkspaceContext(user, workspaceId);
  } catch {
    return null;
  }
}
