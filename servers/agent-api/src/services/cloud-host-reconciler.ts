import mongoose from 'mongoose';
import { config } from '../config/index.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudContainer } from '../models/cloud-container.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { runWithWorkspace } from './workspace-context.js';
import {
  DistributedLock,
  LockBackendUnavailableError,
  type DistributedLockHandle,
} from './distributed-lock.js';
import { cloudHostService } from './cloud-host-service.js';
import type { TerminalCallbackInput } from './cloud-host-service.js';

export const CLOUD_HOST_RECONCILE_LOCK_KEY = 'cloud-host-reconcile';
export const RECONCILE_CONCURRENCY = 5;
export const RECONCILE_LOCK_TTL_MS = 60_000;
export const RECONCILE_RENEW_INTERVAL_MS = 20_000;

export interface ReconcileContainerMirror {
  status?: string | null;
  exitReason?: string | null;
  mustFailure?: boolean | null;
  storageId?: string | null;
  storageArchiveStatus?: string | null;
  storageArchiveId?: string | null;
  storageArchiveSkipped?: boolean | null;
}

export interface ReconcilerTerminalStorage {
  id: string;
  archiveStatus: 'pending' | 'running' | 'succeeded' | 'failed' | null;
  archiveId?: string | null;
  archiveSkipped?: boolean;
}

/**
 * 与 cloud-controller `buildTerminalStorageState` 同口径：未挂载返回 null；
 * `archiveSkipped` 仅在 `true` 时携带。
 */
export function buildReconcilerTerminalStorage(
  container: ReconcileContainerMirror | null | undefined,
): ReconcilerTerminalStorage | null {
  if (!container?.storageId) return null;
  const archiveStatus = container.storageArchiveStatus;
  const validStatus: ReconcilerTerminalStorage['archiveStatus'] =
    archiveStatus === 'pending' ||
    archiveStatus === 'running' ||
    archiveStatus === 'succeeded' ||
    archiveStatus === 'failed'
      ? archiveStatus
      : null;
  return {
    id: String(container.storageId),
    archiveStatus: validStatus,
    archiveId: container.storageArchiveId ?? null,
    ...(container.storageArchiveSkipped === true ? { archiveSkipped: true } : {}),
  };
}

export type ReconcileAction =
  | { kind: 'handleReady'; evidence: 'online' }
  | {
      kind: 'handleTerminal';
      status: 'stopped' | 'failed';
      reason: string | undefined;
      storage: ReconcilerTerminalStorage | null;
      evidence: string;
    }
  | { kind: 'skip'; reason: 'destroying' | 'no-evidence' };

/**
 * 证据驱动对账决策（纯函数）：
 * - `STARTING + online` → 就绪（handleReady）；
 * - `STARTING/STOPPING + exited`（非 mustFailure）→ stopped；
 * - `STARTING/STOPPING + failed` 或 `exited + mustFailure=true` → failed；
 * - `destroying` 视为销毁进行中跳过（不提前释放存储）；
 * - 其它中间态/缺失证据跳过。
 */
export function resolveReconcileAction(
  hostStatus: string,
  container: ReconcileContainerMirror | null | undefined,
  _now?: Date,
): ReconcileAction {
  if (!container) return { kind: 'skip', reason: 'no-evidence' };
  const containerStatus = String(container.status ?? '');
  if (containerStatus === 'destroying') return { kind: 'skip', reason: 'destroying' };
  if (hostStatus === 'STARTING' && containerStatus === 'online') {
    return { kind: 'handleReady', evidence: 'online' };
  }
  if (
    (hostStatus === 'STARTING' || hostStatus === 'STOPPING') &&
    (containerStatus === 'exited' || containerStatus === 'failed')
  ) {
    const failed = containerStatus === 'failed' || container.mustFailure === true;
    return {
      kind: 'handleTerminal',
      status: failed ? 'failed' : 'stopped',
      reason: container.exitReason ?? undefined,
      storage: buildReconcilerTerminalStorage(container),
      evidence: containerStatus,
    };
  }
  return { kind: 'skip', reason: 'no-evidence' };
}

export interface CloudHostReconcilerStats {
  candidates: number;
  ready: number;
  terminal: number;
  skipped: number;
  failed: number;
}

export interface CloudHostReconcilerDeps {
  cloudHostService?: Pick<typeof cloudHostService, 'handleReady' | 'handleTerminal'>;
  lock?: Pick<DistributedLock, 'tryAcquire'>;
  now?: () => Date;
  logger?: ObservationLogger;
  afterMs?: number;
  batchSize?: number;
}

interface CandidateHost {
  _id: unknown;
  status?: unknown;
  containerId?: unknown;
}

async function runWithLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]!);
    }
  });
  await Promise.all(runners);
}

export class CloudHostReconciler {
  private readonly service: Pick<typeof cloudHostService, 'handleReady' | 'handleTerminal'>;
  private readonly lock: Pick<DistributedLock, 'tryAcquire'>;
  private readonly now: () => Date;
  private readonly logger: ObservationLogger;
  private readonly afterMs: number;
  private readonly batchSize: number;

  constructor(deps: CloudHostReconcilerDeps = {}) {
    this.service = deps.cloudHostService ?? cloudHostService;
    const componentLogger = rootLogger.child({ component: 'cloud-host-reconcile' });
    this.lock =
      deps.lock ??
      new DistributedLock({ logger: componentLogger as unknown as ObservationLogger });
    this.now = deps.now ?? (() => new Date());
    this.logger = deps.logger ?? (componentLogger as unknown as ObservationLogger);
    this.afterMs = deps.afterMs ?? config.cloudHostReconcileAfterMs ?? 120_000;
    this.batchSize = deps.batchSize ?? config.cloudHostReconcileBatchSize ?? 50;
  }

