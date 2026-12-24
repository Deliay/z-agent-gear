import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { Controller, normalizeMaxConcurrentWorkflows } from '../../models/controller.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { WorkflowConcurrencyState } from '../../models/workflow-concurrency-state.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { KeyedMutex } from '../keyed-mutex.js';
import { runWithWorkspace } from '../workspace-context.js';
import {
  clearNodeQueueFields,
  hasActiveControlledNode,
  hasQueuedNode,
  hasValidQueueItem,
  type ConcurrencyInstanceLike,
} from './concurrency-rules.js';

const log = rootLogger.child({ component: 'workflow-concurrency-scheduler' });

export type QueueIntent = 'START' | 'REWORK' | 'RESUME' | 'RESTART';
export type QueueTargetStatus = 'RUNNING' | 'REWORK';

export interface QueueReworkContext {
  reason: string;
  fromNodeId?: string | null;
}

export interface GateControlledActivationInput {
  instance: {
    _id: unknown;
    controllerId: unknown;
    concurrencySlotHeld?: boolean | null;
    concurrencySlotAcquiredAt?: Date | null;
    queueControllerId?: unknown;
    queueSeq?: number | null;
    queueQueuedAt?: Date | null;
    queueClaimedAt?: Date | null;
    queueClaimExpiresAt?: Date | null;
    queueClaimToken?: string | null;
    nodes: ConcurrencyInstanceLike['nodes'];
  };
  node: {
    nodeId: string;
    type: string;
    status: string;
    dependsOn?: string[];
  };
  intent: QueueIntent;
  targetStatus: QueueTargetStatus;
  reworkContext?: QueueReworkContext;
  now?: Date;
}

export type GateControlledActivationResult =
  | { outcome: 'INHERIT' }
  | {
      outcome: 'ACQUIRED';
      controllerId: string;
      acquiredAt: Date;
      activeWorkflowCount: number;
      maxConcurrentWorkflows: number;
    }
  | {
      outcome: 'QUEUED';
      controllerId: string;
      queueSeq: number;
      queuedAt: Date;
      queueQueuedAt: Date;
      reuseExisting: boolean;
      queueClaimedAt?: Date | null;
      queueClaimExpiresAt?: Date | null;
      queueClaimToken?: string | null;
    };

export interface ActivationAdapterInput {
  instanceId: string;
  controllerId: string;
  queueSeq: number;
  claimToken: string;
}

export type ClaimedInstanceActivator = (input: ActivationAdapterInput) => Promise<void>;
export type SiblingQueuedDrainer = (instanceId: string) => Promise<void>;
export type InstanceLockRunner = <T>(instanceId: string, task: () => Promise<T>) => Promise<T>;

function dbReady(): boolean {
  return mongoose.connection.readyState === 1;
}

function summaryToken(token?: string | null): string | null {
  if (!token) return null;
  return token.length <= 8 ? token : `${token.slice(0, 8)}…`;
}

class WorkflowConcurrencyScheduler {
  private readonly controllerMutex = new KeyedMutex();
  private readonly pendingWake = new Set<string>();
  private readonly wakeScheduled = new Set<string>();
  private activator?: ClaimedInstanceActivator;
  private siblingDrainer?: SiblingQueuedDrainer;
  private instanceLockRunner?: InstanceLockRunner;
  private reconcileTimer?: ReturnType<typeof setInterval>;

  setActivationAdapter(
    activator: ClaimedInstanceActivator,
    options?: { siblingDrainer?: SiblingQueuedDrainer; instanceLockRunner?: InstanceLockRunner },
  ): void {
    this.activator = activator;
    if (options?.siblingDrainer) this.siblingDrainer = options.siblingDrainer;
    if (options?.instanceLockRunner) this.instanceLockRunner = options.instanceLockRunner;
  }

  setSiblingDrainer(drainer: SiblingQueuedDrainer): void {
    this.siblingDrainer = drainer;
  }

  setInstanceLockRunner(runner: InstanceLockRunner): void {
    this.instanceLockRunner = runner;
  }

  private async withSystemContext<T>(fn: () => Promise<T>): Promise<T> {
    return runWithWorkspace(undefined, fn);
  }

  private async runWithInstanceLock<T>(instanceId: string, task: () => Promise<T>): Promise<T> {
    if (this.instanceLockRunner) {
      return this.instanceLockRunner(instanceId, task);
    }
    return task();
  }

  private controllerLock<T>(controllerId: string, task: () => Promise<T>): Promise<T> {
    return this.controllerMutex.runExclusive(
      `workflow-concurrency:${controllerId}`,
      () => this.withSystemContext(task),
    );
  }

