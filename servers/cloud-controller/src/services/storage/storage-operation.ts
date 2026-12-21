import type {
  OperationModuleLike,
  StorageArchiveRequestInput,
  StorageRestoreRequestInput,
  StorageRuntime,
  StorageOperationEntity,
} from './shared.js';
import {
  StorageInUseError,
  StorageNotFoundError,
  randomSuffix,
  toLabelValue,
  ARCHIVE_LABEL_ROLE,
  STORAGE_APP_LABEL,
  STORAGE_ID_LABEL,
  STORAGE_OP_ID_LABEL,
} from './shared.js';
import type { K8sJobManifest, K8sVolume } from '../k8s-client.js';
import { parseUsageBytes } from './shared.js';

export class StorageOperationManager implements OperationModuleLike {
  constructor(private readonly rt: StorageRuntime) {}

  async startStorageArchive(
    storageId: string,
    input: StorageArchiveRequestInput,
  ): Promise<{ accepted: boolean; operationId: string }> {
    const repo = this.rt.requireOperationRepo();
    const existing = await repo.findById(input.operationId, storageId);
    if (existing) return { accepted: true, operationId: existing.id };
    if (!(await this.rt.deps.storageManager.getStoragePvc(storageId))) {
      throw new StorageNotFoundError(storageId);
    }
    if (await this.hasActiveContainer(storageId)) {
      throw new StorageInUseError(storageId);
    }
    const { created, operation } = await repo.create({
      operationId: input.operationId,
      storageId,
      workspaceId: input.workspaceId,
      tenantId: input.tenantId ?? null,
      type: 'archive',
      archiveId: input.archiveId,
      fileName: input.fileName,
      startedAt: this.rt.now(),
    });
    if (created) {
      this.rt.spawn('storage-archive', () => this.runStorageOperation(operation.id));
    }
    return { accepted: true, operationId: operation.id };
  }

  async startStorageRestore(
    storageId: string,
    input: StorageRestoreRequestInput,
  ): Promise<{ accepted: boolean; operationId: string }> {
    const repo = this.rt.requireOperationRepo();
    if (await this.hasActiveContainer(storageId)) {
      throw new StorageInUseError(storageId);
    }
    const { created, operation } = await repo.create({
      operationId: input.operationId,
      storageId,
      workspaceId: input.workspaceId,
      tenantId: input.tenantId ?? null,
      type: 'restore',
      archivePath: input.archivePath,
      sizeGi: input.sizeGi,
      storageClass: input.storageClass ?? null,
      startedAt: this.rt.now(),
    });
    if (created) {
      this.rt.spawn('storage-restore', () => this.runStorageOperation(operation.id));
    }
    return { accepted: true, operationId: operation.id };
  }

  private async hasActiveContainer(storageId: string): Promise<boolean> {
    const records = await this.rt.deps.repo.findAll();
    return records.some(
      (record) =>
        record.storageId === storageId &&
        !(record.status === 'exited' || record.status === 'failed'),
    );
  }

  async getOperation(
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
    const repo = this.rt.requireOperationRepo();
    const operation = await repo.findById(operationId, storageId);
    if (!operation) return null;
    return {
      operationId: operation.id,
      type: operation.type,
      status: operation.status,
      usageBytes: operation.usageBytes,
      startedAt: operation.startedAt.toISOString(),
      finishedAt: operation.finishedAt?.toISOString() ?? null,
      failureReason: operation.failureReason,
    };
  }

  async runStorageOperation(operationId: string): Promise<void> {
    if (this.rt.state.runningOperations.has(operationId)) return;
    this.rt.state.runningOperations.add(operationId);
    try {
      const repo = this.rt.requireOperationRepo();
      const operation = await repo.findById(operationId);
      if (!operation || (operation.status !== 'pending' && operation.status !== 'running')) return;
      await this.rt.awaitCleanup(operation.workspaceId);
      await this.rt.state.archiveMutex.runExclusive(operation.workspaceId, () =>
        operation.type === 'archive'
          ? this.executeStorageArchive(operationId)
          : this.executeStorageRestore(operationId),
      );
    } finally {
      this.rt.state.runningOperations.delete(operationId);
    }
  }

