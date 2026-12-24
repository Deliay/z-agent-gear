import type { ArchiveModuleLike, StorageRuntime } from './shared.js';
import {
  ContainerActiveError,
  ContainerNotActiveError,
  NoStorageError,
  StorageArchiveRunningError,
  StorageContainerNotFoundError,
  buildArchiveFileName,
  isArchivableStatus,
  parseUsageBytes,
  randomSuffix,
  toLabelValue,
  ARCHIVE_LABEL_ROLE,
  ARCHIVE_APP_VALUE,
  ARCHIVE_ID_LABEL,
  STORAGE_APP_LABEL,
  STORAGE_ID_LABEL,
} from './shared.js';
import type { K8sContainer, K8sJobManifest, K8sVolume } from '../k8s-client.js';
import type { RefreshUsageResult } from './shared.js';

export class ContainerArchiveManager implements ArchiveModuleLike {
  constructor(private readonly rt: StorageRuntime) {}

  async startArchive(
    containerId: string,
    input: { archiveId: string; fileName: string },
  ): Promise<{ accepted: boolean; archiveId: string }> {
    const container = await this.rt.deps.repo.findById(containerId);
    if (!container) throw new StorageContainerNotFoundError(containerId);
    if (!container.storageId || !container.storagePvcName) throw new NoStorageError();
    if (!isArchivableStatus(container.status)) throw new ContainerActiveError(containerId);

    const status = container.storageArchiveStatus;
    if (status === 'pending' || status === 'running') {
      throw new StorageArchiveRunningError(container.storageArchiveId);
    }

    const startedAt = this.rt.now();
    const updated = await this.rt.deps.repo.update(
      containerId,
      {
        storageArchiveStatus: 'pending',
        storageArchiveId: input.archiveId,
        storageArchiveFileName: input.fileName,
        storageArchiveStartedAt: startedAt,
        storageArchiveFinishedAt: null,
        storageArchiveFailure: null,
        storageArchiveUsageBytes: null,
        storageArchiveCallbackDeliveredAt: null,
      },
      { matchFields: { storageArchiveStatus: status } },
    );
    if (!updated) {
      const current = await this.rt.deps.repo.findById(containerId);
      if (
        current?.storageArchiveStatus === 'pending' ||
        current?.storageArchiveStatus === 'running'
      ) {
        throw new StorageArchiveRunningError(current.storageArchiveId);
      }
      throw new StorageArchiveRunningError(null);
    }

    this.rt.spawn('archive', () => this.runArchive(containerId));
    return { accepted: true, archiveId: input.archiveId };
  }

  async maybeStartArchive(
    containerId: string,
    input?: { archiveId?: string; fileName?: string },
  ): Promise<{ started: boolean; archiveId?: string }> {
    const container = await this.rt.deps.repo.findById(containerId);
    if (!container || !container.storageId || !container.storagePvcName) {
      return { started: false };
    }
    if (container.storageArchiveSkipped === true) return { started: false };
    if (container.connectedAt === null) return { started: false };
    if (
      container.storageArchiveStatus !== null &&
      container.storageArchiveStatus !== 'failed'
    ) {
      return { started: false };
    }
    const archiveId = input?.archiveId ?? container.storageArchiveId ?? randomSuffix(16);
    const fileName =
      input?.fileName ??
      container.storageArchiveFileName ??
      buildArchiveFileName(
        container.hostName ?? container.hostId ?? 'cloud-host',
        this.rt.now(),
      );
    const startedAt = this.rt.now();

    let updated =
      container.storageArchiveStatus === null
        ? await this.rt.deps.repo.update(
            containerId,
            {
              storageArchiveStatus: 'pending',
              storageArchiveId: archiveId,
              storageArchiveFileName: fileName,
              storageArchiveStartedAt: startedAt,
              storageArchiveFinishedAt: null,
              storageArchiveFailure: null,
              storageArchiveUsageBytes: null,
              storageArchiveCallbackDeliveredAt: null,
            },
            { requireNullFields: ['storageArchiveStatus'] },
          )
        : null;
    if (!updated && container.storageArchiveStatus === 'failed') {
      updated = await this.rt.deps.repo.update(
        containerId,
        {
          storageArchiveStatus: 'pending',
          storageArchiveId: archiveId,
          storageArchiveFileName: fileName,
          storageArchiveStartedAt: startedAt,
          storageArchiveFinishedAt: null,
          storageArchiveFailure: null,
          storageArchiveUsageBytes: null,
          storageArchiveCallbackDeliveredAt: null,
        },
        { matchFields: { storageArchiveStatus: 'failed' } },
      );
    }
    if (!updated) return { started: false };

    this.rt.spawn('archive', () => this.runArchive(containerId));
    return { started: true, archiveId };
  }