  /**
   * 受控节点进入执行态前的门控：已持槽直接继承；否则控制器锁内判定获取槽位或入队。
   * 控制器级读写全部脱离请求 ALS；返回字段 patch 由引擎同步到内存实例文档。
   */
  async gateControlledActivation(
    input: GateControlledActivationInput,
  ): Promise<GateControlledActivationResult> {
    const { instance } = input;
    if (instance.concurrencySlotHeld === true) {
      return { outcome: 'INHERIT' };
    }
    if (!dbReady()) {
      // 单元测试/非 DB 场景：无法访问调度事实源时保持原有直通语义
      return { outcome: 'INHERIT' };
    }
    const controllerId = String(instance.controllerId);
    const now = input.now ?? new Date();

    return this.controllerLock(controllerId, async () => {
      // 先读取 DB 现有队列项（含出队 claim 在途，内存实例可能尚未加载 claim）：
      // 直接复用并原样保留 claim 字段，绝不覆盖/重新分配 queueSeq。
      const existingQueueItem = (await (WorkflowInstance as any)
        .findOne({
          _id: instance._id,
          queueSeq: { $type: 'number' },
          queueControllerId: { $ne: null },
          deletedAt: null,
        })
        .select('queueSeq queueControllerId queueQueuedAt queueClaimedAt queueClaimExpiresAt queueClaimToken')
        .lean()) as Record<string, any> | null;

      if (existingQueueItem) {
        const seq = Number(existingQueueItem.queueSeq);
        return {
          outcome: 'QUEUED' as const,
          controllerId: String(existingQueueItem.queueControllerId),
          queueSeq: seq,
          queuedAt: now,
          queueQueuedAt: (existingQueueItem.queueQueuedAt as Date | null) ?? now,
          reuseExisting: true,
          queueClaimedAt: (existingQueueItem.queueClaimedAt as Date | null) ?? null,
          queueClaimExpiresAt: (existingQueueItem.queueClaimExpiresAt as Date | null) ?? null,
          queueClaimToken: (existingQueueItem.queueClaimToken as string | null) ?? null,
        };
      }

      const controller = (await (Controller as any)
        .findById(controllerId)
        .select('status maxConcurrentWorkflows')
        .lean()) as { status?: string; maxConcurrentWorkflows?: unknown } | null;
      const maxConcurrentWorkflows = normalizeMaxConcurrentWorkflows(controller?.maxConcurrentWorkflows);
      const online = controller?.status === 'online';

      const active = await (WorkflowInstance as any).countDocuments({
        controllerId,
        concurrencySlotHeld: true,
        deletedAt: null,
      });
      const claims = await (WorkflowInstance as any).countDocuments({
        controllerId,
        concurrencySlotHeld: { $ne: true },
        queueClaimedAt: { $ne: null },
        deletedAt: null,
      });

      const earlierWaiting = await (WorkflowInstance as any)
        .findOne({
          _id: { $ne: instance._id },
          queueControllerId: controllerId,
          queueSeq: { $type: 'number' },
          queueClaimedAt: null,
          concurrencySlotHeld: { $ne: true },
          deletedAt: null,
        })
        .select('_id')
        .lean();

      const hasCapacity = active + claims < maxConcurrentWorkflows;
      if (online && hasCapacity && !earlierWaiting) {
        const result = await (WorkflowInstance as any).updateOne(
          {
            _id: instance._id,
            deletedAt: null,
            concurrencySlotHeld: { $ne: true },
            queueSeq: null,
          },
          {
            $set: {
              concurrencySlotHeld: true,
              concurrencySlotAcquiredAt: now,
            },
          },
        );
        if (result.matchedCount > 0) {
          log.info(
            {
              event: 'slot.acquired',
              controllerId,
              workflowInstanceId: String(instance._id),
              nodeId: input.node.nodeId,
              activeWorkflowCount: active + 1,
              maxConcurrentWorkflows,
              queueIntent: input.intent,
            },
            'workflow concurrency slot acquired',
          );
          return {
            outcome: 'ACQUIRED' as const,
            controllerId,
            acquiredAt: now,
            activeWorkflowCount: active + 1,
            maxConcurrentWorkflows,
          };
        }
      }

      // 分配单调递增 queueSeq（跨重启不回退/不重复）
      const state = await (WorkflowConcurrencyState as any).findOneAndUpdate(
        { controllerId },
        { $inc: { nextQueueSeq: 1 } },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      );
      const queueSeq = Number(state?.nextQueueSeq ?? 1);
      const queueQueuedAt = instance.queueQueuedAt ?? now;
      const queuedUpdate = await (WorkflowInstance as any).updateOne(
        {
          _id: instance._id,
          deletedAt: null,
          queueSeq: null,
        },
        {
          $set: {
            queueControllerId: controllerId,
            queueSeq,
            queueQueuedAt,
          },
        },
      );
      if (queuedUpdate.matchedCount === 0) {
        // 并发/已存在队列项：读取最新队列字段复用，避免重复序号
        const fresh = await (WorkflowInstance as any)
          .findById(instance._id)
          .select('queueControllerId queueSeq queueQueuedAt queueClaimedAt queueClaimExpiresAt queueClaimToken')
          .lean();
        if (fresh && typeof fresh.queueSeq === 'number') {
          return {
            outcome: 'QUEUED' as const,
            controllerId: String(fresh.queueControllerId ?? controllerId),
            queueSeq: fresh.queueSeq,
            queuedAt: now,
            queueQueuedAt: (fresh.queueQueuedAt as Date | null) ?? now,
            reuseExisting: true,
            queueClaimedAt: (fresh.queueClaimedAt as Date | null) ?? null,
            queueClaimExpiresAt: (fresh.queueClaimExpiresAt as Date | null) ?? null,
            queueClaimToken: (fresh.queueClaimToken as string | null) ?? null,
          };
        }
      }
      log.info(
        {
          event: 'workflow.concurrency.enqueued',
          controllerId,
          workflowInstanceId: String(instance._id),
          nodeId: input.node.nodeId,
          queueSeq,
          activeWorkflowCount: active,
          maxConcurrentWorkflows,
          queueIntent: input.intent,
          targetStatus: input.targetStatus,
          controllerOnline: online,
        },
        'workflow node queued for concurrency slot',
      );
      return {
        outcome: 'QUEUED' as const,
        controllerId,
        queueSeq,
        queuedAt: now,
        queueQueuedAt,
        reuseExisting: false,
        queueClaimedAt: null,
        queueClaimExpiresAt: null,
        queueClaimToken: null,
      };
    });
  }

