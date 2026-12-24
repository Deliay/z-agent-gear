import type { CloudContainerEntity, StorageRuntime } from './shared.js';
import { ARCHIVE_RECONCILE_BATCH_SIZE } from './shared.js';

export class StorageInspector {
  constructor(private readonly rt: StorageRuntime) {}

  async reconcileStorageOperations(
    now: number = Date.now(),
  ): Promise<{ retried: number; failed: number; recalled: number }> {
    const repo = this.rt.deps.operationRepo;
    if (!repo) return { retried: 0, failed: 0, recalled: 0 };
    let retried = 0;
    let failed = 0;
    let recalled = 0;

    for (const operation of await repo.findStale(now, this.rt.deps.config.archiveTimeoutMs)) {
      const updated = await repo.markFailed(operation.id, {
        failureReason: '操作超时',
        finishedAt: this.rt.now(),
      });
      if (updated) {
        const delivered = await this.rt.operations.repostStorageCallback(updated);
        if (delivered) await repo.markCallbackDelivered(updated.id);
        failed += 1;
      }
    }

    for (const operation of await repo.findActive()) {
      if (this.rt.state.runningOperations.has(operation.id)) continue;
      this.rt.spawn('storage-operation', () => this.rt.operations.runStorageOperation(operation.id));
      retried += 1;
    }

    for (const operation of await repo.findUndelivered()) {
      const delivered = await this.rt.operations.repostStorageCallback(operation);
      if (delivered) {
        await repo.markCallbackDelivered(operation.id);
        recalled += 1;
      }
    }

    return { retried, failed, recalled };
  }

  async reconcileArchives(
    now: number = Date.now(),
  ): Promise<{ retried: number; failed: number; recalled: number }> {
    let retried = 0;
    let failed = 0;
    let recalled = 0;

    // (a) 进行中归档：超时收口或重启续跑（独立批次配额）。
    for (const record of await this.rt.deps.repo.findInflightArchives(
      ARCHIVE_RECONCILE_BATCH_SIZE,
    )) {
      const startedAt = record.storageArchiveStartedAt?.getTime() ?? record.updatedAt.getTime();
      if (now - startedAt >= this.rt.deps.config.archiveTimeoutMs) {
        if (await this.timeoutArchive(record)) failed += 1;
        continue;
      }
      if (!this.rt.state.runningArchiveContainers.has(record.id)) {
        this.rt.state.runningArchiveContainers.add(record.id);
        this.rt.spawn('archive', async () => {
          try {
            await this.rt.state.archiveMutex.runExclusive(
              record.storageWorkspaceId ?? 'unknown',
              () => this.resumeArchive(record.id),
            );
          } finally {
            this.rt.state.runningArchiveContainers.delete(record.id);
          }
        });
        retried += 1;
      }
    }

    // (b) 待启动归档候选：查询条件已与 maybeStartArchive 入口对齐（独立批次配额）。
    for (const record of await this.rt.deps.repo.findArchiveStartCandidates(
      ARCHIVE_RECONCILE_BATCH_SIZE,
    )) {
      const result = await this.rt.archive.maybeStartArchive(record.id);
      if (result.started) retried += 1;
    }

    // (c) 未送达终态回调补发：送达后持久化 CAS 写入送达时间（独立批次配额）。
    for (const record of await this.rt.deps.repo.findUndeliveredArchiveCallbacks(
      ARCHIVE_RECONCILE_BATCH_SIZE,
    )) {
      const delivered = await this.repostArchiveCallback(record);
      if (delivered) {
        await this.rt.markArchiveCallbackDelivered(record.id, record.storageArchiveId);
        recalled += 1;
      }
    }

    return { retried, failed, recalled };
  }

  private async resumeArchive(containerId: string): Promise<void> {
    const container = await this.rt.deps.repo.findById(containerId);
    if (!container) return;
    if (
      container.storageArchiveStatus !== 'pending' &&
      container.storageArchiveStatus !== 'running'
    ) {
      return;
    }
    if (container.storageArchiveStatus === 'running') {
      const reset = await this.rt.deps.repo.update(
        containerId,
        { storageArchiveStatus: 'pending' },
        { matchFields: { storageArchiveStatus: 'running' } },
      );
      if (!reset) return;
    }
    await this.rt.archive.executeArchive(containerId);
  }

  private async timeoutArchive(container: CloudContainerEntity): Promise<boolean> {
    const finishedAt = this.rt.now();
    const failureReason = '归档超时';
    const updated = await this.rt.deps.repo.update(
      container.id,
      {
        storageArchiveStatus: 'failed',
        storageArchiveFailure: failureReason,
        storageArchiveFinishedAt: finishedAt,
      },
      { matchFields: { storageArchiveStatus: container.storageArchiveStatus } },
    );
    if (!updated) return false;
    const delivered = await this.rt.callbackArchive({
      archiveId: updated.storageArchiveId ?? '',
      storageId: updated.storageId ?? '',
      cloudHostId: updated.hostId,
      containerId: updated.id,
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
      await this.rt.markArchiveCallbackDelivered(updated.id, updated.storageArchiveId);
    }
    this.rt.deps.logger.error(
      {
        component: 'cloud-storage',
        event: 'archive_failed',
        containerId: updated.id,
        archiveId: updated.storageArchiveId,
        failureReason,
      },
      'storage archive timed out',
    );
    return true;
  }

  private async repostArchiveCallback(container: CloudContainerEntity): Promise<boolean> {
    if (!container.storageId || !container.storageArchiveId) return false;
    const succeeded = container.storageArchiveStatus === 'succeeded';
    const sourcePvcReleased = succeeded
      ? container.storageId
        ? await this.rt.isSourcePvcReleased(container.storageId)
        : false
      : undefined;
    const delivered = await this.rt.callbackArchive({
      archiveId: container.storageArchiveId,
      storageId: container.storageId,
      cloudHostId: container.hostId,
      containerId: container.id,
      cloudHostName: container.hostName,
      fileName: container.storageArchiveFileName ?? '',
      path:
        container.storageWorkspaceId && container.storageArchiveFileName
          ? this.rt.archivePath(
              container.storageWorkspaceId,
              container.storageId,
              container.storageArchiveFileName,
            )
          : '',
      status: succeeded ? 'SUCCEEDED' : 'FAILED',
      usageBytes: container.storageArchiveUsageBytes,
      startedAt: container.storageArchiveStartedAt?.toISOString() ?? null,
      finishedAt: container.storageArchiveFinishedAt?.toISOString() ?? null,
      failureReason: container.storageArchiveFailure,
      sourcePvcReleased,
    });
    return delivered;
  }
}
