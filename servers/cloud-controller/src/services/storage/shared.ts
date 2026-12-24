import type {
  CloudContainerEntity,
  ContainerRepository,
} from '../../repositories/container-repository.js';
import {
  InvalidOperationIdError,
  OperationRunningError,
  type StorageOperationEntity,
  type StorageOperationRepository,
} from '../../repositories/storage-operation-repository.js';
import type { ObservationLogger } from '../../observability/logger.js';
import type { AgentApiClient } from '../agent-api-client.js';
import type { K8sClient, K8sJobManifest, K8sVolume } from '../k8s-client.js';
import { KeyedMutex } from '../keyed-mutex.js';
import {
  K8sStorageManager,
  StoragePvcConflictError,
  buildArchiveFileName,
  sanitizeArchiveName,
  STORAGE_APP_LABEL,
  STORAGE_APP_VALUE,
  ARCHIVE_APP_VALUE,
  STORAGE_ID_LABEL,
} from '../k8s-storage-manager.js';

export {
  buildArchiveFileName,
  sanitizeArchiveName,
  StoragePvcConflictError,
  InvalidOperationIdError,
  OperationRunningError,
};
export type { StorageOperationEntity };

/** 容器不存在（归档触发/用量刷新）。 */
export class StorageContainerNotFoundError extends Error {
  constructor(public readonly containerId: string) {
    super(`Container not found: ${containerId}`);
    this.name = 'StorageContainerNotFoundError';
  }
}

/** 存储级操作目标存储不存在（契约 404 STORAGE_NOT_FOUND）。 */
export class StorageNotFoundError extends Error {
  constructor(public readonly storageId: string) {
    super(`storage not found: ${storageId}`);
    this.name = 'StorageNotFoundError';
  }
}

/** 删除 PVC 时仍有活跃容器引用（契约 A.2.7 409 STORAGE_IN_USE）。 */
export class StorageInUseError extends Error {
  constructor(public readonly storageId: string) {
    super(`storage is in use: ${storageId}`);
    this.name = 'StorageInUseError';
  }
}

/** 归档进行中（409 ARCHIVE_RUNNING；幂等返回已有 archiveId）。 */
export class StorageArchiveRunningError extends Error {
  constructor(public readonly archiveId: string | null) {
    super('archive is running');
    this.name = 'StorageArchiveRunningError';
  }
}

/** 容器仍活跃（归档只在销毁后触发；409 CONTAINER_ACTIVE）。 */
export class ContainerActiveError extends Error {
  constructor(public readonly containerId: string) {
    super(`container is active: ${containerId}`);
    this.name = 'ContainerActiveError';
  }
}

/** 容器未挂载存储（409 NO_STORAGE）。 */
export class NoStorageError extends Error {
  constructor(message = 'container has no storage') {
    super(message);
    this.name = 'NoStorageError';
  }
}

/** 容器非活跃 / Pod 不存在（409 CONTAINER_NOT_ACTIVE）。 */
export class ContainerNotActiveError extends Error {
  constructor(message = 'container is not active') {
    super(message);
    this.name = 'ContainerNotActiveError';
  }
}

export const DEFAULT_ARCHIVE_ROOT = '/archive';
export const DEFAULT_SOURCE_ROOT = '/source';
export const DEFAULT_ARCHIVE_POLL_INTERVAL_MS = 5000;
export const SOURCE_PVC_DELETE_ATTEMPTS = 3;
/** 归档巡检三类独立查询（进行中/待启动/未送达回调）的批次上限。 */
export const ARCHIVE_RECONCILE_BATCH_SIZE = 50;
export const ARCHIVE_RESULT_PREFIX = 'ZAG_ARCHIVE_RESULT=';
export const ARCHIVE_LABEL_ROLE = 'zag.cloud/role';
export const ARCHIVE_ID_LABEL = 'zag.cloud/archive-id';
export const STORAGE_OP_ID_LABEL = 'zag.cloud/storage-op-id';

export interface ArchiveCallbackPayload {
  archiveId: string;
  storageId: string;
  cloudHostId: string | null;
  containerId: string | null;
  cloudHostName: string | null;
  fileName: string;
  path: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  usageBytes: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  failureReason: string | null;
  sourcePvcReleased?: boolean;
  operationId?: string | null;
}

export interface RestoreCallbackPayload {
  operationId: string;
  storageId: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  usageBytes: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  failureReason: string | null;
}

export interface UsageCallbackPayload {
  usageBytes: number;
  measuredAt: string;
}