  /**
   * 转移失败补偿：只清本次新增且未被 DB 持久状态确认的槽位占位。
   * 返回是否发生槽位回滚（供锁外 wake）。
   */
  async rollbackAttemptedSlot(instanceId: string, expectedAcquiredAt: Date | null): Promise<boolean> {
    if (!dbReady()) return false;
    try {
      return await this.withSystemContext(async () => {
        const latest = (await (WorkflowInstance as any).findById(instanceId).lean()) as
          | (ConcurrencyInstanceLike & {
              controllerId?: unknown;
              concurrencySlotAcquiredAt?: Date | null;
              deletedAt?: Date | null;
            })
          | null;
        if (!latest || latest.deletedAt) return false;
        if (latest.concurrencySlotHeld !== true) return false;
        if (expectedAcquiredAt) {
          const actual = latest.concurrencySlotAcquiredAt;
          if (!actual || new Date(actual).getTime() !== expectedAcquiredAt.getTime()) return false;
        }
        if (hasActiveControlledNode(latest.nodes)) return false;
        if (hasQueuedNode(latest.nodes) && latest.concurrencySlotHeld) {
          // 内部继承排空标记（resumeFailed）：保留槽位
          return false;
        }
        const filter: Record<string, unknown> = {
          _id: instanceId,
          deletedAt: null,
          concurrencySlotHeld: true,
          nodes: {
            $not: {
              $elemMatch: { type: 'AI', status: { $in: ['RUNNING', 'REWORK'] } },
            },
          },
        };
        if (expectedAcquiredAt) filter.concurrencySlotAcquiredAt = expectedAcquiredAt;
        const result = await (WorkflowInstance as any).updateOne(filter, {
          $set: { concurrencySlotHeld: false, concurrencySlotAcquiredAt: null },
        });
        if (result.modifiedCount > 0 || result.matchedCount > 0) {
          log.warn(
            {
              event: 'slot.rollback',
              workflowInstanceId: instanceId,
              controllerId: latest.controllerId ? String(latest.controllerId) : undefined,
            },
            'concurrency slot rolled back after failed transition',
          );
          return true;
        }
        return false;
      });
    } catch (err) {
      log.warn({ event: 'slot.rollback.failed', workflowInstanceId: instanceId, err }, 'slot rollback failed');
      return false;
    }
  }