  private async runArchive(containerId: string): Promise<void> {
    if (this.rt.state.runningArchiveContainers.has(containerId)) return;
    const container = await this.rt.deps.repo.findById(containerId);
    if (!container) return;
    const workspaceId = container.storageWorkspaceId ?? 'unknown';
    this.rt.state.runningArchiveContainers.add(containerId);
    try {
      await this.rt.awaitCleanup(workspaceId);
      await this.rt.state.archiveMutex.runExclusive(workspaceId, () =>
        this.executeArchive(containerId),
      );
    } finally {
      this.rt.state.runningArchiveContainers.delete(containerId);
    }
  }

  async executeArchive(containerId: string): Promise<void> {
    const container = await this.rt.deps.repo.findById(containerId);
    if (!container || container.storageArchiveStatus !== 'pending') return;
    const archiveId = container.storageArchiveId;
    const fileName = container.storageArchiveFileName;
    const workspaceId = container.storageWorkspaceId;
    const storageId = container.storageId;
    if (!archiveId || !fileName || !workspaceId || !storageId || !container.storagePvcName) {
      await this.finishArchiveFailure(containerId, archiveId, '归档参数缺失', null, 'pending');
      return;
    }

    const running = await this.rt.deps.repo.update(
      containerId,
      { storageArchiveStatus: 'running' },
      { matchFields: { storageArchiveStatus: 'pending', storageArchiveId: archiveId } },
    );
    if (!running) return;

    const startedAt = this.rt.now();
    await this.rt.callbackArchive({
      archiveId,
      storageId,
      cloudHostId: container.hostId,
      containerId,
      cloudHostName: container.hostName,
      fileName,
      path: this.rt.archivePath(workspaceId, storageId, fileName),
      status: 'RUNNING',
      usageBytes: null,
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      failureReason: null,
    });

    let jobName: string | null = null;
    try {
      await this.rt.deps.storageManager.ensureArchivePvc(workspaceId, container.tenantId);
      jobName = this.archiveJobName(containerId);
      await this.rt.deps.k8sClient.createJob(
        this.buildArchiveJobManifest({
          jobName,
          containerId,
          archiveId,
          storagePvcName: container.storagePvcName,
          archivePvcName: this.rt.archivePvcName(workspaceId),
          workspaceId,
          storageId,
          fileName,
        }),
      );

      const outcome = await this.rt.waitForJob(jobName);
      if (outcome.phase !== 'succeeded') {
        await this.finishArchiveFailure(
          containerId,
          archiveId,
          outcome.message ?? '归档失败',
          jobName,
        );
        return;
      }

      const log = await this.rt.deps.k8sClient.readPodLogs(
        this.rt.archivePodSelector(containerId, archiveId),
      );
      const usageBytes = parseUsageBytes(log);
      if (usageBytes === null) {
        await this.finishArchiveFailure(containerId, archiveId, '用量标记行缺失', jobName);
        return;
      }

      const stillRunning = await this.rt.deps.repo.findById(containerId);
      if (
        stillRunning?.storageArchiveStatus !== 'running' ||
        stillRunning.storageArchiveId !== archiveId
      ) {
        if (jobName) await this.rt.deleteJobBestEffort(jobName);
        return;
      }

      const finishedAt = this.rt.now();
      const updated = await this.rt.deps.repo.update(
        containerId,
        {
          storageArchiveStatus: 'succeeded',
          storageArchiveUsageBytes: usageBytes,
          storageArchiveFinishedAt: finishedAt,
          storageArchiveFailure: null,
        },
        { matchFields: { storageArchiveStatus: 'running', storageArchiveId: archiveId } },
      );
      if (!updated) return;
      const sourcePvcReleased = await this.rt.deleteSourcePvcWithRetry(container.storagePvcName);
      const delivered = await this.rt.callbackArchive({
        archiveId,
        storageId,
        cloudHostId: container.hostId,
        containerId,
        cloudHostName: container.hostName,
        fileName,
        path: this.rt.archivePath(workspaceId, storageId, fileName),
        status: 'SUCCEEDED',
        usageBytes,
        startedAt: (updated.storageArchiveStartedAt ?? startedAt).toISOString(),
        finishedAt: finishedAt.toISOString(),
        failureReason: null,
        sourcePvcReleased,
      });
      if (delivered) await this.rt.markArchiveCallbackDelivered(containerId, archiveId);
      this.rt.deps.logger.info(
        {
          component: 'cloud-storage',
          event: 'archive_succeeded',
          containerId,
          archiveId,
          storageId,
          usageBytes,
          sourcePvcReleased,
        },
        'storage archive succeeded',
      );
      if (jobName) await this.rt.deleteJobBestEffort(jobName);
    } catch (err) {
      await this.finishArchiveFailure(
        containerId,
        archiveId,
        err instanceof Error ? err.message : String(err),
        jobName,
      );
    }
  }

