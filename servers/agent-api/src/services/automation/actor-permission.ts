import mongoose from 'mongoose';
import { Workspace } from '../../models/workspace.js';
import { TenantMember } from '../../models/tenant-member.js';
import { WorkspaceMember } from '../../models/workspace-member.js';
import type { TenantRole, WorkspaceType } from '../workspace-context.js';

export type AutomationActorPermissionReason =
  | 'OK'
  | 'WORKSPACE_NOT_FOUND'
  | 'TENANT_MEMBER_REQUIRED'
  | 'GLOBAL_READONLY'
  | 'WORKSPACE_MEMBER_REQUIRED';

export interface AutomationActorPermissionResult {
  allowed: boolean;
  reason: AutomationActorPermissionReason;
  workspace: Record<string, any> | null;
  membership: Record<string, any> | null;
  role: TenantRole | null;
  type: WorkspaceType | null;
}

/**
 * 自动化后台执行/失败通知共用的实时权限复核（无 ALS 的独立查询）：
 * - 工作区必须存在；
 * - 创建者仍为租户成员（TenantMember）；
 * - 全局工作区 + developer = 只读拒绝；
 * - 普通工作区非 admin 必须仍存在 WorkspaceMember（对齐 `middleware/auth.ts#resolveWorkspaceContext`）。
 */
export async function evaluateAutomationActorPermission(input: {
  tenantId: string;
  workspaceId: string | null | undefined;
  userId: string;
}): Promise<AutomationActorPermissionResult> {
  const empty: AutomationActorPermissionResult = {
    allowed: false,
    reason: 'WORKSPACE_NOT_FOUND',
    workspace: null,
    membership: null,
    role: null,
    type: null,
  };
  if (
    !input.workspaceId ||
    !mongoose.isValidObjectId(input.workspaceId) ||
    !mongoose.isValidObjectId(input.tenantId) ||
    !mongoose.isValidObjectId(input.userId)
  ) {
    return empty;
  }

  const workspace = (await Workspace.findById(input.workspaceId)
    .select('_id tenantId type')
    .lean()) as Record<string, any> | null;
  if (!workspace) return empty;
  const type: WorkspaceType = workspace.type === 'global' ? 'global' : 'normal';

  const membership = (await TenantMember.findOne({
    tenantId: input.tenantId,
    userId: input.userId,
  }).lean()) as Record<string, any> | null;
  if (!membership) {
    return { allowed: false, reason: 'TENANT_MEMBER_REQUIRED', workspace, membership: null, role: null, type };
  }
  const role: TenantRole = membership.role === 'admin' ? 'admin' : 'developer';

  if (type === 'global' && role === 'developer') {
    return { allowed: false, reason: 'GLOBAL_READONLY', workspace, membership, role, type };
  }

  if (type === 'normal' && role !== 'admin') {
    const workspaceMember = await WorkspaceMember.findOne({
      workspaceId: workspace._id,
      tenantId: input.tenantId,
      userId: input.userId,
    }).lean();
    if (!workspaceMember) {
      return {
        allowed: false,
        reason: 'WORKSPACE_MEMBER_REQUIRED',
        workspace,
        membership,
        role,
        type,
      };
    }
  }

  return { allowed: true, reason: 'OK', workspace, membership, role, type };
}