  async rollbackAttemptedQueue(instanceId: string, expectedQueueSeq: number): Promise<boolean> {
    if (!dbReady()) return false;
    try {
      return await this.withSystemContext(async () => {
        const latest = (await (WorkflowInstance as any).findById(instanceId).lean()) as
          | (ConcurrencyInstanceLike & { deletedAt?: Date | null })
          | null;
        if (!latest || latest.deletedAt) return false;
        if (latest.queueSeq !== expectedQueueSeq) return false;
        if (latest.concurrencySlotHeld === true) return false;
        if (hasQueuedNode(latest.nodes)) return false;
        const result = await (WorkflowInstance as any).updateOne(
          {
            _id: instanceId,
            deletedAt: null,
            queueSeq: expectedQueueSeq,
            concurrencySlotHeld: { $ne: true },
            nodes: {
              $not: { $elemMatch: { status: 'QUEUED' } },
            },
          },
          {
            $set: {
              queueControllerId: null,
              queueSeq: null,
              queueQueuedAt: null,
            },
          },
        );
        if (result.matchedCount > 0) {
          log.warn(
            {
              event: 'slot.rollback',
              workflowInstanceId: instanceId,
              queueSeq: expectedQueueSeq,
              reason: 'queue',
            },
            'concurrency queue item rolled back after failed transition',
          );
          return true;
        }
        return false;
      });
    } catch (err) {
      log.warn(
        { event: 'slot.rollback.failed', workflowInstanceId: instanceId, expectedQueueSeq, err },
        'queue rollback failed',
      );
      return false;
    }
  }

  /** 合并去抖异步唤醒：只捕获 controllerId，重新脱离调用方 ALS。 */
  wake(controllerId: string | null | undefined): void {
    if (!controllerId || !dbReady()) return;
    const id = String(controllerId);
    this.pendingWake.add(id);
    if (this.wakeScheduled.has(id)) return;
    this.wakeScheduled.add(id);
    setImmediate(() => {
      this.wakeScheduled.delete(id);
      const shouldRun = this.pendingWake.delete(id);
      if (!shouldRun) return;
      void this.withSystemContext(() => this.drainController(id)).catch((err) => {
        log.warn({ event: 'queue.wake_failed', controllerId: id, err }, 'workflow concurrency wake failed');
      });
    });
  }

  /** 同实例兄弟 QUEUED 节点排空（委派给 runtime 适配器，锁外异步执行）。 */
  scheduleSiblingDrain(instanceId: string | null | undefined): void {
    if (!instanceId || !this.siblingDrainer) return;
    const id = String(instanceId);
    setImmediate(() => {
      void (async () => {
        try {
          await this.withSystemContext(() => this.siblingDrainer!(id));
        } catch (err) {
          log.warn(
            { event: 'queue.sibling_drain_failed', workflowInstanceId: id, err },
            'workflow sibling drain failed',
          );
        }
      })();
    });
  }

  private async pickAndClaimHead(controllerId: string, now: Date): Promise<ActivationAdapterInput | null> {
    const controller = (await (Controller as any)
      .findById(controllerId)
      .select('status maxConcurrentWorkflows')
      .lean()) as { status?: string; maxConcurrentWorkflows?: unknown } | null;
    if (!controller || controller.status !== 'online') return null;
    const max = normalizeMaxConcurrentWorkflows(controller.maxConcurrentWorkflows);
    const active = await (WorkflowInstance as any).countDocuments({
      controllerId,
      concurrencySlotHeld: true,
      deletedAt: null,
    });
    const claims = await (WorkflowInstance as any).countDocuments({
      controllerId,
      concurrencySlotHeld: { $ne: true },
      queueClaimedAt: { $ne: null },
      deletedAt: null,
    });
    if (active + claims >= max) return null;
    const head = (await (WorkflowInstance as any)
      .findOne({
        queueControllerId: controllerId,
        queueSeq: { $type: 'number' },
        queueClaimedAt: null,
        concurrencySlotHeld: { $ne: true },
        deletedAt: null,
      })
      .sort({ queueSeq: 1 })
      .select('_id queueSeq')
      .lean()) as { _id: unknown; queueSeq: number } | null;
    if (!head) return null;
    const token = randomUUID();
    const leaseMs = config.workflowDequeueClaimLeaseMs;
    const result = await (WorkflowInstance as any).updateOne(
      {
        _id: head._id,
        deletedAt: null,
        queueControllerId: controllerId,
        queueSeq: head.queueSeq,
        queueClaimedAt: null,
        concurrencySlotHeld: { $ne: true },
      },
      {
        $set: {
          queueClaimedAt: now,
          queueClaimExpiresAt: new Date(now.getTime() + leaseMs),
          queueClaimToken: token,
        },
      },
    );
    if (result.matchedCount === 0) return null;
    log.info(
      {
        event: 'queue.dequeued',
        controllerId,
        workflowInstanceId: String(head._id),
        queueSeq: head.queueSeq,
        queueClaimToken: summaryToken(token),
        activeWorkflowCount: active,
        maxConcurrentWorkflows: max,
      },
      'workflow queue head claimed',
    );
    return {
      instanceId: String(head._id),
      controllerId,
      queueSeq: head.queueSeq,
      claimToken: token,
    };
  }

