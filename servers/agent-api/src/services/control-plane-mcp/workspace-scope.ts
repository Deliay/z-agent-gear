import mongoose from 'mongoose';
import {
  resolveWorkspaceContext,
  type AuthenticatedUser,
} from '../../middleware/auth.js';
import type { WorkspaceContext } from '../workspace-context.js';
import { runWithRequestAuth, runWithWorkspace } from '../workspace-context.js';
import { workspaceService } from '../workspace-service.js';
import { ControlPlaneError } from './errors.js';
import type { ControlPlaneAuth, WorkspaceScope } from './types.js';

/** PAT 身份 → 既有 `AuthenticatedUser`（不提权：后续全部复用既有归属/只读裁决）。 */
export function toAuthenticatedUser(auth: ControlPlaneAuth): AuthenticatedUser {
  return { id: auth.userId, tenantId: auth.tenantId, name: '' };
}

/**
 * 可见 allowlist = PAT `workspaceIds` ∩ 用户实时可见集 ∩ 当前租户。
 * 工作区被删除/移出后自然过滤（惰性失效，不级联清理 PAT）。
 */
export async function resolveVisibleAllowlist(auth: ControlPlaneAuth): Promise<WorkspaceScope[]> {
  const accessible = await workspaceService.accessibleWorkspaces(auth.userId);
  const allow = new Set(auth.workspaceIds.map(String));
  return accessible
    .filter(
      (entry) =>
        allow.has(String(entry.workspace._id)) &&
        String(entry.workspace.tenantId) === String(auth.tenantId),
    )
    .map((entry) => {
      const type = entry.workspace.type === 'global' ? 'global' : 'normal';
      return {
        id: String(entry.workspace._id),
        name: String(entry.workspace.name),
        type,
        myRole: entry.role,
        readOnly: type === 'global' && entry.role === 'developer',
      };
    });
}

/** 显式 workspaceId 裁决：越界/不可见/跨租户统一 `WORKSPACE_NOT_FOUND`（不泄露存在性）。 */
export async function assertWorkspaceAllowed(
  auth: ControlPlaneAuth,
  workspaceId: string,
): Promise<WorkspaceScope> {
  if (!workspaceId || !mongoose.isValidObjectId(workspaceId)) {
    throw new ControlPlaneError('WORKSPACE_NOT_FOUND');
  }
  if (!auth.workspaceIds.map(String).includes(String(workspaceId))) {
    throw new ControlPlaneError('WORKSPACE_NOT_FOUND');
  }
  const visible = await resolveVisibleAllowlist(auth);
  const match = visible.find((workspace) => workspace.id === String(workspaceId));
  if (!match) throw new ControlPlaneError('WORKSPACE_NOT_FOUND');
  return match;
}

/**
 * 在指定工作区上下文中执行：构造 `runWithRequestAuth` + `runWithWorkspace`，
 * 后续服务层沿用既有 tenant-scope / workspace-scope / actorFilter / 只读拦截。
 */
export async function runInWorkspace<T>(
  auth: ControlPlaneAuth,
  workspaceId: string,
  fn: (workspace: WorkspaceContext) => Promise<T>,
): Promise<T> {
  await assertWorkspaceAllowed(auth, workspaceId);
  const user = toAuthenticatedUser(auth);
  let workspace: WorkspaceContext;
  try {
    workspace = await resolveWorkspaceContext(user, workspaceId);
  } catch {
    throw new ControlPlaneError('WORKSPACE_NOT_FOUND');
  }
  if (String(workspace.tenantId) !== String(auth.tenantId)) {
    throw new ControlPlaneError('WORKSPACE_NOT_FOUND');
  }
  return runWithRequestAuth({ user, workspace }, () =>
    runWithWorkspace(workspace, () => fn(workspace)),
  );
}

/** 无显式 workspaceId 的列表工具：逐 allowlist 执行并返回 `{workspace, value}`。 */
export async function runInAllowedWorkspaces<T>(
  auth: ControlPlaneAuth,
  fn: (workspace: WorkspaceContext) => Promise<T>,
): Promise<Array<{ workspace: WorkspaceScope; value: T }>> {
  const visible = await resolveVisibleAllowlist(auth);
  const results: Array<{ workspace: WorkspaceScope; value: T }> = [];
  for (const workspace of visible) {
    const value = await runInWorkspace(auth, workspace.id, fn);
    results.push({ workspace, value });
  }
  return results;
}

/**
 * 资源反查工作区：按 `{_id, tenantId}` 显式点查（无 ALS 上下文，不触发插件注入），
 * 取资源上的租户工作区字段；不存在/不可见返回 null，由调用方统一 not found。
 */
export async function resolveResourceWorkspace(
  auth: ControlPlaneAuth,
  model: { findOne: (filter: Record<string, unknown>) => { select: (fields: string) => { lean: () => Promise<unknown> } } },
  id: string,
  workspaceField: string,
): Promise<string | null> {
  if (!mongoose.isValidObjectId(id)) return null;
  const doc = (await model
    .findOne({ _id: id, tenantId: auth.tenantId })
    .select(workspaceField)
    .lean()) as Record<string, unknown> | null;
  if (!doc) return null;
  const workspaceId = doc[workspaceField];
  return workspaceId ? String(workspaceId) : null;
}
