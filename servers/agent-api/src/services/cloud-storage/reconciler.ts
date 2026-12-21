import mongoose from 'mongoose';
import { CloudStorage } from '../../models/cloud-storage.js';
import {
  ARCHIVING_RECONCILE_AFTER_MS,
  str,
  type CloudStorageRuntime,
  type Doc,
} from './shared.js';

export class StorageReconcilerManager {
  constructor(private readonly rt: CloudStorageRuntime) {}

  async reconcileFromTerminal(
    storageId: string,
    containerId: string | null,
  ): Promise<boolean> {
    if (!mongoose.isValidObjectId(storageId)) return false;
    let targetContainerId = containerId;
    if (!targetContainerId) {
      const doc = (await CloudStorage.findById(storageId)
        .select('lastContainerId')
        .lean()) as Doc | null;
      targetContainerId = str(doc?.lastContainerId);
    }
    if (!targetContainerId) return false;
    try {
      const archive = await this.rt.controllerClient.getArchive(targetContainerId);
      if (!archive.archiveId) return false;
      if (archive.status !== 'SUCCEEDED' && archive.status !== 'FAILED') return false;
      await this.rt.callbacks.handleArchiveCallback(storageId, {
        archiveId: archive.archiveId,
        containerId: targetContainerId,
        status: archive.status,
        usageBytes: archive.usageBytes ?? null,
        startedAt: archive.startedAt ?? null,
        finishedAt: archive.finishedAt ?? null,
        failureReason: archive.failureReason ?? null,
      });
      return true;
    } catch (err) {
      this.rt.logger.warn(
        { event: 'archive_terminal_reconcile_failed', storageId, containerId: targetContainerId, err },
        'cloud storage terminal reconcile failed',
      );
      return false;
    }
  }

  async reconcileARCHIVING(options: { olderThanMs?: number } = {}): Promise<number> {
    const olderThanMs = options.olderThanMs ?? ARCHIVING_RECONCILE_AFTER_MS;
    const threshold = new Date(Date.now() - olderThanMs);
    const docs = (await CloudStorage.find({
      status: 'ARCHIVING',
      updatedAt: { $lte: threshold },
    })
      .limit(20)
      .lean()) as Doc[];
    let handled = 0;
    for (const doc of docs) {
      const storageId = String(doc._id);
      const currentArchive = doc.currentArchive as Doc | null;
      const operationId = str(currentArchive?.operationId);
      const archivedContainerId = str(currentArchive?.containerId);
      const containerId = archivedContainerId ?? str(doc.lastContainerId);
      try {
        if (operationId && !archivedContainerId) {
          const operation = await this.rt.controllerClient.getStorageOperation(
            storageId,
            operationId,
          );
          if (operation.status !== 'succeeded' && operation.status !== 'failed') continue;
          await this.rt.callbacks.handleArchiveCallback(storageId, {
            archiveId: str(currentArchive?.archiveId) ?? '',
            operationId,
            containerId: null,
            status: operation.status === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
            usageBytes: operation.usageBytes ?? null,
            startedAt: operation.startedAt ?? null,
            finishedAt: operation.finishedAt ?? null,
            failureReason: operation.failureReason ?? null,
          });
          handled += 1;
          continue;
        }
        if (!containerId) continue;
        const archive = await this.rt.controllerClient.getArchive(containerId);
        const archiveId = str(archive.archiveId) ?? str(currentArchive?.archiveId);
        if (
          !archiveId ||
          archive.status === 'NONE' ||
          archive.status === 'PENDING' ||
          archive.status === 'RUNNING'
        ) {
          continue;
        }
        await this.rt.callbacks.handleArchiveCallback(storageId, {
          archiveId,
          containerId,
          status: archive.status,
          usageBytes: archive.usageBytes ?? null,
          startedAt: archive.startedAt ?? null,
          finishedAt: archive.finishedAt ?? null,
          failureReason: archive.failureReason ?? null,
        });
        handled += 1;
      } catch (err) {
        this.rt.logger.warn(
          { event: 'archive_reconcile_failed', storageId, err },
          'cloud storage archive reconcile failed',
        );
      }
    }
    return handled;
  }

  async reconcileRESTORING(options: { olderThanMs?: number } = {}): Promise<number> {
    const olderThanMs = options.olderThanMs ?? ARCHIVING_RECONCILE_AFTER_MS;
    const threshold = new Date(Date.now() - olderThanMs);
    const docs = (await CloudStorage.find({
      status: { $in: ['RESTORING', 'CREATING'] },
      'currentRestore.status': { $in: ['PENDING', 'RUNNING'] },
      updatedAt: { $lte: threshold },
    })
      .limit(20)
      .lean()) as Doc[];
    let handled = 0;
    for (const doc of docs) {
      const storageId = String(doc._id);
      const restore = doc.currentRestore as Doc | null;
      const operationId = str(restore?.operationId);
      if (!operationId) continue;
      try {
        const operation = await this.rt.controllerClient.getStorageOperation(
          storageId,
          operationId,
        );
        if (operation.status !== 'succeeded' && operation.status !== 'failed') continue;
        await this.rt.callbacks.handleRestoreCallback(storageId, {
          operationId,
          status: operation.status === 'succeeded' ? 'SUCCEEDED' : 'FAILED',
          usageBytes: operation.usageBytes ?? null,
          startedAt: operation.startedAt ?? null,
          finishedAt: operation.finishedAt ?? null,
          failureReason: operation.failureReason ?? null,
        });
        handled += 1;
      } catch (err) {
        this.rt.logger.warn(
          { event: 'restore_reconcile_failed', storageId, err },
          'cloud storage restore reconcile failed',
        );
      }
    }
    return handled;
  }
}