  async clearClaim(instanceId: string, claimToken?: string | null): Promise<void> {
    if (!dbReady()) return;
    await this.withSystemContext(async () => {
      const filter: Record<string, unknown> = {
        _id: instanceId,
        queueClaimedAt: { $ne: null },
      };
      if (claimToken) filter.queueClaimToken = claimToken;
      await (WorkflowInstance as any).updateOne(filter, {
        $set: {
          queueClaimedAt: null,
          queueClaimExpiresAt: null,
          queueClaimToken: null,
        },
      });
    });
  }

  /** 只读容量快照（用于派生工作流 concurrencyNotice；按控制器全量未删除实例统计）。 */
  async getCapacitySnapshot(controllerId: string): Promise<{
    maxConcurrentWorkflows: number;
    activeWorkflowCount: number;
    claimCount: number;
    slotsAvailable: number;
  }> {
    if (!dbReady()) {
      return { maxConcurrentWorkflows: 2, activeWorkflowCount: 0, claimCount: 0, slotsAvailable: 2 };
    }
    return this.withSystemContext(async () => {
      const controller = (await (Controller as any)
        .findById(controllerId)
        .select('maxConcurrentWorkflows')
        .lean()) as { maxConcurrentWorkflows?: unknown } | null;
      const max = normalizeMaxConcurrentWorkflows(controller?.maxConcurrentWorkflows);
      const active = await (WorkflowInstance as any).countDocuments({
        controllerId,
        concurrencySlotHeld: true,
        deletedAt: null,
      });
      const claims = await (WorkflowInstance as any).countDocuments({
        controllerId,
        concurrencySlotHeld: { $ne: true },
        queueClaimedAt: { $ne: null },
        deletedAt: null,
      });
      return {
        maxConcurrentWorkflows: max,
        activeWorkflowCount: active,
        claimCount: claims,
        slotsAvailable: Math.max(0, max - active - claims),
      };
    });
  }

