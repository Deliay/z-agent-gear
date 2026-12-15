import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workgroup } from '../../models/workgroup.js';
import { actorFilter } from '../../services/workspace-context.js';
import { ResourceScopeError } from '../../services/resource-scope/errors.js';
import { resourceScopeService } from '../../services/resource-scope/service.js';
import { logger as rootLogger } from '../../observability/logger.js';
import type { AuthContext } from './auth.js';

const auditLog = rootLogger.child({ component: 'audit' });

function requireUser(context: AuthContext): string {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  return context.currentUser.id;
}

function assertWritable(context: AuthContext): void {
  if (context.workspaceAccess?.readOnly) {
    throw new GraphQLError('global workspace is read-only');
  }
}

function toGraphQLError(err: unknown): never {
  if (err instanceof GraphQLError) throw err;
  if (err instanceof ResourceScopeError) {
    throw new GraphQLError(err.message, {
      extensions: { code: err.code, ...(err.details ? { details: err.details } : {}) },
    });
  }
  throw err;
}

async function resolveOwnedRoot(
  rootKind: 'WORKFLOW' | 'WORKGROUP',
  rootId: string,
  userId: string,
): Promise<{ scopeId: string; rootName: string }> {
  if (!mongoose.isValidObjectId(rootId)) {
    throw new ResourceScopeError('NOT_FOUND', '根实体不存在或无权限');
  }
  if (rootKind === 'WORKFLOW') {
    const root = await WorkflowInstance.findOne({
      _id: rootId,
      ...actorFilter(userId),
      deletedAt: null,
    })
      .select('name resourceScopeId resourceScopeRelation')
      .lean();
    if (!root) throw new ResourceScopeError('NOT_FOUND', '工作流实例不存在或无权限');
    if (
      (root as unknown as { resourceScopeRelation?: string | null }).resourceScopeRelation !==
        'OWNED' ||
      !(root as unknown as { resourceScopeId?: unknown }).resourceScopeId
    ) {
      throw new ResourceScopeError('RESOURCE_SCOPE_NOT_ROOT', '目标不是资源进程域根所有者');
    }
    return {
      scopeId: String((root as unknown as { resourceScopeId: unknown }).resourceScopeId),
      rootName: String(root.name),
    };
  }
  const root = await Workgroup.findOne({
    _id: rootId,
    ...actorFilter(userId),
    deletedAt: null,
  })
    .select('name resourceScopeId resourceScopeRelation')
    .lean();
  if (!root) throw new ResourceScopeError('NOT_FOUND', '工作组不存在或无权限');
  if (
    (root as unknown as { resourceScopeRelation?: string | null }).resourceScopeRelation !==
      'OWNED' ||
    !(root as unknown as { resourceScopeId?: unknown }).resourceScopeId
  ) {
    throw new ResourceScopeError('RESOURCE_SCOPE_NOT_ROOT', '目标不是资源进程域根所有者');
  }
  return {
    scopeId: String((root as unknown as { resourceScopeId: unknown }).resourceScopeId),
    rootName: String(root.name),
  };
}

export const resourceScopeResolvers = {
  Mutation: {
    releaseResourceScope: async (
      _parent: unknown,
      args: { rootKind: 'WORKFLOW' | 'WORKGROUP'; rootId: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      assertWritable(context);
      try {
        const { scopeId } = await resolveOwnedRoot(args.rootKind, args.rootId, userId);
        // 状态校验与 CAS 统一在 service 的 scopeMutex 内执行（避免锁外预检 TOCTOU）
        const updated = await resourceScopeService.manualReleaseScope(scopeId, 'MANUAL');
        const view = await resourceScopeService.getReadModel(scopeId);
        auditLog.info(
          {
            action: 'resource-scope.release',
            userId,
            tenantId: context.currentUser?.tenantId,
            resourceScopeId: scopeId,
            rootKind: args.rootKind,
            rootId: args.rootId,
            result: String((updated as { status?: string } | null)?.status ?? view?.status ?? ''),
          },
          'resource scope manual release',
        );
        return view;
      } catch (err) {
        toGraphQLError(err);
      }
    },
    retryReleaseResourceScope: async (
      _parent: unknown,
      args: { rootKind: 'WORKFLOW' | 'WORKGROUP'; rootId: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      assertWritable(context);
      try {
        const { scopeId } = await resolveOwnedRoot(args.rootKind, args.rootId, userId);
        // 状态校验与幂等重试统一在 service 的 scopeMutex 内执行（避免锁外预检 TOCTOU）
        const updated = await resourceScopeService.retryRelease(scopeId);
        const view = await resourceScopeService.getReadModel(scopeId);
        auditLog.info(
          {
            action: 'resource-scope.retry',
            userId,
            tenantId: context.currentUser?.tenantId,
            resourceScopeId: scopeId,
            rootKind: args.rootKind,
            rootId: args.rootId,
            result: String((updated as { status?: string } | null)?.status ?? view?.status ?? ''),
          },
          'resource scope manual retry release',
        );
        return view;
      } catch (err) {
        toGraphQLError(err);
      }
    },
  },
};