export type StorageCallbackClient = Pick<
  AgentApiClient,
  'notifyStorageArchive' | 'notifyStorageUsage' | 'notifyStorageRestore'
>;

export interface StorageServiceConfig {
  namespace: string;
  archiverImage: string;
  archiveTimeoutMs: number;
  pollIntervalMs?: number;
  archiveRoot?: string;
  sourceRoot?: string;
}

export interface StorageServiceDeps {
  repo: ContainerRepository;
  k8sClient: K8sClient;
  storageManager: K8sStorageManager;
  operationRepo?: StorageOperationRepository;
  agentApiClient?: StorageCallbackClient;
  logger: ObservationLogger;
  config: StorageServiceConfig;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export interface StartStorageInput {
  id: string;
  pvcName: string;
  sizeGi: number;
  workspaceId: string;
  storageClass?: string | null;
  restore?: { archivePath: string } | null;
}

export interface StartStoragePrepareResult {
  pvcName: string;
  created: boolean;
}

export interface CleanupStorageInput {
  storageId: string;
  workspaceId: string;
  deleteArchive: boolean;
}

export interface StorageArchiveRequestInput {
  operationId: string;
  archiveId: string;
  fileName: string;
  workspaceId: string;
  tenantId?: string | null;
}

export interface StorageRestoreRequestInput {
  operationId: string;
  workspaceId: string;
  tenantId?: string | null;
  archivePath: string;
  sizeGi: number;
  storageClass?: string | null;
}

export interface RefreshUsageResult {
  accepted: boolean;
}

export function parseUsageBytes(log: string): number | null {
  const match = log.match(/ZAG_ARCHIVE_RESULT=(\{[^\n\r]*\})/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]!) as { usageBytes?: unknown };
    const value = parsed.usageBytes;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    return Math.floor(value);
  } catch {
    return null;
  }
}

