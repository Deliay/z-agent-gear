/**
 * 云存储领域服务门面：保留原类名/单例/公开方法与导出符号；内部委托
 * `cloud-storage/shared.ts`（运行时/校验）、`crud.ts`、`callbacks.ts`、`reconciler.ts`、`presenter.ts`。
 */
import { GraphQLError } from 'graphql';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import {
  DistributedLock,
  LockBackendUnavailableError,
} from './distributed-lock.js';
import {
  CLOUD_STORAGE_NAME_MAX,
  CLOUD_STORAGE_SIZE_MIN_GI,
  CLOUD_STORAGE_SIZE_MAX_GI,
  CLOUD_STORAGE_ARCHIVE_SPACE_CAPACITY_GI,
  ARCHIVING_RECONCILE_AFTER_MS,
  sanitizeArchiveName,
  archiveTimestamp,
  buildArchiveFileName,
  assertStorageName,
  assertStorageSize,
  isArchiveTerminal,
  isRestoreTerminal,
  fallbackStorageQuote,
  type ArchiveStatusWire,
  type ArchiveCallbackInput,
  type UsageCallbackInput,
  type RestoreCallbackInput,
  type AttachStorageInput,
  type CloudStorageServiceDeps,
  type Doc,
} from './cloud-storage/shared.js';
import { CloudStorageRuntime } from './cloud-storage/shared.js';
import { StoragePresenter } from './cloud-storage/presenter.js';
import { StorageCrudManager } from './cloud-storage/crud.js';
import { StorageCallbacksManager } from './cloud-storage/callbacks.js';
import { StorageReconcilerManager } from './cloud-storage/reconciler.js';

export {
  CLOUD_STORAGE_NAME_MAX,
  CLOUD_STORAGE_SIZE_MIN_GI,
  CLOUD_STORAGE_SIZE_MAX_GI,
  CLOUD_STORAGE_ARCHIVE_SPACE_CAPACITY_GI,
  ARCHIVING_RECONCILE_AFTER_MS,
  sanitizeArchiveName,
  archiveTimestamp,
  buildArchiveFileName,
  assertStorageName,
  assertStorageSize,
  isArchiveTerminal,
  isRestoreTerminal,
  fallbackStorageQuote,
};
export type {
  ArchiveStatusWire,
  ArchiveCallbackInput,
  UsageCallbackInput,
  RestoreCallbackInput,
  AttachStorageInput,
  CloudStorageServiceDeps,
};

export class CloudStorageService {
  private readonly rt: CloudStorageRuntime;
  private readonly presenter: StoragePresenter;
  private readonly crud: StorageCrudManager;
  private readonly callbacks: StorageCallbacksManager;
  private readonly reconciler: StorageReconcilerManager;

  constructor(deps: CloudStorageServiceDeps = {}) {
    this.rt = new CloudStorageRuntime(deps);
    this.presenter = new StoragePresenter(this.rt);
    this.crud = new StorageCrudManager(this.rt);
    this.callbacks = new StorageCallbacksManager(this.rt);
    this.reconciler = new StorageReconcilerManager(this.rt);
    this.rt.presenter = this.presenter;
    this.rt.callbacks = {
      handleArchiveCallback: (storageId, input) =>
        this.handleArchiveCallback(storageId, input),
      handleRestoreCallback: (storageId, input) =>
        this.handleRestoreCallback(storageId, input),
    };
  }

  isEnabled(): boolean {
    return this.rt.isEnabled();
  }

  getCapabilities(): { enabled: boolean } {
    return this.rt.getCapabilities();
  }

  create(userId: string, input: { name: string; sizeGi: number }): Promise<Doc> {
    return this.crud.create(userId, input);
  }

  list(options: { onlyAttachable?: boolean; includeDestroyed?: boolean } = {}): Promise<Doc[]> {
    return this.crud.list(options);
  }

  get(id: string): Promise<Doc | null> {
    return this.crud.get(id);
  }

  getSummary(storageId: string): Promise<Doc | null> {
    return this.crud.getSummary(storageId);
  }

  getSummariesByIds(
    storageIds: string[],
  ): Promise<Map<string, { summary: Doc; hasCurrentArchive: boolean }>> {
    return this.crud.getSummariesByIds(storageIds);
  }

  destroy(id: string, userId: string): Promise<Doc> {
    return this.crud.destroy(id, userId);
  }

  retryArchive(id: string, userId: string): Promise<Doc> {
    return this.crud.retryArchive(id, userId);
  }

  refreshUsage(id: string): Promise<Doc> {
    return this.crud.refreshUsage(id);
  }

  attachStorage(input: AttachStorageInput): Promise<{
    storage: Doc;
    fromStatus: 'IDLE' | 'ARCHIVED';
  }> {
    return this.crud.attachStorage(input);
  }

  markAttached(storageId: string, cloudHostId?: string | null): Promise<Doc | null> {
    return this.crud.markAttached(storageId, cloudHostId);
  }

  releaseStorage(storageId: string, cloudHostId: string): Promise<Doc | null> {
    return this.crud.releaseStorage(storageId, cloudHostId);
  }

  detachToIdle(storageId: string, cloudHostId: string): Promise<Doc | null> {
    return this.crud.detachToIdle(storageId, cloudHostId);
  }

  markArchiving(
    storageId: string,
    cloudHostId?: string | null,
    archiveId?: string | null,
  ): Promise<Doc | null> {
    return this.crud.markArchiving(storageId, cloudHostId, archiveId);
  }

