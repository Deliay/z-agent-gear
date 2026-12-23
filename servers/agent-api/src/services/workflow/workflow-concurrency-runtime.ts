import { Controller } from '../../models/controller.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workspace } from '../../models/workspace.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { runWithWorkspace } from '../workspace-context.js';
import { workspaceService } from '../workspace-service.js';
import { workflowEngine, type WorkflowInstanceDoc } from './engine.js';
import { hasQueuedNode } from './concurrency-rules.js';
import {
  workflowConcurrencyScheduler,
  type ActivationAdapterInput,
} from './workflow-concurrency-scheduler.js';

const log = rootLogger.child({ component: 'workflow-concurrency-runtime' });

let registered = false;

async function loadSystemWorkspaceContextForInstance(instanceId: string): Promise<{
  exists: boolean;
  workspace?: Awaited<ReturnType<typeof workspaceService.systemWorkspaceContext>>;
}> {
  const pre = (await runWithWorkspace(undefined, async () =>
    await (WorkflowInstance as any)
      .findById(instanceId)
      .select('resourceWorkspaceId tenantId userId controllerId deletedAt')
      .lean(),
  )) as {
    resourceWorkspaceId?: unknown;
    tenantId?: unknown;
    userId?: unknown;
    controllerId?: unknown;
    deletedAt?: Date | null;
  } | null;
  if (!pre || pre.deletedAt) return { exists: false };

  let workspaceId = pre.resourceWorkspaceId ? String(pre.resourceWorkspaceId) : null;
  let tenantId = pre.tenantId ? String(pre.tenantId) : null;
  const userId = pre.userId ? String(pre.userId) : null;

  // 存量/异常实例缺 resourceWorkspaceId 时回退控制器持久化归属，避免团队租户错配 tenantId=userId
  if (!workspaceId && pre.controllerId) {
    const controller = (await runWithWorkspace(undefined, async () =>
      await (Controller as any)
        .findById(String(pre.controllerId))
        .select('workspaceId tenantId userId')
        .lean(),
    )) as { workspaceId?: unknown; tenantId?: unknown; userId?: unknown } | null;
    if (controller?.workspaceId) workspaceId = String(controller.workspaceId);
    if (!tenantId && controller?.tenantId) tenantId = String(controller.tenantId);
  }

  if (workspaceId) {
    const ctx = await workspaceService.systemWorkspaceContext(workspaceId);
    if (ctx) {
      // 以实例/控制器持久化租户归属为准，避免跨租户/默认 tenantId=userId 错配
      return { exists: true, workspace: tenantId ? { ...ctx, tenantId } : ctx };
    }
  }

  // 无可用工作区上下文且为团队租户（tenantId != userId）：回退该租户全局工作区构造系统上下文
  if (tenantId && userId && tenantId !== userId) {
    const global = (await runWithWorkspace(undefined, async () =>
      await (Workspace as any).findOne({ tenantId, type: 'global' }).select('_id').lean(),
    )) as { _id?: unknown } | null;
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

/** 调度器出队适配器：校验 claim → 还原实例持久化系统工作区 → 实例锁内激活 QUEUED 节点。 */
export async function activateClaimedInstance(input: ActivationAdapterInput): Promise<void> {
  const pre = await loadSystemWorkspaceContextForInstance(input.instanceId);
  if (!pre.exists) {
    await workflowConcurrencyScheduler.clearClaim(input.instanceId, input.claimToken);
    return;
  }
  await runWithWorkspace(pre.workspace, () =>
    workflowEngine.withInstanceLock(input.instanceId, async () => {
      const instance = (await runWithWorkspace(undefined, async () =>
        await (WorkflowInstance as any).findById(input.instanceId),
      )) as
        | (WorkflowInstanceDoc & {
            controllerId?: unknown;
            queueControllerId?: unknown;
            deletedAt?: Date | null;
          })
        | null;
      if (!instance || instance.deletedAt) {
        await workflowConcurrencyScheduler.clearClaim(input.instanceId, input.claimToken);
        return;
      }
      // queueControllerId 归属校验：换绑/排队迁移后旧控制器预约应作废
      if (String(instance.queueControllerId ?? '') !== input.controllerId) {
        await workflowConcurrencyScheduler.clearClaim(input.instanceId, input.claimToken);
        return;
      }
      // 控制器实例可能在运行中变离线：不误激活，清预约保留原队列位
      const controller = (await runWithWorkspace(undefined, async () =>
        await (Controller as any)
          .findById(input.controllerId)
          .select('status')
          .lean(),
      )) as { status?: string } | null;
      if (!controller || controller.status !== 'online') {
        await workflowConcurrencyScheduler.clearClaim(input.instanceId, input.claimToken);
        return;
      }
      const result = await workflowEngine.activateQueuedNodesLocked(instance, {
        mode: 'dequeue',
        controllerId: input.controllerId,
        queueSeq: input.queueSeq,
        claimToken: input.claimToken,
        now: new Date(),
      });
      if (result.skippedClaimMismatch) {
        await workflowConcurrencyScheduler.clearClaim(input.instanceId, input.claimToken);
      }
    }),
  );
}

/** resumeFailed 兄弟排空适配器：持槽实例内部排空同实例其他满足条件的 QUEUED 节点。 */
export async function drainSiblingQueued(instanceId: string): Promise<void> {
  const pre = await loadSystemWorkspaceContextForInstance(instanceId);
  if (!pre.exists) return;
  await runWithWorkspace(pre.workspace, () =>
    workflowEngine.withInstanceLock(instanceId, async () => {
      const instance = (await runWithWorkspace(undefined, async () =>
        await (WorkflowInstance as any).findById(instanceId),
      )) as
        | (WorkflowInstanceDoc & { controllerId?: unknown; deletedAt?: Date | null })
        | null;
      if (!instance || instance.deletedAt) return;
      if (instance.concurrencySlotHeld !== true) return;
      // 控制器离线/不存在期间暂停兄弟排空：保留 QUEUED 与内部标记，待上线/对账恢复
      const controllerId = instance.controllerId ? String(instance.controllerId) : null;
      if (controllerId) {
        const controller = (await runWithWorkspace(undefined, async () =>
          await (Controller as any)
            .findById(controllerId)
            .select('status')
            .lean(),
        )) as { status?: string } | null;
        if (!controller || controller.status !== 'online') return;
      }
      if (!hasQueuedNode(instance.nodes)) {
        // 无排队节点仍残留内部标记时清理（幂等）
        if (instance.queueSeq != null || instance.queueControllerId) {
          instance.queueControllerId = null;
          instance.queueSeq = null;
          instance.queueQueuedAt = null;
          instance.queueClaimedAt = null;
          instance.queueClaimExpiresAt = null;
          instance.queueClaimToken = null;
          await instance.save();
        }
        return;
      }
      await workflowEngine.activateQueuedNodesLocked(instance, {
        mode: 'sibling',
        controllerId: instance.controllerId ? String(instance.controllerId) : undefined,
        now: new Date(),
      });
    }),
  );
}

/** 注册调度器适配器（幂等；测试可重复调用）。 */
export function registerWorkflowConcurrencyRuntimeAdapters(): void {
  if (registered) return;
  registered = true;
  workflowConcurrencyScheduler.setActivationAdapter(activateClaimedInstance, {
    siblingDrainer: drainSiblingQueued,
    instanceLockRunner: (id, task) => workflowEngine.withInstanceLock(id, () => task()),
  });
  log.info({}, 'workflow concurrency runtime adapters registered');
}

/** 启动运行时：启动对账（无条件回收残留预约 + 修复异常 + 补调度）→ 启动周期对账。 */
export async function startWorkflowConcurrencyRuntime(): Promise<void> {
  registerWorkflowConcurrencyRuntimeAdapters();
  await workflowConcurrencyScheduler.reconcileStartup();
  workflowConcurrencyScheduler.start();
}

export function stopWorkflowConcurrencyRuntime(): void {
  workflowConcurrencyScheduler.stop();
}