  private async executeStorageArchive(operationId: string): Promise<void> {
    const repo = this.rt.requireOperationRepo();
    const operation = await repo.findById(operationId);
    if (!operation || operation.status === 'succeeded' || operation.status === 'failed') return;
    const running =
      operation.status === 'pending' ? await repo.markRunning(operationId) : operation;
    if (!running) return;
    const archiveId = running.archiveId;
    const fileName = running.fileName;
    if (!archiveId || !fileName) {
      await this.finishStorageOperationFailure(operationId, '归档参数缺失', null);
      return;
    }
    const path = this.rt.archivePath(running.workspaceId, running.storageId, fileName);
    let jobName: string | null = null;
    await this.rt.callbackArchive({
      archiveId,
      storageId: running.storageId,
      cloudHostId: null,
      containerId: null,
      cloudHostName: null,
      fileName,
      path,
      status: 'RUNNING',
      usageBytes: null,
      startedAt: running.startedAt.toISOString(),
      finishedAt: null,
      failureReason: null,
      operationId,
    });
    try {
      await this.rt.deps.storageManager.ensureArchivePvc(running.workspaceId, running.tenantId);
      jobName = `zag-archive-${running.storageId.slice(0, 8)}-${randomSuffix(4)}`;
      await this.rt.deps.k8sClient.createJob(
        this.rt.archive.buildArchiveJobManifest({
          jobName,
          operationId,
          archiveId,
          storagePvcName: this.rt.deps.storageManager.storagePvcName(running.storageId),
          archivePvcName: this.rt.archivePvcName(running.workspaceId),
          workspaceId: running.workspaceId,
          storageId: running.storageId,
          fileName,
        }),
      );
      const outcome = await this.rt.waitForJob(jobName);
      if (outcome.phase !== 'succeeded') {
        await this.finishStorageOperationFailure(
          operationId,
          outcome.message ?? '归档失败',
          jobName,
        );
        return;
      }
      const log = await this.rt.deps.k8sClient.readPodLogs(
        this.rt.storageOperationPodSelector(operationId, 'archive'),
      );
      const usageBytes = parseUsageBytes(log);
      if (usageBytes === null) {
        await this.finishStorageOperationFailure(operationId, '用量标记行缺失', jobName);
        return;
      }
      const current = await repo.findById(operationId);
      if (current?.status !== 'running') {
        if (jobName) await this.rt.deleteJobBestEffort(jobName);
        return;
      }
      const finishedAt = this.rt.now();
      const succeeded = await repo.markSucceeded(operationId, { usageBytes, finishedAt });
      if (!succeeded) {
        if (jobName) await this.rt.deleteJobBestEffort(jobName);
        return;
      }
      const sourcePvcReleased = await this.rt.deleteSourcePvcWithRetry(
        this.rt.deps.storageManager.storagePvcName(running.storageId),
      );
      const delivered = await this.rt.callbackArchive({
        archiveId,
        storageId: running.storageId,
        cloudHostId: null,
        containerId: null,
        cloudHostName: null,
        fileName,
        path,
        status: 'SUCCEEDED',
        usageBytes,
        startedAt: running.startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        failureReason: null,
        sourcePvcReleased,
        operationId,
      });
      if (delivered) await repo.markCallbackDelivered(operationId);
      this.rt.deps.logger.info(
        {
          component: 'cloud-storage',
          event: 'storage_archive_succeeded',
          storageId: running.storageId,
          operationId,
          archiveId,
          usageBytes,
          sourcePvcReleased,
        },
        'storage-level archive succeeded',
      );
      if (jobName) await this.rt.deleteJobBestEffort(jobName);
    } catch (err) {
      await this.finishStorageOperationFailure(
        operationId,
        err instanceof Error ? err.message : String(err),
        jobName,
      );
    }
  }