  recordContainer(storageId: string, cloudHostId: string, containerId: string): Promise<void> {
    return this.crud.recordContainer(storageId, cloudHostId, containerId);
  }

  archive(id: string, userId: string): Promise<Doc> {
    return this.crud.archive(id, userId);
  }

  restoreToArchive(id: string, userId: string): Promise<Doc> {
    return this.crud.restoreToArchive(id, userId);
  }

  fork(id: string, input: { name: string }, userId: string): Promise<Doc> {
    return this.crud.fork(id, input, userId);
  }

  handleRestoreCallback(
    storageId: string,
    input: RestoreCallbackInput,
  ): Promise<Doc | null> {
    return this.callbacks.handleRestoreCallback(storageId, input);
  }

  handleArchiveCallback(storageId: string, input: ArchiveCallbackInput): Promise<Doc | null> {
    return this.callbacks.handleArchiveCallback(storageId, input);
  }

  handleUsageCallback(storageId: string, input: UsageCallbackInput): Promise<Doc | null> {
    return this.callbacks.handleUsageCallback(storageId, input);
  }

  reconcileFromTerminal(storageId: string, containerId: string | null): Promise<boolean> {
    return this.reconciler.reconcileFromTerminal(storageId, containerId);
  }

  reconcileARCHIVING(options: { olderThanMs?: number } = {}): Promise<number> {
    return this.reconciler.reconcileARCHIVING(options);
  }

  reconcileRESTORING(options: { olderThanMs?: number } = {}): Promise<number> {
    return this.reconciler.reconcileRESTORING(options);
  }
}

export const cloudStorageService = new CloudStorageService();

export interface ScheduleCloudStorageReconcileDeps {
  reconciler?: Pick<CloudStorageService, 'reconcileARCHIVING' | 'reconcileRESTORING'>;
  lock?: Pick<DistributedLock, 'tryAcquire'>;
  logger?: ObservationLogger;
}

const reconcileLogger = rootLogger.child({
  component: 'cloud-storage-reconcile',
}) as unknown as ObservationLogger;

/** 单次巡检 tick（可注入 lock/reconciler 单测）：仅持有 `agent-api:lock:cloud-storage-reconcile` 者执行。 */
export async function runCloudStorageReconcileTick(
  deps: ScheduleCloudStorageReconcileDeps = {},
): Promise<{ executed: boolean }> {
  const logger = deps.logger ?? reconcileLogger;
  const lock =
    deps.lock ??
    new DistributedLock({
      logger,
    });
  let handle: Awaited<ReturnType<DistributedLock['tryAcquire']>>;
  try {
    handle = await lock.tryAcquire('cloud-storage-reconcile', {
      ttlMs: 60_000,
      renewIntervalMs: 20_000,
    });
  } catch (err) {
    if (err instanceof LockBackendUnavailableError) {
      logger.warn(
        { component: 'cloud-storage-reconcile', event: 'backend-unavailable', err },
        'cloud storage reconcile lock backend unavailable; skipping tick',
      );
      return { executed: false };
    }
    throw err;
  }
  if (!handle) {
    logger.debug(
      { component: 'cloud-storage-reconcile', event: 'tick-skipped-lock-held' },
      'cloud storage reconcile lock held by another replica; skipping tick',
    );
    return { executed: false };
  }
  try {
    const reconciler = deps.reconciler ?? cloudStorageService;
    await reconciler.reconcileARCHIVING();
    await reconciler.reconcileRESTORING();
    return { executed: true };
  } finally {
    await handle.release();
  }
}

/** 定时对账（回调最终丢失兜底）；与 admin-api scheduler 同模式，定时器 unref。 */
export function scheduleCloudStorageReconcile(
  intervalMs: number,
  deps: ScheduleCloudStorageReconcileDeps = {},
): NodeJS.Timeout {
  const logger = deps.logger ?? reconcileLogger;
  const run = () => {
    void runCloudStorageReconcileTick(deps).catch((err) => {
      logger.warn(
        { component: 'cloud-storage-reconcile', event: 'archive_reconcile_tick_failed', err },
        'storage reconcile tick failed',
      );
    });
  };
  run();
  const timer = setInterval(run, Math.max(intervalMs, 60_000));
  timer.unref?.();
  return timer;
}

const CLOUD_STORAGE_PUBLIC_ERRORS = new Set([
  'storage feature is disabled',
  'storage name is required',
  'storage name is too long',
  'storage name already exists',
  'storage size must be between 1 and 30 Gi',
  'storage not found',
  'storage is not attachable',
  'storage is attached',
  'storage is archiving',
  'storage is not archivable',
  'storage has no archive',
  'storage is not restorable',
  'storage is restoring',
  'storage is not forkable',
  'storage is not destroyable',
  'not allowed to destroy storage',
  'not allowed to restore storage',
  'global workspace is read-only',
  'insufficient balance',
  'no archive to retry',
  'storage is not attached',
  'billing service unavailable',
  'control plane unavailable',
  'workspace not found',
]);

export function toCloudStorageGraphQLError(err: unknown): never {
  if (err instanceof GraphQLError) throw err;
  const message = err instanceof Error ? err.message : String(err);
  if (CLOUD_STORAGE_PUBLIC_ERRORS.has(message)) throw new GraphQLError(message);
  throw new GraphQLError('internal error');
}