export function randomSuffix(length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

export function jobSuffix(containerId: string): string {
  const cleaned = containerId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return `${cleaned.slice(-6) || 'unknown'}-${randomSuffix(3)}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function toLabelValue(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9_.-]/g, '-')
    .slice(0, 63)
    .replace(/^[-_.]+|[-_.]+$/g, '');
  return cleaned.length > 0 ? cleaned : 'x';
}

const ARCHIVABLE_CONTAINER_STATUSES = ['exited', 'failed'] as const;

export function isArchivableStatus(status: string): boolean {
  return (ARCHIVABLE_CONTAINER_STATUSES as readonly string[]).includes(status);
}

export function isStorageActiveStatus(status: string): boolean {
  return !isArchivableStatus(status);
}

export function isPermanentCallbackFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /HTTP 404\b/.test(message);
}

export const PVC_DELETE_WAIT_TIMEOUT_MS = 60_000;
export const PVC_DELETE_POLL_INTERVAL_MS = 500;

export interface PvcModuleLike {
  recreateStoragePvc(input: {
    storageId: string;
    tenantId?: string | null;
    workspaceId: string;
    sizeGi: number;
    storageClass?: string | null;
  }): Promise<StartStoragePrepareResult>;
}

export interface ArchiveModuleLike {
  maybeStartArchive(
    containerId: string,
    input?: { archiveId?: string; fileName?: string },
  ): Promise<{ started: boolean; archiveId?: string }>;
  executeArchive(containerId: string): Promise<void>;
  buildArchiveJobManifest(input: {
    jobName: string;
    containerId?: string | null;
    operationId?: string | null;
    archiveId: string;
    storagePvcName: string;
    archivePvcName: string;
    workspaceId: string;
    storageId: string;
    fileName: string;
  }): K8sJobManifest;
}

export interface OperationModuleLike {
  runStorageOperation(operationId: string): Promise<void>;
  repostStorageCallback(operation: StorageOperationEntity): Promise<boolean>;
}

export interface InspectorModuleLike {
  reconcileArchives(
    now?: number,
  ): Promise<{ retried: number; failed: number; recalled: number }>;
}

export interface StorageRuntimeState {
  archiveMutex: KeyedMutex;
  tasks: Set<Promise<void>>;
  runningArchiveContainers: Set<string>;
  runningOperations: Set<string>;
  cleanupInFlight: Map<string, Promise<void>>;
}

/**
 * 拆分后四个职责模块共享的依赖、运行时状态与通用基础设施。
 * 仅承载横切工具（spawn/drain、Job 等待、回调重试/去重、标签/路径），
 * 不包含业务状态机分支；各模块单向依赖本运行时，避免循环依赖。
 */
export class StorageRuntime {
  readonly deps: StorageServiceDeps;
  readonly state: StorageRuntimeState;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;

  pvc!: PvcModuleLike;
  archive!: ArchiveModuleLike;
  operations!: OperationModuleLike;
  inspector!: InspectorModuleLike;

  constructor(deps: StorageServiceDeps) {
    this.deps = deps;
    this.sleep = deps.sleep ?? defaultSleep;
    this.now = deps.now ?? (() => new Date());
    this.state = {
      archiveMutex: new KeyedMutex(),
      tasks: new Set<Promise<void>>(),
      runningArchiveContainers: new Set<string>(),
      runningOperations: new Set<string>(),
      cleanupInFlight: new Map<string, Promise<void>>(),
    };
  }

  get pollIntervalMs(): number {
    return this.deps.config.pollIntervalMs ?? DEFAULT_ARCHIVE_POLL_INTERVAL_MS;
  }

  get archiveRoot(): string {
    return this.deps.config.archiveRoot ?? DEFAULT_ARCHIVE_ROOT;
  }

  get sourceRoot(): string {
    return this.deps.config.sourceRoot ?? DEFAULT_SOURCE_ROOT;
  }

  archivePvcName(workspaceId: string): string {
    return this.deps.storageManager.archivePvcName(workspaceId);
  }

  archivePath(workspaceId: string, storageId: string, fileName: string): string {
    return `${this.archiveRoot}/${workspaceId}/${storageId}/${fileName}`;
  }

  archivePodSelector(containerId: string, archiveId: string): string {
    return `zag.cloud/container-id=${containerId},${ARCHIVE_ID_LABEL}=${toLabelValue(archiveId)},${ARCHIVE_LABEL_ROLE}=archive`;
  }

  usagePodSelector(containerId: string, storageId: string): string {
    return `zag.cloud/container-id=${containerId},${STORAGE_ID_LABEL}=${toLabelValue(storageId)},${ARCHIVE_LABEL_ROLE}=usage`;
  }

  cleanupPodSelector(): string {
    return `${ARCHIVE_LABEL_ROLE}=cleanup`;
  }

  storageOperationPodSelector(operationId: string, role: 'archive' | 'restore'): string {
    return `${STORAGE_OP_ID_LABEL}=${toLabelValue(operationId)},${ARCHIVE_LABEL_ROLE}=${role}`;
  }

  requireOperationRepo(): StorageOperationRepository {
    const repo = this.deps.operationRepo;
    if (!repo) throw new Error('storage operation ledger not configured');
    return repo;
  }

  async findInflightArchive(storageId: string): Promise<CloudContainerEntity | null> {
    return this.deps.repo.findInflightArchiveByStorageId(storageId);
  }

  async markArchiveCallbackDelivered(
    containerId: string,
    archiveId: string | null | undefined,
  ): Promise<boolean> {
    if (typeof archiveId !== 'string' || archiveId.trim().length === 0) return false;
    const updated = await this.deps.repo.markArchiveCallbackDelivered(
      containerId,
      archiveId,
      this.now(),
    );
    if (!updated) {
      this.deps.logger.warn(
        {
          component: 'cloud-storage',
          event: 'archive_callback_mark_failed',
          containerId,
          archiveId,
        },
        'failed to persist archive callback delivery',
      );
      return false;
    }
    return true;
  }

  async findInflightOperation(storageId: string): Promise<StorageOperationEntity | null> {
    if (!this.deps.operationRepo) return null;
    return this.deps.operationRepo.findInflight(storageId);
  }

  async isSourcePvcReleased(storageId: string): Promise<boolean> {
    return (await this.deps.storageManager.getStoragePvc(storageId)) === null;
  }

  async awaitCleanup(workspaceId: string): Promise<void> {
    const pending = this.state.cleanupInFlight.get(workspaceId);
    if (pending) await pending;
  }

  spawn(label: string, task: () => Promise<void>): void {
    const promise = (async () => {
      try {
        await task();
      } catch (err) {
        this.deps.logger.error(
          { component: 'cloud-storage', event: 'storage_task_failed', label, err },
          'storage task failed',
        );
      }
    })();
    this.state.tasks.add(promise);
    void promise.finally(() => this.state.tasks.delete(promise));
  }

  async drainArchiveTasks(timeoutMs = 30000): Promise<void> {
    if (this.state.tasks.size === 0) return;
    const pending = [...this.state.tasks];
    const timeout = new Promise<void>((resolve) => {
      const timer = setTimeout(() => resolve(), timeoutMs);
      timer.unref?.();
    });
    await Promise.race([Promise.allSettled(pending).then(() => undefined), timeout]);
  }

  async waitForJob(
    jobName: string,
    timeoutMessage = '归档超时',
  ): Promise<{ phase: 'succeeded' | 'failed'; message?: string }> {
    const deadline = Date.now() + this.deps.config.archiveTimeoutMs;
    for (;;) {
      const job = await this.deps.k8sClient.getJob(jobName);
      if (!job) {
        return { phase: 'failed', message: 'Job 已回收' };
      }
      if (job.phase === 'succeeded') return { phase: 'succeeded' };
      if (job.phase === 'failed') {
        return { phase: 'failed', message: job.message ?? 'Job 失败' };
      }
      if (Date.now() >= deadline) {
        return { phase: 'failed', message: timeoutMessage };
      }
      await this.sleep(this.pollIntervalMs);
    }
  }

  async deleteSourcePvcWithRetry(pvcName: string): Promise<boolean> {
    for (let attempt = 0; attempt < SOURCE_PVC_DELETE_ATTEMPTS; attempt += 1) {
      try {
        await this.deps.storageManager.deletePvcByName(pvcName);
        return true;
      } catch (err) {
        this.deps.logger.warn(
          {
            component: 'cloud-storage',
            event: 'source_pvc_delete_failed',
            pvcName,
            attempt: attempt + 1,
            err,
          },
          'source PVC delete failed, will retry',
        );
      }
    }
    return false;
  }

  async deleteJobBestEffort(jobName: string): Promise<void> {
    try {
      await this.deps.k8sClient.deleteJob(jobName);
    } catch (err) {
      this.deps.logger.warn(
        { component: 'cloud-storage', event: 'archive_job_delete_failed', jobName, err },
        'archive job delete failed',
      );
    }
  }

  async callbackArchive(payload: ArchiveCallbackPayload): Promise<boolean> {
    const client = this.deps.agentApiClient;
    if (!client) return false;
    try {
      await client.notifyStorageArchive(payload.storageId, payload);
      return true;
    } catch (err) {
      if (isPermanentCallbackFailure(err)) {
        this.deps.logger.warn(
          {
            component: 'cloud-storage',
            event: 'archive_callback_dropped',
            containerId: payload.containerId,
            archiveId: payload.archiveId,
            err,
          },
          'archive callback target no longer exists; stop retrying',
        );
        return true;
      }
      this.deps.logger.error(
        {
          component: 'cloud-storage',
          event: 'archive_callback_failed',
          containerId: payload.containerId,
          archiveId: payload.archiveId,
          err,
        },
        'archive callback failed',
      );
      return false;
    }
  }

  async callbackRestore(payload: RestoreCallbackPayload): Promise<boolean> {
    const client = this.deps.agentApiClient;
    if (!client) return false;
    try {
      await client.notifyStorageRestore(payload.storageId, payload);
      return true;
    } catch (err) {
      if (isPermanentCallbackFailure(err)) {
        this.deps.logger.warn(
          {
            component: 'cloud-storage',
            event: 'restore_callback_dropped',
            storageId: payload.storageId,
            operationId: payload.operationId,
            err,
          },
          'restore callback target no longer exists; stop retrying',
        );
        return true;
      }
      this.deps.logger.error(
        {
          component: 'cloud-storage',
          event: 'restore_callback_failed',
          storageId: payload.storageId,
          operationId: payload.operationId,
          err,
        },
        'restore callback failed',
      );
      return false;
    }
  }

  async callbackUsage(storageId: string, payload: UsageCallbackPayload): Promise<void> {
    const client = this.deps.agentApiClient;
    if (!client) return;
    try {
      await client.notifyStorageUsage(storageId, payload);
    } catch (err) {
      this.deps.logger.error(
        { component: 'cloud-storage', event: 'usage_callback_failed', storageId, err },
        'usage callback failed',
      );
    }
  }
}

export {
  STORAGE_APP_LABEL,
  STORAGE_APP_VALUE,
  ARCHIVE_APP_VALUE,
  STORAGE_ID_LABEL,
};
export type { CloudContainerEntity, ContainerRepository, K8sClient, K8sJobManifest, K8sVolume };
export type { ObservationLogger };
