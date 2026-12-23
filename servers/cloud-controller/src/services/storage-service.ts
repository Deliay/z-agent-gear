/**
 * 云存储编排门面（契约 A.2.7 ~ A.2.9）：保留原类名/构造/公开方法与导出符号；
 * 内部委托 `storage/shared.ts`（运行时状态与通用工具）及
 * `pvc-manager.ts` / `container-archive.ts` / `storage-operation.ts` / `inspector.ts`。
 */
import {
  StorageRuntime,
  buildArchiveFileName,
  sanitizeArchiveName,
  StoragePvcConflictError,
  InvalidOperationIdError,
  OperationRunningError,
  StorageContainerNotFoundError,
  StorageNotFoundError,
  StorageInUseError,
  StorageArchiveRunningError,
  ContainerActiveError,
  NoStorageError,
  ContainerNotActiveError,
  DEFAULT_ARCHIVE_ROOT,
  DEFAULT_SOURCE_ROOT,
  DEFAULT_ARCHIVE_POLL_INTERVAL_MS,
  SOURCE_PVC_DELETE_ATTEMPTS,
  ARCHIVE_RECONCILE_BATCH_SIZE,
  ARCHIVE_RESULT_PREFIX,
  ARCHIVE_LABEL_ROLE,
  ARCHIVE_ID_LABEL,
  STORAGE_OP_ID_LABEL,
  parseUsageBytes,
  toLabelValue,
  STORAGE_APP_VALUE,
  type ArchiveCallbackPayload,
  type RestoreCallbackPayload,
  type UsageCallbackPayload,
  type StorageCallbackClient,
  type StorageServiceConfig,
  type StorageServiceDeps,
  type StartStorageInput,
  type StartStoragePrepareResult,
  type CleanupStorageInput,
  type StorageArchiveRequestInput,
  type StorageRestoreRequestInput,
  type RefreshUsageResult,
} from './storage/shared.js';
import { PvcManager } from './storage/pvc-manager.js';
import { ContainerArchiveManager } from './storage/container-archive.js';
import { StorageOperationManager } from './storage/storage-operation.js';
import { StorageInspector } from './storage/inspector.js';
import type { ObservationLogger } from '../observability/logger.js';
import type { K8sClient } from './k8s-client.js';
import type { ContainerRepository } from '../repositories/container-repository.js';
import type { K8sStorageManager } from './k8s-storage-manager.js';
import type { StorageOperationRepository } from '../repositories/storage-operation-repository.js';

export {
  buildArchiveFileName,
  sanitizeArchiveName,
  StoragePvcConflictError,
  InvalidOperationIdError,
  OperationRunningError,
  StorageContainerNotFoundError,
  StorageNotFoundError,
  StorageInUseError,
  StorageArchiveRunningError,
  ContainerActiveError,
  NoStorageError,
  ContainerNotActiveError,
  DEFAULT_ARCHIVE_ROOT,
  DEFAULT_SOURCE_ROOT,
  DEFAULT_ARCHIVE_POLL_INTERVAL_MS,
  SOURCE_PVC_DELETE_ATTEMPTS,
  ARCHIVE_RECONCILE_BATCH_SIZE,
  ARCHIVE_RESULT_PREFIX,
  ARCHIVE_LABEL_ROLE,
  ARCHIVE_ID_LABEL,
  STORAGE_OP_ID_LABEL,
  parseUsageBytes,
  toLabelValue,
  STORAGE_APP_VALUE,
};
export type {
  ArchiveCallbackPayload,
  RestoreCallbackPayload,
  UsageCallbackPayload,
  StorageCallbackClient,
  StorageServiceConfig,
  StorageServiceDeps,
  StartStorageInput,
  StartStoragePrepareResult,
  CleanupStorageInput,
  StorageArchiveRequestInput,
  StorageRestoreRequestInput,
  RefreshUsageResult,
};

export class StorageService {
  private readonly rt: StorageRuntime;
  private readonly pvc: PvcManager;
  private readonly archive: ContainerArchiveManager;
  private readonly operations: StorageOperationManager;
  private readonly inspector: StorageInspector;

  constructor(deps: StorageServiceDeps) {
    this.rt = new StorageRuntime(deps);
    this.pvc = new PvcManager(this.rt);
    this.archive = new ContainerArchiveManager(this.rt);
    this.operations = new StorageOperationManager(this.rt);
    this.inspector = new StorageInspector(this.rt);
    this.rt.pvc = this.pvc;
    this.rt.archive = this.archive;
    this.rt.operations = this.operations;
    this.rt.inspector = this.inspector;
  }

  get storageManager(): K8sStorageManager {
    return this.rt.deps.storageManager;
  }

  archivePvcName(workspaceId: string): string {
    return this.rt.archivePvcName(workspaceId);
  }

  archivePath(workspaceId: string, storageId: string, fileName: string): string {
    return this.rt.archivePath(workspaceId, storageId, fileName);
  }

