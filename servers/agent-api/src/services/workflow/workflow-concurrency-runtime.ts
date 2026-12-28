import { Controller } from '../../models/controller.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { runWithWorkspace } from '../workspace-context.js';
import {
  captureExecutionEpochSnapshot,
  saveInstanceWithFence,
  workflowEngine,
  type WorkflowInstanceDoc,
} from './engine.js';
import { hasQueuedNode } from './concurrency-rules.js';
import { loadSystemWorkspaceContextForInstance } from './workflow-system-workspace.js';
import {
  workflowConcurrencyScheduler,
  type ActivationAdapterInput,
} from './workflow-concurrency-scheduler.js';

const log = rootLogger.child({ component: 'workflow-concurrency-runtime' });

let registered = false;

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
      // 捕获快照基线：后续仅做 top-level 队列字段精准条件写，不触碰 nodes（避免覆盖并发自动重试 epoch/retry）
      const fenceSnapshot = captureExecutionEpochSnapshot(instance);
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
        // 无排队节点仍残留内部标记时清理（幂等）：仅 top-level 队列字段条件写，不写 nodes 快照
        if (instance.queueSeq != null || instance.queueControllerId) {
          instance.queueControllerId = null;
          instance.queueSeq = null;
          instance.queueQueuedAt = null;
          instance.queueClaimedAt = null;
          instance.queueClaimExpiresAt = null;
          instance.queueClaimToken = null;
          const saved = await saveInstanceWithFence(instance, fenceSnapshot, {
            nodeIds: [],
            topLevel: [
              'queueControllerId',
              'queueSeq',
              'queueQueuedAt',
              'queueClaimedAt',
              'queueClaimExpiresAt',
              'queueClaimToken',
            ],
          });
          if (saved.modifiedCount === 0) {
            log.warn(
              { event: 'drain-sibling-queue-cleanup-conflict', workflowInstanceId: instanceId },
              'sibling drain queue field cleanup conflicted, skipped',
            );
          }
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
