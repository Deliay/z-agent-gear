import {
  type CleanupStorageInput,
  type PvcModuleLike,
  type StorageRuntime,
  type StartStorageInput,
  type StartStoragePrepareResult,
  StorageArchiveRunningError,
  StorageInUseError,
  OperationRunningError,
  isStorageActiveStatus,
  jobSuffix,
  toLabelValue,
  STORAGE_APP_LABEL,
  STORAGE_ID_LABEL,
  ARCHIVE_LABEL_ROLE,
  PVC_DELETE_POLL_INTERVAL_MS,
  PVC_DELETE_WAIT_TIMEOUT_MS,
} from './shared.js';
import type { K8sJobManifest } from '../k8s-client.js';

export class PvcManager implements PvcModuleLike {
  constructor(private readonly rt: StorageRuntime) {}

  async createStorage(input: {
    storageId: string;
    tenantId?: string | null;
    workspaceId?: string | null;
    sizeGi: number;
    storageClass?: string | null;
  }): Promise<{ storageId: string; pvcName: string; created: boolean }> {
    const result = await this.rt.deps.storageManager.ensureStoragePvc(input);
    return { storageId: input.storageId, pvcName: result.pvcName, created: result.created };
  }

  async getStorage(storageId: string): Promise<{
    storageId: string;
    pvcName: string;
    exists: boolean;
    capacity: string | null;
    phase: string | null;
    storageClassName: string | null;
  }> {
    const pvcName = this.rt.deps.storageManager.storagePvcName(storageId);
    const pvc = await this.rt.deps.storageManager.getStoragePvc(storageId);
    return {
      storageId,
      pvcName,
      exists: pvc !== null,
      capacity: pvc?.capacity ?? null,
      phase: pvc?.phase ?? null,
      storageClassName: pvc?.storageClassName ?? null,
    };
  }

  async hasActiveContainer(storageId: string): Promise<boolean> {
    const records = await this.rt.deps.repo.findAll();
    return records.some(
      (record) => record.storageId === storageId && isStorageActiveStatus(record.status),
    );
  }

  async deleteStorage(storageId: string): Promise<{ storageId: string; deleted: boolean }> {
    if (await this.hasActiveContainer(storageId)) {
      throw new StorageInUseError(storageId);
    }
    const inflight = await this.rt.findInflightArchive(storageId);
    if (inflight) {
      throw new StorageArchiveRunningError(inflight.storageArchiveId);
    }
    const inflightOperation = await this.rt.findInflightOperation(storageId);
    if (inflightOperation) {
      throw new OperationRunningError(storageId);
    }
    await this.rt.deps.storageManager.deleteStoragePvc(storageId);
    return { storageId, deleted: true };
  }

  async prepareForStart(
    input: StartStorageInput,
    tenantId?: string | null,
  ): Promise<StartStoragePrepareResult> {
    if (input.restore) {
      return this.recreateStoragePvc({
        storageId: input.id,
        tenantId: tenantId ?? null,
        workspaceId: input.workspaceId,
        sizeGi: input.sizeGi,
        storageClass: input.storageClass ?? null,
      });
    }
    return this.rt.deps.storageManager.ensureStoragePvc({
      storageId: input.id,
      tenantId: tenantId ?? null,
      workspaceId: input.workspaceId,
      sizeGi: input.sizeGi,
      storageClass: input.storageClass ?? null,
    });
  }

  async recreateStoragePvc(input: {
    storageId: string;
    tenantId?: string | null;
    workspaceId: string;
    sizeGi: number;
    storageClass?: string | null;
  }): Promise<StartStoragePrepareResult> {
    const existing = await this.rt.deps.storageManager.getStoragePvc(input.storageId);
    if (existing) {
      await this.rt.deps.storageManager.deletePvcByName(existing.name);
      const deadline = Date.now() + PVC_DELETE_WAIT_TIMEOUT_MS;
      for (;;) {
        const remaining = await this.rt.deps.storageManager.getStoragePvc(input.storageId);
        if (!remaining) break;
        if (Date.now() >= deadline) {
          throw new Error(`storage PVC ${existing.name} is still terminating`);
        }
        await this.rt.sleep(PVC_DELETE_POLL_INTERVAL_MS);
      }
    }
    return this.rt.deps.storageManager.ensureStoragePvc({
      storageId: input.storageId,
      tenantId: input.tenantId ?? null,
      workspaceId: input.workspaceId,
      sizeGi: input.sizeGi,
      storageClass: input.storageClass ?? null,
    });
  }

  async cleanup(input: CleanupStorageInput): Promise<{ accepted: boolean }> {
    const inflight = await this.rt.findInflightArchive(input.storageId);
    if (inflight) {
      throw new StorageArchiveRunningError(inflight.storageArchiveId);
    }
    const inflightOperation = await this.rt.findInflightOperation(input.storageId);
    if (inflightOperation) {
      throw new OperationRunningError(input.storageId);
    }
    await this.rt.state.archiveMutex.runExclusive(input.workspaceId, async () => {
      await this.rt.deps.storageManager.deleteStoragePvc(input.storageId);
      if (input.deleteArchive) {
        const jobName = await this.spawnCleanupJob(input.workspaceId, input.storageId);
        if (jobName) this.trackCleanupJob(input.workspaceId, jobName);
      }
    });
    return { accepted: true };
  }

  private trackCleanupJob(workspaceId: string, jobName: string): void {
    const previous = this.rt.state.cleanupInFlight.get(workspaceId);
    const task = (async () => {
      if (previous) await previous;
      try {
        await this.rt.waitForJob(jobName);
      } finally {
        await this.rt.deleteJobBestEffort(jobName);
      }
    })();
    this.rt.state.cleanupInFlight.set(workspaceId, task);
    void task.finally(() => {
      if (this.rt.state.cleanupInFlight.get(workspaceId) === task) {
        this.rt.state.cleanupInFlight.delete(workspaceId);
      }
    });
  }

  private async spawnCleanupJob(workspaceId: string, storageId: string): Promise<string | null> {
    try {
      const archivePvc = await this.rt.deps.storageManager.getArchivePvc(workspaceId);
      if (!archivePvc) return null;
      const jobName = `zag-cleanup-${jobSuffix(storageId)}`;
      const labels = {
        [STORAGE_APP_LABEL]: 'zag-cleanup',
        [STORAGE_ID_LABEL]: toLabelValue(storageId),
        'zag.cloud/workspace-id': toLabelValue(workspaceId),
        [ARCHIVE_LABEL_ROLE]: 'cleanup',
      };
      const manifest: K8sJobManifest = {
        apiVersion: 'batch/v1',
        kind: 'Job',
        metadata: {
          name: jobName,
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
                    { name: 'MODE', value: 'cleanup' },
                    { name: 'ARCHIVE_ROOT', value: this.rt.archiveRoot },
                    { name: 'WORKSPACE_ID', value: workspaceId },
                    { name: 'STORAGE_ID', value: storageId },
                  ],
                  resources: { limits: { cpu: '1', memory: '512Mi' } },
                  volumeMounts: [{ name: 'archive', mountPath: this.rt.archiveRoot }],
                },
              ],
              volumes: [
                {
                  name: 'archive',
                  persistentVolumeClaim: { claimName: archivePvc.name },
                },
              ],
            },
          },
        },
      };
      await this.rt.deps.k8sClient.createJob(manifest);
      return jobName;
    } catch (err) {
      this.rt.deps.logger.error(
        { component: 'cloud-storage', event: 'cleanup_job_failed', workspaceId, storageId, err },
        'cleanup job failed',
      );
      return null;
    }
  }
}