  /**
   * 接续换绑后把剩余 QUEUED 节点重新挂到目标控制器队尾：
   * 保留 queueIntent/queueTargetStatus/返工上下文，刷新 queueQueuedAt 与节点 queuedAt，不累计返工计数。
   */
  async rehangQueuedInstance(
    instanceId: string,
    targetControllerId: string,
  ): Promise<{ requeued: boolean; queueSeq?: number }> {
    if (!dbReady()) return { requeued: false };
    const result = await this.withSystemContext(() =>
      this.controllerLock(targetControllerId, async () => {
        const instance = (await (WorkflowInstance as any).findById(instanceId).lean()) as
          | (ConcurrencyInstanceLike & { deletedAt?: Date | null })
          | null;
        if (!instance || instance.deletedAt) return { requeued: false };
        if (!hasQueuedNode(instance.nodes)) return { requeued: false };
        const state = await (WorkflowConcurrencyState as any).findOneAndUpdate(
          { controllerId: targetControllerId },
          { $inc: { nextQueueSeq: 1 } },
          { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
        );
        const queueSeq = Number(state?.nextQueueSeq ?? 1);
        const now = new Date();
        await (WorkflowInstance as any).updateOne(
          { _id: instanceId, deletedAt: null },
          {
            $set: {
              concurrencySlotHeld: false,
              concurrencySlotAcquiredAt: null,
              queueControllerId: targetControllerId,
              queueSeq,
              queueQueuedAt: now,
              queueClaimedAt: null,
              queueClaimExpiresAt: null,
              queueClaimToken: null,
              'nodes.$[n].queuedAt': now,
            },
          },
          { arrayFilters: [{ 'n.status': 'QUEUED' }] },
        );
        log.info(
          {
            event: 'workflow.concurrency.enqueued',
            controllerId: targetControllerId,
            workflowInstanceId: instanceId,
            queueSeq,
            mode: 'continuation_rehang',
          },
          'workflow queued instance rehung on target controller',
        );
        return { requeued: true, queueSeq };
      }),
    );
    if (result.requeued) this.wake(targetControllerId);
    return result;
  }

  /** 有界 drain：控制器锁内预约队首 → 释放控制器锁 → 适配器激活实例（独立实例锁）。 */
  async drainController(controllerId: string): Promise<void> {
    if (!dbReady() || !this.activator) return;
    await this.withSystemContext(async () => {
      const attempted = new Set<string>();
      for (let round = 0; round < 100; round += 1) {
        const now = new Date();
        const claimed = await this.controllerLock(controllerId, () => this.pickAndClaimHead(controllerId, now));
        if (!claimed) return;
        if (attempted.has(claimed.instanceId)) {
          // 同一实例已尝试仍成为队首：防止无限循环，保留队列待周期对账
          await this.clearClaim(claimed.instanceId, claimed.claimToken);
          return;
        }
        attempted.add(claimed.instanceId);
        try {
          await runWithWorkspace(undefined, () => this.activator!(claimed));
        } catch (err) {
          log.warn(
            {
              event: 'queue.activation_failed',
              controllerId,
              workflowInstanceId: claimed.instanceId,
              queueSeq: claimed.queueSeq,
              queueClaimToken: summaryToken(claimed.claimToken),
              err,
            },
            'workflow queue activation failed',
          );
          await this.clearClaim(claimed.instanceId, claimed.claimToken);
          continue;
        }
      }
    });
  }

  logActivationFailed(input: {
    controllerId?: string;
    workflowInstanceId: string;
    nodeId?: string;
    queueSeq?: number | null;
    err?: unknown;
    reason?: string;
  }): void {
    log.warn(
      {
        event: 'queue.activation_failed',
        controllerId: input.controllerId,
        workflowInstanceId: input.workflowInstanceId,
        nodeId: input.nodeId,
        queueSeq: input.queueSeq ?? null,
        reason: input.reason,
        err: input.err,
      },
      'workflow queued node activation failed',
    );
  }

  logReworkContextUpdated(input: { controllerId?: string; workflowInstanceId: string; nodeId: string; queueSeq?: number | null }): void {
    log.info(
      { event: 'queue.rework_context_updated', ...input },
      'queued rework context updated by repeated reject',
    );
  }

  /** 启动对账：无条件回收全部残留预约、修复占位泄漏/孤儿排队/内部排空，并补调度。 */
  async reconcileStartup(): Promise<void> {
    if (!dbReady()) return;
    await this.withSystemContext(async () => {
      const controllersToDrain = new Set<string>();
      const claimed = (await (WorkflowInstance as any)
        .find({ queueClaimedAt: { $ne: null } })
        .select('_id')
        .lean()) as Array<{ _id: unknown }>;
      for (const row of claimed) {
        const instanceId = String(row._id);
        await this.runWithInstanceLock(instanceId, async () => {
          const latest = (await (WorkflowInstance as any).findById(instanceId).lean()) as
            | (ConcurrencyInstanceLike & {
                _id: unknown;
                controllerId: unknown;
                deletedAt?: Date | null;
              })
            | null;
          if (!latest || latest.deletedAt) return;
          const active = hasActiveControlledNode(latest.nodes);
          if (active || latest.concurrencySlotHeld === true) {
            const keepQueueMarker = hasQueuedNode(latest.nodes);
            const set: Record<string, unknown> = {
              concurrencySlotHeld: true,
              concurrencySlotAcquiredAt: latest.concurrencySlotAcquiredAt ?? new Date(),
              queueClaimedAt: null,
              queueClaimExpiresAt: null,
              queueClaimToken: null,
            };
            if (!keepQueueMarker) {
              set.queueControllerId = null;
              set.queueSeq = null;
              set.queueQueuedAt = null;
            }
            await (WorkflowInstance as any).updateOne({ _id: instanceId }, { $set: set });
            log.info(
              {
                event: 'queue.claim_recovered',
                workflowInstanceId: instanceId,
                mode: 'startup',
                convergedToSlot: true,
                keptQueueMarker: keepQueueMarker,
              },
              'recovered stale queue claim at startup',
            );
            if (keepQueueMarker) {
              this.scheduleSiblingDrain(instanceId);
            }
          } else {
            await (WorkflowInstance as any).updateOne(
              { _id: instanceId },
              {
                $set: {
                  queueClaimedAt: null,
                  queueClaimExpiresAt: null,
                  queueClaimToken: null,
                },
              },
            );
            log.info(
              {
                event: 'queue.claim_recovered',
                workflowInstanceId: instanceId,
                mode: 'startup',
                convergedToSlot: false,
              },
              'recovered stale queue claim at startup',
            );
            if (hasQueuedNode(latest.nodes)) {
              controllersToDrain.add(String(latest.queueControllerId ?? latest.controllerId));
            }
          }
        });
      }
      // 修复异常占位 / 孤儿排队 / 内部排空
      await this.scanAnomalies({
        includeSlotLeak: true,
        includeOrphanQueue: true,
        includeDrainMarkers: true,
        controllersToDrain,
        mode: 'startup',
      });
      // 所有在线且有等待队列的控制器补调度
      const queuedControllers = (await (WorkflowInstance as any)
        .distinct('queueControllerId', {
          queueSeq: { $type: 'number' },
          queueClaimedAt: null,
          concurrencySlotHeld: { $ne: true },
          deletedAt: null,
        })) as unknown[];
      for (const id of queuedControllers) {
        if (id) controllersToDrain.add(String(id));
      }
      for (const controllerId of controllersToDrain) {
        await this.drainController(controllerId);
      }
    });
  }

  /** 周期对账：仅回收过期预约，并修复占位泄漏、孤儿排队与未完成内部排空。 */
  async reconcilePeriodic(): Promise<void> {
    if (!dbReady()) return;
    await this.withSystemContext(async () => {
      const now = new Date();
      const leaseMs = config.workflowDequeueClaimLeaseMs;
      const legacyExpiry = new Date(now.getTime() - leaseMs);
      const controllersToDrain = new Set<string>();
      const candidates = (await (WorkflowInstance as any)
        .find({
          queueClaimedAt: { $ne: null },
          $or: [
            { queueClaimExpiresAt: { $lte: now } },
            { queueClaimExpiresAt: null, queueClaimedAt: { $lte: legacyExpiry } },
          ],
        })
        .limit(200)
        .select('_id')
        .lean()) as Array<{ _id: unknown }>;
      for (const row of candidates) {
        const instanceId = String(row._id);
        await this.runWithInstanceLock(instanceId, async () => {
          const latest = (await (WorkflowInstance as any).findById(instanceId).lean()) as
            | (ConcurrencyInstanceLike & {
                _id: unknown;
                controllerId: unknown;
                deletedAt?: Date | null;
              })
            | null;
          if (!latest || latest.deletedAt) return;
          // 二次校验：已被正常激活/清理则跳过
          if (!latest.queueClaimedAt) return;
          if (latest.concurrencySlotHeld === true || hasActiveControlledNode(latest.nodes)) return;
          const expiry = latest.queueClaimExpiresAt ?? null;
          const effectiveExpiry =
            expiry instanceof Date
              ? expiry.getTime()
              : latest.queueClaimedAt
                ? new Date(latest.queueClaimedAt).getTime() + leaseMs
                : 0;
          if (effectiveExpiry > now.getTime()) return;
          await (WorkflowInstance as any).updateOne(
            { _id: instanceId, queueClaimedAt: { $ne: null } },
            {
              $set: {
                queueClaimedAt: null,
                queueClaimExpiresAt: null,
                queueClaimToken: null,
              },
            },
          );
          log.info(
            {
              event: 'queue.claim_recovered',
              workflowInstanceId: instanceId,
              mode: 'periodic',
            },
            'recovered expired queue claim',
          );
          if (hasQueuedNode(latest.nodes)) {
            controllersToDrain.add(String(latest.queueControllerId ?? latest.controllerId));
          }
        });
      }
      await this.scanAnomalies({
        includeSlotLeak: true,
        includeOrphanQueue: true,
        includeDrainMarkers: true,
        controllersToDrain,
        mode: 'periodic',
      });
      // 控制器恢复在线后的自动补调度：周期扫描所有存在等待队列的控制器（离线控制器 drain 内自动跳过）
      const waitingControllers = (await (WorkflowInstance as any)
        .distinct('queueControllerId', {
          queueSeq: { $type: 'number' },
          queueClaimedAt: null,
          concurrencySlotHeld: { $ne: true },
          deletedAt: null,
        })) as unknown[];
      for (const id of waitingControllers) {
        if (id) controllersToDrain.add(String(id));
      }
      for (const controllerId of controllersToDrain) {
        await this.drainController(controllerId);
      }
      log.debug({ candidateCount: candidates.length }, 'workflow concurrency periodic reconcile completed');
    });
  }

  private async scanAnomalies(input: {
    includeSlotLeak: boolean;
    includeOrphanQueue: boolean;
    includeDrainMarkers: boolean;
    controllersToDrain: Set<string>;
    mode: 'startup' | 'periodic';
  }): Promise<void> {
    if (input.includeSlotLeak || input.includeDrainMarkers) {
      const slotRows = (await (WorkflowInstance as any)
        .find({
          concurrencySlotHeld: true,
          deletedAt: null,
          nodes: {
            $not: { $elemMatch: { type: 'AI', status: { $in: ['RUNNING', 'REWORK'] } } },
          },
        })
        .limit(200)
        .select('_id')
        .lean()) as Array<{ _id: unknown }>;
      for (const row of slotRows) {
        const instanceId = String(row._id);
        await this.runWithInstanceLock(instanceId, async () => {
          const latest = (await (WorkflowInstance as any).findById(instanceId).lean()) as
            | (ConcurrencyInstanceLike & {
                _id: unknown;
                controllerId: unknown;
                deletedAt?: Date | null;
              })
            | null;
          if (!latest || latest.deletedAt || latest.concurrencySlotHeld !== true) return;
          if (hasActiveControlledNode(latest.nodes)) return;
          if (hasQueuedNode(latest.nodes)) {
            if (input.includeDrainMarkers) {
              this.scheduleSiblingDrain(instanceId);
            }
            return;
          }
          await (WorkflowInstance as any).updateOne(
            {
              _id: instanceId,
              concurrencySlotHeld: true,
              nodes: {
                $not: { $elemMatch: { type: 'AI', status: { $in: ['RUNNING', 'REWORK'] } } },
              },
            },
            { $set: { concurrencySlotHeld: false, concurrencySlotAcquiredAt: null } },
          );
          log.warn(
            {
              event: 'reconcile.anomaly_repaired',
              mode: input.mode,
              anomaly: 'slot_leak',
              controllerId: String(latest.controllerId),
              workflowInstanceId: instanceId,
            },
            'released leaked concurrency slot',
          );
          input.controllersToDrain.add(String(latest.controllerId));
        });
      }
    }

    if (input.includeOrphanQueue) {
      const queuedRows = (await (WorkflowInstance as any)
        .find({
          deletedAt: null,
          queueSeq: null,
          queueClaimedAt: null,
          'nodes.status': 'QUEUED',
        })
        .limit(200)
        .select('_id')
        .lean()) as Array<{ _id: unknown }>;
      for (const row of queuedRows) {
        const instanceId = String(row._id);
        await this.runWithInstanceLock(instanceId, async () => {
          const latest = (await (WorkflowInstance as any).findById(instanceId).lean()) as
            | (ConcurrencyInstanceLike & {
                _id: unknown;
                controllerId: unknown;
                deletedAt?: Date | null;
              })
            | null;
          if (!latest || latest.deletedAt) return;
          if (!hasQueuedNode(latest.nodes)) return;
          if (hasValidQueueItem(latest) || (latest.queueClaimedAt ?? null) !== null) return;
          const controllerId = String(latest.queueControllerId ?? latest.controllerId);
          await this.controllerLock(controllerId, async () => {
            const state = await (WorkflowConcurrencyState as any).findOneAndUpdate(
              { controllerId },
              { $inc: { nextQueueSeq: 1 } },
              { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
            );
            const queueSeq = Number(state?.nextQueueSeq ?? 1);
            const now = new Date();
            await (WorkflowInstance as any).updateOne(
              { _id: instanceId, deletedAt: null, queueSeq: null },
              {
                $set: {
                  queueControllerId: controllerId,
                  queueSeq,
                  queueQueuedAt: now,
                  queueClaimedAt: null,
                  queueClaimExpiresAt: null,
                  queueClaimToken: null,
                },
              },
            );
            log.warn(
              {
                event: 'reconcile.anomaly_repaired',
                mode: input.mode,
                anomaly: 'orphan_queue',
                controllerId,
                workflowInstanceId: instanceId,
                queueSeq,
              },
              're-enqueued queued nodes without queue item',
            );
          });
          input.controllersToDrain.add(controllerId);
        });
      }
    }
  }

  start(): void {
    if (this.reconcileTimer) return;
    const interval = config.workflowConcurrencyReconcileIntervalMs;
    this.reconcileTimer = setInterval(() => {
      void this.withSystemContext(() => this.reconcilePeriodic()).catch((err) => {
        log.warn({ event: 'reconcile.periodic_failed', err }, 'workflow concurrency periodic reconcile failed');
      });
    }, interval);
    this.reconcileTimer.unref?.();
  }

  stop(): void {
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
  }
}

export const workflowConcurrencyScheduler = new WorkflowConcurrencyScheduler();
export { WorkflowConcurrencyScheduler };