  async reconcileOnce(): Promise<CloudHostReconcilerStats> {
    const stats: CloudHostReconcilerStats = {
      candidates: 0,
      ready: 0,
      terminal: 0,
      skipped: 0,
      failed: 0,
    };
    let handle: DistributedLockHandle | null;
    try {
      handle = await this.lock.tryAcquire(CLOUD_HOST_RECONCILE_LOCK_KEY, {
        ttlMs: RECONCILE_LOCK_TTL_MS,
        renewIntervalMs: RECONCILE_RENEW_INTERVAL_MS,
      });
    } catch (err) {
      if (err instanceof LockBackendUnavailableError) {
        this.logger.warn(
          { event: 'backend-unavailable', lockKey: CLOUD_HOST_RECONCILE_LOCK_KEY, err },
          'cloud host reconcile lock backend unavailable; skipping tick',
        );
        return stats;
      }
      throw err;
    }
    if (!handle) {
      this.logger.debug({ event: 'tick-skipped-lock-held' }, 'cloud host reconcile lock held');
      return stats;
    }

    try {
      await runWithWorkspace(undefined, async () => {
        const now = this.now();
        const threshold = new Date(now.getTime() - this.afterMs);
        const hosts = (await CloudHost.find({
          status: { $in: ['STARTING', 'STOPPING'] },
          deletedAt: null,
          containerId: { $nin: [null, ''] },
          updatedAt: { $lte: threshold },
        })
          .sort({ updatedAt: 1 })
          .limit(this.batchSize)
          .select('_id status containerId updatedAt')
          .lean()) as unknown as CandidateHost[];

        const validHosts = hosts.filter(
          (host) =>
            typeof host.containerId === 'string' && mongoose.isValidObjectId(host.containerId),
        );
        stats.candidates = validHosts.length;
        if (validHosts.length === 0) return;

        const objectIds = validHosts.map(
          (host) => new mongoose.Types.ObjectId(String(host.containerId)),
        );
        const containers = (await runWithWorkspace(undefined, async () =>
          CloudContainer.find({ _id: { $in: objectIds } })
            .select(
              '_id status exitReason mustFailure storageId storageArchiveStatus storageArchiveId storageArchiveSkipped',
            )
            .lean(),
        )) as unknown as Array<Record<string, unknown>>;
        const mirrorById = new Map(
          containers.map((container) => [String(container._id), container as ReconcileContainerMirror]),
        );

        await runWithLimit(validHosts, RECONCILE_CONCURRENCY, async (host) => {
          const hostId = String(host._id);
          const containerId = String(host.containerId);
          const mirror = mirrorById.get(containerId) ?? null;
          if (!mirror) {
            stats.skipped += 1;
            this.logger.warn(
              {
                event: 'skipped-no-evidence',
                hostId,
                containerId,
                hostStatus: host.status,
                containerStatus: null,
              },
              'cloud host reconcile skipped: mirror not found',
            );
            return;
          }
          const action = resolveReconcileAction(String(host.status ?? ''), mirror, now);
          if (action.kind === 'skip') {
            stats.skipped += 1;
            const logFields = {
              event: 'skipped-no-evidence',
              hostId,
              containerId,
              hostStatus: host.status,
              containerStatus: mirror.status ?? null,
              reason: action.reason,
            };
            if (action.reason === 'destroying') {
              this.logger.warn(logFields, 'cloud host reconcile skipped: destroying in progress');
            } else {
              this.logger.warn(logFields, 'cloud host reconcile skipped: no conclusive evidence');
            }
            return;
          }
          try {
            if (action.kind === 'handleReady') {
              await this.service.handleReady(hostId);
              stats.ready += 1;
              this.logger.info(
                {
                  event: 'host-reconciled',
                  hostId,
                  containerId,
                  fromStatus: host.status,
                  toStatus: 'RUNNING',
                  evidence: action.evidence,
                },
                'cloud host reconciled to running',
              );
              return;
            }
            const input: TerminalCallbackInput = {
              status: action.status,
              reason: action.reason,
              storage: action.storage,
            };
            await this.service.handleTerminal(hostId, input);
            stats.terminal += 1;
            this.logger.info(
              {
                event: 'host-reconciled',
                hostId,
                containerId,
                fromStatus: host.status,
                toStatus: action.status === 'failed' ? 'FAILED' : 'STOPPED',
                evidence: action.evidence,
              },
              'cloud host reconciled to terminal',
            );
          } catch (err) {
            stats.failed += 1;
            this.logger.warn(
              { event: 'host-reconcile-failed', hostId, containerId, err },
              'cloud host reconcile failed for host',
            );
          }
        });
      });
    } finally {
      await handle.release();
    }
    return stats;
  }
}

/**
 * 周期对账调度：`intervalMs <= 0` 不启动；仅注册周期 setInterval（timer unref），
 * 首轮在首个周期到达时执行。错误仅记录 `tick-failed` 不终止调度。
 */
export function startCloudHostReconciler(
  intervalMs: number,
  deps: CloudHostReconcilerDeps = {},
): NodeJS.Timeout | null {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return null;
  const reconciler = new CloudHostReconciler(deps);
  const log =
    deps.logger ?? (rootLogger.child({ component: 'cloud-host-reconcile' }) as unknown as ObservationLogger);
  const timer = setInterval(() => {
    void reconciler.reconcileOnce().catch((err) => {
      log.error({ event: 'tick-failed', err }, 'cloud host reconcile tick failed');
    });
  }, intervalMs);
  timer.unref?.();
  return timer;
}
