import mongoose from 'mongoose';
import { User } from '../../models/user.js';
import { TenantMember } from '../../models/tenant-member.js';
import {
  resolveWorkspaceContext,
  type AuthenticatedUser,
} from '../../middleware/auth.js';
import {
  getWorkspaceContext,
  runWithRequestAuth,
  runWithWorkspace,
  type WorkspaceContext,
} from '../workspace-context.js';
import { IM_ERRORS, createImError } from './im-errors.js';

export interface ImActorContext {
  user: AuthenticatedUser;
  workspace: WorkspaceContext;
}

export async function loadImActorUser(
  userId: string,
  tenantId?: string | null,
): Promise<AuthenticatedUser> {
  if (!mongoose.isValidObjectId(userId)) {
    throw createImError(IM_ERRORS.workspaceAccessDenied);
  }
  const user = await User.findById(userId).select('tenantId name').lean();
  if (!user) throw createImError(IM_ERRORS.workspaceAccessDenied);
  const userTenantId = user.tenantId ? String(user.tenantId) : String(user._id);
  if (tenantId) {
    // 团队租户成员 users.tenantId 仍指向个人租户；租户归属以 TenantMember 成员关系为准
    const membership = await TenantMember.findOne({ tenantId, userId }).select('_id').lean();
    if (!membership) throw createImError(IM_ERRORS.workspaceAccessDenied);
  }
  return {
    id: String(user._id),
    tenantId: tenantId ? String(tenantId) : userTenantId,
    name: user.name ?? '',
  };
}

export async function resolveImWorkspaceContext(
  user: AuthenticatedUser,
  workspaceId: string,
  tenantId?: string | null,
): Promise<ImActorContext> {
  if (!workspaceId || !mongoose.isValidObjectId(workspaceId)) {
    throw createImError(IM_ERRORS.workspaceAccessDenied);
  }
  try {
    const workspace = await resolveWorkspaceContext(user, workspaceId);
    if (tenantId && String(workspace.tenantId) !== String(tenantId)) {
      throw new Error('tenant mismatch');
    }
    return { user, workspace };
  } catch {
    throw createImError(IM_ERRORS.workspaceAccessDenied);
  }
}

export async function resolveImActorWorkspace(
  userId: string,
  workspaceId: string,
  tenantId?: string | null,
): Promise<ImActorContext> {
  const user = await loadImActorUser(userId, tenantId);
  return resolveImWorkspaceContext(user, workspaceId, tenantId);
}

export async function runWithImUserWorkspace<T>(
  actor: ImActorContext,
  fn: () => Promise<T> | T,
): Promise<T> {
  return runWithRequestAuth(
    { user: actor.user, workspace: actor.workspace },
    () => runWithWorkspace(actor.workspace, async () => await fn()),
  );
}

export function currentImWorkspaceId(): string | null {
  return getWorkspaceContext()?.id ?? null;
}

export async function assertTenantAdminForIm(userId: string, tenantId: string): Promise<void> {
  if (!mongoose.isValidObjectId(userId) || !tenantId) {
    throw createImError(IM_ERRORS.adminRequired);
  }
  const membership = await TenantMember.findOne({ tenantId, userId }).select('role').lean();
  if (!membership || membership.role !== 'admin') {
    throw createImError(IM_ERRORS.adminRequired);
  }
}