  private async executeStorageRestore(operationId: string): Promise<void> {
    const repo = this.rt.requireOperationRepo();
    const operation = await repo.findById(operationId);
    if (!operation || operation.status === 'succeeded' || operation.status === 'failed') return;
    const running =
      operation.status === 'pending' ? await repo.markRunning(operationId) : operation;
    if (!running) return;
    if (!running.archivePath || !running.sizeGi) {
      await this.finishStorageOperationFailure(operationId, '复原参数缺失', null);
      return;
    }
    let jobName: string | null = null;
    await this.rt.callbackRestore({
      operationId,
      storageId: running.storageId,
      status: 'RUNNING',
      usageBytes: null,
      startedAt: running.startedAt.toISOString(),
      finishedAt: null,
      failureReason: null,
    });
    try {
      await this.rt.pvc.recreateStoragePvc({
        storageId: running.storageId,
        tenantId: running.tenantId,
        workspaceId: running.workspaceId,
        sizeGi: running.sizeGi,
        storageClass: running.storageClass,
      });
      const archivePvc = await this.rt.deps.storageManager.getArchivePvc(running.workspaceId);
      if (!archivePvc) throw new Error('archive PVC not found');
      jobName = `zag-restore-${running.storageId.slice(0, 8)}-${randomSuffix(4)}`;
      await this.rt.deps.k8sClient.createJob(
        this.buildRestoreJobManifest({
          jobName,
          operationId,
          storageId: running.storageId,
          archivePvcName: archivePvc.name,
          targetPvcName: this.rt.deps.storageManager.storagePvcName(running.storageId),
          archivePath: running.archivePath,
          workspaceId: running.workspaceId,
        }),
      );
      const outcome = await this.rt.waitForJob(jobName, '复原超时');
      if (outcome.phase !== 'succeeded') {
        await this.finishStorageOperationFailure(
          operationId,
          outcome.message ?? '复原失败',
          jobName,
        );
        return;
      }
      const log = await this.rt.deps.k8sClient.readPodLogs(
        this.rt.storageOperationPodSelector(operationId, 'restore'),
      );
      if (!/^ZAG_RESTORE_DONE\s*$/m.test(log)) {
        await this.finishStorageOperationFailure(operationId, '复原完成标记行缺失', jobName);
        return;
      }
      const finishedAt = this.rt.now();
      const succeeded = await repo.markSucceeded(operationId, { finishedAt });
      if (!succeeded) {
        if (jobName) await this.rt.deleteJobBestEffort(jobName);
        return;
      }
      const delivered = await this.rt.callbackRestore({
        operationId,
        storageId: running.storageId,
        status: 'SUCCEEDED',
        usageBytes: null,
        startedAt: running.startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        failureReason: null,
      });
      if (delivered) await repo.markCallbackDelivered(operationId);
      this.rt.deps.logger.info(
        {
          component: 'cloud-storage',
          event: 'storage_restore_succeeded',
          storageId: running.storageId,
          operationId,
        },
        'storage-level restore succeeded',
      );
      if (jobName) await this.rt.deleteJobBestEffort(jobName);
    } catch (err) {
      await this.finishStorageOperationFailure(
        operationId,
        err instanceof Error ? err.message : String(err),
        jobName,
      );
    }
  }

  private async finishStorageOperationFailure(
    operationId: string,
    failureReason: string,
    jobName: string | null,
  ): Promise<void> {
    const repo = this.rt.requireOperationRepo();
    const finishedAt = this.rt.now();
    const failed = await repo.markFailed(operationId, { failureReason, finishedAt });
    if (failed) {
      const delivered =
        failed.type === 'archive'
          ? await this.rt.callbackArchive({
              archiveId: failed.archiveId ?? '',
              storageId: failed.storageId,
              cloudHostId: null,
              containerId: null,
              cloudHostName: null,
              fileName: failed.fileName ?? '',
              path:
                failed.fileName != null
                  ? this.rt.archivePath(failed.workspaceId, failed.storageId, failed.fileName)
                  : '',
              status: 'FAILED',
              usageBytes: null,
              startedAt: failed.startedAt.toISOString(),
              finishedAt: finishedAt.toISOString(),
              failureReason,
              operationId,
            })
          : await this.rt.callbackRestore({
              operationId,
              storageId: failed.storageId,
              status: 'FAILED',
              usageBytes: null,
              startedAt: failed.startedAt.toISOString(),
              finishedAt: finishedAt.toISOString(),
              failureReason,
            });
      if (delivered) await repo.markCallbackDelivered(operationId);
      this.rt.deps.logger.error(
        {
          component: 'cloud-storage',
          event: 'storage_operation_failed',
          storageId: failed.storageId,
          operationId,
          type: failed.type,
          failureReason,
        },
        'storage-level operation failed',
      );
    }
    if (jobName) await this.rt.deleteJobBestEffort(jobName);
  }

