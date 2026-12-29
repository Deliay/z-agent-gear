import { Controller } from '../../models/controller.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workspace } from '../../models/workspace.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { workspaceService } from '../workspace-service.js';
import { logger as rootLogger } from '../../observability/logger.js';

const logger = rootLogger.child({ component: 'workflow-system-workspace' });

export interface SystemWorkspaceResolution {
  exists: boolean;
  workspace?: WorkspaceContext;
}

async function resolveLean<T>(queryOrValue: unknown): Promise<T | null> {
  let resolved = queryOrValue;
  if (resolved && typeof (resolved as { lean?: unknown }).lean === 'function') {
    resolved = await (resolved as { lean: () => Promise<T | null> }).lean();
  } else if (resolved && typeof (resolved as PromiseLike<unknown>).then === 'function') {
    resolved = await (resolved as PromiseLike<unknown>);
    if (resolved && typeof (resolved as { lean?: unknown }).lean === 'function') {
      resolved = await (resolved as { lean: () => Promise<T | null> }).lean();
    }
  }
  return (resolved ?? null) as T | null;
}

/**
 * 解析目标工作流实例的系统工作区上下文（单一实现，供调度器/重试/编排器/接续复用）。
 *
 * 始终先脱离调用方请求 ALS（`runWithWorkspace(undefined, ...)`）读取实例持久化归属，
 * 不继承调用方请求上下文；不缓存，每次按持久化状态解析。
 */
export async function loadSystemWorkspaceContextForInstance(
  instanceId: string,
): Promise<SystemWorkspaceResolution> {
  if (!instanceId) return { exists: false };
  const instanceQuery = (WorkflowInstance as any).findById(instanceId);
  const selectedInstance =
    instanceQuery && typeof instanceQuery.select === 'function'
      ? instanceQuery.select('resourceWorkspaceId tenantId userId controllerId deletedAt')
      : instanceQuery;
  const pre = await runWithWorkspace(undefined, async () =>
    await resolveLean<{
      resourceWorkspaceId?: unknown;
      tenantId?: unknown;
      userId?: unknown;
      controllerId?: unknown;
      deletedAt?: Date | null;
    }>(selectedInstance),
  );
  if (!pre || pre.deletedAt) return { exists: false };

  let workspaceId = pre.resourceWorkspaceId ? String(pre.resourceWorkspaceId) : null;
  let tenantId = pre.tenantId ? String(pre.tenantId) : null;
  const userId = pre.userId ? String(pre.userId) : null;

  // 存量/异常实例缺 resourceWorkspaceId 时回退控制器持久化归属，避免团队租户错配 tenantId=userId
  if ((!workspaceId || !tenantId) && pre.controllerId && /^[a-fA-F0-9]{24}$/.test(String(pre.controllerId))) {
    const controllerQuery = (Controller as any).findById(String(pre.controllerId));
    const selectedController =
      controllerQuery && typeof controllerQuery.select === 'function'
        ? controllerQuery.select('workspaceId tenantId userId')
        : controllerQuery;
    const controller = await runWithWorkspace(undefined, async () =>
      await resolveLean<{ workspaceId?: unknown; tenantId?: unknown; userId?: unknown }>(
        selectedController,
      ),
    );
    if (!workspaceId && controller?.workspaceId) workspaceId = String(controller.workspaceId);
    if (!tenantId && controller?.tenantId) tenantId = String(controller.tenantId);
  }
  if (!tenantId && userId) tenantId = userId;

  if (workspaceId) {
    let ctx: Awaited<ReturnType<typeof workspaceService.systemWorkspaceContext>> | undefined;
    try {
      ctx = await runWithWorkspace(undefined, () =>
        workspaceService.systemWorkspaceContext(workspaceId),
      );
    } catch (err) {
      logger.warn(
        {
          event: 'system-workspace-context-resolve-failed',
          instanceId,
          workspaceId,
          err,
        },
        'resolve system workspace context failed, continue tenant fallback chain',
      );
    }
    if (ctx) {
      // 以实例/控制器持久化租户归属为准，避免跨租户/默认 tenantId=userId 错配
      return { exists: true, workspace: tenantId ? { ...ctx, tenantId } : ctx };
    }
  }

  // 无可用工作区上下文且为团队租户（tenantId != userId）：回退该租户全局工作区构造系统上下文
  if (tenantId && userId && tenantId !== userId) {
    const globalQuery = (Workspace as any).findOne({ tenantId, type: 'global' });
    const selectedGlobal =
      globalQuery && typeof globalQuery.select === 'function'
        ? globalQuery.select('_id')
        : globalQuery;
    const global = await runWithWorkspace(undefined, async () =>
      await resolveLean<{ _id?: unknown }>(selectedGlobal),
    );
    if (global?._id) {
      const id = String(global._id);
      return {
        exists: true,
        workspace: {
          id,
          tenantId,
          type: 'global',
          role: 'admin',
          readOnly: false,
          globalWorkspaceId: id,
        },
      };
    }
  }
  return { exists: true, workspace: undefined };
}

/**
 * 在目标实例持久化系统工作区上下文中执行任务。
 * 不存在/已删除返回 `{ exists: false }`；存在则始终脱离调用方请求 ALS 并还原实例上下文。
 */
export async function runWithInstanceSystemWorkspace<T>(
  instanceId: string,
  fn: (pre: { exists: boolean; workspace?: WorkspaceContext }) => Promise<T> | T,
): Promise<T | { exists: false }> {
  const pre = await loadSystemWorkspaceContextForInstance(instanceId);
  if (!pre.exists) return { exists: false };
  return runWithWorkspace(pre.workspace, () => fn(pre));
}