  createStorage(input: {
    storageId: string;
    tenantId?: string | null;
    workspaceId?: string | null;
    sizeGi: number;
    storageClass?: string | null;
  }): Promise<{ storageId: string; pvcName: string; created: boolean }> {
    return this.pvc.createStorage(input);
  }

  getStorage(storageId: string): Promise<{
    storageId: string;
    pvcName: string;
    exists: boolean;
    capacity: string | null;
    phase: string | null;
    storageClassName: string | null;
  }> {
    return this.pvc.getStorage(storageId);
  }

  hasActiveContainer(storageId: string): Promise<boolean> {
    return this.pvc.hasActiveContainer(storageId);
  }

  deleteStorage(storageId: string): Promise<{ storageId: string; deleted: boolean }> {
    return this.pvc.deleteStorage(storageId);
  }

  prepareForStart(
    input: StartStorageInput,
    tenantId?: string | null,
  ): Promise<StartStoragePrepareResult> {
    return this.pvc.prepareForStart(input, tenantId);
  }

  recreateStoragePvc(input: {
    storageId: string;
    tenantId?: string | null;
    workspaceId: string;
    sizeGi: number;
    storageClass?: string | null;
  }): Promise<StartStoragePrepareResult> {
    return this.pvc.recreateStoragePvc(input);
  }

  startArchive(
    containerId: string,
    input: { archiveId: string; fileName: string },
  ): Promise<{ accepted: boolean; archiveId: string }> {
    return this.archive.startArchive(containerId, input);
  }

  maybeStartArchive(
    containerId: string,
    input?: { archiveId?: string; fileName?: string },
  ): Promise<{ started: boolean; archiveId?: string }> {
    return this.archive.maybeStartArchive(containerId, input);
  }

  refreshUsage(storageId: string, containerId: string): Promise<RefreshUsageResult> {
    return this.archive.refreshUsage(storageId, containerId);
  }

  startStorageArchive(
    storageId: string,
    input: StorageArchiveRequestInput,
  ): Promise<{ accepted: boolean; operationId: string }> {
    return this.operations.startStorageArchive(storageId, input);
  }

  startStorageRestore(
    storageId: string,
    input: StorageRestoreRequestInput,
  ): Promise<{ accepted: boolean; operationId: string }> {
    return this.operations.startStorageRestore(storageId, input);
  }

  getOperation(
    storageId: string,
    operationId: string,
  ): Promise<{
    operationId: string;
    type: string;
    status: string;
    usageBytes: number | null;
    startedAt: string | null;
    finishedAt: string | null;
    failureReason: string | null;
  } | null> {
    return this.operations.getOperation(storageId, operationId);
  }

  reconcileStorageOperations(
    now?: number,
  ): Promise<{ retried: number; failed: number; recalled: number }> {
    return this.inspector.reconcileStorageOperations(now);
  }

  cleanup(input: CleanupStorageInput): Promise<{ accepted: boolean }> {
    return this.pvc.cleanup(input);
  }

  reconcileArchives(
    now?: number,
  ): Promise<{ retried: number; failed: number; recalled: number }> {
    return this.inspector.reconcileArchives(now);
  }

  drainArchiveTasks(timeoutMs = 30000): Promise<void> {
    return this.rt.drainArchiveTasks(timeoutMs);
  }

  get archiveJobScript(): string {
    return buildArchiveScript();
  }

  podSelector(containerId: string, archiveId: string): string {
    return this.rt.archivePodSelector(containerId, archiveId);
  }

  usageJobSelector(containerId: string, storageId: string): string {
    return this.rt.usagePodSelector(containerId, storageId);
  }

  cleanupSelector(): string {
    return this.rt.cleanupPodSelector();
  }

  buildFileName(hostName: string | null | undefined, at: Date = this.rt.now()): string {
    return buildArchiveFileName(hostName, at);
  }

  isSourcePvcReleased(storageId: string): Promise<boolean> {
    return this.rt.isSourcePvcReleased(storageId);
  }
}

/** 归档脚本（镜像 entrypoint MODE=archive 的口径说明；Job 实际执行镜像入口）。 */
export function buildArchiveScript(): string {
  return [
    'set -euo pipefail',
    'dir="$ARCHIVE_ROOT/$WORKSPACE_ID/$STORAGE_ID"',
    'mkdir -p "$dir"',
    'rm -f "$dir"/*.tmp',
    'tmp="$dir/$ARCHIVE_FILE.tmp"',
    'final="$dir/$ARCHIVE_FILE"',
    'if command -v pbzip2 >/dev/null 2>&1; then',
    '  tar -cf - -C "$SOURCE_DIR" . | pbzip2 -9 > "$tmp"',
    'else',
    '  tar -cf - -C "$SOURCE_DIR" . | bzip2 -9 > "$tmp"',
    'fi',
    'usage=$(du -sb "$SOURCE_DIR" | cut -f1)',
    'rm -f "$dir"/*.tar.gz2',
    'mv "$tmp" "$final"',
    'echo "ZAG_ARCHIVE_RESULT={\\"usageBytes\\":$usage}"',
  ].join('\n');
}