  async repostStorageCallback(operation: StorageOperationEntity): Promise<boolean> {
    if (operation.type === 'archive') {
      return this.rt.callbackArchive({
        archiveId: operation.archiveId ?? '',
        storageId: operation.storageId,
        cloudHostId: null,
        containerId: null,
        cloudHostName: null,
        fileName: operation.fileName ?? '',
        path: operation.fileName
          ? this.rt.archivePath(operation.workspaceId, operation.storageId, operation.fileName)
          : '',
        status: operation.status === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
        usageBytes: operation.usageBytes,
        startedAt: operation.startedAt.toISOString(),
        finishedAt: operation.finishedAt?.toISOString() ?? null,
        failureReason: operation.failureReason,
        sourcePvcReleased:
          operation.status === 'succeeded'
            ? await this.rt.isSourcePvcReleased(operation.storageId)
            : undefined,
        operationId: operation.id,
      });
    }
    return this.rt.callbackRestore({
      operationId: operation.id,
      storageId: operation.storageId,
      status: operation.status === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
      usageBytes: operation.usageBytes,
      startedAt: operation.startedAt.toISOString(),
      finishedAt: operation.finishedAt?.toISOString() ?? null,
      failureReason: operation.failureReason,
    });
  }

  private buildRestoreJobManifest(input: {
    jobName: string;
    operationId: string;
    storageId: string;
    archivePvcName: string;
    targetPvcName: string;
    archivePath: string;
    workspaceId: string;
  }): K8sJobManifest {
    const labels = {
      [STORAGE_APP_LABEL]: 'zag-restore',
      [STORAGE_ID_LABEL]: toLabelValue(input.storageId),
      'zag.cloud/workspace-id': toLabelValue(input.workspaceId),
      [STORAGE_OP_ID_LABEL]: toLabelValue(input.operationId),
      [ARCHIVE_LABEL_ROLE]: 'restore',
    };
    const volumes: K8sVolume[] = [
      {
        name: 'archive',
        persistentVolumeClaim: { claimName: input.archivePvcName, readOnly: true },
      },
      { name: 'target', persistentVolumeClaim: { claimName: input.targetPvcName } },
    ];
    return {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name: input.jobName,
        namespace: this.rt.deps.config.namespace,
        labels,
      },
      spec: {
        backoffLimit: 0,
        ttlSecondsAfterFinished: 600,
        template: {
          metadata: { labels },
          spec: {
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            containers: [
              {
                name: 'archiver',
                image: this.rt.deps.config.archiverImage,
                command: ['/usr/local/bin/archiver-entrypoint.sh'],
                env: [
                  { name: 'MODE', value: 'restore' },
                  { name: 'RESTORE_FILE', value: input.archivePath },
                  { name: 'TARGET_DIR', value: '/target' },
                  { name: 'ARCHIVE_ROOT', value: this.rt.archiveRoot },
                  { name: 'WORKSPACE_ID', value: input.workspaceId },
                  { name: 'STORAGE_ID', value: input.storageId },
                ],
                resources: { limits: { cpu: '2', memory: '2Gi' } },
                volumeMounts: [
                  { name: 'archive', mountPath: this.rt.archiveRoot, readOnly: true },
                  { name: 'target', mountPath: '/target' },
                ],
              },
            ],
            volumes,
          },
        },
      },
    };
  }
}
