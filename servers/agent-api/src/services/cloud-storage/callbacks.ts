import mongoose from 'mongoose';
import { CloudStorage } from '../../models/cloud-storage.js';
import {
  isArchiveTerminal,
  isRestoreTerminal,
  str,
  type ArchiveCallbackInput,
  type CloudStorageRuntime,
  type Doc,
  type RestoreCallbackInput,
  type UsageCallbackInput,
} from './shared.js';

export class StorageCallbacksManager {
  constructor(private readonly rt: CloudStorageRuntime) {}

  async handleRestoreCallback(
    storageId: string,
    input: RestoreCallbackInput,
  ): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId)) return null;
    const doc = (await CloudStorage.findById(storageId).lean()) as Doc | null;
    if (!doc) return null;
    const restore = doc.currentRestore as Doc | null;
    if (!restore || String(restore.operationId) !== input.operationId) {
      return this.rt.presenter.present(doc);
    }
    if (isRestoreTerminal(restore.status)) return this.rt.presenter.present(doc);

    const now = new Date();
    const startedAt =
      input.startedAt && !Number.isNaN(Date.parse(input.startedAt))
        ? new Date(input.startedAt)
        : restore.startedAt instanceof Date
          ? restore.startedAt
          : now;
    const finishedAt =
      input.finishedAt && !Number.isNaN(Date.parse(input.finishedAt))
        ? new Date(input.finishedAt)
        : now;
    const common = {
      operationId: input.operationId,
      startedAt,
    };

    if (input.status === 'RUNNING') {
      const updated = (await CloudStorage.findOneAndUpdate(
        {
          _id: storageId,
          'currentRestore.operationId': input.operationId,
          'currentRestore.status': { $in: ['PENDING', 'RUNNING'] },
        },
        {
          $set: {
            currentRestore: {
              ...common,
              status: 'RUNNING',
              finishedAt: null,
              failureReason: null,
            },
          },
        },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      return updated ? this.rt.presenter.present(updated) : this.rt.presenter.present(doc);
    }

    if (input.status === 'FAILED') {
      const failureReason = input.failureReason ?? 'restore failed';
      if (String(doc.status) === 'CREATING') {
        const failed = (await CloudStorage.findOneAndUpdate(
          {
            _id: storageId,
            status: 'CREATING',
            'currentRestore.operationId': input.operationId,
            'currentRestore.status': { $ne: 'SUCCEEDED' },
          },
          {
            $set: {
              status: 'CREATE_FAILED',
              failureReason,
              destroyedAt: finishedAt,
              currentRestore: {
                ...common,
                status: 'FAILED',
                finishedAt,
                failureReason,
              },
            },
          },
          { returnDocument: 'after' },
        ).lean()) as Doc | null;
        this.rt.logger.warn(
          { event: 'restore_failed', storageId, operationId: input.operationId, failureReason },
          'cloud storage fork restore failed',
        );
        void this.rt.controllerClient.deleteStorage(storageId).catch((cleanupErr) => {
          this.rt.logger.warn(
            { event: 'storage_fork_cleanup_failed', storageId, err: cleanupErr },
            'cloud storage fork cleanup failed',
          );
        });
        return failed ? this.rt.presenter.present(failed) : this.rt.presenter.present(doc);
      }
      const updated = (await CloudStorage.findOneAndUpdate(
        {
          _id: storageId,
          status: 'RESTORING',
          'currentRestore.operationId': input.operationId,
          'currentRestore.status': { $ne: 'SUCCEEDED' },
        },
        {
          $set: {
            currentRestore: {
              ...common,
              status: 'FAILED',
              finishedAt,
              failureReason,
            },
          },
        },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      this.rt.logger.warn(
        { event: 'restore_failed', storageId, operationId: input.operationId, failureReason },
        'cloud storage restore failed',
      );
      return updated ? this.rt.presenter.present(updated) : this.rt.presenter.present(doc);
    }

    const archiveUsage = (doc.currentArchive as Doc | null)?.usageBytes;
    const usageBytes =
      input.usageBytes ??
      (typeof archiveUsage === 'number' ? archiveUsage : null) ??
      (typeof doc.usageBytes === 'number' ? doc.usageBytes : null);
    if (String(doc.status) === 'CREATING') {
      const updated = (await CloudStorage.findOneAndUpdate(
        {
          _id: storageId,
          status: 'CREATING',
          'currentRestore.operationId': input.operationId,
          'currentRestore.status': { $ne: 'SUCCEEDED' },
        },
        {
          $set: {
            status: 'IDLE',
            billingRate: 'FULL',
            billingStartedAt: now,
            ...(usageBytes !== null ? { usageBytes, usageUpdatedAt: finishedAt } : {}),
            currentRestore: null,
          },
        },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      if (!updated) return this.rt.presenter.present(doc);
      this.rt.logger.info(
        { event: 'fork_succeeded', storageId, operationId: input.operationId },
        'cloud storage fork completed',
      );
      return this.rt.presenter.present(updated);
    }

    const updated = (await CloudStorage.findOneAndUpdate(
      {
        _id: storageId,
        status: 'RESTORING',
        'currentRestore.operationId': input.operationId,
        'currentRestore.status': { $ne: 'SUCCEEDED' },
      },
      {
        $set: {
          status: 'IDLE',
          billingRate: 'FULL',
          ...(usageBytes !== null ? { usageBytes, usageUpdatedAt: finishedAt } : {}),
          currentRestore: null,
        },
      },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (!updated) return this.rt.presenter.present(doc);
    this.rt.logger.info(
      { event: 'restore_succeeded', storageId, operationId: input.operationId, usageBytes },
      'cloud storage restored',
    );
    return this.rt.presenter.present(updated);
  }

  async handleArchiveCallback(storageId: string, input: ArchiveCallbackInput): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId)) return null;
    const doc = (await CloudStorage.findById(storageId).lean()) as Doc | null;
    if (!doc) return null;
    const existing = doc.currentArchive as Doc | null;
    const existingId = existing?.archiveId ? String(existing.archiveId) : null;
    const sameArchive = existingId !== null && existingId === input.archiveId;
    const existingTerminal = sameArchive && isArchiveTerminal(existing?.status);
    if (existingTerminal) return this.rt.presenter.present(doc);
    if (existing && !sameArchive && existingId !== null) {
      if (String(existing.status) === 'SUCCEEDED' && String(doc.status) === 'ARCHIVED') {
        return this.rt.presenter.present(doc);
      }
      if (String(doc.status) === 'ARCHIVING') {
        return this.rt.presenter.present(doc);
      }
    }

    const now = new Date();
    const startedAt =
      input.startedAt && !Number.isNaN(Date.parse(input.startedAt))
        ? new Date(input.startedAt)
        : existing?.startedAt instanceof Date
          ? existing.startedAt
          : now;
    const finishedAt =
      input.finishedAt && !Number.isNaN(Date.parse(input.finishedAt))
        ? new Date(input.finishedAt)
        : now;
    const common = {
      archiveId: input.archiveId,
      containerId: input.containerId ?? str(existing?.containerId),
      cloudHostId: input.cloudHostId ?? existing?.cloudHostId ?? null,
      cloudHostName: input.cloudHostName ?? str(existing?.cloudHostName),
      fileName: input.fileName ?? str(existing?.fileName),
      path: input.path ?? str(existing?.path),
      startedAt,
      sourcePvcReleased: input.sourcePvcReleased ?? existing?.sourcePvcReleased ?? null,
      operationId: input.operationId ?? str(existing?.operationId),
    };

    if (input.status === 'RUNNING') {
      if (String(doc.status) !== 'ARCHIVING' && String(doc.status) !== 'ATTACHED') {
        return this.rt.presenter.present(doc);
      }
      const updated = (await CloudStorage.findOneAndUpdate(
        { _id: storageId, status: { $in: ['ATTACHED', 'ARCHIVING'] } },
        {
          $set: {
            currentArchive: {
              ...common,
              status: 'RUNNING',
              usageBytes: input.usageBytes ?? existing?.usageBytes ?? null,
              finishedAt: null,
              failureReason: null,
            },
          },
        },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      return updated ? this.rt.presenter.present(updated) : this.rt.presenter.present(doc);
    }

    if (input.status === 'FAILED') {
      if (!['ATTACHING', 'ATTACHED', 'ARCHIVING'].includes(String(doc.status))) {
        return this.rt.presenter.present(doc);
      }
      const updated = (await CloudStorage.findOneAndUpdate(
        {
          _id: storageId,
          status: { $in: ['ATTACHED', 'ARCHIVING'] },
          'currentArchive.status': { $ne: 'SUCCEEDED' },
        },
        {
          $set: {
            status: 'ARCHIVING',
            currentArchive: {
              ...common,
              status: 'FAILED',
              usageBytes: input.usageBytes ?? existing?.usageBytes ?? null,
              finishedAt,
              failureReason: input.failureReason ?? 'archive failed',
            },
          },
        },
        { returnDocument: 'after' },
      ).lean()) as Doc | null;
      if (!updated) return this.rt.presenter.present(doc);
      this.rt.logger.warn(
        { event: 'archive_failed', storageId, archiveId: input.archiveId },
        'cloud storage archive failed',
      );
      return this.rt.presenter.present(updated);
    }

    const updated = (await CloudStorage.findOneAndUpdate(
      {
        _id: storageId,
        status: { $in: ['ATTACHED', 'ARCHIVING'] },
        'currentArchive.status': { $ne: 'SUCCEEDED' },
      },
      {
        $set: {
          status: 'ARCHIVED',
          billingRate: 'HALF',
          usageBytes: input.usageBytes ?? existing?.usageBytes ?? null,
          usageUpdatedAt: finishedAt,
          currentArchive: {
            ...common,
            status: 'SUCCEEDED',
            usageBytes: input.usageBytes ?? existing?.usageBytes ?? null,
            finishedAt,
            failureReason: null,
          },
          attachedCloudHostId: null,
          attachedControllerId: null,
          attachedBy: null,
          attachedAt: null,
          attachFromStatus: null,
        },
      },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (!updated) return this.rt.presenter.present(doc);
    this.rt.logger.info(
      {
        event: 'archive_succeeded',
        storageId,
        archiveId: input.archiveId,
        usageBytes: input.usageBytes ?? null,
      },
      'cloud storage archived',
    );
    return this.rt.presenter.present(updated);
  }

  async handleUsageCallback(storageId: string, input: UsageCallbackInput): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(storageId)) return null;
    const usageBytes = Number(input.usageBytes);
    if (!Number.isFinite(usageBytes) || usageBytes < 0) return null;
    const measuredAt =
      input.measuredAt && !Number.isNaN(Date.parse(input.measuredAt))
        ? new Date(input.measuredAt)
        : new Date();
    const updated = (await CloudStorage.findOneAndUpdate(
      { _id: storageId },
      { $set: { usageBytes, usageUpdatedAt: measuredAt } },
      { returnDocument: 'after' },
    ).lean()) as Doc | null;
    if (!updated) return null;
    this.rt.logger.info(
      { event: 'usage_callback', storageId, usageBytes },
      'cloud storage usage updated',
    );
    return this.rt.presenter.present(updated);
  }
}