  private async finishArchiveFailure(
    containerId: string,
    archiveId: string | null,
    failureReason: string,
    jobName: string | null,
    fromStatus: 'pending' | 'running' = 'running',
  ): Promise<void> {
    const finishedAt = this.rt.now();
    const updated = await this.rt.deps.repo.update(
      containerId,
      {
        storageArchiveStatus: 'failed',
        storageArchiveFailure: failureReason,
        storageArchiveFinishedAt: finishedAt,
      },
      archiveId
        ? { matchFields: { storageArchiveStatus: fromStatus, storageArchiveId: archiveId } }
        : { matchFields: { storageArchiveStatus: fromStatus } },
    );
    if (updated) {
      const delivered = await this.rt.callbackArchive({
        archiveId: archiveId ?? '',
        storageId: updated.storageId ?? '',
        cloudHostId: updated.hostId,
        containerId,
        cloudHostName: updated.hostName,
        fileName: updated.storageArchiveFileName ?? '',
        path:
          updated.storageWorkspaceId && updated.storageId && updated.storageArchiveFileName
            ? this.rt.archivePath(
                updated.storageWorkspaceId,
                updated.storageId,
                updated.storageArchiveFileName,
              )
            : '',
        status: 'FAILED',
        usageBytes: null,
        startedAt: updated.storageArchiveStartedAt?.toISOString() ?? null,
        finishedAt: finishedAt.toISOString(),
        failureReason,
      });
      if (delivered) {
        await this.rt.markArchiveCallbackDelivered(
          containerId,
          updated.storageArchiveId ?? archiveId,
        );
      }
      this.rt.deps.logger.error(
        { component: 'cloud-storage', event: 'archive_failed', containerId, archiveId, failureReason },
        'storage archive failed',
      );
    }
    if (jobName) await this.rt.deleteJobBestEffort(jobName);
  }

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
  }): K8sJobManifest {
    const volumes: K8sVolume[] = [
      {
        name: 'source',
        persistentVolumeClaim: { claimName: input.storagePvcName, readOnly: true },
      },
      { name: 'archive', persistentVolumeClaim: { claimName: input.archivePvcName } },
    ];
    const labels: Record<string, string> = {
      [STORAGE_APP_LABEL]: ARCHIVE_APP_VALUE,
      [STORAGE_ID_LABEL]: toLabelValue(input.storageId),
      [ARCHIVE_ID_LABEL]: toLabelValue(input.archiveId),
      [ARCHIVE_LABEL_ROLE]: 'archive',
    };
    if (input.containerId) {
      labels['zag.cloud/container-id'] = input.containerId;
    }
    if (input.operationId) {
      labels['zag.cloud/storage-op-id'] = toLabelValue(input.operationId);
    }
    const container: K8sContainer = {
      name: 'archiver',
      image: this.rt.deps.config.archiverImage,
      command: ['/usr/local/bin/archiver-entrypoint.sh'],
      env: [
        { name: 'MODE', value: 'archive' },
        { name: 'SOURCE_DIR', value: this.rt.sourceRoot },
        { name: 'ARCHIVE_ROOT', value: this.rt.archiveRoot },
        { name: 'WORKSPACE_ID', value: input.workspaceId },
        { name: 'STORAGE_ID', value: input.storageId },
        { name: 'ARCHIVE_FILE', value: input.fileName },
      ],
      resources: { limits: { cpu: '2', memory: '2Gi' } },
      volumeMounts: [
        { name: 'source', mountPath: this.rt.sourceRoot, readOnly: true },
        { name: 'archive', mountPath: this.rt.archiveRoot },
      ],
    };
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
            containers: [container],
            volumes,
          },
        },
      },
    };
  }

  private archiveJobName(containerId: string): string {
    const cleaned = containerId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    return `zag-archive-${cleaned.slice(-6) || 'unknown'}-${randomSuffix(3)}`;
  }

  async refreshUsage(storageId: string, containerId: string): Promise<RefreshUsageResult> {
    const container = await this.rt.deps.repo.findById(containerId);
    if (!container) throw new StorageContainerNotFoundError(containerId);
    if (container.storageId !== storageId || !container.storagePvcName) {
      throw new NoStorageError();
    }
    if (isArchivableStatus(container.status)) throw new ContainerNotActiveError();

    const pvc = await this.rt.deps.storageManager.getStoragePvc(storageId);
    if (!pvc) throw new NoStorageError('storage PVC not found');

    const nodeName = await this.rt.deps.k8sClient.readPodNodeName(
      `${STORAGE_APP_LABEL}=zag-worker,zag.cloud/container-id=${containerId}`,
    );
    if (!nodeName) throw new ContainerNotActiveError();

    const cleaned = containerId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const jobName = `zag-usage-${cleaned.slice(-6) || 'unknown'}-${randomSuffix(3)}`;
    this.rt.spawn('usage', () =>
      this.runUsageJob(containerId, storageId, nodeName, jobName),
    );
    return { accepted: true };
  }

  private async runUsageJob(
    containerId: string,
    storageId: string,
    nodeName: string,
    jobName: string,
  ): Promise<void> {
    const container = await this.rt.deps.repo.findById(containerId);
    if (!container?.storagePvcName) return;
    const workspaceId = container.storageWorkspaceId ?? 'unknown';
    try {
      await this.rt.awaitCleanup(workspaceId);
      await this.rt.state.archiveMutex.runExclusive(workspaceId, async () => {
        await this.rt.deps.k8sClient.createJob(
          this.buildUsageJobManifest({
            jobName,
            containerId,
            storageId,
            storagePvcName: container.storagePvcName!,
            nodeName,
          }),
        );
        const outcome = await this.rt.waitForJob(jobName);
        if (outcome.phase !== 'succeeded') {
          this.rt.deps.logger.warn(
            { component: 'cloud-storage', event: 'usage_refresh_failed', containerId, storageId },
            'usage refresh job failed; keeping previous value',
          );
          return;
        }
        const log = await this.rt.deps.k8sClient.readPodLogs(
          this.rt.usagePodSelector(containerId, storageId),
        );
        const usageBytes = parseUsageBytes(log);
        if (usageBytes === null) {
          this.rt.deps.logger.warn(
            { component: 'cloud-storage', event: 'usage_marker_missing', containerId, storageId },
            'usage marker missing; keeping previous value',
          );
          return;
        }
        await this.rt.callbackUsage(storageId, {
          usageBytes,
          measuredAt: this.rt.now().toISOString(),
        });
        this.rt.deps.logger.info(
          { component: 'cloud-storage', event: 'usage_refreshed', containerId, storageId, usageBytes },
          'storage usage refreshed',
        );
      });
    } catch (err) {
      this.rt.deps.logger.error(
        { component: 'cloud-storage', event: 'usage_refresh_failed', containerId, storageId, err },
        'usage refresh failed',
      );
    } finally {
      await this.rt.deleteJobBestEffort(jobName);
    }
  }

  private buildUsageJobManifest(input: {
    jobName: string;
    containerId: string;
    storageId: string;
    storagePvcName: string;
    nodeName: string;
  }): K8sJobManifest {
    const labels = {
      [STORAGE_APP_LABEL]: 'zag-usage',
      [STORAGE_ID_LABEL]: toLabelValue(input.storageId),
      'zag.cloud/container-id': input.containerId,
      [ARCHIVE_LABEL_ROLE]: 'usage',
    };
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
            nodeName: input.nodeName,
            restartPolicy: 'Never',
            automountServiceAccountToken: false,
            containers: [
              {
                name: 'archiver',
                image: this.rt.deps.config.archiverImage,
                command: ['/usr/local/bin/archiver-entrypoint.sh'],
                env: [
                  { name: 'MODE', value: 'usage' },
                  { name: 'SOURCE_DIR', value: this.rt.sourceRoot },
                ],
                resources: { limits: { cpu: '1', memory: '512Mi' } },
                volumeMounts: [
                  { name: 'source', mountPath: this.rt.sourceRoot, readOnly: true },
                ],
              },
            ],
            volumes: [
              {
                name: 'source',
                persistentVolumeClaim: { claimName: input.storagePvcName, readOnly: true },
              },
            ],
          },
        },
      },
    };
  }
}
